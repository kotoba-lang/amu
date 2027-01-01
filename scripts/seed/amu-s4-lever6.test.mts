// KOTOBA-1045 amu-s4 Lever 6 verification suite (x86_64-linux static):
// - Positive codegen invariants (llvm-objdump):
//   - Pattern M through 1-step let (OP-LSET -> OP-LGET), Pattern IV (v[i]), Pattern BIV (v[base + i])
//   - Non-counted Pattern M bounds hoisting + coalesced fuel flush
//   - Polish A direct %rax index, Polish B direct r10/r11 fuel batching, Polish C direct-to-dest vcache load
//   - Prologue 0x430(%r9) vcache pre-fill
//   - Counted fast-loop L_body aligned to 32 mod 64 (Zen 5 op-cache line alignment)
// - Positive execution and fail-closed negative controls (executed on gad):
//   1. Short vector in-range masked (& 255) read succeeds via slow fallback
//   2. Short vector out-of-range masked (& 255) read traps exit 120 (SIGILL)
//   3. Counted loop with n > len traps exit 120
//   4. BIV with negative base (-1) traps exit 120
//   5. BIV with base + n > len traps exit 120
//   6. Exact KEXE_FUEL boundary: used succeeds (:status :ok), used - 1 stops on fuel
//   7. Dead-branch / 0-trip empty vector does not false-trap
//   8. Mixed proven hoist + diaA? cmov-diamond OOB index traps exit 120
//   9. vector-assoc! aliasing/ownership safety preserves original shared vector
//  10. Early-exit loop exact KEXE_FUEL boundary: used succeeds, used - 1 stops on fuel
//
// Run: node --experimental-strip-types --test --test-concurrency=1 scripts/seed/amu-s4-lever6.test.mts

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

type GadRun = { status: number; stdout: string; stderr: string };

