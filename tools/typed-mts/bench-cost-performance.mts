// KOTOBA-1102 / KOTOBA-1034: cost-performance benchmark for tools/typed-mts/.
// Fills the design-default@2026-12-18.2 cost-performance measurement gap with
// reproducible raw JSON timings, sizes, peak RSS, and SHA-256 digests.
//
// Usage:
//   AMU_TSC_BIN=/path/to/tsc node tools/typed-mts/bench-cost-performance.mts \
//     [--runs 7] [--warmup 2] [--real-sdk-dir /path/to/scratch] \
//     [--out tools/typed-mts/benchmarks/cost-performance-20261227.json]

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, platform, arch, release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { lowerPureForm } from "./lowering.mts";
import { lookupOriginalPosition } from "./sourcemap.mts";
import { findTscBin, remapDiagnostics } from "./tsc-check.mts";

const here = dirname(fileURLToPath(import.meta.url));
const testdataDir = join(here, "testdata");
const FIXTURES = [
  "parity.kotoba",
  "e1-property-typo.kotoba",
  "e2-filter-type.kotoba",
  "e3-action-arg-type.kotoba",
] as const;

interface Stats {
  min: number;
  median: number;
  max: number;
  mean: number;
  samplesMs: number[];
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function summarizeMs(samples: number[]): Stats {
  const sorted = samples.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const mean = sorted.reduce((acc, v) => acc + v, 0) / sorted.length;
  return {
    min: round3(sorted[0]!),
    median: round3(median),
    max: round3(sorted[sorted.length - 1]!),
    mean: round3(mean),
    samplesMs: samples.map(round3),
  };
}

function sha256Bytes(buf: Buffer | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

function parseArgs(argv: string[]): { runs: number; warmup: number; realSdkDir: string | null; outPath: string | null } {
  let runs = 7;
  let warmup = 2;
  let realSdkDir: string | null = null;
  let outPath: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--runs") runs = Number(argv[++i]);
    else if (a === "--warmup") warmup = Number(argv[++i]);
    else if (a === "--real-sdk-dir") realSdkDir = argv[++i] ?? null;
    else if (a === "--out") outPath = argv[++i] ?? null;
    else throw new Error(`Unknown flag: ${a}`);
  }
  if (!Number.isInteger(runs) || runs < 5) throw new Error(`--runs must be an integer >= 5, got ${runs}`);
  if (!Number.isInteger(warmup) || warmup < 1) throw new Error(`--warmup must be an integer >= 1, got ${warmup}`);
  return {
    runs,
    warmup,
    realSdkDir: realSdkDir ? resolve(realSdkDir) : null,
    outPath: outPath ? resolve(outPath) : null,
  };
}

function runTscRaw(tscBin: string, mtsPath: string, cwd: string): { exitCode: number; rawOutput: string } {
  let exitCode = 0;
  let rawOutput = "";
  try {
    rawOutput = execFileSync(
      tscBin,
      [
        "--noEmit", "--strict",
        "--target", "ES2022", "--lib", "ES2022",
        "--module", "NodeNext", "--moduleResolution", "NodeNext",
        "--skipLibCheck", "--allowImportingTsExtensions", "--resolveJsonModule",
        "--pretty", "false",
        mtsPath,
      ],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (err) {
    const e = err as { status?: number | null; stdout?: string; stderr?: string };
    exitCode = typeof e.status === "number" ? e.status : 1;
    rawOutput = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim();
  }
  return { exitCode, rawOutput };
}

function measureLoweringPeakRssBytes(fixturePaths: string[]): number {
  const script = `
    import { readFileSync } from "node:fs";
    import { basename } from "node:path";
    import { lowerPureForm } from ${JSON.stringify(join(here, "lowering.mts"))};
    const files = JSON.parse(process.argv[1]);
    for (const f of files) {
      lowerPureForm({ sourceText: readFileSync(f, "utf8"), sourcePath: basename(f), profile: "restricted-mts" });
    }
    process.stdout.write(String(process.resourceUsage().maxRSS * 1024));
  `;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script, JSON.stringify(fixturePaths)], {
    encoding: "utf8",
  });
  return Number(out.trim());
}

function measureTscPeakRssBytes(tscBin: string, mtsPath: string, cwd: string): number {
  const rssFile = join(cwd, ".peak-rss.txt");
  const script = `
    import { writeFileSync } from "node:fs";
    import { pathToFileURL } from "node:url";
    const tscBin = process.argv[1];
    const mtsPath = process.argv[2];
    const rssFile = process.argv[3];
    process.argv = [process.execPath, tscBin, "--noEmit", "--strict", "--target", "ES2022", "--lib", "ES2022", "--module", "NodeNext", "--moduleResolution", "NodeNext", "--skipLibCheck", "--allowImportingTsExtensions", "--resolveJsonModule", "--pretty", "false", mtsPath];
    process.on("exit", () => {
      writeFileSync(rssFile, String(process.resourceUsage().maxRSS * 1024), "utf8");
    });
    await import(pathToFileURL(tscBin).href);
  `;
  try {
    execFileSync(process.execPath, ["--input-type=module", "-e", script, tscBin, mtsPath, rssFile], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    // Expected non-zero exit for E1/E2/E3; exit hook still wrote peak RSS.
  }
  const rss = Number(readFileSync(rssFile, "utf8").trim());
  rmSync(rssFile, { force: true });
  return rss;
}

function measureAllSegments(map: ReturnType<typeof lowerPureForm>["map"]): number {
  const lines = map.mappings.split(";");
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]) continue;
    lookupOriginalPosition(map, i + 1, 1);
    count++;
  }
  return count;
}

