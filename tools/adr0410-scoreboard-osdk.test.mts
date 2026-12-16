// Positive & negative unit tests for KOTOBA-238 ADR-0410 Scoreboard,
// ADR Lifecycle State Machine (repo:path PK, zero renumbering, owner-reserved topics),
// and L1 Device Acceptance Records (Comet Q / Lab LAN inventory fail-closed guards).

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  ADR0410_OSDK_ONTOLOGY,
  CANONICAL_ADR0410_PATH,
  CANONICAL_ADR0410_PRIMARY_KEY,
  CANONICAL_ADR0410_REPO,
  adrPrimaryKey,
  evaluateAdr0410Scoreboard,
  evaluateAdrRegistry,
  evaluateAdrTransition,
  evaluateL1DeviceAcceptanceRecord,
  nextAdrNumber,
  runRepoSelfCheck,
  scanRepoAdrRegistry,
  sha256Hex,
  type Adr0410CoverageTable,
  type L1DeviceAcceptanceRecord,
} from "./adr0410-scoreboard-osdk.mts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const NOW = new Date("2026-12-16T09:00:00.000Z");
const FRESH_TS = "2026-12-16T08:55:00.000Z";
const STALE_TS = "2026-12-16T08:00:00.000Z";
const FUTURE_TS = "2026-12-16T09:05:00.000Z";

const HASH_A = sha256Hex("kotoba-238-adr-0410-content-a");
const HASH_SERIAL = sha256Hex("android-device-serial-hash-1");
const HASH_IMAGE = sha256Hex("awai-os-android17-image-hash-1");
const HASH_DECISION = sha256Hex("owned-device-verification-receipt-1");

function validL1Record(
  overrides: Partial<L1DeviceAcceptanceRecord> = {},
): L1DeviceAcceptanceRecord {
  return {
    mode: "VALIDATE_ONLY",
    recordId: "l1-android-arm64-01",
    adrId: "ADR-0410",
    adrPrimaryKey: CANONICAL_ADR0410_PRIMARY_KEY,
    targetId: "aarch64-android",
    deviceClass: "registered-android-device",
    deviceRegistryId: "android-reg-01",
    deviceDecisionDigest: HASH_DECISION,
    deviceDecision: "agent-autonomous-execute",
    emulation: false,
    deviceAccess: {
      channel: "comet-q",
      inventory: {
        inventoryId: "inv-android-01",
        inventoriedAt: "2026-12-16T08:00:00.000Z",
        serialSha256: HASH_SERIAL,
        abi: "arm64-v8a",
        imageSha256: HASH_IMAGE,
      },
      observed: {
        serialSha256: HASH_SERIAL,
        abi: "arm64-v8a",
        imageSha256: HASH_IMAGE,
      },
      observedAt: FRESH_TS,
    },
    observedAt: FRESH_TS,
    personalDataRecorded: false,
    secretsLogged: false,
    mutatesPort8788: false,
    ...overrides,
  };
}

