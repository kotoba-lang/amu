// Persistent DefCID incremental build cache and cold-vs-warm benchmark (KOTOBA-988 / KOTOBA-1045).
// Uses native Amu `definition-cids` and native compilation; zero .sh/.mjs scripts.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

export interface DefCidRow {
  readonly name: string;
  readonly cid: string;
}

export interface CacheEntryMeta {
  readonly schema: "amu.defcid-object-cache.v1";
  readonly cacheKey: string;
  readonly compilerSha256: string;
  readonly target: string;
  readonly format: string;
  readonly defCids: readonly DefCidRow[];
  readonly artifactSha256: string;
  readonly artifactBytes: number;
}

export interface CacheBuildResult {
  readonly hit: boolean;
  readonly cacheKey: string;
  readonly defCids: readonly DefCidRow[];
  readonly artifactBytes: Buffer;
  readonly elapsedMs: number;
}

export function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function runNativeRoot(
  compilerPath: string,
  workDir: string,
  args: readonly string[],
): { stdout: string; stderr: string; status: number } {
  const absCompiler = path.resolve(compilerPath);
  const absDir = path.resolve(workDir);
  // Open FD 3 on workDir natively via Node's stdio array (no /bin/sh needed).
  const fs = process.getBuiltinModule("node:fs") as typeof import("node:fs");
  const fd = fs.openSync(absDir, "r");
  try {
    const out = execFileSync(absCompiler, [...args], {
      cwd: absDir,
      stdio: ["ignore", "pipe", "pipe", fd],
      encoding: "utf8",
      timeout: 120_000,
    });
    return { stdout: out, stderr: "", status: 0 };
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      stdout: typeof e.stdout === "string" ? e.stdout : "",
      stderr: typeof e.stderr === "string" ? e.stderr : String(err),
      status: typeof e.status === "number" ? e.status : 1,
    };
  } finally {
    fs.closeSync(fd);
  }
}

export function computeNativeDefCids(
  compilerPath: string,
  sourcePath: string,
): readonly DefCidRow[] {
  const workDir = path.dirname(path.resolve(sourcePath));
  const baseName = path.basename(sourcePath);
  const res = runNativeRoot(compilerPath, workDir, ["definition-cids", baseName]);
  if (res.status !== 0) {
    throw new Error(`native definition-cids failed (exit ${res.status}): ${res.stderr}`);
  }
  const rows: DefCidRow[] = [];
  for (const rawLine of res.stdout.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length !== 2) {
      throw new Error(`unexpected definition-cids line: ${line}`);
    }
    const [name, value] = parts;
    if (name === "SCANNED") continue;
    if (value.startsWith("REFUSED:")) {
      throw new Error(`unidentified definition ${name}: ${value}`);
    }
    rows.push({ name, cid: value });
  }
  if (rows.length === 0) {
    throw new Error("no identified definitions returned by native definition-cids");
  }
  return rows;
}

export function computeDefCidCacheKey(
  compilerSha256: string,
  target: string,
  format: string,
  defCids: readonly DefCidRow[],
): string {
  const canonical = JSON.stringify({
    schema: "amu.defcid-object-cache.v1",
    compilerSha256,
    target,
    format,
    defCids: defCids.map((r) => [r.name, r.cid]),
  });
  return sha256Hex(canonical);
}

