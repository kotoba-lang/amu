// DefCID / KSL2 Content-Addressed Distributed Incremental Build Cache (Wave 5B, KOTOBA-1047)
//
// Features:
//   - Strict RFC 8949 / IPLD DAG-CBOR deterministic encoder & canonical decoder
//   - Content-addressed DefCID/KSL2 cache keys (sourceSha256 + targetTriple + compilerPin + depDefCids + flags)
//   - Multi-module DAG topological builder with transitive dependency invalidation & cycle refusal
//   - Local DiskCacheStore (atomic writes) + TieredDistributedCacheStore (L1 local + L2 remote mirror)
//   - Fail-closed refusal on corrupted CBOR, key/schema mismatch, missing/tampered artifact blobs

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export type DefCidCacheErrorCode =
  | "ECACHE_INVALID_KEY"
  | "ECACHE_CORRUPT_OBJECT"
  | "ECACHE_KEY_MISMATCH"
  | "ECACHE_TAMPERED_ARTIFACT"
  | "ECACHE_DEP_CYCLE"
  | "ECACHE_MISSING_DEP";

export class DefCidCacheError extends Error {
  readonly code: DefCidCacheErrorCode;

  constructor(code: DefCidCacheErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "DefCidCacheError";
    this.code = code;
  }
}

function fail(code: DefCidCacheErrorCode, message: string): never {
  throw new DefCidCacheError(code, message);
}

const KSL2_KEY_RE = /^ksl2-dagcbor-sha256-[0-9a-f]{64}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function assertValidKsl2Key(key: string): void {
  if (!KSL2_KEY_RE.test(key)) {
    fail("ECACHE_INVALID_KEY", `invalid KSL2 cache key "${key}"`);
  }
}

function assertValidSha256Hex(hex: string): void {
  if (!SHA256_HEX_RE.test(hex)) {
    fail("ECACHE_INVALID_KEY", `invalid SHA-256 hex digest "${hex}"`);
  }
}

// ============================================================================
// Deterministic RFC 8949 / IPLD DAG-CBOR Codec
// ============================================================================

export type DagCborValue =
  | null
  | boolean
  | number
  | string
  | Uint8Array
  | readonly DagCborValue[]
  | { readonly [key: string]: DagCborValue };

function compareDagCborKeys(a: string, b: string): number {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return ba.length - bb.length;
  return Buffer.compare(ba, bb);
}

function encodeMajorAndArg(major: number, arg: number): Buffer {
  if (!Number.isInteger(arg) || arg < 0 || arg > Number.MAX_SAFE_INTEGER) {
    fail("ECACHE_CORRUPT_OBJECT", `CBOR integer argument out of safe range: ${arg}`);
  }
  const hi = (major & 0x7) << 5;
  if (arg < 24) {
    return Buffer.from([hi | arg]);
  }
  if (arg <= 0xff) {
    return Buffer.from([hi | 24, arg]);
  }
  if (arg <= 0xffff) {
    const b = Buffer.alloc(3);
    b[0] = hi | 25;
    b.writeUInt16BE(arg, 1);
    return b;
  }
  if (arg <= 0xffffffff) {
    const b = Buffer.alloc(5);
    b[0] = hi | 26;
    b.writeUInt32BE(arg, 1);
    return b;
  }
  const b = Buffer.alloc(9);
  b[0] = hi | 27;
  b.writeBigUInt64BE(BigInt(arg), 1);
  return b;
}