function runElfsOnGad(
  work: string,
  elfs: readonly string[],
  fuelTests: readonly string[],
): { results: Map<string, GadRun>; fuel: Map<string, { full: GadRun; exact: GadRun; minus1: GadRun; used: number }> } {
  const remoteDir = execFileSync("ssh", [...SSH_OPTS, GAD_HOST, "mktemp -d /tmp/amu-l6-test.XXXXXX"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 20_000,
  }).trim();
  assert.ok(remoteDir.startsWith("/tmp/amu-l6-test."), `unexpected remote dir: ${remoteDir}`);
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

describe("KOTOBA-1045 amu-s4 Lever 6: loop bounds/fuel hoisting, 32-mod-64 alignment", () => {
  it("verifies positive codegen invariants (Pattern M/IV/BIV, prefill, Polish A/B/C, 32-mod-64 alignment)", () => {
    const objdump = findLlvmObjdump();
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-l6-pos-"));
    try {
      const elf = compileStatic(
        work,
        "pos",
        [
          "(ns l6-pos (:export [main]))",
          "(defn- pat-m-iv [sig :vector-i64 coeffs :vector-i64 base :i64] :i64",
          "  (loop [t 0 sum 0]",
          "    (if (= t 16) sum",
          "      (let [s (vector-at sig (bit-and (+ base t) 127))",
          "            c (vector-at coeffs t)]",
          "        (recur (+ t 1) (+ sum (* s c)))))))",
          "(defn- pat-m-let [sig :vector-i64 base :i64] :i64",
          "  (loop [t 0 sum 0]",
          "    (if (= t 16) sum",
          "      (let [idx (bit-and (+ base t) 127)",
          "            s (vector-at sig idx)]",
          "        (recur (+ t 1) (+ sum s))))))",
          "(defn- pat-biv [tbl :vector-i64 base :i64 n :i64] :i64",
          "  (loop [i 0 acc 0]",
          "    (if (= i n) acc",
          "      (recur (+ i 1) (+ acc (vector-at tbl (+ base i)))))))",
          "(defn- pat-nc [tbl :vector-i64 k :i64] :i64",
          "  (loop [x k acc 0]",
          "    (if (= x 0) acc",
          "      (recur (u64-shift-right x 1) (+ acc (vector-at tbl (bit-and x 15)))))))",
          "(defn main [] :i64",
          "  (let [sig (loop [i 0 v []] (if (= i 128) v (recur (+ i 1) (vector-conj v (+ i 1)))))",
          "        coeffs (loop [i 0 v []] (if (= i 16) v (recur (+ i 1) (vector-conj v (+ (* i 2) 1)))))",
          "        tbl (loop [i 0 v []] (if (= i 16) v (recur (+ i 1) (vector-conj v (* i 3)))))]",
          "    (+ (pat-m-iv sig coeffs 7) (+ (pat-m-let sig 7) (+ (pat-biv tbl 3 8) (pat-nc tbl 255))))))",
        ].join("\n"),
      );
      const dis = runCmd(objdump, ["-d", path.join(work, elf)], work);
      assert.equal(dis.status, 0, dis.stderr);

      // pat-m-iv: prologue vcache prefill, batched sub %r10,%r11, direct %rax index, 32-mod-64 fast-loop L_body, direct-to-dest load
      const pm = fnDisasm(dis.stdout, "pat-m-iv");
      assert.match(pm, /cmpq\s+0x430\(%r9\),\s*%rax/, "pat-m-iv must pre-fill vcache in prologue");
      assert.match(pm, /subq\s+%r10,\s*%r11/, "pat-m-iv must batch leaf fuel via subq %r10, %r11");
      assert.match(pm, /movq\s+\(%r\w+,%rax,8\),\s*%r\w+/, "pat-m-iv must use direct %rax index (Polish A)");
      assert.match(pm, /movq\s+\(%r\w+,%r\w+,8\),\s*%(?:r(?:[89]|1[2-5])|rbx|r[cd]x|r[sd]i)/, "pat-m-iv must use direct-to-dest vcache load (Polish C)");
      if (/\bmovq\s+0x78\(%r\w+\),\s*%r/.test(pm)) {
        // Lever 9 full-u? upgrades fixed 16-tap pat-m-iv to straight-line unrolled code (zero loop back edge)
        assert.match(pm, /\bmov[lq]\s+\$0x10,\s*%[re]/, "pat-m-iv full-u? must restore iv=16 after full unroll");
      } else {
        const lblMatch = pm.match(/cmpq\s+\$0x10,\s*%r\w+\n\s+[0-9a-f]+:\s+(?:[0-9a-f]{2}\s)+\s*jne\s+0x([0-9a-f]+)\s+[^\n]*\n(?:[^\n]*jmp[^\n]*\n)?(?:[^\n]*movq[^\n]*\n)?(?:[^\n]*jmp[^\n]*\n)?(?:[^\n]*nop[^\n]*\n)*\s*([0-9a-f]+):/);
        assert.ok(lblMatch, `expected counted fast-loop head jne + nop-aligned L_body in pat-m-iv:\n${pm}`);
        const bodyAddr = parseInt(lblMatch[1], 16);
        assert.equal(bodyAddr & 63, 32, `pat-m-iv fast-loop L_body must align to 32 mod 64, got 0x${bodyAddr.toString(16)} (mod64=${bodyAddr & 63})`);
      }

      // pat-m-let: 1-step OP-LSET -> OP-LGET masked pattern still hoists bounds + batches fuel
      const pl = fnDisasm(dis.stdout, "pat-m-let");
      assert.match(pl, /movl\s+\$0x80,\s*%eax/, "pat-m-let must hoist 128 mask bound through 1-step let");
      assert.match(pl, /subq\s+%r10,\s*%r11/, "pat-m-let must batch leaf fuel via subq %r10, %r11");

      // pat-biv: preheader bounds guard, leaf fuel batching, and 32-mod-64 aligned fast-loop L_body
      const pb = fnDisasm(dis.stdout, "pat-biv");
      assert.match(pb, /cmpq\s+0x430\(%r9\),\s*%rax/, "pat-biv must pre-fill vcache in prologue");
      assert.match(pb, /subq\s+%r10,\s*%r11/, "pat-biv must batch leaf fuel via subq %r10, %r11");
      const bivMatch = pb.match(/cmpq\s+%r\w+,\s*%r\w+\n\s+[0-9a-f]+:\s+(?:[0-9a-f]{2}\s)+\s*jne\s+0x([0-9a-f]+)\s+[^\n]*\n(?:[^\n]*movq[^\n]*\n)?(?:[^\n]*jmp[^\n]*\n)?(?:[^\n]*nop[^\n]*\n)*\s*([0-9a-f]+):/);
      assert.ok(bivMatch, `expected counted fast-loop head jne + nop-aligned L_body in pat-biv:\n${pb}`);
      const bivBodyAddr = parseInt(bivMatch[1], 16);
      assert.equal(bivBodyAddr & 63, 32, `pat-biv fast-loop L_body must align to 32 mod 64, got 0x${bivBodyAddr.toString(16)} (mod64=${bivBodyAddr & 63})`);

      // pat-nc: non-counted Pattern M hoists mask bound (0x10 = 16) in preheader
      const pn = fnDisasm(dis.stdout, "pat-nc");
      assert.match(pn, /movl\s+\$0x10,\s*%eax/, "pat-nc must hoist masked bound 16 in preheader");
      assert.match(pn, /cmpq\s+0x430\(%r9\),\s*%rax/, "pat-nc must pre-fill vcache in prologue");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("executes positive cases and 10 fail-closed negative controls on gad", (t) => {
    if (!canReachGad()) {
      assert.notEqual(process.env.AMU_REQUIRE_GAD, "1");
      t.skip("gad unreachable");
      return;
    }
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-l6-neg-"));
    try {
      const elfs = [
        // Positive combined run (Pattern M + IV + BIV + non-counted M)
        compileStatic(
          work,
          "pos_run",
          [
            "(ns l6-pos (:export [main]))",
            "(defn- pat-m-iv [sig :vector-i64 coeffs :vector-i64 base :i64] :i64",
            "  (loop [t 0 sum 0]",
            "    (if (= t 16) sum",
            "      (let [s (vector-at sig (bit-and (+ base t) 127))",
            "            c (vector-at coeffs t)]",
            "        (recur (+ t 1) (+ sum (* s c)))))))",
            "(defn- pat-m-let [sig :vector-i64 base :i64] :i64",
            "  (loop [t 0 sum 0]",
            "    (if (= t 16) sum",
            "      (let [idx (bit-and (+ base t) 127)",
            "            s (vector-at sig idx)]",
            "        (recur (+ t 1) (+ sum s))))))",
            "(defn- pat-biv [tbl :vector-i64 base :i64 n :i64] :i64",
            "  (loop [i 0 acc 0]",
            "    (if (= i n) acc",
            "      (recur (+ i 1) (+ acc (vector-at tbl (+ base i)))))))",
            "(defn- pat-nc [tbl :vector-i64 k :i64] :i64",
            "  (loop [x k acc 0]",
            "    (if (= x 0) acc",
            "      (recur (u64-shift-right x 1) (+ acc (vector-at tbl (bit-and x 15)))))))",
            "(defn main [] :i64",
            "  (let [sig (loop [i 0 v []] (if (= i 128) v (recur (+ i 1) (vector-conj v (+ i 1)))))",
            "        coeffs (loop [i 0 v []] (if (= i 16) v (recur (+ i 1) (vector-conj v (+ (* i 2) 1)))))",
            "        tbl (loop [i 0 v []] (if (= i 16) v (recur (+ i 1) (vector-conj v (* i 3)))))]",
            "    (+ (pat-m-iv sig coeffs 7) (+ (pat-m-let sig 7) (+ (pat-biv tbl 3 8) (pat-nc tbl 255))))))",
          ].join("\n"),
        ),
        // Negative control 1: short vector in-range masked (& 255) succeeds via slow fallback
        compileStatic(
          work,
          "neg1_short_ok",
          [
            "(ns l6-n1 (:export [main]))",
            "(defn- masked [v :vector-i64 n :i64] :i64",
            "  (loop [i 0 s 0]",
            "    (if (= i n) s (recur (+ i 1) (+ s (vector-at v (bit-and i 255)))))))",
            "(defn main [] :i64 (masked [10 20 30 40] 4))",
          ].join("\n"),
        ),
        // Negative control 2: short vector OOB masked (& 255) traps exit 120
        compileStatic(
          work,
          "neg2_short_oob",
          [
            "(ns l6-n2 (:export [main]))",
            "(defn- masked [v :vector-i64 n :i64] :i64",
            "  (loop [i 0 s 0]",
            "    (if (= i n) s (recur (+ i 1) (+ s (vector-at v (bit-and i 255)))))))",
            "(defn main [] :i64 (masked [10 20 30 40] 5))",
          ].join("\n"),
        ),
        // Negative control 3: counted loop n > len traps exit 120
        compileStatic(
          work,
          "neg3_counted_oob",
          [
            "(ns l6-n3 (:export [main]))",
            "(defn- sumv [v :vector-i64 n :i64] :i64",
            "  (loop [i 0 s 0] (if (= i n) s (recur (+ i 1) (+ s (vector-at v i))))))",
            "(defn main [] :i64 (sumv [1 2 3 4] 5))",
          ].join("\n"),
        ),
        // Negative control 4: BIV negative base traps exit 120
        compileStatic(
          work,
          "neg4_biv_negbase",
          [
            "(ns l6-n4 (:export [main]))",
            "(defn- biv [v :vector-i64 base :i64 n :i64] :i64",
            "  (loop [i 0 s 0] (if (= i n) s (recur (+ i 1) (+ s (vector-at v (+ base i)))))))",
            "(defn main [] :i64 (biv [1 2 3 4] -1 3))",
          ].join("\n"),
        ),
        // Negative control 5: BIV base + n > len traps exit 120
        compileStatic(
          work,
          "neg5_biv_hi_oob",
          [
            "(ns l6-n5 (:export [main]))",
            "(defn- biv [v :vector-i64 base :i64 n :i64] :i64",
            "  (loop [i 0 s 0] (if (= i n) s (recur (+ i 1) (+ s (vector-at v (+ base i)))))))",
            "(defn main [] :i64 (biv [1 2 3 4] 2 3))",
          ].join("\n"),
        ),
        // Negative control 6: exact KEXE_FUEL boundary (used succeeds, used - 1 stops on fuel)
        compileStatic(
          work,
          "neg6_fuel_exact",
          [
            "(ns l6-n6 (:export [main]))",
            "(defn- sumv [v :vector-i64 n :i64] :i64",
            "  (loop [i 0 s 0] (if (= i n) s (recur (+ i 1) (+ s (vector-at v i))))))",
            "(defn main [] :i64 (sumv [1 2 3 4 5 6 7 8 9 10 11 12] 12))",
          ].join("\n"),
        ),
        // Negative control 7: dead-branch / 0-trip empty vector does not false-trap
        compileStatic(
          work,
          "neg7_empty_zero_trip",
          [
            "(ns l6-n7 (:export [main]))",
            "(defn- sumv [v :vector-i64 n :i64] :i64",
            "  (loop [i 0 s 0] (if (= i n) s (recur (+ i 1) (+ s (vector-at v (bit-and i 15)))))))",
            "(defn main [] :i64 (+ 42 (sumv [] 0)))",
          ].join("\n"),
        ),
        // Negative control 8: mixed proven hoist + diaA? cmov-diamond OOB index traps exit 120
        compileStatic(
          work,
          "neg8_mixed_diamond_oob",
          [
            "(ns l6-n8 (:export [main]))",
            "(defn- mix [a :vector-i64 b :vector-i64 n :i64] :i64",
            "  (loop [i 0 s 0]",
            "    (if (= i n) s",
            "      (let [x (vector-at a i)",
            "            y (vector-at b (if (= i 2) 99 0))]",
            "        (recur (+ i 1) (+ s (+ x y)))))))",
            "(defn main [] :i64 (mix [1 2 3 4] [10 20] 4))",
          ].join("\n"),
        ),
        // Negative control 9: vector-assoc! mutates in place while vector-assoc preserves v[2]=30
        compileStatic(
          work,
          "neg9_assoc_alias",
          [
            "(ns l6-n9 (:export [main]))",
            "(defn main [] :i64",
            "  (let [v [10 20 30 40]",
            "        a (vector-assoc! v 1 99)",
            "        b (vector-assoc v 2 77)]",
            "    (+ (* 1000000 (vector-at v 2)) (+ (* 10000 (vector-at v 1)) (+ (* 100 (vector-at a 1)) (vector-at b 2))))))",
          ].join("\n"),
        ),
        // Negative control 10: early-exit loop exact KEXE_FUEL boundary
        compileStatic(
          work,
          "neg10_early_exit_fuel",
          [
            "(ns l6-n10 (:export [main]))",
            "(defn- findv [v :vector-i64 target :i64 n :i64] :i64",
            "  (loop [i 0]",
            "    (if (= i n) -1",
            "      (if (= (vector-at v i) target) i (recur (+ i 1))))))",
            "(defn main [] :i64 (findv [3 6 9 12 15 18 21 24] 15 8))",
          ].join("\n"),
        ),
      ];

      const { results, fuel } = runElfsOnGad(work, elfs, ["neg6_fuel_exact.elf", "neg10_early_exit_fuel.elf"]);

      // pat-m-iv: sum_{t=0..15}((8+t)*(2t+1)) = 8*256 + sum(2t^2 + t) = 2048 + 2*1240 + 120 = 4648
      // pat-biv: sum_{i=0..7}(3*(3+i)) = 3 * 52 = 156
      // pat-nc(255): 8-bit pop -> x = 255,127,63,31,15,7,3,1 -> x&15 = 15,15,15,15,15,7,3,1 -> sum=86 -> *3=258
      // total = 4648 + 156 + 258 = 5062
      // pat-m-let: sum_{t=0..15}(8+t) = 16*8 + 120 = 248; total = 5062 + 248 = 5310
      assert.equal(parseResult(results.get("pos_run.elf")!.stdout), 5310n);
      assert.equal(parseResult(results.get("neg1_short_ok.elf")!.stdout), 100n);
      for (const oobName of ["neg2_short_oob.elf", "neg3_counted_oob.elf", "neg4_biv_negbase.elf", "neg5_biv_hi_oob.elf", "neg8_mixed_diamond_oob.elf"]) {
        const r = results.get(oobName)!;
        assert.equal(r.status, 120, `${oobName} must trap exit 120, got ${r.status}: ${r.stderr}`);
        assert.match(r.stderr, /KEXE_TRAP \{:kind :signal :signal :SIGILL\}/, `${oobName} must emit SIGILL trap`);
      }
      assert.equal(parseResult(results.get("neg7_empty_zero_trip.elf")!.stdout), 42n);
      assert.equal(parseResult(results.get("neg9_assoc_alias.elf")!.stdout), 30999977n);

      for (const [name, want] of [["neg6_fuel_exact.elf", 78n], ["neg10_early_exit_fuel.elf", 4n]] as const) {
        const f = fuel.get(name)!;
        assert.ok(f.used > 0, `${name} must report fuel used > 0, got: ${f.full.stdout}`);
        assert.equal(f.exact.status, 0, `${name} at exact fuel=${f.used} must succeed: ${f.exact.stderr}`);
        assert.equal(parseResult(f.exact.stdout), want, `${name} exact fuel result mismatch`);
        assert.notEqual(f.minus1.status, 0, `${name} at fuel=${f.used - 1} must stop`);
        assert.match(f.minus1.stdout + f.minus1.stderr, /fuel|budget/i, `${name} fuel-1 must report fuel stop`);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
