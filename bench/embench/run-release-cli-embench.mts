#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface KernelSpec {
  id: string;
  category: string;
  embenchAnalog: string;
  kotobaFile: string;
  cFile: string;
  expectedOutput: string;
  algorithm: string;
}

export interface SuiteManifest {
  schemaVersion: string;
  honestyNotice: string;
  kernels: KernelSpec[];
}

export interface TimingStats {
  samplesMs: number[];
  minMs: number;
  medianMs: number;
  p95Ms: number;
}

export interface KernelResult {
  id: string;
  category: string;
  embenchAnalog: string;
  algorithm: string;
  stdoutExactMatch: boolean;
  stdoutValue: string;
  stdoutSha256: string;
  amuSourceSha256: string;
  cSourceSha256: string;
  amuBinaryBytes: number;
  cBinaryBytes: number;
  sizeRatioAmuOverC: number;
  amu: TimingStats;
  c: TimingStats;
  ratioAmuOverC: number;
  cOverAmuSpeedup: number;
}

export interface EmbenchReceipt {
  schemaVersion: "amu.release-cli-embench.receipt.v1";
  generatedAt: string;
  gitSha: string;
  gitBranch: string;
  honestyNotice: string;
  host: {
    platform: string;
    arch: string;
    osRelease: string;
    cpuModel: string;
    cpuCount: number;
  };
  toolchains: {
    amuCliPath: string;
    amuCliResolvedPath: string;
    amuCliSha256: string;
    clangPath: string;
    clangVersion: string;
    clangFlags: string[];
    nodeVersion: string;
  };
  config: {
    warmupIterations: number;
    measuredIterations: number;
    kernelCount: number;
  };
  summary: {
    allParityPassed: boolean;
    parityFailures: number;
    unweightedGeoMeanAmuOverC: number;
    weightedGeoMeanAmuOverC: number;
    unweightedGeoMeanSizeAmuOverC: number;
  };
  kernels: KernelResult[];
}

export interface DryRunReport {
  mode: "dry-run";
  manifestPath: string;
  kernelCount: number;
  kernelIds: string[];
  checksPassed: {
    manifestValid: boolean;
    sourcePairsPresent: boolean;
    geoMeanSelfCheck: boolean;
    parityFailClosedSelfCheck: boolean;
    timingFailClosedSelfCheck: boolean;
  };
  honestyNotice: string;
}

export const HONESTY_NOTICE =
  "ADR-0410 honesty notice: This receipt measures the current release-CLI (bin/amu) on a 7-kernel same-algorithm Embench-class subset against /usr/bin/clang -O2 on this host. It is NOT an official Embench score and MUST NOT be conflated with the historical M104 61-module 19-workload observation (2026-10-15, 0.80x C).";

export const MIN_REQUIRED_KERNELS = 6;
export const MIN_REQUIRED_ITERATIONS = 5;

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, "../..");
export const DEFAULT_SUITE_DIR = resolve(SCRIPT_DIR, "release-cli-suite");
export const DEFAULT_MANIFEST_PATH = resolve(DEFAULT_SUITE_DIR, "manifest.json");
export const DEFAULT_RECEIPT_PATH = resolve(
  SCRIPT_DIR,
  "receipts/20261215-release-cli-embench.json",
);

export function sha256Buffer(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

export function sha256File(filePath: string): string {
  return sha256Buffer(readFileSync(filePath));
}

export function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

export function validateTimingSamples(
  samplesMs: readonly number[],
  minIterations: number = MIN_REQUIRED_ITERATIONS,
): void {
  if (!Array.isArray(samplesMs) || samplesMs.length < minIterations) {
    throw new Error(
      `Invalid timing samples: expected at least ${minIterations} finite positive samples, got ${samplesMs?.length ?? 0}`,
    );
  }
  for (let i = 0; i < samplesMs.length; i++) {
    const v = samplesMs[i];
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
      throw new Error(`Invalid timing sample at index ${i}: ${String(v)} (must be finite and > 0)`);
    }
  }
}

