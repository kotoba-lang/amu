// KOTOBA-238: Deterministic Palantir OSDK Ontology Control for ADR-0410 Scoreboard,
// ADR State Lifecycle (proposed -> accepted -> superseded | rejected, repo:path PK,
// zero renumbering), and L1 Device Acceptance Records (Comet Q / Lab LAN inventory).
//
// Aligned with com-junkawasaki/west-manifest/docs/process-cycle/ontology/owner-gates-policy.mts
// (version 2026-12-16.2: Rules 1, 8, 11, 16) and ADR-0410 (docs/adr/0410-what-99-percent-coverage-means.md).
//
// Pure TypeScript (.mts) module. Zero .sh/.mjs. Proposal/assessment only (OSDK Data != Authority).

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export const ADR0410_OSDK_SCHEMA = "amu.adr0410-osdk-control.v1" as const;
export const ADR0410_SCOREBOARD_SCHEMA = "amu.adr0410-osdk-scoreboard.v1" as const;
export const OWNER_GATES_SCOPE = "codex:I-1-owner-gates" as const;
export const OWNER_GATES_VERSION = "2026-12-16.2" as const;
export const OWNER_GATES_MAX_AGE_MS = 1_800_000 as const; // 30 minutes
export const ADR0410_MAX_EVIDENCE_AGE_DAYS = 30 as const;
export const CANONICAL_ADR0410_REPO = "kotoba-lang/amu" as const;
export const CANONICAL_ADR0410_PATH = "docs/adr/0410-what-99-percent-coverage-means.md" as const;
export const CANONICAL_ADR0410_PRIMARY_KEY =
  `${CANONICAL_ADR0410_REPO}:${CANONICAL_ADR0410_PATH}` as const;

export const OWNED_ORGS: ReadonlySet<string> = new Set([
  "network-awai",
  "kotoba-lang",
  "cloud-itonami",
  "com-junkawasaki",
]);

export const EXCLUDED_REPOS: ReadonlySet<string> = new Set([
  "kotoba-lang/hikari-baito-ludo",
]);

export const OWNED_DEVICE_CLASSES: ReadonlySet<string> = new Set([
  "gad-baremetal-kvm",
  "pc-7735hs-awai-os",
  "registered-android-device",
]);

export const DEVICE_ABIS: ReadonlySet<string> = new Set([
  "arm64-v8a",
  "armeabi-v7a",
  "x86_64",
  "x86",
  "riscv64",
]);

export const TARGET_EXPECTED_ABI: Readonly<Record<string, string>> = {
  "aarch64-android": "arm64-v8a",
  "armv7-android": "armeabi-v7a",
  "x86_64-android": "x86_64",
  "aarch64-ios": "arm64-v8a",
  "aarch64-linux": "arm64-v8a",
  "aarch64-macos": "arm64-v8a",
  "aarch64-windows": "arm64-v8a",
  "x86_64-linux": "x86_64",
  "x86_64-macos": "x86_64",
  "x86_64-windows": "x86_64",
};

/** Physical device is strictly required by ADR-0410 for Android and iOS targets. */
export const PHYSICAL_DEVICE_REQUIRED_TARGETS: ReadonlySet<string> = new Set([
  "aarch64-android",
  "armv7-android",
  "x86_64-android",
  "aarch64-ios",
]);

/** Decision categories an ADR cannot accept autonomously: strictly requiresOwner: true. */
export const ADR_OWNER_RESERVED_TOPICS: ReadonlySet<string> = new Set([
  "real-money-or-settlement",
  "external-contract",
  "dns-or-production-route-cutover",
  "credential-provisioning",
  "third-party-audit",
]);

export type AdrState = "proposed" | "accepted" | "superseded" | "rejected";
export type AdrAction = "propose-adr" | "accept-adr" | "supersede-adr" | "reject-adr";
export type OsdkExecutionMode = "VALIDATE_ONLY" | "VALIDATE_AND_EXECUTE";
export type OwnerGateDecision =
  | "agent-autonomous-execute"
  | "requires-owner-gate"
  | "fail-closed-block";

export const ADR_TRANSITIONS: Readonly<
  Record<AdrAction, { readonly from: AdrState | null; readonly to: AdrState }>
> = {
  "propose-adr": { from: null, to: "proposed" },
  "accept-adr": { from: "proposed", to: "accepted" },
  "reject-adr": { from: "proposed", to: "rejected" },
  "supersede-adr": { from: "accepted", to: "superseded" },
};

/** Declarative Palantir OSDK ObjectTypes & ActionTypes surface for KOTOBA-238. */
export const ADR0410_OSDK_ONTOLOGY = {
  schema: ADR0410_OSDK_SCHEMA,
  scope: OWNER_GATES_SCOPE,
  policyVersion: OWNER_GATES_VERSION,
  linearKey: "KOTOBA-238",
  authority: "assessment-only",
  proposalOnly: true,
  objectTypes: [
    {
      apiName: "ArchitectureDecisionRecord",
      primaryKey: "primaryKey",
      primaryKeyFormat: "repo:path",
      immutableFields: ["primaryKey", "number"],
      states: ["proposed", "accepted", "superseded", "rejected"],
    },
    {
      apiName: "L1DeviceAcceptanceRecord",
      primaryKey: "recordId",
      allowedChannels: ["comet-q", "lab-lan"],
      requiredInventoryIdentity: ["serialSha256", "abi", "imageSha256"],
    },
    {
      apiName: "Adr0410TargetScoreboardReport",
      primaryKey: "digest",
      gateVerdict: false,
      thresholdBasisPoints: 9900,
    },
  ],
  actionTypes: [
    { apiName: "propose-adr", modes: ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] },
    { apiName: "accept-adr", modes: ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] },
    { apiName: "supersede-adr", modes: ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] },
    { apiName: "reject-adr", modes: ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] },
    { apiName: "register-adr-identity", modes: ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] },
    { apiName: "record-l1-device-acceptance", modes: ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] },
    { apiName: "evaluate-adr0410-scoreboard", modes: ["VALIDATE_ONLY", "VALIDATE_AND_EXECUTE"] },
  ],
} as const;

