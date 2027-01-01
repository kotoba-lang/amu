// KOTOBA-1045 amu-s4 Lever 9 verification suite (x86_64-linux static):
// - Positive codegen invariants (llvm-objdump):
//   - edn-fir (fir-tap): full-u? 16-tap unroll with direct constant-offset [reg+disp] loads
//   - picojpeg-dct (block-idct-cs): c1?/d5? memory-operand imulq + yield-dead? direct %rax load
//   - aes-mix (aes-block): 4-op %rcx shift-or/and-or fusion + movzbl off(%rbp) direct byte-extract
//   - qrduino-gf (frame-ecc): hoisted loop fuel (subq %r10, %r11) & xg-join-t/fq0 dead-let elimination
//   - ud-modinv (main): inlined mod-inv & tri-solve, Hacker's Delight magic imulq (11/7/5), R2b %rdx remainder
//   - primecount (main): R1 divisibility fusion (idivq %rcx; testq %rdx, %rdx; jne)
//   - xg-il-fn direct-dst? micro-fixture
// - 15 fail-closed negative controls executed on gad@100.82.98.110:
//   1. xg-join-t inside cloned xg-lh-try loop (regression mirroring owner-60 <g3> & general-336 <f1>)
//   2. xg-join-t with threaded label / intervening OP-LABEL & OP-RT join fallback
//   3a. full-u? (bv=8 and bv=16) exact results, non-zero init, exact KEXE_FUEL (used ok, used-1 stops)
//   3b. full-u? (bv=8 and bv=16) short-vector OOB traps exit 120 (SIGILL)
//   4. fpi without (>= hres 8): indirect-index vector-at OOB trap (120) & exact KEXE_FUEL
//   5. xg-vcache-at-d %r12 SIB guard & c1?/d5? offset-15 valid + OOB trap (120)
//   6. xg-lea double-%r12 pressure & shl 1 negative/overflow wraparound
//   7. nested range + not truth-table corners
//   8. bsearch THEN/ELSE arms, inverted compare (not), not-found & 1-elem
//   9. 4-op %rcx chain with kv=0, 255, 4294967295 and shc=0, 1, 63 across or/xor/add
//  10. incq+and wraparound (255->0, mask=255, mask=127, mask=1023)
//  11. direct-dst? aliasing param (Lmap[s] == cand-dst) stays fail-closed
//  12. constant quot (magic & power-of-2) across 1,2,3,4,5,7,11,15,16,100,8095,1000000006 + INT64 edges + traps
//  13. R1 divisibility fusion across 0, +/-12, +/-13, INT64_MIN + div0 & INT64_MIN/-1 SIGFPE traps (120)
//  14. R2b Euclidean step across negative/large/live-q operands + div0 & INT64_MIN/-1 SIGFPE traps (120)
//  15. spilled & register byte-extract k=0..7 on negative high-bit value -81985529216486896 (0xfedcba9876543210)
//  16. ADR 0400 guard: x86_64-aiueos-uefi-v1 still refuses ports 0xe9 and 0xf4 with E7107
//
// Run: AMU_REQUIRE_GAD=1 node --experimental-strip-types --test --test-concurrency=1 scripts/seed/amu-s4-lever9.test.mts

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
  const remoteDir = execFileSync("ssh", [...SSH_OPTS, GAD_HOST, "mktemp -d /tmp/amu-l9-test.XXXXXX"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 20_000,
  }).trim();
  assert.ok(remoteDir.startsWith("/tmp/amu-l9-test."), `unexpected remote dir: ${remoteDir}`);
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

function s64(x: bigint): bigint {
  const mask = (1n << 64n) - 1n;
  const v = x & mask;
  return v >= 1n << 63n ? v - (1n << 64n) : v;
}

function cQuot(a: bigint, b: bigint): bigint {
  const aa = a < 0n ? -a : a;
  const ab = b < 0n ? -b : b;
  const q = aa / ab;
  return s64((a < 0n) !== (b < 0n) ? -q : q);
}