export function encodeDagCbor(value: DagCborValue): Buffer {
  const chunks: Buffer[] = [];
  const visit = (v: DagCborValue): void => {
    if (v === null) {
      chunks.push(Buffer.from([0xf6]));
    } else if (typeof v === "boolean") {
      chunks.push(Buffer.from([v ? 0xf5 : 0xf4]));
    } else if (typeof v === "number") {
      if (!Number.isInteger(v) || !Number.isSafeInteger(v)) {
        fail("ECACHE_CORRUPT_OBJECT", `DAG-CBOR encoder only supports safe integers (got ${v})`);
      }
      if (v >= 0) {
        chunks.push(encodeMajorAndArg(0, v));
      } else {
        chunks.push(encodeMajorAndArg(1, -1 - v));
      }
    } else if (typeof v === "string") {
      const b = Buffer.from(v, "utf8");
      chunks.push(encodeMajorAndArg(3, b.length), b);
    } else if (v instanceof Uint8Array) {
      chunks.push(encodeMajorAndArg(2, v.length), Buffer.from(v));
    } else if (Array.isArray(v)) {
      chunks.push(encodeMajorAndArg(4, v.length));
      for (const item of v) visit(item);
    } else if (typeof v === "object") {
      const obj = v as Readonly<Record<string, DagCborValue>>;
      const keys = Object.keys(obj).sort(compareDagCborKeys);
      chunks.push(encodeMajorAndArg(5, keys.length));
      for (const k of keys) {
        const kb = Buffer.from(k, "utf8");
        chunks.push(encodeMajorAndArg(3, kb.length), kb);
        visit(obj[k]);
      }
    } else {
      fail("ECACHE_CORRUPT_OBJECT", `unsupported DAG-CBOR value type: ${typeof v}`);
    }
  };
  visit(value);
  return Buffer.concat(chunks);
}

export function decodeDagCbor(raw: Uint8Array): DagCborValue {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length === 0) {
    fail("ECACHE_CORRUPT_OBJECT", "empty DAG-CBOR buffer");
  }
  let pos = 0;

  const readArg = (addInfo: number): number => {
    if (addInfo < 24) return addInfo;
    if (addInfo === 24) {
      if (pos + 1 > buf.length) fail("ECACHE_CORRUPT_OBJECT", "truncated 1-byte CBOR arg");
      const v = buf[pos++];
      if (v < 24) fail("ECACHE_CORRUPT_OBJECT", `non-canonical 1-byte CBOR integer ${v}`);
      return v;
    }
    if (addInfo === 25) {
      if (pos + 2 > buf.length) fail("ECACHE_CORRUPT_OBJECT", "truncated 2-byte CBOR arg");
      const v = buf.readUInt16BE(pos);
      pos += 2;
      if (v <= 0xff) fail("ECACHE_CORRUPT_OBJECT", `non-canonical 2-byte CBOR integer ${v}`);
      return v;
    }
    if (addInfo === 26) {
      if (pos + 4 > buf.length) fail("ECACHE_CORRUPT_OBJECT", "truncated 4-byte CBOR arg");
      const v = buf.readUInt32BE(pos);
      pos += 4;
      if (v <= 0xffff) fail("ECACHE_CORRUPT_OBJECT", `non-canonical 4-byte CBOR integer ${v}`);
      return v;
    }
    if (addInfo === 27) {
      if (pos + 8 > buf.length) fail("ECACHE_CORRUPT_OBJECT", "truncated 8-byte CBOR arg");
      const big = buf.readBigUInt64BE(pos);
      pos += 8;
      if (big <= 0xffffffffn || big > BigInt(Number.MAX_SAFE_INTEGER)) {
        fail("ECACHE_CORRUPT_OBJECT", `non-canonical or unsafe 8-byte CBOR integer ${big}`);
      }
      return Number(big);
    }
    fail("ECACHE_CORRUPT_OBJECT", `indefinite-length or reserved CBOR additional info ${addInfo} forbidden in DAG-CBOR`);
  };

  const readItem = (depth: number): DagCborValue => {
    if (depth > 32) fail("ECACHE_CORRUPT_OBJECT", "DAG-CBOR nesting depth exceeded");
    if (pos >= buf.length) fail("ECACHE_CORRUPT_OBJECT", "unexpected EOF in DAG-CBOR");
    const first = buf[pos++];
    const major = first >>> 5;
    const addInfo = first & 0x1f;

    if (major === 0) return readArg(addInfo);
    if (major === 1) return -1 - readArg(addInfo);
    if (major === 2) {
      const len = readArg(addInfo);
      if (pos + len > buf.length) fail("ECACHE_CORRUPT_OBJECT", "truncated CBOR byte string");
      const slice = Buffer.from(buf.subarray(pos, pos + len));
      pos += len;
      return slice;
    }
    if (major === 3) {
      const len = readArg(addInfo);
      if (pos + len > buf.length) fail("ECACHE_CORRUPT_OBJECT", "truncated CBOR text string");
      const str = buf.subarray(pos, pos + len).toString("utf8");
      pos += len;
      return str;
    }
    if (major === 4) {
      const len = readArg(addInfo);
      const arr: DagCborValue[] = [];
      for (let i = 0; i < len; i++) arr.push(readItem(depth + 1));
      return arr;
    }
    if (major === 5) {
      const len = readArg(addInfo);
      const obj: Record<string, DagCborValue> = {};
      let prevKey: string | null = null;
      for (let i = 0; i < len; i++) {
        const k = readItem(depth + 1);
        if (typeof k !== "string") {
          fail("ECACHE_CORRUPT_OBJECT", "DAG-CBOR map key must be a text string");
        }
        if (prevKey !== null && compareDagCborKeys(prevKey, k) >= 0) {
          fail("ECACHE_CORRUPT_OBJECT", `DAG-CBOR map keys not strictly sorted ("${prevKey}" then "${k}")`);
        }
        prevKey = k;
        obj[k] = readItem(depth + 1);
      }
      return obj;
    }
    if (major === 7) {
      if (addInfo === 20) return false;
      if (addInfo === 21) return true;
      if (addInfo === 22) return null;
      fail("ECACHE_CORRUPT_OBJECT", `unsupported CBOR simple value ${addInfo}`);
    }
    fail("ECACHE_CORRUPT_OBJECT", `unsupported CBOR major type ${major}`);
  };

  const result = readItem(0);
  if (pos !== buf.length) {
    fail("ECACHE_CORRUPT_OBJECT", `trailing ${buf.length - pos} garbage bytes after DAG-CBOR root`);
  }
  return result;
}