export interface OsdkGateResult<D = Record<string, unknown>> {
  readonly schema: "owner-gate-decision.v1";
  readonly scope: typeof OWNER_GATES_SCOPE;
  readonly version: typeof OWNER_GATES_VERSION;
  readonly rule: "adr-lifecycle" | "adr-identity" | "device-access-channel" | "adr0410-scoreboard";
  readonly linearKeys: readonly string[];
  readonly mode: OsdkExecutionMode;
  readonly decision: OwnerGateDecision;
  readonly requiresOwner: boolean;
  readonly reasons: readonly string[];
  readonly details: D;
  readonly evaluatedAt: string;
  readonly digest: string;
  readonly authority: "assessment-only";
  readonly proposalOnly: true;
}

// ---------------------------------------------------------------------------
// Shared Deterministic Helpers
// ---------------------------------------------------------------------------

const ISO_8601_WITH_TZ =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const ADR_ID_RE = /^ADR-\d{3,10}$/;
const ADR_NUMBER_RE = /^\d{3,10}$/;
const LINEAR_KEY_RE = /^(?:AWAI|KOTOBA|JUN)-\d+$/;
const REGISTRY_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;

export function stableJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(",")}}`;
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function isSha256(v: unknown): v is string {
  return typeof v === "string" && SHA256_HEX.test(v);
}

function checkFreshness(observedAt: unknown, now: Date, field = "observedAt"): string | null {
  if (typeof observedAt !== "string" || !ISO_8601_WITH_TZ.test(observedAt)) {
    return `invalid-${field}: ISO-8601 with timezone required`;
  }
  const parsed = Date.parse(observedAt);
  if (!Number.isFinite(parsed)) return `invalid-${field}: unparseable`;
  const age = now.getTime() - parsed;
  if (age < 0) return `future-${field}`;
  if (age >= OWNER_GATES_MAX_AGE_MS) return `stale-${field}: older than 30m`;
  return null;
}

function checkRepoScope(repo: unknown): string | null {
  if (typeof repo !== "string" || !repo.includes("/")) {
    return "invalid-repo: expected org/repo";
  }
  const [org, name, extra] = repo.split("/");
  if (!org || !name || extra !== undefined) {
    return "invalid-repo: expected org/repo";
  }
  if (!OWNED_ORGS.has(org) || EXCLUDED_REPOS.has(repo) || /mithril|gftd/i.test(repo)) {
    return `out-of-scope-repo: '${repo}' is outside owned orgs`;
  }
  return null;
}

function checkRelativePath(relPath: unknown): string | null {
  if (
    typeof relPath !== "string" ||
    relPath.trim() === "" ||
    relPath.startsWith("/") ||
    relPath.includes("\\") ||
    relPath.split("/").some((seg) => seg === "" || seg === "." || seg === "..")
  ) {
    return "invalid-path: normalized repository-relative path required";
  }
  return null;
}

interface HardGuards {
  readonly secretsLogged?: boolean;
  readonly mutatesPort8788?: boolean;
  readonly touchesGftd?: boolean;
}

function applyHardGuards(g: HardGuards, block: string[]): void {
  if (g.secretsLogged !== false) block.push("ADR-0093: secretsLogged must be explicitly false");
  if (g.mutatesPort8788 !== false) block.push("port-8788: mutatesPort8788 must be explicitly false");
  if (g.touchesGftd === true) block.push("zero *.gftd.* access");
}

function finishResult<D extends Record<string, unknown>>(
  rule: OsdkGateResult["rule"],
  linearKeys: readonly string[],
  mode: OsdkExecutionMode,
  input: unknown,
  block: string[],
  owner: string[],
  ok: string[],
  details: D,
  now: Date,
): OsdkGateResult<D> {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new Error("invalid-osdk-clock");
  }
  if (mode !== "VALIDATE_ONLY" && mode !== "VALIDATE_AND_EXECUTE") {
    block.push(`invalid-execution-mode: '${String(mode)}'`);
  }
  const decision: OwnerGateDecision =
    block.length > 0
      ? "fail-closed-block"
      : owner.length > 0
        ? "requires-owner-gate"
        : "agent-autonomous-execute";
  const reasons =
    decision === "fail-closed-block"
      ? [...block, ...owner]
      : decision === "requires-owner-gate"
        ? [...owner]
        : [...ok];
  const evaluatedAt = now.toISOString();
  const digest = sha256Hex(
    stableJson({
      scope: OWNER_GATES_SCOPE,
      version: OWNER_GATES_VERSION,
      rule,
      mode,
      input,
      decision,
      reasons,
      details,
      evaluatedAt,
    }),
  );
  return {
    schema: "owner-gate-decision.v1",
    scope: OWNER_GATES_SCOPE,
    version: OWNER_GATES_VERSION,
    rule,
    linearKeys,
    mode,
    decision,
    requiresOwner: decision === "requires-owner-gate",
    reasons,
    details,
    evaluatedAt,
    digest,
    authority: "assessment-only",
    proposalOnly: true,
  };
}

// ---------------------------------------------------------------------------
// 1. ADR Identity Registry (Rule 11: repo:path primary key, zero renumbering)
// ---------------------------------------------------------------------------

export interface AdrRegistryEntry {
  readonly repo: string;
  readonly path: string;
  readonly number: string;
  readonly previousNumber?: string;
  readonly duplicateOf?: string;
  readonly contentSha256?: string;
}

export interface AdrRegistryInput extends HardGuards {
  readonly mode?: OsdkExecutionMode;
  readonly entries: readonly AdrRegistryEntry[];
  readonly newAdr?: {
    readonly repo: string;
    readonly path: string;
    readonly requestedNumber?: string;
  };
  readonly observedAt: string;
}

export function adrPrimaryKey(repo: string, relPath: string): string {
  return `${repo}:${relPath}`;
}

export function nextAdrNumber(entries: readonly AdrRegistryEntry[], repo: string): string {
  const nums = entries
    .filter((e) => e.repo === repo && ADR_NUMBER_RE.test(e.number))
    .map((e) => BigInt(e.number));
  const next = nums.reduce((max, n) => (n > max ? n : max), 0n) + 1n;
  return next.toString().padStart(4, "0");
}

export function evaluateAdrRegistry(
  input: AdrRegistryInput,
  now: Date = new Date(),
): OsdkGateResult<{
  readonly entries: number;
  readonly duplicates: readonly string[];
  readonly assignedNumber: string | null;
}> {
  const block: string[] = [];
  const mode: OsdkExecutionMode = input.mode ?? "VALIDATE_ONLY";
  const freshErr = checkFreshness(input.observedAt, now);
  if (freshErr) block.push(freshErr);

  const keys = new Set<string>();
  const byNumber = new Map<string, string[]>();
  const entryMap = new Map<string, AdrRegistryEntry>();

  for (const e of input.entries ?? []) {
    const key = adrPrimaryKey(e.repo, e.path);
    const repoErr = checkRepoScope(e.repo);
    if (repoErr) block.push(`${key}: ${repoErr}`);
    const pathErr = checkRelativePath(e.path);
    if (pathErr) block.push(`${key}: ${pathErr}`);
    if (keys.has(key)) block.push(`${key}: duplicate primary key (repo:path)`);
    keys.add(key);
    entryMap.set(key, e);
    if (!ADR_NUMBER_RE.test(e.number)) {
      block.push(`${key}: invalid ADR number '${e.number}'`);
    }
    if (e.previousNumber !== undefined && e.previousNumber !== e.number) {
      block.push(`${key}: ADR numbers never change (${e.previousNumber} -> ${e.number})`);
    }
    if (e.contentSha256 !== undefined && !isSha256(e.contentSha256)) {
      block.push(`${key}: invalid contentSha256`);
    }
    const groupKey = `${e.repo}#${e.number}`;
    byNumber.set(groupKey, [...(byNumber.get(groupKey) ?? []), key]);
  }

  const duplicates: string[] = [];
  for (const group of byNumber.values()) {
    if (group.length < 2) continue;
    const [first, ...rest] = [...group].sort();
    for (const key of rest) {
      duplicates.push(key);
      const entry = entryMap.get(key)!;
      if (entry.duplicateOf !== first) {
        block.push(`${key}: duplicate ADR number must be marked duplicateOf '${first}'`);
      }
    }
  }
  duplicates.sort();

  for (const e of input.entries ?? []) {
    if (e.duplicateOf !== undefined && !keys.has(e.duplicateOf)) {
      block.push(`${adrPrimaryKey(e.repo, e.path)}: duplicateOf '${e.duplicateOf}' is not a registered key`);
    }
  }

  let assignedNumber: string | null = null;
  if (input.newAdr) {
    const n = input.newAdr;
    const key = adrPrimaryKey(n.repo, n.path);
    const repoErr = checkRepoScope(n.repo);
    if (repoErr) block.push(`new: ${repoErr}`);
    const pathErr = checkRelativePath(n.path);
    if (pathErr) block.push(`new: ${pathErr}`);
    if (keys.has(key)) block.push(`new: ${key} already registered`);
    assignedNumber = nextAdrNumber(input.entries ?? [], n.repo);
    if (n.requestedNumber !== undefined && n.requestedNumber !== assignedNumber) {
      block.push(
        `new: ADR numbers are assigned automatically (${assignedNumber}); requested '${n.requestedNumber}'`,
      );
    }
  }

  applyHardGuards(input, block);
  return finishResult(
    "adr-identity",
    ["KOTOBA-238"],
    mode,
    {
      entryCount: (input.entries ?? []).length,
      entryKeysHash: sha256Hex(stableJson([...keys].sort())),
      newAdr: input.newAdr ?? null,
      observedAt: input.observedAt,
    },
    block,
    [],
    [
      "primary-key:repo:path",
      "numbers-unchanged",
      "duplicates-marked",
      ...(assignedNumber ? [`auto-number:${assignedNumber}`] : []),
    ],
    { entries: keys.size, duplicates, assignedNumber },
    now,
  );
}

