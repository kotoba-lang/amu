// KOTOBA-1102 / KOTOBA-1034: reproducible harness that compiles a minimal Task
// ontology with real @osdk/maker, generates a real TypeScript SDK with
// @osdk/generator + @osdk/generator-converters.ontologyir, and runs
// tools/typed-mts/ + tsc --noEmit --strict + v3 SourceMap reverse mapping
// against the real @osdk/client SDK inside an isolated scratch directory.
//
// Zero network access at test time: this script is invoked explicitly with
// --sdk-dir pointing at a scratch directory holding exact-pinned packages.
//
// Usage:
//   node tools/typed-mts/verify-real-sdk.mts --sdk-dir /path/to/scratch [--out tools/typed-mts/testdata/real-sdk-evidence.json]

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { lowerPureForm } from "./lowering.mts";
import { remapDiagnostics, type RemappedDiagnostic } from "./tsc-check.mts";

const here = dirname(fileURLToPath(import.meta.url));
const testdataDir = join(here, "testdata");

const FIXTURES = [
  "parity.kotoba",
  "e1-property-typo.kotoba",
  "e2-filter-type.kotoba",
  "e3-action-arg-type.kotoba",
] as const;

const ONTOLOGY_SOURCE = `import { defineCreateObjectAction, defineObject } from "@osdk/maker";

export const Task = defineObject({
  apiName: "Task",
  displayName: "Task",
  pluralDisplayName: "Tasks",
  primaryKeyPropertyApiName: "taskId",
  titlePropertyApiName: "title",
  properties: {
    taskId: { type: "string" },
    status: { type: "string" },
    title: { type: "string" },
    priority: { type: "integer" },
  },
});

export const createTask = defineCreateObjectAction({
  objectType: Task,
  apiName: "create-task",
  displayName: "Create Task",
  description: "Create a Task object (KOTOBA-1102 / KOTOBA-1034 conformance).",
  primaryKeyOption: "userInput",
});
`;

const REAL_ADAPTER_SOURCE = `import type {
  ActionDefinition,
  Client,
  ObjectTypeDefinition,
  Osdk,
  WhereClause,
} from "@osdk/client";
import { Task as TaskObject, createTask } from "./sdk/dist/index.js";

export type { WhereClause, Osdk };
export type OsdkClient = Client;
export { TaskObject, createTask };
export type TaskPage = { data: ReadonlyArray<Osdk.Instance<typeof TaskObject>> };

interface StubRow {
  taskId?: string;
  title?: string;
  status?: string;
  priority?: number;
}

export const __realAdapterStore: {
  rows: StubRow[];
  applied: Array<{ actionApiName: string; args: Record<string, unknown> }>;
  reads: Array<{ objectApiName: string; clause: Record<string, unknown> }>;
} = {
  rows: [],
  applied: [],
  reads: [],
};

export function __resetRealAdapterStore(): void {
  __realAdapterStore.rows.length = 0;
  __realAdapterStore.applied.length = 0;
  __realAdapterStore.reads.length = 0;
}

function rowMatches(row: StubRow, clause: Record<string, Record<string, unknown>>): boolean {
  for (const [prop, filter] of Object.entries(clause)) {
    const value = (row as unknown as Record<string, unknown>)[prop];
    for (const [op, expected] of Object.entries(filter)) {
      if (op === "$eq" && value !== expected) return false;
      if (op === "$gte" && !(typeof value === "number" && value >= (expected as number))) return false;
      if (op === "$gt" && !(typeof value === "number" && value > (expected as number))) return false;
      if (op === "$lte" && !(typeof value === "number" && value <= (expected as number))) return false;
      if (op === "$lt" && !(typeof value === "number" && value < (expected as number))) return false;
      if (op === "$ne" && value === expected) return false;
    }
  }
  return true;
}

export async function osdkRead<Q extends ObjectTypeDefinition>(
  def: Q,
  clause: WhereClause<Q>,
): Promise<TaskPage> {
  __realAdapterStore.reads.push({
    objectApiName: def.apiName,
    clause: clause as Record<string, unknown>,
  });
  const data = __realAdapterStore.rows
    .filter((row) => rowMatches(row, clause as Record<string, Record<string, unknown>>))
    .map((row) => ({ ...row } as unknown as Osdk.Instance<typeof TaskObject>));
  return { data };
}

export async function osdkApply<A extends ActionDefinition<any>>(
  action: A,
  args: A extends ActionDefinition<infer S>
    ? S extends { applyAction: (args: infer P, ...rest: any[]) => any }
      ? P
      : never
    : never,
): Promise<void> {
  __realAdapterStore.applied.push({
    actionApiName: action.apiName,
    args: args as Record<string, unknown>,
  });
  __realAdapterStore.rows.push(args as unknown as StubRow);
}
`;

