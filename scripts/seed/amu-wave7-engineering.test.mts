// Wave 7 Amu engineering verification suite (KOTOBA-987, KOTOBA-990, KOTOBA-1047, KOTOBA-1045):
// - KOTOBA-987 remaining 2 frontend heads (:element-type-polymorphism & pure-form metadata descriptor, ^ refusal)
// - In-seed ADR-0410 SMP atomics (x86_64 & aarch64), ELF64 ET_DYN (--artifact shared + DT_NEEDED/DT_VERNEED/PT_TLS/RELRO)
// - Shared & static --dwarf verification (llvm-dwarfdump --verify), PE32+ (x86_64-windows), arm64-ios (MH_DYLIB)
// - Packaged bin/amu: definition-cids, --cache-dir hit/miss & tamper ECACHE, multi-target emit
// - Wave 7 x86_64 opt regressions (vcache + [] xr-scratch disjointness, linear vector-assoc slot 208, ud2 bounds traps)
// - Unchanged oneExport SHA-256 byte-identity, Lean 4 10-package checks, and F1 == F2 == F3 fixed-point receipt
//
// Run: node --experimental-strip-types --test scripts/seed/amu-wave7-engineering.test.mts

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { runNativeRoot } from "./defcid-cache-bench.mts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const AMU_ROOT = path.join(ROOT, "seed/bootstrap/aarch64-macos/amu-full-root.macho");
const AMU_CLI = path.join(ROOT, "bin/amu");
const AMU_LINUX_X64 = path.join(ROOT, "bin/amu-linux-x86_64");

const X86_ONE_EXPORT_SHA256 = "4d68de1d09d2404b9df5bfabed223ae8b084962e26acee44f73a519e78122af7";
const AARCH64_ONE_EXPORT_SHA256 = "d710bd0170d39382cce70b3ebd795c1cb54beee248f5a15e25b010842aa84181";

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function runCmd(
  bin: string,
  args: readonly string[],
  cwd: string,
): { stdout: string; stderr: string; status: number } {
  const env = bin === AMU_CLI ? Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "HOME")) : process.env;
  try {
    const out = execFileSync(bin, [...args], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 32 * 1024 * 1024,
    });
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

function findLlvmTool(candidates: readonly string[]): string {
  for (const cand of candidates) {
    const probe = runCmd(cand, ["--version"], ROOT);
    if (probe.status === 0) return cand;
  }
  throw new Error(`Required LLVM tool not found among: ${candidates.join(", ")}`);
}

let cachedGadReachable: boolean | null = null;
function canReachGad(): boolean {
  if (cachedGadReachable !== null) return cachedGadReachable;
  const res = runCmd("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "gad", "true"], ROOT);
  cachedGadReachable = res.status === 0;
  return cachedGadReachable;
}

function runElfsOnGad(
  workDir: string,
  elfNames: readonly string[],
): Map<string, { status: number; stdout: string; stderr: string }> {
  const remoteDir = execFileSync(
    "ssh",
    ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad", "mktemp -d /tmp/amu-w7-test.XXXXXX"],
    { cwd: ROOT, encoding: "utf8", timeout: 20_000 },
  ).trim();
  assert.ok(remoteDir.startsWith("/tmp/amu-w7-test."), `unexpected gad remote dir: ${remoteDir}`);
  try {
    const paths = elfNames.map((n) => path.join(workDir, n));
    execFileSync(
      "scp",
      ["-q", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", ...paths, `gad:${remoteDir}/`],
      { cwd: ROOT, timeout: 60_000 },
    );
    const py = [
      "import json, os, subprocess, sys",
      "from pathlib import Path",
      `d = Path(${JSON.stringify(remoteDir)})`,
      `names = ${JSON.stringify(elfNames)}`,
      "out = {}",
      "env = dict(os.environ, KEXE_STRUCTURED_REPORT='1')",
      "for n in names:",
      "  p = d / n",
      "  p.chmod(0o755)",
      "  r = subprocess.run([str(p)], env=env, capture_output=True, text=True, timeout=30)",
      "  out[n] = {'status': r.returncode, 'stdout': r.stdout, 'stderr': r.stderr}",
      "print(json.dumps(out))",
    ].join("\n");
    const raw = execFileSync(
      "ssh",
      ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "gad", "python3 -"],
      { cwd: ROOT, input: py, encoding: "utf8", timeout: 120_000 },
    );
    const parsed = JSON.parse(raw) as Record<string, { status: number; stdout: string; stderr: string }>;
    return new Map(Object.entries(parsed));
  } finally {
    runCmd("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad", `rm -rf ${remoteDir}`], ROOT);
  }
}

function parseStructuredResult(stdout: string): bigint {
  const m = stdout.match(/:result\s+(-?\d+)/);
  assert.ok(m, `Expected structured :result in stdout, got: ${stdout}`);
  return BigInt(m[1]);
}

