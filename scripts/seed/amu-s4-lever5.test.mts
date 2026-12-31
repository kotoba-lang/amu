// KOTOBA-1045 amu-s4 Lever 5 verification suite (x86_64-linux static):
// - Positive: 3-slot register-prioritized vcache, leaf-safe inline OP-VEC (n=0,4,8,16) with r11 fuel,
//   leaf-safe inline RT-VECTOR-CONJ (slot 160) with r11 fuel, 32-byte anti-straddle padding in xg-rotate
// - Fail-closed negative controls (executed on gad):
//   - forked non-tail vector-conj preserves prior prefix (rmap bit 32 shared-mark + slow-path copy)
//   - vector-conj inside arena-scope on outer vector preserves outer vector across scope exit (j3 fallback)
//   - vector-conj followed by vector-assoc triggers copy-on-own and preserves shared prefix
//   - OP-VEC with n = 20 (> 16) cleanly falls back to xr-vec with exact parity
//   - out-of-bounds vector-at across all 3 cached vectors traps with exit 120 (SIGILL)
//
// Run: node --experimental-strip-types --test --test-concurrency=1 scripts/seed/amu-s4-lever5.test.mts

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { runNativeRoot } from "./defcid-cache-bench.mts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const AMU_ROOT = path.join(ROOT, "seed/bootstrap/aarch64-macos/amu-full-root.macho");
const GAD_HOST = "gad@100.82.98.110";
const SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4"];

function runCmd(bin: string, args: readonly string[], cwd: string): { stdout: string; stderr: string; status: number } {
  try {
    const out = execFileSync(bin, [...args], { cwd, encoding: "utf8", timeout: 120_000, maxBuffer: 32 * 1024 * 1024 });
    return { stdout: out, stderr: "", status: 0 };
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      stdout: typeof e.stdout === "string" ? e.stdout : "",
      stderr: typeof e.stderr === "string" ? e.stderr : String(err),
      status: typeof e.status === "number" ? e.status : 1,
    };
  }
}

function findLlvmObjdump(): string {
  for (const cand of [
    "/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-objdump",
    "/opt/homebrew/opt/llvm/bin/llvm-objdump",
    "llvm-objdump",
  ]) {
    if (runCmd(cand, ["--version"], ROOT).status === 0) return cand;
  }
  throw new Error("llvm-objdump not found");
}

function fnDisasm(dis: string, name: string): string {
  const i = dis.indexOf(`<${name}>:`);
  assert.ok(i >= 0, `expected <${name}>: in disassembly`);
  const j = dis.indexOf(">:\n", i + name.length + 3);
  return dis.slice(i, j < 0 ? undefined : j);
}

let cachedGad: boolean | null = null;
function canReachGad(): boolean {
  if (cachedGad !== null) return cachedGad;
  cachedGad = runCmd("ssh", [...SSH_OPTS, GAD_HOST, "true"], ROOT).status === 0;
  return cachedGad;
}

function runElfsOnGad(work: string, elfs: readonly string[]): Map<string, { status: number; stdout: string; stderr: string }> {
  const remoteDir = execFileSync("ssh", [...SSH_OPTS, GAD_HOST, "mktemp -d /tmp/amu-l5-test.XXXXXX"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 20_000,
  }).trim();
  assert.ok(remoteDir.startsWith("/tmp/amu-l5-test."), `unexpected remote dir: ${remoteDir}`);
  try {
    execFileSync("scp", ["-q", ...SSH_OPTS, ...elfs.map((f) => path.join(work, f)), `${GAD_HOST}:${remoteDir}/`], {
      cwd: ROOT,
      timeout: 60_000,
    });
    const py = [
      "import json, os, subprocess",
      "from pathlib import Path",
      `d = Path(${JSON.stringify(remoteDir)})`,
      `names = ${JSON.stringify([...elfs])}`,
      "out = {}",
      "for n in names:",
      "    p = d / n",
      "    os.chmod(p, 0o755)",
      '    r = subprocess.run([str(p)], env={"PATH": "/usr/bin:/bin", "KEXE_STRUCTURED_REPORT": "1"}, capture_output=True, text=True, timeout=30)',
      '    out[n] = {"status": r.returncode, "stdout": r.stdout, "stderr": r.stderr}',
      "print(json.dumps(out))",
    ].join("\n");
    const raw = execFileSync("ssh", [...SSH_OPTS, GAD_HOST, "python3", "-"], {
      cwd: ROOT,
      input: py,
      encoding: "utf8",
      timeout: 90_000,
    });
    const parsed = JSON.parse(raw) as Record<string, { status: number; stdout: string; stderr: string }>;
    return new Map(Object.entries(parsed));
  } finally {
    runCmd("ssh", [...SSH_OPTS, GAD_HOST, "rm", "-rf", remoteDir], ROOT);
  }
}