function main(): void {
  const { runs, warmup, realSdkDir, outPath } = parseArgs(process.argv.slice(2));
  const tscBin = findTscBin();
  if (!tscBin) {
    throw new Error("tsc binary unavailable; set AMU_TSC_BIN to TypeScript bin/tsc");
  }
  const tscVersion = execFileSync(tscBin, ["--version"], { encoding: "utf8" }).trim();

  const scratch = mkdtempSync(join(tmpdir(), "amu-typed-mts-bench-"));
  try {
    const offlineFixturePath = join(testdataDir, "osdk-real-shape-fixture.mts");
    const offlineFixtureText = readFileSync(offlineFixturePath, "utf8");
    writeFileSync(join(scratch, "osdk-real-shape-fixture.mts"), offlineFixtureText, "utf8");

    const fixturePaths = FIXTURES.map((f) => join(testdataDir, f));
    const loweringPeakRssBytes = measureLoweringPeakRssBytes(fixturePaths);

    const perFixture: Record<string, unknown> = {};
    let totalInputBytes = 0;
    let totalMtsBytes = 0;
    let totalMapBytes = 0;
    let totalLoweringMedianMs = 0;
    let totalOfflineTscMedianMs = 0;
    let totalRealSdkTscMedianMs = 0;
    let totalSourceMapReverseMapMedianMs = 0;
    let maxOfflineTscPeakRssBytes = 0;
    let maxRealSdkTscPeakRssBytes = 0;

    const realSdkAvailable =
      realSdkDir !== null &&
      existsSync(join(realSdkDir, "osdk-real-adapter.mts")) &&
      existsSync(join(realSdkDir, "probe"));

    for (const fixtureName of FIXTURES) {
      const fixturePath = join(testdataDir, fixtureName);
      const sourceText = readFileSync(fixturePath, "utf8");
      const inputBytes = Buffer.byteLength(sourceText, "utf8");
      const inputSha256 = sha256Bytes(sourceText);

      // Warmup + measure lowering
      for (let i = 0; i < warmup; i++) {
        lowerPureForm({ sourceText, sourcePath: fixtureName, profile: "restricted-mts" });
      }
      const loweringSamples: number[] = [];
      let lowered!: ReturnType<typeof lowerPureForm>;
      for (let i = 0; i < runs; i++) {
        const t0 = performance.now();
        lowered = lowerPureForm({ sourceText, sourcePath: fixtureName, profile: "restricted-mts" });
        loweringSamples.push(performance.now() - t0);
      }

      const generatedMtsBytes = Buffer.byteLength(lowered.mtsSource, "utf8");
      const generatedMapBytes = Buffer.byteLength(lowered.mapJson, "utf8");
      const generatedMtsSha256 = sha256Bytes(lowered.mtsSource);
      const generatedMapSha256 = sha256Bytes(lowered.mapJson);

      // Offline real-shape fixture tsc check
      const base = fixtureName.replace(/\.kotoba$/, "");
      const offlineMtsPath = join(scratch, `${base}.mts`);
      const offlineRewritten = lowered.mtsSource.replaceAll("@osdk/client", "./osdk-real-shape-fixture.mts");
      writeFileSync(offlineMtsPath, offlineRewritten, "utf8");
      writeFileSync(`${offlineMtsPath}.map`, lowered.mapJson, "utf8");

      let lastTsc!: { exitCode: number; rawOutput: string };
      for (let i = 0; i < warmup; i++) {
        lastTsc = runTscRaw(tscBin, offlineMtsPath, scratch);
      }
      const offlineTscSamples: number[] = [];
      for (let i = 0; i < runs; i++) {
        const t0 = performance.now();
        lastTsc = runTscRaw(tscBin, offlineMtsPath, scratch);
        offlineTscSamples.push(performance.now() - t0);
      }
      const offlineTscPeakRssBytes = measureTscPeakRssBytes(tscBin, offlineMtsPath, scratch);
      maxOfflineTscPeakRssBytes = Math.max(maxOfflineTscPeakRssBytes, offlineTscPeakRssBytes);

      // SourceMap reverse-map elapsed ms
      const absOfflineMts = resolve(offlineMtsPath);
      for (let i = 0; i < warmup; i++) {
        remapDiagnostics(lastTsc.rawOutput, absOfflineMts, scratch, lowered.map);
      }
      const reverseMapSamples: number[] = [];
      let diagnosticCount = 0;
      for (let i = 0; i < runs; i++) {
        const t0 = performance.now();
        const diags = remapDiagnostics(lastTsc.rawOutput, absOfflineMts, scratch, lowered.map);
        reverseMapSamples.push(performance.now() - t0);
        diagnosticCount = diags.length;
      }

      // Full segment lookup elapsed ms (measures SourceMap lookup even for 0-error parity.kotoba)
      for (let i = 0; i < warmup; i++) {
        measureAllSegments(lowered.map);
      }
      const lookupAllSamples: number[] = [];
      let mappedLineCount = 0;
      for (let i = 0; i < runs; i++) {
        const t0 = performance.now();
        mappedLineCount = measureAllSegments(lowered.map);
        lookupAllSamples.push(performance.now() - t0);
      }

      let realSdkTscStats: Stats | null = null;
      let realSdkTscPeakRssBytes: number | null = null;
      if (realSdkAvailable && realSdkDir) {
        const realMtsPath = join(realSdkDir, "probe", `${base}.mts`);
        for (let i = 0; i < warmup; i++) {
          runTscRaw(tscBin, realMtsPath, realSdkDir);
        }
        const realSamples: number[] = [];
        for (let i = 0; i < runs; i++) {
          const t0 = performance.now();
          runTscRaw(tscBin, realMtsPath, realSdkDir);
          realSamples.push(performance.now() - t0);
        }
        realSdkTscStats = summarizeMs(realSamples);
        realSdkTscPeakRssBytes = measureTscPeakRssBytes(tscBin, realMtsPath, realSdkDir);
        maxRealSdkTscPeakRssBytes = Math.max(maxRealSdkTscPeakRssBytes, realSdkTscPeakRssBytes);
        totalRealSdkTscMedianMs += realSdkTscStats.median;
      }

      const loweringStats = summarizeMs(loweringSamples);
      const offlineTscStats = summarizeMs(offlineTscSamples);
      const reverseMapStats = summarizeMs(reverseMapSamples);
      const lookupAllStats = summarizeMs(lookupAllSamples);

      totalInputBytes += inputBytes;
      totalMtsBytes += generatedMtsBytes;
      totalMapBytes += generatedMapBytes;
      totalLoweringMedianMs += loweringStats.median;
      totalOfflineTscMedianMs += offlineTscStats.median;
      totalSourceMapReverseMapMedianMs += reverseMapStats.median;

      perFixture[fixtureName] = {
        inputBytes,
        inputSha256,
        sourceBlockCid: lowered.sourceBlockCid,
        generatedMtsBytes,
        generatedMtsSha256,
        generatedMapBytes,
        generatedMapSha256,
        diagnosticCount,
        mappedLineCount,
        loweringWallMs: loweringStats,
        tscOfflineStrictWallMs: offlineTscStats,
        tscOfflinePeakRssBytes: offlineTscPeakRssBytes,
        tscRealSdkStrictWallMs: realSdkTscStats,
        tscRealSdkPeakRssBytes: realSdkTscPeakRssBytes,
        sourceMapReverseMapWallMs: reverseMapStats,
        sourceMapLookupAllLinesWallMs: lookupAllStats,
      };
    }

    const cpuList = cpus();
    const report = {
      schema: "amu.typed-mts-cost-performance.v1",
      issue: "KOTOBA-1102",
      relatedIssue: "KOTOBA-1034",
      designPolicy: "design-default@2026-12-18.2",
      measurementStatus: "measured",
      proposalOnly: true,
      grantsAuthority: false,
      measuredAt: new Date().toISOString(),
      warmupRuns: warmup,
      measuredRuns: runs,
      environment: {
        platform: platform(),
        arch: arch(),
        release: release(),
        cpuModel: cpuList[0]?.model ?? "unknown",
        cpuCount: cpuList.length,
        nodeVersion: process.version,
        tscVersion,
      },
      processPeakRssBytes: {
        loweringAllFourFixtures: loweringPeakRssBytes,
        tscOfflineMaxAcrossFixtures: maxOfflineTscPeakRssBytes,
        tscRealSdkMaxAcrossFixtures: realSdkAvailable ? maxRealSdkTscPeakRssBytes : null,
      },
      totals: {
        fixtureCount: FIXTURES.length,
        totalInputBytes,
        totalGeneratedMtsBytes: totalMtsBytes,
        totalGeneratedMapBytes: totalMapBytes,
        sumLoweringMedianMs: round3(totalLoweringMedianMs),
        sumTscOfflineStrictMedianMs: round3(totalOfflineTscMedianMs),
        sumTscRealSdkStrictMedianMs: realSdkAvailable ? round3(totalRealSdkTscMedianMs) : null,
        sumSourceMapReverseMapMedianMs: round3(totalSourceMapReverseMapMedianMs),
      },
      offlineFixtureSha256: sha256Bytes(offlineFixtureText),
      fixtures: perFixture,
      reproductionSteps: [
        "1. Prepare an isolated scratch directory with exact-pinned @osdk/maker@0.103.0, @osdk/generator@2.107.0, @osdk/client@2.107.0, @osdk/api@2.107.0, @osdk/generator-converters.ontologyir@2.107.0, typescript@5.8.3.",
        "2. Run: node tools/typed-mts/verify-real-sdk.mts --sdk-dir \"$SCRATCH\" --out tools/typed-mts/testdata/real-sdk-evidence.json",
        "3. Run: AMU_TSC_BIN=\"$SCRATCH/node_modules/typescript/bin/tsc\" node tools/typed-mts/bench-cost-performance.mts --runs 7 --warmup 2 --real-sdk-dir \"$SCRATCH\" --out tools/typed-mts/benchmarks/cost-performance-20261227.json",
      ],
    };

    const json = `${JSON.stringify(report, null, 2)}\n`;
    if (outPath) {
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, json, "utf8");
      console.log(`Wrote cost-performance benchmark to ${outPath} (${Buffer.byteLength(json, "utf8")} bytes)`);
    }
    console.log(json);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

main();
