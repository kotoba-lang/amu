// KOTOBA-1063 Phase 2 final benchmark harness (24 trials + isolated FD3 phases).
// Runs on Node 22+ (--experimental-strip-types) or Node 26+. Zero .sh/.mjs/.py.
// External stopwatch only: never enters the compiler, packaged output, or measured programs.
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync,
  readdirSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { arch, cpus, hostname, loadavg, release, totalmem } from "node:os";
import { join, resolve } from "node:path";

const BUNDLE_MAGIC = "AMU-PROJECT-SOURCE-V1\n";

function sha256Buf(b: Buffer): string {
  return createHash("sha256").update(b).digest("hex");
}

function sha256File(p: string): string {
  return sha256Buf(readFileSync(p));
}

function percentile(values: number[], q: number): number {
  const s = [...values].sort((a, b) => a - b);
  if (s.length === 0) return NaN;
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, s.length - 1);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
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

function hostInfo(cpuBusyMs = 1100) {
  let uptime = "";
  let cpuModel = cpus()[0]?.model ?? "unknown";
  try { uptime = execFileSync("uptime", [], { encoding: "utf8" }).trim(); } catch {}
  try { cpuModel = execFileSync("sysctl", ["-n", "machdep.cpu.brand_string"], { encoding: "utf8" }).trim(); } catch {}
  const cpuBusyPct = Number(sampleCpuBusy(cpuBusyMs).toFixed(2));
  return {
    hostname: hostname(),
    arch: arch(),
    osRelease: release(),
    cpu: cpuModel,
    cores: cpus().length,
    memBytes: totalmem(),
    node: process.version,
    uptime,
    loadavg: loadavg().map((x) => Number(x.toFixed(3))),
    cpuBusyPct,
  };
}

interface TrialResult {
  trial: number;
  ms: number;
  rc: number;
  cache: string | null;
}

function summarize(samples: TrialResult[]) {
  const ms = samples.map((r) => r.ms);
  const mean = ms.reduce((a, b) => a + b, 0) / ms.length;
  const statuses = [...new Set(samples.map((r) => r.cache).filter((x): x is string => x !== null))].sort();
  return {
    n: ms.length,
    min_ms: Number(Math.min(...ms).toFixed(3)),
    p50_ms: Number(percentile(ms, 0.5).toFixed(3)),
    mean_ms: Number(mean.toFixed(3)),
    p95_ms: Number(percentile(ms, 0.95).toFixed(3)),
    max_ms: Number(Math.max(...ms).toFixed(3)),
    lt_50ms: ms.filter((x) => x < 50.0).length,
    statuses,
  };
}

function runCmd(
  bin: string,
  args: string[],
  opts: { cwd?: string; fd3Dir?: string; expectRc?: number | null } = {},
) {
  const expectRc = opts.expectRc === undefined ? 0 : opts.expectRc;
  const env = { PATH: "/nonexistent" };
  let fd3: number | null = null;
  if (opts.fd3Dir) fd3 = openSync(opts.fd3Dir, "r");
  try {
    const t0 = process.hrtime.bigint();
    const res = spawnSync(bin, args, {
      cwd: opts.cwd,
      env,
      stdio: fd3 !== null ? ["ignore", "pipe", "pipe", fd3] : ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      timeout: 120000,
    });
    const t1 = process.hrtime.bigint();
    const ms = Number((t1 - t0) as bigint) / 1e6;
    const rc = res.status ?? -1;
    const out = res.stdout ?? "";
    const err = res.stderr ?? "";
    if (expectRc !== null && rc !== expectRc) {
      throw new Error(`rc=${rc} expected=${expectRc} ${bin} ${args.join(" ")}\nout=${out}\nerr=${err}`);
    }
    const m = /cache=([a-z-]+)/.exec(out);
    return { rc, ms: Number(ms.toFixed(3)), cache: m ? m[1] : null, out, err };
  } finally {
    if (fd3 !== null) closeSync(fd3);
  }
}

function writeProject61(projDir: string, leafAdd = 1): { entry: string; files: Array<[string, string]> } {
  mkdirSync(projDir, { recursive: true });
  const files: Array<[string, string]> = [];
  for (let i = 0; i < 60; i++) {
    const pad = String(i).padStart(2, "0");
    const name = `m${pad}`;
    const prev = `m${String(i - 1).padStart(2, "0")}`;
    const prevFn = `f${String(i - 1).padStart(2, "0")}`;
    const body = i === 0
      ? `(ns ${name} (:export [f00]))\n(defn f00 [x :i64] :i64 (+ x ${leafAdd}))\n`
      : `(ns ${name} (:require [${prev} :as p]) (:export [f${pad}]))\n(defn f${pad} [x :i64] :i64 (+ (p/${prevFn} x) 1))\n`;
    const p = resolve(join(projDir, `${name}.kotoba`));
    writeFileSync(p, body);
    files.push([name, p]);
  }
  const entry = resolve(join(projDir, "app.kotoba"));
  writeFileSync(entry, "(ns app (:require [m59 :as p]) (:export [main]))\n(defn main [] :i64 (p/f59 0))\n");
  files.push(["app", entry]);
  return { entry, files };
}

