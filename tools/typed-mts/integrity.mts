// KOTOBA-1034 Slice S-B (S5): generated .mts integrity verification.
//
// The lowering records, beside the generated .mts, a sidecar receipt:
//   - sourceBlockCid: address of the source form (never a Definition CID)
//   - definitionCid: checked typed KIR identity, payload-v2. This lowering
//     does not compute it and never claims the .mts hash is one; the field
//     carries the caller-supplied value or null (unknown, not guessed).
//   - generatedSha256: hash of the emitted .mts bytes.
//   - sourceMapSha256: hash of the emitted .mts.map bytes.
//
// verifyGeneratedArtifact refuses any tampered .mts (hash mismatch) before
// admission/execution. Missing fields fail closed: unknown stays unknown.

import { createHash } from "node:crypto";

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export interface GeneratedArtifactReceipt {
  schema: "amu.typed-mts-artifact.v1";
  sourceBlockCid: string;
  definitionCid: string | null;
  generatedSha256: string;
  sourceMapSha256: string;
  profile: "typed-mts" | "restricted-mts";
}

export function buildReceipt(args: {
  sourceBlockCid: string;
  definitionCid: string | null;
  mtsSource: string;
  mapJson: string;
  profile: "typed-mts" | "restricted-mts";
}): GeneratedArtifactReceipt {
  return {
    schema: "amu.typed-mts-artifact.v1",
    sourceBlockCid: args.sourceBlockCid,
    definitionCid: args.definitionCid,
    generatedSha256: sha256Hex(args.mtsSource),
    sourceMapSha256: sha256Hex(args.mapJson),
    profile: args.profile,
  };
}

export type VerifyVerdict =
  | { ok: true }
  | { ok: false; reason: "generated-hash-mismatch" | "sourcemap-hash-mismatch" | "missing-receipt-field" | "not-an-identity-claim"; detail: string };

export function verifyGeneratedArtifact(receipt: GeneratedArtifactReceipt, mtsSource: string, mapJson: string): VerifyVerdict {
  if (!receipt || typeof receipt !== "object") {
    return { ok: false, reason: "missing-receipt-field", detail: "receipt is missing" };
  }
  if (!receipt.sourceBlockCid || !receipt.generatedSha256 || !receipt.sourceMapSha256 || !receipt.profile) {
    return { ok: false, reason: "missing-receipt-field", detail: "receipt lacks sourceBlockCid/generatedSha256/sourceMapSha256/profile" };
  }
  if (receipt.definitionCid !== null && receipt.generatedSha256 === receipt.definitionCid) {
    return {
      ok: false,
      reason: "not-an-identity-claim",
      detail: "generated .mts hash must never be presented as the Definition CID",
    };
  }
  const genHash = sha256Hex(mtsSource);
  if (genHash !== receipt.generatedSha256) {
    return {
      ok: false,
      reason: "generated-hash-mismatch",
      detail: `generated .mts hash ${genHash} != receipt ${receipt.generatedSha256} (tampered or stale artifact)`,
    };
  }
  const mapHash = sha256Hex(mapJson);
  if (mapHash !== receipt.sourceMapSha256) {
    return {
      ok: false,
      reason: "sourcemap-hash-mismatch",
      detail: `generated .mts.map hash ${mapHash} != receipt ${receipt.sourceMapSha256}`,
    };
  }
  return { ok: true };
}
