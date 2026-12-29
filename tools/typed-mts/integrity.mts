// KOTOBA-1034 Slice S-B / KOTOBA-1105 (S5): generated .mts integrity
// verification manifest and host_revalidation.cljk-compatible admission gate.
//
// The lowering records, beside the generated .mts, a sidecar receipt manifest:
//   - sourceBlockCid: address of the source form (never a Definition CID)
//   - definitionCid: checked typed KIR identity, payload-v2. This lowering
//     does not compute it and never claims the .mts hash is one; the field
//     carries the caller-supplied value or null (unknown, not guessed).
//   - generatedSha256: SHA-256 of the emitted .mts bytes.
//   - sourceMapSha256: SHA-256 of the emitted .mts.map bytes.
//   - profile: "typed-mts" | "restricted-mts".
//   - declaredSpecifiers: exact sorted import specifiers declared by the module.
//   - exactImportsDigest: SHA-256 over canonical { declared, emitted } imports.
//   - declaredCapabilities: optional sorted capability keywords declared by module.
//   - manifestSha256: SHA-256 over the canonical receipt manifest core.
//
// verifyGeneratedArtifact and admitGeneratedArtifact fail closed on any missing,
// malformed, tampered, CID-mismatched, import-mismatched, ambient-forbidden, or
// non-owned write artifact before admission/execution. Refusal envelopes mirror
// kotoba-lang/kotoba src/kotoba/host_revalidation.cljk (:capability/refused).

import { createHash } from "node:crypto";
import { checkRestrictedMts, scanImports, type RestrictedViolation } from "./restricted.mts";

export const KOTOBA_REVALIDATION_ISSUE = "KOTOBA-1034" as const;
export const HOST_REVALIDATION_AXES = [
  "target",
  "operation",
  "quota",
  "deadline",
  "revocation",
  "receipt",
] as const;
export const CAPABILITY_REFUSED_TRAP = ":capability/refused" as const;
export const ENVIRONMENTAL_OUTCOMES = ["timeout", "unreachable", "reset"] as const;
export const OWNED_ORGS = [
  "kotoba-lang",
  "cloud-itonami",
  "network-awai",
  "com-junkawasaki",
] as const;
export const REFUSED_REPO_PREFIXES = ["mithril-lang", "gftd"] as const;
export const SECRET_FORBIDDEN_KEYS = new Set([
  "secret",
  "token",
  "password",
  "private-key",
  "privateKey",
  "plaintext",
  "value",
  "secret-value",
  "secretValue",
  "api-key",
  "apiKey",
]);

export type HostAxis = (typeof HOST_REVALIDATION_AXES)[number];
export type EnvironmentalOutcome = (typeof ENVIRONMENTAL_OUTCOMES)[number];

const CID_RE = /^cidv1-sha256-[0-9a-f]{64}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const HEADER_SOURCE_BLOCK_CID_RE =
  /^\/\/\s*Namespace:\s*[^\n|]+\|\s*SourceBlockCID:\s*(cidv1-sha256-[0-9a-f]{64})\s*$/m;

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stripForbiddenSecrets(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripForbiddenSecrets(item));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_FORBIDDEN_KEYS.has(k)) continue;
    out[k] = stripForbiddenSecrets(v);
  }
  return out;
}

// ADR-0093: strip all secret-bearing keys while retaining keystore references
// (:secret-ref / secretRef). Mirrors host_revalidation.cljk seal-receipt.
export function sealReceipt<T extends Record<string, unknown>>(receipt: T): Record<string, unknown> {
  return stripForbiddenSecrets(receipt) as Record<string, unknown>;
}

// Mirrors host_revalidation.cljk owning?
export function isOwnedTarget(target: string | null | undefined): boolean {
  if (typeof target !== "string" || target.length === 0) return false;
  const parts = target.split("/");
  const org = parts[0]?.toLowerCase() ?? "";
  if (!org) return false;
  if (REFUSED_REPO_PREFIXES.some((prefix) => org.startsWith(prefix))) return false;
  return (OWNED_ORGS as readonly string[]).includes(org);
}