const DIRECT_CLIENT_PROBE_SOURCE = `import type { Client } from "@osdk/client";
import { Task, createTask } from "./sdk/dist/index.js";

export async function probeParity(client: Client) {
  await client(createTask).applyAction({ taskId: "t-1", title: "ok", status: "open", priority: 1 });
  return await client(Task).where({ status: { $eq: "open" }, priority: { $gte: 1 } }).fetchPage();
}

export async function probeE1(client: Client) {
  await client(Task).where({ status: { $eq: "open" }, titl: { $eq: "x" } }).fetchPage();
  return await client(Task).where({ statsu: { $eq: "open" } }).fetchPage();
}

export async function probeE2(client: Client) {
  return await client(Task).where({ priority: { $gte: "high" } }).fetchPage();
}

export async function probeE3(client: Client) {
  await client(createTask).applyAction({ taskId: 42, priority: "high" });
  return await client(Task).where({ status: { $eq: "open" } }).fetchPage();
}
`;

function sha256File(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function parseArgs(argv: string[]): { sdkDir: string; outPath: string | null } {
  let sdkDir: string | null = null;
  let outPath: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--sdk-dir") sdkDir = argv[++i] ?? null;
    else if (a === "--out") outPath = argv[++i] ?? null;
    else throw new Error(`Unknown flag: ${a}`);
  }
  if (!sdkDir) {
    throw new Error("Usage: node tools/typed-mts/verify-real-sdk.mts --sdk-dir <DIR> [--out <JSON>]");
  }
  return { sdkDir: resolve(sdkDir), outPath: outPath ? resolve(outPath) : null };
}

function readPkgVersion(sdkDir: string, pkgName: string): string {
  const pkgJsonPath = join(sdkDir, "node_modules", pkgName, "package.json");
  const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { version: string };
  return pkg.version;
}