// ============================================================================
// DefCID / KSL2 Cache Key & Envelope Contract
// ============================================================================

export interface DefCidKeyInput {
  readonly moduleId: string;
  readonly sourceSha256: string;
  readonly targetTriple: string;
  readonly compilerPin: string;
  readonly depDefCids: readonly string[];
  readonly flags?: readonly string[];
}

export interface ComputedDefCidKey {
  readonly ksl2Key: string;
  readonly digestHex: string;
  readonly cidV1Hex: string;
  readonly dagCborBytes: Buffer;
  readonly input: {
    readonly moduleId: string;
    readonly sourceSha256: string;
    readonly targetTriple: string;
    readonly compilerPin: string;
    readonly depDefCids: readonly string[];
    readonly flags: readonly string[];
  };
}

export function computeDefCidCacheKey(rawInput: DefCidKeyInput): ComputedDefCidKey {
  assertValidSha256Hex(rawInput.sourceSha256);
  const depDefCids = [...rawInput.depDefCids].sort();
  for (const d of depDefCids) assertValidKsl2Key(d);
  const flags = [...(rawInput.flags ?? [])].sort();

  const normalized = {
    schema: "amu.defcid.cache.key.v1",
    moduleId: rawInput.moduleId,
    sourceSha256: rawInput.sourceSha256,
    targetTriple: rawInput.targetTriple,
    compilerPin: rawInput.compilerPin,
    depDefCids,
    flags,
  };
  const dagCborBytes = encodeDagCbor(normalized);
  const digestBuf = createHash("sha256").update(dagCborBytes).digest();
  const digestHex = digestBuf.toString("hex");
  // CIDv1 binary: version(0x01) + dag-cbor(0x71) + sha2-256(0x12) + length(0x20) + 32-byte digest
  const cidV1Hex = Buffer.concat([Buffer.from([0x01, 0x71, 0x12, 0x20]), digestBuf]).toString("hex");
  const ksl2Key = `ksl2-dagcbor-sha256-${digestHex}`;

  return {
    ksl2Key,
    digestHex,
    cidV1Hex,
    dagCborBytes,
    input: {
      moduleId: rawInput.moduleId,
      sourceSha256: rawInput.sourceSha256,
      targetTriple: rawInput.targetTriple,
      compilerPin: rawInput.compilerPin,
      depDefCids,
      flags,
    },
  };
}