function normalizeOperation(operation: string | null | undefined): string | null {
  if (typeof operation !== "string" || operation.length === 0) return null;
  return operation.startsWith(":") ? operation.slice(1) : operation;
}

// Mirrors host_revalidation.cljk target-owned? (S7: only :write is scope-guarded here).
export function isTargetOwned(
  target: string | null | undefined,
  operation: string | null | undefined,
): boolean {
  const op = normalizeOperation(operation);
  if (op !== "write") return true;
  return isOwnedTarget(target);
}

export function extractEmittedImportSpecifiers(mtsSource: string): string[] {
  return [...new Set(scanImports(mtsSource).map((imp) => imp.specifier))].sort();
}

export function computeExactImportsDigest(
  declaredSpecifiers: readonly string[],
  emittedSpecifiers: readonly string[],
): string {
  const payload = {
    declared: [...new Set(declaredSpecifiers)].sort(),
    emitted: [...new Set(emittedSpecifiers)].sort(),
  };
  return sha256Hex(JSON.stringify(payload));
}

export function extractHeaderSourceBlockCid(mtsSource: string): string | null {
  const match = mtsSource.match(HEADER_SOURCE_BLOCK_CID_RE);
  return match ? match[1]! : null;
}

export interface GeneratedArtifactReceipt {
  schema: "amu.typed-mts-artifact.v1";
  sourceBlockCid: string;
  definitionCid: string | null;
  generatedSha256: string;
  sourceMapSha256: string;
  profile: "typed-mts" | "restricted-mts";
  declaredSpecifiers: string[];
  exactImportsDigest: string;
  declaredCapabilities?: string[];
  manifestSha256: string;
}

export function computeManifestSha256(
  core: Omit<GeneratedArtifactReceipt, "manifestSha256">,
): string {
  const canonical: Record<string, unknown> = {
    schema: core.schema,
    sourceBlockCid: core.sourceBlockCid,
    definitionCid: core.definitionCid,
    generatedSha256: core.generatedSha256,
    sourceMapSha256: core.sourceMapSha256,
    profile: core.profile,
    declaredSpecifiers: [...new Set(core.declaredSpecifiers)].sort(),
    exactImportsDigest: core.exactImportsDigest,
  };
  if (core.declaredCapabilities !== undefined) {
    canonical.declaredCapabilities = [...new Set(core.declaredCapabilities)].sort();
  }
  return sha256Hex(JSON.stringify(canonical));
}

export function buildReceipt(args: {
  sourceBlockCid: string;
  definitionCid: string | null;
  mtsSource: string;
  mapJson: string;
  profile: "typed-mts" | "restricted-mts";
  declaredSpecifiers?: readonly string[];
  declaredCapabilities?: readonly string[];
}): GeneratedArtifactReceipt {
  const emittedSpecifiers = extractEmittedImportSpecifiers(args.mtsSource);
  const declaredSpecifiers = [
    ...new Set(args.declaredSpecifiers ?? emittedSpecifiers),
  ].sort();
  const core: Omit<GeneratedArtifactReceipt, "manifestSha256"> = {
    schema: "amu.typed-mts-artifact.v1",
    sourceBlockCid: args.sourceBlockCid,
    definitionCid: args.definitionCid,
    generatedSha256: sha256Hex(args.mtsSource),
    sourceMapSha256: sha256Hex(args.mapJson),
    profile: args.profile,
    declaredSpecifiers,
    exactImportsDigest: computeExactImportsDigest(declaredSpecifiers, emittedSpecifiers),
    ...(args.declaredCapabilities !== undefined
      ? { declaredCapabilities: [...new Set(args.declaredCapabilities)].sort() }
      : {}),
  };
  return {
    ...core,
    manifestSha256: computeManifestSha256(core),
  };
}