function parseResult(stdout: string): bigint {
  const m = stdout.match(/:status :ok :result (-?\d+)/);
  assert.ok(m, `missing structured result in stdout: ${stdout}`);
  return BigInt(m[1]);
}

function compileStatic(work: string, stem: string, source: string): string {
  writeFileSync(path.join(work, `${stem}.kotoba`), source);
  const r = runNativeRoot(AMU_ROOT, work, [
    "compile",
    `${stem}.kotoba`,
    "--target",
    "x86_64-linux",
    "--output",
    `${stem}.elf`,
    "--format",
    "static",
  ]);
  assert.equal(r.status, 0, `${stem}.kotoba compile failed: ${r.stderr}`);
  return `${stem}.elf`;
}

describe("KOTOBA-1045 amu-s4 Lever 5: 3-slot vcache, inline OP-VEC/conj, 32B anti-straddle", () => {
  it("verifies positive codegen invariants (3-slot vcache, leaf OP-VEC/conj, 32B anti-straddle)", () => {
    const objdump = findLlvmObjdump();
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-l5-pos-"));
    try {
      const elf = compileStatic(
        work,
        "pos",
        [
          "(ns l5-pos (:export [main]))",
          "(defn- mk [n :i64] :vector-i64",
          "  (loop [i 0 v []] (if (= i n) v (recur (+ i 1) (vector-conj v (+ (* i 3) 1))))))",
          "(defn- tri-sum [a :vector-i64 b :vector-i64 c :vector-i64 n :i64] :i64",
          "  (loop [i 0 s 0]",
          "    (if (= i n) s",
          "      (recur (+ i 1) (+ s (+ (vector-at a i) (+ (vector-at b i) (vector-at c i))))))))",
          "(defn- vec-pack [x :i64] :i64",
          "  (loop [i 0 acc 0]",
          "    (if (= i 8) acc",
          "      (let [v4 [x (+ x 1) (+ x 2) i]",
          "            v8 [x i (+ x i) (+ i 1) (+ x 2) (+ i 2) (+ x 3) (+ i 3)]",
          "            v16 [i 1 2 3 4 5 6 7 8 9 10 11 12 13 14 x]]",
          "        (recur (+ i 1) (+ acc (+ (vector-at v4 3) (+ (vector-at v8 2) (vector-at v16 15)))))))))",
          "(defn- rot16 [] :i64 (loop [t 0 s 0] (if (= t 16) s (recur (+ t 1) (+ s (* t t))))))",
          "(defn main [] :i64",
          "  (let [a (mk 16) b (mk 16) c (mk 16)]",
          "    (+ (* 100000 (tri-sum a b c 16)) (+ (* 1000 (vec-pack 5)) (rot16)))))",
        ].join("\n"),
      );
      const dis = runCmd(objdump, ["-d", path.join(work, elf)], work);
      assert.equal(dis.status, 0, dis.stderr);

      // mk: leaf with r11 fuel + inline OP-RT 160 counters (0x500 / 0x508)
      const mk = fnDisasm(dis.stdout, "mk");
      assert.match(mk, /movq\s+0x8\(%r9\),\s*%r11/, "mk must hold fuel in r11 (leaf)");
      assert.match(mk, /incq\s+0x500\(%r9\)/, "mk must inline conj counter increment");
      assert.match(mk, /incq\s+0x508\(%r9\)/, "mk must inline conj-tail counter increment");
      assert.match(mk, /btrq\s+\$0x20,\s*%rcx/, "mk must check rmap shared bit 32");

      // tri-sum: 3 cached vectors all loaded via non-rax registers (fast + slow clones under Lever 6)
      const tri = fnDisasm(dis.stdout, "tri-sum");
      const bases = [...tri.matchAll(/movq\s+\(%(r\w+),%r\w+,8\),\s*%r\w+/g)].map((m) => m[1]);
      assert.ok(bases.length >= 3 && bases.every((b) => b !== "rax"), `expected >=3 register-held vcache bases (all non-rax), got ${JSON.stringify(bases)}`);

      // vec-pack: leaf with r11 fuel + inline OP-VEC allocation (zero callq *0xd0 on hot path; cold fallback preserves it)
      const vp = fnDisasm(dis.stdout, "vec-pack");
      assert.match(vp, /movq\s+0x8\(%r9\),\s*%r11/, "vec-pack must stay a leaf with r11 fuel");
      assert.match(vp, /movq\s+0x440\(%r9\),\s*%r10/, "vec-pack must inline items_used read");

      // rot16: rotated back-edge cmp+jcc must not straddle a 32-byte boundary
      const rot = fnDisasm(dis.stdout, "rot16");
      const ms = [...rot.matchAll(/([0-9a-f]+):\s+((?:[0-9a-f]{2}\s)+)\s*cmpq\s+\$0x10,\s*%r\w+\n\s+([0-9a-f]+):\s+((?:[0-9a-f]{2}\s)+)\s*(?:jne|je)\s+0x([0-9a-f]+)/g)];
      assert.ok(ms.length >= 2, `rot16 must keep ADR 0426 head + back-edge cmpq $0x10, got ${ms.length}`);
      const backs = ms.filter((m) => parseInt(m[5], 16) < parseInt(m[1], 16));
      assert.ok(backs.length >= 1, "rot16 must have at least 1 rotated backward back-edge");
      for (const back of backs) {
        const a0 = parseInt(back[1], 16);
        const a1 = parseInt(back[3], 16);
        const nb1 = back[4].trim().split(/\s+/).length;
        assert.equal(a0 >> 5, (a1 + nb1 - 1) >> 5, `rotated back-edge straddles 32B boundary: 0x${a0.toString(16)}..0x${(a1 + nb1 - 1).toString(16)}`);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("executes positive cases and fail-closed negative controls on gad", (t) => {
    if (!canReachGad()) {
      assert.notEqual(process.env.AMU_REQUIRE_GAD, "1");
      t.skip("gad unreachable");
      return;
    }
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-l5-neg-"));
    try {
      const elfs = [
        // Positive combined check (3-slot vcache + inline OP-VEC 4/8/16 + OP-RT 160)
        compileStatic(
          work,
          "pos_run",
          [
            "(ns l5-pos (:export [main]))",
            "(defn- mk [n :i64] :vector-i64",
            "  (loop [i 0 v []] (if (= i n) v (recur (+ i 1) (vector-conj v (+ (* i 3) 1))))))",
            "(defn- tri-sum [a :vector-i64 b :vector-i64 c :vector-i64 n :i64] :i64",
            "  (loop [i 0 s 0]",
            "    (if (= i n) s",
            "      (recur (+ i 1) (+ s (+ (vector-at a i) (+ (vector-at b i) (vector-at c i))))))))",
            "(defn- vec-pack [x :i64] :i64",
            "  (loop [i 0 acc 0]",
            "    (if (= i 8) acc",
            "      (let [v4 [x (+ x 1) (+ x 2) i]",
            "            v8 [x i (+ x i) (+ i 1) (+ x 2) (+ i 2) (+ x 3) (+ i 3)]",
            "            v16 [i 1 2 3 4 5 6 7 8 9 10 11 12 13 14 x]]",
            "        (recur (+ i 1) (+ acc (+ (vector-at v4 3) (+ (vector-at v8 2) (vector-at v16 15)))))))))",
            "(defn main [] :i64",
            "  (let [a (mk 16) b (mk 16) c (mk 16)]",
            "    (+ (* 1000 (tri-sum a b c 16)) (vec-pack 5))))",
          ].join("\n"),
        ),
        // Negative control 1: forked non-tail vector-conj preserves both branches
        compileStatic(
          work,
          "neg_fork_conj",
          [
            "(ns l5-fork (:export [main]))",
            "(defn main [] :i64",
            "  (let [v [10 20 30]",
            "        a (vector-conj v 41)",
            "        b (vector-conj v 99)]",
            "    (+ (* 1000 (vector-at a 3)) (+ (* 10 (vector-at b 3)) (vector-at v 2)))))",
          ].join("\n"),
        ),
        // Negative control 2: vector-conj inside arena-scope on outer vector preserves outer vector across exit
        compileStatic(
          work,
          "neg_scope_conj",
          [
            "(ns l5-scope (:export [main]))",
            "(defn main [] :i64",
            "  (let [outer [1 2 3]",
            "        inner (arena-scope (let [x (vector-conj outer 77)] (vector-at x 3)))]",
            "    (+ (* 1000 inner) (+ (* 100 (vector-count outer)) (vector-at (vector-conj outer 88) 3)))))",
          ].join("\n"),
        ),
        // Negative control 3: inline vector-conj followed by vector-assoc! (slot 248 own) preserves shared prefix
        compileStatic(
          work,
          "neg_conj_own",
          [
            "(ns l5-own (:export [main]))",
            "(defn main [] :i64",
            "  (let [v (vector-conj (vector-conj [] 11) 22)",
            "        w (vector-conj v 33)",
            "        _ (vector-assoc! w 0 99)]",
            "    (+ (* 10000 (vector-at v 0)) (+ (* 100 (vector-at w 2)) (vector-at w 0)))))",
          ].join("\n"),
        ),
        // Negative control 4: OP-VEC with n = 20 (> 16) cleanly falls back to xr-vec
        compileStatic(
          work,
          "neg_vec20",
          [
            "(ns l5-v20 (:export [main]))",
            "(defn- make20 [x :i64] :vector-i64",
            "  [x 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 (+ x 19)])",
            "(defn main [] :i64",
            "  (let [v (make20 5)]",
            "    (+ (* 100 (vector-at v 0)) (vector-at v 19))))",
          ].join("\n"),
        ),
        // Negative control 5: OOB on 3rd cached vector still traps with exit 120 (SIGILL)
        compileStatic(
          work,
          "neg_vcache3_oob",
          [
            "(ns l5-oob3 (:export [main]))",
            "(defn- tri-oob [a :vector-i64 b :vector-i64 c :vector-i64 n :i64] :i64",
            "  (loop [i 0 s 0]",
            "    (if (= i n) s",
            "      (recur (+ i 1) (+ s (+ (vector-at a i) (+ (vector-at b i) (vector-at c i))))))))",
            "(defn main [] :i64 (tri-oob [1 2 3] [4 5 6] [7 8] 3))",
          ].join("\n"),
        ),
      ];

      const res = runElfsOnGad(work, elfs);
      // tri-sum: 3 * sum_{i=0..15}(3i+1) = 3 * 376 = 1128
      // vec-pack(5): sum_{i=0..7}(i + (5+i) + 5) = 28 + 68 + 40 = 136
      assert.equal(parseResult(res.get("pos_run.elf")!.stdout), 1128136n);
      assert.equal(parseResult(res.get("neg_fork_conj.elf")!.stdout), 42020n);
      assert.equal(parseResult(res.get("neg_scope_conj.elf")!.stdout), 77388n);
      assert.equal(parseResult(res.get("neg_conj_own.elf")!.stdout), 113399n);
      assert.equal(parseResult(res.get("neg_vec20.elf")!.stdout), 524n);
      const oob = res.get("neg_vcache3_oob.elf")!;
      assert.equal(oob.status, 120, `expected exit 120 SIGILL trap, got ${oob.status}: ${oob.stderr}`);
      assert.match(oob.stderr, /KEXE_TRAP \{:kind :signal :signal :SIGILL\}/);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