/** Scan a real repository's docs/adr directory into canonical repo:path AdrRegistryEntry records. */
export function scanRepoAdrRegistry(
  repoRoot: string,
  repo: string = CANONICAL_ADR0410_REPO,
): AdrRegistryEntry[] {
  const adrDir = path.join(repoRoot, "docs", "adr");
  if (!existsSync(adrDir)) {
    throw new Error(`ADR directory not found: ${adrDir}`);
  }
  const files = readdirSync(adrDir)
    .filter((f) => f.endsWith(".md"))
    .sort();

  const raw: { path: string; number: string; contentSha256: string }[] = [];
  for (const file of files) {
    const m = /^(\d{3,10})-.+\.md$/.exec(file);
    if (!m) continue;
    const relPath = `docs/adr/${file}`;
    const bytes = readFileSync(path.join(adrDir, file));
    raw.push({
      path: relPath,
      number: m[1]!,
      contentSha256: sha256Hex(bytes),
    });
  }

  const firstByNumber = new Map<string, string>();
  const entries: AdrRegistryEntry[] = [];
  for (const item of raw) {
    const key = adrPrimaryKey(repo, item.path);
    const first = firstByNumber.get(item.number);
    if (first === undefined) {
      firstByNumber.set(item.number, key);
      entries.push({
        repo,
        path: item.path,
        number: item.number,
        previousNumber: item.number,
        contentSha256: item.contentSha256,
      });
    } else {
      entries.push({
        repo,
        path: item.path,
        number: item.number,
        previousNumber: item.number,
        duplicateOf: first,
        contentSha256: item.contentSha256,
      });
    }
  }
  return entries;
}

// ---------------------------------------------------------------------------
// 2. L1 Device Acceptance Records (Rules 1, 8, 16)
// ---------------------------------------------------------------------------

export interface DeviceIdentity {
  /** sha256 of device serial (raw serials are strictly forbidden). */
  readonly serialSha256: string;
  readonly abi: string;
  readonly imageSha256: string;
}