export type VerifyReason =
  | "generated-hash-mismatch"
  | "sourcemap-hash-mismatch"
  | "missing-receipt-field"
  | "not-an-identity-claim"
  | "source-block-cid-mismatch"
  | "imports-digest-mismatch"
  | "manifest-hash-mismatch";

export type VerifyDenied = "cid-mismatch" | "receipt-missing" | "undeclared-import";

export interface AdmissionViolation {
  axis: HostAxis;
  problem: string;
  reason: string;
  detail: string;
}

export interface VerifyOptions {
  expectedSourceBlockCid?: string | null;
  requireManifestSha256?: boolean;
}

export type VerifyVerdict =
  | { ok: true }
  | {
      ok: false;
      reason: VerifyReason;
      denied: VerifyDenied;
      trap: typeof CAPABILITY_REFUSED_TRAP;
      detail: string;
      violations: AdmissionViolation[];
    };

function failVerdict(reason: VerifyReason, denied: VerifyDenied, detail: string): VerifyVerdict {
  return {
    ok: false,
    reason,
    denied,
    trap: CAPABILITY_REFUSED_TRAP,
    detail,
    violations: [{ axis: "receipt", problem: denied, reason, detail }],
  };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function verifyGeneratedArtifact(
  receipt: GeneratedArtifactReceipt,
  mtsSource: string,
  mapJson: string,
  options?: VerifyOptions,
): VerifyVerdict {
  if (!isPlainObject(receipt)) {
    return failVerdict("missing-receipt-field", "receipt-missing", "receipt is missing");
  }
  const r = receipt as Record<string, unknown>;
  if (r.schema !== "amu.typed-mts-artifact.v1") {
    return failVerdict(
      "missing-receipt-field",
      "receipt-missing",
      `receipt schema must be 'amu.typed-mts-artifact.v1', got '${String(r.schema)}'`,
    );
  }
  if (typeof r.sourceBlockCid !== "string" || !CID_RE.test(r.sourceBlockCid)) {
    return failVerdict(
      "missing-receipt-field",
      "receipt-missing",
      "receipt lacks valid sourceBlockCid (cidv1-sha256-<64 hex>)",
    );
  }
  if (typeof r.generatedSha256 !== "string" || !SHA256_RE.test(r.generatedSha256)) {
    return failVerdict(
      "missing-receipt-field",
      "receipt-missing",
      "receipt lacks valid 64-hex generatedSha256",
    );
  }
  if (typeof r.sourceMapSha256 !== "string" || !SHA256_RE.test(r.sourceMapSha256)) {
    return failVerdict(
      "missing-receipt-field",
      "receipt-missing",
      "receipt lacks valid 64-hex sourceMapSha256",
    );
  }
  if (r.profile !== "typed-mts" && r.profile !== "restricted-mts") {
    return failVerdict(
      "missing-receipt-field",
      "receipt-missing",
      "receipt lacks valid profile (typed-mts | restricted-mts)",
    );
  }
  if (r.definitionCid !== null && (typeof r.definitionCid !== "string" || r.definitionCid.length === 0)) {
    return failVerdict(
      "missing-receipt-field",
      "receipt-missing",
      "receipt definitionCid must be null or a non-empty string",
    );
  }
  if (!isStringArray(r.declaredSpecifiers)) {
    return failVerdict(
      "missing-receipt-field",
      "receipt-missing",
      "receipt lacks declaredSpecifiers string array",
    );
  }
  if (typeof r.exactImportsDigest !== "string" || !SHA256_RE.test(r.exactImportsDigest)) {
    return failVerdict(
      "missing-receipt-field",
      "receipt-missing",
      "receipt lacks valid 64-hex exactImportsDigest",
    );
  }
  if (r.declaredCapabilities !== undefined && !isStringArray(r.declaredCapabilities)) {
    return failVerdict(
      "missing-receipt-field",
      "receipt-missing",
      "receipt declaredCapabilities must be a string array when present",
    );
  }
  if (
    (options?.requireManifestSha256 || r.manifestSha256 !== undefined) &&
    (typeof r.manifestSha256 !== "string" || !SHA256_RE.test(r.manifestSha256))
  ) {
    return failVerdict(
      "missing-receipt-field",
      "receipt-missing",
      "receipt lacks valid 64-hex manifestSha256",
    );
  }

  if (
    receipt.definitionCid !== null &&
    (receipt.generatedSha256 === receipt.definitionCid ||
      receipt.sourceBlockCid === receipt.definitionCid)
  ) {
    return failVerdict(
      "not-an-identity-claim",
      "cid-mismatch",
      "generated .mts hash or source-block CID must never be presented as the Definition CID",
    );
  }
  if (
    options?.expectedSourceBlockCid !== undefined &&
    options.expectedSourceBlockCid !== null &&
    receipt.sourceBlockCid !== options.expectedSourceBlockCid
  ) {
    return failVerdict(
      "source-block-cid-mismatch",
      "cid-mismatch",
      `receipt sourceBlockCid ${receipt.sourceBlockCid} != expected ${options.expectedSourceBlockCid}`,
    );
  }
  const headerCid = extractHeaderSourceBlockCid(mtsSource);
  if (headerCid !== null && headerCid !== receipt.sourceBlockCid) {
    return failVerdict(
      "source-block-cid-mismatch",
      "cid-mismatch",
      `generated .mts header SourceBlockCID ${headerCid} != receipt ${receipt.sourceBlockCid}`,
    );
  }
  const genHash = sha256Hex(mtsSource);
  if (genHash !== receipt.generatedSha256) {
    return failVerdict(
      "generated-hash-mismatch",
      "cid-mismatch",
      `generated .mts hash ${genHash} != receipt ${receipt.generatedSha256} (tampered or stale artifact)`,
    );
  }
  const mapHash = sha256Hex(mapJson);
  if (mapHash !== receipt.sourceMapSha256) {
    return failVerdict(
      "sourcemap-hash-mismatch",
      "cid-mismatch",
      `generated .mts.map hash ${mapHash} != receipt ${receipt.sourceMapSha256}`,
    );
  }
  const emittedSpecifiers = extractEmittedImportSpecifiers(mtsSource);
  const expectedImportsDigest = computeExactImportsDigest(
    receipt.declaredSpecifiers,
    emittedSpecifiers,
  );
  if (expectedImportsDigest !== receipt.exactImportsDigest) {
    return failVerdict(
      "imports-digest-mismatch",
      "undeclared-import",
      `exactImportsDigest ${expectedImportsDigest} != receipt ${receipt.exactImportsDigest}`,
    );
  }
  if (r.manifestSha256 !== undefined || options?.requireManifestSha256) {
    const core: Omit<GeneratedArtifactReceipt, "manifestSha256"> = {
      schema: receipt.schema,
      sourceBlockCid: receipt.sourceBlockCid,
      definitionCid: receipt.definitionCid,
      generatedSha256: receipt.generatedSha256,
      sourceMapSha256: receipt.sourceMapSha256,
      profile: receipt.profile,
      declaredSpecifiers: receipt.declaredSpecifiers,
      exactImportsDigest: receipt.exactImportsDigest,
      ...(receipt.declaredCapabilities !== undefined
        ? { declaredCapabilities: receipt.declaredCapabilities }
        : {}),
    };
    const expectedManifestHash = computeManifestSha256(core);
    if (expectedManifestHash !== receipt.manifestSha256) {
      return failVerdict(
        "manifest-hash-mismatch",
        "cid-mismatch",
        `manifestSha256 ${expectedManifestHash} != receipt ${receipt.manifestSha256}`,
      );
    }
  }
  return { ok: true };
}

export interface HostGrantInput {
  targets?: readonly string[];
  operations?: readonly string[];
  quotaMax?: number;
  "quota-max"?: number;
  quotaUsed?: number;
  "quota-used"?: number;
  deadlineMs?: number;
  "deadline-ms"?: number;
  revoked?: boolean;
  "revoked?"?: boolean;
  receiptOk?: boolean;
  "receipt-ok?"?: boolean;
  secretRef?: string | null;
  "secret-ref"?: string | null;
  classification?: string | null;
}

export interface AdmissionRequest {
  receipt: GeneratedArtifactReceipt | null | undefined;
  mtsSource: string | null | undefined;
  mapJson: string | null | undefined;
  expectedSourceBlockCid?: string | null;
  target?: string | null;
  operation?: string | null;
  effect?: string | null;
  secretRef?: string | null;
  classification?: string | null;
  grant?: HostGrantInput | null;
  nowMs?: number | null;
}

export interface HostRevalidationInput {
  issue: typeof KOTOBA_REVALIDATION_ISSUE;
  "receipt-ok?": boolean;
  target: string | null;
  operation: string | null;
  effect: string | null;
  "secret-ref": string | null;
  classification: string | null;
  axes: readonly HostAxis[];
}

export interface AdmissionEnvelope {
  schema: "amu.typed-mts-admission.v1";
  issue: typeof KOTOBA_REVALIDATION_ISSUE;
  relatedIssue: "KOTOBA-1105";
  admitted: boolean;
  "admitted?": boolean;
  "receipt-ok?": boolean;
  "kotoba.trap": typeof CAPABILITY_REFUSED_TRAP | null;
  trap: typeof CAPABILITY_REFUSED_TRAP | null;
  "capability/refused": string | null;
  denied: string | null;
  axes: readonly HostAxis[];
  violations: AdmissionViolation[];
  hostRevalidationInput: HostRevalidationInput;
  receipt: Record<string, unknown>;
  manifest: GeneratedArtifactReceipt | null;
}

export class CapabilityRefusedError extends Error {
  readonly trap = CAPABILITY_REFUSED_TRAP;
  readonly denied: string;
  readonly envelope: AdmissionEnvelope;
  constructor(envelope: AdmissionEnvelope) {
    const reason = envelope.denied ?? "receipt-missing";
    super(`capability refused: ${reason}`);
    this.name = "CapabilityRefusedError";
    this.denied = reason;
    this.envelope = envelope;
  }
}

function restrictedViolationToAdmission(v: RestrictedViolation): AdmissionViolation {
  if (v.kind === "forbidden-token") {
    return {
      axis: "operation",
      problem: "ambient-forbidden",
      reason: "ambient-forbidden",
      detail: `${v.line}:${v.column}: ${v.detail}`,
    };
  }
  return {
    axis: "receipt",
    problem: "undeclared-import",
    reason: v.kind,
    detail: `${v.line}:${v.column}: ${v.detail}`,
  };
}

function readGrantNumber(
  grant: HostGrantInput,
  camel: keyof HostGrantInput,
  kebab: keyof HostGrantInput,
): number | undefined {
  const v = grant[camel] ?? grant[kebab];
  return typeof v === "number" ? v : undefined;
}

function readGrantBool(
  grant: HostGrantInput,
  camel: keyof HostGrantInput,
  kebab: keyof HostGrantInput,
): boolean | undefined {
  const v = grant[camel] ?? grant[kebab];
  return typeof v === "boolean" ? v : undefined;
}

function readGrantString(
  grant: HostGrantInput,
  camel: keyof HostGrantInput,
  kebab: keyof HostGrantInput,
): string | null | undefined {
  const v = grant[camel] ?? grant[kebab];
  return typeof v === "string" || v === null ? v : undefined;
}

export function admitGeneratedArtifact(args: AdmissionRequest): AdmissionEnvelope {
  const violations: AdmissionViolation[] = [];
  const target = typeof args.target === "string" ? args.target : null;
  const rawOperation = typeof args.operation === "string" ? args.operation : null;
  const operation = normalizeOperation(rawOperation);
  const effect = typeof args.effect === "string" ? args.effect : null;
  const grant = args.grant && isPlainObject(args.grant) ? args.grant : null;
  const secretRef =
    args.secretRef ?? (grant ? readGrantString(grant, "secretRef", "secret-ref") : null) ?? null;
  const classification =
    args.classification ??
    (grant && typeof grant.classification === "string" ? grant.classification : null) ??
    null;

  let receiptVerified = false;
  if (
    !args.receipt ||
    typeof args.mtsSource !== "string" ||
    typeof args.mapJson !== "string"
  ) {
    violations.push({
      axis: "receipt",
      problem: "receipt-missing",
      reason: "missing-receipt-field",
      detail: "receipt, mtsSource, or mapJson is missing",
    });
  } else {
    const verdict = verifyGeneratedArtifact(args.receipt, args.mtsSource, args.mapJson, {
      expectedSourceBlockCid: args.expectedSourceBlockCid,
      requireManifestSha256: true,
    });
    if (verdict.ok) {
      receiptVerified = true;
    } else {
      violations.push(...verdict.violations);
    }
  }

  if (typeof args.mtsSource === "string") {
    const declaredSpecifiers =
      args.receipt &&
      isPlainObject(args.receipt) &&
      isStringArray((args.receipt as Record<string, unknown>).declaredSpecifiers)
        ? args.receipt.declaredSpecifiers
        : [];
    const restrictedViolations = checkRestrictedMts(args.mtsSource, declaredSpecifiers);
    for (const rv of restrictedViolations) {
      violations.push(restrictedViolationToAdmission(rv));
    }
  }

  let nonOwnedReported = false;
  if ((target !== null || operation === "write") && !isTargetOwned(target, operation)) {
    nonOwnedReported = true;
    violations.push({
      axis: "target",
      problem: "non-owned-scope-write",
      reason: "non-owned-scope-write",
      detail: `write target '${target ?? ""}' is outside owned orgs (${OWNED_ORGS.join(", ")})`,
    });
  }

  let grantReceiptOk = true;
  if (args.grant !== undefined && args.grant !== null) {
    if (!grant) {
      grantReceiptOk = false;
      violations.push({
        axis: "target",
        problem: "missing-grant",
        reason: "missing-grant",
        detail: "grant must be an object",
      });
    } else {
      const targets = Array.isArray(grant.targets) ? grant.targets : [];
      const operations = Array.isArray(grant.operations)
        ? grant.operations.map((op) => normalizeOperation(op)).filter((op): op is string => op !== null)
        : [];
      if (target === null || !targets.includes(target)) {
        violations.push({
          axis: "target",
          problem: "wrong-target",
          reason: "wrong-target",
          detail: `target '${target ?? ""}' is not permitted by grant.targets`,
        });
      }
      if (operation === null || !operations.includes(operation)) {
        violations.push({
          axis: "operation",
          problem: "wrong-operation",
          reason: "wrong-operation",
          detail: `operation '${operation ?? ""}' is not permitted by grant.operations`,
        });
      }
      if (!nonOwnedReported && !isTargetOwned(target, operation)) {
        violations.push({
          axis: "target",
          problem: "non-owned-scope-write",
          reason: "non-owned-scope-write",
          detail: `write target '${target ?? ""}' is outside owned orgs (${OWNED_ORGS.join(", ")})`,
        });
      }
      const used = readGrantNumber(grant, "quotaUsed", "quota-used") ?? 0;
      const budget = readGrantNumber(grant, "quotaMax", "quota-max");
      if (
        budget === undefined ||
        !Number.isInteger(budget) ||
        !Number.isInteger(used) ||
        used < 0 ||
        used > budget ||
        used >= budget
      ) {
        violations.push({
          axis: "quota",
          problem: "quota-exceeded",
          reason: "quota-exceeded",
          detail: `quota used (${String(used)}) exceeds or lacks integer budget (${String(budget)})`,
        });
      }
      const deadline = readGrantNumber(grant, "deadlineMs", "deadline-ms");
      const nowMs = typeof args.nowMs === "number" ? args.nowMs : Date.now();
      if (
        deadline === undefined ||
        !Number.isInteger(deadline) ||
        !Number.isInteger(nowMs) ||
        nowMs >= deadline
      ) {
        violations.push({
          axis: "deadline",
          problem: "deadline-expired",
          reason: "deadline-expired",
          detail: `nowMs (${String(nowMs)}) >= deadlineMs (${String(deadline)}) or deadline missing`,
        });
      }
      const revoked = readGrantBool(grant, "revoked", "revoked?") === true;
      if (revoked) {
        violations.push({
          axis: "revocation",
          problem: "revoked",
          reason: "revoked",
          detail: "grant is revoked",
        });
      }
      const explicitReceiptOk = readGrantBool(grant, "receiptOk", "receipt-ok?");
      if (explicitReceiptOk !== true) {
        grantReceiptOk = false;
        violations.push({
          axis: "receipt",
          problem: "receipt-missing",
          reason: "grant-receipt-not-ok",
          detail: "grant receipt-ok? must be explicitly true",
        });
      }
    }
  }

  const receiptOk =
    receiptVerified &&
    grantReceiptOk &&
    !violations.some((v) => v.axis === "receipt");
  const admitted = violations.length === 0 && receiptOk;
  const denied = admitted ? null : (violations[0]?.problem ?? "receipt-missing");
  const hostRevalidationInput: HostRevalidationInput = {
    issue: KOTOBA_REVALIDATION_ISSUE,
    "receipt-ok?": receiptOk,
    target,
    operation,
    effect,
    "secret-ref": secretRef,
    classification,
    axes: HOST_REVALIDATION_AXES,
  };

  const baseAudit: Record<string, unknown> = {
    issue: KOTOBA_REVALIDATION_ISSUE,
    relatedIssue: "KOTOBA-1105",
    target,
    operation,
    effect,
    "secret-ref": secretRef,
    classification,
    sourceBlockCid:
      args.receipt && isPlainObject(args.receipt) && typeof args.receipt.sourceBlockCid === "string"
        ? args.receipt.sourceBlockCid
        : null,
    definitionCid:
      args.receipt && isPlainObject(args.receipt)
        ? (args.receipt.definitionCid ?? null)
        : null,
    generatedSha256:
      args.receipt && isPlainObject(args.receipt) && typeof args.receipt.generatedSha256 === "string"
        ? args.receipt.generatedSha256
        : null,
    manifestSha256:
      args.receipt && isPlainObject(args.receipt) && typeof args.receipt.manifestSha256 === "string"
        ? args.receipt.manifestSha256
        : null,
  };

  const auditRecord = admitted
    ? sealReceipt({ ...baseAudit, "admitted?": true, axes: HOST_REVALIDATION_AXES })
    : sealReceipt({
        ...baseAudit,
        "admitted?": false,
        trap: CAPABILITY_REFUSED_TRAP,
        violations,
      });

  return {
    schema: "amu.typed-mts-admission.v1",
    issue: KOTOBA_REVALIDATION_ISSUE,
    relatedIssue: "KOTOBA-1105",
    admitted,
    "admitted?": admitted,
    "receipt-ok?": receiptOk,
    "kotoba.trap": admitted ? null : CAPABILITY_REFUSED_TRAP,
    trap: admitted ? null : CAPABILITY_REFUSED_TRAP,
    "capability/refused": denied,
    denied,
    axes: HOST_REVALIDATION_AXES,
    violations,
    hostRevalidationInput,
    receipt: auditRecord,
    manifest: admitted && args.receipt ? args.receipt : null,
  };
}

export function admitOrThrow(args: AdmissionRequest): AdmissionEnvelope {
  const envelope = admitGeneratedArtifact(args);
  if (!envelope.admitted) {
    throw new CapabilityRefusedError(envelope);
  }
  return envelope;
}