// ============================================================================
// Content-Addressed Local & Distributed Cache Stores
// ============================================================================

export interface CacheStore {
  getEnvelope(ksl2Key: string): Buffer | null;
  putEnvelope(ksl2Key: string, bytes: Buffer): void;
  getBlob(artifactSha256: string): Buffer | null;
  putBlob(artifactSha256: string, bytes: Buffer): void;
}

export class MemoryCacheStore implements CacheStore {
  readonly envelopes = new Map<string, Buffer>();
  readonly blobs = new Map<string, Buffer>();

  getEnvelope(ksl2Key: string): Buffer | null {
    assertValidKsl2Key(ksl2Key);
    const hit = this.envelopes.get(ksl2Key);
    return hit ? Buffer.from(hit) : null;
  }

  putEnvelope(ksl2Key: string, bytes: Buffer): void {
    assertValidKsl2Key(ksl2Key);
    this.envelopes.set(ksl2Key, Buffer.from(bytes));
  }

  getBlob(artifactSha256: string): Buffer | null {
    assertValidSha256Hex(artifactSha256);
    const hit = this.blobs.get(artifactSha256);
    return hit ? Buffer.from(hit) : null;
  }

  putBlob(artifactSha256: string, bytes: Buffer): void {
    assertValidSha256Hex(artifactSha256);
    this.blobs.set(artifactSha256, Buffer.from(bytes));
  }
}