export interface DeviceAccessEvidence {
  readonly channel: "comet-q" | "lab-lan";
  readonly onLabLan?: boolean;
  readonly inventory?: DeviceIdentity & {
    readonly inventoryId: string;
    readonly inventoriedAt: string;
  };
  readonly observed?: DeviceIdentity;
  readonly observedAt: string;
}

export interface L1DeviceAcceptanceRecord extends HardGuards {
  readonly mode?: OsdkExecutionMode;
  readonly recordId: string;
  readonly adrId: string;
  readonly adrPrimaryKey: string;
  readonly targetId: string;
  readonly deviceClass: string;
  readonly deviceRegistryId: string;
  readonly deviceDecisionDigest: string;
  readonly deviceDecision: OwnerGateDecision;
  readonly emulation: boolean;
  readonly deviceAccess: DeviceAccessEvidence;
  readonly observedAt: string;
  readonly personalDataRecorded: boolean;
}

function validateDeviceAccess(a: DeviceAccessEvidence | undefined, now: Date): string[] {
  const block: string[] = [];
  if (!a || typeof a !== "object") {
    return ["device access evidence required (Comet Q or inventoried Lab LAN device)"];
  }
  const freshErr = checkFreshness(a.observedAt, now);
  if (freshErr) block.push(freshErr);
  if (a.channel !== "comet-q" && a.channel !== "lab-lan") {
    block.push(`channel '${String(a.channel)}' is neither Comet Q nor Lab LAN`);
  }
  if (a.channel === "lab-lan" && a.onLabLan !== true) {
    block.push("lab-lan: device was not reached on the Lab LAN");
  }
  const inv = a.inventory;
  const obs = a.observed;
  if (!inv || typeof inv.inventoryId !== "string" || !REGISTRY_ID_RE.test(inv.inventoryId)) {
    block.push("device not inventoried (inventoryId missing or invalid)");
  }
  if (
    !inv ||
    typeof inv.inventoriedAt !== "string" ||
    !ISO_8601_WITH_TZ.test(inv.inventoriedAt) ||
    !Number.isFinite(Date.parse(inv.inventoriedAt)) ||
    Date.parse(inv.inventoriedAt) > now.getTime()
  ) {
    block.push("inventory timestamp invalid");
  }
  const serialOk =
    isSha256(inv?.serialSha256) &&
    isSha256(obs?.serialSha256) &&
    inv.serialSha256 === obs.serialSha256;
  if (!serialOk) block.push("serial not confirmed by the inventory (sha256 match required)");

  const abiOk =
    typeof inv?.abi === "string" &&
    DEVICE_ABIS.has(inv.abi) &&
    typeof obs?.abi === "string" &&
    inv.abi === obs.abi;
  if (!abiOk) block.push("ABI not confirmed by the inventory");

  const imageOk =
    isSha256(inv?.imageSha256) &&
    isSha256(obs?.imageSha256) &&
    inv.imageSha256 === obs.imageSha256;
  if (!imageOk) block.push("image hash not confirmed by the inventory (sha256 match required)");

  return block;
}

export function evaluateL1DeviceAcceptanceRecord(
  record: L1DeviceAcceptanceRecord,
  now: Date = new Date(),
): OsdkGateResult<{
  readonly kind: "l1-device-record";
  readonly recordId: string;
  readonly adrId: string;
  readonly adrPrimaryKey: string;
  readonly targetId: string;
  readonly channel: string | null;
  readonly abi: string | null;
}> {
  const block: string[] = [];
  const mode: OsdkExecutionMode = record.mode ?? "VALIDATE_ONLY";
  const freshErr = checkFreshness(record.observedAt, now);
  if (freshErr) block.push(freshErr);

  if (typeof record.recordId !== "string" || !REGISTRY_ID_RE.test(record.recordId)) {
    block.push("invalid recordId");
  }
  if (!ADR_ID_RE.test(record.adrId)) block.push("invalid adrId (ADR-<digits>)");

  const colonIdx = typeof record.adrPrimaryKey === "string" ? record.adrPrimaryKey.indexOf(":") : -1;
  if (colonIdx <= 0) {
    block.push("invalid adrPrimaryKey: expected repo:path");
  } else {
    const repo = record.adrPrimaryKey.slice(0, colonIdx);
    const relPath = record.adrPrimaryKey.slice(colonIdx + 1);
    const repoErr = checkRepoScope(repo);
    if (repoErr) block.push(repoErr);
    const pathErr = checkRelativePath(relPath);
    if (pathErr) block.push(pathErr);
  }

  const expectedAbi = TARGET_EXPECTED_ABI[record.targetId];
  if (!expectedAbi) {
    block.push(`unknown targetId '${String(record.targetId)}'`);
  }
  if (!OWNED_DEVICE_CLASSES.has(record.deviceClass)) {
    block.push(`unknown deviceClass '${String(record.deviceClass)}'`);
  }
  if (typeof record.deviceRegistryId !== "string" || !REGISTRY_ID_RE.test(record.deviceRegistryId)) {
    block.push("invalid deviceRegistryId");
  }
  if (!isSha256(record.deviceDecisionDigest)) {
    block.push("deviceDecisionDigest sha256 required");
  }
  if (record.deviceDecision !== "agent-autonomous-execute") {
    block.push(`device verification decision is '${String(record.deviceDecision)}', not approved`);
  }
  if (record.emulation !== false) {
    block.push("ADR-0410: emulation/simulator evidence never counts as L1 device acceptance");
  }
  if (record.personalDataRecorded !== false) {
    block.push("personal/screen/transcript data must not be recorded");
  }

  const accessErrors = validateDeviceAccess(record.deviceAccess, now);
  block.push(...accessErrors.map((e) => `device-access: ${e}`));

  if (
    expectedAbi &&
    record.deviceAccess?.observed?.abi &&
    record.deviceAccess.observed.abi !== expectedAbi
  ) {
    block.push(
      `target-abi-mismatch: target '${record.targetId}' requires ABI '${expectedAbi}', got '${record.deviceAccess.observed.abi}'`,
    );
  }

  applyHardGuards(record, block);

  return finishResult(
    "device-access-channel",
    ["KOTOBA-238", "KOTOBA-296", "KOTOBA-1036"],
    mode,
    record,
    block,
    [],
    [
      "KOTOBA-238:l1-device-record-valid",
      `channel:${record.deviceAccess?.channel ?? "unknown"}`,
      "serial+abi+image-hash-confirmed-by-inventory",
    ],
    {
      kind: "l1-device-record",
      recordId: record.recordId,
      adrId: record.adrId,
      adrPrimaryKey: record.adrPrimaryKey,
      targetId: record.targetId,
      channel: record.deviceAccess?.channel ?? null,
      abi: record.deviceAccess?.observed?.abi ?? null,
    },
    now,
  );
}

