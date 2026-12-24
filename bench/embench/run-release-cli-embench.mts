#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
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
  fuelConsumed?: number;
}

export interface HostInfo {
  platform: string;
  arch: string;
  osRelease: string;
  cpuModel: string;
  cpuCount: number;
}

export interface ToolchainInfo {
  amuCliPath: string;
  amuCliResolvedPath: string;
  amuCliSha256: string;
  amuCompileFlags?: string[];
  clangPath: string;
  clangVersion: string;
  clangFlags: string[];
  nodeVersion: string;
}

export interface RunSummary {
  allParityPassed: boolean;
  parityFailures: number;
  unweightedGeoMeanAmuOverC: number;
  weightedGeoMeanAmuOverC: number;
  unweightedGeoMeanSizeAmuOverC: number;
}

export interface IsaRunRecord {
  targetIsa: "aarch64-macos" | "x86_64-linux";
  executionHost: string;
  host: HostInfo;
  toolchains: ToolchainInfo;
  config: {
    warmupIterations: number;
    measuredIterations: number;
    kernelCount: number;
  };
  summary: RunSummary;
  kernels: KernelResult[];
}

export interface EmbenchReceipt {
  schemaVersion: "amu.release-cli-embench.receipt.v1";
  generatedAt: string;
  gitSha: string;
  gitBranch: string;
  honestyNotice: string;
  host: HostInfo;
  toolchains: ToolchainInfo;
  config: {
    warmupIterations: number;
    measuredIterations: number;
    kernelCount: number;
  };
  summary: RunSummary;
  kernels: KernelResult[];
}

export interface DualIsaEmbenchReceipt {
  schemaVersion: "amu.release-cli-embench.receipt.v2";
  generatedAt: string;
  gitSha: string;
  gitBranch: string;
  honestyNotice: string;
  host: HostInfo;
  toolchains: ToolchainInfo;
  config: {
    warmupIterations: number;
    measuredIterations: number;
    kernelCount: number;
  };
  summary: RunSummary;
  dualIsaSummary: {
    allIsaParityPassed: boolean;
    crossIsaStdoutExactMatch: boolean;
    isas: Record<
      string,
      {
        executionHost: string;
        cpuModel: string;
        allParityPassed: boolean;
        unweightedGeoMeanAmuOverC: number;
        weightedGeoMeanAmuOverC: number;
        unweightedGeoMeanSizeAmuOverC: number;
      }
    >;
  };
  isaRuns: {
    "aarch64-macos": IsaRunRecord;
    "x86_64-linux": IsaRunRecord;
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
    structuredReportFailClosedSelfCheck: boolean;
  };
  honestyNotice: string;
}

export const HONESTY_NOTICE =
  "ADR-0410 honesty notice: This receipt measures the current release-CLI subset (bin/amu on aarch64-macos and bin/amu-linux-x86_64 --format static on x86_64-linux) on 19 same-algorithm Embench-class kernels against /usr/bin/clang -O2. It is NOT an official Embench score and MUST NOT be conflated with the historical M104 61-module 19-workload observation (2026-10-15, 0.80x C).";