export function computeTimingStats(
  samplesMs: readonly number[],
  minIterations: number = MIN_REQUIRED_ITERATIONS,
): TimingStats {
  validateTimingSamples(samplesMs, minIterations);
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const n = sorted.length;
  const minMs = sorted[0];
  const medianMs =
    n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const p95Idx = Math.min(n - 1, Math.ceil(0.95 * n) - 1);
  const p95Ms = sorted[p95Idx];
  return {
    samplesMs: samplesMs.map(round6),
    minMs: round6(minMs),
    medianMs: round6(medianMs),
    p95Ms: round6(p95Ms),
  };
}

export function computeGeometricMean(values: readonly number[]): number {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error("Geometric mean requires a non-empty array of positive finite values");
  }
  let logSum = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
      throw new Error(`Geometric mean input at index ${i} must be finite and > 0, got ${String(v)}`);
    }
    logSum += Math.log(v);
  }
  return Math.exp(logSum / values.length);
}

export function computeWeightedGeometricMean(
  values: readonly number[],
  weights: readonly number[],
): number {
  if (!Array.isArray(values) || !Array.isArray(weights) || values.length === 0) {
    throw new Error("Weighted geometric mean requires non-empty value and weight arrays");
  }
  if (values.length !== weights.length) {
    throw new Error(
      `Weighted geometric mean length mismatch: ${values.length} values vs ${weights.length} weights`,
    );
  }
  let weightedLogSum = 0;
  let totalWeight = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    const w = weights[i];
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
      throw new Error(`Value at index ${i} must be finite and > 0, got ${String(v)}`);
    }
    if (typeof w !== "number" || !Number.isFinite(w) || w <= 0) {
      throw new Error(`Weight at index ${i} must be finite and > 0, got ${String(w)}`);
    }
    weightedLogSum += w * Math.log(v);
    totalWeight += w;
  }
  return Math.exp(weightedLogSum / totalWeight);
}

export function assertExactParity(
  kernelId: string,
  amuStdout: Buffer,
  cStdout: Buffer,
  expectedTrimmed?: string,
): { stdoutValue: string; stdoutSha256: string } {
  if (!amuStdout.equals(cStdout)) {
    throw new Error(
      `PARITY_MISMATCH for kernel '${kernelId}': Amu stdout (${JSON.stringify(
        amuStdout.toString("utf8"),
      )}) !== C -O2 stdout (${JSON.stringify(cStdout.toString("utf8"))})`,
    );
  }
  const stdoutValue = amuStdout.toString("utf8").trim();
  if (stdoutValue.length === 0) {
    throw new Error(`PARITY_EMPTY_OUTPUT for kernel '${kernelId}': stdout must not be empty`);
  }
  if (expectedTrimmed !== undefined && stdoutValue !== expectedTrimmed) {
    throw new Error(
      `EXPECTED_OUTPUT_MISMATCH for kernel '${kernelId}': got '${stdoutValue}', expected '${expectedTrimmed}'`,
    );
  }
  return {
    stdoutValue,
    stdoutSha256: sha256Buffer(amuStdout),
  };
}

export function loadAndValidateManifest(
  manifestPath: string = DEFAULT_MANIFEST_PATH,
  suiteDir: string = DEFAULT_SUITE_DIR,
): SuiteManifest {
  if (!existsSync(manifestPath)) {
    throw new Error(`Manifest not found: ${manifestPath}`);
  }
  const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as SuiteManifest;
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.kernels)) {
    throw new Error(`Invalid manifest structure in ${manifestPath}`);
  }
  if (raw.kernels.length < MIN_REQUIRED_KERNELS) {
    throw new Error(
      `Manifest must define at least ${MIN_REQUIRED_KERNELS} kernels, found ${raw.kernels.length}`,
    );
  }
  const seen = new Set<string>();
  for (const k of raw.kernels) {
    if (!k.id || seen.has(k.id)) {
      throw new Error(`Duplicate or empty kernel id: '${k.id}'`);
    }
    seen.add(k.id);
    if (!k.kotobaFile.endsWith(".kotoba") || !k.cFile.endsWith(".c")) {
      throw new Error(`Invalid source file extensions for kernel '${k.id}'`);
    }
    if (!k.expectedOutput || k.expectedOutput.trim().length === 0) {
      throw new Error(`Missing expectedOutput for kernel '${k.id}'`);
    }
    const kotobaPath = join(suiteDir, k.kotobaFile);
    const cPath = join(suiteDir, k.cFile);
    if (!existsSync(kotobaPath)) {
      throw new Error(`Missing Kotoba kernel source: ${kotobaPath}`);
    }
    if (!existsSync(cPath)) {
      throw new Error(`Missing C kernel source: ${cPath}`);
    }
  }
  return raw;
}

