// Offline + fail-closed safety-guard tests for tools/verify-bionic-linker64-live.mts
// (KOTOBA-1045 / KOTOBA-1047, Wave 5B).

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
import type { BionicLiveVerificationReceipt, ProbeExecutionPayload } from "./verify-bionic-linker64-live.mts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

describe("Bionic linker64 live execution verifier", () => {
  it("runs --mode dry-run cleanly offline with real Amu x86_64 ET_REL -> ET_DYN .so (PT_TLS + Versioning + DWARF + .eh_frame)", () => {
    const receipt = runBionicLinker64Verification({ mode: "dry-run" });
    assert.equal(receipt.schema, "amu.bionic.linker64.live.v1");
    assert.equal(receipt.mode, "dry-run");
    assert.equal(receipt.status, "passed");
    assert.equal(receipt.liveExecution, null);
    assert.equal(receipt.artifacts.etDynSoname, "libamu_x64_bionic.so");
    assert.equal(receipt.artifacts.wxViolations, 0);
    assert.equal(receipt.artifacts.textRelocations, 0);
    assert.equal(receipt.artifacts.hasPtTls, true);
    assert.equal(receipt.artifacts.hasSymbolVersioning, true);
    assert.equal(receipt.artifacts.hasEhFrame, true);
    assert.equal(receipt.artifacts.hasDwarfV4, true);
    assert.deepEqual(receipt.artifacts.exports, [
      "add1",
      "amu_ticks",
      "amu_tls_magic",
      "bionic_abs",
      "bump_ticks",
      "mul2",
      "sum6",
    ]);
    assert.deepEqual(receipt.artifacts.imports, ["llabs"]);
  });

  it("enforces fail-closed Cuttlefish device identity guard and strictly refuses non-Cuttlefish serials (e.g. MQ physical device)", () => {
    // Allowed exact triad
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

  it("validates probe execution payload fail-closed on symbol mismatch, dlerror, or RWX /proc/self/maps violation", () => {
    const good: ProbeExecutionPayload = {
      ok: true,
      dlerror: null,
      add1_41: 42,
      mul2_6_7: 42,
      sum6_1_to_6: 21,
      bump_ticks_10: 10,
      bump_ticks_32: 42,
      amu_ticks: 42,
      bionic_abs_neg1337: 1337,
      maps: {
        soSegments: 3,
        hasRo: true,
        hasRx: true,
        hasRw: true,
        rwxViolations: 0,
        linker64Mapped: true,
      },
      dlcloseRc: 0,
    };
    assert.doesNotThrow(() => validateProbePayload(good));

    assert.throws(
      () => validateProbePayload({ ...good, add1_41: 41 }),
      (err: unknown) => err instanceof BionicVerifyError && err.code === "EBIONIC_PROBE_ASSERTION_FAILED",
    );
    assert.throws(
      () => validateProbePayload({ ...good, bionic_abs_neg1337: -1337 }),
      (err: unknown) => err instanceof BionicVerifyError && err.code === "EBIONIC_PROBE_ASSERTION_FAILED",
    );
    assert.throws(
      () => validateProbePayload({ ...good, maps: { ...good.maps, rwxViolations: 1 } }),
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
      const evidencePath = path.join(dir, "dry-run-receipt.json");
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
      const parsed = JSON.parse(stdout) as BionicLiveVerificationReceipt;
      const onDisk = JSON.parse(readFileSync(evidencePath, "utf8")) as BionicLiveVerificationReceipt;
      assert.equal(parsed.status, "passed");
      assert.equal(onDisk.artifacts.etDynSha256, parsed.artifacts.etDynSha256);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