export class DiskCacheStore implements CacheStore {
  readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
    mkdirSync(path.join(this.rootDir, "objects"), { recursive: true });
    mkdirSync(path.join(this.rootDir, "blobs"), { recursive: true });
  }

  envelopePath(ksl2Key: string): string {
    assertValidKsl2Key(ksl2Key);
    const hexPart = ksl2Key.slice("ksl2-dagcbor-sha256-".length);
    return path.join(this.rootDir, "objects", hexPart.slice(0, 2), `${ksl2Key}.cbor`);
  }

  blobPath(artifactSha256: string): string {
    assertValidSha256Hex(artifactSha256);
    return path.join(this.rootDir, "blobs", artifactSha256.slice(0, 2), `${artifactSha256}.bin`);
  }

  private atomicWrite(dest: string, data: Buffer): void {
    const dir = path.dirname(dest);
    mkdirSync(dir, { recursive: true });
    const tmp = `${dest}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
    try {
      writeFileSync(tmp, data);
      renameSync(tmp, dest);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  }

  getEnvelope(ksl2Key: string): Buffer | null {
    const p = this.envelopePath(ksl2Key);
    return existsSync(p) ? readFileSync(p) : null;
  }

  putEnvelope(ksl2Key: string, bytes: Buffer): void {
    this.atomicWrite(this.envelopePath(ksl2Key), bytes);
  }

  getBlob(artifactSha256: string): Buffer | null {
    const p = this.blobPath(artifactSha256);
    return existsSync(p) ? readFileSync(p) : null;
  }

  putBlob(artifactSha256: string, bytes: Buffer): void {
    const p = this.blobPath(artifactSha256);
    if (!existsSync(p)) {
      this.atomicWrite(p, bytes);
    }
  }
}

export interface TieredCacheStats {
  l1Hits: number;
  l2Hits: number;
  misses: number;
}

export class TieredDistributedCacheStore implements CacheStore {
  readonly l1: CacheStore;
  readonly l2: CacheStore;
  readonly stats: TieredCacheStats = { l1Hits: 0, l2Hits: 0, misses: 0 };

  constructor(l1: CacheStore, l2: CacheStore) {
    this.l1 = l1;
    this.l2 = l2;
  }

  getEnvelope(ksl2Key: string): Buffer | null {
    const local = this.l1.getEnvelope(ksl2Key);
    if (local !== null) {
      this.stats.l1Hits++;
      return local;
    }
    const remote = this.l2.getEnvelope(ksl2Key);
    if (remote !== null) {
      this.stats.l2Hits++;
      return remote;
    }
    this.stats.misses++;
    return null;
  }

  putEnvelope(ksl2Key: string, bytes: Buffer): void {
    this.l1.putEnvelope(ksl2Key, bytes);
    this.l2.putEnvelope(ksl2Key, bytes);
  }

  getBlob(artifactSha256: string): Buffer | null {
    const local = this.l1.getBlob(artifactSha256);
    if (local !== null) return local;
    return this.l2.getBlob(artifactSha256);
  }

  putBlob(artifactSha256: string, bytes: Buffer): void {
    this.l1.putBlob(artifactSha256, bytes);
    this.l2.putBlob(artifactSha256, bytes);
  }

  promoteToL1(ksl2Key: string, envelopeBytes: Buffer, artifactSha256: string, blobBytes: Buffer): void {
    this.l1.putBlob(artifactSha256, blobBytes);
    this.l1.putEnvelope(ksl2Key, envelopeBytes);
  }
}

// ============================================================================
// Fail-Closed Verified Cache Controller
// ============================================================================

export interface VerifiedCacheEntry {
  readonly ksl2Key: string;
  readonly moduleId: string;
  readonly artifactSha256: string;
  readonly artifactBytes: Buffer;
}

export class DefCidBuildCache {
  readonly store: CacheStore;

  constructor(store: CacheStore) {
    this.store = store;
  }

  put(computedKey: ComputedDefCidKey, artifactBytes: Uint8Array): VerifiedCacheEntry {
    const buf = Buffer.isBuffer(artifactBytes) ? artifactBytes : Buffer.from(artifactBytes);
    const artifactSha256 = sha256Hex(buf);
    const envelope: DagCborValue = {
      schema: "amu.defcid.cache.entry.v1",
      ksl2Key: computedKey.ksl2Key,
      cidV1Hex: computedKey.cidV1Hex,
      moduleId: computedKey.input.moduleId,
      sourceSha256: computedKey.input.sourceSha256,
      targetTriple: computedKey.input.targetTriple,
      compilerPin: computedKey.input.compilerPin,
      depDefCids: [...computedKey.input.depDefCids],
      flags: [...computedKey.input.flags],
      artifactSha256,
      artifactSize: buf.length,
    };
    const envelopeBytes = encodeDagCbor(envelope);
    this.store.putBlob(artifactSha256, buf);
    this.store.putEnvelope(computedKey.ksl2Key, envelopeBytes);
    return {
      ksl2Key: computedKey.ksl2Key,
      moduleId: computedKey.input.moduleId,
      artifactSha256,
      artifactBytes: buf,
    };
  }

  get(expectedKey: ComputedDefCidKey): VerifiedCacheEntry | null {
    assertValidKsl2Key(expectedKey.ksl2Key);
    const rawEnv = this.store.getEnvelope(expectedKey.ksl2Key);
    if (rawEnv === null) return null;

    const decoded = decodeDagCbor(rawEnv);
    if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded) || decoded instanceof Uint8Array) {
      fail("ECACHE_CORRUPT_OBJECT", `cache envelope for ${expectedKey.ksl2Key} is not a DAG-CBOR map`);
    }
    const env = decoded as Readonly<Record<string, DagCborValue>>;
    if (env.schema !== "amu.defcid.cache.entry.v1") {
      fail("ECACHE_CORRUPT_OBJECT", `unexpected cache envelope schema "${String(env.schema)}"`);
    }
    if (
      typeof env.ksl2Key !== "string" ||
      typeof env.moduleId !== "string" ||
      typeof env.sourceSha256 !== "string" ||
      typeof env.targetTriple !== "string" ||
      typeof env.compilerPin !== "string" ||
      typeof env.artifactSha256 !== "string" ||
      typeof env.artifactSize !== "number" ||
      !Array.isArray(env.depDefCids) ||
      !Array.isArray(env.flags)
    ) {
      fail("ECACHE_CORRUPT_OBJECT", `cache envelope for ${expectedKey.ksl2Key} missing required typed fields`);
    }
    if (env.ksl2Key !== expectedKey.ksl2Key) {
      fail(
        "ECACHE_KEY_MISMATCH",
        `envelope ksl2Key "${env.ksl2Key}" does not match requested "${expectedKey.ksl2Key}"`,
      );
    }

    // Recompute DefCID key from embedded fields and verify exact match (prevents metadata spoofing!)
    const recomputed = computeDefCidCacheKey({
      moduleId: env.moduleId,
      sourceSha256: env.sourceSha256,
      targetTriple: env.targetTriple,
      compilerPin: env.compilerPin,
      depDefCids: env.depDefCids as string[],
      flags: env.flags as string[],
    });
    if (recomputed.ksl2Key !== expectedKey.ksl2Key) {
      fail(
        "ECACHE_KEY_MISMATCH",
        `recomputed DefCID "${recomputed.ksl2Key}" mismatches envelope key "${expectedKey.ksl2Key}"`,
      );
    }

    const blob = this.store.getBlob(env.artifactSha256);
    if (blob === null) {
      fail(
        "ECACHE_TAMPERED_ARTIFACT",
        `missing artifact blob ${env.artifactSha256} referenced by ${expectedKey.ksl2Key}`,
      );
    }
    if (blob.length !== env.artifactSize) {
      fail(
        "ECACHE_TAMPERED_ARTIFACT",
        `artifact blob size mismatch (${blob.length} != expected ${env.artifactSize})`,
      );
    }
    const actualSha = sha256Hex(blob);
    if (actualSha !== env.artifactSha256) {
      fail(
        "ECACHE_TAMPERED_ARTIFACT",
        `artifact SHA-256 mismatch (got ${actualSha}, expected ${env.artifactSha256})`,
      );
    }

    // Only promote verified objects to L1 if using tiered distributed cache
    if (this.store instanceof TieredDistributedCacheStore) {
      this.store.promoteToL1(expectedKey.ksl2Key, rawEnv, env.artifactSha256, blob);
    }

    return {
      ksl2Key: env.ksl2Key,
      moduleId: env.moduleId,
      artifactSha256: env.artifactSha256,
      artifactBytes: blob,
    };
  }
}

// ============================================================================
// Multi-Module DAG Incremental Build Orchestrator
// ============================================================================

export interface ModuleBuildNode {
  readonly moduleId: string;
  readonly source: string;
  readonly deps: readonly string[];
  readonly targetTriple: string;
  readonly compilerPin: string;
  readonly flags?: readonly string[];
}

export interface ModuleBuildOutcome {
  readonly moduleId: string;
  readonly ksl2Key: string;
  readonly cidV1Hex: string;
  readonly cacheStatus: "hit" | "miss";
  readonly artifactSha256: string;
  readonly artifactBytes: Buffer;
  readonly durationMs: number;
}

export interface IncrementalBuildReport {
  readonly totalMs: number;
  readonly hits: number;
  readonly misses: number;
  readonly buildOrder: readonly string[];
  readonly rebuiltModules: readonly string[];
  readonly cachedModules: readonly string[];
  readonly outcomes: ReadonlyMap<string, ModuleBuildOutcome>;
}

function topologicalSortModules(nodes: readonly ModuleBuildNode[]): ModuleBuildNode[] {
  const byId = new Map<string, ModuleBuildNode>();
  for (const n of nodes) {
    if (byId.has(n.moduleId)) {
      fail("ECACHE_CORRUPT_OBJECT", `duplicate moduleId "${n.moduleId}" in build graph`);
    }
    byId.set(n.moduleId, n);
  }

  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const order: ModuleBuildNode[] = [];

  const visit = (id: string, stack: string[]): void => {
    const st = state.get(id) ?? 0;
    if (st === 2) return;
    if (st === 1) {
      fail("ECACHE_DEP_CYCLE", `dependency cycle detected: ${[...stack, id].join(" -> ")}`);
    }
    const node = byId.get(id);
    if (!node) {
      fail("ECACHE_MISSING_DEP", `missing module dependency "${id}" referenced by "${stack[stack.length - 1] ?? "root"}"`);
    }
    state.set(id, 1);
    const nextStack = [...stack, id];
    for (const dep of node.deps) {
      visit(dep, nextStack);
    }
    state.set(id, 2);
    order.push(node);
  };

  for (const n of nodes) {
    visit(n.moduleId, []);
  }
  return order;
}

export function buildModuleGraphIncremental(
  nodes: readonly ModuleBuildNode[],
  cache: DefCidBuildCache,
  compileFn: (node: ModuleBuildNode, depArtifacts: ReadonlyMap<string, Buffer>) => Uint8Array,
): IncrementalBuildReport {
  const startAll = performance.now();
  const ordered = topologicalSortModules(nodes);
  const outcomes = new Map<string, ModuleBuildOutcome>();
  const rebuiltModules: string[] = [];
  const cachedModules: string[] = [];
  let hits = 0;
  let misses = 0;

  for (const node of ordered) {
    const t0 = performance.now();
    const depDefCids = node.deps.map((depId) => outcomes.get(depId)!.ksl2Key);
    const key = computeDefCidCacheKey({
      moduleId: node.moduleId,
      sourceSha256: sha256Hex(node.source),
      targetTriple: node.targetTriple,
      compilerPin: node.compilerPin,
      depDefCids,
      flags: node.flags,
    });

    const cached = cache.get(key);
    if (cached !== null) {
      hits++;
      cachedModules.push(node.moduleId);
      outcomes.set(node.moduleId, {
        moduleId: node.moduleId,
        ksl2Key: key.ksl2Key,
        cidV1Hex: key.cidV1Hex,
        cacheStatus: "hit",
        artifactSha256: cached.artifactSha256,
        artifactBytes: cached.artifactBytes,
        durationMs: performance.now() - t0,
      });
      continue;
    }

    const depArtifacts = new Map<string, Buffer>();
    for (const depId of node.deps) {
      depArtifacts.set(depId, outcomes.get(depId)!.artifactBytes);
    }
    const rawOut = compileFn(node, depArtifacts);
    const stored = cache.put(key, rawOut);
    misses++;
    rebuiltModules.push(node.moduleId);
    outcomes.set(node.moduleId, {
      moduleId: node.moduleId,
      ksl2Key: key.ksl2Key,
      cidV1Hex: key.cidV1Hex,
      cacheStatus: "miss",
      artifactSha256: stored.artifactSha256,
      artifactBytes: stored.artifactBytes,
      durationMs: performance.now() - t0,
    });
  }

  return {
    totalMs: performance.now() - startAll,
    hits,
    misses,
    buildOrder: ordered.map((n) => n.moduleId),
    rebuiltModules,
    cachedModules,
    outcomes,
  };
}