describe("KOTOBA-238 ADR-0410 OSDK Ontology Control", () => {
  it("exposes proposal-only OSDK metadata with Data != Authority and repo:path PK", () => {
    assert.equal(ADR0410_OSDK_ONTOLOGY.authority, "assessment-only");
    assert.equal(ADR0410_OSDK_ONTOLOGY.proposalOnly, true);
    assert.equal(ADR0410_OSDK_ONTOLOGY.objectTypes[0].primaryKeyFormat, "repo:path");
    assert.equal(
      adrPrimaryKey(CANONICAL_ADR0410_REPO, CANONICAL_ADR0410_PATH),
      CANONICAL_ADR0410_PRIMARY_KEY,
    );
  });

  it("scans real kotoba-lang/amu docs/adr/ without renumbering, marks duplicates, and auto-numbers next ADR", () => {
    const entries = scanRepoAdrRegistry(REPO_ROOT, CANONICAL_ADR0410_REPO);
    assert.ok(entries.length >= 380, `expected >=380 Markdown ADRs, got ${entries.length}`);
    const adr0410 = entries.find((e) => e.path === CANONICAL_ADR0410_PATH);
    assert.ok(adr0410, "ADR-0410 must exist");
    assert.equal(adr0410.number, "0410");

    const nextNum = nextAdrNumber(entries, CANONICAL_ADR0410_REPO);
    assert.ok(Number(nextNum) >= 413, `expected next ADR >= 0413, got ${nextNum}`);

    const res = evaluateAdrRegistry(
      {
        mode: "VALIDATE_ONLY",
        entries,
        newAdr: {
          repo: CANONICAL_ADR0410_REPO,
          path: `docs/adr/${nextNum}-test-auto-number.md`,
        },
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(res.decision, "agent-autonomous-execute");
    assert.equal(res.requiresOwner, false);
    assert.equal(res.details.assignedNumber, nextNum);
    assert.ok(res.details.duplicates.length > 0, "expected marked duplicate ADRs in repo");
  });

  it("fails closed on ADR renumbering, unmarked duplicates, wrong auto-number, and non-owned org", () => {
    const renumberRes = evaluateAdrRegistry(
      {
        entries: [
          {
            repo: CANONICAL_ADR0410_REPO,
            path: CANONICAL_ADR0410_PATH,
            number: "0999",
            previousNumber: "0410",
          },
        ],
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(renumberRes.decision, "fail-closed-block");
    assert.ok(renumberRes.reasons.some((r) => r.includes("ADR numbers never change")));

    const unmarkedDup = evaluateAdrRegistry(
      {
        entries: [
          { repo: CANONICAL_ADR0410_REPO, path: "docs/adr/0005-a.md", number: "0005" },
          { repo: CANONICAL_ADR0410_REPO, path: "docs/adr/0005-b.md", number: "0005" },
        ],
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(unmarkedDup.decision, "fail-closed-block");
    assert.ok(unmarkedDup.reasons.some((r) => r.includes("duplicate ADR number must be marked")));

    const badNewNum = evaluateAdrRegistry(
      {
        entries: [
          { repo: CANONICAL_ADR0410_REPO, path: CANONICAL_ADR0410_PATH, number: "0410" },
        ],
        newAdr: {
          repo: CANONICAL_ADR0410_REPO,
          path: "docs/adr/0500-manual-jump.md",
          requestedNumber: "0500",
        },
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(badNewNum.decision, "fail-closed-block");
    assert.ok(badNewNum.reasons.some((r) => r.includes("assigned automatically (0411)")));

    const externalOrg = evaluateAdrRegistry(
      {
        entries: [{ repo: "mithril-lang/other", path: "docs/adr/0001-x.md", number: "0001" }],
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(externalOrg.decision, "fail-closed-block");
    assert.ok(externalOrg.reasons.some((r) => r.includes("out-of-scope-repo")));
  });

  it("validates ADR lifecycle transitions proposed -> accepted -> superseded and rejects illegal jumps", () => {
    const baseAdr = {
      adrId: "ADR-0410",
      repo: CANONICAL_ADR0410_REPO,
      path: CANONICAL_ADR0410_PATH,
      number: "0410",
      previousNumber: "0410",
      contentSha256: HASH_A,
      linearKey: "KOTOBA-238",
      topics: ["target-coverage-scoreboard"],
      requiresL1DeviceEvidence: true,
    };

    const propose = evaluateAdrTransition(
      {
        mode: "VALIDATE_AND_EXECUTE",
        action: "propose-adr",
        adr: { ...baseAdr, state: null },
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(propose.decision, "agent-autonomous-execute");
    assert.equal(propose.details.nextState, "proposed");

    const accept = evaluateAdrTransition(
      {
        mode: "VALIDATE_AND_EXECUTE",
        action: "accept-adr",
        adr: { ...baseAdr, state: "proposed" },
        unresolvedRuleConflicts: 0,
        l1Records: [validL1Record()],
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(accept.decision, "agent-autonomous-execute");
    assert.equal(accept.requiresOwner, false);
    assert.equal(accept.details.nextState, "accepted");
    assert.equal(accept.details.verifiedL1RecordCount, 1);

    const supersede = evaluateAdrTransition(
      {
        mode: "VALIDATE_AND_EXECUTE",
        action: "supersede-adr",
        adr: { ...baseAdr, state: "accepted" },
        supersededBy: {
          adrId: "ADR-0413",
          primaryKey: "kotoba-lang/amu:docs/adr/0413-updated-coverage.md",
          state: "accepted",
        },
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(supersede.decision, "agent-autonomous-execute");
    assert.equal(supersede.details.nextState, "superseded");

    const illegalJump = evaluateAdrTransition(
      {
        action: "supersede-adr",
        adr: { ...baseAdr, state: "proposed" },
        supersededBy: {
          adrId: "ADR-0413",
          primaryKey: "kotoba-lang/amu:docs/adr/0413-updated-coverage.md",
          state: "accepted",
        },
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(illegalJump.decision, "fail-closed-block");
    assert.ok(illegalJump.reasons.some((r) => r.includes("illegal transition")));

    const unacceptedSuccessor = evaluateAdrTransition(
      {
        action: "supersede-adr",
        adr: { ...baseAdr, state: "accepted" },
        supersededBy: {
          adrId: "ADR-0413",
          primaryKey: "kotoba-lang/amu:docs/adr/0413-updated-coverage.md",
          state: "proposed",
        },
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(unacceptedSuccessor.decision, "fail-closed-block");
    assert.ok(unacceptedSuccessor.reasons.some((r) => r.includes("must be accepted")));
  });

  it("isolates owner-reserved ADR topics as requiresOwner: true and fails closed on rule conflicts or missing L1 evidence", () => {
    const ownerTopic = evaluateAdrTransition(
      {
        action: "accept-adr",
        adr: {
          adrId: "ADR-0413",
          repo: CANONICAL_ADR0410_REPO,
          path: "docs/adr/0413-prod-dns.md",
          number: "0413",
          state: "proposed",
          contentSha256: HASH_A,
          linearKey: "KOTOBA-238",
          topics: ["dns-or-production-route-cutover"],
          requiresL1DeviceEvidence: false,
        },
        unresolvedRuleConflicts: 0,
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(ownerTopic.decision, "requires-owner-gate");
    assert.equal(ownerTopic.requiresOwner, true);
    assert.equal(ownerTopic.details.nextState, "proposed");

    const missingL1 = evaluateAdrTransition(
      {
        action: "accept-adr",
        adr: {
          adrId: "ADR-0410",
          repo: CANONICAL_ADR0410_REPO,
          path: CANONICAL_ADR0410_PATH,
          number: "0410",
          state: "proposed",
          contentSha256: HASH_A,
          linearKey: "KOTOBA-238",
          topics: ["target-coverage"],
          requiresL1DeviceEvidence: true,
        },
        unresolvedRuleConflicts: 0,
        l1Records: [],
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(missingL1.decision, "fail-closed-block");
    assert.ok(missingL1.reasons.some((r) => r.includes("L1 device evidence required")));

    const ruleConflicts = evaluateAdrTransition(
      {
        action: "accept-adr",
        adr: {
          adrId: "ADR-0410",
          repo: CANONICAL_ADR0410_REPO,
          path: CANONICAL_ADR0410_PATH,
          number: "0410",
          state: "proposed",
          contentSha256: HASH_A,
          linearKey: "KOTOBA-238",
          topics: ["target-coverage"],
          requiresL1DeviceEvidence: false,
        },
        unresolvedRuleConflicts: 2,
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(ruleConflicts.decision, "fail-closed-block");
    assert.ok(ruleConflicts.reasons.some((r) => r.includes("unresolved rule conflicts")));
  });

  it("fails closed L1 device acceptance records on missing/mismatched serial, ABI, imageHash, emulation, channel, or stale timestamps", () => {
    const ok = evaluateL1DeviceAcceptanceRecord(validL1Record(), NOW);
    assert.equal(ok.decision, "agent-autonomous-execute");

    // Raw/mismatched serial
    const badSerial = evaluateL1DeviceAcceptanceRecord(
      validL1Record({
        deviceAccess: {
          ...validL1Record().deviceAccess,
          observed: { serialSha256: "RAW-SERIAL-1234", abi: "arm64-v8a", imageSha256: HASH_IMAGE },
        },
      }),
      NOW,
    );
    assert.equal(badSerial.decision, "fail-closed-block");
    assert.ok(badSerial.reasons.some((r) => r.includes("serial not confirmed")));

    // ABI mismatch vs target
    const badAbi = evaluateL1DeviceAcceptanceRecord(
      validL1Record({
        targetId: "aarch64-android",
        deviceAccess: {
          ...validL1Record().deviceAccess,
          inventory: {
            ...validL1Record().deviceAccess.inventory!,
            abi: "x86_64",
          },
          observed: { serialSha256: HASH_SERIAL, abi: "x86_64", imageSha256: HASH_IMAGE },
        },
      }),
      NOW,
    );
    assert.equal(badAbi.decision, "fail-closed-block");
    assert.ok(badAbi.reasons.some((r) => r.includes("target-abi-mismatch")));

    // Image hash mismatch
    const badImage = evaluateL1DeviceAcceptanceRecord(
      validL1Record({
        deviceAccess: {
          ...validL1Record().deviceAccess,
          observed: {
            serialSha256: HASH_SERIAL,
            abi: "arm64-v8a",
            imageSha256: sha256Hex("tampered-image"),
          },
        },
      }),
      NOW,
    );
    assert.equal(badImage.decision, "fail-closed-block");
    assert.ok(badImage.reasons.some((r) => r.includes("image hash not confirmed")));

    // Emulation rejected
    const emulated = evaluateL1DeviceAcceptanceRecord(validL1Record({ emulation: true }), NOW);
    assert.equal(emulated.decision, "fail-closed-block");
    assert.ok(emulated.reasons.some((r) => r.includes("emulation/simulator")));

    // Lab LAN without onLabLan=true rejected
    const badChannel = evaluateL1DeviceAcceptanceRecord(
      validL1Record({
        deviceAccess: { ...validL1Record().deviceAccess, channel: "lab-lan", onLabLan: false },
      }),
      NOW,
    );
    assert.equal(badChannel.decision, "fail-closed-block");
    assert.ok(badChannel.reasons.some((r) => r.includes("not reached on the Lab LAN")));

    // Stale and future timestamps rejected
    const stale = evaluateL1DeviceAcceptanceRecord(validL1Record({ observedAt: STALE_TS }), NOW);
    assert.equal(stale.decision, "fail-closed-block");
    assert.ok(stale.reasons.some((r) => r.includes("stale-observedAt")));

    const future = evaluateL1DeviceAcceptanceRecord(validL1Record({ observedAt: FUTURE_TS }), NOW);
    assert.equal(future.decision, "fail-closed-block");
    assert.ok(future.reasons.some((r) => r.includes("future-observedAt")));

    // Hard guards: secretsLogged / port 8788 / gftd
    const leaky = evaluateL1DeviceAcceptanceRecord(
      validL1Record({ secretsLogged: true, mutatesPort8788: true, touchesGftd: true }),
      NOW,
    );
    assert.equal(leaky.decision, "fail-closed-block");
    assert.ok(leaky.reasons.some((r) => r.includes("ADR-0093")));
    assert.ok(leaky.reasons.some((r) => r.includes("port-8788")));
    assert.ok(leaky.reasons.some((r) => r.includes("gftd")));
  });

  it("recomputes ADR-0410 scoreboard from real 20261215 snapshot, respects L1 device records, and drops score on missing/tampered evidence", () => {
    const selfCheck = runRepoSelfCheck(REPO_ROOT, NOW);
    assert.equal(selfCheck.ok, true);
    assert.equal(selfCheck.scoreboard.lowerBasisPoints, 215);
    assert.equal(selfCheck.scoreboard.upperBasisPoints, 809);
    assert.equal(selfCheck.scoreboard.denominatorBasisPoints, 9918);
    assert.equal(selfCheck.scoreboard.meetsThreshold, false);
    assert.equal(selfCheck.scoreboard.gateVerdict, false);
    assert.equal(selfCheck.scoreboard.matchesStoredSnapshot, true);

    const tablePath = path.join(REPO_ROOT, "docs/qualification/target-coverage/table.json");
    const table = JSON.parse(readFileSync(tablePath, "utf8")) as Adr0410CoverageTable;
    const snap20261215 = path.join(
      REPO_ROOT,
      "docs/qualification/target-coverage/snapshots/20261215",
    );

    // Adding a valid aarch64-android L1 device record lifts upper bound by 4456 (809 -> 5265)
    // while keeping lower bound at 215 (because armv7-android & x86_64-android remain missing).
    const withAndroidArm64 = evaluateAdr0410Scoreboard(
      {
        table,
        snapshotDir: snap20261215,
        asOfDate: "2026-12-15",
        l1DeviceRecords: [validL1Record()],
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(withAndroidArm64.decision, "agent-autonomous-execute");
    assert.equal(withAndroidArm64.details.lowerBasisPoints, 215);
    assert.equal(withAndroidArm64.details.upperBasisPoints, 5265);
    assert.deepEqual(withAndroidArm64.details.verifiedL1DeviceRecordIds, ["l1-android-arm64-01"]);

    // Negative control 1: tampered L1 device record (bad image hash) is rejected -> score stays 215 / 809.
    const withTamperedL1 = evaluateAdr0410Scoreboard(
      {
        table,
        snapshotDir: snap20261215,
        asOfDate: "2026-12-15",
        l1DeviceRecords: [
          validL1Record({
            recordId: "l1-tampered-01",
            deviceAccess: {
              ...validL1Record().deviceAccess,
              observed: {
                serialSha256: HASH_SERIAL,
                abi: "arm64-v8a",
                imageSha256: sha256Hex("wrong-image"),
              },
            },
          }),
        ],
        observedAt: FRESH_TS,
        secretsLogged: false,
        mutatesPort8788: false,
      },
      NOW,
    );
    assert.equal(withTamperedL1.details.lowerBasisPoints, 215);
    assert.equal(withTamperedL1.details.upperBasisPoints, 809);
    assert.deepEqual(withTamperedL1.details.rejectedL1DeviceRecordIds, ["l1-tampered-01"]);

    // Negative control 2: deleting a Linux L1 receipt in a temp copy drops lower bound from 215 to 0.
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "adr0410-neg-"));
    try {
      cpSync(snap20261215, tmpDir, { recursive: true });
      unlinkSync(path.join(tmpDir, "receipts/x86_64-native-receipt/x86/x86_64-native.json"));
      const damaged = evaluateAdr0410Scoreboard(
        {
          table,
          snapshotDir: tmpDir,
          asOfDate: "2026-12-15",
          observedAt: FRESH_TS,
          secretsLogged: false,
          mutatesPort8788: false,
        },
        NOW,
      );
      assert.equal(damaged.details.lowerBasisPoints, 0);
      assert.equal(damaged.details.targetL1States["x86_64-linux"], "fail");

      // Negative control 3: mutating receipt bytes causes digest mismatch -> fail.
      cpSync(snap20261215, tmpDir, { recursive: true });
      const targetReceipt = path.join(tmpDir, "receipts/bootstrap-arm64/selfhost-bootstrap.json");
      writeFileSync(targetReceipt, `${readFileSync(targetReceipt, "utf8")} `);
      const tampered = evaluateAdr0410Scoreboard(
        {
          table,
          snapshotDir: tmpDir,
          asOfDate: "2026-12-15",
          observedAt: FRESH_TS,
          secretsLogged: false,
          mutatesPort8788: false,
        },
        NOW,
      );
      assert.equal(tampered.details.lowerBasisPoints, 0);
      assert.equal(tampered.details.targetL1States["aarch64-linux"], "fail");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