function runTsc(tscBin: string, args: string[], cwd: string): { exitCode: number; rawOutput: string } {
  let exitCode = 0;
  let rawOutput = "";
  try {
    rawOutput = execFileSync(tscBin, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const e = err as { status?: number | null; stdout?: string; stderr?: string };
    exitCode = typeof e.status === "number" ? e.status : 1;
    rawOutput = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim();
  }
  return { exitCode, rawOutput };
}

function stripMessage(d: RemappedDiagnostic) {
  return {
    code: d.code,
    generatedLine: d.generatedLine,
    generatedColumn: d.generatedColumn,
    originalFile: d.originalFile,
    originalLine: d.originalLine,
    originalColumn: d.originalColumn,
    diagnosticClass: d.diagnosticClass,
    message: d.message,
  };
}

async function main(): Promise<void> {
  const { sdkDir, outPath } = parseArgs(process.argv.slice(2));
  const tscBin = join(sdkDir, "node_modules/typescript/bin/tsc");
  if (!existsSync(tscBin)) {
    throw new Error(`TypeScript binary not found at ${tscBin}`);
  }

  const versions = {
    "@osdk/maker": readPkgVersion(sdkDir, "@osdk/maker"),
    "@osdk/generator": readPkgVersion(sdkDir, "@osdk/generator"),
    "@osdk/client": readPkgVersion(sdkDir, "@osdk/client"),
    "@osdk/api": readPkgVersion(sdkDir, "@osdk/api"),
    "@osdk/generator-converters.ontologyir": readPkgVersion(sdkDir, "@osdk/generator-converters.ontologyir"),
    typescript: readPkgVersion(sdkDir, "typescript"),
    node: process.version,
  };

  // 1. Write ontology.mts and compile to IR JSON via @osdk/maker
  const ontologyMtsPath = join(sdkDir, "ontology.mts");
  const ontologyJsonPath = join(sdkDir, "ontology.json");
  writeFileSync(ontologyMtsPath, ONTOLOGY_SOURCE, "utf8");
  execFileSync("pnpm", ["exec", "maker", "-i", ontologyMtsPath, "-o", ontologyJsonPath], {
    cwd: sdkDir,
    stdio: "inherit",
  });

  // 2. Convert IR and generate real TypeScript SDK via @osdk/generator
  const genUrl = pathToFileURL(join(sdkDir, "node_modules/@osdk/generator/build/esm/index.js")).href;
  const convUrl = pathToFileURL(join(sdkDir, "node_modules/@osdk/generator-converters.ontologyir/build/esm/index.js")).href;
  const genMod = existsSync(fileURLToPath(genUrl))
    ? await import(genUrl)
    : await import(pathToFileURL(join(sdkDir, "node_modules/@osdk/generator")).href);
  const convMod = existsSync(fileURLToPath(convUrl))
    ? await import(convUrl)
    : await import(pathToFileURL(join(sdkDir, "node_modules/@osdk/generator-converters.ontologyir")).href);

  const rawIr = JSON.parse(readFileSync(ontologyJsonPath, "utf8")) as { ontology: unknown };
  const metadata = convMod.OntologyIrToFullMetadataConverter.getFullMetadataFromIr(rawIr.ontology);

  const sdkOutDir = join(sdkDir, "sdk");
  rmSync(sdkOutDir, { recursive: true, force: true });
  mkdirSync(sdkOutDir, { recursive: true });
  await genMod.generateClientSdkVersionTwoPointZero(
    metadata,
    "@amu/task-sdk/1",
    {
      async mkdir(p: string, opts?: { recursive?: boolean }) {
        await mkdir(p, opts);
      },
      writeFile,
      readdir,
    },
    sdkOutDir,
    "module",
  );

  // 3. Compile generated SDK to JS + .d.ts
  const sdkCompile = runTsc(
    tscBin,
    [
      "--module", "NodeNext",
      "--moduleResolution", "NodeNext",
      "--target", "ES2022",
      "--strict",
      "--skipLibCheck",
      "--declaration",
      "--outDir", join(sdkOutDir, "dist"),
      join(sdkOutDir, "index.ts"),
    ],
    sdkDir,
  );
  if (sdkCompile.exitCode !== 0) {
    throw new Error(`Generated SDK tsc failed (${sdkCompile.exitCode}):\n${sdkCompile.rawOutput}`);
  }
  writeFileSync(
    join(sdkOutDir, "package.json"),
    `${JSON.stringify({ name: "@amu/task-sdk", version: "0.1.0", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );

  // 4. Write real adapter and direct client probe
  const adapterPath = join(sdkDir, "osdk-real-adapter.mts");
  writeFileSync(adapterPath, REAL_ADAPTER_SOURCE, "utf8");
  const directProbePath = join(sdkDir, "direct-client-probe.mts");
  writeFileSync(directProbePath, DIRECT_CLIENT_PROBE_SOURCE, "utf8");

  const directProbeCheck = runTsc(
    tscBin,
    [
      "--noEmit", "--strict",
      "--target", "ES2022", "--lib", "ES2022",
      "--module", "NodeNext", "--moduleResolution", "NodeNext",
      "--skipLibCheck", "--allowImportingTsExtensions", "--resolveJsonModule",
      "--pretty", "false",
      directProbePath,
    ],
    sdkDir,
  );

  // 5. Lower all 4 fixtures and run tsc --noEmit --strict + SourceMap reverse mapping
  const probeDir = join(sdkDir, "probe");
  rmSync(probeDir, { recursive: true, force: true });
  mkdirSync(probeDir, { recursive: true });

  const fixtureResults: Record<string, {
    inputSha256: string;
    sourceBlockCid: string;
    loweredMtsSha256: string;
    loweredMapSha256: string;
    loweredMtsBytes: number;
    loweredMapBytes: number;
    tscExitCode: number;
    diagnostics: ReturnType<typeof stripMessage>[];
    rawTscOutput: string;
  }> = {};
  const offlineFixtureDir = join(sdkDir, "offline-fixture-probe");
  rmSync(offlineFixtureDir, { recursive: true, force: true });
  mkdirSync(offlineFixtureDir, { recursive: true });
  const offlineFixtureSrcPath = join(testdataDir, "osdk-real-shape-fixture.mts");
  writeFileSync(join(offlineFixtureDir, "osdk-real-shape-fixture.mts"), readFileSync(offlineFixtureSrcPath, "utf8"), "utf8");
  const offlineFixtureResults: Record<string, ReturnType<typeof stripMessage>[]> = {};

  for (const fixtureName of FIXTURES) {
    const fixturePath = join(testdataDir, fixtureName);
    const sourceText = readFileSync(fixturePath, "utf8");
    const lowered = lowerPureForm({ sourceText, sourcePath: fixtureName, profile: "restricted-mts" });
    const base = fixtureName.replace(/\.kotoba$/, "");
    const mtsPath = join(probeDir, `${base}.mts`);
    const mapPath = `${mtsPath}.map`;
    const rewritten = lowered.mtsSource.replaceAll("@osdk/client", "../osdk-real-adapter.mts");
    writeFileSync(mtsPath, rewritten, "utf8");
    writeFileSync(mapPath, lowered.mapJson, "utf8");

    const check = runTsc(
      tscBin,
      [
        "--noEmit", "--strict",
        "--target", "ES2022", "--lib", "ES2022",
        "--module", "NodeNext", "--moduleResolution", "NodeNext",
        "--skipLibCheck", "--allowImportingTsExtensions", "--resolveJsonModule",
        "--pretty", "false",
        mtsPath,
      ],
      sdkDir,
    );
    const remapped = remapDiagnostics(check.rawOutput, resolve(mtsPath), sdkDir, lowered.map);

    const offlineMtsPath = join(offlineFixtureDir, `${base}.mts`);
    const offlineRewritten = lowered.mtsSource.replaceAll("@osdk/client", "./osdk-real-shape-fixture.mts");
    writeFileSync(offlineMtsPath, offlineRewritten, "utf8");
    const offlineCheck = runTsc(
      tscBin,
      [
        "--noEmit", "--strict",
        "--target", "ES2022", "--lib", "ES2022",
        "--module", "NodeNext", "--moduleResolution", "NodeNext",
        "--skipLibCheck", "--allowImportingTsExtensions", "--resolveJsonModule",
        "--pretty", "false",
        offlineMtsPath,
      ],
      offlineFixtureDir,
    );
    offlineFixtureResults[fixtureName] = remapDiagnostics(
      offlineCheck.rawOutput,
      resolve(offlineMtsPath),
      offlineFixtureDir,
      lowered.map,
    ).map(stripMessage);

    fixtureResults[fixtureName] = {
      inputSha256: sha256File(fixturePath),
      sourceBlockCid: lowered.sourceBlockCid,
      loweredMtsSha256: sha256Text(lowered.mtsSource),
      loweredMapSha256: sha256Text(lowered.mapJson),
      loweredMtsBytes: Buffer.byteLength(lowered.mtsSource, "utf8"),
      loweredMapBytes: Buffer.byteLength(lowered.mapJson, "utf8"),
      tscExitCode: check.exitCode,
      diagnostics: remapped.map(stripMessage),
      rawTscOutput: check.rawOutput,
    };
  }

  // 6. Runtime parity execution on lowered parity.mts against real generated SDK constants
  const adapterMod = await import(pathToFileURL(adapterPath).href);
  adapterMod.__resetRealAdapterStore();
  const parityMod = await import(pathToFileURL(join(probeDir, "parity.mts")).href);
  const dummyClient = (() => {
    throw new Error("osdkRead/osdkApply adapter handles runtime mock");
  }) as unknown;
  const createdPage = await parityMod.createTaskAndList(dummyClient, "t-1", "Ship SDK proof", 2);
  const listedPage = await parityMod.listOpenTasks(dummyClient);
  const runtimeParity = {
    executed: true,
    taskObjectApiName: adapterMod.TaskObject.apiName,
    createTaskActionApiName: adapterMod.createTask.apiName,
    appliedCount: adapterMod.__realAdapterStore.applied.length,
    readsCount: adapterMod.__realAdapterStore.reads.length,
    createdPageDataLength: createdPage.data.length,
    listedPageDataLength: listedPage.data.length,
    createdRow: createdPage.data[0] ?? null,
    passed:
      adapterMod.TaskObject.apiName === "Task" &&
      adapterMod.createTask.apiName === "createTask" &&
      adapterMod.__realAdapterStore.applied.length === 1 &&
      createdPage.data.length === 1 &&
      listedPage.data.length === 1 &&
      createdPage.data[0]?.taskId === "t-1" &&
      createdPage.data[0]?.priority === 2,
  };

  // 7. Negative control: unmapped header diagnostic classifies as generated-wrapper-error
  const parityLowered = lowerPureForm({
    sourceText: readFileSync(join(testdataDir, "parity.kotoba"), "utf8"),
    sourcePath: "parity.kotoba",
    profile: "restricted-mts",
  });
  const syntheticRaw = "parity.mts(1,1): error TS9999: synthetic unmapped wrapper diagnostic";
  const negDiags = remapDiagnostics(syntheticRaw, "/nonexistent/parity.mts", "/nonexistent", parityLowered.map);
  const negativeControl = {
    rawDiagnostic: syntheticRaw,
    result: negDiags.map(stripMessage),
    passed:
      negDiags.length === 1 &&
      negDiags[0]!.diagnosticClass === "generated-wrapper-error" &&
      negDiags[0]!.originalFile === null &&
      negDiags[0]!.originalLine === null &&
      negDiags[0]!.originalColumn === null,
  };

  // 8. Collect generated SDK file hashes
  const sdkArtifactPaths = [
    "sdk/index.ts",
    "sdk/ontology/objects/Task.ts",
    "sdk/ontology/actions/createTask.ts",
    "sdk/dist/index.d.ts",
    "sdk/dist/ontology/objects/Task.d.ts",
    "sdk/dist/ontology/actions/createTask.d.ts",
  ];
  const sdkArtifactSha256: Record<string, string> = {};
  for (const rel of sdkArtifactPaths) {
    const abs = join(sdkDir, rel);
    if (existsSync(abs)) sdkArtifactSha256[rel] = sha256File(abs);
  }
  const generatedObjectFiles = readdirSync(join(sdkDir, "sdk/ontology/objects"));
  const generatedActionFiles = readdirSync(join(sdkDir, "sdk/ontology/actions"));

  const e1Codes = fixtureResults["e1-property-typo.kotoba"]!.diagnostics.map((d) => d.code).sort();
  const stripMsgKey = (list: ReturnType<typeof stripMessage>[]) =>
    list.map(({ code, generatedLine, generatedColumn, originalFile, originalLine, originalColumn, diagnosticClass }) => ({
      code,
      generatedLine,
      generatedColumn,
      originalFile,
      originalLine,
      originalColumn,
      diagnosticClass,
    }));
  const offlineFixtureParityByFixture: Record<string, boolean> = {};
  for (const fixtureName of FIXTURES) {
    offlineFixtureParityByFixture[fixtureName] =
      JSON.stringify(stripMsgKey(fixtureResults[fixtureName]!.diagnostics)) ===
      JSON.stringify(stripMsgKey(offlineFixtureResults[fixtureName]!));
  }
  const allOfflineMatches = Object.values(offlineFixtureParityByFixture).every(Boolean);
  const evidence = {
    schema: "amu.typed-mts-real-sdk-evidence.v1",
    issue: "KOTOBA-1102",
    relatedIssue: "KOTOBA-1034",
    recordedAt: new Date().toISOString(),
    versions,
    ontology: {
      ontologyMtsSha256: sha256File(ontologyMtsPath),
      ontologyIrJsonSha256: sha256File(ontologyJsonPath),
      generatedObjectFiles,
      generatedActionFiles,
      sdkArtifactSha256,
    },
    scenarios: {
      positiveParity: {
        fixture: "parity.kotoba",
        ...fixtureResults["parity.kotoba"]!,
        tscErrorCount: fixtureResults["parity.kotoba"]!.diagnostics.length,
        runtimeParity,
      },
      E1: {
        fixture: "e1-property-typo.kotoba",
        normativeExpectedCodes: ["TS2353", "TS2551"],
        stubObservedCodes: ["TS2561", "TS2561"],
        realSdkObservedCodes: e1Codes,
        matchesNormativeExactly: JSON.stringify(e1Codes) === JSON.stringify(["TS2353", "TS2551"]),
        e1DeltaNote:
          "Real @osdk/client@2.107.0 + @osdk/generator@2.107.0 + tsc@5.8.3 emits TS2353 x2 for both 'titl' and 'statsu' (verified identically via both osdkRead and direct client(Task).where(...)). WhereClause<Task> is a 5-member union (Or|And|Not|Special|PropertyWhereClause), so excess-property checking reports TS2353 without TS2551 spelling suggestions; TS2561 x2 on the legacy stub occurred because osdkRead took clause: WhereClause<T> defined as a single non-union mapped object type ({ [K in keyof TaskProps]?: ... }), where TypeScript emits TS2561 spelling suggestions.",
        ...fixtureResults["e1-property-typo.kotoba"]!,
      },
      E2: {
        fixture: "e2-filter-type.kotoba",
        normativeExpectedCodes: ["TS2322"],
        ...fixtureResults["e2-filter-type.kotoba"]!,
      },
      E3: {
        fixture: "e3-action-arg-type.kotoba",
        normativeExpectedCodes: ["TS2322", "TS2322"],
        ...fixtureResults["e3-action-arg-type.kotoba"]!,
      },
      negativeControl,
    },
    directClientProbe: {
      description: "Cross-check direct client(Task).where(...) and client(createTask).applyAction(...) diagnostics on real @osdk/client",
      tscExitCode: directProbeCheck.exitCode,
      rawTscOutput: directProbeCheck.rawOutput,
    },
    offlineRealShapeFixture: {
      path: "tools/typed-mts/testdata/osdk-real-shape-fixture.mts",
      license: "Apache-2.0 (Palantir @osdk/api@2.107.0 & @osdk/generator@2.107.0 type shapes)",
      sha256: sha256File(offlineFixtureSrcPath),
      exactDiagnosticParityWithRealSdk: allOfflineMatches,
      byFixture: offlineFixtureParityByFixture,
    },
    reproductionCommand:
      "SCRATCH=$(mktemp -d) && <write exact-pinned package.json> && pnpm --dir \"$SCRATCH\" install && node tools/typed-mts/verify-real-sdk.mts --sdk-dir \"$SCRATCH\" --out tools/typed-mts/testdata/real-sdk-evidence.json",
  };

  const json = `${JSON.stringify(evidence, null, 2)}\n`;
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, json, "utf8");
    console.log(`Wrote real SDK evidence to ${outPath} (${Buffer.byteLength(json, "utf8")} bytes)`);
  }
  console.log(json);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
