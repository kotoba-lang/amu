// KOTOBA-1045 amu-s4 Lever 7 verification suite (x86_64-linux static):
// - Positive codegen invariants (llvm-objdump):
//   - xg-va-opt + leaf-safe slot 209: testb $0x1, -0x4(%rax,%r10,8) and zero movdqu in single-user
//     vector-assoc loops (build-freq, huffman-cost, sift-gap patterns)
//   - 4x counted loop unrolling (u4?): testb $0x3, %r10b guard + >=4 vector loads before single back-edge
//   - OP-CMP + OP-UN NOT + OP-BIN AND/OR fusion: setne %al, setg %cl + movzbl %cl, %ecx + andq %rcx, %rax,
//     zero xorq $0x1, %rax (find-min-idx pattern)
//   - Pre-loop Vmod==2 vcache: prologue cmpq 0x430(%r9), %rax prefill on a pre-loop constructed vector
// - Positive execution and 12 fail-closed negative controls (executed on gad):
//   1. let alias b=a, vector-assoc b, read a (a unchanged)
//   2. reverse let alias b=a, vector-assoc a, read b (b unchanged)
//   3. forked vector-conj + vector-assoc on same base vector (both unchanged)
//   4. reverse vector-assoc + vector-conj on same base vector (both unchanged)
//   5. vector-drop + vector-assoc aliasing (both unchanged)
//   6. duplicate call args (f a a) (a unchanged)
//   7. multi-caller function (one caller drops arg, another keeps arg live -> live caller unchanged)
//   8. conditional/unknown-provenance vector (if (> k 0) a b) followed by vector-assoc (aliased vectors unchanged)
//   9. loop-carried (recur 1 a a) aliasing across vector-assoc
//  10. arena-scope outer vector preserved across inner vector-assoc/conj
//  11. promoted slot 209 vector-assoc OOB index (-1 and len) traps exit 120 (SIGILL)
//  12. 4x unroll non-multiple-of-4 (0, 3, 7, 15 iters) + exact KEXE_FUEL (used ok, used-1 stops)
//      + OP-CMP/OP-UN NOT/OP-BIN AND/OR signed-boundary & 64-bit value parity
//
// Run: node --experimental-strip-types --test --test-concurrency=1 scripts/seed/amu-s4-lever7.test.mts

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

type GadRun = { status: number; stdout: string; stderr: string };

