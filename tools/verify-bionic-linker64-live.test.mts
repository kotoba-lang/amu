// Offline + fail-closed safety-guard tests for tools/verify-bionic-linker64-live.mts
// (KOTOBA-1045 / KOTOBA-1047, Wave 6 Multi-Module Bionic linker64).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  BionicVerifyError,
  REQUIRED_ANDROID_RELEASE,
  REQUIRED_CUTTLEFISH_DEVICE,
  REQUIRED_CUTTLEFISH_SERIAL,
  assertAllowedAdbDevice,
  runBionicLinker64Verification,
  validateProbePayload,
} from "./verify-bionic-linker64-live.mts";
import type {
  BionicMultiModVerificationReceipt,
  MultiModProbeExecutionPayload,
} from "./verify-bionic-linker64-live.mts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

describe("Bionic linker64 multi-module live execution verifier", () => {
  it("runs --mode dry-run cleanly offline with real Amu x86_64 libamu_math.so + libamu_app.so (DT_NEEDED + DT_VERNEED + PT_TLS GD)", () => {
    const receipt = runBionicLinker64Verification({ mode: "dry-run" });
    assert.equal(receipt.schema, "amu.bionic.linker64.multimod.v1");
    assert.equal(receipt.mode, "dry-run");
    assert.equal(receipt.status, "passed");
    assert.equal(receipt.hardwareValidationSignoff, 0);
    assert.equal(receipt.liveExecution, null);

    assert.equal(receipt.modules.math.soname, "libamu_math.so");
    assert.deepEqual(receipt.modules.math.needed, ["libc.so"]);
    assert.equal(receipt.modules.math.hasPtTls, true);
    assert.equal(receipt.modules.math.hasGdTlsRelocs, true);
    assert.deepEqual(receipt.modules.math.verdef, ["AMU_MATH_1.0"]);
    assert.equal(receipt.modules.math.wxViolations, 0);
    assert.equal(receipt.modules.math.textRelocations, 0);
    assert.ok(receipt.modules.math.exports.includes("amu_tls_acc"));
    assert.ok(receipt.modules.math.exports.includes("amu_tls_acc_get"));
    assert.ok(receipt.modules.math.exports.includes("amu_tls_acc_add"));

    assert.equal(receipt.modules.app.soname, "libamu_app.so");
    assert.deepEqual(receipt.modules.app.needed, ["libamu_math.so", "libc.so"]);
    assert.deepEqual(receipt.modules.app.verneed, [
      { library: "libamu_math.so", versions: ["AMU_MATH_1.0"] },
    ]);
    assert.equal(receipt.modules.app.wxViolations, 0);
    assert.equal(receipt.modules.app.textRelocations, 0);
    assert.ok(receipt.modules.app.imports.includes("llabs"));
    assert.ok(receipt.modules.app.imports.includes("math_add1"));

    assert.equal(receipt.offlineGraphResolution.ok, true);
    assert.equal(receipt.offlineGraphResolution.internalBindingCount, 5);
    assert.equal(receipt.offlineGraphResolution.negativeBadVerCode, "EELF_INVALID_VERSIONING");
    assert.equal(receipt.offlineGraphResolution.negativeMissingDepCode, "EELF_INVALID_DYNAMIC");
  });

  it("enforces fail-closed Cuttlefish device identity guard and strictly refuses non-Cuttlefish serials (e.g. MQ physical device)", () => {
    assert.doesNotThrow(() =>
      assertAllowedAdbDevice(
        REQUIRED_CUTTLEFISH_SERIAL,
        REQUIRED_CUTTLEFISH_DEVICE,
        REQUIRED_ANDROID_RELEASE,
      ),
    );

    // Strictly refuse physical MQ device serial!
    assert.throws(
      () =>
        assertAllowedAdbDevice(
          "adb-LXYMQR720265220-abc._adb-tls-connect._tcp",
          "lineage_Generic_x86_64_awai_ab",
          "17",
        ),
      (err: unknown) => err instanceof BionicVerifyError && err.code === "EBIONIC_FORBIDDEN_DEVICE",
    );

    // Refuse wrong device even on 127.0.0.1:6520
    assert.throws(
      () => assertAllowedAdbDevice(REQUIRED_CUTTLEFISH_SERIAL, "lineage_Generic_x86_64_awai_ab", "17"),
      (err: unknown) => err instanceof BionicVerifyError && err.code === "EBIONIC_FORBIDDEN_DEVICE",
    );

    // Refuse wrong Android release
    assert.throws(
      () => assertAllowedAdbDevice(REQUIRED_CUTTLEFISH_SERIAL, REQUIRED_CUTTLEFISH_DEVICE, "16"),
      (err: unknown) => err instanceof BionicVerifyError && err.code === "EBIONIC_FORBIDDEN_DEVICE",
    );

    // Refuse forbidden serial in live mode BEFORE issuing any ssh/adb command
    assert.throws(
      () =>
        runBionicLinker64Verification({
          mode: "live-gad-cuttlefish",
          adbSerial: "adb-LXYMQR720265220-forbidden",
        }),
      (err: unknown) => err instanceof BionicVerifyError && err.code === "EBIONIC_FORBIDDEN_DEVICE",
    );
  });

  it("validates multi-module probe payload fail-closed on cross-DSO mismatch, TLS thread leak, RWX violation, or unrejected negative control", () => {
    const good: MultiModProbeExecutionPayload = {
      ok: true,
      dlerror: null,
      app_compute_13_3: 42,
      app_abs_diff_100_1437: 1337,
      app_bump_shared_17: 17,
      app_bump_shared_25: 42,
      tls: {
        mainInit: 100,
        mainBump1: 107,
        mainBump2: 112,
        threadAInit: 100,
        threadABump1: 1100,
        threadABump2: 1123,
        threadBInit: 100,
        threadBBump1: 50,
        threadBBump2: 42,
        mainAfterJoin: 112,
      },
      maps: {
        app: { segments: 4, hasRo: true, hasRx: true, hasRw: true, rwxViolations: 0 },
        math: { segments: 4, hasRo: true, hasRx: true, hasRw: true, rwxViolations: 0 },
        linker64Mapped: true,
      },
      dlcloseRc: 0,
      negativeControls: {
        badVersionRejected: true,
        badVersionDlerror: "dlopen failed: version not found",
        missingDepRejected: true,
        missingDepDlerror: "dlopen failed: library not found",
      },
    };
    assert.doesNotThrow(() => validateProbePayload(good));

    assert.throws(
      () => validateProbePayload({ ...good, app_compute_13_3: 41 }),
      (err: unknown) => err instanceof BionicVerifyError && err.code === "EBIONIC_PROBE_ASSERTION_FAILED",
    );
    assert.throws(
      () => validateProbePayload({ ...good, tls: { ...good.tls, mainAfterJoin: 1123 } }),
      (err: unknown) => err instanceof BionicVerifyError && err.code === "EBIONIC_PROBE_ASSERTION_FAILED",
    );
    assert.throws(
      () =>
        validateProbePayload({
          ...good,
          maps: { ...good.maps, math: { ...good.maps.math, rwxViolations: 1 } },
        }),
      (err: unknown) => err instanceof BionicVerifyError && err.code === "EBIONIC_PROBE_ASSERTION_FAILED",
    );
    assert.throws(
      () =>
        validateProbePayload({
          ...good,
          negativeControls: { ...good.negativeControls, badVersionRejected: false },
        }),
      (err: unknown) => err instanceof BionicVerifyError && err.code === "EBIONIC_PROBE_ASSERTION_FAILED",
    );
    assert.throws(
      () => validateProbePayload({ ...good, dlerror: "cannot locate symbol" }),
      (err: unknown) => err instanceof BionicVerifyError && err.code === "EBIONIC_PROBE_ASSERTION_FAILED",
    );
  });

  it("supports standalone CLI --mode dry-run --write-evidence", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "amu-bionic-cli-"));
    try {
      const evidencePath = path.join(dir, "dry-run-multimod-receipt.json");
      const stdout = execFileSync(
        process.execPath,
        [
          path.join(REPO_ROOT, "tools/verify-bionic-linker64-live.mts"),
          "--mode",
          "dry-run",
          "--write-evidence",
          evidencePath,
        ],
        { encoding: "utf8" },
      );
      const parsed = JSON.parse(stdout) as BionicMultiModVerificationReceipt;
      const onDisk = JSON.parse(readFileSync(evidencePath, "utf8")) as BionicMultiModVerificationReceipt;
      assert.equal(parsed.status, "passed");
      assert.equal(onDisk.modules.app.etDynSha256, parsed.modules.app.etDynSha256);
      assert.equal(onDisk.modules.math.etDynSha256, parsed.modules.math.etDynSha256);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
