// KOTOBA-1062 external stopwatch benchmark harness.
// Measures fresh-process clean builds for chain and fan-out workloads at 1/128/1024/4096 functions.
// Never enters the compiler, packaged output, or measured programs.
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, loadavg, release, arch } from "node:os";
import { join, resolve } from "node:path";

function sha256File(p: string): string {
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}

function sha256Str(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] * (hi - idx) + sorted[hi] * (idx - lo);
}

function median(sorted: number[]): number {
  if (sorted.length === 0) return NaN;
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function sampleCpuBusy(ms = 1100): number {
  const snap = () => {
    let idle = 0;
    let total = 0;
    for (const c of cpus()) {
      for (const [k, v] of Object.entries(c.times)) {
        total += v;
        if (k === "idle") idle += v;
      }
    }
    return { idle, total };
  };
  const a = snap();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const b = snap();
  const dt = b.total - a.total;
  return dt > 0 ? ((dt - (b.idle - a.idle)) / dt) * 100 : 0;
}

function genSource(kind: "chain" | "fanout", n: number, lang: "kotoba" | "c" | "rs"): { text: string; expected: string } {
  let answer = kind === "chain" ? 13n : 0n;
  const lines: string[] = [];
  if (lang === "kotoba") lines.push("(ns bench (:export [main]))");
  if (lang === "c") lines.push("#include <stdio.h>", "#include <stdint.h>");
  for (let i = 0; i < n; i++) {
    const salt = 3 + (i % 251);
    if (kind === "chain") {
      answer = (answer * 3n + BigInt(salt)) % 65536n;
    } else {
      answer += (13n * 3n + BigInt(salt)) % 65536n;
    }
    const sx = kind === "chain" && i > 0 ? `(f${i - 1} x)` : "x";
    const cx = kind === "chain" && i > 0 ? `f${i - 1}(x)` : "x";
    if (lang === "kotoba") {
      lines.push(`(defn- f${i} [x :i64] :i64 (bit-and (+ (* ${sx} 3) ${salt}) 65535))`);
    } else if (lang === "c") {
      lines.push(`static int64_t f${i}(int64_t x) { return ((${cx} * 3) + ${salt}) & 65535; }`);
    } else {
      lines.push(`fn f${i}(x: i64) -> i64 { ((${cx} * 3) + ${salt}) & 65535 }`);
    }
  }
  const fanExpr = (a: number, z: number, sexp: boolean): string => {
    if (z - a === 1) return sexp ? `(f${a} 13)` : `f${a}(13)`;
    const m = (a + z) >> 1;
    return `(${sexp ? "+ " : ""}${fanExpr(a, m, sexp)}${sexp ? " " : " + "}${fanExpr(m, z, sexp)})`;
  };
  if (kind === "chain") {
    if (lang === "kotoba") lines.push(`(defn main [] :i64 (f${n - 1} 13))`);
    else if (lang === "c") lines.push(`int main(void) { printf("%lld\\n", (long long)f${n - 1}(13)); return 0; }`);
    else lines.push(`fn main() { println!("{}", f${n - 1}(13)); }`);
  } else {
    if (lang === "kotoba") lines.push(`(defn main [] :i64 ${fanExpr(0, n, true)})`);
    else if (lang === "c") lines.push(`int main(void) { printf("%lld\\n", (long long)${fanExpr(0, n, false)}); return 0; }`);
    else lines.push(`fn main() { println!("{}", ${fanExpr(0, n, false)}); }`);
  }
  return { text: lines.join("\n") + "\n", expected: answer.toString() };
}

function getArg(name: string, fallback?: string): string | undefined {
  const pref = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(pref));
  return hit ? hit.slice(pref.length) : fallback;
}