// ---------------------------------------------------------------------------
// 3. ADR Lifecycle State Machine (Rule 8 + Rule 11)
// ---------------------------------------------------------------------------

export interface AdrLifecycleRecord {
  readonly adrId: string;
  readonly repo: string;
  readonly path: string;
  readonly number: string;
  readonly previousNumber?: string;
  readonly state: AdrState | null;
  readonly contentSha256: string;
  readonly linearKey: string;
  readonly topics: readonly string[];
  readonly requiresL1DeviceEvidence: boolean;
}

export interface AdrTransitionInput extends HardGuards {
  readonly mode?: OsdkExecutionMode;
  readonly action: AdrAction;
  readonly adr: AdrLifecycleRecord;
  readonly l1Records?: readonly L1DeviceAcceptanceRecord[];
  readonly unresolvedRuleConflicts?: number;
  readonly supersededBy?: {
    readonly adrId: string;
    readonly primaryKey: string;
    readonly state: AdrState | null;
  };
  readonly observedAt: string;
}

export function evaluateAdrTransition(
  input: AdrTransitionInput,
  now: Date = new Date(),
): OsdkGateResult<{
  readonly action: AdrAction;
  readonly adrId: string;
  readonly primaryKey: string;
  readonly previousState: AdrState | null;
  readonly nextState: AdrState | null;
  readonly verifiedL1RecordCount: number;
}> {
  const block: string[] = [];
  const owner: string[] = [];
  const mode: OsdkExecutionMode = input.mode ?? "VALIDATE_ONLY";
  const freshErr = checkFreshness(input.observedAt, now);
  if (freshErr) block.push(freshErr);

  const a = input.adr;
  const primaryKey = adrPrimaryKey(a.repo, a.path);
  const transition = ADR_TRANSITIONS[input.action];

  if (!transition) {
    block.push(`unknown ADR action '${String(input.action)}'`);
  } else if (a.state !== transition.from) {
    block.push(
      `illegal transition: ${input.action} requires state '${transition.from ?? "<none>"}', got '${a.state ?? "<none>"}'`,
    );
  }

  if (!ADR_ID_RE.test(a.adrId)) block.push("invalid adrId (ADR-<digits>)");
  if (!ADR_NUMBER_RE.test(a.number)) block.push("invalid ADR number");
  if (a.previousNumber !== undefined && a.previousNumber !== a.number) {
    block.push(`ADR numbers never change (${a.previousNumber} -> ${a.number})`);
  }
  const repoErr = checkRepoScope(a.repo);
  if (repoErr) block.push(repoErr);
  const pathErr = checkRelativePath(a.path);
  if (pathErr) block.push(pathErr);
  if (!isSha256(a.contentSha256)) block.push("ADR content sha256 required");
  if (!LINEAR_KEY_RE.test(a.linearKey)) {
    block.push("Kotoba Labs Linear key (AWAI/KOTOBA/JUN-<digits>) required");
  }

  let verifiedL1RecordCount = 0;

  if (input.action === "accept-adr") {
    if (input.unresolvedRuleConflicts !== 0) {
      block.push("unresolved rule conflicts must be exactly 0");
    }
    if (a.requiresL1DeviceEvidence) {
      const matching = (input.l1Records ?? []).filter(
        (rec) => rec.adrId === a.adrId && rec.adrPrimaryKey === primaryKey,
      );
      if (matching.length === 0) {
        block.push("L1 device evidence required but no matching record for this ADR");
      }
      for (const rec of matching) {
        const res = evaluateL1DeviceAcceptanceRecord(rec, now);
        if (res.decision !== "agent-autonomous-execute") {
          block.push(...res.reasons.map((r) => `l1:${rec.recordId}: ${r}`));
        } else {
          verifiedL1RecordCount += 1;
        }
      }
    }
    for (const topic of a.topics ?? []) {
      if (ADR_OWNER_RESERVED_TOPICS.has(topic)) {
        owner.push(`ADR topic '${topic}' is owner-reserved (requiresOwner: true)`);
      }
    }
  }

  if (input.action === "supersede-adr") {
    const s = input.supersededBy;
    if (!s || !ADR_ID_RE.test(s.adrId) || s.adrId === a.adrId) {
      block.push("supersede: a different successor ADR id is required");
    } else if (!s.primaryKey || s.primaryKey === primaryKey || !s.primaryKey.includes(":")) {
      block.push("supersede: a different successor repo:path primaryKey is required");
    } else if (s.state !== "accepted") {
      block.push(`supersede: successor '${s.adrId}' must be accepted`);
    }
  }

  applyHardGuards(input, block);
  const nextState =
    block.length === 0 && owner.length === 0 ? (transition?.to ?? null) : a.state;

  return finishResult(
    "adr-lifecycle",
    ["KOTOBA-238"],
    mode,
    input,
    block,
    owner,
    [
      "KOTOBA-238:ontology-controlled",
      `primary-key:${primaryKey}`,
      `transition:${transition?.from ?? "<none>"}->${transition?.to ?? "?"}`,
    ],
    {
      action: input.action,
      adrId: a.adrId,
      primaryKey,
      previousState: a.state,
      nextState,
      verifiedL1RecordCount,
    },
    now,
  );
}

