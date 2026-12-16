import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_MANIFEST_PATH,
  DEFAULT_RECEIPT_PATH,
  DEFAULT_SUITE_DIR,
  LEGACY_WAVE2_RECEIPT_PATH,
  MIN_REQUIRED_ITERATIONS,
  MIN_REQUIRED_KERNELS,
  assertExactParity,
  computeGeometricMean,
  computeTimingStats,
  computeWeightedGeometricMean,
  loadAndValidateManifest,
  parseCliArgs,
  parseStructuredReportStdout,
  runDryRun,
  sha256File,
  validateTimingSamples,
} from "./run-release-cli-embench.mts";
import type {
  DualIsaEmbenchReceipt,
  EmbenchReceipt,
  IsaRunRecord,
} from "./run-release-cli-embench.mts";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const HARNESS_PATH = resolve(SCRIPT_DIR, "run-release-cli-embench.mts");

describe("release-cli Embench manifest validation", () => {
  it("loads the checked-in manifest with 19 valid Kotoba/C kernel pairs", () => {
    const manifest = loadAndValidateManifest(DEFAULT_MANIFEST_PATH, DEFAULT_SUITE_DIR);
    assert.equal(manifest.kernels.length, 19);
    assert.ok(manifest.kernels.length >= MIN_REQUIRED_KERNELS);
    const ids = new Set(manifest.kernels.map((k) => k.id));
    assert.equal(ids.size, manifest.kernels.length);
    for (const k of manifest.kernels) {
      assert.match(k.kotobaFile, /\.kotoba$/);
      assert.match(k.cFile, /\.c$/);
      assert.ok(k.expectedOutput.length > 0);
    }
  });

  it("refuses a manifest with fewer than 14 kernels", () => {
    const tmp = mkdtempSync(join(tmpdir(), "emb-test-"));
    try {
      const badPath = join(tmp, "manifest.json");
      writeFileSync(
        badPath,
        JSON.stringify({
          schemaVersion: "amu.release-cli-embench.manifest.v2",
          honestyNotice: "test",
          kernels: [],
        }),
      );
      assert.throws(() => loadAndValidateManifest(badPath, tmp), /at least 14 kernels/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("refuses a manifest referencing a missing source file", () => {
    const tmp = mkdtempSync(join(tmpdir(), "emb-test-"));
    try {
      const badPath = join(tmp, "manifest.json");
      const kernels = Array.from({ length: MIN_REQUIRED_KERNELS }, (_, i) => ({
        id: `k${i}`,
        category: "test",
        embenchAnalog: "test",
        kotobaFile: `k${i}.kotoba`,
        cFile: `k${i}.c`,
        expectedOutput: "1",
        algorithm: "test",
      }));
      writeFileSync(
        badPath,
        JSON.stringify({
          schemaVersion: "amu.release-cli-embench.manifest.v2",
          honestyNotice: "test",
          kernels,
        }),
      );
      assert.throws(() => loadAndValidateManifest(badPath, tmp), /Missing Kotoba kernel source/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("geometric mean and timing statistics", () => {
  it("computes unweighted geometric mean accurately", () => {
    const gm = computeGeometricMean([0.5, 2.0, 4.0, 0.25]);
    assert.ok(Math.abs(gm - 1.0) < 1e-12);
    const gm2 = computeGeometricMean([1.0, 4.0]);
    assert.ok(Math.abs(gm2 - 2.0) < 1e-12);
  });

  it("computes weighted geometric mean accurately", () => {
    const wgm = computeWeightedGeometricMean([1.0, 4.0], [1, 1]);
    assert.ok(Math.abs(wgm - 2.0) < 1e-12);
    const wgmSkew = computeWeightedGeometricMean([1.0, 16.0], [3, 1]);
    assert.ok(Math.abs(wgmSkew - 2.0) < 1e-12);
  });

  it("refuses empty, zero, negative, or non-finite geometric mean inputs", () => {
    assert.throws(() => computeGeometricMean([]), /non-empty/);
    assert.throws(() => computeGeometricMean([1.0, 0]), /must be finite and > 0/);
    assert.throws(() => computeGeometricMean([1.0, -0.5]), /must be finite and > 0/);
    assert.throws(() => computeGeometricMean([Number.NaN]), /must be finite and > 0/);
    assert.throws(() => computeGeometricMean([Number.POSITIVE_INFINITY]), /must be finite and > 0/);
    assert.throws(() => computeWeightedGeometricMean([1.0, 2.0], [1.0]), /length mismatch/);
    assert.throws(() => computeWeightedGeometricMean([1.0], [0]), /Weight at index 0/);
    assert.throws(() => computeWeightedGeometricMean([1.0], [-2]), /Weight at index 0/);
  });

  it("computes min, median, and p95 from >= 5 valid samples", () => {
    const stats = computeTimingStats([12.5, 10.0, 11.0, 15.0, 11.5]);
    assert.equal(stats.minMs, 10.0);
    assert.equal(stats.medianMs, 11.5);
    assert.equal(stats.p95Ms, 15.0);
    assert.equal(stats.samplesMs.length, MIN_REQUIRED_ITERATIONS);
  });

  it("fails closed on < 5 samples or invalid/zero/negative timings", () => {
    assert.throws(() => validateTimingSamples([1, 2, 3, 4]), /at least 5/);
    assert.throws(() => validateTimingSamples([1, 2, 0, 4, 5]), /must be finite and > 0/);
    assert.throws(() => validateTimingSamples([1, 2, -3, 4, 5]), /must be finite and > 0/);
    assert.throws(() => validateTimingSamples([1, 2, Number.NaN, 4, 5]), /must be finite and > 0/);
    assert.throws(
      () => validateTimingSamples([1, 2, Number.POSITIVE_INFINITY, 4, 5]),
      /must be finite and > 0/,
    );
  });
});

describe("fail-closed byte-for-byte stdout parity and Linux structured report parsing", () => {
  it("accepts identical byte buffers matching expectedOutput", () => {
    const res = assertExactParity("crc32", Buffer.from("12345\n"), Buffer.from("12345\n"), "12345");
    assert.equal(res.stdoutValue, "12345");
    assert.equal(res.stdoutSha256.length, 64);
  });

  it("refuses any byte-level stdout mismatch (even trailing whitespace or value diff)", () => {
    assert.throws(
      () => assertExactParity("crc32", Buffer.from("12345\n"), Buffer.from("12346\n")),
      /PARITY_MISMATCH/,
    );
    assert.throws(
      () => assertExactParity("crc32", Buffer.from("12345\n"), Buffer.from("12345 \n")),
      /PARITY_MISMATCH/,
    );
    assert.throws(
      () => assertExactParity("crc32", Buffer.from("12345\n"), Buffer.from("12345\n"), "99999"),
      /EXPECTED_OUTPUT_MISMATCH/,
    );
    assert.throws(
      () => assertExactParity("crc32", Buffer.from("\n"), Buffer.from("\n")),
      /PARITY_EMPTY_OUTPUT/,
    );
  });

  it("parses valid x86_64-linux KEXE_STRUCTURED_REPORT=1 output and fails closed on traps", () => {
    const parsed = parseStructuredReportStdout(
      "crc32",
      Buffer.from(
        "{:status :ok :result -53766558331755655 :fuel {:initial 9007199254740991 :remaining 9007199252686685 :metered false}}\n",
        "utf8",
      ),
    );
    assert.equal(parsed.resultValue, "-53766558331755655");
    assert.equal(parsed.normalizedStdout.toString("utf8"), "-53766558331755655\n");
    assert.equal(parsed.fuelConsumed, 2054306);

    assert.throws(
      () =>
        parseStructuredReportStdout(
          "crc32",
          Buffer.from("{:status :trap :reason :fuel-exhausted}\n", "utf8"),
        ),
      /STRUCTURED_REPORT_INVALID/,
    );
    assert.throws(
      () => parseStructuredReportStdout("crc32", Buffer.from("plain text\n", "utf8")),
      /STRUCTURED_REPORT_INVALID/,
    );
  });
});

describe("CLI argument parsing and offline dry-run execution", () => {
  it("parses --dry-run, --run, --linux-gad, and --dual-isa-gad modes", () => {
    assert.equal(parseCliArgs(["--dry-run"]).mode, "dry-run");
    assert.equal(parseCliArgs(["--run", "--iterations", "7", "--warmup", "2"]).mode, "run");
    const dual = parseCliArgs(["--dual-isa-gad", "--ssh-host", "gad", "--iterations", "7"]);
    assert.equal(dual.mode, "dual-isa-gad");
    assert.equal(dual.sshHost, "gad");
    assert.equal(dual.iterations, 7);
    assert.equal(parseCliArgs(["--linux-gad"]).mode, "linux-gad");
    assert.throws(() => parseCliArgs([]), /Missing mode flag/);
    assert.throws(() => parseCliArgs(["--unknown"]), /Unknown argument/);
  });

  it("runDryRun returns all checks passed without requiring SSH", () => {
    const report = runDryRun();
    assert.equal(report.mode, "dry-run");
    assert.ok(report.kernelCount >= MIN_REQUIRED_KERNELS);
    assert.equal(report.checksPassed.manifestValid, true);
    assert.equal(report.checksPassed.sourcePairsPresent, true);
    assert.equal(report.checksPassed.geoMeanSelfCheck, true);
    assert.equal(report.checksPassed.parityFailClosedSelfCheck, true);
    assert.equal(report.checksPassed.timingFailClosedSelfCheck, true);
    assert.equal(report.checksPassed.structuredReportFailClosedSelfCheck, true);
  });

  it("CLI --dry-run exits 0 and emits valid JSON report", () => {
    const out = execFileSync(process.execPath, [HARNESS_PATH, "--dry-run"], {
      encoding: "utf8",
    });
    const parsed = JSON.parse(out) as { mode: string; kernelCount: number };
    assert.equal(parsed.mode, "dry-run");
    assert.ok(parsed.kernelCount >= MIN_REQUIRED_KERNELS);
  });
});

function assertIsaRunIntegrity(
  run: IsaRunRecord,
  manifest: ReturnType<typeof loadAndValidateManifest>,
): void {
  assert.equal(run.summary.allParityPassed, true);
  assert.equal(run.summary.parityFailures, 0);
  assert.equal(run.kernels.length, manifest.kernels.length);
  assert.ok(run.config.measuredIterations >= MIN_REQUIRED_ITERATIONS);

  for (let i = 0; i < manifest.kernels.length; i++) {
    const spec = manifest.kernels[i];
    const res = run.kernels[i];
    assert.equal(res.id, spec.id);
    assert.equal(res.stdoutExactMatch, true);
    assert.equal(res.stdoutValue, spec.expectedOutput);
    assert.equal(res.amuSourceSha256, sha256File(join(DEFAULT_SUITE_DIR, spec.kotobaFile)));
    assert.equal(res.cSourceSha256, sha256File(join(DEFAULT_SUITE_DIR, spec.cFile)));
    assert.ok(res.amuBinaryBytes > 0 && res.cBinaryBytes > 0);
    validateTimingSamples(res.amu.samplesMs, run.config.measuredIterations);
    validateTimingSamples(res.c.samplesMs, run.config.measuredIterations);
  }

  const expectedUnweighted = computeGeometricMean(
    run.kernels.map((k) => k.amu.medianMs / k.c.medianMs),
  );
  const expectedWeighted = computeWeightedGeometricMean(
    run.kernels.map((k) => k.amu.medianMs / k.c.medianMs),
    run.kernels.map((k) => k.c.medianMs),
  );
  assert.ok(Math.abs(run.summary.unweightedGeoMeanAmuOverC - expectedUnweighted) < 1e-4);
  assert.ok(Math.abs(run.summary.weightedGeoMeanAmuOverC - expectedWeighted) < 1e-4);
}

describe("checked-in Wave 7 dual-ISA release-CLI Embench receipt integrity", () => {
  it("matches schema, ADR-0410 honesty notice, source hashes, dual-ISA parity, and geometric means", () => {
    const receipt = JSON.parse(readFileSync(DEFAULT_RECEIPT_PATH, "utf8")) as DualIsaEmbenchReceipt;
    const manifest = loadAndValidateManifest(DEFAULT_MANIFEST_PATH, DEFAULT_SUITE_DIR);
    assert.equal(receipt.schemaVersion, "amu.release-cli-embench.receipt.v2");
    assert.match(receipt.honestyNotice, /ADR-0410/);
    assert.match(receipt.honestyNotice, /NOT.*M104/);
    assert.equal(receipt.dualIsaSummary.allIsaParityPassed, true);
    assert.equal(receipt.dualIsaSummary.crossIsaStdoutExactMatch, true);

    const armRun = receipt.isaRuns["aarch64-macos"];
    const x86Run = receipt.isaRuns["x86_64-linux"];
    assert.equal(armRun.targetIsa, "aarch64-macos");
    assert.equal(x86Run.targetIsa, "x86_64-linux");

    assertIsaRunIntegrity(armRun, manifest);
    assertIsaRunIntegrity(x86Run, manifest);

    // Cross-ISA stdout identity check across all 19 kernels
    for (let i = 0; i < manifest.kernels.length; i++) {
      assert.equal(armRun.kernels[i].stdoutValue, x86Run.kernels[i].stdoutValue);
      assert.equal(armRun.kernels[i].stdoutSha256, x86Run.kernels[i].stdoutSha256);
    }
  });

  it("keeps the historical Wave 2 7-kernel receipt intact for backward compatibility", () => {
    assert.equal(existsSync(LEGACY_WAVE2_RECEIPT_PATH), true);
    const legacy = JSON.parse(readFileSync(LEGACY_WAVE2_RECEIPT_PATH, "utf8")) as EmbenchReceipt;
    assert.equal(legacy.schemaVersion, "amu.release-cli-embench.receipt.v1");
    assert.equal(legacy.kernels.length, 7);
    assert.equal(legacy.summary.allParityPassed, true);
  });
});