function writeKsl2Abs(entry: string, files: Array<[string, string]>, kslPath: string): void {
  const mods = [...files].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const frows = [...files].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const lines = ["KSL2", `entry ${entry}`];
  for (const [name, p] of mods) lines.push(`module ${name} ${p}`);
  for (const [, p] of frows) lines.push(`file ${sha256File(p)} ${p}`);
  writeFileSync(kslPath, lines.join("\n") + "\n");
}

function stageFd3Project61(stageDir: string, files: Array<[string, string]>): { entryRel: string; rwSha: string } {
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(join(stageDir, "project"), { recursive: true, mode: 0o700 });
  const mods = [...files].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const relOf: Record<string, string> = {};
  for (let idx = 0; idx < mods.length; idx++) {
    const [name, srcP] = mods[idx];
    const rel = `project/s${String(idx).padStart(3, "0")}.kotoba`;
    relOf[name] = rel;
    writeFileSync(join(stageDir, rel), readFileSync(srcP));
  }
  const entryRel = "/" + relOf["app"];
  const mLines = mods.map(([name]) => `module ${name} /${relOf[name]}`);
  const fLines = mods.map(([name]) => `file ${sha256File(join(stageDir, relOf[name]))} /${relOf[name]}`);
  const ksl = "KSL2\n" + `entry ${entryRel}\n` + [...mLines, ...fLines].join("\n") + "\n";
  const kslBuf = Buffer.from(ksl, "utf8");
  writeFileSync(join(stageDir, "source.ksl"), kslBuf);
  const parts: Buffer[] = [
    Buffer.from(BUNDLE_MAGIC, "utf8"),
    Buffer.from(`${kslBuf.length}\n`, "utf8"),
    kslBuf,
    Buffer.from(`${mods.length}\n`, "utf8"),
  ];
  for (const [name] of mods) {
    const data = readFileSync(join(stageDir, relOf[name]));
    parts.push(Buffer.from(`${data.length}\n`, "utf8"));
    parts.push(data);
  }
  writeFileSync(join(stageDir, "source.bundle"), Buffer.concat(parts));
  return { entryRel, rwSha: sha256Buf(kslBuf) };
}

function getArg(name: string, fallback?: string): string | undefined {
  const pref = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(pref));
  return hit ? hit.slice(pref.length) : fallback;
}

const binDir = realpathSync(resolve(getArg("bin-dir", "") || ""));
const workRaw = resolve(getArg("work-dir", "") || "");
const outJson = resolve(getArg("out-json", "") || "");
const trials = Number(getArg("trials", "24"));
const warmup = Number(getArg("warmup", "2"));

rmSync(workRaw, { recursive: true, force: true });
mkdirSync(workRaw, { recursive: true, mode: 0o700 });
const work = realpathSync(workRaw);

const cli = join(binDir, "amu-cli.macho");
const compiler = join(binDir, "amu-full-root.macho");
const packager = join(binDir, "kotoba-packager-root.macho");

const before = hostInfo(1100);
const binaries = {
  amu_cli: { bytes: statSync(cli).size, sha256: sha256File(cli) },
  amu_full_root: { bytes: statSync(compiler).size, sha256: sha256File(compiler) },
  kotoba_packager_root: { bytes: statSync(packager).size, sha256: sha256File(packager) },
};

// 1-mod fixture
const oneSrc = join(work, "one.kotoba");
writeFileSync(oneSrc, "(ns one (:export [main]))\n(defn main [] :i64 42)\n");
const cacheOne = join(work, "cache-one");

// 61-mod fixture
const proj61 = join(work, "proj61");
const { entry: entry61, files: files61 } = writeProject61(proj61, 1);
const ksl61 = join(work, "proj61.ksl");
writeKsl2Abs(entry61, files61, ksl61);
const cache61 = join(work, "cache-61");

// Leaf-edit fixture
const projEdit = join(work, "proj61-edit");
const { entry: entryEdit, files: filesEdit } = writeProject61(projEdit, 100);
const cacheEdit = join(work, "cache-edit");

// Prime & correctness checks
const primeOne = join(work, "prime-one");
let r = runCmd(cli, ["compile", oneSrc, "--output", primeOne, "--cache-dir", cacheOne, "--cache-stats"]);
if (r.cache !== "miss-store") throw new Error(`primeOne expected miss-store got ${r.cache}`);
if (runCmd(primeOne, []).out.trim() !== "42") throw new Error("primeOne wrong output");

