// KOTOBA-1088 Wave 3 regression suite:
//   #2: explicit non-main :document and :keyword exports (ADR 0421 pattern in seed/21-check.kotoba)
//   #3: sound fail-closed x86_64/aarch64 kernel-object region prover fixes (seed/74-x86_64-aiueos-object.kotoba)
//
// Run: node --experimental-strip-types --test --test-concurrency=1 scripts/seed/amu-k1088-doc-export-e7106.test.mts

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { runNativeRoot } from "./defcid-cache-bench.mts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const AMU_BIN = path.join(ROOT, "bin/amu");
const AMU_ROOT = path.join(ROOT, "seed/bootstrap/aarch64-macos/amu-full-root.macho");

function runCmd(
  bin: string,
  args: readonly string[],
  cwd: string,
): { stdout: string; stderr: string; status: number } {
  try {
    const out = execFileSync(bin, [...args], {
      cwd,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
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

describe("KOTOBA-1088 #2: explicit non-main :document and :keyword exports", () => {
  it("admits explicit non-main :document and :keyword exports in single-file check, multi-module run, x86_64-linux static, and wasm32-browser", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "amu-k1088-doc-"));
    try {
      const libSrc = [
        "(ns sample.doclib (:export [classify read-outcome]))",
        '(defn classify [k :keyword] :document (if (= k :ok) (__r6-as :document "1") (__r6-as :document "2")))',
        '(defn read-outcome [d :document] :keyword (if (string=? (__r6-as :string d) "1") :pass :fail))',
        "",
      ].join("\n");
      const libDir = path.join(dir, "sample");
      mkdirSync(libDir, { recursive: true });
      const libFile = path.join(libDir, "doclib.kotoba");
      writeFileSync(libFile, libSrc);

      const appSrc = [
        "(ns sample.app (:require [sample.doclib :as dl]) (:export [main]))",
        "(defn main [] :i64 (if (= (dl/read-outcome (dl/classify :ok)) :pass) 42 1))",
        "",
      ].join("\n");
      const appFile = path.join(libDir, "app.kotoba");
      writeFileSync(appFile, appSrc);

      const singleSrc = [
        "(ns sample.single (:export [classify read-outcome main]))",
        '(defn classify [k :keyword] :document (if (= k :ok) (__r6-as :document "1") (__r6-as :document "2")))',
        '(defn read-outcome [d :document] :keyword (if (string=? (__r6-as :string d) "1") :pass :fail))',
        "(defn main [] :i64 (if (= (read-outcome (classify :ok)) :pass) 42 1))",
        "",
      ].join("\n");
      const singleFile = path.join(dir, "single.kotoba");
      writeFileSync(singleFile, singleSrc);

      const chkLib = runCmd(AMU_BIN, ["check", libFile], dir);
      assert.equal(chkLib.status, 0, chkLib.stderr);

      const chkApp = runCmd(AMU_BIN, ["check", appFile, "--source-path", dir], dir);
      assert.equal(chkApp.status, 0, chkApp.stderr);

      const macBin = path.join(dir, "app-mac");
      const cmpMac = runCmd(AMU_BIN, ["compile", appFile, "--source-path", dir, "--output", macBin], dir);
      assert.equal(cmpMac.status, 0, cmpMac.stderr);
      const runMac = runCmd(macBin, [], dir);
      assert.equal(runMac.status, 0, runMac.stderr);
      assert.equal(runMac.stdout.trim(), "42");

      const elf = path.join(dir, "single.elf");
      const cmpElf = runCmd(AMU_BIN, ["compile", singleFile, "--target", "x86_64-linux", "-o", elf], dir);
      assert.equal(cmpElf.status, 0, cmpElf.stderr);
      assert.ok(existsSync(elf) && readFileSync(elf).length > 0);

      const wasm = path.join(dir, "single.wasm");
      const cmpWasm = runNativeRoot(AMU_ROOT, dir, ["compile", "single.kotoba", "--target", "wasm32-browser", "--output", "single.wasm"]);
      assert.equal(cmpWasm.status, 0, cmpWasm.stderr);
      assert.ok(existsSync(wasm) && readFileSync(wasm).length > 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps main, unsupported export types, and non-ABI backends strictly refused", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "amu-k1088-doc-neg-"));
    try {
      const checkRefusals: [string, string, RegExp][] = [
        ["main_doc_ret", '(ns t (:export [main]))\n(defn main [] :document (__r6-as :document "1"))\n', /E2104/],
        ["main_kw_ret", "(ns t (:export [main]))\n(defn main [] :keyword :a)\n", /E2104/],
        ["main_doc_param", "(ns t (:export [main]))\n(defn main [d :document] :i64 0)\n", /E2104/],
        ["main_kw_param", "(ns t (:export [main]))\n(defn main [k :keyword] :i64 0)\n", /E2104/],
        ["exp_bytes", "(ns t (:export [f]))\n(defn f [b :bytes] :i64 0)\n", /E2104/],
        ["exp_f32", "(ns t (:export [f]))\n(defn f [x :f32] :i64 0)\n", /E2104/],
        ["exp_sym", "(ns t (:export [f]))\n(defn f [s :symbol] :i64 0)\n", /E2104/],
        ["exp_opt", "(ns t (:export [f]))\n(defn f [x [:option :i64]] :i64 0)\n", /E2104/],
      ];
      for (const [name, src, pat] of checkRefusals) {
        const f = path.join(dir, `${name}.kotoba`);
        writeFileSync(f, src);
        const r = runCmd(AMU_BIN, ["check", f], dir);
        assert.notEqual(r.status, 0, `${name} should fail`);
        assert.match(r.stdout + r.stderr, pat, `${name}: ${r.stderr}`);
      }

      const backendRefusals: [string, string, string[]][] = [
        ["doc_x86_obj", "(ns t (:export [f]))\n(defn f [d :document] :i64 0)\n", ["--target", "x86_64-aiueos-kernel-v1", "--artifact", "object", "--output", "out1.o"]],
        ["kw_x86_obj", "(ns t (:export [f]))\n(defn f [k :keyword] :i64 0)\n", ["--target", "x86_64-aiueos-kernel-v1", "--artifact", "object", "--output", "out2.o"]],
        ["doc_a64_obj", "(ns t (:export [f]))\n(defn f [d :document] :i64 0)\n", ["--target", "aarch64-aiueos-kernel-v1", "--artifact", "object", "--output", "out3.o"]],
        ["kw_a64_obj", "(ns t (:export [f]))\n(defn f [k :keyword] :i64 0)\n", ["--target", "aarch64-aiueos-kernel-v1", "--artifact", "object", "--output", "out4.o"]],
        ["doc_wasm32", "(ns t (:export [f]))\n(defn f [d :document] :i64 0)\n", ["--target", "wasm32", "--output", "out5.wasm"]],
        ["kw_wasm32", "(ns t (:export [f]))\n(defn f [k :keyword] :i64 0)\n", ["--target", "wasm32", "--output", "out6.wasm"]],
        ["doc_x86_scalar", "(ns t (:export [f main]))\n(defn f [d :document] :i64 0)\n(defn main [] :i64 0)\n", ["--target", "x86_64-linux", "--output", "out7.elf"]],
      ];
      for (const [name, src, extra] of backendRefusals) {
        const fname = `${name}.kotoba`;
        const outName = extra[extra.indexOf("--output") + 1];
        writeFileSync(path.join(dir, fname), src);
        const r = runNativeRoot(AMU_ROOT, dir, ["compile", fname, ...extra]);
        assert.notEqual(r.status, 0, `${name} should fail`);
        assert.match(r.stdout + r.stderr, /E7102/, `${name}: ${r.stderr}`);
        assert.equal(existsSync(path.join(dir, outName)), false, `${name} must not write output`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("KOTOBA-1088 #3: sound kernel-object region prover fixes on x86_64 and aarch64", () => {
  const casesDir = path.join(ROOT, "seed/tests/kernel-memory");
  const names = [
    "ok_if_in_later_arg.kotoba",
    "ok_let_ssa_subregion_len.kotoba",
    "ok_shared_nonadjacent_len_helper.kotoba",
    "ok_pure_leaf_export_call.kotoba",
    "no_duplicate_load_length.kotoba",
    "no_let_ssa_length_mismatch.kotoba",
    "no_let_ssa_unsubregioned_base.kotoba",
    "no_loop_local_subregion_len.kotoba",
    "no_nonadjacent_len_mismatch.kotoba",
    "no_nonadjacent_len_assigned.kotoba",
    "no_export_nonleaf_call.kotoba",
  ];

  for (const target of ["x86_64-aiueos-kernel-v1", "aarch64-aiueos-kernel-v1"] as const) {
    it(`enforces positive and negative controls on ${target}`, () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), "amu-k1088-km-"));
      try {
        for (const name of names) {
          const src = readFileSync(path.join(casesDir, name), "utf8");
          writeFileSync(path.join(dir, name), src);
          const outName = `${name}.o`;
          const r = runNativeRoot(AMU_ROOT, dir, ["compile", name, "--target", target, "--artifact", "object", "--output", outName]);
          const outExists = existsSync(path.join(dir, outName));
          if (name.startsWith("ok_")) {
            assert.equal(r.status, 0, `${target} ${name}: ${r.stderr}`);
            assert.equal(outExists, true, `${target} ${name} must write object`);
          } else {
            assert.notEqual(r.status, 0, `${target} ${name} must refuse`);
            assert.match(r.stdout + r.stderr, /E7106/, `${target} ${name}: ${r.stderr}`);
            assert.equal(outExists, false, `${target} ${name} must not write object`);
          }
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