// ---------------------------------------------------------------------------
// 4. ADR-0410 Target Coverage Scoreboard Evaluator (Ontology + Snapshot)
// ---------------------------------------------------------------------------

interface CoverageReceiptSpec {
  readonly path: string;
  readonly status?: string;
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly identicalGenerations?: boolean;
}

interface CoverageCellSpec {
  readonly prohibited?: string;
  readonly missing?: string;
  readonly receipts?: readonly CoverageReceiptSpec[];
}

interface CoverageSliceSpec {
  readonly shareBasisPoints: number;
  readonly targets: readonly string[];
  readonly isaSplitBasisPoints?: Readonly<Record<string, number>>;
}

export interface Adr0410CoverageTable {
  readonly schema: string;
  readonly decision: string;
  readonly thresholdBasisPoints: number;
  readonly coverageLevel: "L1" | "L2" | "L3";
  readonly maxEvidenceAgeDays: number;
  readonly denominator: {
    readonly source: string;
    readonly period: string;
    readonly retrieved: string;
    readonly slices: Readonly<Record<string, CoverageSliceSpec>>;
  };
  readonly developmentHosts: readonly string[];
  readonly caveatFields: readonly string[];
  readonly targets: Readonly<
    Record<
      string,
      {
        readonly host: readonly string[];
        readonly cells: Readonly<Record<"L1" | "L2" | "L3", CoverageCellSpec>>;
      }
    >
  >;
}

interface SnapshotProvenance {
  readonly schema: string;
  readonly repository: string;
  readonly runs: Readonly<
    Record<string, { readonly headSha: string; readonly conclusion: string; readonly createdAt: string }>
  >;
  readonly receipts: Readonly<Record<string, string>>;
}

export interface Adr0410ScoreboardInput extends HardGuards {
  readonly mode?: OsdkExecutionMode;
  readonly table: Adr0410CoverageTable;
  readonly snapshotDir: string;
  readonly asOfDate: string; // YYYY-MM-DD
  readonly l1DeviceRecords?: readonly L1DeviceAcceptanceRecord[];
  readonly observedAt: string;
}

export interface Adr0410SliceSummary {
  readonly shareBasisPoints: number;
  readonly isaSplitMeasured: boolean;
  readonly passing: readonly string[];
  readonly lowerBasisPoints: number;
  readonly upperBasisPoints: number;
}

export interface Adr0410ScoreboardDetails {
  readonly schema: typeof ADR0410_SCOREBOARD_SCHEMA;
  readonly gateVerdict: false;
  readonly adrPrimaryKey: typeof CANONICAL_ADR0410_PRIMARY_KEY;
  readonly asOf: string;
  readonly head: string | null;
  readonly coverageLevel: string;
  readonly denominatorBasisPoints: number;
  readonly thresholdBasisPoints: number;
  readonly lowerBasisPoints: number;
  readonly upperBasisPoints: number;
  readonly meetsThreshold: boolean;
  readonly slices: Readonly<Record<string, Adr0410SliceSummary>>;
  readonly targetL1States: Readonly<Record<string, "pass" | "fail" | "missing" | "prohibited">>;
  readonly verifiedL1DeviceRecordIds: readonly string[];
  readonly rejectedL1DeviceRecordIds: readonly string[];
}

function safeReceiptPath(receiptsRoot: string, relPath: string): string | null {
  if (checkRelativePath(relPath) !== null) return null;
  const resolvedRoot = path.resolve(receiptsRoot);
  const resolved = path.resolve(receiptsRoot, relPath);
  if (resolved === resolvedRoot || !resolved.startsWith(`${resolvedRoot}${path.sep}`)) {
    return null;
  }
  return resolved;
}

function validateTableSchema(table: Adr0410CoverageTable, block: string[]): void {
  if (table.schema !== "amu.target-coverage-table.v1") {
    block.push(`unknown table schema '${String(table.schema)}'`);
    return;
  }
  const slices = table.denominator?.slices ?? {};
  let totalBp = 0;
  const seenTargets = new Set<string>();
  for (const [sliceName, slice] of Object.entries(slices)) {
    totalBp += slice.shareBasisPoints;
    for (const t of slice.targets) {
      if (seenTargets.has(t)) block.push(`target '${t}' listed in multiple slices`);
      seenTargets.add(t);
      if (!table.targets[t]) block.push(`target '${t}' has no row in table.targets`);
    }
    if (slice.isaSplitBasisPoints !== undefined) {
      const splitKeys = Object.keys(slice.isaSplitBasisPoints).sort();
      const targetKeys = [...slice.targets].sort();
      const splitSum = Object.values(slice.isaSplitBasisPoints).reduce((a, b) => a + b, 0);
      if (stableJson(splitKeys) !== stableJson(targetKeys) || splitSum !== 10_000) {
        block.push(`slice '${sliceName}': measured ISA split must cover its targets and sum to 10000`);
      }
    }
  }
  if (totalBp > 10_000) block.push(`denominator ${totalBp} exceeds 10000 basis points`);
  for (const host of table.developmentHosts ?? []) {
    if (!table.targets[host]) block.push(`developmentHost '${host}' has no row in table.targets`);
  }
}