const amuBin = resolve(getArg("amu", "") || "");
const preAmuBin = getArg("pre-amu", "") ? resolve(getArg("pre-amu", "")!) : "";
const clangBin = getArg("clang", "/usr/bin/clang")!;
const rustcBin = getArg("rustc", "") || "";
const mode = getArg("mode", "compile")!;
const kind = (getArg("kind", "chain") as "chain" | "fanout");
const sizes = (getArg("sizes", "1,128,1024")!).split(",").map((s) => Number(s.trim()));
const reps = Number(getArg("reps", "24")!);
const timeoutMs = Number(getArg("timeout-ms", "120000")!);
const outPath = getArg("out", "");
const compilersArg = (getArg("compilers", "amu")!).split(",").map((s) => s.trim()).filter(Boolean);
const scratchRoot = getArg("scratch", "/tmp")!;

const cpuBefore = sampleCpuBusy(1100);
const loadBefore = loadavg();

const meta: Record<string, unknown> = {
  schema: "amu.kotoba-1062.bench.v1",
  mode,
  kind,
  sizes,
  reps,
  compilers: compilersArg,
  cpu: cpus()[0]?.model ?? "unknown",
  cores: cpus().length,
  arch: arch(),
  osRelease: release(),
  node: process.version,
  loadBefore,
  cpuBusyBeforePct: Number(cpuBefore.toFixed(2)),
  timestamp: new Date().toISOString(),
  tools: {} as Record<string, unknown>,
};

const tools = meta.tools as Record<string, unknown>;
function recordAmu(label: string, binPath: string) {
  if (!existsSync(binPath)) return;
  const info: Record<string, unknown> = { path: binPath, sha256: sha256File(binPath) };
  const dir = resolve(binPath, "..");
  for (const name of ["amu-cli.macho", "amu-full-root.macho", "kotoba-packager-root.macho"]) {
    const fp = join(dir, name);
    if (existsSync(fp)) info[name] = sha256File(fp);
  }
  tools[label] = info;
}
if (compilersArg.includes("amu")) recordAmu("amu", amuBin);
if (compilersArg.includes("pre")) recordAmu("pre", preAmuBin);
if (compilersArg.includes("clang")) {
  const ver = execFileSync(clangBin, ["--version"], { encoding: "utf8" }).split("\n").slice(0, 2);
  tools.clang = { path: clangBin, version: ver, sha256: sha256File(clangBin) };
}
if (compilersArg.includes("rustc") && rustcBin && existsSync(rustcBin)) {
  const ver = execFileSync(rustcBin, ["-Vv"], { encoding: "utf8" }).trim();
  tools.rustc = { path: rustcBin, version: ver, sha256: sha256File(rustcBin) };
}

function srcFor(c: string, srcs: { amu: { text: string; expected: string }; clang: { text: string; expected: string }; rustc: { text: string; expected: string } }) {
  if (c === "amu" || c === "pre") return { ext: "kotoba", src: srcs.amu };
  if (c === "clang") return { ext: "c", src: srcs.clang };
  return { ext: "rs", src: srcs.rustc };
}

function cmdFor(c: string, srcPath: string, outBin: string): { bin: string; args: string[] } {
  if (c === "amu") return { bin: amuBin, args: [mode, srcPath, "-o", outBin] };
  if (c === "pre") return { bin: preAmuBin, args: ["compile", srcPath, "-o", outBin] };
  if (c === "clang") return { bin: clangBin, args: ["-std=c17", srcPath, "-o", outBin] };
  return { bin: rustcBin, args: ["--edition=2021", srcPath, "-o", outBin] };
}

const results: unknown[] = [];

