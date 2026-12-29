// KOTOBA-1034 Slice S-A: tsc --noEmit --strict diagnostic reverse mapping.
//
// Diagnostics are received at generated .mts positions and mapped back to
// source .kotoba (line, column) through the emitted v3 SourceMap. A
// diagnostic with no mapping segment is a :generated-wrapper-error, never a
// :user-source-error. The runner locates a tsc binary without network
// installs: $AMU_TSC_BIN, then node_modules/.bin/tsc under the repo root or
// the current directory, then a TypeScript compiler resolved from the
// prototype workspace read-only. If none is available the check is reported
// as skipped, never as passed.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { lookupOriginalPosition, type SourceMapV3 } from "./sourcemap.mts";

export type DiagnosticClass = "user-source-error" | "generated-wrapper-error";

export interface RemappedDiagnostic {
  generatedFile: string;
  generatedLine: number;
  generatedColumn: number;
  code: string;
  message: string;
  diagnosticClass: DiagnosticClass;
  originalFile: string | null;
  originalLine: number | null;
  originalColumn: number | null;
}

export interface TscCheckResult {
  skipped: boolean;
  skipReason: string | null;
  exitCode: number;
  diagnostics: RemappedDiagnostic[];
  rawOutput: string;
  tscPath: string | null;
}

const moduleDir = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(moduleDir, "..", "..");

export function findTscBin(): string | null {
  const envBin = process.env.AMU_TSC_BIN;
  if (envBin && existsSync(envBin)) return envBin;
  const candidates = [
    join(moduleDir, "node_modules/typescript/bin/tsc"),
    join(moduleDir, "node_modules/.bin/tsc"),
    join(REPO_ROOT, "node_modules/.bin/tsc"),
    join(process.cwd(), "node_modules/.bin/tsc"),
    "/Volumes/Extreme SSD/workspaces/kanji/itonami-agent-sform-osdk/node_modules/typescript/bin/tsc",
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

export function classifyDiagnostic(mapped: boolean): DiagnosticClass {
  return mapped ? "user-source-error" : "generated-wrapper-error";
}

export function remapDiagnostics(rawOutput: string, generatedAbsPath: string, cwd: string, sourceMap: SourceMapV3 | null): RemappedDiagnostic[] {
  const diagnostics: RemappedDiagnostic[] = [];
  const lineRe = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.+)$/;
  for (const line of rawOutput.split(/\r?\n/)) {
    const m = line.match(lineRe);
    if (!m) continue;
    const genLine = Number(m[2]);
    const genCol = Number(m[3]);
    let originalFile: string | null = null;
    let originalLine: number | null = null;
    let originalColumn: number | null = null;
    let mapped = false;
    if (sourceMap && resolve(cwd, m[1]!) === generatedAbsPath) {
      const pos = lookupOriginalPosition(sourceMap, genLine, genCol);
      if (pos) {
        mapped = true;
        originalFile = pos.source;
        originalLine = pos.line;
        originalColumn = pos.column;
      }
    }
    diagnostics.push({
      generatedFile: m[1]!,
      generatedLine: genLine,
      generatedColumn: genCol,
      code: m[4]!,
      message: m[5]!,
      diagnosticClass: classifyDiagnostic(mapped),
      originalFile,
      originalLine,
      originalColumn,
    });
  }
  return diagnostics;
}

export function runTscStrict(args: {
  mtsPath: string;
  cwd: string;
  sourceMap: SourceMapV3;
}): TscCheckResult {
  const tscBin = findTscBin();
  if (!tscBin) {
    return {
      skipped: true,
      skipReason: "tsc binary unavailable (set AMU_TSC_BIN or install typescript); check NOT run, not passed",
      exitCode: -1,
      diagnostics: [],
      rawOutput: "",
      tscPath: null,
    };
  }
  const tscArgs = [
    "--noEmit",
    "--strict",
    "--target", "ES2022",
    "--lib", "ES2022",
    "--module", "NodeNext",
    "--moduleResolution", "NodeNext",
    "--skipLibCheck",
    "--allowImportingTsExtensions",
    "--resolveJsonModule",
    "--types", "node",
    "--pretty", "false",
    args.mtsPath,
  ];
  let exitCode = 0;
  let rawOutput = "";
  try {
    rawOutput = execFileSync(tscBin, tscArgs, {
      cwd: args.cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const e = err as { status?: number | null; stdout?: string; stderr?: string };
    exitCode = typeof e.status === "number" ? e.status : 1;
    rawOutput = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim();
  }
  const generatedAbs = resolve(args.cwd, args.mtsPath);
  const diagnostics = remapDiagnostics(rawOutput, generatedAbs, args.cwd, args.sourceMap);
  return { skipped: false, skipReason: null, exitCode, diagnostics, rawOutput, tscPath: tscBin };
}

// Convenience for tests and the CLI: read a .mts.map sidecar next to a .mts.
export function loadSourceMap(mapPath: string): SourceMapV3 {
  return JSON.parse(readFileSync(mapPath, "utf8")) as SourceMapV3;
}