function evaluateSnapshotL1Cell(
  snapshotDir: string,
  provenance: SnapshotProvenance,
  cell: CoverageCellSpec,
  hostPrefix: readonly string[],
  staleMessage: string | null,
): { readonly state: "pass" | "fail" | "missing" | "prohibited"; readonly problems: string[] } {
  if (cell.prohibited !== undefined) return { state: "prohibited", problems: [] };
  if (!cell.receipts || cell.receipts.length === 0) return { state: "missing", problems: [] };

  const receiptsRoot = path.join(snapshotDir, "receipts");
  const problems: string[] = [];
  let hostSeen = false;

  for (const spec of cell.receipts) {
    const expectedHash = provenance.receipts[spec.path];
    if (!expectedHash) {
      problems.push(`${spec.path}: not in provenance`);
      continue;
    }
    const filePath = safeReceiptPath(receiptsRoot, spec.path);
    if (!filePath || !existsSync(filePath) || !statSync(filePath).isFile()) {
      problems.push(`${spec.path}: missing`);
      continue;
    }
    const bytes = readFileSync(filePath);
    if (sha256Hex(bytes) !== expectedHash) {
      problems.push(`${spec.path}: digest differs from provenance`);
      continue;
    }
    const body = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
    if (spec.status !== undefined && body.status !== spec.status) {
      problems.push(`${spec.path}: status mismatch`);
    }
    for (const [k, want] of Object.entries(spec.fields ?? {})) {
      if (!(k in body) || stableJson(body[k]) !== stableJson(want)) {
        problems.push(`${spec.path}: field '${k}' mismatch`);
      }
    }
    if (body.emulation === true) {
      problems.push(`${spec.path}: ran under emulation`);
    }
    if (spec.identicalGenerations) {
      const gens = Array.isArray(body.generations) ? (body.generations as { sha256?: string }[]) : [];
      const digests = new Set(gens.map((g) => g.sha256).filter(Boolean));
      if (gens.length < 2 || digests.size !== 1) {
        problems.push(`${spec.path}: generations not identical`);
      }
    }
    if (Array.isArray(body.host)) {
      hostSeen = true;
      const seen = body.host.slice(0, hostPrefix.length);
      if (stableJson(seen) !== stableJson(hostPrefix)) {
        problems.push(`${spec.path}: host prefix mismatch`);
      }
    }
  }

  if (problems.length === 0 && !hostSeen) {
    problems.push("no receipt records host");
  }
  if (staleMessage) problems.push(staleMessage);

  return problems.length === 0 ? { state: "pass", problems: [] } : { state: "fail", problems };
}

export function evaluateAdr0410Scoreboard(
  input: Adr0410ScoreboardInput,
  now: Date = new Date(),
): OsdkGateResult<Adr0410ScoreboardDetails> {
  const block: string[] = [];
  const mode: OsdkExecutionMode = input.mode ?? "VALIDATE_ONLY";
  const freshErr = checkFreshness(input.observedAt, now);
  if (freshErr) block.push(freshErr);
  if (!ISO_DATE.test(input.asOfDate)) block.push("invalid asOfDate (expected YYYY-MM-DD)");

  validateTableSchema(input.table, block);

  const provenancePath = path.join(input.snapshotDir, "provenance.json");
  let provenance: SnapshotProvenance | null = null;
  let head: string | null = null;
  let staleMessage: string | null = null;

  if (!existsSync(provenancePath)) {
    block.push(`snapshot provenance missing: ${provenancePath}`);
  } else {
    provenance = JSON.parse(readFileSync(provenancePath, "utf8")) as SnapshotProvenance;
    const runs = provenance.runs ?? {};
    const runKeys = Object.keys(runs).sort();
    if (stableJson(runKeys) !== stableJson(["mac", "selfhost"])) {
      block.push("snapshot requires both selfhost and mac runs");
    }
    const heads = new Set(Object.values(runs).map((r) => r.headSha));
    if (heads.size !== 1) {
      block.push("snapshot runs have different headSha values");
    } else {
      head = [...heads][0] ?? null;
    }
    if (Object.values(runs).some((r) => r.conclusion !== "success")) {
      block.push("snapshot contains a non-success run");
    }
    const oldestDateStr = Object.values(runs)
      .map((r) => String(r.createdAt ?? "").slice(0, 10))
      .sort()[0];
    if (oldestDateStr && ISO_DATE.test(oldestDateStr) && ISO_DATE.test(input.asOfDate)) {
      const ageDays = Math.floor(
        (Date.parse(`${input.asOfDate}T00:00:00Z`) - Date.parse(`${oldestDateStr}T00:00:00Z`)) /
          86_400_000,
      );
      if (ageDays > input.table.maxEvidenceAgeDays) {
        staleMessage = `evidence is ${ageDays} days old (max ${input.table.maxEvidenceAgeDays})`;
      }
    }
  }

  // Evaluate ontology-controlled L1 device acceptance records (fail-closed per record).
  const verifiedL1ByTarget = new Map<string, string[]>();
  const verifiedL1DeviceRecordIds: string[] = [];
  const rejectedL1DeviceRecordIds: string[] = [];

  for (const rec of input.l1DeviceRecords ?? []) {
    const evalRes = evaluateL1DeviceAcceptanceRecord(rec, now);
    if (
      evalRes.decision === "agent-autonomous-execute" &&
      rec.adrPrimaryKey === CANONICAL_ADR0410_PRIMARY_KEY
    ) {
      verifiedL1DeviceRecordIds.push(rec.recordId);
      verifiedL1ByTarget.set(rec.targetId, [
        ...(verifiedL1ByTarget.get(rec.targetId) ?? []),
        rec.recordId,
      ]);
    } else {
      rejectedL1DeviceRecordIds.push(rec.recordId);
    }
  }

  const targetL1States: Record<string, "pass" | "fail" | "missing" | "prohibited"> = {};
  if (provenance && block.length === 0) {
    for (const [targetId, targetSpec] of Object.entries(input.table.targets)) {
      const snapRes = evaluateSnapshotL1Cell(
        input.snapshotDir,
        provenance,
        targetSpec.cells.L1,
        targetSpec.host,
        staleMessage,
      );
      if (snapRes.state === "pass") {
        targetL1States[targetId] = "pass";
      } else if (
        PHYSICAL_DEVICE_REQUIRED_TARGETS.has(targetId) &&
        (verifiedL1ByTarget.get(targetId)?.length ?? 0) > 0
      ) {
        targetL1States[targetId] = "pass";
      } else {
        targetL1States[targetId] = snapRes.state;
      }
    }
  }

  const slices: Record<string, Adr0410SliceSummary> = {};
  let lowerBasisPoints = 0;
  let upperBasisPoints = 0;
  let denominatorBasisPoints = 0;

  for (const [sliceName, sliceSpec] of Object.entries(input.table.denominator?.slices ?? {})) {
    const share = sliceSpec.shareBasisPoints;
    denominatorBasisPoints += share;
    const passing = sliceSpec.targets.filter((t) => targetL1States[t] === "pass");
    const split = sliceSpec.isaSplitBasisPoints;
    let low = 0;
    let high = 0;
    if (!split) {
      low = passing.length === sliceSpec.targets.length ? share : 0;
      high = passing.length > 0 ? share : 0;
    } else {
      const passingWeight = passing.reduce((acc, t) => acc + (split[t] ?? 0), 0);
      const v = Math.floor((share * passingWeight) / 10_000);
      low = v;
      high = v;
    }
    lowerBasisPoints += low;
    upperBasisPoints += high;
    slices[sliceName] = {
      shareBasisPoints: share,
      isaSplitMeasured: split !== undefined,
      passing,
      lowerBasisPoints: low,
      upperBasisPoints: high,
    };
  }

  applyHardGuards(input, block);

  const details: Adr0410ScoreboardDetails = {
    schema: ADR0410_SCOREBOARD_SCHEMA,
    gateVerdict: false,
    adrPrimaryKey: CANONICAL_ADR0410_PRIMARY_KEY,
    asOf: input.asOfDate,
    head,
    coverageLevel: input.table.coverageLevel,
    denominatorBasisPoints,
    thresholdBasisPoints: input.table.thresholdBasisPoints,
    lowerBasisPoints,
    upperBasisPoints,
    meetsThreshold: lowerBasisPoints >= input.table.thresholdBasisPoints,
    slices,
    targetL1States,
    verifiedL1DeviceRecordIds: verifiedL1DeviceRecordIds.sort(),
    rejectedL1DeviceRecordIds: rejectedL1DeviceRecordIds.sort(),
  };

  return finishResult(
    "adr0410-scoreboard",
    ["KOTOBA-238"],
    mode,
    {
      asOfDate: input.asOfDate,
      snapshotDir: path.basename(input.snapshotDir),
      l1RecordIds: (input.l1DeviceRecords ?? []).map((r) => r.recordId).sort(),
      observedAt: input.observedAt,
    },
    block,
    [],
    ["KOTOBA-238:adr0410-scoreboard-evaluated", "gateVerdict:false"],
    details,
    now,
  );
}