export function verifyAndReadCacheEntry(
  cacheDir: string,
  expectedKey: string,
  expectedCompilerSha256: string,
  expectedTarget: string,
  expectedFormat: string,
  expectedDefCids: readonly DefCidRow[],
): Buffer | null {
  const metaPath = path.join(cacheDir, `${expectedKey}.meta.json`);
  const binPath = path.join(cacheDir, `${expectedKey}.bin`);
  if (!existsSync(metaPath) && !existsSync(binPath)) {
    return null;
  }
  if (!existsSync(metaPath) || !existsSync(binPath)) {
    throw new Error(`ECACHE incomplete cache entry for key ${expectedKey}`);
  }
  let meta: CacheEntryMeta;
  try {
    meta = JSON.parse(readFileSync(metaPath, "utf8")) as CacheEntryMeta;
  } catch {
    throw new Error(`ECACHE malformed metadata JSON for key ${expectedKey}`);
  }
  if (
    meta.schema !== "amu.defcid-object-cache.v1" ||
    meta.cacheKey !== expectedKey ||
    meta.compilerSha256 !== expectedCompilerSha256 ||
    meta.target !== expectedTarget ||
    meta.format !== expectedFormat
  ) {
    throw new Error(`ECACHE metadata seal mismatch for key ${expectedKey}`);
  }
  if (
    !Array.isArray(meta.defCids) ||
    meta.defCids.length !== expectedDefCids.length ||
    meta.defCids.some(
      (r, i) => r.name !== expectedDefCids[i].name || r.cid !== expectedDefCids[i].cid,
    )
  ) {
    throw new Error(`ECACHE DefCID manifest mismatch for key ${expectedKey}`);
  }
  const artifact = readFileSync(binPath);
  if (artifact.length !== meta.artifactBytes || sha256Hex(artifact) !== meta.artifactSha256) {
    throw new Error(`ECACHE artifact digest mismatch for key ${expectedKey}`);
  }
  return artifact;
}