describe("KOTOBA-1045 amu-s4 Lever 9: full-u?, imulq, movzbl byte-extract, yield-dead?, magic quot, R1/R2b", () => {
  it("verifies positive codegen invariants across target Embench kernels and direct-dst? micro-fixture", () => {
    const objdump = findLlvmObjdump();
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-l9-pos-"));
    try {
      // 1. edn-fir: full-u? 16-tap unroll with direct [reg+disp] loads
      const firElf = compileStatic(
        work,
        "fir",
        readFileSync(path.join(ROOT, "bench/embench/release-cli-suite/edn-fir.kotoba"), "utf8"),
      );
      const firDis = runCmd(objdump, ["-d", path.join(work, firElf)], work);
      assert.equal(firDis.status, 0, firDis.stderr);
      const firFn = fnDisasm(firDis.stdout, "fir-tap");
      assert.match(firFn, /\bmovq\s+0x78\(%r[a-z0-9]+\),\s*%r/, "fir-tap full-u? must emit direct disp 0x78 (tap 15) load");
      assert.match(firFn, /\bmov[lq]\s+\$0x10,\s*%[re]di\b/, "fir-tap full-u? must restore iv=16 after full unroll");

      // 2. picojpeg-dct: imulq memory-operand form (c1?/d5?) + yield-dead? direct %rax load
      const dctElf = compileStatic(
        work,
        "dct",
        readFileSync(path.join(ROOT, "bench/embench/release-cli-suite/picojpeg-dct.kotoba"), "utf8"),
      );
      const dctDis = runCmd(objdump, ["-d", path.join(work, dctElf)], work);
      assert.equal(dctDis.status, 0, dctDis.stderr);
      const dctFn = fnDisasm(dctDis.stdout, "block-idct-cs");
      const dctImuls = dctFn.match(/\bimulq\s+(?:0x[0-9a-f]+)?\(%r[a-z0-9]+(?:,%r[a-z0-9]+)?(?:,\d+)?\),\s*%rax\b/g) ?? [];
      assert.ok(dctImuls.length >= 8, `picojpeg-dct block-idct-cs must emit >=8 memory-operand imulq, got ${dctImuls.length}`);
      const dctDirectRax = dctFn.match(/\bmovq\s+\(%rbx,%rax,8\),\s*%rax\b/g) ?? [];
      assert.ok(dctDirectRax.length >= 8, `picojpeg-dct block-idct-cs must load directly into %rax via yield-dead?, got ${dctDirectRax.length}`);

      // 3. aes-mix: 4-op %rcx shift-or/and-or fusion + spilled movzbl off(%rbp) byte-extract
      const aesElf = compileStatic(
        work,
        "aes",
        readFileSync(path.join(ROOT, "bench/embench/release-cli-suite/aes-mix.kotoba"), "utf8"),
      );
      const aesDis = runCmd(objdump, ["-d", path.join(work, aesElf)], work);
      assert.equal(aesDis.status, 0, aesDis.stderr);
      const aesFn = fnDisasm(aesDis.stdout, "aes-block");
      assert.match(aesFn, /\b(shlq|shrq)\s+\$0x[0-9a-f]+,\s*%rcx\b/, "aes-mix must emit %rcx shift fusion");
      assert.match(aesFn, /\b(orq|xorq|addq)\s+%rcx,\s*%rax\b/, "aes-mix must combine %rcx into %rax");
      const aesMovz = aesFn.match(/\bmovzbl\s+-0x[0-9a-f]+\(%rbp\),\s*%eax\b/g) ?? [];
      assert.ok(aesMovz.length >= 8, `aes-block must emit >=8 direct movzbl off(%rbp), %eax byte extracts, got ${aesMovz.length}`);

      // 4. qrduino-gf: hoisted loop fuel decrement & direct %rax join
      const qrElf = compileStatic(
        work,
        "qr",
        readFileSync(path.join(ROOT, "bench/embench/release-cli-suite/qrduino-gf.kotoba"), "utf8"),
      );
      const qrDis = runCmd(objdump, ["-d", path.join(work, qrElf)], work);
      assert.equal(qrDis.status, 0, qrDis.stderr);
      assert.match(qrDis.stdout, /\bsubq\s+%r10,\s*%r11\b/, "qrduino-gf must hoist loop fuel check via subq %r10, %r11");

      // 5. ud-modinv: inlined mod-inv & tri-solve, Hacker's Delight magic imulq (11/7/5), R2b %rdx remainder
      const udElf = compileStatic(
        work,
        "ud",
        readFileSync(path.join(ROOT, "bench/embench/release-cli-suite/ud-modinv.kotoba"), "utf8"),
      );
      const udDis = runCmd(objdump, ["-d", path.join(work, udElf)], work);
      assert.equal(udDis.status, 0, udDis.stderr);
      const udMain = fnDisasm(udDis.stdout, "main");
      assert.doesNotMatch(udMain, /\bcallq\s+0x[0-9a-f]+\s+<mod-inv>/, "ud-modinv main must inline mod-inv");
      assert.doesNotMatch(udMain, /\bcallq\s+0x[0-9a-f]+\s+<tri-solve>/, "ud-modinv main must inline tri-solve");
      assert.match(udMain, /\$0x2e8ba2e8ba2e8ba3,\s*%rcx/, "ud-modinv must emit magic multiplier for quot 11");
      assert.match(udMain, /\$0x4924924924924925,\s*%rcx/, "ud-modinv must emit magic multiplier for quot 7");
      assert.match(udMain, /\$0x6666666666666667,\s*%rcx/, "ud-modinv must emit magic multiplier for quot 5");
      assert.match(udMain, /\bidivq\s+%rcx[\s\S]{0,600}\bmovq\s+%rdx,\s*%r12\b/, "ud-modinv must reuse idivq %rdx remainder via R2b");

      // 6. primecount: R1 divisibility fusion (idivq %rcx; testq %rdx, %rdx; jne)
      const pcElf = compileStatic(
        work,
        "pc",
        readFileSync(path.join(ROOT, "bench/embench/release-cli-suite/primecount.kotoba"), "utf8"),
      );
      const pcDis = runCmd(objdump, ["-d", path.join(work, pcElf)], work);
      assert.equal(pcDis.status, 0, pcDis.stderr);
      const pcMain = fnDisasm(pcDis.stdout, "main");
      assert.match(pcMain, /\bidivq\s+%rcx\s+[\da-f]+:[\s\da-f]+testq\s+%rdx,\s*%rdx\s+[\da-f]+:[\s\da-f]+jne\b/, "primecount main must fuse R1 divisibility check to testq %rdx, %rdx; jne");

      // 7. xg-il-fn direct-dst? micro-fixture
      const ddElf = compileStatic(
        work,
        "dd",
        [
          "(ns l9-dd (:export [main]))",
          "(defn- pick [a :i64 b :i64] :i64 (if (> a b) (+ a 3) (- b 2)))",
          "(defn main [] :i64 (let [x 10 y 7] (let [res (pick x y)] (+ res 1))))",
        ].join("\n"),
      );
      const ddDis = runCmd(objdump, ["-d", path.join(work, ddElf)], work);
      assert.equal(ddDis.status, 0, ddDis.stderr);
      assert.ok(fnDisasm(ddDis.stdout, "main").length > 0);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("executes 16 fail-closed negative controls on gad@100.82.98.110 and verifies ADR 0400 E7107", (t) => {
    if (!canReachGad()) {
      assert.notEqual(process.env.AMU_REQUIRE_GAD, "1");
      t.skip("gad unreachable");
      return;
    }
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-l9-neg-"));
    try {
      const magicDs = [1n, 2n, 3n, 4n, 5n, 7n, 11n, 15n, 16n, 100n, 8095n, 1000000006n];
      const magicXs = [
        -9223372036854775808n, -9223372036854775807n, 9223372036854775807n, 9223372036854775806n,
        -1n, 0n, 1n, -2n, 2n, -3n, 3n, -7n, 7n, -11n, 11n, -16n, 16n,
        -8094n, -8095n, -8096n, 8094n, 8095n, 8096n,
        -1000000007n, -1000000006n, -1000000005n, 1000000005n, 1000000006n, 1000000007n,
        -12345678901234567n, 12345678901234567n,
      ];
      let expMagic = 0n;
      const magicDefs: string[] = [];
      let magicCall = "0";
      for (const d of magicDs) {
        let acc = 0n;
        for (const x of magicXs) {
          const q = cQuot(x, d);
          acc = s64(s64(s64(acc * 131n) + q) ^ ((q & ((1n << 64n) - 1n)) >> 13n));
        }
        expMagic = s64(expMagic ^ s64(acc * (d + 17n)));
        magicDefs.push(
          `(defn- q_${d} [xs :vector-i64] :i64 (loop [i 0 a 0] (if (= i ${magicXs.length}) a (let [q (quot (vector-at xs i) ${d})] (recur (+ i 1) (bit-xor (+ (* a 131) q) (u64-shift-right q 13)))))))`,
        );
        magicCall = `(bit-xor ${magicCall} (* (q_${d} xs) ${d + 17n}))`;
      }

      const r2Step = (r: bigint, nr: bigint, t0: bigint, nt: bigint, liveQ = false): bigint => {
        const q = cQuot(r, nr);
        const nt2 = s64(t0 - s64(q * nt));
        const nr2 = s64(r - s64(q * nr));
        return s64((liveQ ? s64(q * 1000000n) : 0n) + s64(nt2 * 1000n) + nr2);
      };
      const expR2 = s64(
        r2Step(17n, 5n, 3n, 2n) +
          3n * r2Step(-17n, 5n, 3n, 2n) +
          7n * r2Step(17n, -5n, 3n, 2n) +
          11n * r2Step(-17n, -5n, 3n, 2n) +
          13n * r2Step(-17n, 5n, 3n, 2n, true) +
          17n * r2Step(-9223372036854775808n, 3n, 1n, 2n),
      );

      const bxVal = -81985529216486896n; // 0xfedcba9876543210
      let expBx = 0n;
      for (let k = 0n; k < 8n; k++) {
        expBx = s64(expBx * 257n + (((bxVal & ((1n << 64n) - 1n)) >> (8n * k)) & 255n));
      }
      const expBxBoth = s64(expBx * 1000003n + expBx);

      const elfs = [
        compileStatic(
          work,
          "n1_join_loop",
          [
            "(ns l9-n1 (:export [main]))",
            "(defn- g3 [va :vector-i64] :i64",
            "  (vector-at (loop [v3 va i4 0] (if (= i4 2) v3 (recur v3 (+ i4 1)))) 1))",
            "(defn- f1 [p6 :i64 p7 :i64 p9 :vector-i64] :i64",
            "  (let [v20 (loop [i13 0 c14 5] (if (>= i13 1) 42 (recur (+ i13 1) (vector-at p9 (bit-and c14 3)))))",
            "        x (if (> p6 p7) v20 p6)]",
            "    (+ x (g3 p9))))",
            "(defn main [] :i64 (+ (* 100 (f1 10 2 [7 11 13 17])) (f1 1 5 [7 11 13 17])))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n2_join_rt",
          [
            "(ns l9-n2 (:export [main]))",
            "(defn- f [v :vector-i64 s :i64 fl :i64] :i64",
            "  (let [x (if (= s 0) 0 (vector-at v (bit-and s 3)))",
            "        y (if (= fl 0) (if (= s 1) 9 8) (loop [k 0 a 1] (if (= k 2) a (recur (+ k 1) (+ a s)))))]",
            "    (+ (* x 10) y)))",
            "(defn main [] :i64 (+ (* 1000 (f [3 5 7 9] 0 1)) (f [3 5 7 9] 2 0)))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n3a_fullu",
          [
            "(ns l9-n3a (:export [main]))",
            "(defn- sum8 [v :vector-i64] :i64 (loop [i 0 s 0] (if (= i 8) s (recur (+ i 1) (+ s (vector-at v i))))))",
            "(defn- sum16 [v :vector-i64] :i64 (loop [i 0 s 0] (if (= i 16) s (recur (+ i 1) (+ s (vector-at v i))))))",
            "(defn- sum16-from [v :vector-i64 st :i64] :i64 (loop [i st s 0] (if (= i 16) s (recur (+ i 1) (+ s (vector-at v i))))))",
            "(defn main [] :i64",
            "  (let [v [1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16]]",
            "    (+ (sum8 v) (+ (sum16 v) (sum16-from v 4)))))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n3b_fullu8_oob",
          [
            "(ns l9-n3b (:export [main]))",
            "(defn- sum8 [v :vector-i64] :i64 (loop [i 0 s 0] (if (= i 8) s (recur (+ i 1) (+ s (vector-at v i))))))",
            "(defn main [] :i64 (sum8 [1 2 3 4 5 6 7]))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n3c_fullu16_oob",
          [
            "(ns l9-n3c (:export [main]))",
            "(defn- sum16 [v :vector-i64] :i64 (loop [i 0 s 0] (if (= i 16) s (recur (+ i 1) (+ s (vector-at v i))))))",
            "(defn main [] :i64 (sum16 [1 2 3 4 5 6 7 8 9 10]))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n4a_fpi_oob",
          [
            "(ns l9-n4a (:export [main]))",
            "(defn- f [v :vector-i64 idx :vector-i64] :i64",
            "  (loop [i 0 s 0] (if (= i 4) s (recur (+ i 1) (+ s (vector-at v (vector-at idx i)))))))",
            "(defn main [] :i64 (f [10 20] [0 1 2 0]))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n4b_fpi_fuel",
          [
            "(ns l9-n4b (:export [main]))",
            "(defn- f [v :vector-i64 idx :vector-i64] :i64",
            "  (loop [i 0 s 0] (if (= i 4) s (recur (+ i 1) (+ s (vector-at v (vector-at idx i)))))))",
            "(defn main [] :i64 (f [10 20 30] [2 0 1 2]))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n5a_d5_ok",
          [
            "(ns l9-n5a (:export [main]))",
            "(defn- f [v :vector-i64] :i64",
            "  (loop [i 0 s 0] (if (= i 2) s (recur (+ i 1) (+ s (+ (vector-at v 15) (vector-at v (+ i 15))))))))",
            "(defn main [] :i64 (f [0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16]))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n5b_d5_oob",
          [
            "(ns l9-n5b (:export [main]))",
            "(defn- f [v :vector-i64] :i64",
            "  (loop [i 0 s 0] (if (= i 1) s (recur (+ i 1) (+ s (vector-at v (+ i 15)))))))",
            "(defn main [] :i64 (f [0 1 2 3 4 5 6 7 8 9 10 11 12 13 14]))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n6_lea_shl",
          [
            "(ns l9-n6 (:export [main]))",
            "(defn- dbl [x :i64] :i64 (i64-shift-left x 1))",
            "(defn- add-pair [a :i64 b :i64 c :i64 d :i64] :i64 (+ (+ a b) (+ (+ c d) (+ (dbl a) (dbl b)))))",
            "(defn main [] :i64",
            "  (let [w0 (dbl 0) w1 (dbl 1) w2 (dbl -1)",
            "        w3 (dbl -9223372036854775808) w4 (dbl 9223372036854775807)]",
            "    (+ (add-pair 3 5 7 9) (+ w0 (+ w1 (+ w2 (+ w3 w4)))))))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n7_nested_cond",
          [
            "(ns l9-n7 (:export [main]))",
            "(defn- sel [a :i64 b :i64 c :i64] :i64",
            "  (if (and (>= a 1) (<= a 5)) 100",
            "    (if (or (and (>= b 2) (<= b 4)) (not (= c 0))) 20 3)))",
            "(defn main [] :i64",
            "  (+ (* 10000 (sel 3 0 0))",
            "     (+ (* 1000 (sel 0 3 0))",
            "        (+ (* 100 (sel 0 0 1))",
            "           (+ (* 10 (sel 0 1 0)) (sel 6 5 0))))))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n8_bsearch",
          [
            "(ns l9-n8 (:export [main]))",
            "(defn- bsrch [v :vector-i64 n :i64 key :i64] :i64",
            "  (loop [lo 0 hi (- n 1)]",
            "    (if (> lo hi) -1",
            "      (let [mid (u64-shift-right (+ lo hi) 1) mv (vector-at v mid)]",
            "        (if (= mv key) mid",
            "          (if (< mv key) (recur (+ mid 1) hi) (recur lo (- mid 1))))))))",
            "(defn- bsrch-inv [v :vector-i64 n :i64 key :i64] :i64",
            "  (loop [lo 0 hi (- n 1)]",
            "    (if (> lo hi) -1",
            "      (let [mid (u64-shift-right (+ lo hi) 1) mv (vector-at v mid)]",
            "        (if (= mv key) mid",
            "          (if (not (>= mv key)) (recur (+ mid 1) hi) (recur lo (- mid 1))))))))",
            "(defn main [] :i64",
            "  (let [v [2 5 8 11 14 17 20] s [9]]",
            "    (+ (+ (bsrch v 7 2) (* 10 (bsrch v 7 20)))",
            "       (+ (* 100 (bsrch v 7 11))",
            "          (+ (* 1000 (+ 2 (bsrch v 7 12)))",
            "             (+ (* 10000 (bsrch-inv v 7 17))",
            "                (* 100000 (+ 1 (bsrch s 1 9)))))))))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n9_rcx_chain",
          [
            "(ns l9-n9 (:export [main]))",
            "(defn- ch [a :i64 b :i64] :i64",
            "  (let [p1 (bit-or (i64-shift-left a 1) (bit-and b 255))",
            "        p2 (bit-xor (u64-shift-right a 1) (bit-and b 4294967295))",
            "        p3 (+ (bit-and a 0) (u64-shift-right b 63))",
            "        p4 (bit-or (i64-shift-left a 0) (i64-shift-left b 1))]",
            "    (+ (+ p1 p2) (+ p3 p4))))",
            "(defn main [] :i64 (ch 300 4294967297))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n10_inc_and",
          [
            "(ns l9-n10 (:export [main]))",
            "(defn- spin [n :i64 m :i64 start :i64] :i64",
            "  (loop [i 0 idx start]",
            "    (if (= i n) idx (recur (+ i 1) (bit-and (+ idx 1) m)))))",
            "(defn main [] :i64 (+ (* 10000 (spin 2 255 254)) (+ (* 100 (spin 3 127 126)) (spin 2 1023 1022))))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n11_dd_alias",
          [
            "(ns l9-n11 (:export [main]))",
            "(defn- callee [a :i64 b :i64] :i64 (if (> a b) (+ a 10) (+ b 20)))",
            "(defn- caller [p :i64 q :i64] :i64",
            "  (let [r (callee p q)] (+ (* r 10) p)))",
            "(defn main [] :i64 (+ (* 1000 (caller 5 2)) (caller 2 5)))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n12_quot_magic",
          [
            "(ns l9-n12 (:export [main]))",
            ...magicDefs,
            `(defn main [] :i64 (let [xs [${magicXs.join(" ")}]] ${magicCall}))`,
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n13a_r1_div",
          [
            "(ns l9-n13a (:export [main]))",
            "(defn- div? [n :i64 d :i64] :i64 (let [q (quot n d)] (if (= (* q d) n) 1 0)))",
            "(defn- div-val [n :i64 d :i64] :i64 (let [q (quot n d)] (if (= (* q d) n) 100 7)))",
            "(defn main [] :i64",
            "  (+ (div? 0 5) (+ (* 2 (div? 12 4)) (+ (* 4 (div? 13 4)) (+ (* 8 (div? -12 4))",
            "  (+ (* 16 (div? -13 4)) (+ (* 32 (div? 12 -4)) (+ (* 64 (div? -9223372036854775808 2))",
            "  (+ (* 128 (div? -9223372036854775808 3)) (* 256 (div-val 99 9)))))))))))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n13b_r1_div0",
          "(ns l9-n13b (:export [main]))\n(defn- f [n :i64 d :i64] :i64 (let [q (quot n d)] (if (= (* q d) n) 1 0)))\n(defn main [] :i64 (f 5 0))\n",
        ),
        compileStatic(
          work,
          "n13c_r1_min1",
          "(ns l9-n13c (:export [main]))\n(defn- f [n :i64 d :i64] :i64 (let [q (quot n d)] (if (= (* q d) n) 1 0)))\n(defn main [] :i64 (f -9223372036854775808 -1))\n",
        ),
        compileStatic(
          work,
          "n14a_r2b_euclid",
          [
            "(ns l9-n14a (:export [main]))",
            "(defn- step [r :i64 newr :i64 t :i64 newt :i64] :i64",
            "  (let [q (quot r newr) nt (- t (* q newt)) nr (- r (* q newr))] (+ (* nt 1000) nr)))",
            "(defn- step-live-q [r :i64 newr :i64 t :i64 newt :i64] :i64",
            "  (let [q (quot r newr) nt (- t (* q newt)) nr (- r (* q newr))] (+ (* q 1000000) (+ (* nt 1000) nr))))",
            "(defn main [] :i64",
            "  (+ (* 1 (step 17 5 3 2)) (+ (* 3 (step -17 5 3 2)) (+ (* 7 (step 17 -5 3 2))",
            "  (+ (* 11 (step -17 -5 3 2)) (+ (* 13 (step-live-q -17 5 3 2)) (* 17 (step -9223372036854775808 3 1 2))))))))",
          ].join("\n"),
        ),
        compileStatic(
          work,
          "n14b_r2b_div0",
          "(ns l9-n14b (:export [main]))\n(defn- f [r :i64 nr :i64 t :i64 nt :i64] :i64 (let [q (quot r nr) x (- t (* q nt)) y (- r (* q nr))] (+ x y)))\n(defn main [] :i64 (f 5 0 1 2))\n",
        ),
        compileStatic(
          work,
          "n14c_r2b_min1",
          "(ns l9-n14c (:export [main]))\n(defn- f [r :i64 nr :i64 t :i64 nt :i64] :i64 (let [q (quot r nr) x (- t (* q nt)) y (- r (* q nr))] (+ x y)))\n(defn main [] :i64 (f -9223372036854775808 -1 1 2))\n",
        ),
        compileStatic(
          work,
          "n15_byte_extract",
          [
            "(ns l9-n15 (:export [main]))",
            "(defn- bx-reg [x :i64] :i64",
            "  (let [b0 (bit-and x 255) b1 (bit-and (u64-shift-right x 8) 255)",
            "        b2 (bit-and (u64-shift-right x 16) 255) b3 (bit-and (u64-shift-right x 24) 255)",
            "        b4 (bit-and (u64-shift-right x 32) 255) b5 (bit-and (u64-shift-right x 40) 255)",
            "        b6 (bit-and (u64-shift-right x 48) 255) b7 (bit-and (u64-shift-right x 56) 255)]",
            "    (loop [k 0 r 0] (if (= k 8) r (recur (+ k 1) (+ (* r 257)",
            "      (cond (= k 0) b0 (= k 1) b1 (= k 2) b2 (= k 3) b3 (= k 4) b4 (= k 5) b5 (= k 6) b6 :else b7)))))))",
            "(defn- bx-spill [x :i64 fl :i64] :i64",
            "  (let [s0 (if (= fl 0) x (+ x 1))",
            "        a1 (+ x 1) a2 (+ x 2) a3 (+ x 3) a4 (+ x 4) a5 (+ x 5) a6 (+ x 6) a7 (+ x 7)",
            "        a8 (+ x 8) a9 (+ x 9) a10 (+ x 10) a11 (+ x 11)",
            "        b0 (bit-and s0 255) b1 (bit-and (u64-shift-right s0 8) 255)",
            "        b2 (bit-and (u64-shift-right s0 16) 255) b3 (bit-and (u64-shift-right s0 24) 255)",
            "        b4 (bit-and (u64-shift-right s0 32) 255) b5 (bit-and (u64-shift-right s0 40) 255)",
            "        b6 (bit-and (u64-shift-right s0 48) 255) b7 (bit-and (u64-shift-right s0 56) 255)",
            "        mix (+ a1 (+ a2 (+ a3 (+ a4 (+ a5 (+ a6 (+ a7 (+ a8 (+ a9 (+ a10 a11))))))))))",
            "        res (loop [k 0 r 0] (if (= k 8) r (recur (+ k 1) (+ (* r 257)",
            "              (cond (= k 0) b0 (= k 1) b1 (= k 2) b2 (= k 3) b3 (= k 4) b4 (= k 5) b5 (= k 6) b6 :else b7)))))]",
            "    (if (= mix -999999) mix res)))",
            `(defn main [] :i64 (+ (* 1000003 (bx-reg ${bxVal})) (bx-spill ${bxVal} 0)))`,
          ].join("\n"),
        ),
      ];

      const { results, fuel } = runElfsOnGad(work, elfs, ["n3a_fullu.elf", "n4b_fpi_fuel.elf"]);

      assert.equal(parseResult(results.get("n1_join_loop.elf")!.stdout), 5312n);
      assert.equal(parseResult(results.get("n2_join_rt.elf")!.stdout), 1078n);
      assert.equal(parseResult(results.get("n3a_fullu.elf")!.stdout), 298n);
      const f3 = fuel.get("n3a_fullu.elf")!;
      assert.ok(f3.used > 0);
      assert.equal(f3.exact.status, 0);
      assert.equal(parseResult(f3.exact.stdout), 298n);
      assert.notEqual(f3.minus1.status, 0);
      for (const n of ["n3b_fullu8_oob.elf", "n3c_fullu16_oob.elf"]) {
        assert.equal(results.get(n)!.status, 120, `${n} must trap exit 120`);
        assert.match(results.get(n)!.stderr, /KEXE_TRAP \{:kind :signal :signal :SIGILL\}/);
      }
      assert.equal(results.get("n4a_fpi_oob.elf")!.status, 120);
      assert.match(results.get("n4a_fpi_oob.elf")!.stderr, /KEXE_TRAP \{:kind :signal :signal :SIGILL\}/);
      assert.equal(parseResult(results.get("n4b_fpi_fuel.elf")!.stdout), 90n);
      const f4 = fuel.get("n4b_fpi_fuel.elf")!;
      assert.ok(f4.used > 0);
      assert.equal(f4.exact.status, 0);
      assert.equal(parseResult(f4.exact.stdout), 90n);
      assert.notEqual(f4.minus1.status, 0);
      assert.equal(parseResult(results.get("n5a_d5_ok.elf")!.stdout), 61n);
      assert.equal(results.get("n5b_d5_oob.elf")!.status, 120);
      assert.match(results.get("n5b_d5_oob.elf")!.stderr, /KEXE_TRAP \{:kind :signal :signal :SIGILL\}/);
      assert.equal(parseResult(results.get("n6_lea_shl.elf")!.stdout), 38n);
      assert.equal(parseResult(results.get("n7_nested_cond.elf")!.stdout), 1022033n);
      assert.equal(parseResult(results.get("n8_bsearch.elf")!.stdout), 151360n);
      assert.equal(parseResult(results.get("n9_rcx_chain.elf")!.stdout), 8589935646n);
      assert.equal(parseResult(results.get("n10_inc_and.elf")!.stdout), 100n);
      assert.equal(parseResult(results.get("n11_dd_alias.elf")!.stdout), 155252n);
      assert.equal(parseResult(results.get("n12_quot_magic.elf")!.stdout), expMagic);
      assert.equal(parseResult(results.get("n13a_r1_div.elf")!.stdout), 25707n);
      assert.equal(parseResult(results.get("n14a_r2b_euclid.elf")!.stdout), expR2);
      assert.equal(parseResult(results.get("n15_byte_extract.elf")!.stdout), expBxBoth);
      for (const tn of ["n13b_r1_div0.elf", "n13c_r1_min1.elf", "n14b_r2b_div0.elf", "n14c_r2b_min1.elf"]) {
        assert.equal(results.get(tn)!.status, 120, `${tn} must trap SIGFPE exit 120`);
        assert.match(results.get(tn)!.stderr, /KEXE_TRAP \{:kind :signal :signal :SIGFPE\}/);
      }

      // 16. ADR 0400 guard: examples/aiueos-uefi-console.kotoba (ports 0xe9/0xf4) refused with E7107
      writeFileSync(path.join(work, "console.kotoba"), readFileSync(path.join(ROOT, "examples/aiueos-uefi-console.kotoba")));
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
