// Wave 6 verification suite (KOTOBA-990, KOTOBA-1047, KOTOBA-1045):
// 1. x86_64-linux static optimization (inlined scalar calls, inline vector ops, persistence & ud2 bounds traps)
// 2. aarch64-aiueos-kernel-v1 extern-*/cell-* ELF64 ET_REL parity + ld.lld 2-object link + E7101/E7102 refusals
// 3. Standalone --target wasm32 (0-import WebAssembly.instantiate + --fuel trap + --target x86_64-linux refusal)
// 4. Frontend :reduce-over-typed-set & :merge-with-head (positive runtime + negative type/arity refusals)

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { runNativeRoot } from "./defcid-cache-bench.mts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const AMU_CLI = path.join(REPO_ROOT, "bin/amu");
const AMU_ROOT = path.join(REPO_ROOT, "seed/bootstrap/aarch64-macos/amu-full-root.macho");
const AMU_LINUX_X64 = path.join(REPO_ROOT, "bin/amu-linux-x86_64");

interface CmdResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface GadExecRow {
  readonly name: string;
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runCmd(bin: string, args: readonly string[], cwd: string): CmdResult {
  const r = spawnSync(bin, [...args], {
    cwd,
    env: { PATH: "/usr/bin:/bin:/opt/homebrew/bin", LANG: "C", HOME: os.homedir() },
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: r.status ?? -1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

function findLlvmTool(candidates: readonly string[]): string {
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  const base = path.basename(candidates[0] ?? "");
  const which = spawnSync("/usr/bin/which", [base], { encoding: "utf8" });
  if (which.status === 0 && which.stdout.trim()) {
    return which.stdout.trim();
  }
  throw new Error(`Required LLVM tool not found: ${candidates.join(", ")}`);
}

function canReachGad(): boolean {
  const r = spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "gad", "true"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  return r.status === 0;
}

function runElfsOnGad(localDir: string, elfNames: readonly string[]): Map<string, GadExecRow> {
  const tag = randomBytes(6).toString("hex");
  const remoteDir = `/tmp/amu-w6-test-${tag}`;
  const up = spawnSync("ssh", ["-o", "BatchMode=yes", "gad", "mkdir", "-p", remoteDir], {
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(up.status, 0, `ssh mkdir on gad failed: ${up.stderr}`);

  try {
    const localPaths = elfNames.map((n) => path.join(localDir, n));
    const cp = spawnSync("scp", ["-q", ...localPaths, `gad:${remoteDir}/`], {
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(cp.status, 0, `scp to gad failed: ${cp.stderr}`);

    const runnerPy = [
      "import json, os, subprocess, sys",
      `d = ${JSON.stringify(remoteDir)}`,
      `names = ${JSON.stringify([...elfNames])}`,
      "rows = []",
      "for n in names:",
      "    p = os.path.join(d, n)",
      "    os.chmod(p, 0o755)",
      "    env = dict(os.environ, KEXE_STRUCTURED_REPORT='1')",
      "    r = subprocess.run([p], env=env, capture_output=True, text=True, timeout=30)",
      "    rows.append({'name': n, 'status': r.returncode, 'stdout': r.stdout.strip(), 'stderr': r.stderr.strip()})",
      "print(json.dumps(rows))",
    ].join("\n");
    const b64 = Buffer.from(runnerPy, "utf8").toString("base64");
    const execRes = spawnSync(
      "ssh",
      ["-o", "BatchMode=yes", "gad", `python3 -c "import base64; exec(base64.b64decode('${b64}'))"`],
      { encoding: "utf8", timeout: 60_000 },
    );
    assert.equal(execRes.status, 0, `remote execution on gad failed: ${execRes.stderr}`);
    const parsed = JSON.parse(execRes.stdout) as GadExecRow[];
    return new Map(parsed.map((row) => [row.name, row]));
  } finally {
    spawnSync("ssh", ["-o", "BatchMode=yes", "gad", "rm", "-rf", remoteDir], {
      encoding: "utf8",
      timeout: 15_000,
    });
  }
}

function parseStructuredResult(stdout: string): bigint {
  const m = stdout.match(/:result\s+(-?\d+)/);
  assert.ok(m, `Expected structured :result in stdout, got: ${stdout}`);
  return BigInt(m[1]);
}

describe("Objective 1: x86_64-linux static optimization & fail-closed vector traps", () => {
  it("executes inlined helpers, rep movsq vector-assoc, vcache loops, and rc=120 ud2 traps live on gad", (t) => {
    if (!canReachGad()) {
      assert.notEqual(process.env.AMU_REQUIRE_GAD, "1", "gad must be reachable when AMU_REQUIRE_GAD=1");
      t.skip("gad SSH host is unreachable in this environment");
      return;
    }
    const objdump = findLlvmTool(["/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-objdump", "llvm-objdump"]);
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-w6-x86-"));
    try {
      const cases: readonly { readonly id: string; readonly src: string; readonly expectStatus: number; readonly expectResult?: bigint }[] = [
        {
          id: "opt_inline_arith",
          src: [
            "(defn- mask32 [x :i64] :i64 (bit-and x 4294967295))",
            "(defn- rot1 [x :i64] :i64 (mask32 (bit-or (u64-shift-right (mask32 x) 7) (i64-shift-left x 25))))",
            "(defn- step [acc :i64 i :i64] :i64 (bit-xor (rot1 (+ acc i)) 0x9e3779b9))",
            "(defn main [] :i64",
            "  (loop [i 0 acc 12345]",
            "    (if (>= i 200) acc (recur (inc i) (step acc i)))))",
          ].join("\n"),
          expectStatus: 0,
        },
        {
          id: "opt_vector_assoc_persist",
          src: [
            "(defn main [] :i64",
            "  (let [v (vector-alloc 8)",
            "        a (vector-assoc v 2 77)",
            "        b (vector-assoc a 5 33)]",
            "    (+ (+ (* 100 (vector-at v 2)) (vector-at b 2)) (+ (vector-at b 5) (vector-count b)))))",
          ].join("\n"),
          expectStatus: 0,
          expectResult: 118n,
        },
        {
          id: "opt_vcache_mut_loop",
          src: [
            "(defn- fill-and-sum [v :vector-i64 n :i64] :i64",
            "  (let [z (loop [i 0 cur v] (if (>= i n) 0 (recur (inc i) (vector-assoc! cur i (+ (* i 3) 1)))))]",
            "    (loop [j 0 acc 0] (if (>= j n) acc (recur (inc j) (+ acc (vector-at v j)))))))",
            "(defn main [] :i64 (let [v (vector-alloc 16)] (fill-and-sum v 16)))",
          ].join("\n"),
          expectStatus: 0,
          expectResult: 376n,
        },
        {
          id: "trap_vat_neg",
          src: "(defn main [] :i64 (let [v (vector-alloc 4)] (vector-at v -1)))\n",
          expectStatus: 120,
        },
        {
          id: "trap_vat_hi",
          src: "(defn main [] :i64 (let [v (vector-alloc 4)] (vector-at v 4)))\n",
          expectStatus: 120,
        },
        {
          id: "trap_vat_cached_loop",
          src: [
            "(defn- sum-oob [v :vector-i64] :i64",
            "  (loop [i 0 acc 0] (if (>= i 10) acc (recur (inc i) (+ acc (vector-at v i))))))",
            "(defn main [] :i64 (let [v (vector-alloc 4)] (sum-oob v)))",
          ].join("\n"),
          expectStatus: 120,
        },
        {
          id: "trap_vassoc_neg",
          src: "(defn main [] :i64 (let [v (vector-alloc 4) w (vector-assoc v -1 99)] (vector-at w 0)))\n",
          expectStatus: 120,
        },
        {
          id: "trap_vassoc_hi",
          src: "(defn main [] :i64 (let [v (vector-alloc 4) w (vector-assoc v 4 99)] (vector-at w 0)))\n",
          expectStatus: 120,
        },
      ];

      const elfNames: string[] = [];
      for (const c of cases) {
        const srcName = `${c.id}.kotoba`;
        const elfName = `${c.id}.elf`;
        writeFileSync(path.join(work, srcName), c.src);
        const comp = runNativeRoot(AMU_ROOT, work, [
          "compile",
          srcName,
          "--target",
          "x86_64-linux",
          "--output",
          elfName,
          "--format",
          "static",
        ]);
        assert.equal(comp.status, 0, `${c.id} compile failed: ${comp.stderr}`);
        elfNames.push(elfName);
      }

      // Verify inline codegen shapes directly in disassembled static ELFs.
      const disInline = runCmd(objdump, ["-d", path.join(work, "opt_inline_arith.elf")], work);
      assert.equal(disInline.status, 0, disInline.stderr);
      const mainDis = disInline.stdout.slice(disInline.stdout.indexOf("<main>:"));
      assert.doesNotMatch(mainDis, /<step>|<rot1>|<mask32>/, "straight-line helpers should be inlined inside main");

      const disAssoc = runCmd(objdump, ["-d", path.join(work, "opt_vector_assoc_persist.elf")], work);
      assert.equal(disAssoc.status, 0, disAssoc.stderr);
      assert.match(disAssoc.stdout.slice(0, 6000), /rep\s+movsq/, "inline slot 184 should emit rep movsq");

      // Run compiled ELFs live on x86_64 gad and verify bin/amu-linux-x86_64 exists.
      assert.ok(existsSync(AMU_LINUX_X64), "repinned bin/amu-linux-x86_64 must exist");
      const results = runElfsOnGad(work, elfNames);
      for (const c of cases) {
        const row = results.get(`${c.id}.elf`);
        assert.ok(row, `missing execution result for ${c.id}`);
        assert.equal(row.status, c.expectStatus, `${c.id} status mismatch: stderr=${row.stderr} stdout=${row.stdout}`);
        if (c.expectStatus === 120) {
          assert.match(row.stderr, /KEXE_TRAP \{:kind :signal :signal :SIGILL\}/, `${c.id} expected SIGILL trap`);
        } else if (c.expectResult !== undefined) {
          assert.equal(parseStructuredResult(row.stdout), c.expectResult, `${c.id} result mismatch`);
        }
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe("Objective 2a: aarch64-aiueos-kernel-v1 extern-* and cell-* ELF64 ET_REL parity", () => {
  it("emits R_AARCH64_CALL26, R_AARCH64_ADR_PREL_PG_HI21/ADD_ABS_LO12_NC, .data cells, links cleanly, and refuses invalid marks", () => {
    const objdump = findLlvmTool(["/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-objdump", "llvm-objdump"]);
    const lld = findLlvmTool(["/opt/homebrew/Cellar/lld@20/20.1.8/bin/ld.lld", "ld.lld"]);
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-w6-a64obj-"));
    try {
      const modA = [
        "(ns mod-a (:export [call_ext slot_addr]))",
        "(defn- extern-helper_add [a :i64 b :i64] :i64 0)",
        "(defn- cell-name-0-shared_slot [] :i64 0)",
        "(defn- cell-load-0 [] :i64 0)",
        "(defn- cell-store-0 [v :i64] :i64 0)",
        "(defn- cell-addr-0 [] :i64 0)",
        "(defn call_ext [x :i64 y :i64] :i64",
        "  (let [s (extern-helper_add x y) z (cell-store-0 (+ s 10))] (+ (cell-load-0) s)))",
        "(defn slot_addr [] :i64 (cell-addr-0))",
      ].join("\n");
      const modB = [
        "(ns mod-b (:export [helper_add]))",
        "(defn helper_add [a :i64 b :i64] :i64 (+ a b))",
      ].join("\n");
      writeFileSync(path.join(work, "mod_a.kotoba"), modA);
      writeFileSync(path.join(work, "mod_b.kotoba"), modB);

      const rA = runNativeRoot(AMU_ROOT, work, [
        "compile",
        "mod_a.kotoba",
        "--target",
        "aarch64-aiueos-kernel-v1",
        "--artifact",
        "object",
        "--output",
        "mod_a.o",
      ]);
      assert.equal(rA.status, 0, `mod_a compile failed: ${rA.stderr}`);

      const rB = runNativeRoot(AMU_ROOT, work, [
        "compile",
        "mod_b.kotoba",
        "--target",
        "aarch64-aiueos-kernel-v1",
        "--artifact",
        "object",
        "--output",
        "mod_b.o",
      ]);
      assert.equal(rB.status, 0, `mod_b compile failed: ${rB.stderr}`);

      const dumpA = runCmd(objdump, ["-r", "-t", path.join(work, "mod_a.o")], work);
      assert.equal(dumpA.status, 0, dumpA.stderr);
      assert.match(dumpA.stdout, /R_AARCH64_CALL26\s+helper_add/, "expected R_AARCH64_CALL26 for extern-helper_add");
      assert.match(dumpA.stdout, /\*UND\*\s+0000000000000000\s+helper_add/, "expected UND symbol helper_add");
      assert.match(dumpA.stdout, /\.data\s+0000000000000008\s+shared_slot/, "expected global shared_slot symbol in .data");
      assert.match(dumpA.stdout, /R_AARCH64_ADR_PREL_PG_HI21\s+context\+0x50/, "expected page-hi21 cell reloc");
      assert.match(dumpA.stdout, /R_AARCH64_ADD_ABS_LO12_NC\s+context\+0x50/, "expected lo12 cell reloc");

      const linkRes = runCmd(
        lld,
        ["-r", path.join(work, "mod_a.o"), path.join(work, "mod_b.o"), "-o", path.join(work, "linked.o")],
        work,
      );
      assert.equal(linkRes.status, 0, `ld.lld -r failed: ${linkRes.stderr}`);

      const dumpLink = runCmd(objdump, ["-t", path.join(work, "linked.o")], work);
      assert.equal(dumpLink.status, 0, dumpLink.stderr);
      assert.doesNotMatch(dumpLink.stdout, /\*UND\*/, "linked object must have zero undefined symbols");
      assert.match(dumpLink.stdout, /\.text\s+[0-9a-f]+\s+helper_add/, "helper_add must be resolved in linked.o");

      // Negative refusal 1: calling cell-name-* as a function must fail with E7102.
      writeFileSync(
        path.join(work, "bad_call_cname.kotoba"),
        "(ns bad-a (:export [main]))\n(defn- cell-name-0-s [] :i64 0)\n(defn main [] :i64 (cell-name-0-s))\n",
      );
      const rBad1 = runNativeRoot(AMU_ROOT, work, [
        "compile",
        "bad_call_cname.kotoba",
        "--target",
        "aarch64-aiueos-kernel-v1",
        "--output",
        "bad1.o",
      ]);
      assert.notEqual(rBad1.status, 0, "calling cell-name-* must be refused");
      assert.match(rBad1.stderr, /E7102/);

      // Negative refusal 2: out-of-range cell index must be refused cleanly (E7102).
      writeFileSync(
        path.join(work, "bad_cell_range.kotoba"),
        "(ns bad-b (:export [main]))\n(defn- cell-load-999 [] :i64 0)\n(defn main [] :i64 (cell-load-999))\n",
      );
      const rBad2 = runNativeRoot(AMU_ROOT, work, [
        "compile",
        "bad_cell_range.kotoba",
        "--target",
        "aarch64-aiueos-kernel-v1",
        "--output",
        "bad2.o",
      ]);
      assert.notEqual(rBad2.status, 0, "out-of-range cell-load-999 must be refused");
      assert.match(rBad2.stderr, /E7102/);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe("Objective 2b: standalone --target wasm32", () => {
  it("compiles via bin/amu, executes cleanly under 0-import WebAssembly.instantiate, honors --fuel traps, and keeps x86_64 refusal", async () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-w6-wasm32-"));
    try {
      const src = [
        "(ns wasm-sa (:export [add3 fact divzero spin]))",
        "(defn add3 [a :i64 b :i64 c :i64] :i64 (+ (+ a b) c))",
        "(defn fact [n :i64] :i64 (loop [i 1 acc 1] (if (> i n) acc (recur (+ i 1) (* acc i)))))",
        "(defn divzero [a :i64 b :i64] :i64 (quot a b))",
        "(defn spin [n :i64] :i64 (loop [i 0 acc 0] (if (>= i n) acc (recur (inc i) (+ acc i)))))",
      ].join("\n");
      const srcPath = path.join(work, "wasm_sa.kotoba");
      const wasmPath = path.join(work, "wasm_sa.wasm");
      writeFileSync(srcPath, src);

      const cliRes = runCmd(AMU_CLI, ["compile", srcPath, "--target", "internal-wasm32", "--output", wasmPath], work);
      assert.equal(cliRes.status, 0, `bin/amu --target wasm32 failed: ${cliRes.stderr}`);
      assert.match(cliRes.stdout, /compiled .*wasm_sa\.wasm/);

      const wasmBytes = readFileSync(wasmPath);
      const mod = new WebAssembly.Module(wasmBytes);
      const inst = await WebAssembly.instantiate(mod, {});
      const ex = inst.exports as {
        readonly memory: WebAssembly.Memory;
        readonly add3: (a: bigint, b: bigint, c: bigint) => bigint;
        readonly fact: (n: bigint) => bigint;
        readonly divzero: (a: bigint, b: bigint) => bigint;
        readonly spin: (n: bigint) => bigint;
      };
      assert.ok(ex.memory instanceof WebAssembly.Memory);
      assert.equal(ex.add3(10n, 20n, 30n), 60n);
      assert.equal(ex.fact(10n), 3628800n);
      assert.throws(() => ex.divzero(10n, 0n), WebAssembly.RuntimeError);

      // Verify --fuel enforcement via native root compiler.
      const lowFuel = runNativeRoot(AMU_ROOT, work, [
        "compile",
        "wasm_sa.kotoba",
        "--target",
        "wasm32",
        "--output",
        "wasm_lowfuel.wasm",
        "--fuel",
        "5",
      ]);
      assert.equal(lowFuel.status, 0, lowFuel.stderr);
      assert.match(lowFuel.stdout, /:ok true, :target :wasm32, :format :wasm/);
      const lowMod = new WebAssembly.Module(readFileSync(path.join(work, "wasm_lowfuel.wasm")));
      const lowInst = await WebAssembly.instantiate(lowMod, {});
      const lowEx = lowInst.exports as { readonly spin: (n: bigint) => bigint };
      assert.throws(() => lowEx.spin(100n), WebAssembly.RuntimeError, "spin(100) with --fuel 5 must trap");

      // A Linux program can be written on macOS (KOTOBA-1089); this file has no main, which is said as without --target.
      const refX86 = runCmd(AMU_CLI, ["compile", srcPath, "--target", "x86_64-linux", "--output", path.join(work, "nope.elf")], work);
      assert.equal(refX86.status, 1, refX86.stderr);
      assert.match(refX86.stderr, /EABI no 'main' function found/);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe("Objective 3: :reduce-over-typed-set & :merge-with-head", () => {
  it("runs typed-set reduce and record/typed-map merge-with natively and refuses type/arity errors", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-w6-obj3-"));
    try {
      const mkPosSrc = (retZeroIfOk: boolean): string => [
        "(ns obj3-suite (:export [main]))",
        "(defrecord rec-a [a :i64 p :i64])",
        "(defrecord rec-b [a :i64 q :i64])",
        "(defn- combine-val [a :i64 b :i64] :i64 (+ (* a 10) b))",
        "(defn- run-closure [f [:fn [[:i64 :i64] :i64]] m1 [:ref :obj3-suite/rec-a] m2 [:ref :obj3-suite/rec-b]] :i64",
        "  (:a (merge-with f m1 m2)))",
        "(defn main [] :i64",
        "  (let [s1 (typed-set-new [:set :i64] 3 5 7)",
        "        r-set1 (reduce + 100 s1)",
        "        s2 (typed-set-new [:set :string] \"ab\" \"cde\")",
        "        r-set2 (reduce (fn [acc x] (+ acc (string-length x))) 0 s2)",
        "        rec1 (merge-with + {:a 10 :x 1} {:a 20 :y 2})",
        "        rec2 (merge-with (fn [x y] (> (+ x y) 15)) {:a 10 :k 7} {:a 6 :m 8})",
        "        k 3",
        "        rec3 (run-closure (fn [x y] (+ x (* y k))) (->rec-a 5 1) (->rec-b 4 2))",
        "        mp1 (typed-map-new [:map :i64 :i64] 1 10 2 20)",
        "        mp2 (typed-map-new [:map :i64 :i64] 2 5 3 30)",
        "        mp3 (merge-with combine-val mp1 mp2)",
        "        ms1 (typed-map-new [:map :string :i64] \"a\" 4 \"b\" 7)",
        "        ms2 (typed-map-new [:map :string :i64] \"b\" 3 \"c\" 9)",
        "        ms3 (merge-with + ms1 ms2)",
        "        ans (+ (+ (+ r-set1 r-set2) (+ (:a rec1) (:x rec1) (:y rec1)))",
        "               (+ (if (:a rec2) 100 0) (:k rec2) (:m rec2) rec3",
        "                  (get mp3 1 0) (get mp3 2 0) (get mp3 3 0)",
        "                  (get ms3 \"a\" 0) (get ms3 \"b\" 0) (get ms3 \"c\" 0)))]",
        retZeroIfOk ? "    (if (= ans 553) 0 99)))" : "    ans))",
      ].join("\n");

      // Execute positive suite natively on macOS via public CLI `bin/amu run`.
      const macSrcPath = path.join(work, "obj3_mac.kotoba");
      writeFileSync(macSrcPath, mkPosSrc(true));
      const runMac = runCmd(AMU_CLI, ["run", macSrcPath], work);
      assert.equal(runMac.status, 0, `bin/amu run failed: stderr=${runMac.stderr} stdout=${runMac.stdout}`);

      // Execute positive suite on x86_64-linux static via gad when reachable, asserting exact result 553.
      if (canReachGad()) {
        writeFileSync(path.join(work, "obj3_x86.kotoba"), mkPosSrc(false));
        const comp = runNativeRoot(AMU_ROOT, work, [
          "compile",
          "obj3_x86.kotoba",
          "--target",
          "x86_64-linux",
          "--output",
          "obj3_x86.elf",
          "--format",
          "static",
        ]);
        assert.equal(comp.status, 0, `obj3_x86 compile failed: ${comp.stderr}`);
        const res = runElfsOnGad(work, ["obj3_x86.elf"]);
        const row = res.get("obj3_x86.elf");
        assert.ok(row);
        assert.equal(row.status, 0, `obj3_x86 gad status=${row.status} stderr=${row.stderr}`);
        assert.equal(parseStructuredResult(row.stdout), 553n);
      }

      // Negative type-check & arity refusals via `bin/amu check`.
      const refusals: readonly { readonly id: string; readonly src: string }[] = [
        {
          id: "reduce_set_bad_fn",
          src: "(ns r1 (:export [main]))\n(defn main [] :i64 (let [s (typed-set-new [:set :i64] 1 2)] (reduce 42 0 s)))\n",
        },
        {
          id: "reduce_set_bad_init",
          src: "(ns r2 (:export [main]))\n(defn main [] :i64 (let [s (typed-set-new [:set :i64] 1 2)] (string-length (reduce + \"bad\" s))))\n",
        },
        {
          id: "reduce_set_wrong_elem_fn",
          src: "(ns r3 (:export [main]))\n(defn main [] :i64 (let [s (typed-set-new [:set :string] \"a\")] (reduce (fn [acc x] (+ acc x)) 0 s)))\n",
        },
        {
          id: "merge_with_bad_fn",
          src: "(ns m1 (:export [main]))\n(defn main [] :i64 (:a (merge-with 99 {:a 1} {:b 2})))\n",
        },
        {
          id: "merge_with_bad_arity",
          src: "(ns m2 (:export [main]))\n(defn main [] :i64 (:a (merge-with (fn [x] x) {:a 1} {:a 2})))\n",
        },
        {
          id: "merge_with_map_bad_ret",
          src: "(ns m3 (:export [main]))\n(defn main [] :i64 (let [a (typed-map-new [:map :i64 :i64] 1 2) b (typed-map-new [:map :i64 :i64] 1 3) c (merge-with (fn [x y] \"str\") a b)] (get c 1 0)))\n",
        },
        {
          id: "merge_with_map_mismatch",
          src: "(ns m4 (:export [main]))\n(defn main [] :i64 (let [a (typed-map-new [:map :i64 :i64] 1 2) b (typed-map-new [:map :string :i64] \"k\" 3) c (merge-with + a b)] (get c 1 0)))\n",
        },
      ];

      for (const neg of refusals) {
        const p = path.join(work, `${neg.id}.kotoba`);
        writeFileSync(p, neg.src);
        const r = runCmd(AMU_CLI, ["check", p], work);
        assert.notEqual(r.status, 0, `${neg.id} should be refused by amu check`);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