for (const n of sizes) {
  const srcs = {
    amu: genSource(kind, n, "kotoba"),
    clang: genSource(kind, n, "c"),
    rustc: genSource(kind, n, "rs"),
  };
  const perCompiler: Record<string, {
    trials: Array<{ rep: number; ns: number; ms: number; bytes: number; ok: boolean; err?: string; out?: string; binarySha256?: string }>;
    failed: number;
  }> = {};
  for (const c of compilersArg) perCompiler[c] = { trials: [], failed: 0 };

  // Warmup once per compiler
  for (const c of compilersArg) {
    const d = mkdtempSync(join(scratchRoot, `k1062-w-${c}-${n}-`));
    try {
      const { ext, src } = srcFor(c, srcs);
      const srcPath = join(d, `input.${ext}`);
      writeFileSync(srcPath, src.text);
      const { bin, args } = cmdFor(c, srcPath, join(d, "result"));
      spawnSync(bin, args, { cwd: d, timeout: timeoutMs });
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }

  for (let rep = 0; rep < reps; rep++) {
    // Rotate compiler order deterministically across repetitions
    const offset = rep % compilersArg.length;
    const order = [...compilersArg.slice(offset), ...compilersArg.slice(0, offset)];
    for (const c of order) {
      const d = mkdtempSync(join(scratchRoot, `k1062-t-${c}-${n}-${rep}-`));
      try {
        const { ext, src } = srcFor(c, srcs);
        const srcPath = join(d, `input.${ext}`);
        const outBin = join(d, "result");
        writeFileSync(srcPath, src.text);
        const { bin, args } = cmdFor(c, srcPath, outBin);
        const t0 = process.hrtime.bigint();
        const res = spawnSync(bin, args, { cwd: d, encoding: "utf8", timeout: timeoutMs });
        const t1 = process.hrtime.bigint();
        const ns = Number(t1 - t0);
        if (res.status !== 0 || !existsSync(outBin)) {
          perCompiler[c].failed++;
          perCompiler[c].trials.push({
            rep, ns, ms: ns / 1e6, bytes: 0, ok: false,
            err: (res.stderr || res.stdout || String(res.error || res.signal || `exit ${res.status}`)).trim().slice(0, 300),
          });
        } else {
          const bytes = statSync(outBin).size;
          const run = spawnSync(outBin, [], { cwd: d, encoding: "utf8", timeout: 10000 });
          const out = (run.stdout || "").trim();
          const ok = run.status === 0 && out === src.expected;
          if (!ok) perCompiler[c].failed++;
          perCompiler[c].trials.push({
            rep, ns, ms: ns / 1e6, bytes, ok, out,
            binarySha256: sha256File(outBin),
            ...(ok ? {} : { err: `expected=${src.expected} got=${out} status=${run.status}` }),
          });
        }
      } finally {
        rmSync(d, { recursive: true, force: true });
      }
    }
  }

  const summaries: Record<string, unknown> = {};
  for (const c of compilersArg) {
    const okTrials = perCompiler[c].trials.filter((t) => t.ok);
    const msSorted = okTrials.map((t) => t.ms).sort((a, b) => a - b);
    summaries[c] = {
      okCount: okTrials.length,
      failedCount: perCompiler[c].failed,
      medianMs: okTrials.length ? Number(median(msSorted).toFixed(2)) : null,
      p95Ms: okTrials.length ? Number(percentile(msSorted, 0.95).toFixed(2)) : null,
      minMs: okTrials.length ? Number(msSorted[0].toFixed(2)) : null,
      maxMs: okTrials.length ? Number(msSorted[msSorted.length - 1].toFixed(2)) : null,
      bytes: okTrials.length ? okTrials[0].bytes : null,
      binarySha256: okTrials.length ? okTrials[0].binarySha256 : null,
      firstError: perCompiler[c].trials.find((t) => !t.ok)?.err ?? null,
    };
  }
  results.push({
    kind,
    size: n,
    expected: srcs.amu.expected,
    sourceSha256: {
      amu: sha256Str(srcs.amu.text),
      clang: sha256Str(srcs.clang.text),
      rustc: sha256Str(srcs.rustc.text),
    },
    summaries,
    trials: perCompiler,
  });
  console.log(JSON.stringify({ kind, size: n, summaries }));
}

const cpuAfter = sampleCpuBusy(1100);
meta.loadAfter = loadavg();
meta.cpuBusyAfterPct = Number(cpuAfter.toFixed(2));
meta.quiet = cpuBefore < 10 && cpuAfter < 10;

const payload = { metadata: meta, results };
if (outPath) {
  mkdirSync(resolve(outPath, ".."), { recursive: true });
  writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");
}