// ---------------------------------------------------------------------------
// CLI Self-Check (--check)
// ---------------------------------------------------------------------------

export function runRepoSelfCheck(repoRoot: string, now: Date = new Date()) {
  const observedAt = now.toISOString();
  const entries = scanRepoAdrRegistry(repoRoot, CANONICAL_ADR0410_REPO);
  const adr0410Entry = entries.find((e) => e.path === CANONICAL_ADR0410_PATH);
  if (!adr0410Entry || !adr0410Entry.contentSha256) {
    throw new Error(`Canonical ADR-0410 not found at ${CANONICAL_ADR0410_PATH}`);
  }

  const registryCheck = evaluateAdrRegistry(
    {
      mode: "VALIDATE_ONLY",
      entries,
      newAdr: {
        repo: CANONICAL_ADR0410_REPO,
        path: `docs/adr/${nextAdrNumber(entries, CANONICAL_ADR0410_REPO)}-osdk-probe.md`,
      },
      observedAt,
      secretsLogged: false,
      mutatesPort8788: false,
    },
    now,
  );

  const tablePath = path.join(repoRoot, "docs", "qualification", "target-coverage", "table.json");
  const snapshotsDir = path.join(repoRoot, "docs", "qualification", "target-coverage", "snapshots");
  const table = JSON.parse(readFileSync(tablePath, "utf8")) as Adr0410CoverageTable;
  const latestSnapshot = readdirSync(snapshotsDir).sort().at(-1);
  if (!latestSnapshot) throw new Error("No target-coverage snapshot found");

  const snapshotDir = path.join(snapshotsDir, latestSnapshot);
  const storedReport = JSON.parse(
    readFileSync(path.join(snapshotDir, "report.json"), "utf8"),
  ) as {
    asOf: string;
    lowerBasisPoints: number;
    upperBasisPoints: number;
    denominatorBasisPoints: number;
    meetsThreshold: boolean;
  };

  const scoreboardCheck = evaluateAdr0410Scoreboard(
    {
      mode: "VALIDATE_ONLY",
      table,
      snapshotDir,
      asOfDate: storedReport.asOf,
      observedAt,
      secretsLogged: false,
      mutatesPort8788: false,
    },
    now,
  );

  const matchesStoredSnapshot =
    scoreboardCheck.decision === "agent-autonomous-execute" &&
    scoreboardCheck.details.lowerBasisPoints === storedReport.lowerBasisPoints &&
    scoreboardCheck.details.upperBasisPoints === storedReport.upperBasisPoints &&
    scoreboardCheck.details.denominatorBasisPoints === storedReport.denominatorBasisPoints &&
    scoreboardCheck.details.meetsThreshold === storedReport.meetsThreshold;

  const ok =
    registryCheck.decision === "agent-autonomous-execute" && matchesStoredSnapshot;

  return {
    ok,
    schema: ADR0410_OSDK_SCHEMA,
    adr0410PrimaryKey: CANONICAL_ADR0410_PRIMARY_KEY,
    adr0410Sha256: adr0410Entry.contentSha256,
    adrCount: registryCheck.details.entries,
    duplicateAdrCount: registryCheck.details.duplicates.length,
    nextAutoAdrNumber: registryCheck.details.assignedNumber,
    latestSnapshot,
    scoreboard: {
      lowerBasisPoints: scoreboardCheck.details.lowerBasisPoints,
      upperBasisPoints: scoreboardCheck.details.upperBasisPoints,
      denominatorBasisPoints: scoreboardCheck.details.denominatorBasisPoints,
      thresholdBasisPoints: scoreboardCheck.details.thresholdBasisPoints,
      meetsThreshold: scoreboardCheck.details.meetsThreshold,
      matchesStoredSnapshot,
      gateVerdict: scoreboardCheck.details.gateVerdict,
      digest: scoreboardCheck.digest,
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const result = runRepoSelfCheck(repoRoot);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.ok) process.exit(1);
}
