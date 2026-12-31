/**
 * Unit & contract tests for Amu N / 10N compile/check perf contract (KOTOBA-1119 / AWAI-4729 §7.4).
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  PERF_BUDGETS,
  PERF_CONTRACT_ID,
  compileAmuBatch,
  evaluatePerfContractN10N,
  generateSyntheticAmuModule,
  type PerfOperationCounters,
} from "./perf-contract-amu.mts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");

function writeSyntheticDag(dir: string, count: number): string[] {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const padded = String(i).padStart(3, "0");
    const id = `bench/mod-${padded}.kotoba`;
    const prevNs = i > 0 ? `bench.mod-${String(i - 1).padStart(3, "0")}` : undefined;
    const abs = join(dir, id);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, generateSyntheticAmuModule(i, prevNs), "utf8");
    ids.push(id);
  }
  return ids;
}

describe("perf-kotoba-compile-sir-kexe (amu) — N/10N deterministic operation contract", () => {
  it("satisfies <=4 passes/module, <=2 reads/module, and <=10.5x scaling for N=10 vs 10N=100", () => {
    const tmpN = mkdtempSync(join(tmpdir(), "amu-perf-10-"));
    const tmp10N = mkdtempSync(join(tmpdir(), "amu-perf-100-"));
    try {
      const ids10 = writeSyntheticDag(tmpN, 10);
      const ids100 = writeSyntheticDag(tmp10N, 100);

      const emitted10 = new Map<string, string>();
      const res10 = compileAmuBatch(
        [...ids10].reverse(),
        { readSource: (id) => readFileSync(join(tmpN, id), "utf8") },
        { writeSir: (id, digest) => emitted10.set(id, digest) },
      );

      const emitted100 = new Map<string, string>();
      const res100 = compileAmuBatch(
        [...ids100].reverse(),
        { readSource: (id) => readFileSync(join(tmp10N, id), "utf8") },
        { writeSir: (id, digest) => emitted100.set(id, digest) },
      );

      assert.equal(res10.contractId, PERF_CONTRACT_ID);
      assert.equal(res10.modules.length, 10);
      assert.equal(res100.modules.length, 100);
      assert.equal(emitted10.size, 10);
      assert.equal(emitted100.size, 100);
      for (const m of res10.modules) assert.match(m.sirSha256, /^[0-9a-f]{64}$/);
      for (const m of res100.modules) assert.match(m.sirSha256, /^[0-9a-f]{64}$/);

      // Order-independent digest determinism
      const res10Forward = compileAmuBatch(ids10, {
        readSource: (id) => readFileSync(join(tmpN, id), "utf8"),
      });
      assert.deepEqual(
        new Map(res10.modules.map((m) => [m.moduleId, m.sirSha256])),
        new Map(res10Forward.modules.map((m) => [m.moduleId, m.sirSha256])),
      );

      assert.equal(res10.counters.passesPerModule, 3);
      assert.equal(res10.counters.readsPerModule, 1);
      assert.equal(res10.counters.fileWrites, 10);
      assert.equal(res10.counters.quadraticReanalyses, 0);
      assert.equal(res10.counters.wallClockMs, "unmeasured");

      assert.equal(res100.counters.passesPerModule, 3);
      assert.equal(res100.counters.readsPerModule, 1);
      assert.equal(res100.counters.fileWrites, 100);
      assert.equal(res100.counters.quadraticReanalyses, 0);
      assert.equal(res100.counters.wallClockMs, "unmeasured");

      const evalResult = evaluatePerfContractN10N(res10.counters, res100.counters);
      assert.equal(evalResult.ok, true, JSON.stringify(evalResult.violations));
      assert.equal(evalResult.ratios.totalPassesRatio, 10);
      assert.equal(evalResult.ratios.fileReadsRatio, 10);
      assert.ok(typeof evalResult.ratios.irNodesRatio === "number");
      assert.ok(evalResult.ratios.irNodesRatio >= 10 && evalResult.ratios.irNodesRatio <= PERF_BUDGETS.maxTenNRatio);
      assert.ok(evalResult.ratios.totalPassesRatio <= PERF_BUDGETS.maxTenNRatio);
    } finally {
      rmSync(tmpN, { recursive: true, force: true });
      rmSync(tmp10N, { recursive: true, force: true });
    }
  });

  it("compiles 10 real repository .kotoba modules within budgets and resolves loader requires deterministically", () => {
    const repoModules = [
      "examples/foundation-starter/hello.kotoba",
      "examples/foundation-starter/sum.kotoba",
      "examples/foundation-starter/hash.kotoba",
      "examples/aiueos-uefi-loader/loader.kotoba",
      "examples/aiueos-uefi-loader/lib/aiueos/uefi/console.kotoba",
      "examples/aiueos-uefi-loader/lib/aiueos/uefi/elf.kotoba",
      "examples/aiueos-uefi-loader/lib/aiueos/uefi/memory.kotoba",
      "examples/aiueos-uefi-loader/lib/aiueos/uefi/fs.kotoba",
      "examples/aiueos-uefi-loader/lib/aiueos/uefi/exit.kotoba",
      "examples/aiueos-uefi-loader/lib/aiueos/uefi/integrity.kotoba",
    ];

    const run1 = compileAmuBatch(repoModules, { readSource: (rel) => readFileSync(join(repoRoot, rel), "utf8") });
    const run2 = compileAmuBatch([...repoModules].reverse(), { readSource: (rel) => readFileSync(join(repoRoot, rel), "utf8") });

    assert.equal(run1.counters.moduleCount, 10);
    assert.ok(run1.counters.passesPerModule <= PERF_BUDGETS.maxPassesPerModule);
    assert.ok(run1.counters.readsPerModule <= PERF_BUDGETS.maxReadsPerModule);
    assert.equal(run1.counters.quadraticReanalyses, 0);
    assert.equal(run1.counters.wallClockMs, "unmeasured");

    const loader = run1.modules.find((m) => m.moduleId === "examples/aiueos-uefi-loader/loader.kotoba");
    assert.ok(loader);
    assert.equal(loader.importedDigests.length, 6);

    assert.deepEqual(
      new Map(run1.modules.map((m) => [m.moduleId, m.sirSha256])),
      new Map(run2.modules.map((m) => [m.moduleId, m.sirSha256])),
    );
  });

  it("fails closed on quadratic re-analysis, excess passes/reads, and coerced wall-clock timers", () => {
    const baseN: PerfOperationCounters = {
      moduleCount: 10, astPasses: 20, sirPasses: 10, totalPasses: 30,
      fileReads: 10, fileWrites: 10, irNodes: 120, quadraticReanalyses: 0,
      passesPerModule: 3, readsPerModule: 1, wallClockMs: "unmeasured",
    };

    const quadEval = evaluatePerfContractN10N(baseN, {
      ...baseN, moduleCount: 100, astPasses: 10100, sirPasses: 100, totalPasses: 10200,
      fileReads: 5050, fileWrites: 100, irNodes: 1200, quadraticReanalyses: 4950,
      passesPerModule: 102, readsPerModule: 50.5,
    });
    assert.equal(quadEval.ok, false);
    assert.ok(quadEval.violations.some((v) => v.code === "quadratic-reanalysis"));
    assert.ok(quadEval.violations.some((v) => v.code === "scaling-ratio-exceeded"));

    const excessEval = evaluatePerfContractN10N(
      { ...baseN, astPasses: 40, totalPasses: 50, fileReads: 30, passesPerModule: 5, readsPerModule: 3 },
      { ...baseN, moduleCount: 100, astPasses: 400, sirPasses: 100, totalPasses: 500, fileReads: 300, fileWrites: 100, irNodes: 1200, passesPerModule: 5, readsPerModule: 3 },
    );
    assert.equal(excessEval.ok, false);
    assert.ok(excessEval.violations.some((v) => v.code === "passes-per-module-exceeded"));
    assert.ok(excessEval.violations.some((v) => v.code === "reads-per-module-exceeded"));

    const coercedWall = { ...baseN, wallClockMs: 0 } as unknown as PerfOperationCounters;
    const wallEval = evaluatePerfContractN10N(coercedWall, {
      ...baseN, moduleCount: 100, astPasses: 200, sirPasses: 100, totalPasses: 300,
      fileReads: 100, fileWrites: 100, irNodes: 1200,
    });
    assert.equal(wallEval.ok, false);
    assert.ok(wallEval.violations.some((v) => v.code === "wall-clock-coerced"));
  });

  it("rejects cyclic requires, malformed syntax, and missing exported symbols fail-closed", () => {
    const cycleSources: Readonly<Record<string, string>> = {
      "bench/a.kotoba": generateSyntheticAmuModule(1, "bench.b"),
      "bench/b.kotoba": generateSyntheticAmuModule(2, "bench.a"),
    };
    assert.throws(
      () => compileAmuBatch(["bench/a.kotoba", "bench/b.kotoba"], { readSource: (id) => cycleSources[id]! }),
      /Cyclic module require/,
    );
    assert.throws(
      () => compileAmuBatch(["bad.kotoba"], { readSource: () => "(ns bad (:export [main])" }),
      /Unclosed delimiter/,
    );
    assert.throws(
      () => compileAmuBatch(["missing.kotoba"], { readSource: () => "(ns missing (:export [ghost]))\n(defn main [] :i64 0)\n" }),
      /Exported symbol 'ghost' is not defined/,
    );
  });
});