describe("Deliverable 1: KOTOBA-987 remaining 2 frontend heads", () => {
  it("supports :element-type-polymorphism & pure-form metadata descriptors and refuses ^ macros & invalid metadata", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-w7-k987-"));
    try {
      const posPath = path.join(work, "k987_pos.kotoba");
      writeFileSync(
        posPath,
        [
          "(ns w7-k987 (:export [main pub-fn]))",
          "(defn pub-fn {:doc \"bounded meta\" :added \"1.0\" :private false :const true :no-doc false} [x :i64] :i64 (+ x 1))",
          "(defn priv-fn {:private true} [x :i64] :i64 (* x 2))",
          "(defn- any-tag [x :any] :i64 1)",
          "(defn- v-cnt [v [:vector :any]] :i64 (vector-count v))",
          "(defn- s-cnt [s [:set :any]] :i64 (count s))",
          "(defn- l-cnt [l [:list :any]] :i64 (count l))",
          "(defn- m-cnt [m [:map :any :any]] :i64 (count m))",
          "(defn main [] :i64",
          "  (+ (+ (pub-fn 10) (priv-fn 5))",
          "     (+ (any-tag \"ok\") (v-cnt [1 2 3]) (s-cnt (typed-set-new [:set :string] \"a\" \"b\")))",
          "     (+ (l-cnt (list 1 2)) (m-cnt (typed-map-new [:map :string :i64] \"k\" 9)))))",
        ].join("\n"),
      );

      const chk = runCmd(AMU_CLI, ["check", posPath], work);
      assert.equal(chk.status, 0, `check failed: ${chk.stderr}`);
      const run = runCmd(AMU_CLI, ["run", posPath], work);
      assert.equal(run.status, 0, `run failed: ${run.stderr}`);
      assert.equal(run.stdout.trim(), "30");

      // KOTOBA-987 (was: the lexer dropped ^meta, so a ^:private function stayed exported): ^:private and
      // ^{.. :private true ..} now make the function private exactly like {:private true}. Named in :export it is
      // refused with E2008; it stays callable inside its own module.
      const caretExportPath = path.join(work, "caret_export.kotoba");
      writeFileSync(caretExportPath, "(ns compat-a (:export [f]))\n(defn ^:private f [x :i64] :i64 (+ x 1))\n");
      const caretExport = runCmd(AMU_CLI, ["check", caretExportPath], work);
      assert.notEqual(caretExport.status, 0, "a ^:private function named in :export must be refused");
      assert.match(caretExport.stderr, /E2008 export of private function 'f'/);
      const caretMapPath = path.join(work, "caret_map_export.kotoba");
      writeFileSync(
        caretMapPath,
        "(ns c3 (:export [main f]))\n(defn ^{:doc \"x\" :private true} f [x :i64] :i64 x)\n(defn main [] :i64 (f 1))\n",
      );
      assert.match(runCmd(AMU_CLI, ["check", caretMapPath], work).stderr, /E2008 export of private function 'f'/);
      const caretCallPath = path.join(work, "caret_callable.kotoba");
      writeFileSync(caretCallPath, "(ns caret2 (:export [main]))\n(defn ^:private h [x :i64] :i64 x)\n(defn main [] :i64 (h 4))\n");
      const caretCall = runCmd(AMU_CLI, ["run", caretCallPath], work);
      assert.equal(caretCall.status, 0, `^:private callee must stay callable: ${caretCall.stderr}`);
      assert.equal(caretCall.stdout.trim(), "4");
      // metadata that does not say private keeps the function public (no accidental narrowing)
      const stillPublic: readonly { readonly id: string; readonly src: string }[] = [
        { id: "map_private_false", src: "(ns c4 (:export [main f]))\n(defn ^{:private false} f [x :i64] :i64 x)\n(defn main [] :i64 (f 1))\n" },
        { id: "no_doc", src: "(ns c5 (:export [main f]))\n(defn ^:no-doc f [x :i64] :i64 x)\n(defn main [] :i64 (f 1))\n" },
        { id: "comment", src: "(ns c6 (:export [main f]))\n(defn ;; ^:private here is a comment\n f [x :i64] :i64 x)\n(defn main [] :i64 (f 1))\n" },
        { id: "string_in_meta", src: "(ns c7 (:export [main f]))\n(defn ^{:doc \"^:private :private true\"} f [x :i64] :i64 x)\n(defn main [] :i64 (f 1))\n" },
      ];
      for (const pub of stillPublic) {
        const p = path.join(work, `${pub.id}.kotoba`);
        writeFileSync(p, pub.src);
        const r = runCmd(AMU_CLI, ["check", p], work);
        assert.equal(r.status, 0, `${pub.id} must stay exportable: ${r.stderr}`);
      }

      const negatives: readonly { readonly id: string; readonly src: string }[] = [
        {
          id: "dangling_caret_syntax",
          src: "(ns neg-a (:export [main]))\n(defn main [] :i64 ^)\n",
        },
        {
          id: "unknown_meta_key",
          src: "(ns neg-b (:export [main]))\n(defn bad {:unknown-key true} [x :i64] :i64 x)\n(defn main [] :i64 0)\n",
        },
        {
          id: "non_bool_private_meta",
          src: "(ns neg-c (:export [main]))\n(defn bad {:private \"yes\"} [x :i64] :i64 x)\n(defn main [] :i64 0)\n",
        },
        {
          id: "export_private_meta",
          src: "(ns neg-d (:export [main bad]))\n(defn bad {:private true} [x :i64] :i64 x)\n(defn main [] :i64 (bad 1))\n",
        },
        {
          id: "poly_vector_type_mismatch",
          src: "(ns neg-e (:export [main]))\n(defn- v-cnt [v [:vector :any]] :i64 (vector-count v))\n(defn main [] :i64 (v-cnt 42))\n",
        },
      ];

      for (const neg of negatives) {
        const p = path.join(work, `${neg.id}.kotoba`);
        writeFileSync(p, neg.src);
        const r = runCmd(AMU_CLI, ["check", p], work);
        assert.notEqual(r.status, 0, `${neg.id} must be refused fail-closed`);
        if (neg.id === "export_private_meta") assert.match(r.stderr, /E2008 export of private function 'bad'/);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("admits an :any collection result on a generic, settled per specialization, and keeps E2105 elsewhere (KOTOBA-987)", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-k987-any-"));
    try {
      const positives: readonly { readonly id: string; readonly src: string; readonly out: string }[] = [
        {
          id: "set_ident",
          src: "(ns gen2 (:export [main]))\n(defn- ident [s [:set :any]] [:set :any] s)\n(defn main [] :i64 (count (ident (typed-set-new [:set :i64] 1 2))))\n",
          out: "2",
        },
        {
          id: "set_two_element_types",
          src: "(ns g3 (:export [main]))\n(defn- ident [s [:set :any]] [:set :any] s)\n(defn main [] :i64 (+ (count (ident (typed-set-new [:set :i64] 1 2))) (count (ident (typed-set-new [:set :symbol] (quote x))))))\n",
          out: "3",
        },
        {
          id: "result_element_type_kept",
          src: "(ns g4 (:export [main]))\n(defn- ident [s [:set :any]] [:set :any] s)\n(defn main [] :i64 (if (contains? (ident (typed-set-new [:set :i64] 1 2)) 2) 1 0))\n",
          out: "1",
        },
        // KOTOBA-1045: a specialization that calls itself (self_recursive was E2126 before)
        {
          id: "self_recursive",
          src: "(ns n8 (:export [main]))\n(defn- f [s [:set :any] n :i64] [:set :any] (if (= n 0) s (f s (- n 1))))\n(defn main [] :i64 (count (f (typed-set-new [:set :i64] 1) 2)))\n",
          out: "1",
        },
        {
          id: "self_recursive_grows",
          src: "(ns g6 (:export [main]))\n(defn- grow [s [:set :any] n :i64] [:set :any] (if (= n 0) s (grow (conj s n) (- n 1))))\n(defn main [] :i64 (count (grow (typed-set-new [:set :i64]) 3)))\n",
          out: "3",
        },
        {
          id: "self_recursive_two_types",
          src: "(ns g7 (:export [main]))\n(defn- keep* [s [:set :any] n :i64] [:set :any] (if (= n 0) s (keep* s (- n 1))))\n(defn main [] :i64 (+ (count (keep* (typed-set-new [:set :i64] 1 2 3) 3)) (count (keep* (typed-set-new [:set :string] \"a\") 2))))\n",
          out: "4",
        },
        {
          id: "bare_any",
          src: "(ns g5 (:export [main]))\n(defn- id [x :any] :any x)\n(defn main [] :i64 (+ (id 41) (string-length (id \"a\"))))\n",
          out: "42",
        },
      ];
      for (const pos of positives) {
        const p = path.join(work, `${pos.id}.kotoba`);
        writeFileSync(p, pos.src);
        const r = runCmd(AMU_CLI, ["run", p], work);
        assert.equal(r.status, 0, `${pos.id} must run: ${r.stderr}`);
        assert.equal(r.stdout.trim(), pos.out, pos.id);
      }
      const negatives: readonly { readonly id: string; readonly src: string; readonly err: RegExp }[] = [
        // no poly parameter: nothing settles the result, E2105 as before
        { id: "non_generic", src: "(ns n1 (:export [main]))\n(defn- f [x :i64] [:set :any] (typed-set-new [:set :i64] x))\n(defn main [] :i64 1)\n", err: /E2105/ },
        { id: "non_generic_bare", src: "(ns n9 (:export [main]))\n(defn- f [x :i64] :any x)\n(defn main [] :i64 1)\n", err: /E2105/ },
        { id: "unknown_element", src: "(ns n5 (:export [main]))\n(defn- f [s [:set :any]] [:set :nope] s)\n(defn main [] :i64 1)\n", err: /E2105/ },
        // the body's concrete type must have the declared shape
        { id: "wrong_shape_i64", src: "(ns n2 (:export [main]))\n(defn- f [s [:set :any]] [:set :any] 42)\n(defn main [] :i64 (f (typed-set-new [:set :i64] 1)))\n", err: /E2121 result of 'f' does not match its declared type \[:set :any\]/ },
        { id: "wrong_shape_vector", src: "(ns n3 (:export [main]))\n(defn- f [s [:set :any]] [:vector :any] s)\n(defn main [] :i64 (count (f (typed-set-new [:set :i64] 1))))\n", err: /E2121/ },
        // the settled element type is enforced at the caller
        { id: "element_type_enforced", src: "(ns n6 (:export [main]))\n(defn- ident [s [:set :any]] [:set :any] s)\n(defn main [] :i64 (if (contains? (ident (typed-set-new [:set :i64] 1 2)) \"x\") 1 0))\n", err: /E2104/ },
        // a generic has no single interface
        { id: "exported_generic", src: "(ns n4 (:export [main f]))\n(defn f [s [:set :any]] [:set :any] s)\n(defn main [] :i64 1)\n", err: /E2183/ },
        // KOTOBA-1045: a self call takes the provisional type of the parameter of the result's shape; a body of another type is refused
        { id: "self_recursive_wrong_branch", src: "(ns n10 (:export [main]))\n(defn- f [s [:set :any] n :i64] [:set :any] (if (= n 0) (typed-set-new [:set :string] \"x\") (f (conj s n) (- n 1))))\n(defn main [] :i64 (count (f (typed-set-new [:set :i64]) 3)))\n", err: /E2104|E2126/ },
        // (self_recursive_no_shape moved to ADR 0417's positives: a scalar :any result now settles to the item type)
      ];
      for (const neg of negatives) {
        const p = path.join(work, `${neg.id}.kotoba`);
        writeFileSync(p, neg.src);
        const r = runCmd(AMU_CLI, ["check", p], work);
        assert.notEqual(r.status, 0, `${neg.id} must be refused`);
        assert.match(r.stderr, neg.err, `${neg.id}: ${r.stderr}`);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("completes generics by score (ADR 0417): uncalled generics, element-settled results, mutual recursion, fn-ref (KOTOBA-1045)", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-adr0417-"));
    try {
      const positives: readonly { readonly id: string; readonly src: string; readonly out: string }[] = [
        // a scalar :any result settles to the item type of the first :any collection parameter, recursion included
        { id: "pick_recursive", src: "(ns a1 (:export [main]))\n(defn- pick [v [:vector :any] i :i64] :any (if (= i 0) (nth v 0) (pick v (- i 1))))\n(defn main [] :i64 (pick [7 8] 1))\n", out: "7" },
        { id: "last_two_types", src: "(ns a2 (:export [main]))\n(defn- lst [s [:set :any] i :i64] :any (if (= i (- (count s) 1)) (nth s i) (lst s (+ i 1))))\n(defn main [] :i64 (+ (lst (typed-set-new [:set :i64] 8) 0) (string-length (lst (typed-set-new [:set :string] \"abc\") 0))))\n", out: "11" },
        // mutual recursion between generics
        { id: "mutual_recursion", src: "(ns a3 (:export [main]))\n(defn- ev [s [:set :any] t [:set :any] n :i64] [:set :any] (if (= n 0) s (od (conj s (nth t 0)) t (- n 1))))\n(defn- od [s [:set :any] t [:set :any] n :i64] [:set :any] (if (= n 0) s (ev s t (- n 1))))\n(defn main [] :i64 (+ (count (ev (typed-set-new [:set :i64] 0) (typed-set-new [:set :i64] 9) 3)) (count (od (typed-set-new [:set :string] \"a\") (typed-set-new [:set :string] \"b\") 2))))\n", out: "4" },
        // a generic as a value where a fn type is expected, at two element types
        { id: "fn_ref_generic", src: "(ns a4 (:export [main]))\n(defn- u [a [:set :any] b [:set :any]] [:set :any] (loop [i 0 acc a] (if (< i (count b)) (recur (+ i 1) (conj acc (nth b i))) acc)))\n(defn- app2 [f [:fn [[[:set :i64] [:set :i64]] [:set :i64]]] a [:set :i64] b [:set :i64]] [:set :i64] (f a b))\n(defn- app2s [f [:fn [[[:set :string] [:set :string]] [:set :string]]] a [:set :string] b [:set :string]] [:set :string] (f a b))\n(defn main [] :i64 (+ (count (app2 (fn-ref u) (typed-set-new [:set :i64] 1) (typed-set-new [:set :i64] 2 3))) (count (app2s (fn-ref u) (typed-set-new [:set :string] \"a\") (typed-set-new [:set :string] \"a\" \"b\")))))\n", out: "5" },
        // uncalled generics that only check at one element type are admitted
        { id: "uncalled_string_only", src: "(ns a5 (:export [main]))\n(defn- slen [s [:set :any]] :i64 (string-length (nth s 0)))\n(defn main [] :i64 1)\n", out: "1" },
        { id: "uncalled_keyword_only", src: "(ns a6 (:export [main]))\n(defn- kw? [s [:set :any]] :bool (= (first s) :a))\n(defn main [] :i64 2)\n", out: "2" },
        // into on a [:set :keyword] (probed, no change needed)
        { id: "keyword_set_into", src: "(ns a7 (:export [main]))\n(defn main [] :i64 (count (into (typed-set-new [:set :keyword] :a) (typed-set-new [:set :keyword] :b :c))))\n", out: "3" },
      ];
      for (const pos of positives) {
        const p = path.join(work, `${pos.id}.kotoba`);
        writeFileSync(p, pos.src);
        const r = runCmd(AMU_CLI, ["run", p], work);
        assert.equal(r.status, 0, `${pos.id} must run: ${r.stderr}`);
        assert.equal(r.stdout.trim(), pos.out, pos.id);
      }
      const negatives: readonly { readonly id: string; readonly src: string; readonly err: RegExp }[] = [
        // an uncalled generic no element type admits: the :i64 trial's own error
        { id: "uncalled_no_element_type", src: "(ns b1 (:export [main]))\n(defn- bad [s [:set :any]] :i64 (+ (count s) \"x\"))\n(defn main [] :i64 1)\n", err: /E2104/ },
        // the provisional type is checked: a branch of another type is refused
        { id: "mutual_wrong_branch", src: "(ns b2 (:export [main]))\n(defn- ev [s [:set :any] n :i64] [:set :any] (if (= n 0) (typed-set-new [:set :string] \"x\") (od (conj s n) (- n 1))))\n(defn- od [s [:set :any] n :i64] [:set :any] (if (= n 0) s (ev (conj s n) (- n 1))))\n(defn main [] :i64 (count (ev (typed-set-new [:set :i64] 0) 3)))\n", err: /E2104/ },
        { id: "element_wrong_branch", src: "(ns b3 (:export [main]))\n(defn- bad [v [:vector :any] i :i64] :any (if (= i 0) \"s\" (bad v (- i 1))))\n(defn main [] :i64 (bad [1 2] 1))\n", err: /E2104/ },
        // fn-ref of a generic needs an expected fn type of the right shape
        { id: "fn_ref_no_type", src: "(ns b4 (:export [main]))\n(defn- u [a [:set :any] b [:set :any]] [:set :any] a)\n(defn main [] :i64 (let [f (fn-ref u)] 1))\n", err: /E2134/ },
        { id: "fn_ref_wrong_shape", src: "(ns b5 (:export [main]))\n(defn- u [a [:set :any] b [:set :any]] [:set :any] a)\n(defn- app [f [:fn [[:i64 :i64] :i64]] a :i64] :i64 (f a a))\n(defn main [] :i64 (app (fn-ref u) 1))\n", err: /E2104/ },
        // an entry module still cannot export a generic (ADR 0417: intentional)
        { id: "entry_export", src: "(ns b6 (:export [main cnt]))\n(defn cnt [s [:set :any]] :i64 (count s))\n(defn main [] :i64 1)\n", err: /E2183/ },
      ];
      for (const neg of negatives) {
        const p = path.join(work, `${neg.id}.kotoba`);
        writeFileSync(p, neg.src);
        const r = runCmd(AMU_CLI, ["check", p], work);
        assert.notEqual(r.status, 0, `${neg.id} must be refused`);
        assert.match(r.stderr, neg.err, `${neg.id}: ${r.stderr}`);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("admits nested collection element types and an :any predicate (ADR 0419, KOTOBA-1045 amu-nested-collection-element-types)", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-adr0419-"));
    try {
      const positives: readonly { readonly id: string; readonly src: string; readonly out: string }[] = [
        // [:set [:vector :i64]]: duplicates dropped, membership by value
        { id: "vector_items", src: "(ns c1 (:export [main]))\n(defn main [] :i64\n  (let [s (typed-set-new [:set [:vector :i64]] [1 2] [3] [1 2] [0 9] [1 3])]\n    (+ (* 100 (count s)) (if (contains? s [1 2]) 10 0) (if (contains? s [1 4]) 1000 0) (if (contains? s [0 9]) 1 0))))\n", out: "411" },
        // [:set [:map :keyword :i64]]: equal maps whatever their literal order, conj and disj
        { id: "map_items", src: "(ns c2 (:export [main]))\n(defn main [] :i64\n  (let [m1 (typed-map-new [:map :keyword :i64] :a 1 :b 2)\n        m2 (typed-map-new [:map :keyword :i64] :a 1)\n        m3 (typed-map-new [:map :keyword :i64] :b 2 :a 1)\n        a (typed-set-new [:set [:map :keyword :i64]] m1 m2 m3)\n        b (typed-set-conj [:set [:map :keyword :i64]] a (typed-map-new [:map :keyword :i64] :c 3))\n        c (typed-set-disj [:set [:map :keyword :i64]] b m2)]\n    (+ (* 100 (count a)) (* 10 (count b)) (count c) (if (contains? c m1) 1000 0) (if (contains? c m2) 5000 0))))\n", out: "1232" },
        // string words compared by bytes; set equality over collection items
        { id: "list_items_and_set_equal", src: "(ns c3 (:export [main]))\n(defn main [] :i64\n  (let [a (typed-set-new [:set [:vector :i64]] [1 2] [3])\n        b (typed-set-new [:set [:vector :i64]] [3] [1 2])\n        d (typed-set-new [:set [:vector :i64]] [3] [1 4])\n        c (typed-set-new [:set [:list :string]] (list \"x\" \"y\") (list \"x\") (list \"x\" \"y\"))]\n    (+ (if (typed-set-equal [:set [:vector :i64]] a b) 1 0) (if (typed-set-equal [:set [:vector :i64]] a d) 2 0)\n       (* 10 (count c)) (if (contains? c (list \"x\")) 100 0) (if (contains? c (list \"y\")) 1000 0))))\n", out: "121" },
        // [:vector [:map ..]] is a vector of maps
        { id: "vector_of_maps", src: "(ns c4 (:export [main]))\n(defn- tot [v [:vector [:map :keyword :i64]]] :i64\n  (loop [i 0 acc 0] (if (< i (count v)) (recur (+ i 1) (+ acc (count (nth v i)))) acc)))\n(defn main [] :i64 (tot [(typed-map-new [:map :keyword :i64] :a 5) (typed-map-new [:map :keyword :i64] :b 1 :a 7)]))\n", out: "3" },
        // [:fn [[:any] :bool]] settled at :i64
        { id: "any_predicate_i64", src: "(ns c5 (:export [main]))\n(defn- sel [p [:fn [[:any] :bool]] s [:set :any]] [:set :any]\n  (loop [i 0 acc s] (if (< i (count s)) (let [x (nth s i)] (recur (+ i 1) (if (p x) acc (disj acc x)))) acc)))\n(defn- big? [x :i64] :bool (> x 1))\n(defn main [] :i64 (count (sel (fn-ref big?) (typed-set-new [:set :i64] 1 2 3))))\n", out: "2" },
        // [:fn [[:any] :bool]] settled at :string
        { id: "any_predicate_string", src: "(ns c6 (:export [main]))\n(defn- sel [p [:fn [[:any] :bool]] s [:set :any]] [:set :any]\n  (loop [i 0 acc s] (if (< i (count s)) (let [x (nth s i)] (recur (+ i 1) (if (p x) acc (disj acc x)))) acc)))\n(defn- long? [x :string] :bool (> (string-length x) 1))\n(defn main [] :i64 (count (sel (fn-ref long?) (typed-set-new [:set :string] \"a\" \"bb\" \"ccc\"))))\n", out: "2" },
        // an uncalled generic over an :any predicate is checked by trial
        { id: "uncalled_any_predicate", src: "(ns c7 (:export [main]))\n(defn- sel [p [:fn [[:any] :bool]] s [:set :any]] [:set :any] s)\n(defn main [] :i64 1)\n", out: "1" },
      ];
      for (const pos of positives) {
        const p = path.join(work, `${pos.id}.kotoba`);
        writeFileSync(p, pos.src);
        const r = runCmd(AMU_CLI, ["run", p], work);
        assert.equal(r.status, 0, `${pos.id} must run: ${r.stderr}`);
        assert.equal(r.stdout.trim(), pos.out, pos.id);
      }
      const negatives: readonly { readonly id: string; readonly src: string }[] = [
        // sets are not set items
        { id: "set_of_sets", src: "(ns d1 (:export [main]))\n(defn main [] :i64 (count (typed-set-new [:set [:set :i64]])))\n" },
        // one level of nesting only
        { id: "two_levels", src: "(ns d2 (:export [main]))\n(defn main [] :i64 (count (typed-set-new [:set [:vector [:vector :i64]]])))\n" },
        // no order-observing head on collection items
        { id: "order_head", src: "(ns d3 (:export [main]))\n(defn main [] :i64 (count (typed-set-nth [:set [:vector :i64]] (typed-set-new [:set [:vector :i64]] [1]) 0)))\n" },
        // item words must be keyable
        { id: "non_keyable_word", src: "(ns d4 (:export [main]))\n(defn main [] :i64 (count (typed-set-new [:set [:map :keyword :f64]])))\n" },
      ];
      for (const neg of negatives) {
        const p = path.join(work, `${neg.id}.kotoba`);
        writeFileSync(p, neg.src);
        const r = runCmd(AMU_CLI, ["check", p], work);
        assert.notEqual(r.status, 0, `${neg.id} must be refused`);
        assert.match(r.stderr, /E2105/, `${neg.id}: ${r.stderr}`);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("enumerates keyword-map keys in printed order and admits collection map keys (ADR 0420, KOTOBA-1045 amu-map-key-enumeration-and-map-keys)", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-adr0420-"));
    try {
      const positives: readonly { readonly id: string; readonly src: string; readonly out: string }[] = [
        // keys / typed-map-keys of [:map :keyword :i64] in the reference's printed order
        { id: "keyword_i64_keys_printed_order", src: "(ns m1 (:export [main]))\n(defn main [] :i64\n  (let [m (typed-map-new [:map :keyword :i64] :zeta 1 :beta 2 :alpha 3 :mid 4)\n        ks (keys m)\n        tk (typed-map-keys [:map :keyword :i64] m)]\n    (+ (* 1000 (count ks))\n       (if (= (nth ks 0) :alpha) 100 0) (if (= (nth ks 1) :beta) 10 0) (if (= (nth ks 3) :zeta) 1 0)\n       (if (= (nth tk 2) :mid) 5000 0))))\n", out: "9111" },
        // [:map :keyword :keyword], [:map :keyword :bool], [:map :keyword :symbol]
        { id: "keyword_keys_each_value_type", src: "(ns m2 (:export [main]))\n(defn main [] :i64\n  (let [a (typed-map-new [:map :keyword :keyword] :y :p :x :q)\n        b (typed-map-new [:map :keyword :bool] :q true :p false)\n        c (typed-map-new [:map :keyword :symbol] :k (quote s))\n        ka (keys a) kb (typed-map-keys [:map :keyword :bool] b)]\n    (+ (if (= (nth ka 0) :x) 1 0) (if (= (nth kb 0) :p) 10 0) (* 100 (count (keys c))))))\n", out: "111" },
        // clojure.set/index's shape: [:map [:map :keyword :string] [:set [:map :keyword :string]]], equal keys whatever their literal order
        { id: "index_shape_map_keys", src: "(ns m3 (:export [main]))\n(defn main [] :i64\n  (let [k1 (typed-map-new [:map :keyword :string] :name \"a\" :dept \"x\")\n        k2 (typed-map-new [:map :keyword :string] :dept \"x\" :name \"a\")\n        k3 (typed-map-new [:map :keyword :string] :name \"b\")\n        r1 (typed-map-new [:map :keyword :string] :id \"1\")\n        r2 (typed-map-new [:map :keyword :string] :id \"2\")\n        idx (typed-map-new [:map [:map :keyword :string] [:set [:map :keyword :string]]]\n                           k1 (typed-set-new [:set [:map :keyword :string]] r1)\n                           k3 (typed-set-new [:set [:map :keyword :string]] r2))\n        idx2 (assoc idx k2 (typed-set-new [:set [:map :keyword :string]] r1 r2))]\n    (+ (* 100 (count idx)) (* 10 (count idx2))\n       (if (contains? idx2 k1) 1 0)\n       (count (get idx2 k1 (typed-set-new [:set [:map :keyword :string]]))) )))\n", out: "223" },
        // walk a keyword map by its keys
        { id: "keys_get_loop", src: "(ns r7 (:export [main]))\n(defn main [] :i64 (let [m (typed-map-new [:map :keyword :i64] :a 1 :b 2) ks (typed-map-keys [:map :keyword :i64] m)] (loop [i 0 acc 0] (if (< i (count ks)) (recur (+ i 1) (+ acc (get m (nth ks i) 0))) acc))))\n", out: "3" },
      ];
      for (const pos of positives) {
        const p = path.join(work, `${pos.id}.kotoba`);
        writeFileSync(p, pos.src);
        const r = runCmd(AMU_CLI, ["run", p], work);
        assert.equal(r.status, 0, `${pos.id} must run: ${r.stderr}`);
        assert.equal(r.stdout.trim(), pos.out, pos.id);
      }
      const negatives: readonly { readonly id: string; readonly src: string }[] = [
        // no reference order for collection keys
        { id: "keys_on_map_keys", src: "(ns n1 (:export [main]))\n(defn main [] :i64 (count (keys (typed-map-new [:map [:map :keyword :i64] :i64]))))\n" },
        // no reference order for collection keys
        { id: "typed_keys_on_vector_keys", src: "(ns n2 (:export [main]))\n(defn main [] :i64 (count (typed-map-keys [:map [:vector :i64] :i64] (typed-map-new [:map [:vector :i64] :i64] [1] 2))))\n" },
        // one level of nesting only
        { id: "two_level_key", src: "(ns n3 (:export [main]))\n(defn main [] :i64 (count (typed-map-new [:map [:map :keyword [:vector :i64]] :i64])))\n" },
      ];
      for (const neg of negatives) {
        const p = path.join(work, `${neg.id}.kotoba`);
        writeFileSync(p, neg.src);
        const r = runCmd(AMU_CLI, ["check", p], work);
        assert.notEqual(r.status, 0, `${neg.id} must be refused`);
        assert.match(r.stderr, /E210[45]/, `${neg.id}: ${r.stderr}`);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("keeps a ^:private function of a dependency out of its interface on the project route (KOTOBA-987)", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-k987-proj-"));
    try {
      const src = path.join(work, "src");
      execFileSync("mkdir", ["-p", src]);
      // ADR 0353 floor 1, as the reference oracle's export_publicity_test: no :export, the public defns are the exports
      writeFileSync(
        path.join(src, "lib.kotoba"),
        "(ns lib)\n(defn- hidden [x :i64] :i64 (* 2 x))\n(defn ^:private also-hidden [x :i64] :i64 (* 3 x))\n" +
          "(defn twice [x :i64] :i64 (hidden x))\n(defn thrice [x :i64] :i64 (also-hidden x))\n",
      );
      const entry = (call: string): string => {
        const p = path.join(src, "root.kotoba");
        writeFileSync(p, `(ns root (:require [lib :as l]) (:export [main]))\n(defn main [] :i64 ${call})\n`);
        return p;
      };
      const ok = runCmd(AMU_CLI, ["run", entry("(+ (l/twice 5) (l/thrice 1))"), "--source-path", src], work);
      assert.equal(ok.status, 0, `public exports must link: ${ok.stderr}`);
      assert.equal(ok.stdout.trim(), "13");
      for (const call of ["(l/hidden 1)", "(l/also-hidden 1)"]) {
        const r = runCmd(AMU_CLI, ["check", entry(call), "--source-path", src], work);
        assert.notEqual(r.status, 0, `${call} must be refused`);
        assert.match(r.stderr, /E6004 qualified call is not an admitted exported import/, `${call}: ${r.stderr}`);
      }
      // a module whose every defn is private (defn- or ^:private) exports nothing and is refused
      writeFileSync(path.join(src, "lib.kotoba"), "(ns lib)\n(defn- a [x :i64] :i64 x)\n(defn ^:private b [x :i64] :i64 x)\n");
      const none = runCmd(AMU_CLI, ["check", entry("(l/b 1)"), "--source-path", src], work);
      assert.notEqual(none.status, 0);
      assert.match(none.stderr, /E6009/, none.stderr);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("links a concrete export beside an uncalled generic export in either order, without a hang or E2105 (ADR 0425, KOTOBA-1045)", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-k1045-genlink-"));
    try {
      // repro of docs/evidence/kotoba-1045-k987-relations-20261218: on main d2048c13 the [k g] order linked k's stub one
      // FN late (the program looped in it) and the [g k] order was refused E2105 (a stale clone type read as variadic)
      const cases: readonly { readonly id: string; readonly exp: string; readonly g: string }[] = [
        { id: "k_g_any", exp: "k g", g: "(defn g [x :any] :any x)" },
        { id: "g_k_any", exp: "g k", g: "(defn g [x :any] :any x)" },
        { id: "k_g_any_i64", exp: "k g", g: "(defn g [x :any] :i64 0)" },
        { id: "k_g_set", exp: "k g", g: "(defn g [x [:set :any]] [:set :any] x)" },
        { id: "k_only", exp: "k", g: "" },
      ];
      for (const c of cases) {
        const dir = path.join(work, c.id);
        const lib = path.join(dir, "lib");
        execFileSync("mkdir", ["-p", lib]);
        writeFileSync(path.join(lib, "s.kotoba"), `(ns lib.s (:export [${c.exp}]))\n(defn k [a :i64] :i64 (+ a 1))\n${c.g}\n`);
        writeFileSync(path.join(dir, "e.kotoba"), "(ns e (:require [lib.s :as s]) (:export [main]))\n(defn main [] :i64 (s/k 41))\n");
        const r = runCmd(AMU_CLI, ["compile", "e.kotoba", "--source-path", ".", "-o", "e.bin"], dir);
        assert.equal(r.status, 0, `${c.id} must compile: ${r.stderr}`);
        const out = execFileSync(path.join(dir, "e.bin"), [], { cwd: dir, encoding: "utf8", timeout: 10_000 });
        assert.equal(out.trim(), "42", c.id);
      }
      // the receipt's sel-exported variant: an exported generic select over [:fn [[:any] :bool]] beside a concrete ui
      const dir = path.join(work, "sel_exported");
      execFileSync("mkdir", ["-p", path.join(dir, "lib")]);
      writeFileSync(path.join(dir, "lib", "s.kotoba"), "(ns lib.s (:export [u ui sel]))\n(defn u [s1 [:set :any] s2 [:set :any]] [:set :any]\n  (loop [i 0 acc s1] (if (< i (count s2)) (recur (+ i 1) (conj acc (nth s2 i))) acc)))\n(defn ui [a [:set :i64] b [:set :i64]] [:set :i64] (u a b))\n(defn sel [pred [:fn [[:any] :bool]] xset [:set :any]] [:set :any]\n  (loop [i 0 acc xset] (if (< i (count xset)) (let [x (nth xset i)] (recur (+ i 1) (if (pred x) acc (disj acc x)))) acc)))\n");
      writeFileSync(path.join(dir, "e.kotoba"), "(ns e (:require [lib.s :as s]) (:export [main]))\n(defn main [] :i64 (count (s/ui (typed-set-new [:set :i64] 1) (typed-set-new [:set :i64] 2))))\n");
      const r = runCmd(AMU_CLI, ["compile", "e.kotoba", "--source-path", ".", "-o", "e.bin"], dir);
      assert.equal(r.status, 0, `sel_exported must compile: ${r.stderr}`);
      assert.equal(execFileSync(path.join(dir, "e.bin"), [], { cwd: dir, encoding: "utf8", timeout: 10_000 }).trim(), "2");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("keeps a ^:private / {:private true} defrecord out of the module's interface (KOTOBA-1045 frontend heads)", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-k1045-privrec-"));
    try {
      const mod = (ns: string, exp: string, rec: string, rest: string): string =>
        `(ns ${ns}${exp === "" ? "" : ` (:export [${exp}])`})\n${rec}\n${rest}`;
      const MK = (ns: string): string => `(defn mk [x :i64] [:ref :${ns}/Sq] (->Sq x))\n(defn main [] :i64 (:side (mk 4)))\n`;
      const positives: readonly { readonly id: string; readonly src: string; readonly out: string }[] = [
        // a private record used inside its module, and a private protocol (protocols never cross modules)
        { id: "private_rec_local", src: mod("a", "main", "(defrecord ^:private Sq [side :i64])", MK("a")), out: "4" },
        { id: "private_rec_implicit", src: mod("b", "", "(defrecord ^:private Sq [side :i64])", MK("b")), out: "4" },
        { id: "public_rec_exported", src: mod("c", "main mk", "(defrecord Sq [side :i64])", MK("c")), out: "4" },
        { id: "private_false", src: mod("d", "main mk", "(defrecord Sq {:private false} [side :i64])", MK("d")), out: "4" },
        { id: "no_doc_rec", src: mod("e", "main mk", "(defrecord ^:no-doc Sq [side :i64])", MK("e")), out: "4" },
        { id: "private_protocol", src: mod("f", "main", "(defprotocol ^:private IP (area [this]))\n(defrecord Sq [side :i64] IP (area [this] (* (:side this) (:side this))))", "(defn main [] :i64 (area (->Sq 3)))\n"), out: "9" },
      ];
      for (const pos of positives) {
        const p = path.join(work, `${pos.id}.kotoba`);
        writeFileSync(p, pos.src);
        const r = runCmd(AMU_CLI, ["run", p], work);
        assert.equal(r.status, 0, `${pos.id} must run: ${r.stderr}`);
        assert.equal(r.stdout.trim(), pos.out, pos.id);
      }
      const E2009 = /E2009 export of function '(mk|area)' whose signature reaches a private record/;
      const negatives: readonly { readonly id: string; readonly src: string }[] = [
        { id: "caret_result", src: mod("g", "main mk", "(defrecord ^:private Sq [side :i64])", MK("g")) },
        { id: "attr_map_result", src: mod("h", "main mk", "(defrecord Sq {:private true} [side :i64])", MK("h")) },
        { id: "caret_map_param", src: mod("i", "main area", "(defrecord ^{:private true :no-doc true} Sq [side :i64])", "(defn area [s [:ref :i/Sq]] :i64 (* (:side s) (:side s)))\n(defn main [] :i64 (area (->Sq 4)))\n") },
        // reached through a public record's field
        { id: "through_field", src: mod("j", "main mk", "(defrecord ^:private In [v :i64])\n(defrecord Out [i [:ref :j/In]])", "(defn mk [x :i64] [:ref :j/Out] (->Out (->In x)))\n(defn main [] :i64 (:v (:i (mk 4))))\n") },
        { id: "with_protocol", src: mod("k", "main mk", "(defprotocol IP (area [this]))\n(defrecord ^:private Sq [side :i64] IP (area [this] (:side this)))", "(defn mk [x :i64] [:ref :k/Sq] (->Sq x))\n(defn main [] :i64 (area (mk 3)))\n") },
      ];
      for (const neg of negatives) {
        const p = path.join(work, `${neg.id}.kotoba`);
        writeFileSync(p, neg.src);
        const r = runCmd(AMU_CLI, ["check", p], work);
        assert.notEqual(r.status, 0, `${neg.id} must be refused`);
        assert.match(r.stderr, E2009, `${neg.id}: ${r.stderr}`);
      }
      // project route: a library's public function that reaches its private record is not part of its interface
      const src = path.join(work, "src");
      execFileSync("mkdir", ["-p", src]);
      writeFileSync(path.join(src, "lib.kotoba"), "(ns lib)\n(defrecord ^:private Sq [side :i64])\n" +
        "(defn mk [x :i64] [:ref :lib/Sq] (->Sq x))\n(defn dbl [x :i64] :i64 (* 2 x))\n(defn side [x :i64] :i64 (:side (mk x)))\n");
      const entry = (call: string): string => {
        const p = path.join(src, "root.kotoba");
        writeFileSync(p, `(ns root (:require [lib :as l]) (:export [main]))\n(defn main [] :i64 ${call})\n`);
        return p;
      };
      const ok = runCmd(AMU_CLI, ["run", entry("(+ (l/side 5) (l/dbl 1))"), "--source-path", src], work);
      assert.equal(ok.status, 0, `public exports must link: ${ok.stderr}`);
      assert.equal(ok.stdout.trim(), "7");
      const hidden = runCmd(AMU_CLI, ["check", entry("(:side (l/mk 1))"), "--source-path", src], work);
      assert.notEqual(hidden.status, 0, "l/mk must be refused");
      assert.match(hidden.stderr, /E6004 qualified call is not an admitted exported import/, hidden.stderr);
      // a library that names it in an explicit :export is refused, as a single module is
      const libText = readFileSync(path.join(src, "lib.kotoba"), "utf8");
      writeFileSync(path.join(src, "lib.kotoba"), libText.replace("(ns lib)", "(ns lib (:export [mk side]))"));
      const named = runCmd(AMU_CLI, ["check", entry("(l/side 5)"), "--source-path", src], work);
      assert.notEqual(named.status, 0, "a library's explicit export of mk must be refused");
      assert.match(named.stderr, E2009, named.stderr);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("links a library's generic (:any) function into each importer at its own element type (KOTOBA-1045 frontend heads)", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-k1045-gen-"));
    try {
      const UNION = "(defn union* [a [:set :any] b [:set :any]] [:set :any]\n" +
        "  (loop [i 0 acc a] (if (>= i (count b)) acc (recur (+ i 1) (conj acc (nth b i))))))\n";
      const project = (id: string, lib: string, call: string): { readonly entry: string; readonly src: string } => {
        const src = path.join(work, id);
        execFileSync("mkdir", ["-p", src]);
        writeFileSync(path.join(src, "lib.kotoba"), lib);
        const entry = path.join(src, "root.kotoba");
        writeFileSync(entry, `(ns root (:require [lib :as l]) (:export [main]))\n(defn main [] :i64 ${call})\n`);
        return { entry, src };
      };
      const TWO = "(+ (count (l/union* (typed-set-new [:set :i64] 1 2) (typed-set-new [:set :i64] 2 3)))\n" +
        "   (count (l/union* (typed-set-new [:set :string] \"a\") (typed-set-new [:set :string] \"b\" \"a\"))))";
      // implicit and explicit library exports both link; one importer uses the generic at :i64 and :string
      for (const [id, lib] of [["implicit", "(ns lib)\n"], ["explicit", "(ns lib (:export [union* one]))\n"]] as const) {
        const p = project(id, lib + UNION + "(defn one [x :i64] :i64 x)\n", `(+ (l/one 0) ${TWO})`);
        const r = runCmd(AMU_CLI, ["run", p.entry, "--source-path", p.src], work);
        assert.equal(r.status, 0, `${id} generic export must link: ${r.stderr}`);
        assert.equal(r.stdout.trim(), "5", id);
      }
      // the copied body may not call a function of its own module
      const helper = project("helper", "(ns lib)\n(defn helper [x :i64] :i64 x)\n(defn size* [a [:set :any]] :i64 (helper (count a)))\n",
        "(l/size* (typed-set-new [:set :i64] 1 2))");
      const refused = runCmd(AMU_CLI, ["check", helper.entry, "--source-path", helper.src], work);
      assert.notEqual(refused.status, 0, "a generic body calling its own module must be refused");
      assert.match(refused.stderr, /E6027 an exported generic is copied into each importer, .* not 'helper'/, refused.stderr);
      // an entry module still cannot export a generic: it has no single interface for its caller
      const single = path.join(work, "single.kotoba");
      writeFileSync(single, "(ns single (:export [main sz]))\n(defn sz [a [:set :any]] :i64 (count a))\n" +
        "(defn main [] :i64 (sz (typed-set-new [:set :i64] 1 2)))\n");
      const entryExport = runCmd(AMU_CLI, ["check", single], work);
      assert.notEqual(entryExport.status, 0, "an entry module's generic export must be refused");
      assert.match(entryExport.stderr, /E2183 .*cannot be exported: 'sz'/, entryExport.stderr);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("accepts nth / first / into on typed sets, keyword sets in the reference's text order (KOTOBA-1045, kotoba-lang#986)", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-k1045-setseq-"));
    try {
      const H = "(ns s (:export [main]))\n";
      const KS = "(typed-set-new [:set :keyword] :zeta :alpha :mid)";
      const positives: readonly { readonly id: string; readonly src: string; readonly out: string }[] = [
        // keyword sets are ordered by printed text, as the reference orders them (not by the hash the set stores)
        { id: "kw_nth", src: `${H}(defn main [] :i64 (let [s ${KS}] (if (and (= (nth s 0) :alpha) (= (nth s 1) :mid) (= (nth s 2) :zeta)) 1 0)))\n`, out: "1" },
        { id: "kw_first", src: `${H}(defn main [] :i64 (if (= (first ${KS}) :alpha) 1 0))\n`, out: "1" },
        { id: "kw_into", src: `${H}(defn main [] :i64 (let [u (into (typed-set-new [:set :keyword] :a) (typed-set-new [:set :keyword] :b :a))] (if (and (= (count u) 2) (contains? u :b) (= (nth u 1) :b)) 1 0)))\n`, out: "1" },
        { id: "kw_param", src: `${H}(defn- f [s [:set :keyword]] :keyword (nth s 1))\n(defn main [] :i64 (if (= (f (typed-set-new [:set :keyword] :c :b :a)) :b) 1 0))\n`, out: "1" },
        // the generic set library shape of kotoba-lang's stdlib_set (union* over [:set :any]), now without typed-set-nth
        { id: "kw_generic_union", src: `${H}(defn- union* [a [:set :any] b [:set :any]] [:set :any] (loop [i 0 acc a] (if (>= i (count b)) acc (recur (+ i 1) (conj acc (nth b i))))))\n(defn main [] :i64 (let [u (union* (typed-set-new [:set :keyword] :x) (typed-set-new [:set :keyword] :y :x))] (if (= (first u) :x) (count u) 0)))\n`, out: "2" },
        { id: "i64_first_into", src: `${H}(defn main [] :i64 (+ (first (typed-set-new [:set :i64] 5)) (count (into (typed-set-new [:set :i64] 1 2) (typed-set-new [:set :i64] 2 3)))))\n`, out: "8" },
        { id: "string_first", src: `${H}(defn main [] :i64 (string-length (first (typed-set-new [:set :string] "abc"))))\n`, out: "3" },
        // the existing :vector-i64 into and typed-set-nth keep their meaning
        { id: "vector_into", src: `${H}(defn main [] :i64 (vector-count (into [1 2] [3])))\n`, out: "3" },
        { id: "typed_set_nth", src: `${H}(defn main [] :i64 (if (= (typed-set-nth [:set :keyword] ${KS} 0) :alpha) 1 0))\n`, out: "1" },
      ];
      for (const pos of positives) {
        const p = path.join(work, `${pos.id}.kotoba`);
        writeFileSync(p, pos.src);
        const r = runCmd(AMU_CLI, ["run", p], work);
        assert.equal(r.status, 0, `${pos.id} must run: ${r.stderr}`);
        assert.equal(r.stdout.trim(), pos.out, pos.id);
      }
      const negatives: readonly { readonly id: string; readonly src: string; readonly err: RegExp }[] = [
        { id: "into_mixed_elements", src: `${H}(defn main [] :i64 (count (into (typed-set-new [:set :i64] 1) (typed-set-new [:set :string] "a"))))\n`, err: /E2104 type mismatch in 'into'/ },
        { id: "into_set_vector", src: `${H}(defn main [] :i64 (count (into (typed-set-new [:set :i64] 1) [2])))\n`, err: /E2104 type mismatch in 'into'/ },
        { id: "first_arity", src: `${H}(defn main [] :i64 (first (typed-set-new [:set :i64] 1) 2))\n`, err: /E2103/ },
        { id: "nth_kw_default", src: `${H}(defn main [] :i64 (if (= (nth (typed-set-new [:set :keyword] :a) 0 :b) :a) 1 0))\n`, err: /E2104/ },
        { id: "nth_kw_string_index", src: `${H}(defn main [] :i64 (if (= (nth (typed-set-new [:set :keyword] :a) "0") :a) 1 0))\n`, err: /E2104 type mismatch in 'nth'/ },
        // a keyword set the module never spells as [:set :keyword] (here a literal) stays refused
        { id: "nth_kw_literal_unspelled", src: `${H}(defn main [] :i64 (if (= (nth #{:b :a} 0) :a) 1 0))\n`, err: /E2101 unknown or unsupported form 'nth'/ },
        { id: "first_kw_as_i64", src: `${H}(defn main [] :i64 (+ 1 (first (typed-set-new [:set :keyword] :a))))\n`, err: /E2104 type mismatch in '\+'/ },
      ];
      for (const neg of negatives) {
        const p = path.join(work, `${neg.id}.kotoba`);
        writeFileSync(p, neg.src);
        const r = runCmd(AMU_CLI, ["check", p], work);
        assert.notEqual(r.status, 0, `${neg.id} must be refused`);
        assert.match(r.stderr, neg.err, `${neg.id}: ${r.stderr}`);
      }
      // an absent item traps, as nth past the end does: (first) of an empty set and (nth s 1) of a one-item keyword set
      for (const [id, body] of [["first_empty", "(first (typed-set-new [:set :i64]))"], ["kw_nth_past_end", "(if (= (nth (typed-set-new [:set :keyword] :a) 1) :a) 1 0)"]]) {
        const p = path.join(work, `${id}.kotoba`);
        writeFileSync(p, `${H}(defn main [] :i64 ${body})\n`);
        assert.equal(runCmd(AMU_CLI, ["check", p], work).status, 0, `${id} must check`);
        assert.notEqual(runCmd(AMU_CLI, ["run", p], work).status, 0, `${id} must trap`);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe("Deliverable 2: In-seed ADR-0410 atomics, ET_DYN, DWARF, PE32+, arm64-ios & bin/amu cache", () => {
  it("emits ADR-0410 atomics on x86_64 & aarch64 and preserves oneExport SHA-256 byte-identity", () => {
    const objdump = findLlvmTool([
      "/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-objdump",
      "/opt/homebrew/opt/llvm/bin/llvm-objdump",
      "llvm-objdump",
    ]);
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-w7-atom-"));
    try {
      writeFileSync(
        path.join(work, "one_x86.kotoba"),
        "(ns one (:export [f]))\n(defn f [x :i64] :i64 (+ x 1))\n",
      );
      writeFileSync(
        path.join(work, "one_a64.kotoba"),
        "(ns a64one (:export [f]))\n(defn f [x :i64] :i64 (+ x 1))\n",
      );
      writeFileSync(
        path.join(work, "atomic.kotoba"),
        [
          "(ns atom-mod (:export [acq rel add cas]))",
          "(defn acq [a :i64] :i64 (kernel-atomic-load-acq a))",
          "(defn rel [a :i64 v :i64] :i64 (kernel-atomic-store-rel a v))",
          "(defn add [a :i64 d :i64] :i64 (kernel-atomic-fetch-add64 a d))",
          "(defn cas [a :i64 e :i64 d :i64] :i64 (kernel-atomic-cas64 a e d))",
        ].join("\n"),
      );

      for (const [src, tgt, out, expectedSha] of [
        ["one_x86.kotoba", "x86_64-aiueos-kernel-v1", "one_x86.o", X86_ONE_EXPORT_SHA256],
        ["one_a64.kotoba", "aarch64-aiueos-kernel-v1", "one_a64.o", AARCH64_ONE_EXPORT_SHA256],
      ] as const) {
        const r = runNativeRoot(AMU_ROOT, work, [
          "compile",
          src,
          "--target",
          tgt,
          "--artifact",
          "object",
          "--output",
          out,
          "--fuel",
          "1024",
        ]);
        assert.equal(r.status, 0, `${tgt} oneExport compile failed: ${r.stderr}`);
        assert.equal(sha256Hex(readFileSync(path.join(work, out))), expectedSha, `${tgt} oneExport SHA-256 changed!`);
      }

      const rx = runNativeRoot(AMU_ROOT, work, [
        "compile",
        "atomic.kotoba",
        "--target",
        "x86_64-aiueos-kernel-v1",
        "--artifact",
        "object",
        "--output",
        "atom_x86.o",
      ]);
      assert.equal(rx.status, 0, `x86 atomics compile failed: ${rx.stderr}`);
      const dx = runCmd(objdump, ["-d", path.join(work, "atom_x86.o")], work);
      assert.equal(dx.status, 0, dx.stderr);
      assert.match(dx.stdout, /lock/);
      assert.match(dx.stdout, /xaddq/);
      assert.match(dx.stdout, /cmpxchgq/);

      const ra = runNativeRoot(AMU_ROOT, work, [
        "compile",
        "atomic.kotoba",
        "--target",
        "aarch64-aiueos-kernel-v1",
        "--artifact",
        "object",
        "--output",
        "atom_a64.o",
      ]);
      assert.equal(ra.status, 0, `aarch64 atomics compile failed: ${ra.stderr}`);
      const da = runCmd(objdump, ["-d", path.join(work, "atom_a64.o")], work);
      assert.equal(da.status, 0, da.stderr);
      assert.match(da.stdout, /ldar\b|ldaxr\b|casal\b/);
      assert.match(da.stdout, /stlr\b|stlxr\b/);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("holds :string literals and exports :f64 by System V on the kernel object route (ADR 0421, KOTOBA-1045)", () => {
    const objdump = findLlvmTool([
      "/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-objdump",
      "/opt/homebrew/opt/llvm/bin/llvm-objdump",
      "llvm-objdump",
    ]);
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-w7-kstr-"));
    try {
      const sources: Record<string, string> = {
        "kx.kotoba": [
          "(ns kx (:export [klen strp dbl mixed]))",
          '(defn- s [] :string "abc")',
          '(defn- pick [k :i64] :string (if (= k 0) "zero" "a longer one"))',
          "(defn- n [t :string] :i64 (string-length t))",
          "(defn klen [k :i64] :i64 (+ (string-length (s)) (* 100 (string-length (pick k)))))",
          '(defn strp [k :i64] :i64 (+ k (n "hello")))',
          "(defn dbl [x :f64] :f64 (f64-add x x))",
          "(defn mixed [a :i64 x :f64 b :i64 y :f64] :f64 (f64-add (f64-mul x y) (i64-to-f64-rounded (- a b))))",
        ].join("\n"),
        "sx.kotoba": '(ns sx (:export [sx]))\n(defn sx [] :string "abc")\n',
        "cat.kotoba": '(ns cat (:export [c]))\n(defn c [a :i64] :i64 (string-length (string-concat "a" "b")))\n',
        "f6.kotoba": "(ns f6 (:export [f6]))\n(defn f6 [a :i64 b :i64 c :i64 d :i64 e :i64 x :f64] :f64 x)\n",
        "f32x.kotoba": "(ns f32x (:export [g]))\n(defn g [x :f32] :f32 x)\n",
      };
      for (const [name, text] of Object.entries(sources)) writeFileSync(path.join(work, name), text);
      const compile = (src: string, out: string, artifact = "object") =>
        runNativeRoot(AMU_ROOT, work, ["compile", src, "--target", "x86_64-aiueos-kernel-v1", "--artifact", artifact, "--output", out]);
      const ok = compile("kx.kotoba", "kx.o");
      assert.equal(ok.status, 0, `kx compile failed: ${ok.stderr}`);
      const d = runCmd(objdump, ["-d", "--no-show-raw-insn", path.join(work, "kx.o")], work);
      assert.equal(d.status, 0, d.stderr);
      // the :f64 wrappers: movq xmm0 -> rdi for dbl, xmm0 -> rsi and xmm1 -> rcx for mixed's x / y, and a movq rax -> xmm0 per :f64 result
      assert.equal((d.stdout.match(/movq\s+%xmm[01], %r(di|si|cx)/g) ?? []).length, 3, d.stdout);
      assert.equal((d.stdout.match(/movq\s+%rax, %xmm0/g) ?? []).length, 2, d.stdout);
      // mixed's integer b moves from rsi (System V) to rdx (its position) before the float moves
      assert.match(d.stdout, /movq\s+%rsi, %rdx/);
      // a literal is a RIP-relative LEA into .text, string-length one load
      assert.match(d.stdout, /leaq\s+-?0x[0-9a-f]+\(%rip\), %rax/);
      assert.match(d.stdout, /movq\s+\(%rax\), %rax/);
      const kx = readFileSync(path.join(work, "kx.o"));
      for (const lit of ["abc", "zero", "a longer one", "hello"]) {
        const len = Buffer.alloc(8);
        len.writeBigUInt64LE(BigInt(lit.length));
        assert.ok(kx.includes(Buffer.concat([len, Buffer.from(lit)])), `[length][bytes] of ${lit} not in the object`);
      }
      // refused, nothing written: a :string export, an allocating string operation, a six-parameter :f64 export,
      // an :f32 export (the shared check), and an :f64 export on the ET_DYN mode
      for (const [src, out, code, artifact] of [
        ["sx.kotoba", "sx.o", /E7102/, "object"],
        ["cat.kotoba", "cat.o", /E7101/, "object"],
        ["f6.kotoba", "f6.o", /E7102/, "object"],
        ["f32x.kotoba", "f32x.o", /E2104/, "object"],
        ["kx.kotoba", "kx.so", /E7102/, "shared"],
      ] as const) {
        const r = compile(src, out, artifact);
        assert.notEqual(r.status, 0, `${src} -> ${out} was admitted`);
        assert.match(r.stderr, code, `${src}: ${r.stderr}`);
        assert.ok(!existsSync(path.join(work, out)), `${out} was written`);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("calls an extern-* taking or returning :f64 by System V on the kernel object route (ADR 0424, KOTOBA-1045)", () => {
    const objdump = findLlvmTool([
      "/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-objdump",
      "/opt/homebrew/opt/llvm/bin/llvm-objdump",
      "llvm-objdump",
    ]);
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-w7-kfx-"));
    try {
      const sources: Record<string, string> = {
        "ka.kotoba": [
          "(ns ka (:export [elapsed scale mix]))",
          "(defn- extern-o1_tsc_ns [] :f64 0.0)",
          "(defn- extern-fscale [x :f64 k :i64] :f64 0.0)",
          "(defn- extern-fmix [a :i64 x :f64 b :i64 y :f64 c :i64] :i64 0)",
          "(defn elapsed [k :i64] :i64 (if (f64-gt (extern-o1_tsc_ns) 1000.5) (+ k 1) k))",
          "(defn scale [k :i64] :i64 (if (f64-eq (extern-fscale (i64-to-f64-rounded k) 3) 7.5) 1 0))",
          "(defn mix [a :i64 b :i64] :i64 (extern-fmix a (i64-to-f64-rounded a) b (i64-to-f64-rounded b) 7))",
        ].join("\n"),
        // seven integer parameters beside an :f64 would pass one on the stack: refused
        "s7.kotoba": [
          "(ns s7 (:export [g]))",
          "(defn- extern-h7 [a :i64 b :i64 c :i64 d :i64 e :i64 f :i64 g :i64 x :f64] :i64 0)",
          "(defn g [a :i64] :i64 (extern-h7 a a a a a a a (i64-to-f64-rounded a)))",
        ].join("\n"),
        "f32e.kotoba": [
          "(ns f32e (:export [g]))",
          "(defn- extern-h32 [x :f32] :i64 0)",
          "(defn g [a :i64] :i64 (extern-h32 (i64-to-f32-rounded a)))",
        ].join("\n"),
        // an extern without :f64 keeps the bytes it had before ADR 0424 (amu d2048c13)
        "i8.kotoba": [
          "(ns i8 (:export [g]))",
          "(defn- extern-h8 [a :i64 b :i64 c :i64 d :i64 e :i64 f :i64 g :i64 h :i64] :i64 0)",
          "(defn g [a :i64] :i64 (extern-h8 a 2 3 4 5 6 7 8))",
        ].join("\n") + "\n",
      };
      for (const [name, text] of Object.entries(sources)) writeFileSync(path.join(work, name), text);
      const compile = (src: string, out: string, target = "x86_64-aiueos-kernel-v1", artifact = "object") =>
        runNativeRoot(AMU_ROOT, work, ["compile", src, "--target", target, "--artifact", artifact, "--output", out]);
      const ok = compile("ka.kotoba", "ka.o");
      assert.equal(ok.status, 0, `ka compile failed: ${ok.stderr}`);
      const d = runCmd(objdump, ["-dr", "--no-show-raw-insn", path.join(work, "ka.o")], work);
      assert.equal(d.status, 0, d.stderr);
      for (const sym of ["o1_tsc_ns", "fscale", "fmix"]) assert.match(d.stdout, new RegExp(`R_X86_64_PLT32\\s+${sym}-0x4`));
      // fscale: x in xmm0, k in rdi; fmix: a rdi, x xmm0, b rsi, y xmm1, c rdx (the integer position skips the floats)
      assert.match(d.stdout, /movq\s+-0x[0-9a-f]+\(%rbp\), %xmm0\n.*movq\s+-0x[0-9a-f]+\(%rbp\), %rdi\n.*callq/);
      assert.match(
        d.stdout,
        /movq\s+-0x[0-9a-f]+\(%rbp\), %rdi\n.*movq\s+-0x[0-9a-f]+\(%rbp\), %xmm0\n.*movq\s+-0x[0-9a-f]+\(%rbp\), %rsi\n.*movq\s+-0x[0-9a-f]+\(%rbp\), %xmm1\n.*movq\s+-0x[0-9a-f]+\(%rbp\), %rdx\n.*callq/,
      );
      // an :f64 result comes back from xmm0 right after the context restore: for o1_tsc_ns and fscale, not for fmix
      const back = [...d.stdout.matchAll(/R_X86_64_PLT32\s+(\w+)-0x4\n.*movq\s+-0x8\(%rbp\), %r9\n(.*)/g)];
      assert.deepEqual(
        back.map((m) => [m[1], /movq\s+%xmm0, %rax/.test(m[2])]).sort(),
        [["fmix", false], ["fscale", true], ["o1_tsc_ns", true]],
        d.stdout,
      );
      const i8 = compile("i8.kotoba", "i8.o");
      assert.equal(i8.status, 0, `i8 compile failed: ${i8.stderr}`);
      assert.equal(
        sha256Hex(readFileSync(path.join(work, "i8.o"))),
        "7f960edeffd8a437f766cbd19e0f21f8df3167f1adbfba9a6076fed80e124afd",
        "an extern without :f64 changed its bytes",
      );
      // refused, nothing written: a stack argument beside an xmm one, an :f32 extern, and an :f64 extern on the
      // ET_DYN mode, the aarch64 object and the aarch64 ET_DYN mode
      for (const [src, out, target, artifact] of [
        ["s7.kotoba", "s7.o", "x86_64-aiueos-kernel-v1", "object"],
        ["f32e.kotoba", "f32e.o", "x86_64-aiueos-kernel-v1", "object"],
        ["ka.kotoba", "ka.so", "x86_64-aiueos-kernel-v1", "shared"],
        ["ka.kotoba", "kaa.o", "aarch64-aiueos-kernel-v1", "object"],
        ["ka.kotoba", "kaa.so", "aarch64-aiueos-kernel-v1", "shared"],
      ] as const) {
        const r = compile(src, out, target, artifact);
        assert.notEqual(r.status, 0, `${src} -> ${out} (${target}) was admitted`);
        assert.match(r.stderr, /E7102/, `${src}: ${r.stderr}`);
        assert.ok(!existsSync(path.join(work, out)), `${out} was written`);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("writes a PE32+ EFI application on x86_64-aiueos-uefi-v1 and boots it under OVMF on gad (ADR 0427, KOTOBA-1045)", (t) => {
    const objdump = findLlvmTool([
      "/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-objdump",
      "/opt/homebrew/opt/llvm/bin/llvm-objdump",
      "llvm-objdump",
    ]);
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-w7-efi-"));
    try {
      writeFileSync(
        path.join(work, "fw.kotoba"),
        readFileSync(path.join(ROOT, "examples/aiueos-uefi-firmware.kotoba")),
      );
      writeFileSync(
        path.join(work, "console.kotoba"),
        readFileSync(path.join(ROOT, "examples/aiueos-uefi-console.kotoba")),
      );
      const sources: Record<string, string> = {
        "c6.kotoba": "(defn efi-main [h s] (kernel-uefi-call6 s 104 2 3 4 5 6 7))\n",
        "noentry.kotoba": "(defn other [h s] 0)\n",
        "onearg.kotoba": "(defn efi-main [h] 0)\n",
        "kernel.kotoba": "(defn efi-main [h s] (kernel-system-table))\n",
      };
      for (const [name, text] of Object.entries(sources)) writeFileSync(path.join(work, name), text);
      const compile = (src: string, out: string, target = "x86_64-aiueos-uefi-v1", extra: readonly string[] = []) =>
        runNativeRoot(AMU_ROOT, work, ["compile", src, "--target", target, ...extra, "--output", out]);
      const ok = compile("fw.kotoba", "fw.efi");
      assert.equal(ok.status, 0, `fw compile failed: ${ok.stderr}`);
      assert.match(ok.stdout, /:target :x86_64-aiueos-uefi-v1, :format :pe32-efi-application/);
      const img = readFileSync(path.join(work, "fw.efi"));
      assert.equal(img.readUInt16LE(0), 0x5a4d);
      const pe = img.readUInt32LE(0x3c);
      assert.equal(img.readUInt32LE(pe), 0x4550);
      assert.equal(img.readUInt16LE(pe + 4), 0x8664, "machine");
      assert.equal(img.readUInt16LE(pe + 6), 3, "sections");
      assert.equal(img.readUInt16LE(pe + 22), 0x22, "characteristics");
      const opt = pe + 24;
      assert.equal(img.readUInt16LE(opt), 0x20b, "PE32+");
      assert.equal(img.readUInt16LE(opt + 68), 10, "subsystem: EFI application");
      assert.equal(img.readUInt16LE(opt + 70), 0x160, "DllCharacteristics");
      assert.equal(img.readUInt32LE(opt + 152 + 4), 12, "one 12-byte base-relocation block");
      // the entry stub: lea r9,[rip+ctx]; park rcx / rdx at +0x40 / +0x48; keep rdi rsi; call the efi-main shim
      const entry = img.readUInt32LE(opt + 16);
      const at = 512 + entry - 0x1000;
      const stub = img.subarray(at, at + 39).toString("hex");
      assert.match(stub, /^4c8d0d.{8}498949404989514857564889cf4889d64883ec08e8.{8}4883c4085e5fc3$/);
      const d = runCmd(objdump, ["-d", "--no-show-raw-insn", path.join(work, "fw.efi")], work);
      assert.equal(d.status, 0, d.stderr);
      // a firmware call keeps r9 (the context) and rsp aligned around call *%rax, with 32 bytes of shadow space
      assert.match(d.stdout, /pushq\s+%r9\n.*subq\s+\$0x38, %rsp\n(.*\n){1,12}?.*callq\s+\*%rax\n.*addq\s+\$0x38, %rsp\n.*popq\s+%r9/);
      assert.match(d.stdout, /movq\s+0x48\(%r9\), %rax/, "kernel-system-table reads context+0x48");
      const c6 = compile("c6.kotoba", "c6.efi");
      assert.equal(c6.status, 0, `c6 compile failed: ${c6.stderr}`);
      const d6 = runCmd(objdump, ["-d", "--no-show-raw-insn", path.join(work, "c6.efi")], work);
      // the fifth and sixth arguments go above the shadow space
      assert.match(d6.stdout, /movq\s+%r10, 0x20\(%rsp\)\n(.*\n)?.*movq\s+%r10, 0x28\(%rsp\)/);
      // refused, nothing written: the UEFI boundary off its target, no two-parameter efi-main, another artifact, and
      // the ADR 0291 console example, whose ports 0xe9 / 0xf4 are outside the ADR 0400 allowlist
      for (const [src, out, target, extra, code] of [
        ["kernel.kotoba", "k.o", "x86_64-aiueos-kernel-v1", [], /E7109/],
        ["kernel.kotoba", "k.dll", "x86_64-windows", [], /E7109/],
        ["noentry.kotoba", "n.efi", "x86_64-aiueos-uefi-v1", [], /E7102/],
        ["onearg.kotoba", "o.efi", "x86_64-aiueos-uefi-v1", [], /E7102/],
        ["fw.kotoba", "fw.dll", "x86_64-aiueos-uefi-v1", ["--artifact", "dll"], /E7100/],
        ["console.kotoba", "console.efi", "x86_64-aiueos-uefi-v1", [], /E7107/],
      ] as const) {
        const r = compile(src, out, target, extra);
        assert.notEqual(r.status, 0, `${src} -> ${out} (${target}) was admitted`);
        assert.match(r.stderr, code, `${src}: ${r.stderr}`);
        assert.ok(!existsSync(path.join(work, out)), `${out} was written`);
      }
      if (!canReachGad()) {
        t.skip("gad unreachable: the OVMF boot was not run");
        return;
      }
      const remoteDir = execFileSync(
        "ssh",
        ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad", "mktemp -d /tmp/amu-w7-efi.XXXXXX"],
        { cwd: ROOT, encoding: "utf8", timeout: 20_000 },
      ).trim();
      assert.ok(remoteDir.startsWith("/tmp/amu-w7-efi."), `unexpected gad remote dir: ${remoteDir}`);
      try {
        execFileSync("scp", ["-q", "-o", "BatchMode=yes", path.join(work, "fw.efi"), `gad:${remoteDir}/fw.efi`], {
          cwd: ROOT,
          timeout: 60_000,
        });
        const py = [
          "import json, shutil, subprocess",
          "from pathlib import Path",
          `d = Path(${JSON.stringify(remoteDir)})`,
          "(d / 'boot/EFI/BOOT').mkdir(parents=True)",
          "shutil.copy(d / 'fw.efi', d / 'boot/EFI/BOOT/BOOTX64.EFI')",
          "shutil.copy('/usr/share/OVMF/OVMF_VARS_4M.fd', d / 'vars.fd')",
          "cmd = ['qemu-system-x86_64', '-enable-kvm', '-m', '256', '-machine', 'q35',",
          "  '-drive', 'if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd',",
          "  '-drive', 'if=pflash,format=raw,file=' + str(d / 'vars.fd'),",
          "  '-drive', 'format=raw,file=fat:rw:' + str(d / 'boot'),",
          "  '-display', 'none', '-serial', 'file:' + str(d / 'serial.log'), '-net', 'none', '-no-reboot']",
          "try:",
          "  status = subprocess.run(cmd, capture_output=True, timeout=60).returncode",
          "except subprocess.TimeoutExpired:",
          "  status = 'timeout'",
          "log = (d / 'serial.log').read_bytes().decode('latin-1')",
          "print(json.dumps({'status': status, 'log': log}))",
        ].join("\n");
        const raw = execFileSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "gad", "python3 -"], {
          cwd: ROOT,
          input: py,
          encoding: "utf8",
          timeout: 120_000,
        });
        const run = JSON.parse(raw) as { status: number | string; log: string };
        // ResetSystem(EfiResetShutdown) ends QEMU by itself, after the vendor string once per check that held
        assert.equal(run.status, 0, run.log);
        const after = run.log.slice(run.log.indexOf("BdsDxe: starting"));
        assert.equal((after.match(/EDK II/g) ?? []).length, 6, after);
      } finally {
        runCmd("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad", `rm -rf ${remoteDir}`], ROOT);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("supports kernel-jump-to, scratch/alloc regions, ucs2/guid/bytes-literal, and kernel-function-address on x86_64-aiueos-uefi-v1 (ADR 0433, KOTOBA-1045 part B)", (t) => {
    const objdump = findLlvmTool([
      "/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-objdump",
      "/opt/homebrew/opt/llvm/bin/llvm-objdump",
      "llvm-objdump",
    ]);
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-w7-efi-b-"));
    try {
      const sfSrc = readFileSync(path.join(ROOT, "examples/aiueos-uefi-scratch-firmware.kotoba"));
      const litSrc = readFileSync(path.join(ROOT, "examples/aiueos-uefi-literals.kotoba"), "utf8");
      const scrSrc = readFileSync(path.join(ROOT, "examples/aiueos-uefi-scratch.kotoba"), "utf8");
      const stripPorts = (s: string) =>
        s.replaceAll("(kernel-out-u8 233 byte)", "byte")
          .replaceAll("(kernel-out-u8 233 74)", "74")
          .replaceAll("(kernel-out-u32 244 16)", "16");
      writeFileSync(path.join(work, "sf.kotoba"), sfSrc);
      writeFileSync(path.join(work, "lit.kotoba"), litSrc);
      writeFileSync(path.join(work, "scr.kotoba"), scrSrc);
      writeFileSync(path.join(work, "lit-np.kotoba"), stripPorts(litSrc));
      writeFileSync(path.join(work, "scr-np.kotoba"), stripPorts(scrSrc));
      writeFileSync(path.join(work, "emoji.kotoba"), '(defn efi-main [h s] (ucs2 "\u{1f600}"))\n', "utf8");
      writeFileSync(
        path.join(work, "mix-tag.kotoba"),
        '(defn efi-main [h s] (let [a (ucs2 "0102") b (bytes-literal "0102")] a))\n',
      );
      const compile = (src: string, out: string, target = "x86_64-aiueos-uefi-v1", extra: readonly string[] = []) =>
        runNativeRoot(AMU_ROOT, work, ["compile", src, "--target", target, ...extra, "--output", out]);
      for (const [src, out] of [
        ["sf.kotoba", "sf.efi"],
        ["lit-np.kotoba", "lit-np.efi"],
        ["scr-np.kotoba", "scr-np.efi"],
        ["emoji.kotoba", "emoji.efi"],
        ["mix-tag.kotoba", "mix-tag.efi"],
      ] as const) {
        const r = compile(src, out);
        assert.equal(r.status, 0, `${src} failed: ${r.stderr}`);
        assert.match(r.stdout, /:target :x86_64-aiueos-uefi-v1, :format :pe32-efi-application/);
      }
      const img = readFileSync(path.join(work, "sf.efi"));
      const pe = img.readUInt32LE(0x3c);
      const shData = pe + 24 + 240 + 40;
      assert.equal(img.subarray(shData, shData + 8).toString("ascii").replace(/\0+$/, ""), ".data");
      assert.equal(img.readUInt32LE(shData + 8), 16480, ".data VirtualSize = 96 + 16384");
      assert.equal(img.readUInt32LE(shData + 16), 16896, ".data SizeOfRawData");
      assert.ok(img.includes(Buffer.from("AIUEOS\r\n\0", "utf16le")), "ucs2 UTF-16LE + NUL");
      assert.ok(img.includes(Buffer.from("a1311b5b6295d2118e3f00a0c969723b", "hex")), "mixed-endian GUID");
      assert.ok(img.includes(Buffer.from("0102030405060708", "hex")), "bytes-literal raw bytes");
      const emojiImg = readFileSync(path.join(work, "emoji.efi"));
      assert.ok(emojiImg.includes(Buffer.from("\u{1f600}\0", "utf16le")), "UTF-8 4-byte surrogate pair");
      const mixImg = readFileSync(path.join(work, "mix-tag.efi"));
      assert.ok(mixImg.includes(Buffer.from("0102\0", "utf16le")), "mix-tag ucs2 entry");
      assert.ok(mixImg.includes(Buffer.from("0102", "hex")), "mix-tag bytes-literal entry");
      const d = runCmd(objdump, ["-d", "--no-show-raw-insn", path.join(work, "sf.efi")], work);
      assert.equal(d.status, 0, d.stderr);
      assert.match(d.stdout, /leaq\s+0x60\(%r9\), %rax/, "kernel-scratch-region lea");
      assert.match(d.stdout, /movq\s+%r10, 0x20\(%rsp\)\n(.*\n){0,4}?.*leaq\s+0x20\(%rsp\), %r9/, "kernel-uefi-alloc-region hint store into out-word");
      assert.match(
        d.stdout,
        /callq\s+\*%rax\n.*movq\s+0x20\(%rsp\), %r10\n.*xorl\s+%r11d, %r11d\n.*testq\s+%rax, %rax\n.*cmovneq\s+%r11, %r10\n.*movq\s+%r10, %rax/,
        "kernel-uefi-alloc-region zero on nonzero EFI_STATUS",
      );
      assert.match(
        d.stdout,
        /testq\s+%rax, %rax\n.*jne\s+.*\n.*ud2\n.*movq\s+-0x8\(%rbp\), %r9\n.*leave\n.*jmpq\s+\*%rax/,
        "kernel-jump-to tail jmp",
      );
      const negs: readonly [string, string, string, RegExp][] = [
        ["bad-guid.kotoba", '(defn efi-main [h s] (guid "5B1B31A1-9562-11D2-8E3F-00A0C969723"))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["odd-hex.kotoba", '(defn efi-main [h s] (bytes-literal "abc"))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["non-hex.kotoba", '(defn efi-main [h s] (bytes-literal "zz"))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["odd-hex-len.kotoba", '(defn efi-main [h s] (bytes-literal-length "123"))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["dyn-ucs2.kotoba", '(defn efi-main [h s] (let [x "hi"] (ucs2 x)))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["pg-zero.kotoba", '(defn efi-main [h s] (kernel-uefi-alloc-region s 40 0 2 0 0))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["pg-big.kotoba", '(defn efi-main [h s] (kernel-uefi-alloc-region s 40 0 2 1099511627777 0))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["pg-dyn.kotoba", '(defn efi-main [h s] (kernel-uefi-alloc-region s 40 0 2 h 0))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["kfa-int.kotoba", '(defn efi-main [h s] (kernel-function-address 1))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["kfa-shadow.kotoba", '(defn f [x] x) (defn efi-main [h s] (let [f 1] (kernel-function-address f)))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["kfa-when-let.kotoba", '(defn f [x] x) (defn efi-main [h s] (when-let [f (if (= h 0) 1 0)] (kernel-function-address f)))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["kfa-param.kotoba", '(defn f [x] x) (defn g [f] (kernel-function-address f)) (defn efi-main [h s] (g 1))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["kfa-def.kotoba", '(def x 1) (defn efi-main [h s] (kernel-function-address x))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["kfa-miss.kotoba", '(defn efi-main [h s] (kernel-function-address nope))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["kfa-stub.kotoba", '(defn efi-main [h s] (kernel-function-address kernel-load-ptr))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["ro-store-b.kotoba", '(defn efi-main [h s] (kernel-store-u8 (bytes-literal "01020304") 4 0 9))', "x86_64-aiueos-uefi-v1", /E7106/],
        ["ro-store-u.kotoba", '(defn efi-main [h s] (kernel-store-u8 (ucs2 "hi") 6 0 9))', "x86_64-aiueos-uefi-v1", /E7106/],
        ["ro-store-g.kotoba", '(defn efi-main [h s] (kernel-store-u8 (guid "5B1B31A1-9562-11D2-8E3F-00A0C969723B") 16 0 9))', "x86_64-aiueos-uefi-v1", /E7106/],
        ["ro-store-sub.kotoba", '(defn efi-main [h s] (kernel-store-u8 (kernel-subregion (bytes-literal "01020304") 4 0 4) 4 0 9))', "x86_64-aiueos-uefi-v1", /E7106/],
        ["ro-store-hlp.kotoba", '(defn- w [p n] (kernel-store-u8 p n 0 9)) (defn efi-main [h s] (w (bytes-literal "01020304") 4))', "x86_64-aiueos-uefi-v1", /E7106/],
        ["over-scr.kotoba", '(defn efi-main [h s] (kernel-load-u8-16k (kernel-scratch-region) 16385 0))', "x86_64-aiueos-uefi-v1", /E7106/],
        ["over-own.kotoba", '(defn efi-main [h s] (let [p (kernel-uefi-alloc-region s 40 0 2 1 0)] (kernel-load-u8-16k p 4097 0)))', "x86_64-aiueos-uefi-v1", /E7106/],
        ["off-tgt-k.kotoba", '(defn efi-main [h s] (kernel-scratch-region))', "x86_64-aiueos-kernel-v1", /E7109/],
        ["off-tgt-w.kotoba", '(defn efi-main [h s] (ucs2 "hi"))', "x86_64-windows", /E7109/],
      ];
      for (const [name, src, target, code] of negs) {
        writeFileSync(path.join(work, name), src + "\n");
        const out = name + ".out";
        const r = compile(name, out, target);
        assert.notEqual(r.status, 0, `${name} (${target}) was admitted`);
        assert.match(r.stderr, code, `${name}: ${r.stderr}`);
        assert.ok(!existsSync(path.join(work, out)), `${out} was written`);
      }
      for (const name of ["lit.kotoba", "scr.kotoba"]) {
        const out = name + ".efi";
        const r = compile(name, out);
        assert.notEqual(r.status, 0, `${name} should be refused for ports 0xe9/0xf4`);
        assert.match(r.stderr, /E7107/, `${name}: ${r.stderr}`);
        assert.ok(!existsSync(path.join(work, out)), `${out} was written`);
      }
      if (!canReachGad()) {
        t.skip("gad unreachable: the Part B OVMF boot was not run");
        return;
      }
      const remoteDir = execFileSync(
        "ssh",
        ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad", "mktemp -d /tmp/amu-w7-efi-b.XXXXXX"],
        { cwd: ROOT, encoding: "utf8", timeout: 20_000 },
      ).trim();
      assert.ok(remoteDir.startsWith("/tmp/amu-w7-efi-b."), `unexpected gad remote dir: ${remoteDir}`);
      try {
        execFileSync("scp", ["-q", "-o", "BatchMode=yes", path.join(work, "sf.efi"), `gad:${remoteDir}/sf.efi`], {
          cwd: ROOT,
          timeout: 60_000,
        });
        const py = [
          "import json, shutil, subprocess",
          "from pathlib import Path",
          `d = Path(${JSON.stringify(remoteDir)})`,
          "(d / 'boot/EFI/BOOT').mkdir(parents=True)",
          "shutil.copy(d / 'sf.efi', d / 'boot/EFI/BOOT/BOOTX64.EFI')",
          "shutil.copy('/usr/share/OVMF/OVMF_VARS_4M.fd', d / 'vars.fd')",
          "cmd = ['qemu-system-x86_64', '-enable-kvm', '-m', '256', '-machine', 'q35',",
          "  '-drive', 'if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd',",
          "  '-drive', 'if=pflash,format=raw,file=' + str(d / 'vars.fd'),",
          "  '-drive', 'format=raw,file=fat:rw:' + str(d / 'boot'),",
          "  '-display', 'none', '-serial', 'file:' + str(d / 'serial.log'), '-net', 'none', '-no-reboot']",
          "try:",
          "  status = subprocess.run(cmd, capture_output=True, timeout=60).returncode",
          "except subprocess.TimeoutExpired:",
          "  status = 'timeout'",
          "log = (d / 'serial.log').read_bytes().decode('latin-1')",
          "print(json.dumps({'status': status, 'log': log}))",
        ].join("\n");
        const raw = execFileSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "gad", "python3 -"], {
          cwd: ROOT,
          input: py,
          encoding: "utf8",
          timeout: 120_000,
        });
        const run = JSON.parse(raw) as { status: number | string; log: string };
        assert.equal(run.status, 0, run.log);
        const after = run.log.slice(run.log.indexOf("BdsDxe: starting"));
        assert.match(after, /AIUEOS\r\nUGLWOZRAPMFDHJ\r\n/, after);
      } finally {
        runCmd("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad", `rm -rf ${remoteDir}`], ROOT);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("emits valid ET_DYN (--dwarf), static --dwarf, PE32+, arm64-ios MH_DYLIB, refuses invalid E7100, and dlopen()-runs on gad", () => {
    const dwarfdump = findLlvmTool([
      "/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-dwarfdump",
      "/opt/homebrew/opt/llvm/bin/llvm-dwarfdump",
      "llvm-dwarfdump",
    ]);
    const readelf = findLlvmTool([
      "/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-readelf",
      "/opt/homebrew/opt/llvm/bin/llvm-readelf",
      "llvm-readelf",
    ]);
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-w7-multi-"));
    try {
      writeFileSync(
        path.join(work, "shared_ext.kotoba"),
        [
          "(ns w7-dyn (:export [add_two ext_wrap cas_slot]))",
          "(defn- extern-ext_add [a :i64 b :i64] :i64 0)",
          "(defn add_two [a :i64 b :i64] :i64 (+ a b))",
          "(defn ext_wrap [a :i64 b :i64] :i64 (extern-ext_add a b))",
          "(defn cas_slot [a :i64 e :i64 d :i64] :i64 (kernel-atomic-cas64 a e d))",
        ].join("\n"),
      );
      writeFileSync(
        path.join(work, "pure.kotoba"),
        "(ns w7-pure (:export [add_two]))\n(defn add_two [a :i64 b :i64] :i64 (+ a b))\n",
      );
      writeFileSync(
        path.join(work, "stat.kotoba"),
        "(ns w7-stat (:export [main]))\n(defn- sq [x :i64] :i64 (* x x))\n(defn main [] :i64 (sq 7))\n",
      );

      // x86_64 & aarch64 ET_DYN + --dwarf
      for (const [tgt, out] of [
        ["x86_64-aiueos-kernel-v1", "libx64.so"],
        ["aarch64-aiueos-kernel-v1", "liba64.so"],
      ] as const) {
        const r = runNativeRoot(AMU_ROOT, work, [
          "compile",
          "shared_ext.kotoba",
          "--target",
          tgt,
          "--artifact",
          "shared",
          "--dwarf",
          "--output",
          out,
        ]);
        assert.equal(r.status, 0, `${tgt} shared failed: ${r.stderr}`);
        assert.match(r.stdout, /:format :elf64-dyn/);
        const raw = readFileSync(path.join(work, out));
        assert.equal(raw.readUInt16LE(16), 3, `${out} e_type must be ET_DYN (3)`);
        const elfInfo = runCmd(readelf, ["-l", "-d", "-V", path.join(work, out)], work);
        assert.equal(elfInfo.status, 0, elfInfo.stderr);
        assert.match(elfInfo.stdout, /\bDYNAMIC\b/);
        assert.match(elfInfo.stdout, /\bTLS\b/);
        assert.match(elfInfo.stdout, /\bGNU_RELRO\b/);
        assert.match(elfInfo.stdout, /\bNEEDED\b/);
        assert.match(elfInfo.stdout, /\bVERNEED\b/);
        const dv = runCmd(dwarfdump, ["--verify", path.join(work, out)], work);
        assert.equal(dv.status, 0, `dwarfdump --verify ${out} failed: ${dv.stderr}\n${dv.stdout}`);
      }

      // Live dlopen() smoke check on gad using ctypes (no host libc C compiler dependency)
      if (canReachGad()) {
        writeFileSync(
          path.join(work, "dl_smoke.kotoba"),
          "(ns w7-dl (:export [add_two mul_add]))\n(defn add_two [a :i64 b :i64] :i64 (+ a b))\n(defn mul_add [a :i64 b :i64 c :i64] :i64 (+ (* a b) c))\n",
        );
        const dlRes = runNativeRoot(AMU_ROOT, work, [
          "compile",
          "dl_smoke.kotoba",
          "--target",
          "x86_64-aiueos-kernel-v1",
          "--artifact",
          "shared",
          "--output",
          "libdlsmoke.so",
        ]);
        assert.equal(dlRes.status, 0, dlRes.stderr);
        const rdir = execFileSync(
          "ssh",
          ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad", "mktemp -d /tmp/amu-w7-dl.XXXXXX"],
          { cwd: ROOT, encoding: "utf8", timeout: 20_000 },
        ).trim();
        try {
          execFileSync("scp", ["-q", "-o", "BatchMode=yes", path.join(work, "libdlsmoke.so"), `gad:${rdir}/libdlsmoke.so`], {
            cwd: ROOT,
            timeout: 30_000,
          });
          const py = [
            "import ctypes",
            `lib = ctypes.CDLL(${JSON.stringify(`${rdir}/libdlsmoke.so`)})`,
            "lib.add_two.argtypes = [ctypes.c_int64, ctypes.c_int64]",
            "lib.add_two.restype = ctypes.c_int64",
            "lib.mul_add.argtypes = [ctypes.c_int64, ctypes.c_int64, ctypes.c_int64]",
            "lib.mul_add.restype = ctypes.c_int64",
            "print(lib.add_two(19, 23), lib.mul_add(6, 7, 3))",
          ].join("\n");
          const out = execFileSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "gad", "python3 -"], {
            cwd: ROOT,
            input: py,
            encoding: "utf8",
            timeout: 30_000,
          }).trim();
          assert.equal(out, "42 45", `live dlopen() on gad returned unexpected: ${out}`);
        } finally {
          runCmd("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad", `rm -rf ${rdir}`], ROOT);
        }
      }

      // Static ELF64 --dwarf
      const st = runNativeRoot(AMU_ROOT, work, [
        "compile",
        "stat.kotoba",
        "--target",
        "x86_64-linux",
        "--output",
        "stat.elf",
        "--format",
        "static",
        "--dwarf",
      ]);
      assert.equal(st.status, 0, st.stderr);
      const stDv = runCmd(dwarfdump, ["--verify", path.join(work, "stat.elf")], work);
      assert.equal(stDv.status, 0, `dwarfdump --verify stat.elf failed: ${stDv.stderr}\n${stDv.stdout}`);

      // PE32+ Windows DLL
      const pe = runNativeRoot(AMU_ROOT, work, [
        "compile",
        "pure.kotoba",
        "--target",
        "x86_64-windows",
        "--artifact",
        "dll",
        "--output",
        "pure.dll",
      ]);
      assert.equal(pe.status, 0, pe.stderr);
      assert.match(pe.stdout, /:format :pe32-dll/);
      const peBytes = readFileSync(path.join(work, "pure.dll"));
      assert.equal(peBytes.subarray(0, 2).toString("ascii"), "MZ");
      const peOff = peBytes.readUInt32LE(0x3c);
      assert.equal(peBytes.subarray(peOff, peOff + 4).toString("latin1"), "PE\x00\x00");
      assert.equal(peBytes.readUInt16LE(peOff + 4), 0x8664);

      // arm64-ios Mach-O dylib
      const ios = runNativeRoot(AMU_ROOT, work, [
        "compile",
        "pure.kotoba",
        "--target",
        "arm64-ios",
        "--artifact",
        "dylib",
        "--output",
        "pure.dylib",
      ]);
      assert.equal(ios.status, 0, ios.stderr);
      assert.match(ios.stdout, /:format :macho-dylib/);
      const iosBytes = readFileSync(path.join(work, "pure.dylib"));
      assert.equal(iosBytes.readUInt32LE(0), 0xfeedfacf);
      assert.equal(iosBytes.readUInt32LE(4), 0x0100000c);
      assert.equal(iosBytes.readUInt32LE(12), 6); // MH_DYLIB

      // Fail-closed E7100 / E1 negative controls
      for (const [badArgs, errRe] of [
        [["compile", "pure.kotoba", "--target", "x86_64-windows", "--artifact", "object", "--output", "bad1.dll"], /E7100/],
        [["compile", "pure.kotoba", "--target", "x86_64-windows", "--artifact", "dll", "--dwarf", "--output", "bad2.dll"], /E1|E7100/],
        [["compile", "pure.kotoba", "--target", "arm64-ios", "--artifact", "object", "--output", "bad3.dylib"], /E7100/],
      ] as const) {
        const neg = runNativeRoot(AMU_ROOT, work, badArgs);
        assert.equal(neg.status, 2, `Expected exit 2 for ${badArgs.join(" ")}`);
        assert.match(neg.stderr, errRe);
      }

      // Packaged bin/amu: definition-cids, --cache-dir store/hit/tamper, multi-target
      const cacheDir = path.join(work, "defcid-cache");
      const purePath = path.join(work, "pure.kotoba");
      const cids = runCmd(AMU_CLI, ["definition-cids", purePath], work);
      assert.equal(cids.status, 0, cids.stderr);
      assert.match(cids.stdout, /^add_two\tbafyrei/m);

      const c1 = runCmd(AMU_CLI, ["compile", purePath, "--target", "internal-wasm32", "--cache-dir", cacheDir, "-o", path.join(work, "w1.wasm")], work);
      assert.equal(c1.status, 0, c1.stderr);
      assert.match(c1.stdout, /cache-store/);
      const c2 = runCmd(AMU_CLI, ["compile", purePath, "--target", "internal-wasm32", "--cache-dir", cacheDir, "-o", path.join(work, "w2.wasm")], work);
      assert.equal(c2.status, 0, c2.stderr);
      assert.match(c2.stdout, /cache-hit/);
      assert.deepEqual(readFileSync(path.join(work, "w1.wasm")), readFileSync(path.join(work, "w2.wasm")));

      const binFile = readdirSync(cacheDir).find((f) => f.endsWith(".bin"));
      assert.ok(binFile, "expected cached .bin file");
      const tampered = readFileSync(path.join(cacheDir, binFile));
      tampered[0] ^= 0xff;
      writeFileSync(path.join(cacheDir, binFile), tampered);
      const cBad = runCmd(AMU_CLI, ["compile", purePath, "--target", "internal-wasm32", "--cache-dir", cacheDir, "-o", path.join(work, "w3.wasm")], work);
      assert.notEqual(cBad.status, 0, "tampered cache entry must fail closed");
      assert.match(cBad.stderr, /ECACHE/);

      const cliWin = runCmd(AMU_CLI, ["compile", purePath, "--target", "x86_64-windows", "--artifact", "dll", "-o", path.join(work, "cli.dll")], work);
      assert.equal(cliWin.status, 0, cliWin.stderr);
      const cliIos = runCmd(AMU_CLI, ["compile", purePath, "--target", "arm64-ios", "--artifact", "dylib", "-o", path.join(work, "cli.dylib")], work);
      assert.equal(cliIos.status, 0, cliIos.stderr);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe("Deliverable 3: Wave 7 x86_64 opt regressions (vcache/xr-scratch disjointness & linear slot 208)", () => {
  it("folds a pure and / or test of a recur select without changing its value (ADR 0423, KOTOBA-1045 amu-s4)", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-adr0423-"));
    try {
      const src = path.join(work, "sel.kotoba");
      writeFileSync(
        src,
        [
          "(ns sel (:export [main]))",
          "(defn- mi [v :vector-i64 n :i64 skip :i64] :i64",
          "  (loop [i 0 bi -1 bv 1000]",
          "    (if (= i n) bi",
          "      (let [x (vector-at v i)]",
          "        (if (and (not= i skip) (> x 0) (< x bv)) (recur (+ i 1) i x) (recur (+ i 1) bi bv))))))",
          "(defn- cnt-or [v :vector-i64 n :i64] :i64",
          "  (loop [i 0 c 0]",
          "    (if (= i n) c",
          "      (let [x (vector-at v i)]",
          "        (if (or (< x 0) (> x 5)) (recur (+ i 1) (+ c 1)) (recur (+ i 1) c))))))",
          "(defn- cnt-not [v :vector-i64 n :i64] :i64",
          "  (loop [i 0 c 0]",
          "    (if (= i n) c",
          "      (let [x (vector-at v i)]",
          "        (if (and (not (= x 3)) (> x 0)) (recur (+ i 1) (+ c 1)) (recur (+ i 1) c))))))",
          "(defn main [] :i64",
          "  (let [v [5 0 3 -2 7 3 1]]",
          "    (+ (* 1000 (cnt-not v 7)) (* 100 (mi v 7 -1)) (* 10 (mi v 7 6)) (cnt-or v 7))))",
        ].join("\n"),
      );
      const run = runCmd(AMU_CLI, ["run", src], work);
      assert.equal(run.status, 0, `run failed: ${run.stderr}`);
      // cnt-not 3 (5 7 1), mi 6 (min positive 1 at 6), mi skipping 6 is 2 (the 3 at 2), cnt-or 2 (-2 7)
      assert.equal(run.stdout.trim(), "3622");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("rotates a loop's test onto its back edge on x86_64 without changing values (ADR 0426, KOTOBA-1045 amu-s4)", (t) => {
    const objdump = findLlvmTool([
      "/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-objdump",
      "/opt/homebrew/opt/llvm/bin/llvm-objdump",
      "llvm-objdump",
    ]);
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-adr0426-"));
    try {
      writeFileSync(
        path.join(work, "rot.kotoba"),
        [
          "(ns w7-rot (:export [main]))",
          "(defn- tri [n :i64] :i64 (loop [i 0 s 0] (if (= i n) s (recur (+ i 1) (+ s i)))))",
          "(defn- c16 [] :i64 (loop [t 0 s 0] (if (= t 16) s (recur (+ t 1) (+ s (* t t))))))",
          "(defn- lt [n :i64] :i64 (loop [i 0 c 0] (if (< i n) (recur (+ i 2) (+ c 1)) c)))",
          "(defn- nest [n :i64] :i64",
          "  (loop [i 0 s 0] (if (= i n) s (recur (+ i 1) (+ s (loop [j 0 u 0] (if (= j i) u (recur (+ j 1) (+ u j)))))))))",
          "(defn main [] :i64 (+ (* (+ (* (+ (* (tri 100) 10000) (c16)) 100) (lt 9)) 1000) (nest 10)))",
        ].join("\n"),
      );
      const r = runNativeRoot(AMU_ROOT, work, ["compile", "rot.kotoba", "--target", "x86_64-linux", "--output", "rot.elf", "--format", "static"]);
      assert.equal(r.status, 0, `rot.kotoba compile failed: ${r.stderr}`);
      const dis = runCmd(objdump, ["-d", "--no-show-raw-insn", path.join(work, "rot.elf")], work);
      assert.equal(dis.status, 0, dis.stderr);
      const fn = (name: string): string => {
        const i = dis.stdout.indexOf(`<${name}>:`);
        assert.ok(i >= 0, `expected <${name}>: in rot.elf`);
        const j = dis.stdout.indexOf(">:\n", i + name.length + 3);
        return dis.stdout.slice(i, j < 0 ? undefined : j);
      };
      // the loop test `cmp $0x10` is emitted twice in c16: at the loop head and again on the back edge, whose jcc goes
      // back into the body; without the rotation the back edge is a jmp to the head
      const c16 = fn("c16");
      assert.equal([...c16.matchAll(/cmpq\s+\$0x10, %r\w+/g)].length, 2, c16);
      const back = [...c16.matchAll(/cmpq\s+\$0x10, %(r\w+)\n\s+([0-9a-f]+):\s+(jne|je)\s+0x([0-9a-f]+)/g)].at(-1)!;
      assert.ok(parseInt(back[4], 16) < parseInt(back[2], 16), "the repeated test branches backwards into the body");
      if (!canReachGad()) {
        assert.notEqual(process.env.AMU_REQUIRE_GAD, "1");
        t.skip("gad unreachable");
        return;
      }
      const res = runElfsOnGad(work, ["rot.elf"]);
      const out = res.get("rot.elf");
      assert.ok(out && out.status === 0, `rot.elf failed: ${out?.stderr}`);
      // tri 100 = 4950, c16 = 1240, lt 9 = 5, nest 10 = 120
      assert.equal(parseStructuredResult(out.stdout), 4950124005120n);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("holds a cached vector's item pointer in a register on x86_64 without changing values (ADR 0428, KOTOBA-1045 amu-s4)", (t) => {
    const objdump = findLlvmTool([
      "/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-objdump",
      "/opt/homebrew/opt/llvm/bin/llvm-objdump",
      "llvm-objdump",
    ]);
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-adr0428-"));
    try {
      const src = (tail: string) => [
        "(ns w7-vreg (:export [main]))",
        "(defn- mk [n :i64] :vector-i64 (loop [i 0 v []] (if (= i n) v (recur (+ i 1) (vector-conj v (* i 3))))))",
        "(defn- vsum [v :vector-i64 n :i64] :i64 (loop [i 0 s 0] (if (= i n) s (recur (+ i 1) (+ s (vector-at v i))))))",
        "(defn- dot [a :vector-i64 b :vector-i64 n :i64] :i64",
        "  (loop [i 0 s 0] (if (= i n) s (recur (+ i 1) (+ s (* (vector-at a i) (vector-at b (- (- n 1) i))))))))",
        "(defn- deep [k :i64] :i64 (if (<= k 0) 1 (+ (deep (- k 1)) (deep (- k 2)))))",
        "(defn- vcall [v :vector-i64 n :i64] :i64",
        "  (loop [i 0 s 0] (if (= i n) s (recur (+ i 1) (+ s (* (vector-at v i) (deep (bit-and i 3))))))))",
        "(defn- wr [v :vector-i64 n :i64] :i64",
        "  (loop [i 0 s 0] (if (= i n) s (let [w (vector-assoc! v i (+ i 1))] (recur (+ i 1) (+ s (vector-at v i)))))))",
        "(defn- many [v :vector-i64 n :i64] :i64 (loop [i 0 a 0 b 1 c 2 d 3]",
        "  (if (= i n) (+ a (+ b (+ c d))) (recur (+ i 1) (+ a (vector-at v i)) (bit-xor b a) (+ c b) (bit-xor d c)))))",
        `(defn main [] :i64 (let [v (mk 40) w (mk 40)] ${tail}))`,
      ].join("\n");
      writeFileSync(path.join(work, "vreg.kotoba"),
        src("(+ (* (+ (* (+ (* (+ (* (vsum v 40) 1000) (dot v w 40)) 10000) (vcall v 40)) 1000) (wr (mk 40) 40)) 100000) (many (mk 40) 40))"));
      writeFileSync(path.join(work, "voob.kotoba"), src("(+ (vcall v 40) (vsum v 41))"));
      for (const f of ["vreg", "voob"]) {
        const r = runNativeRoot(AMU_ROOT, work, ["compile", `${f}.kotoba`, "--target", "x86_64-linux", "--output", `${f}.elf`, "--format", "static"]);
        assert.equal(r.status, 0, `${f}.kotoba compile failed: ${r.stderr}`);
      }
      const dis = runCmd(objdump, ["-d", "--no-show-raw-insn", path.join(work, "vreg.elf")], work);
      assert.equal(dis.status, 0, dis.stderr);
      const fn = (name: string): string => {
        const i = dis.stdout.indexOf(`<${name}>:`);
        assert.ok(i >= 0, `expected <${name}>: in vreg.elf`);
        const j = dis.stdout.indexOf(">:\n", i + name.length + 3);
        return dis.stdout.slice(i, j < 0 ? undefined : j);
      };
      // an item load whose base is a register other than rax: the cached item pointer; without lever 4 the pointer is
      // loaded from the frame into rax before every item load
      const bases = (body: string) => [...body.matchAll(/movq\s+\(%(r\w+),%r\w+,8\), %rax/g)].map((m) => m[1]);
      const callee = new Set(["rbx", "r12", "r13", "r14", "r15"]);
      assert.deepEqual(bases(fn("vsum")).filter((b) => b !== "rax").length, 1, fn("vsum"));
      assert.equal(bases(fn("dot")).filter((b) => b !== "rax").length, 2, fn("dot"));
      // vcall calls deep in its loop, so the pointer lives in a callee-saved register across the call
      const vc = fn("vcall");
      assert.match(vc, /callq/);
      assert.ok(bases(vc).some((b) => callee.has(b)), vc);
      // wr fills the cache through vector-assoc! first; its vector-at reads the register that fill wrote
      assert.ok(bases(fn("wr")).some((b) => b !== "rax"), fn("wr"));
      // many's five locals take the registers before r13, so the pointer gets r13, whose base form needs a disp8
      assert.deepEqual(bases(fn("many")), ["r13"], fn("many"));
      if (!canReachGad()) {
        assert.notEqual(process.env.AMU_REQUIRE_GAD, "1");
        t.skip("gad unreachable");
        return;
      }
      const res = runElfsOnGad(work, ["vreg.elf", "voob.elf"]);
      const out = res.get("vreg.elf");
      assert.ok(out && out.status === 0, `vreg.elf failed: ${out?.stderr}`);
      // vsum 2340, dot 88920, vcall 6630, wr 820, many 47196
      assert.equal(parseStructuredResult(out.stdout), 2428920663082047196n);
      // an index one past the end still traps once the cache is filled
      const oob = res.get("voob.elf");
      assert.ok(oob && oob.status === 120, `voob.elf expected the 120 trap, got ${oob?.status}`);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("executes vcache + [] xr-scratch stress & linear vector-assoc parity cleanly on gad with ud2 trap", (t) => {
    if (!canReachGad()) {
      assert.notEqual(process.env.AMU_REQUIRE_GAD, "1");
      t.skip("gad unreachable");
      return;
    }
    const objdump = findLlvmTool([
      "/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-objdump",
      "/opt/homebrew/opt/llvm/bin/llvm-objdump",
      "llvm-objdump",
    ]);
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-w7-x86reg-"));
    try {
      writeFileSync(
        path.join(work, "vc_empty.kotoba"),
        [
          "(ns w7-vc (:export [main]))",
          "(defn- f [n :i64] :i64",
          "  (let [v (vector-alloc n)",
          "        v2 (loop [i 0 cur v] (if (= i n) cur (recur (+ i 1) (vector-assoc cur i (+ (* i 7) 3)))))]",
          "    (loop [j 0 acc 0 c []]",
          "      (if (= j n) acc",
          "        (let [x (vector-at v2 j) c2 (if (= (rem j 3) 0) (vector-conj c x) c)]",
          "          (recur (+ j 1) (+ acc x) c2))))))",
          "(defn main [] :i64 (f 32))",
        ].join("\n"),
      );
      writeFileSync(
        path.join(work, "lin_assoc.kotoba"),
        [
          "(ns w7-lin (:export [main]))",
          "(defn main [] :i64",
          "  (let [v (vector-alloc 16)",
          "        a (vector-assoc v 0 11)",
          "        b (vector-assoc a 5 22)",
          "        c (vector-assoc b 15 33)]",
          "    (+ (+ (vector-at c 0) (vector-at c 5)) (vector-at c 15))))",
        ].join("\n"),
      );
      writeFileSync(
        path.join(work, "lin_oob.kotoba"),
        "(ns w7-oob (:export [main]))\n(defn main [] :i64 (let [v (vector-alloc 8) a (vector-assoc v 2 5) b (vector-assoc a 8 9)] (vector-at b 0)))\n",
      );

      for (const [src, elf] of [
        ["vc_empty.kotoba", "vc_empty.elf"],
        ["lin_assoc.kotoba", "lin_assoc.elf"],
        ["lin_oob.kotoba", "lin_oob.elf"],
      ] as const) {
        const r = runNativeRoot(AMU_ROOT, work, [
          "compile",
          src,
          "--target",
          "x86_64-linux",
          "--output",
          elf,
          "--format",
          "static",
        ]);
        assert.equal(r.status, 0, `${src} compile failed: ${r.stderr}`);
      }

      const dis = runCmd(objdump, ["-d", path.join(work, "lin_assoc.elf")], work);
      assert.equal(dis.status, 0, dis.stderr);
      const mainIdx = dis.stdout.indexOf("<main>:");
      assert.ok(mainIdx >= 0, "expected <main>: symbol in lin_assoc.elf");
      const mainDis = dis.stdout.slice(mainIdx, mainIdx + 8000);
      // Chained single-use vector-assoc uses inline slot 208 in-place store & SSE2 movdqu vector copy
      assert.match(mainDis, /movdqu/);

      const res = runElfsOnGad(work, ["vc_empty.elf", "lin_assoc.elf", "lin_oob.elf"]);
      const vc = res.get("vc_empty.elf");
      assert.ok(vc && vc.status === 0, `vc_empty failed: ${vc?.stderr}`);
      assert.equal(parseStructuredResult(vc.stdout), 3568n);

      const lin = res.get("lin_assoc.elf");
      assert.ok(lin && lin.status === 0, `lin_assoc failed: ${lin?.stderr}`);
      assert.equal(parseStructuredResult(lin.stdout), 66n);

      const oob = res.get("lin_oob.elf");
      assert.ok(oob && oob.status === 120, `lin_oob expected 120 trap, got ${oob?.status}`);
      assert.match(oob.stderr, /KEXE_TRAP \{:kind :signal :signal :SIGILL\}/);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe("Deliverable 4: Lean 4 10-package formal proofs & 3-stage F1==F2==F3 fixed point", () => {
  it("verifies all 10 Lean 4.21.0 proof packages, 0 sorry, 0 custom axioms, and valid F1=F2=F3 receipt", () => {
    const pkgs = [
      ["sir-i64-add", "Fold.lean"],
      ["sir-i64-mul", "Mul.lean"],
      ["sir-const-fold", "ConstFold.lean"],
      ["sir-i64-sub", "Sub.lean"],
      ["sir-shift-bitwise", "ShiftBitwise.lean"],
      ["sir-dce-cfg", "DceCfg.lean"],
      ["sir-x86-peephole", "SirX86Peephole.lean"],
      ["sir-regalloc-liveness", "SirRegallocLiveness.lean"],
      ["sir-fuel-vcache", "SirFuelVcache.lean"],
      ["sir-inline-copy", "SirInlineCopy.lean"],
    ] as const;

    let totalTheorems = 0;
    const wf = readFileSync(path.join(ROOT, ".github/workflows/sir-i64-add-proof.yml"), "utf8");
    for (const [pkg, file] of pkgs) {
      const tc = readFileSync(path.join(ROOT, "proofs", pkg, "lean-toolchain"), "utf8").trim();
      assert.equal(tc, "leanprover/lean4:v4.21.0");
      assert.match(wf, new RegExp(`proofs/${pkg}`));
      const src = readFileSync(path.join(ROOT, "proofs", pkg, file), "utf8");
      assert.doesNotMatch(src, /\bsorry\b/, `${pkg}/${file} must contain 0 sorry`);
      assert.doesNotMatch(src, /^\s*axiom\s+/m, `${pkg}/${file} must contain 0 custom axioms`);
      totalTheorems += (src.match(/^\s*(?:theorem|lemma)\s+/gm) ?? []).length;
    }
    assert.ok(totalTheorems >= 211, `Expected >= 211 total Lean theorems, got ${totalTheorems}`);

    const receiptPath = path.join(ROOT, "docs/qualification/kotoba1045-uefi-part-b-f1-f2-f3-fixedpoint-20261229.json");
    assert.ok(existsSync(receiptPath), "current F1=F2=F3 receipt (kotoba1045-uefi-part-b-f1-f2-f3-fixedpoint-20261229.json) must exist");
    const fp = JSON.parse(readFileSync(receiptPath, "utf8")) as {
      schema: string;
      f1EqF2EqF3AllVerified: boolean;
      aarch64Macos: {
        f1EqF2EqF3: boolean;
        fixedPointContainerSha256: string;
        generations: { stage: string; container: { sha256: string }; unsigned: { sha256: string } }[];
      };
      x86_64LinuxGad: {
        f1EqF2EqF3: boolean;
        fixedPointSha256: string;
        generations: { stage: string; sha256: string }[];
      };
    };
    assert.equal(fp.schema, "amu.wave7.f1-f2-f3-fixedpoint.v1");
    assert.equal(fp.f1EqF2EqF3AllVerified, true);
    assert.equal(fp.aarch64Macos.f1EqF2EqF3, true);
    assert.equal(fp.aarch64Macos.generations.length, 3);
    assert.equal(fp.x86_64LinuxGad.f1EqF2EqF3, true);
    assert.equal(fp.x86_64LinuxGad.generations.length, 3);
    const rootDesc = JSON.parse(
      readFileSync(path.join(ROOT, "seed/bootstrap/aarch64-macos/root.json"), "utf8"),
    ) as { expectedFixedPoint: { compilerContainerSha256: string } };
    assert.equal(fp.aarch64Macos.fixedPointContainerSha256, rootDesc.expectedFixedPoint.compilerContainerSha256);
    assert.equal(fp.x86_64LinuxGad.fixedPointSha256, sha256Hex(readFileSync(AMU_LINUX_X64)));
  });
});

describe("Deliverable 5: amu-s3 ELF64 ET_DYN multi-module linking and General-Dynamic TLS (KOTOBA-1045)", () => {
  const receiptPath = path.join(ROOT, "docs/qualification/kotoba1045-s3-et-dyn-multimod-tls-live-20261218.json");
  const MATH = `(ns amu-math (:export [math_add1 math_mul2 tls_get tls_add]))
(defn- tls-load-u64 [] :i64 0)
(defn- tls-add-u64 [v :i64] :i64 0)
(defn math_add1 [a :i64] :i64 (+ a 1))
(defn math_mul2 [a :i64] :i64 (* a 2))
(defn tls_get [] :i64 (tls-load-u64))
(defn tls_add [v :i64] :i64 (tls-add-u64 v))
`;
  const APP = `(ns amu-app (:export [app_compute app_tls_bump app_tls_read]))
(defn- extern-math_add1 [a :i64] :i64 0)
(defn- extern-math_mul2 [a :i64] :i64 0)
(defn- extern-tls_add [v :i64] :i64 0)
(defn- extern-tls_get [] :i64 0)
(defn app_compute [x :i64] :i64 (extern-math_mul2 (extern-math_add1 x)))
(defn app_tls_bump [v :i64] :i64 (extern-tls_add v))
(defn app_tls_read [] :i64 (extern-tls_get))
`;
  type Receipt = {
    schema: string;
    node: string;
    status: string;
    compiler: { sha256: string; seedBuilt: boolean };
    modules: Record<string, { bytes: number; sha256: string }>;
    compileRefusals: Record<string, { rc: number; noOutput: boolean; error: string }>;
    liveBionic: {
      productDevice: string;
      result: { ok: boolean; app_compute_20: number; tlsInit: string; threads: number[]; mainAfterJoin: number; dlcloseRc: number };
      negativeControls: Record<string, { ok: boolean; rc: number }>;
    };
  };

  it("binds the live bionic receipt to the checked-in x86_64 compiler, with its negative controls and refusals", () => {
    const r = JSON.parse(readFileSync(receiptPath, "utf8")) as Receipt;
    assert.equal(r.schema, "amu.et-dyn.multimod-tls.live.v1");
    assert.equal(r.node, "amu-s3-dynamic-elf64-pic-plt-got");
    assert.equal(r.status, "passed");
    assert.equal(r.compiler.seedBuilt, true);
    assert.equal(r.compiler.sha256, sha256Hex(readFileSync(AMU_LINUX_X64)));
    assert.equal(r.liveBionic.productDevice, "vsoc_x86_64_only");
    const res = r.liveBionic.result;
    assert.equal(res.ok, true);
    assert.equal(res.app_compute_20, 42);
    assert.equal(res.tlsInit, "0x414d550000000001");
    assert.deepEqual(res.threads, [1000000, 2000000, 3000000]);
    assert.equal(res.mainAfterJoin, 0);
    assert.equal(res.dlcloseRc, 0);
    assert.deepEqual(Object.keys(r.liveBionic.negativeControls).sort(), ["badVersion", "missingDep", "missingSymbol"]);
    for (const c of Object.values(r.liveBionic.negativeControls)) assert.ok(!c.ok && c.rc !== 0);
    assert.equal(Object.keys(r.compileRefusals).length, 7);
    for (const [name, c] of Object.entries(r.compileRefusals)) assert.ok(c.rc !== 0 && c.noOutput, name);
  });

  it("the Mac root emits the same two shared objects byte for byte as the receipt's x86_64 compiler", () => {
    const r = JSON.parse(readFileSync(receiptPath, "utf8")) as Receipt;
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-s3-"));
    try {
      writeFileSync(path.join(work, "math.kotoba"), MATH);
      writeFileSync(path.join(work, "app.kotoba"), APP);
      const x86 = ["--target", "x86_64-aiueos-kernel-v1", "--artifact", "shared"];
      for (const [src, extra, out] of [
        ["math.kotoba", ["--soname", "libamu_math.so", "--system-needed", "libc.so"], "libamu_math.so"],
        ["app.kotoba", ["--soname", "libamu_app.so", "--needed", "libamu_math.so"], "libamu_app.so"],
      ] as const) {
        const res = runNativeRoot(AMU_ROOT, work, ["compile", src, ...x86, ...extra, "--output", out]);
        assert.equal(res.status, 0, res.stderr);
        const bytes = readFileSync(path.join(work, out));
        assert.equal(bytes.length, r.modules[out]!.bytes);
        assert.equal(sha256Hex(bytes), r.modules[out]!.sha256);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe("Deliverable 6: amu-s5 DWARF frames with .eh_frame_hdr and the in-CLI DefCID cache (KOTOBA-1045)", () => {
  const receiptPath = path.join(ROOT, "docs/qualification/kotoba1045-s5-dwarf-unwind-defcid-cache-live-20261218.json");
  const DW = `(ns amu-dw (:export [dw_outer]))
(defn- extern-probe_unwind [t :i64] :i64 0)
(defn- dw-inner [x :i64 y :i64] :i64 (+ (extern-probe_unwind (+ x y)) 1))
(defn dw_outer [x :i64] :i64 (+ (dw-inner (+ x 1) 2) 1000))
`;
  type Hit = { reference: { sha256: string }; hits: number[] | number[][]; executed: number };
  type Receipt = {
    schema: string;
    node: string;
    status: string;
    compiler: { sha256: string };
    dwarf: {
      module: { bytes: number; sha256: string };
      moduleWithoutDwarf: { bytes: number; sha256: string };
      llvmDwarfdumpVerify: string;
      fdeCount: number;
      ehFrameHdr: { rows: number; sortedAndBound: boolean };
      liveUnwind: { frames: string[] };
      negativeControls: Record<string, string[]>;
    };
    defcidCache: {
      produce: { m0: Hit; "leaf-edit": Hit; "caller-edit": Hit; refusals: Record<string, string | number>; exported: { objects: number } };
      consume: { imported: { objects: number; hits: number[]; reference: { sha256: string }; executed: number } };
    };
  };

  it("binds the live receipt to the checked-in x86_64 compiler: unwind through Amu frames, negative controls, cache reuse and refusals", () => {
    const r = JSON.parse(readFileSync(receiptPath, "utf8")) as Receipt;
    assert.equal(r.schema, "amu.dwarf-unwind.defcid-cache.live.v1");
    assert.equal(r.node, "amu-s5-dwarf-defcid-cache-ksl2");
    assert.equal(r.status, "passed");
    assert.equal(r.compiler.sha256, sha256Hex(readFileSync(AMU_LINUX_X64)));
    assert.equal(r.dwarf.llvmDwarfdumpVerify, "No errors.");
    assert.equal(r.dwarf.ehFrameHdr.rows, r.dwarf.fdeCount);
    assert.equal(r.dwarf.ehFrameHdr.sortedAndBound, true);
    assert.deepEqual(r.dwarf.liveUnwind.frames.slice(0, 5), ["probe:probe_unwind", "dw-inner:body", "dw_outer:body", "dw_outer:shim", "main"]);
    for (const frames of Object.values(r.dwarf.negativeControls)) assert.ok(!frames.includes("main"));
    const p = r.defcidCache.produce;
    assert.deepEqual(p.m0.hits, [[0, 2], [2, 0]]);
    assert.deepEqual(p["leaf-edit"].hits, [0, 2]);
    assert.deepEqual(p["caller-edit"].hits, [1, 1]);
    assert.equal(p.refusals.tamperedObject, "DCB:E_STORE");
    assert.equal(p.refusals.looseStoreMode, "DCB:E_STORE");
    const c = r.defcidCache.consume.imported;
    assert.equal(c.objects, p.exported.objects);
    assert.deepEqual(c.hits, [p.exported.objects, 0]);
    assert.equal(c.reference.sha256, p.m0.reference.sha256);
    assert.equal(c.executed, p.m0.executed);
  });

  it("the Mac root emits the same --dwarf and plain shared objects byte for byte as the receipt's x86_64 compiler", () => {
    const r = JSON.parse(readFileSync(receiptPath, "utf8")) as Receipt;
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-s5-"));
    try {
      writeFileSync(path.join(work, "dw.kotoba"), DW);
      const x86 = ["--target", "x86_64-aiueos-kernel-v1", "--artifact", "shared", "--soname", "libamu_dw.so", "--needed", "libamuprobe.so"];
      for (const [extra, out, want] of [
        [["--dwarf"], "dw.so", r.dwarf.module],
        [[], "plain.so", r.dwarf.moduleWithoutDwarf],
      ] as const) {
        const res = runNativeRoot(AMU_ROOT, work, ["compile", "dw.kotoba", ...x86, ...extra, "--output", out]);
        assert.equal(res.status, 0, res.stderr);
        const bytes = readFileSync(path.join(work, out));
        assert.equal(bytes.length, want.bytes);
        assert.equal(sha256Hex(bytes), want.sha256);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