const prime61 = join(work, "prime-61");
r = runCmd(cli, ["compile", entry61, "--source-lock", ksl61, "--output", prime61, "--cache-dir", cache61, "--cache-stats"]);
if (r.cache !== "miss-store") throw new Error(`prime61 expected miss-store got ${r.cache}`);
runCmd("/usr/bin/codesign", ["--verify", "--strict", prime61]);
if (runCmd(prime61, []).out.trim() !== "60") throw new Error("prime61 wrong output");

const prime61Sp = join(work, "prime-61-sp");
r = runCmd(cli, ["compile", entry61, "--source-path", proj61, "--output", prime61Sp, "--cache-dir", cache61, "--cache-stats"]);
if (r.cache !== "hit") throw new Error(`prime61Sp expected hit got ${r.cache}`);
if (!readFileSync(prime61).equals(readFileSync(prime61Sp))) throw new Error("prime61 != prime61Sp");

const kpcSizes = (cdir: string) => {
  const ud = join(cdir, "user-v1");
  return readdirSync(ud).filter((f) => f.endsWith(".kpc")).map((f) => statSync(join(ud, f)).size).sort((a, b) => a - b);
};
const kpcInfo = {
  one_mod_entry_bytes: kpcSizes(cacheOne),
  proj61_entry_bytes: kpcSizes(cache61),
};

const raw: Record<string, TrialResult[]> = {};
function bench(name: string, fn: () => { rc: number; ms: number; cache: string | null }) {
  for (let i = 0; i < warmup; i++) fn();
  const samples: TrialResult[] = [];
  for (let i = 0; i < trials; i++) {
    const res = fn();
    samples.push({ trial: i, ms: res.ms, rc: res.rc, cache: res.cache });
  }
  raw[name] = samples;
  const s = summarize(samples);
  console.log(
    `${name.padEnd(34)} n=${String(s.n).padStart(2)} min=${s.min_ms.toFixed(2).padStart(7)} ` +
    `p50=${s.p50_ms.toFixed(2).padStart(7)} p95=${s.p95_ms.toFixed(2).padStart(7)} ` +
    `max=${s.max_ms.toFixed(2).padStart(7)} lt50=${String(s.lt_50ms).padStart(2)}/${s.n} ` +
    `statuses=${JSON.stringify(s.statuses)}`,
  );
  return s;
}

const outTmp = join(work, "out-tmp");
const freshOut = () => {
  if (existsSync(outTmp)) unlinkSync(outTmp);
  return outTmp;
};

bench("1-mod --help", () => runCmd(cli, ["--help"]));
bench("1-mod check", () => runCmd(cli, ["check", oneSrc]));
bench("1-mod compile warm-hit", () => runCmd(cli, ["compile", oneSrc, "--output", freshOut(), "--cache-dir", cacheOne, "--cache-stats"]));
bench("1-mod compile fresh", () => runCmd(cli, ["compile", oneSrc, "--output", freshOut(), "--no-cache", "--cache-stats"]));
bench("compile-dev 1-mod", () => runCmd(cli, ["compile-dev", oneSrc, "-o", freshOut()]));
bench("61-mod --source-lock warm-hit", () => runCmd(cli, ["compile", entry61, "--source-lock", ksl61, "--output", freshOut(), "--cache-dir", cache61, "--cache-stats"]));
bench("61-mod --source-path warm-hit", () => runCmd(cli, ["compile", entry61, "--source-path", proj61, "--output", freshOut(), "--cache-dir", cache61, "--cache-stats"]));
bench("61-mod --source-lock fresh", () => runCmd(cli, ["compile", entry61, "--source-lock", ksl61, "--output", freshOut(), "--no-cache", "--cache-stats"]));

let editCounter = 100;
bench("61-mod leaf-edit miss-store", () => {
  editCounter++;
  writeFileSync(join(projEdit, "m00.kotoba"), `(ns m00 (:export [f00]))\n(defn f00 [x :i64] :i64 (+ x ${editCounter}))\n`);
  const kslE = join(work, "proj61-edit.ksl");
  writeKsl2Abs(entryEdit, filesEdit, kslE);
  const res = runCmd(cli, ["compile", entryEdit, "--source-lock", kslE, "--output", freshOut(), "--cache-dir", cacheEdit, "--cache-stats"]);
  if (res.cache !== "miss-store") throw new Error(`leaf-edit expected miss-store got ${res.cache}`);
  return res;
});

// Isolated FD3 phase measurements (24 trials each)
const stage = join(work, "fd3-stage");
const { entryRel, rwSha } = stageFd3Project61(stage, files61);