export function runDryRun(
  manifestPath: string = DEFAULT_MANIFEST_PATH,
  suiteDir: string = DEFAULT_SUITE_DIR,
): DryRunReport {
  const manifest = loadAndValidateManifest(manifestPath, suiteDir);

  // Verify geometric mean identity on synthetic positive ratios
  const gm = computeGeometricMean([0.5, 2.0, 1.0]);
  if (Math.abs(gm - 1.0) > 1e-12) {
    throw new Error(`Geometric mean self-check failed: got ${gm}`);
  }
  const wgm = computeWeightedGeometricMean([0.5, 2.0], [10, 10]);
  if (Math.abs(wgm - 1.0) > 1e-12) {
    throw new Error(`Weighted geometric mean self-check failed: got ${wgm}`);
  }

  // Verify parity mismatch fails closed
  let parityRefused = false;
  try {
    assertExactParity("self-check", Buffer.from("42\n"), Buffer.from("43\n"));
  } catch {
    parityRefused = true;
  }
  if (!parityRefused) {
    throw new Error("Fail-closed parity self-check failed: mismatch was not rejected");
  }

  // Verify invalid/zero/negative timings fail closed
  let timingRefused = false;
  try {
    computeTimingStats([1.0, 2.0, 0, 3.0, 4.0]);
  } catch {
    timingRefused = true;
  }
  if (!timingRefused) {
    throw new Error("Fail-closed timing self-check failed: zero duration was not rejected");
  }

  return {
    mode: "dry-run",
    manifestPath,
    kernelCount: manifest.kernels.length,
    kernelIds: manifest.kernels.map((k) => k.id),
    checksPassed: {
      manifestValid: true,
      sourcePairsPresent: true,
      geoMeanSelfCheck: true,
      parityFailClosedSelfCheck: parityRefused,
      timingFailClosedSelfCheck: timingRefused,
    },
    honestyNotice: HONESTY_NOTICE,
  };
}

function measureBinary(
  binPath: string,
  warmupIterations: number,
  measuredIterations: number,
): { stdout: Buffer; stats: TimingStats } {
  let baselineStdout: Buffer | null = null;
  for (let i = 0; i < warmupIterations; i++) {
    const out = execFileSync(binPath, [], { stdio: ["ignore", "pipe", "pipe"] });
    if (baselineStdout === null) {
      baselineStdout = out;
    } else if (!baselineStdout.equals(out)) {
      throw new Error(`Non-deterministic warmup stdout for ${binPath}`);
    }
  }

  const samplesMs: number[] = [];
  for (let i = 0; i < measuredIterations; i++) {
    const startNs = process.hrtime.bigint();
    const out = execFileSync(binPath, [], { stdio: ["ignore", "pipe", "pipe"] });
    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
    if (baselineStdout === null) {
      baselineStdout = out;
    } else if (!baselineStdout.equals(out)) {
      throw new Error(`Non-deterministic measured stdout for ${binPath} on iteration ${i}`);
    }
    samplesMs.push(elapsedMs);
  }

  if (baselineStdout === null) {
    throw new Error(`No execution output captured for ${binPath}`);
  }
  return {
    stdout: baselineStdout,
    stats: computeTimingStats(samplesMs, measuredIterations),
  };
}

