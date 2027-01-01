// KOTOBA-1045 amu-s4 Lever 8 verification suite (x86_64-linux static):
// - Positive codegen invariants (llvm-objdump):
//   - OP-BIN 11 mulhi64 idiom recognizer: mulq %rcx + movq %rdx, %rax in aha-mont64 montmul
//   - xg-lh-wrap + mulc LICM + lea cmovl in matmult-int dot-cell (both a & b hoisted + fuel hoisted + row-off hoisted)
//   - xg-il-fn const-arg propagation + %rcx shift-or (5-op & 7-op) + OP-VEC exit-arm fuel hoist in sha256-mix compress-block
//   - bot-u4? + skip1? across uiv-ls in edn-fir fir-tap
//   - testl on (bit-and x mask) == 0, setb/jb on unsigned u-lt, S[1]=2 post-setup leaf, lea *2/*3/*4/*5/*8/*9
//   - Perturbed mulhi64 variants (mask 4294967294, i64-shift-right, shift 31) fail closed with ZERO mulq
// - Positive execution & 12 fail-closed negative controls executed on gad:
//   1. tkind=5 aliasing overwrite before use
//   2. u4?/bot-u4? non-multiple-of-4 bound (0, 3, 7, 15), non-zero init, OOB trap (120), exact KEXE_FUEL
//   3. testl with >31-bit mask (must NOT truncate mask)
//   4. unsigned u-lt at 0, 1, -1, INT64_MIN, INT64_MAX
//   5. andb/orb with non-boolean LHS
//   6. xg-local-dead-after? live-across-branch
//   7. skip1? when s0==s or operand uses s0
//   8. S[1]=2 post-setup leaf with live value across setup call + out-of-fuel trap
//   9. xg-il-fn param/const aliasing when OP-LSET overwrites local between OP-LGET and OP-CALL
//  10. xg-lh-mslot / xg-lh-bs-rm / xg-lh-mulc / xg-lh-wrap short vector, negative shift, OOB col traps (120)
//  11. mulhi64 exact edge cases (0,0), (1,-1), (-1,-1), (INT64_MIN,INT64_MIN), (INT64_MAX,INT64_MAX), (2^32-1)^2, (2^32)^2
//  12. ADR 0400 guard: x86_64-aiueos-kernel-v1 still refuses 0xe9 and 0xf4 with E7107
//
// Run: AMU_REQUIRE_GAD=1 node --experimental-strip-types --test --test-concurrency=1 scripts/seed/amu-s4-lever8.test.mts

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
  const remoteDir = execFileSync("ssh", [...SSH_OPTS, GAD_HOST, "mktemp -d /tmp/amu-l8-test.XXXXXX"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 20_000,
  }).trim();
  assert.ok(remoteDir.startsWith("/tmp/amu-l8-test."), `unexpected remote dir: ${remoteDir}`);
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
      "    if not m:",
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