export function buildWithDefCidCache(opts: {
  compilerPath: string;
  sourcePath: string;
  outputPath: string;
  cacheDir: string;
  target: "x86_64-linux" | "aarch64-linux";
  format: "static";
}): CacheBuildResult {
  const t0 = performance.now();
  const compilerSha256 = sha256Hex(readFileSync(opts.compilerPath));
  const defCids = computeNativeDefCids(opts.compilerPath, opts.sourcePath);
  const cacheKey = computeDefCidCacheKey(compilerSha256, opts.target, opts.format, defCids);

  mkdirSync(opts.cacheDir, { recursive: true, mode: 0o700 });
  const cached = verifyAndReadCacheEntry(
    opts.cacheDir,
    cacheKey,
    compilerSha256,
    opts.target,
    opts.format,
    defCids,
  );
  if (cached !== null) {
    writeFileSync(opts.outputPath, cached);
    return {
      hit: true,
      cacheKey,
      defCids,
      artifactBytes: cached,
      elapsedMs: performance.now() - t0,
    };
  }

  const workDir = path.dirname(path.resolve(opts.sourcePath));
  const srcBase = path.basename(opts.sourcePath);
  const tmpOutName = `.cache-build-${cacheKey.slice(0, 12)}.elf`;
  const tmpOutPath = path.join(workDir, tmpOutName);
  if (existsSync(tmpOutPath)) rmSync(tmpOutPath);

  const compiled = runNativeRoot(opts.compilerPath, workDir, [
    "compile",
    srcBase,
    "--target",
    opts.target,
    "--output",
    tmpOutName,
    "--format",
    opts.format,
  ]);
  if (compiled.status !== 0) {
    throw new Error(`native compile failed (exit ${compiled.status}): ${compiled.stderr}`);
  }
  const artifact = readFileSync(tmpOutPath);
  rmSync(tmpOutPath);

  const meta: CacheEntryMeta = {
    schema: "amu.defcid-object-cache.v1",
    cacheKey,
    compilerSha256,
    target: opts.target,
    format: opts.format,
    defCids,
    artifactSha256: sha256Hex(artifact),
    artifactBytes: artifact.length,
  };
  writeFileSync(path.join(opts.cacheDir, `${cacheKey}.bin`), artifact, { mode: 0o600 });
  writeFileSync(
    path.join(opts.cacheDir, `${cacheKey}.meta.json`),
    `${JSON.stringify(meta, null, 2)}\n`,
    { mode: 0o600 },
  );
  writeFileSync(opts.outputPath, artifact);

  return {
    hit: false,
    cacheKey,
    defCids,
    artifactBytes: artifact,
    elapsedMs: performance.now() - t0,
  };
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function runBenchmark(repoRoot: string, runs = 5): {
  host: string;
  arch: string;
  cpuModel: string;
  nodeVersion: string;
  compilerSha256: string;
  runs: number;
  defCidsCount: number;
  coldMs: number[];
  warmMs: number[];
  coldMedianMs: number;
  warmMedianMs: number;
  speedupRatio: number;
  byteIdentical: boolean;
  artifactBytes: number;
} {
  const compilerPath = path.join(repoRoot, "seed/bootstrap/aarch64-macos/amu-full-root.macho");
  const compilerSha256 = sha256Hex(readFileSync(compilerPath));
  const tmp = mkdtempSync(path.join(os.tmpdir(), "amu-defcid-bench-"));
  try {
    const lines: string[] = ["(ns defcid-bench (:export [main]))"];
    for (let i = 0; i < 24; i++) {
      lines.push(`(defn- step-${i} [x :i64] :i64 (+ (* x ${i + 3}) ${i * 7 + 1}))`);
    }
    lines.push(
      `(defn main [] :i64 (+ ${Array.from({ length: 24 }, (_, i) => `(step-${i} ${i + 1})`).join(" ")}))`,
    );
    const srcPath = path.join(tmp, "bench.kotoba");
    writeFileSync(srcPath, `${lines.join("\n")}\n`, "utf8");

    const coldMs: number[] = [];
    const warmMs: number[] = [];
    let referenceHash = "";
    let artifactBytes = 0;
    let defCidsCount = 0;
    let byteIdentical = true;

    for (let r = 0; r < runs; r++) {
      const cacheDir = path.join(tmp, `cold-cache-${r}`);
      const outPath = path.join(tmp, `cold-${r}.elf`);
      const res = buildWithDefCidCache({
        compilerPath,
        sourcePath: srcPath,
        outputPath: outPath,
        cacheDir,
        target: "x86_64-linux",
        format: "static",
      });
      if (res.hit) throw new Error("expected cold miss");
      coldMs.push(Number(res.elapsedMs.toFixed(3)));
      const h = sha256Hex(res.artifactBytes);
      if (!referenceHash) {
        referenceHash = h;
        artifactBytes = res.artifactBytes.length;
        defCidsCount = res.defCids.length;
      } else if (h !== referenceHash) {
        byteIdentical = false;
      }
    }

    const warmCacheDir = path.join(tmp, "cold-cache-0");
    for (let r = 0; r < runs; r++) {
      const outPath = path.join(tmp, `warm-${r}.elf`);
      const res = buildWithDefCidCache({
        compilerPath,
        sourcePath: srcPath,
        outputPath: outPath,
        cacheDir: warmCacheDir,
        target: "x86_64-linux",
        format: "static",
      });
      if (!res.hit) throw new Error("expected warm hit");
      warmMs.push(Number(res.elapsedMs.toFixed(3)));
      if (sha256Hex(res.artifactBytes) !== referenceHash) {
        byteIdentical = false;
      }
    }

    const coldMedianMs = Number(median(coldMs).toFixed(3));
    const warmMedianMs = Number(median(warmMs).toFixed(3));
    return {
      host: `${os.platform()} ${os.release()}`,
      arch: os.arch(),
      cpuModel: os.cpus()[0]?.model ?? "unknown",
      nodeVersion: process.version,
      compilerSha256,
      runs,
      defCidsCount,
      coldMs,
      warmMs,
      coldMedianMs,
      warmMedianMs,
      speedupRatio: Number((coldMedianMs / Math.max(warmMedianMs, 0.001)).toFixed(2)),
      byteIdentical,
      artifactBytes,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const repoRoot = path.resolve(import.meta.dirname, "../..");
  const runsArg = Number(process.argv[2] ?? "5");
  const runs = Number.isInteger(runsArg) && runsArg >= 5 ? runsArg : 5;
  const result = runBenchmark(repoRoot, runs);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