bench("phase: root check 61-mod (FD3)", () =>
  runCmd(compiler, ["check", entryRel, "--source-lock", "source.ksl", "--source-lock-sha256", rwSha], { cwd: stage, fd3Dir: stage }));

bench("phase: root compile 61-mod (FD3)", () => {
  const kp = join(stage, "program.kseed");
  if (existsSync(kp)) unlinkSync(kp);
  return runCmd(
    compiler,
    ["compile", entryRel, "--target", "aarch64-macos", "--output", "program.kseed", "--source-lock", "source.ksl", "--source-lock-sha256", rwSha],
    { cwd: stage, fd3Dir: stage },
  );
});

const fd3Extract = () => {
  const rp = join(stage, "program.raw");
  if (existsSync(rp)) unlinkSync(rp);
  return runCmd(compiler, ["extract-native", "program.kseed", "--symbol", "main", "--output", "program.raw"], { cwd: stage, fd3Dir: stage });
};
const lastExt = fd3Extract();
const offMatch = /:offset (\d+)/.exec(lastExt.out);
if (!offMatch) throw new Error(`missing offset in extract-native: ${lastExt.out}`);
const entryOffset = offMatch[1];
bench("phase: extract-native 61-mod", fd3Extract);

bench("phase: packager 61-mod", () => {
  const mp = join(stage, "program.macho");
  if (existsSync(mp)) unlinkSync(mp);
  return runCmd(packager, ["program.macho", "program.raw", "fs2-cli-stdio-general-command", entryOffset, "/source.bundle"], { cwd: stage, fd3Dir: stage });
});

bench("phase: codesign ad-hoc 61-mod", () => {
  const sp = join(stage, "signed.macho");
  copyFileSync(join(stage, "program.macho"), sp);
  chmodSync(sp, 0o700);
  return runCmd("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", sp], { cwd: stage });
});

const after = hostInfo(1100);
const summary: Record<string, ReturnType<typeof summarize>> = {};
for (const [k, v] of Object.entries(raw)) summary[k] = summarize(v);

const derived = {
  note: "Derived deltas from p50 medians (not separately instrumented inside amu-cli)",
  pin_check_plus_single_check_p50_ms: Number((summary["1-mod check"].p50_ms - summary["1-mod --help"].p50_ms).toFixed(3)),
  lock61_scan_hash_vs_1mod_p50_ms: Number((summary["61-mod --source-lock warm-hit"].p50_ms - summary["1-mod compile warm-hit"].p50_ms).toFixed(3)),
  sp61_vs_lock61_delta_p50_ms: Number((summary["61-mod --source-path warm-hit"].p50_ms - summary["61-mod --source-lock warm-hit"].p50_ms).toFixed(3)),
  root_pipeline_sum_p50_ms: Number((
    summary["phase: root compile 61-mod (FD3)"].p50_ms +
    summary["phase: extract-native 61-mod"].p50_ms +
    summary["phase: packager 61-mod"].p50_ms +
    summary["phase: codesign ad-hoc 61-mod"].p50_ms
  ).toFixed(3)),
};

const counts = {
  warm_hit_61: { typecheck_modules: 0, codegen_regen_modules: 0, relink_count: 0 },
  fresh_61: { typecheck_modules: 61, codegen_regen_modules: 61, relink_count: 1 },
  leaf_edit_miss_store_61: {
    typecheck_modules: 61, codegen_regen_modules: 61, relink_count: 1,
    note: "KPC1 whole-artifact cache; per-module KSEEDO1 awaits Phase 3 drv-pj-emitmod io-write-bytes fix",
  },
};

const report = {
  schema: "kotoba-1063.final-bench.v1",
  status: "final-post-1062-opt2_d4-repin",
  run_id: "amu-helium-20261221T1024Z",
  timestamp: new Date().toISOString(),
  trials_per_workload: trials,
  warmup_per_workload: warmup,
  quiet: before.cpuBusyPct < 10 && after.cpuBusyPct < 10,
  binaries,
  kpc1_entry_bytes: kpcInfo,
  host_before: before,
  host_after: after,
  counts,
  summary,
  derived_deltas: derived,
  raw_trials: raw,
};

mkdirSync(resolve(outJson, ".."), { recursive: true });
writeFileSync(outJson, JSON.stringify(report, null, 2) + "\n");
console.log(`WROTE ${outJson}`);
console.log("DERIVED:", JSON.stringify(derived, null, 2));
console.log(`LOAD BEFORE=${JSON.stringify(before.loadavg)} CPU=${before.cpuBusyPct}% | AFTER=${JSON.stringify(after.loadavg)} CPU=${after.cpuBusyPct}% | QUIET=${report.quiet}`);