describe("KOTOBA-1045 amu-s4 Lever 8: mulhi64, wrap/mulc LICM, const-arg inline, shift-or, lea, S[1]=2", () => {
  it("verifies positive codegen invariants & perturbed mulhi64 non-matching", () => {
    const objdump = findLlvmObjdump();
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-l8-pos-"));
    try {
      // 1. aha-mont64: mulq %rcx + movq %rdx, %rax in montmul + setb/jb for unsigned u-lt
      const montElf = compileStatic(
        work,
        "mont",
        readFileSync(path.join(ROOT, "bench/embench/release-cli-suite/aha-mont64.kotoba"), "utf8"),
      );
      const montDis = runCmd(objdump, ["-d", path.join(work, montElf)], work);
      assert.equal(montDis.status, 0, montDis.stderr);
      const montFn = fnDisasm(montDis.stdout, "montmul");
      const mulqHits = montFn.match(/\bmulq\s+%rcx\b/g) ?? [];
      assert.ok(mulqHits.length >= 2, `montmul must emit >=2 mulq %rcx instructions, got ${mulqHits.length}`);
      assert.match(montFn, /\bmovq\s+%rdx,\s*%rax\b/, "montmul must move %rdx high product to %rax");
      assert.match(montFn, /\bsetb\s+%al\b|\bjb\b/, "montmul must emit unsigned setb/jb for u-lt");

      // 2. matmult-int: xg-lh-wrap + mulc LICM + fuel hoist + lea cmovl in dot-cell
      const mmElf = compileStatic(
        work,
        "mm",
        readFileSync(path.join(ROOT, "bench/embench/release-cli-suite/matmult-int.kotoba"), "utf8"),
      );
      const mmDis = runCmd(objdump, ["-d", path.join(work, mmElf)], work);
      assert.equal(mmDis.status, 0, mmDis.stderr);
      const dotFn = fnDisasm(mmDis.stdout, "dot-cell");
      assert.match(dotFn, /\bsubq\s+%r10,\s*%r11\b/, "dot-cell must hoist loop fuel decrement");
      assert.match(dotFn, /\bcmovlq?\b/, "dot-cell must emit cmovl/cmovlq for wrapped b-row");
      assert.match(dotFn, /\bleaq\s+-0x14\(%rdi\),\s*%rax\b/, "dot-cell must emit lea -0x14(%rdi), %rax in cmov arm");

      // 3. sha256-mix: OP-VEC exit-arm hoist + const-arg propagation + %rcx shift-or in compress-block
      const shaElf = compileStatic(
        work,
        "sha",
        readFileSync(path.join(ROOT, "bench/embench/release-cli-suite/sha256-mix.kotoba"), "utf8"),
      );
      const shaDis = runCmd(objdump, ["-d", path.join(work, shaElf)], work);
      assert.equal(shaDis.status, 0, shaDis.stderr);
      const cbFn = fnDisasm(shaDis.stdout, "compress-block");
      assert.match(cbFn, /\bshrq\s+\$0x6,\s*%rax\b/, "compress-block must constant-propagate ror32 shift 6");
      assert.match(cbFn, /\bshlq\s+\$0x1a,\s*%rcx\b/, "compress-block must fuse %rcx shift-or with shift 26");
      assert.match(cbFn, /\borq\s+%rcx,\s*%rax\b/, "compress-block must fuse orq %rcx, %rax");
      assert.match(cbFn, /\bsubq\s+%rax,\s*%r11\b/, "compress-block must hoist fuel decrement past OP-VEC exit arm");

      // 4. edn-fir: bot-u4? + skip1? across uiv-ls in fir-tap
      const firElf = compileStatic(
        work,
        "fir",
        readFileSync(path.join(ROOT, "bench/embench/release-cli-suite/edn-fir.kotoba"), "utf8"),
      );
      const firDis = runCmd(objdump, ["-d", path.join(work, firElf)], work);
      assert.equal(firDis.status, 0, firDis.stderr);
      const firFn = fnDisasm(firDis.stdout, "fir-tap");
      assert.match(firFn, /\baddq\s+\$0x4,\s*%rdi\b|\bmovq\s+0x78\(%r\w+\),\s*%r/, "fir-tap must advance iv once by 4 in bot-u4? unroll or fully unroll 16 taps via full-u?");
      assert.match(firFn, /\baddq\s+%rax,\s*%rsi\b/, "fir-tap must fuse skip1? accumulation across uiv-ls");

      // 5. Micropositive: testl, S[1]=2 post-setup leaf, lea *2/*3/*4/*5/*8/*9
      const microElf = compileStatic(
        work,
        "micro",
        [
          "(ns l8-micro (:export [main]))",
          "(defn- setup-val [x :i64] :i64 (+ (* x 3) 1))",
          "(defn- psl-fn [n :i64] :i64",
          "  (let [base (setup-val n)]",
          "    (loop [i 0 s base]",
          "      (if (= i n) s",
          "        (recur (+ i 1) (+ s (if (= (bit-and i 15) 0) 1 2)))))))",
          "(defn- lea-fn [x :i64] :i64",
          "  (+ (* x 2) (+ (* x 3) (+ (* x 4) (+ (* x 5) (+ (* x 8) (* x 9)))))))",
          "(defn main [] :i64 (+ (psl-fn 8) (lea-fn 7)))",
        ].join("\n"),
      );
      const microDis = runCmd(objdump, ["-d", path.join(work, microElf)], work);
      assert.equal(microDis.status, 0, microDis.stderr);
      const pslFn = fnDisasm(microDis.stdout, "psl-fn");
      assert.match(pslFn, /\btestl\s+\$0xf,/, "psl-fn must emit testl for (bit-and i 15) == 0");
      assert.match(pslFn, /\bmovq\s+0x8\(%r9\),\s*%r11\b/, "psl-fn must use S[1]=2 post-setup leaf fuel reg %r11");
      const leaFn = fnDisasm(microDis.stdout, "lea-fn");
      const leaHits = leaFn.match(/\bleaq\s+/g) ?? [];
      assert.ok(leaHits.length >= 6, `lea-fn must emit lea for *2/*3/*4/*5/*8/*9, got ${leaHits.length}`);

      // 6. Perturbed mulhi64 variants must fail closed (ZERO mulq in caller)
      const pertElf = compileStatic(
        work,
        "pert",
        [
          "(ns l8-pert (:export [main]))",
          "(defn- bad-mask [u :i64 v :i64] :i64",
          "  (let [u0 (bit-and u 4294967294) u1 (u64-shift-right u 32)",
          "        v0 (bit-and v 4294967295) v1 (u64-shift-right v 32)",
          "        t0 (* u0 v0) k0 (u64-shift-right t0 32)",
          "        t1 (+ (* u1 v0) k0) w1 (bit-and t1 4294967295) w2 (u64-shift-right t1 32)",
          "        t2 (+ (* u0 v1) w1) k1 (u64-shift-right t2 32)]",
          "    (+ (+ (* u1 v1) w2) k1)))",
          "(defn- bad-sr [u :i64 v :i64] :i64",
          "  (let [u0 (bit-and u 4294967295) u1 (i64-shift-right u 32)",
          "        v0 (bit-and v 4294967295) v1 (u64-shift-right v 32)",
          "        t0 (* u0 v0) k0 (u64-shift-right t0 32)",
          "        t1 (+ (* u1 v0) k0) w1 (bit-and t1 4294967295) w2 (u64-shift-right t1 32)",
          "        t2 (+ (* u0 v1) w1) k1 (u64-shift-right t2 32)]",
          "    (+ (+ (* u1 v1) w2) k1)))",
          "(defn- bad-sh [u :i64 v :i64] :i64",
          "  (let [u0 (bit-and u 4294967295) u1 (u64-shift-right u 31)",
          "        v0 (bit-and v 4294967295) v1 (u64-shift-right v 32)",
          "        t0 (* u0 v0) k0 (u64-shift-right t0 32)",
          "        t1 (+ (* u1 v0) k0) w1 (bit-and t1 4294967295) w2 (u64-shift-right t1 32)",
          "        t2 (+ (* u0 v1) w1) k1 (u64-shift-right t2 32)]",
          "    (+ (+ (* u1 v1) w2) k1)))",
          "(defn main [] :i64 (+ (bad-mask 7 9) (+ (bad-sr 7 9) (bad-sh 7 9))))",
        ].join("\n"),
      );
      const pertDis = runCmd(objdump, ["-d", path.join(work, pertElf)], work);
      assert.equal(pertDis.status, 0, pertDis.stderr);
      assert.doesNotMatch(fnDisasm(pertDis.stdout, "main"), /\bmulq\b/, "perturbed mulhi64 variants must NOT match mulq");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("executes 12 fail-closed negative controls on gad and verifies ADR 0400 E7107", (t) => {
    if (!canReachGad()) {
      assert.notEqual(process.env.AMU_REQUIRE_GAD, "1");
      t.skip("gad unreachable");
      return;
    }
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-l8-neg-"));
    try {
      const elfs = [
        // 1. tkind=5 aliasing overwrite before use
        compileStatic(
          work,
          "n1_tk5",
          [
            "(ns l8-n1 (:export [main]))",
            "(defn- f [n :i64] :i64",
            "  (loop [i 0 a 10 acc 0]",
            "    (if (= i n) acc",
            "      (let [ni (+ i 1) b (+ a 1)] (recur ni (+ b 2) (+ acc (+ ni a)))))))",
            "(defn main [] :i64 (f 5))",
          ].join("\n"),
        ),
        // 2a. u4?/bot-u4? non-multiple-of-4 bounds (0, 3, 7, 15) + non-zero init
        compileStatic(
          work,
          "n2a_u4",
          [
            "(ns l8-n2a (:export [main]))",
            "(defn- sum-from [v :vector-i64 start :i64 n :i64] :i64",
            "  (loop [i start s 0] (if (= i n) s (recur (+ i 1) (+ s (vector-at v i))))))",
            "(defn main [] :i64",
            "  (let [v [1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16]]",
            "    (+ (sum-from v 0 0) (+ (sum-from v 0 3) (+ (sum-from v 0 7) (+ (sum-from v 0 15) (sum-from v 2 10)))))))",
          ].join("\n"),
        ),
        // 2b. bot-u4? OOB trap (short vector)
        compileStatic(
          work,
          "n2b_u4_oob",
          [
            "(ns l8-n2b (:export [main]))",
            "(defn- sum8 [v :vector-i64] :i64 (loop [i 0 s 0] (if (= i 8) s (recur (+ i 1) (+ s (vector-at v i))))))",
            "(defn main [] :i64 (sum8 [1 2 3]))",
          ].join("\n"),
        ),
        // 2c. bot-u4? exact KEXE_FUEL boundary
        compileStatic(
          work,
          "n2c_u4_fuel",
          [
            "(ns l8-n2c (:export [main]))",
            "(defn- sum12 [v :vector-i64] :i64 (loop [i 0 s 0] (if (= i 12) s (recur (+ i 1) (+ s (vector-at v i))))))",
            "(defn main [] :i64 (sum12 [1 2 3 4 5 6 7 8 9 10 11 12]))",
          ].join("\n"),
        ),
        // 3. testl with >31-bit mask (must NOT truncate mask)
        compileStatic(
          work,
          "n3_testl_wide",
          [
            "(ns l8-n3 (:export [main]))",
            "(defn- tst [x :i64] :i64 (if (= (bit-and x 4294967296) 0) 1 2))",
            "(defn main [] :i64 (+ (* 10 (tst 4294967296)) (tst 2147483648)))",
          ].join("\n"),
        ),
        // 4. unsigned u-lt extremes
        compileStatic(
          work,
          "n4_ult",
          [
            "(ns l8-n4 (:export [main]))",
            "(defn- u-lt [a :i64 b :i64] :bool (< (bit-xor a -9223372036854775808) (bit-xor b -9223372036854775808)))",
            "(defn main [] :i64",
            "  (+ (if (u-lt 0 1) 1 0)",
            "     (+ (if (u-lt 1 -1) 2 0)",
            "        (+ (if (u-lt -1 1) 4 0)",
            "           (+ (if (u-lt 9223372036854775807 -9223372036854775808) 8 0)",
            "              (+ (if (u-lt -9223372036854775808 -1) 16 0)",
            "                 (if (u-lt -1 -1) 32 0)))))))",
          ].join("\n"),
        ),
        // 5. andb/orb with non-boolean LHS
        compileStatic(
          work,
          "n5_bool",
          [
            "(ns l8-n5 (:export [main]))",
            "(defn- f [a :i64 b :i64] :i64 (+ (if (and (= a 1) (= b 2)) 10 0) (if (or (= a 1) (= b 3)) 1 0)))",
            "(defn main [] :i64 (+ (* 100 (f 1 2)) (+ (* 10 (f 0 3)) (f 0 0))))",
          ].join("\n"),
        ),
        // 6. xg-local-dead-after? live-across-branch (must NOT drop store)
        compileStatic(
          work,
          "n6_live_br",
          [
            "(ns l8-n6 (:export [main]))",
            "(defn- f [x :i64 flag :i64] :i64",
            "  (let [v (+ x 5)] (if (> flag 0) (+ v (* v 2)) (+ v 1))))",
            "(defn main [] :i64 (+ (* 100 (f 3 1)) (f 3 0)))",
          ].join("\n"),
        ),
        // 7. skip1? when s0==s or operand uses s0
        compileStatic(
          work,
          "n7_skip1",
          [
            "(ns l8-n7 (:export [main]))",
            "(defn- f [n :i64] :i64",
            "  (loop [i 0 s 1]",
            "    (if (= i n) s",
            "      (let [ni (+ i 1)] (recur ni (+ s ni))))))",
            "(defn main [] :i64 (f 6))",
          ].join("\n"),
        ),
        // 8. S[1]=2 post-setup leaf live value across setup call + fuel trap
        compileStatic(
          work,
          "n8_psl",
          [
            "(ns l8-n8 (:export [main]))",
            "(defn- helper [k :i64] :i64 (+ (* k 7) 3))",
            "(defn- f [x :i64 n :i64] :i64",
            "  (let [y (helper x) z (+ x 10)]",
            "    (loop [i 0 acc (+ y z)]",
            "      (if (= i n) acc (recur (+ i 1) (+ acc (+ y i)))))))",
            "(defn main [] :i64 (f 4 5))",
          ].join("\n"),
        ),
        // 9. xg-il-fn const/param aliasing when caller overwrites local before OP-CALL
        compileStatic(
          work,
          "n9_il_alias",
          [
            "(ns l8-n9 (:export [main]))",
            "(defn- callee [a :i64 b :i64] :i64 (+ (* a 10) b))",
            "(defn- f [n :i64] :i64",
            "  (loop [i 0 x 3 acc 0]",
            "    (if (= i n) acc",
            "      (let [nx (+ x 2) r (callee nx 7)]",
            "        (recur (+ i 1) nx (+ acc r))))))",
            "(defn main [] :i64 (f 4))",
          ].join("\n"),
        ),
        // 10a. xg-lh-wrap / mulc / mslot / bs-rm short vector traps (120)
        compileStatic(
          work,
          "n10a_wrap_oob",
          [
            "(ns l8-n10a (:export [main]))",
            "(defn- dot [a :vector-i64 b :vector-i64 row :i64 col :i64 shift :i64] :i64",
            "  (loop [k 0 total 0]",
            "    (if (= k 20) total",
            "      (let [ro (* row 20) br (let [rk (+ k shift)] (if (>= rk 20) (- rk 20) rk))]",
            "        (recur (+ k 1) (+ total (* (vector-at a (+ ro k)) (vector-at b (+ (* br 20) col)))))))))",
            "(defn main [] :i64 (dot [1 2 3] [4 5 6] 0 0 0))",
          ].join("\n"),
        ),
        // 10b. xg-lh-wrap negative shift traps (120)
        compileStatic(
          work,
          "n10b_wrap_neg",
          [
            "(ns l8-n10b (:export [main]))",
            "(defn- zvec [n :i64] :vector-i64 (loop [i 0 v []] (if (= i n) v (recur (+ i 1) (vector-conj v 1)))))",
            "(defn- dot [a :vector-i64 b :vector-i64 row :i64 col :i64 shift :i64] :i64",
            "  (loop [k 0 total 0]",
            "    (if (= k 20) total",
            "      (let [ro (* row 20) br (let [rk (+ k shift)] (if (>= rk 20) (- rk 20) rk))]",
            "        (recur (+ k 1) (+ total (* (vector-at a (+ ro k)) (vector-at b (+ (* br 20) col)))))))))",
            "(defn main [] :i64 (dot (zvec 400) (zvec 400) 0 0 -1))",
          ].join("\n"),
        ),
        // 11. mulhi64 exact edge cases (all 7 pairs)
        compileStatic(
          work,
          "n11_mulhi",
          [
            "(ns l8-n11 (:export [main]))",
            "(defn- mulu64-hi [u :i64 v :i64] :i64",
            "  (let [u0 (bit-and u 4294967295) u1 (u64-shift-right u 32)",
            "        v0 (bit-and v 4294967295) v1 (u64-shift-right v 32)",
            "        t0 (* u0 v0) k0 (u64-shift-right t0 32)",
            "        t1 (+ (* u1 v0) k0) w1 (bit-and t1 4294967295) w2 (u64-shift-right t1 32)",
            "        t2 (+ (* u0 v1) w1) k1 (u64-shift-right t2 32)]",
            "    (+ (+ (* u1 v1) w2) k1)))",
            "(defn- caller [a :i64 b :i64] :i64 (mulu64-hi a b))",
            "(defn main [] :i64",
            "  (let [c0 (if (= (caller 0 0) 0) 1 0)",
            "        c1 (if (= (caller 1 -1) 0) 2 0)",
            "        c2 (if (= (caller -1 -1) -2) 4 0)",
            "        c3 (if (= (caller -9223372036854775808 -9223372036854775808) 4611686018427387904) 8 0)",
            "        c4 (if (= (caller 9223372036854775807 9223372036854775807) 4611686018427387903) 16 0)",
            "        c5 (if (= (caller 4294967295 4294967295) 0) 32 0)",
            "        c6 (if (= (caller 4294967296 4294967296) 1) 64 0)]",
            "    (+ c0 (+ c1 (+ c2 (+ c3 (+ c4 (+ c5 c6))))))))",
          ].join("\n"),
        ),
      ];

      const { results, fuel } = runElfsOnGad(work, elfs, ["n2c_u4_fuel.elf", "n8_psl.elf"]);

      // 1: i=0..4, a=10+3*i, ni=i+1, acc += ni+a = 11+4i -> 11+15+19+23+27 = 95
      assert.equal(parseResult(results.get("n1_tk5.elf")!.stdout), 95n);
      // 2a: 0 + 6 + 28 + 120 + (3+4+5+6+7+8+9+10=52) = 206
      assert.equal(parseResult(results.get("n2a_u4.elf")!.stdout), 206n);
      // 2b: OOB trap 120
      assert.equal(results.get("n2b_u4_oob.elf")!.status, 120);
      assert.match(results.get("n2b_u4_oob.elf")!.stderr, /KEXE_TRAP \{:kind :signal :signal :SIGILL\}/);
      // 2c: exact KEXE_FUEL
      const f2 = fuel.get("n2c_u4_fuel.elf")!;
      assert.ok(f2.used > 0);
      assert.equal(f2.exact.status, 0);
      assert.equal(parseResult(f2.exact.stdout), 78n);
      assert.notEqual(f2.minus1.status, 0);
      // 3: tst(2^32)=2, tst(2^31)=1 -> 21
      assert.equal(parseResult(results.get("n3_testl_wide.elf")!.stdout), 21n);
      // 4: 1 + 2 + 0 + 8 + 16 + 0 = 27
      assert.equal(parseResult(results.get("n4_ult.elf")!.stdout), 27n);
      // 5: f(1,2)=11, f(0,3)=1, f(0,0)=0 -> 1110
      assert.equal(parseResult(results.get("n5_bool.elf")!.stdout), 1110n);
      // 6: f(3,1)=8+16=24, f(3,0)=9 -> 2409
      assert.equal(parseResult(results.get("n6_live_br.elf")!.stdout), 2409n);
      // 7: 1 + 1+2+3+4+5+6 = 22
      assert.equal(parseResult(results.get("n7_skip1.elf")!.stdout), 22n);
      // 8: y=31, z=14, acc0=45, + (31*5 + 0+1+2+3+4=165) = 210
      assert.equal(parseResult(results.get("n8_psl.elf")!.stdout), 210n);
      const f8 = fuel.get("n8_psl.elf")!;
      assert.ok(f8.used > 0);
      assert.equal(f8.exact.status, 0);
      assert.equal(parseResult(f8.exact.stdout), 210n);
      assert.notEqual(f8.minus1.status, 0);
      // 9: nx=5,7,9,11 -> (57+77+97+117) = 348
      assert.equal(parseResult(results.get("n9_il_alias.elf")!.stdout), 348n);
      // 10a/10b: OOB traps 120
      for (const n of ["n10a_wrap_oob.elf", "n10b_wrap_neg.elf"]) {
        assert.equal(results.get(n)!.status, 120, `${n} must trap exit 120`);
        assert.match(results.get(n)!.stderr, /KEXE_TRAP \{:kind :signal :signal :SIGILL\}/);
      }
      // 11: all 7 mulhi64 edge cases pass -> 1+2+4+8+16+32+64 = 127
      assert.equal(parseResult(results.get("n11_mulhi.elf")!.stdout), 127n);

      // 12. ADR 0400 guard: examples/aiueos-uefi-console.kotoba (ports 0xe9/0xf4) refused with E7107
      const conSrc = path.join(work, "console.kotoba");
      writeFileSync(conSrc, readFileSync(path.join(ROOT, "examples/aiueos-uefi-console.kotoba")));
      const conRes = runNativeRoot(AMU_ROOT, work, [
        "compile",
        "console.kotoba",
        "--target",
        "x86_64-aiueos-uefi-v1",
        "--output",
        "console.efi",
      ]);
      assert.notEqual(conRes.status, 0, "ADR 0400 must refuse ports 0xe9/0xf4");
      assert.match(conRes.stderr, /E7107/, `ADR 0400 refusal must be E7107, got: ${conRes.stderr}`);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