function runElfsOnGad(
  work: string,
  elfs: readonly string[],
  fuelTests: readonly string[],
): { results: Map<string, GadRun>; fuel: Map<string, { full: GadRun; exact: GadRun; minus1: GadRun; used: number }> } {
  const remoteDir = execFileSync("ssh", [...SSH_OPTS, GAD_HOST, "mktemp -d /tmp/amu-l7-test.XXXXXX"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 20_000,
  }).trim();
  assert.ok(remoteDir.startsWith("/tmp/amu-l7-test."), `unexpected remote dir: ${remoteDir}`);
  try {
    const tarGz = execFileSync("tar", ["-czf", "-", "-C", work, ...elfs], {
      cwd: ROOT,
      maxBuffer: 64 * 1024 * 1024,
      timeout: 30_000,
    });
    execFileSync("ssh", [...SSH_OPTS, GAD_HOST, "tar", "-xzf", "-", "-C", remoteDir], {
      cwd: ROOT,
      input: tarGz,
      timeout: 120_000,
    });
    const py = [
      "import json, os, re, subprocess",
      "from pathlib import Path",
      `d = Path(${JSON.stringify(remoteDir)})`,
      `names = ${JSON.stringify([...elfs])}`,
      `fuel_names = ${JSON.stringify([...fuelTests])}`,
      "def run_one(p, fuel=None):",
      '    env = {"PATH": "/usr/bin:/bin", "KEXE_STRUCTURED_REPORT": "1"}',
      '    if fuel is not None: env["KEXE_FUEL"] = str(fuel)',
      "    r = subprocess.run([str(p)], env=env, capture_output=True, text=True, timeout=30)",
      '    return {"status": r.returncode, "stdout": r.stdout, "stderr": r.stderr}',
      "out = {}",
      "for n in names:",
      "    p = d / n",
      "    os.chmod(p, 0o755)",
      "    out[n] = run_one(p)",
      "fuel_out = {}",
      "for n in fuel_names:",
      "    full = out[n]",
      '    m = re.search(r":initial\\s+(\\d+)\\s+:remaining\\s+(\\d+)", full["stdout"])',
      '    if not m:',
      '        fuel_out[n] = {"full": full, "exact": full, "minus1": full, "used": -1}',
      "    else:",
      "        used = int(m.group(1)) - int(m.group(2))",
      "        p = d / n",
      '        fuel_out[n] = {"full": full, "exact": run_one(p, used), "minus1": run_one(p, max(0, used - 1)), "used": used}',
      'print(json.dumps({"results": out, "fuel": fuel_out}))',
    ].join("\n");
    const raw = execFileSync("ssh", [...SSH_OPTS, GAD_HOST, "python3", "-"], {
      cwd: ROOT,
      input: py,
      encoding: "utf8",
      timeout: 120_000,
    });
    const parsed = JSON.parse(raw) as {
      results: Record<string, GadRun>;
      fuel: Record<string, { full: GadRun; exact: GadRun; minus1: GadRun; used: number }>;
    };
    return { results: new Map(Object.entries(parsed.results)), fuel: new Map(Object.entries(parsed.fuel)) };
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

describe("KOTOBA-1045 amu-s4 Lever 7: slot 209 vector-assoc, 4x unroll, cmp-bin fusion, pre-loop vcache", () => {
  it("verifies positive codegen invariants (slot 209, zero movdqu, u4 unroll, cmp-bin fusion, pre-loop vcache)", () => {
    const objdump = findLlvmObjdump();
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-l7-pos-"));
    try {
      const elf = compileStatic(
        work,
        "pos",
        [
          "(ns l7-pos (:export [main]))",
          "(defn- zero-vec [n :i64] :vector-i64",
          "  (loop [i 0 v []] (if (= i n) v (recur (+ i 1) (vector-conj v 0)))))",
          "(defn- build-freq [seed :i64] :vector-i64",
          "  (loop [i 0 s seed v (zero-vec 32)]",
          "    (if (= i 32) v",
          "      (let [ns (bit-and (+ (* s 1103515245) 12345) 2147483647)",
          "            w (+ 1 (bit-and (u64-shift-right ns 13) 255))]",
          "        (recur (+ i 1) ns (vector-assoc v i (+ w (* i 7))))))))",
          "(defn- find-min-idx [v :vector-i64 n :i64 skip :i64] :i64",
          "  (loop [i 0 best-i -1 best-v 9223372036854775807]",
          "    (if (= i n) best-i",
          "      (let [val (vector-at v i)]",
          "        (if (and (not= i skip) (> val 0) (< val best-v))",
          "          (recur (+ i 1) i val)",
          "          (recur (+ i 1) best-i best-v))))))",
          "(defn- huffman-cost [freq :vector-i64] :i64",
          "  (loop [step 0 v freq total 0]",
          "    (if (= step 31) total",
          "      (let [i1 (find-min-idx v 32 -1)",
          "            i2 (find-min-idx v 32 i1)",
          "            merged (+ (vector-at v i1) (vector-at v i2))",
          "            v1 (vector-assoc v i1 merged)",
          "            v2 (vector-assoc v1 i2 0)]",
          "        (recur (+ step 1) v2 (+ total merged))))))",
          "(defn- sift-gap [v :vector-i64 i :i64 gap :i64 key :i64] :vector-i64",
          "  (loop [j i arr v]",
          "    (if (< j gap) (vector-assoc arr j key)",
          "      (let [prev (vector-at arr (- j gap))]",
          "        (if (> prev key) (recur (- j gap) (vector-assoc arr j prev))",
          "          (vector-assoc arr j key))))))",
          "(defn- fir-tap [sig :vector-i64 coeffs :vector-i64 base :i64 bias :i64] :i64",
          "  (loop [t 0 sum 0]",
          "    (if (= t 16) sum",
          "      (let [idx (bit-and (+ base t) 127)",
          "            s (+ (vector-at sig idx) bias)",
          "            c (vector-at coeffs t)]",
          "        (recur (+ t 1) (+ sum (* s c)))))))",
          "(defn main [] :i64",
          "  (let [freq (build-freq 997)",
          "        cost (huffman-cost freq)",
          "        sig (loop [i 0 v []] (if (= i 128) v (recur (+ i 1) (vector-conj v (+ i 1)))))",
          "        coeffs (loop [i 0 v []] (if (= i 16) v (recur (+ i 1) (vector-conj v (+ (* i 2) 1)))))",
          "        sw (loop [r 0 acc 0] (if (= r 8) acc (recur (+ r 1) (+ acc (vector-at sig (bit-and (* r 13) 127))))))",
          "        sf (sift-gap (zero-vec 8) 6 2 5)]",
          "    (+ cost (+ (fir-tap sig coeffs 7 3) (+ sw (vector-at sf 6))))))",
        ].join("\n"),
      );
      const dis = runCmd(objdump, ["-d", path.join(work, elf)], work);
      assert.equal(dis.status, 0, dis.stderr);

      // slot 209 ownership guard + zero movdqu in single-user vector-assoc loops
      for (const fn of ["build-freq", "huffman-cost", "sift-gap"]) {
        const d = fnDisasm(dis.stdout, fn);
        assert.match(d, /testb\s+\$0x1,\s*-0x4\(%rax,%r10,8\)/, `${fn} must emit leaf-safe slot 209 ownership check`);
        assert.doesNotMatch(d, /\bmovdqu\b/, `${fn} must not emit movdqu vector-copy on promoted single-user vector-assoc`);
      }

      // 4x counted loop unrolling in fir-tap (Lever 7 runtime divisibility guard, Lever 8 static 4x stride, or Lever 9 full-u? 16x unroll)
      const ft = fnDisasm(dis.stdout, "fir-tap");
      assert.match(ft, /testb\s+\$0x3,\s*%r10b|addq\s+\$0x4,\s*%r\w+|movq\s+0x78\(%r\w+\),\s*%rax/, "fir-tap must emit 4x unroll guard, static 4x stride, or full-u? 16x unroll");
      const ftLoads = ft.match(/movq\s+(?:0x[0-9a-f]+)?\(%r\w+,%r\w+,8\),/g) ?? [];
      assert.ok(ftLoads.length >= 8, `fir-tap 4x unroll must emit >=8 vector loads (2x4 unrolled), got ${ftLoads.length}`);

      // OP-CMP + OP-UN NOT + OP-BIN AND/OR fusion in find-min-idx
      // Lever 7 emitted movzbl %cl,%ecx + andq %rcx,%rax; Lever 8 S[204] bool-%rax tracking tightens it to andb %cl,%al.
      const fm = fnDisasm(dis.stdout, "find-min-idx");
      assert.match(fm, /\bsetne\s+%al\b/, "find-min-idx must fold (not= i skip) into setne %al");
      assert.match(fm, /\bsetg\s+%cl\b/, "find-min-idx must fuse (> val 0) into setg %cl");
      assert.match(fm, /\bmovzbl\s+%cl,\s*%ecx\b|\bandb\s+%cl,\s*%al\b/, "find-min-idx must fuse boolean AND via movzbl+andq or S[204] andb %cl, %al");
      assert.match(fm, /\bandq\s+%rcx,\s*%rax\b|\bandb\s+%cl,\s*%al\b/, "find-min-idx must fuse AND directly into %rax/%al");
      assert.doesNotMatch(fm, /\bxorq\s+\$0x1,\s*%rax\b/, "find-min-idx must not emit xorq $0x1, %rax");

      // Pre-loop Vmod==2 vcache prologue prefill in main
      const mn = fnDisasm(dis.stdout, "main");
      assert.match(mn, /cmpq\s+0x430\(%r9\),\s*%rax/, "main must prefill vcache for pre-loop constructed vector (Vmod==2)");

      // Post-setup xg-il-fn inlining (<= 2 back-edges): sglib-hash inlines both hash-find and bsearch into main
      const sgElf = compileStatic(work, "sg", readFileSync(path.join(ROOT, "bench/embench/release-cli-suite/sglib-hash.kotoba"), "utf8"));
      const sgDis = runCmd(objdump, ["-d", path.join(work, sgElf)], work);
      assert.equal(sgDis.status, 0, sgDis.stderr);
      const sgMain = fnDisasm(sgDis.stdout, "main");
      assert.match(sgMain, /callq\s+[^\n]*<build-sorted>/, "sglib-hash main must still call build-sorted");
      assert.match(sgMain, /callq\s+[^\n]*<build-htable>/, "sglib-hash main must still call build-htable");
      assert.doesNotMatch(sgMain, /callq\s+[^\n]*<hash-find>/, "sglib-hash main must inline hash-find");
      assert.doesNotMatch(sgMain, /callq\s+[^\n]*<bsearch>/, "sglib-hash main must inline bsearch");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("executes 12 fail-closed negative controls on gad", (t) => {
    if (!canReachGad()) {
      assert.notEqual(process.env.AMU_REQUIRE_GAD, "1");
      t.skip("gad unreachable");
      return;
    }
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-l7-neg-"));
    try {
      const elfs = [
        // 1. let alias b=a, vector-assoc b, read a
        compileStatic(
          work,
          "neg1_let_alias",
          [
            "(ns l7-n1 (:export [main]))",
            "(defn main [] :i64",
            "  (let [a [10 20 30 40] b a c (vector-assoc b 1 99)]",
            "    (+ (* 1000 (vector-at a 1)) (vector-at c 1))))",
          ].join("\n"),
        ),
        // 2. reverse let alias b=a, vector-assoc a, read b
        compileStatic(
          work,
          "neg2_rev_alias",
          [
            "(ns l7-n2 (:export [main]))",
            "(defn main [] :i64",
            "  (let [a [10 20 30 40] b a c (vector-assoc a 1 88)]",
            "    (+ (* 1000 (vector-at b 1)) (vector-at c 1))))",
          ].join("\n"),
        ),
        // 3. forked vector-conj + vector-assoc on same base vector
        compileStatic(
          work,
          "neg3_conj_assoc",
          [
            "(ns l7-n3 (:export [main]))",
            "(defn main [] :i64",
            "  (let [a [1 2 3] b (vector-conj a 4) c (vector-assoc a 0 9)]",
            "    (+ (* 10000 (vector-at a 0)) (+ (* 1000 (vector-at b 0)) (+ (* 100 (vector-at b 3)) (vector-at c 0))))))",
          ].join("\n"),
        ),
        // 4. reverse vector-assoc + vector-conj on same base vector
        compileStatic(
          work,
          "neg4_assoc_conj",
          [
            "(ns l7-n4 (:export [main]))",
            "(defn main [] :i64",
            "  (let [a [1 2 3] c (vector-assoc a 0 9) b (vector-conj a 4)]",
            "    (+ (* 10000 (vector-at a 0)) (+ (* 1000 (vector-at b 0)) (+ (* 100 (vector-at b 3)) (vector-at c 0))))))",
          ].join("\n"),
        ),
        // 5. vector-drop + vector-assoc aliasing
        compileStatic(
          work,
          "neg5_drop_assoc",
          [
            "(ns l7-n5 (:export [main]))",
            "(defn main [] :i64",
            "  (let [a [1 2 3 4] b (vector-drop a 1) c (vector-assoc a 2 77)]",
            "    (+ (* 10000 (vector-at a 2)) (+ (* 1000 (vector-at b 1)) (+ (* 100 (vector-count b)) (vector-at c 2))))))",
          ].join("\n"),
        ),
        // 6. duplicate call args (f a a)
        compileStatic(
          work,
          "neg6_dup_args",
          [
            "(ns l7-n6 (:export [main]))",
            "(defn- f [x :vector-i64 y :vector-i64] :i64",
            "  (let [z (vector-assoc x 0 55)]",
            "    (+ (* 100 (vector-at y 0)) (vector-at z 0))))",
            "(defn main [] :i64 (let [a [7 8 9]] (f a a)))",
          ].join("\n"),
        ),
        // 7. multi-caller function: one caller drops arg, another keeps arg live
        compileStatic(
          work,
          "neg7_multi_caller",
          [
            "(ns l7-n7 (:export [main]))",
            "(defn- upd [v :vector-i64] :vector-i64 (vector-assoc v 1 42))",
            "(defn main [] :i64",
            "  (let [r1 (vector-at (upd [1 2 3]) 1)",
            "        a [10 20 30]",
            "        b (upd a)",
            "        r2 (+ (* 100 (vector-at a 1)) (vector-at b 1))]",
            "    (+ r1 r2)))",
          ].join("\n"),
        ),
        // 8. conditional/unknown-provenance vector followed by vector-assoc
        compileStatic(
          work,
          "neg8_cond_vec",
          [
            "(ns l7-n8 (:export [main]))",
            "(defn- pick [k :i64 a :vector-i64 b :vector-i64] :vector-i64 (if (> k 0) a b))",
            "(defn main [] :i64",
            "  (let [a [11 22 33] b [44 55 66]",
            "        p (pick 1 a b)",
            "        q (vector-assoc p 1 99)]",
            "    (+ (* 10000 (vector-at a 1)) (+ (* 100 (vector-at p 1)) (vector-at q 1)))))",
          ].join("\n"),
        ),
        // 9. loop-carried (recur 1 a a) aliasing across vector-assoc
        compileStatic(
          work,
          "neg9_recur_alias",
          [
            "(ns l7-n9 (:export [main]))",
            "(defn main [] :i64",
            "  (loop [i 0 a [1 2 3] b [4 5 6]]",
            "    (cond (= i 0) (recur 1 a a)",
            "          (= i 1) (recur 2 (vector-assoc a 0 99) b)",
            "          :else (+ (* 100 (vector-at b 0)) (vector-at a 0)))))",
          ].join("\n"),
        ),
        // 10. arena-scope outer vector preserved across inner vector-assoc/conj
        compileStatic(
          work,
          "neg10_arena_scope",
          [
            "(ns l7-n10 (:export [main]))",
            "(defn main [] :i64",
            "  (let [outer [10 20 30]",
            "        inner (arena-scope (let [x (vector-assoc outer 1 77) y (vector-conj outer 88)] (+ (vector-at x 1) (vector-at y 3))))]",
            "    (+ (* 1000 inner) (+ (* 100 (vector-count outer)) (vector-at outer 1)))))",
          ].join("\n"),
        ),
        // 11a. promoted slot 209 vector-assoc OOB index -1 traps exit 120
        compileStatic(
          work,
          "neg11_oob_neg",
          [
            "(ns l7-n11a (:export [main]))",
            "(defn- zero-vec [n :i64] :vector-i64 (loop [i 0 v []] (if (= i n) v (recur (+ i 1) (vector-conj v 0)))))",
            "(defn- run-bad [idx :i64] :vector-i64",
            "  (loop [i 0 v (zero-vec 32)] (if (= i 4) v (recur (+ i 1) (vector-assoc v (if (= i 2) idx i) 9)))))",
            "(defn main [] :i64 (vector-at (run-bad -1) 0))",
          ].join("\n"),
        ),
        // 11b. promoted slot 209 vector-assoc OOB index len traps exit 120
        compileStatic(
          work,
          "neg11_oob_len",
          [
            "(ns l7-n11b (:export [main]))",
            "(defn- zero-vec [n :i64] :vector-i64 (loop [i 0 v []] (if (= i n) v (recur (+ i 1) (vector-conj v 0)))))",
            "(defn- run-bad [idx :i64] :vector-i64",
            "  (loop [i 0 v (zero-vec 32)] (if (= i 4) v (recur (+ i 1) (vector-assoc v (if (= i 2) idx i) 9)))))",
            "(defn main [] :i64 (vector-at (run-bad 32) 0))",
          ].join("\n"),
        ),
        // 12a. 4x unroll non-multiple-of-4 (0, 3, 7, 15) + cmp-bin signed/64-bit parity
        compileStatic(
          work,
          "neg12_u4_cmpbin",
          [
            "(ns l7-n12a (:export [main]))",
            "(defn- sum-n [v :vector-i64 n :i64] :i64",
            "  (loop [i 0 s 0] (if (= i n) s (recur (+ i 1) (+ s (vector-at v i))))))",
            "(defn- check-cb [a :i64 b :i64 c :i64 d :i64] :i64",
            "  (+ (if (and (not= a b) (> c 0) (< c d)) 1 0)",
            "     (+ (if (or (= a b) (not (< c d))) 2 0)",
            "        (if (and (= 1311768467463790321 1311768467463790321) (not= a b) (not (> d c))) 4 0))))",
            "(defn main [] :i64",
            "  (let [v [1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16]",
            "        s (+ (sum-n v 0) (+ (sum-n v 3) (+ (sum-n v 7) (sum-n v 15))))",
            "        c1 (check-cb 1 2 5 10)",
            "        c2 (check-cb 2 2 10 5)",
            "        c3 (check-cb -9223372036854775808 9223372036854775807 1 1)]",
            "    (+ (* 1000 s) (+ (* 100 c1) (+ (* 10 c2) c3)))))",
          ].join("\n"),
        ),
        // 12b. 4x unroll exact KEXE_FUEL boundary
        compileStatic(
          work,
          "neg12_u4_fuel",
          [
            "(ns l7-n12b (:export [main]))",
            "(defn- sum16 [v :vector-i64] :i64",
            "  (loop [i 0 s 0] (if (= i 16) s (recur (+ i 1) (+ s (vector-at v i))))))",
            "(defn main [] :i64 (sum16 [1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16]))",
          ].join("\n"),
        ),
      ];

      const { results, fuel } = runElfsOnGad(work, elfs, ["neg12_u4_fuel.elf"]);

      assert.equal(parseResult(results.get("neg1_let_alias.elf")!.stdout), 20099n);
      assert.equal(parseResult(results.get("neg2_rev_alias.elf")!.stdout), 20088n);
      assert.equal(parseResult(results.get("neg3_conj_assoc.elf")!.stdout), 11409n);
      assert.equal(parseResult(results.get("neg4_assoc_conj.elf")!.stdout), 11409n);
      assert.equal(parseResult(results.get("neg5_drop_assoc.elf")!.stdout), 33377n);
      assert.equal(parseResult(results.get("neg6_dup_args.elf")!.stdout), 755n);
      assert.equal(parseResult(results.get("neg7_multi_caller.elf")!.stdout), 2084n);
      assert.equal(parseResult(results.get("neg8_cond_vec.elf")!.stdout), 222299n);
      assert.equal(parseResult(results.get("neg9_recur_alias.elf")!.stdout), 199n);
      // outer=[10 20 30], x=[10 77 30], y=[10 20 30 88] => inner=77+88=165, count=3, outer[1]=20 => 165320
      assert.equal(parseResult(results.get("neg10_arena_scope.elf")!.stdout), 165320n);

      for (const oobName of ["neg11_oob_neg.elf", "neg11_oob_len.elf"]) {
        const r = results.get(oobName)!;
        assert.equal(r.status, 120, `${oobName} must trap exit 120, got ${r.status}: ${r.stderr}`);
        assert.match(r.stderr, /KEXE_TRAP \{:kind :signal :signal :SIGILL\}/, `${oobName} must emit SIGILL trap`);
      }

      // s = 0 + 6 + 28 + 120 = 154; c1=1, c2=2, c3=2+4=6 => 154126
      assert.equal(parseResult(results.get("neg12_u4_cmpbin.elf")!.stdout), 154126n);

      const f = fuel.get("neg12_u4_fuel.elf")!;
      assert.ok(f.used > 0, `neg12_u4_fuel.elf must report fuel used > 0, got: ${f.full.stdout}`);
      assert.equal(f.exact.status, 0, `neg12_u4_fuel.elf at exact fuel=${f.used} must succeed: ${f.exact.stderr}`);
      assert.equal(parseResult(f.exact.stdout), 136n);
      assert.notEqual(f.minus1.status, 0, `neg12_u4_fuel.elf at fuel=${f.used - 1} must stop`);
      assert.match(f.minus1.stdout + f.minus1.stderr, /fuel|budget/i, "fuel-1 must report fuel stop");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