function safeGit(args: string[]): string {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

export interface RunOptions {
  manifestPath?: string;
  suiteDir?: string;
  outputPath?: string;
  amuCliPath?: string;
  clangPath?: string;
  warmupIterations?: number;
  measuredIterations?: number;
}

export function runSuite(options: RunOptions = {}): EmbenchReceipt {
  const manifestPath = options.manifestPath ?? DEFAULT_MANIFEST_PATH;
  const suiteDir = options.suiteDir ?? DEFAULT_SUITE_DIR;
  const outputPath = options.outputPath ?? DEFAULT_RECEIPT_PATH;
  const amuCliPath = options.amuCliPath ?? join(REPO_ROOT, "bin/amu");
  const clangPath = options.clangPath ?? "/usr/bin/clang";
  const warmupIterations = options.warmupIterations ?? 2;
  const measuredIterations = options.measuredIterations ?? 7;

  if (measuredIterations < MIN_REQUIRED_ITERATIONS) {
    throw new Error(
      `measuredIterations must be >= ${MIN_REQUIRED_ITERATIONS}, got ${measuredIterations}`,
    );
  }
  if (warmupIterations < 1) {
    throw new Error(`warmupIterations must be >= 1, got ${warmupIterations}`);
  }
  if (!existsSync(amuCliPath)) {
    throw new Error(`Amu CLI binary not found: ${amuCliPath}`);
  }
  if (!existsSync(clangPath)) {
    throw new Error(`Clang binary not found: ${clangPath}`);
  }

  const manifest = loadAndValidateManifest(manifestPath, suiteDir);
  const amuCliResolvedPath = realpathSync(amuCliPath);
  const amuCliSha256 = sha256File(amuCliResolvedPath);
  const clangVersion = execFileSync(clangPath, ["--version"], { encoding: "utf8" })
    .split("\n")[0]
    .trim();
  const clangFlags = ["-O2", "-Wall", "-Wextra", "-Werror"];

  const workDir = mkdtempSync(join(tmpdir(), "amu-release-cli-embench-"));
  const kernelResults: KernelResult[] = [];

  try {
    for (const k of manifest.kernels) {
      const kotobaPath = join(suiteDir, k.kotobaFile);
      const cPath = join(suiteDir, k.cFile);
      const amuBinPath = join(workDir, `${k.id}.amu`);
      const cBinPath = join(workDir, `${k.id}.cbin`);

      execFileSync(amuCliPath, ["compile", kotobaPath, "-o", amuBinPath], {
        cwd: REPO_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
      });
      execFileSync(clangPath, [...clangFlags, cPath, "-o", cBinPath], {
        cwd: REPO_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const amuRun = measureBinary(amuBinPath, warmupIterations, measuredIterations);
      const cRun = measureBinary(cBinPath, warmupIterations, measuredIterations);

      const parity = assertExactParity(k.id, amuRun.stdout, cRun.stdout, k.expectedOutput);

      const amuBinaryBytes = statSync(amuBinPath).size;
      const cBinaryBytes = statSync(cBinPath).size;
      const ratioAmuOverC = amuRun.stats.medianMs / cRun.stats.medianMs;
      const cOverAmuSpeedup = cRun.stats.medianMs / amuRun.stats.medianMs;
      const sizeRatioAmuOverC = amuBinaryBytes / cBinaryBytes;

      kernelResults.push({
        id: k.id,
        category: k.category,
        embenchAnalog: k.embenchAnalog,
        algorithm: k.algorithm,
        stdoutExactMatch: true,
        stdoutValue: parity.stdoutValue,
        stdoutSha256: parity.stdoutSha256,
        amuSourceSha256: sha256File(kotobaPath),
        cSourceSha256: sha256File(cPath),
        amuBinaryBytes,
        cBinaryBytes,
        sizeRatioAmuOverC: round6(sizeRatioAmuOverC),
        amu: amuRun.stats,
        c: cRun.stats,
        ratioAmuOverC: round6(ratioAmuOverC),
        cOverAmuSpeedup: round6(cOverAmuSpeedup),
      });
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  const ratios = kernelResults.map((r) => r.amu.medianMs / r.c.medianMs);
  const cWeights = kernelResults.map((r) => r.c.medianMs);
  const sizeRatios = kernelResults.map((r) => r.amuBinaryBytes / r.cBinaryBytes);

  const cpuList = cpus();
  const receipt: EmbenchReceipt = {
    schemaVersion: "amu.release-cli-embench.receipt.v1",
    generatedAt: new Date().toISOString(),
    gitSha: safeGit(["rev-parse", "HEAD"]),
    gitBranch: safeGit(["rev-parse", "--abbrev-ref", "HEAD"]),
    honestyNotice: HONESTY_NOTICE,
    host: {
      platform: platform(),
      arch: arch(),
      osRelease: release(),
      cpuModel: cpuList[0]?.model ?? "unknown",
      cpuCount: cpuList.length,
    },
    toolchains: {
      amuCliPath: "bin/amu",
      amuCliResolvedPath: amuCliResolvedPath.startsWith(REPO_ROOT)
        ? amuCliResolvedPath.slice(REPO_ROOT.length + 1)
        : amuCliResolvedPath,
      amuCliSha256,
      clangPath,
      clangVersion,
      clangFlags,
      nodeVersion: process.version,
    },
    config: {
      warmupIterations,
      measuredIterations,
      kernelCount: kernelResults.length,
    },
    summary: {
      allParityPassed: kernelResults.every((k) => k.stdoutExactMatch),
      parityFailures: kernelResults.filter((k) => !k.stdoutExactMatch).length,
      unweightedGeoMeanAmuOverC: round6(computeGeometricMean(ratios)),
      weightedGeoMeanAmuOverC: round6(computeWeightedGeometricMean(ratios, cWeights)),
      unweightedGeoMeanSizeAmuOverC: round6(computeGeometricMean(sizeRatios)),
    },
    kernels: kernelResults,
  };

  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  return receipt;
}

function parseCliArgs(argv: string[]): {
  mode: "dry-run" | "run";
  iterations?: number;
  warmup?: number;
  outputPath?: string;
} {
  let mode: "dry-run" | "run" | null = null;
  let iterations: number | undefined;
  let warmup: number | undefined;
  let outputPath: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      mode = "dry-run";
    } else if (arg === "--run") {
      mode = "run";
    } else if (arg === "--iterations") {
      const val = Number(argv[++i]);
      if (!Number.isInteger(val) || val < MIN_REQUIRED_ITERATIONS) {
        throw new Error(`--iterations must be an integer >= ${MIN_REQUIRED_ITERATIONS}`);
      }
      iterations = val;
    } else if (arg === "--warmup") {
      const val = Number(argv[++i]);
      if (!Number.isInteger(val) || val < 1) {
        throw new Error("--warmup must be an integer >= 1");
      }
      warmup = val;
    } else if (arg === "--output") {
      outputPath = resolve(argv[++i] ?? "");
    } else {
      throw new Error(`Unknown argument: ${arg}. Use --dry-run or --run.`);
    }
  }

  if (mode === null) {
    throw new Error("Missing mode flag: specify --dry-run or --run");
  }
  return { mode, iterations, warmup, outputPath };
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.mode === "dry-run") {
    const report = runDryRun();
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const receipt = runSuite({
      measuredIterations: parsed.iterations,
      warmupIterations: parsed.warmup,
      outputPath: parsed.outputPath,
    });
    process.stdout.write(`${JSON.stringify(receipt.summary, null, 2)}\n`);
    for (const k of receipt.kernels) {
      process.stdout.write(
        `${k.id.padEnd(14)} amu=${k.amu.medianMs.toFixed(2)}ms (min=${k.amu.minMs.toFixed(2)}, p95=${k.amu.p95Ms.toFixed(2)})  ` +
          `c=${k.c.medianMs.toFixed(2)}ms (min=${k.c.minMs.toFixed(2)}, p95=${k.c.p95Ms.toFixed(2)})  ` +
          `amu/c=${k.ratioAmuOverC.toFixed(3)}x  parity=${k.stdoutExactMatch}\n`,
      );
    }
  }
}