export const MIN_REQUIRED_KERNELS = 14;
export const MIN_REQUIRED_ITERATIONS = 5;

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, "../..");
export const DEFAULT_SUITE_DIR = resolve(SCRIPT_DIR, "release-cli-suite");
export const DEFAULT_MANIFEST_PATH = resolve(DEFAULT_SUITE_DIR, "manifest.json");
export const LEGACY_WAVE2_RECEIPT_PATH = resolve(
  SCRIPT_DIR,
  "receipts/20261215-release-cli-embench.json",
);
export const DEFAULT_RECEIPT_PATH = resolve(
  SCRIPT_DIR,
  "receipts/20261216-wave7-x86opt-embench.json",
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

/**
 * Parse fail-closed structured report emitted by x86_64-linux static runtime
 * when executed with KEXE_STRUCTURED_REPORT=1:
 *   {:status :ok :result -53766558331755655 :fuel {:initial ... :remaining ... :metered false}}
 */
export function parseStructuredReportStdout(
  kernelId: string,
  rawStdout: Buffer,
): { resultValue: string; normalizedStdout: Buffer; fuelConsumed: number | null } {
  const text = rawStdout.toString("utf8").trim();
  const match =
    /^\{:status\s+:ok\s+:result\s+(-?\d+)(?:\s+:fuel\s+\{:initial\s+(\d+)\s+:remaining\s+(\d+)\s+:metered\s+(?:true|false)\})?\}$/.exec(
      text,
    );
  if (!match) {
    throw new Error(
      `STRUCTURED_REPORT_INVALID for kernel '${kernelId}': expected {:status :ok :result <i64> ...}, got ${JSON.stringify(
        text,
      )}`,
    );
  }
  const resultValue = match[1];
  let fuelConsumed: number | null = null;
  if (match[2] !== undefined && match[3] !== undefined) {
    const initial = Number(match[2]);
    const remaining = Number(match[3]);
    if (Number.isFinite(initial) && Number.isFinite(remaining) && initial >= remaining) {
      fuelConsumed = initial - remaining;
    }
  }
  return {
    resultValue,
    normalizedStdout: Buffer.from(`${resultValue}\n`, "utf8"),
    fuelConsumed,
  };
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
  minKernels: number = MIN_REQUIRED_KERNELS,
): SuiteManifest {
  if (!existsSync(manifestPath)) {
    throw new Error(`Manifest not found: ${manifestPath}`);
  }
  const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as SuiteManifest;
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.kernels)) {
    throw new Error(`Invalid manifest structure in ${manifestPath}`);
  }
  if (raw.kernels.length < minKernels) {
    throw new Error(
      `Manifest must define at least ${minKernels} kernels, found ${raw.kernels.length}`,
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

  const gm = computeGeometricMean([0.5, 2.0, 1.0]);
  if (Math.abs(gm - 1.0) > 1e-12) {
    throw new Error(`Geometric mean self-check failed: got ${gm}`);
  }
  const wgm = computeWeightedGeometricMean([0.5, 2.0], [10, 10]);
  if (Math.abs(wgm - 1.0) > 1e-12) {
    throw new Error(`Weighted geometric mean self-check failed: got ${wgm}`);
  }

  let parityRefused = false;
  try {
    assertExactParity("self-check", Buffer.from("42\n"), Buffer.from("43\n"));
  } catch {
    parityRefused = true;
  }
  if (!parityRefused) {
    throw new Error("Fail-closed parity self-check failed: mismatch was not rejected");
  }

  let timingRefused = false;
  try {
    computeTimingStats([1.0, 2.0, 0, 3.0, 4.0]);
  } catch {
    timingRefused = true;
  }
  if (!timingRefused) {
    throw new Error("Fail-closed timing self-check failed: zero duration was not rejected");
  }

  let reportRefused = false;
  try {
    parseStructuredReportStdout(
      "self-check",
      Buffer.from("{:status :trap :code 8}\n", "utf8"),
    );
  } catch {
    reportRefused = true;
  }
  if (!reportRefused) {
    throw new Error("Fail-closed structured-report self-check failed: trap status was not rejected");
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
      structuredReportFailClosedSelfCheck: reportRefused,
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

function summarizeKernels(kernelResults: readonly KernelResult[]): RunSummary {
  const ratios = kernelResults.map((r) => r.amu.medianMs / r.c.medianMs);
  const cWeights = kernelResults.map((r) => r.c.medianMs);
  const sizeRatios = kernelResults.map((r) => r.amuBinaryBytes / r.cBinaryBytes);
  return {
    allParityPassed: kernelResults.every((k) => k.stdoutExactMatch),
    parityFailures: kernelResults.filter((k) => !k.stdoutExactMatch).length,
    unweightedGeoMeanAmuOverC: round6(computeGeometricMean(ratios)),
    weightedGeoMeanAmuOverC: round6(computeWeightedGeometricMean(ratios, cWeights)),
    unweightedGeoMeanSizeAmuOverC: round6(computeGeometricMean(sizeRatios)),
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
  writeReceipt?: boolean;
}

export function runLocalIsa(options: RunOptions = {}): IsaRunRecord {
  const manifestPath = options.manifestPath ?? DEFAULT_MANIFEST_PATH;
  const suiteDir = options.suiteDir ?? DEFAULT_SUITE_DIR;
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

      execFileSync(amuCliPath, ["compile", kotobaPath, "-o", amuBinPath, "--no-cache"], {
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

  const cpuList = cpus();
  const targetIsa: "aarch64-macos" | "x86_64-linux" =
    platform() === "linux" && arch() === "x64" ? "x86_64-linux" : "aarch64-macos";

  return {
    targetIsa,
    executionHost: "local",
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
      amuCompileFlags: ["compile", "<src>", "-o", "<out>"],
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
    summary: summarizeKernels(kernelResults),
    kernels: kernelResults,
  };
}

export function runSuite(options: RunOptions = {}): EmbenchReceipt {
  const outputPath = options.outputPath ?? DEFAULT_RECEIPT_PATH;
  const localRun = runLocalIsa(options);
  const receipt: EmbenchReceipt = {
    schemaVersion: "amu.release-cli-embench.receipt.v1",
    generatedAt: new Date().toISOString(),
    gitSha: safeGit(["rev-parse", "HEAD"]),
    gitBranch: safeGit(["rev-parse", "--abbrev-ref", "HEAD"]),
    honestyNotice: HONESTY_NOTICE,
    host: localRun.host,
    toolchains: localRun.toolchains,
    config: localRun.config,
    summary: localRun.summary,
    kernels: localRun.kernels,
  };
  if (options.writeReceipt !== false) {
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  }
  return receipt;
}

export interface RemoteLinuxOptions {
  sshHost?: string;
  manifestPath?: string;
  suiteDir?: string;
  linuxAmuCliPath?: string;
  clangPath?: string;
  warmupIterations?: number;
  measuredIterations?: number;
}

interface RemoteKernelPayload {
  id: string;
  amuStdoutB64: string;
  cStdoutB64: string;
  amuBinaryBytes: number;
  cBinaryBytes: number;
  amuSamplesMs: number[];
  cSamplesMs: number[];
}

interface RemoteMeasurementPayload {
  host: HostInfo;
  clangVersion: string;
  nodeVersion: string;
  kernels: RemoteKernelPayload[];
}

/**
 * Execute the full release-CLI Embench suite remotely on a Linux x86_64 host (default `gad`)
 * using `bin/amu-linux-x86_64 --target x86_64-linux --format static` vs `/usr/bin/clang -O2`.
 * Timing is measured natively on the remote host via `process.hrtime.bigint()` to avoid SSH
 * round-trip contamination, and the temporary remote `/tmp/amu-embench-*` directory is always
 * removed in `finally`.
 */
export function runLinuxX86OnGad(options: RemoteLinuxOptions = {}): IsaRunRecord {
  const sshHost = options.sshHost ?? "gad";
  const manifestPath = options.manifestPath ?? DEFAULT_MANIFEST_PATH;
  const suiteDir = options.suiteDir ?? DEFAULT_SUITE_DIR;
  const linuxAmuCliPath = options.linuxAmuCliPath ?? join(REPO_ROOT, "bin/amu-linux-x86_64");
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
  if (!existsSync(linuxAmuCliPath)) {
    throw new Error(`Linux x86_64 Amu binary not found: ${linuxAmuCliPath}`);
  }

  const manifest = loadAndValidateManifest(manifestPath, suiteDir);
  const amuResolved = realpathSync(linuxAmuCliPath);
  const amuSha256 = sha256File(amuResolved);
  const clangFlags = ["-O2", "-Wall", "-Wextra", "-Werror"];

  const nonce = randomBytes(6).toString("hex");
  const remoteDir = `/tmp/amu-embench-${nonce}`;
  const sshOpts = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"];

  const remoteMeasureJs = [
    'const cp = require("child_process");',
    'const fs = require("fs");',
    'const os = require("os");',
    'const path = require("path");',
    "const args = process.argv.slice(process.argv[1] === '-' ? 2 : 1);",
    "const workDir = args[0];",
    "const clangPath = args[1];",
    "const warmup = Number(args[2]);",
    "const measured = Number(args[3]);",
    'const manifest = JSON.parse(fs.readFileSync(path.join(workDir, "manifest.json"), "utf8"));',
    'const amuBin = path.join(workDir, "amu-linux-x86_64");',
    "fs.chmodSync(amuBin, 0o755);",
    'const clangVersion = cp.execFileSync(clangPath, ["--version"], { encoding: "utf8" }).split("\\n")[0].trim();',
    'const clangFlags = ["-O2", "-Wall", "-Wextra", "-Werror"];',
    "function measure(bin, extraEnv) {",
    "  const env = extraEnv ? Object.assign({}, process.env, extraEnv) : process.env;",
    "  let base = null;",
    "  for (let i = 0; i < warmup; i++) {",
    '    const out = cp.execFileSync(bin, [], { env, stdio: ["ignore", "pipe", "pipe"] });',
    "    if (base === null) base = out;",
    '    else if (!base.equals(out)) throw new Error("Non-deterministic warmup stdout for " + bin);',
    "  }",
    "  const samples = [];",
    "  for (let i = 0; i < measured; i++) {",
    "    const t0 = process.hrtime.bigint();",
    '    const out = cp.execFileSync(bin, [], { env, stdio: ["ignore", "pipe", "pipe"] });',
    "    const ms = Number(process.hrtime.bigint() - t0) / 1e6;",
    "    if (base === null) base = out;",
    '    else if (!base.equals(out)) throw new Error("Non-deterministic measured stdout for " + bin);',
    "    samples.push(ms);",
    "  }",
    "  return { stdout: base, samples };",
    "}",
    "const results = [];",
    "for (const k of manifest.kernels) {",
    "  const kSrc = path.join(workDir, k.kotobaFile);",
    "  const cSrc = path.join(workDir, k.cFile);",
    '  const elfOut = path.join(workDir, k.id + ".elf");',
    '  const cOut = path.join(workDir, k.id + ".cbin");',
    '  cp.execFileSync(amuBin, ["compile", kSrc, "--target", "x86_64-linux", "--output", elfOut, "--format", "static"], {',
    '    env: { KEXE_CAP_RESOURCES_35: workDir, KEXE_ALLOW: "35,37,38,39" },',
    '    stdio: ["ignore", "pipe", "pipe"],',
    "  });",
    "  fs.chmodSync(elfOut, 0o755);",
    '  cp.execFileSync(clangPath, clangFlags.concat([cSrc, "-o", cOut]), { stdio: ["ignore", "pipe", "pipe"] });',
    '  const amuRun = measure(elfOut, { KEXE_STRUCTURED_REPORT: "1" });',
    "  const cRun = measure(cOut, null);",
    "  results.push({",
    "    id: k.id,",
    '    amuStdoutB64: amuRun.stdout.toString("base64"),',
    '    cStdoutB64: cRun.stdout.toString("base64"),',
    "    amuBinaryBytes: fs.statSync(elfOut).size,",
    "    cBinaryBytes: fs.statSync(cOut).size,",
    "    amuSamplesMs: amuRun.samples,",
    "    cSamplesMs: cRun.samples,",
    "  });",
    "}",
    "const cpuList = os.cpus();",
    "process.stdout.write(JSON.stringify({",
    "  host: {",
    "    platform: os.platform(),",
    "    arch: os.arch(),",
    "    osRelease: os.release(),",
    '    cpuModel: (cpuList[0] && cpuList[0].model) ? cpuList[0].model : "unknown",',
    "    cpuCount: cpuList.length,",
    "  },",
    "  clangVersion,",
    "  nodeVersion: process.version,",
    "  kernels: results,",
    "}));",
  ].join("\n");

  let payload: RemoteMeasurementPayload;
  try {
    execFileSync("ssh", [...sshOpts, sshHost, `mkdir -p ${remoteDir}`], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    const filesToCopy = [
      amuResolved,
      manifestPath,
      ...manifest.kernels.flatMap((k) => [join(suiteDir, k.kotobaFile), join(suiteDir, k.cFile)]),
    ];
    execFileSync("scp", ["-q", ...sshOpts, ...filesToCopy, `${sshHost}:${remoteDir}/`], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    const rawOut = execFileSync(
      "ssh",
      [
        ...sshOpts,
        sshHost,
        `node - ${remoteDir} ${clangPath} ${warmupIterations} ${measuredIterations}`,
      ],
      {
        input: remoteMeasureJs,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    payload = JSON.parse(rawOut) as RemoteMeasurementPayload;
  } finally {
    try {
      execFileSync("ssh", [...sshOpts, sshHost, `rm -rf ${remoteDir}`], {
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      // Best-effort cleanup; ignore secondary SSH cleanup errors.
    }
  }

  if (payload.kernels.length !== manifest.kernels.length) {
    throw new Error(
      `Remote kernel count mismatch on ${sshHost}: expected ${manifest.kernels.length}, got ${payload.kernels.length}`,
    );
  }

  const kernelResults: KernelResult[] = [];
  for (let i = 0; i < manifest.kernels.length; i++) {
    const spec = manifest.kernels[i];
    const r = payload.kernels[i];
    if (r.id !== spec.id) {
      throw new Error(`Remote kernel order mismatch at ${i}: expected ${spec.id}, got ${r.id}`);
    }
    const rawAmuStdout = Buffer.from(r.amuStdoutB64, "base64");
    const cStdout = Buffer.from(r.cStdoutB64, "base64");
    const parsedReport = parseStructuredReportStdout(spec.id, rawAmuStdout);
    const parity = assertExactParity(
      spec.id,
      parsedReport.normalizedStdout,
      cStdout,
      spec.expectedOutput,
    );
    const amuStats = computeTimingStats(r.amuSamplesMs, measuredIterations);
    const cStats = computeTimingStats(r.cSamplesMs, measuredIterations);
    const ratioAmuOverC = amuStats.medianMs / cStats.medianMs;
    const cOverAmuSpeedup = cStats.medianMs / amuStats.medianMs;
    const sizeRatioAmuOverC = r.amuBinaryBytes / r.cBinaryBytes;

    const entry: KernelResult = {
      id: spec.id,
      category: spec.category,
      embenchAnalog: spec.embenchAnalog,
      algorithm: spec.algorithm,
      stdoutExactMatch: true,
      stdoutValue: parity.stdoutValue,
      stdoutSha256: parity.stdoutSha256,
      amuSourceSha256: sha256File(join(suiteDir, spec.kotobaFile)),
      cSourceSha256: sha256File(join(suiteDir, spec.cFile)),
      amuBinaryBytes: r.amuBinaryBytes,
      cBinaryBytes: r.cBinaryBytes,
      sizeRatioAmuOverC: round6(sizeRatioAmuOverC),
      amu: amuStats,
      c: cStats,
      ratioAmuOverC: round6(ratioAmuOverC),
      cOverAmuSpeedup: round6(cOverAmuSpeedup),
    };
    if (parsedReport.fuelConsumed !== null) {
      entry.fuelConsumed = parsedReport.fuelConsumed;
    }
    kernelResults.push(entry);
  }

  return {
    targetIsa: "x86_64-linux",
    executionHost: sshHost,
    host: payload.host,
    toolchains: {
      amuCliPath: "bin/amu-linux-x86_64",
      amuCliResolvedPath: amuResolved.startsWith(REPO_ROOT)
        ? amuResolved.slice(REPO_ROOT.length + 1)
        : amuResolved,
      amuCliSha256: amuSha256,
      amuCompileFlags: ["compile", "<src>", "--target", "x86_64-linux", "--output", "<out>", "--format", "static"],
      clangPath,
      clangVersion: payload.clangVersion,
      clangFlags,
      nodeVersion: payload.nodeVersion,
    },
    config: {
      warmupIterations,
      measuredIterations,
      kernelCount: kernelResults.length,
    },
    summary: summarizeKernels(kernelResults),
    kernels: kernelResults,
  };
}

export interface DualIsaOptions extends RunOptions {
  sshHost?: string;
  linuxAmuCliPath?: string;
  linuxClangPath?: string;
}

export function runDualIsaGad(options: DualIsaOptions = {}): DualIsaEmbenchReceipt {
  const outputPath = options.outputPath ?? DEFAULT_RECEIPT_PATH;
  const armRun = runLocalIsa(options);
  const x86Run = runLinuxX86OnGad({
    sshHost: options.sshHost,
    manifestPath: options.manifestPath,
    suiteDir: options.suiteDir,
    linuxAmuCliPath: options.linuxAmuCliPath,
    clangPath: options.linuxClangPath,
    warmupIterations: options.warmupIterations,
    measuredIterations: options.measuredIterations,
  });

  if (armRun.kernels.length !== x86Run.kernels.length) {
    throw new Error(
      `Cross-ISA kernel count mismatch: aarch64-macos=${armRun.kernels.length}, x86_64-linux=${x86Run.kernels.length}`,
    );
  }
  for (let i = 0; i < armRun.kernels.length; i++) {
    const a = armRun.kernels[i];
    const x = x86Run.kernels[i];
    if (a.id !== x.id || a.stdoutValue !== x.stdoutValue || a.stdoutSha256 !== x.stdoutSha256) {
      throw new Error(
        `CROSS_ISA_PARITY_MISMATCH for kernel '${a.id}': aarch64-macos='${a.stdoutValue}' vs x86_64-linux='${x.stdoutValue}'`,
      );
    }
  }

  const receipt: DualIsaEmbenchReceipt = {
    schemaVersion: "amu.release-cli-embench.receipt.v2",
    generatedAt: new Date().toISOString(),
    gitSha: safeGit(["rev-parse", "HEAD"]),
    gitBranch: safeGit(["rev-parse", "--abbrev-ref", "HEAD"]),
    honestyNotice: HONESTY_NOTICE,
    host: armRun.host,
    toolchains: armRun.toolchains,
    config: armRun.config,
    summary: armRun.summary,
    dualIsaSummary: {
      allIsaParityPassed: armRun.summary.allParityPassed && x86Run.summary.allParityPassed,
      crossIsaStdoutExactMatch: true,
      isas: {
        "aarch64-macos": {
          executionHost: armRun.executionHost,
          cpuModel: armRun.host.cpuModel,
          allParityPassed: armRun.summary.allParityPassed,
          unweightedGeoMeanAmuOverC: armRun.summary.unweightedGeoMeanAmuOverC,
          weightedGeoMeanAmuOverC: armRun.summary.weightedGeoMeanAmuOverC,
          unweightedGeoMeanSizeAmuOverC: armRun.summary.unweightedGeoMeanSizeAmuOverC,
        },
        "x86_64-linux": {
          executionHost: x86Run.executionHost,
          cpuModel: x86Run.host.cpuModel,
          allParityPassed: x86Run.summary.allParityPassed,
          unweightedGeoMeanAmuOverC: x86Run.summary.unweightedGeoMeanAmuOverC,
          weightedGeoMeanAmuOverC: x86Run.summary.weightedGeoMeanAmuOverC,
          unweightedGeoMeanSizeAmuOverC: x86Run.summary.unweightedGeoMeanSizeAmuOverC,
        },
      },
    },
    isaRuns: {
      "aarch64-macos": armRun,
      "x86_64-linux": x86Run,
    },
    kernels: armRun.kernels,
  };

  if (options.writeReceipt !== false) {
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  }
  return receipt;
}

export function parseCliArgs(argv: string[]): {
  mode: "dry-run" | "run" | "linux-gad" | "dual-isa-gad";
  iterations?: number;
  warmup?: number;
  outputPath?: string;
  sshHost?: string;
} {
  let mode: "dry-run" | "run" | "linux-gad" | "dual-isa-gad" | null = null;
  let iterations: number | undefined;
  let warmup: number | undefined;
  let outputPath: string | undefined;
  let sshHost: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      mode = "dry-run";
    } else if (arg === "--run") {
      mode = "run";
    } else if (arg === "--linux-gad") {
      mode = "linux-gad";
    } else if (arg === "--dual-isa-gad") {
      mode = "dual-isa-gad";
    } else if (arg === "--ssh-host") {
      sshHost = argv[++i];
      if (!sshHost) {
        throw new Error("--ssh-host requires a hostname");
      }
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
      throw new Error(
        `Unknown argument: ${arg}. Use --dry-run, --run, --linux-gad, or --dual-isa-gad.`,
      );
    }
  }

  if (mode === null) {
    throw new Error("Missing mode flag: specify --dry-run, --run, --linux-gad, or --dual-isa-gad");
  }
  return { mode, iterations, warmup, outputPath, sshHost };
}

function printKernelTable(label: string, kernels: readonly KernelResult[]): void {
  process.stdout.write(`=== ${label} (${kernels.length} kernels) ===\n`);
  for (const k of kernels) {
    process.stdout.write(
      `${k.id.padEnd(15)} amu=${k.amu.medianMs.toFixed(2)}ms (min=${k.amu.minMs.toFixed(2)}, p95=${k.amu.p95Ms.toFixed(2)})  ` +
        `c=${k.c.medianMs.toFixed(2)}ms (min=${k.c.minMs.toFixed(2)}, p95=${k.c.p95Ms.toFixed(2)})  ` +
        `amu/c=${k.ratioAmuOverC.toFixed(3)}x  parity=${k.stdoutExactMatch}\n`,
    );
  }
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.mode === "dry-run") {
    const report = runDryRun();
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else if (parsed.mode === "run") {
    const receipt = runSuite({
      measuredIterations: parsed.iterations,
      warmupIterations: parsed.warmup,
      outputPath: parsed.outputPath,
    });
    process.stdout.write(`${JSON.stringify(receipt.summary, null, 2)}\n`);
    printKernelTable(`${receipt.host.arch}-${receipt.host.platform}`, receipt.kernels);
  } else if (parsed.mode === "linux-gad") {
    const linuxRun = runLinuxX86OnGad({
      sshHost: parsed.sshHost,
      measuredIterations: parsed.iterations,
      warmupIterations: parsed.warmup,
    });
    process.stdout.write(`${JSON.stringify(linuxRun.summary, null, 2)}\n`);
    printKernelTable(`x86_64-linux (${linuxRun.executionHost})`, linuxRun.kernels);
  } else {
    const receipt = runDualIsaGad({
      sshHost: parsed.sshHost,
      measuredIterations: parsed.iterations,
      warmupIterations: parsed.warmup,
      outputPath: parsed.outputPath,
    });
    process.stdout.write(`${JSON.stringify(receipt.dualIsaSummary, null, 2)}\n`);
    printKernelTable("aarch64-macos (local)", receipt.isaRuns["aarch64-macos"].kernels);
    printKernelTable(
      `x86_64-linux (${receipt.isaRuns["x86_64-linux"].executionHost})`,
      receipt.isaRuns["x86_64-linux"].kernels,
    );
  }
}
