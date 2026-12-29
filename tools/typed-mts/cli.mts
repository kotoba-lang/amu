// KOTOBA-1034 / KOTOBA-1105: CLI for typed-mts lowering (S-A), restricted-mts
// checks (S-B), S5 verification manifests, and admission-gated execution
// aligned with kotoba-lang/kotoba src/kotoba/host_revalidation.cljk.
// Zero .sh/.mjs; run with node (type stripping) directly:
//
//   node tools/typed-mts/cli.mts lower FILE.kotoba --out DIR [--profile typed-mts|restricted-mts] [--definition-cid CID]
//   node tools/typed-mts/cli.mts check FILE.kotoba [--profile typed-mts|restricted-mts]
//   node tools/typed-mts/cli.mts verify FILE.mts FILE.mts.map RECEIPT.json [--source FILE.kotoba | --source-block-cid CID]
//   node tools/typed-mts/cli.mts admit FILE.mts FILE.mts.map RECEIPT.json [admission flags...]
//   node tools/typed-mts/cli.mts run-admitted FILE.mts FILE.mts.map RECEIPT.json [--export FN] [--args JSON] [admission flags...]
//
// lower writes FILE.mts + FILE.mts.map + FILE.receipt.json beside the output
// and prints the receipt manifest. check lowers, runs restricted checks when
// requested, and executes tsc --noEmit --strict with SourceMap reverse mapping.
// verify/admit fail closed on tampered .mts/.mts.map, missing receipt, CID
// mismatch, import mismatch, ambient tokens, or non-owned write target.
// run-admitted refuses with :capability/refused BEFORE any dynamic import().

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { lowerPureForm, TypedMtsLoweringError, type MtsProfile } from "./lowering.mts";
import { computeSourceBlockCid, parsePureForms } from "./pure-form.mts";
import {
  admitGeneratedArtifact,
  CAPABILITY_REFUSED_TRAP,
  CapabilityRefusedError,
  verifyGeneratedArtifact,
  type AdmissionEnvelope,
  type GeneratedArtifactReceipt,
  type HostGrantInput,
} from "./integrity.mts";
import { runTscStrict } from "./tsc-check.mts";

function usage(): string {
  return [
    "usage:",
    "  node tools/typed-mts/cli.mts lower FILE.kotoba --out DIR [--profile typed-mts|restricted-mts] [--definition-cid CID]",
    "  node tools/typed-mts/cli.mts check FILE.kotoba [--profile typed-mts|restricted-mts]",
    "  node tools/typed-mts/cli.mts verify FILE.mts FILE.mts.map RECEIPT.json [--source FILE.kotoba | --source-block-cid CID]",
    "  node tools/typed-mts/cli.mts admit FILE.mts FILE.mts.map RECEIPT.json [--source FILE.kotoba | --source-block-cid CID] [--target TARGET] [--operation read|write] [--effect EFFECT] [--secret-ref REF] [--classification LABEL] [--grant GRANT.json] [--now-ms MS]",
    "  node tools/typed-mts/cli.mts run-admitted FILE.mts FILE.mts.map RECEIPT.json [--export FN] [--args JSON_ARRAY] [--source FILE.kotoba | --source-block-cid CID] [--target TARGET] [--operation read|write] [--effect EFFECT] [--secret-ref REF] [--classification LABEL] [--grant GRANT.json] [--now-ms MS]",
  ].join("\n");
}

interface ParsedArgs {
  command: string;
  positional: string[];
  outDir: string | null;
  profile: MtsProfile;
  definitionCid: string | null;
  sourcePath: string | null;
  sourceBlockCid: string | null;
  target: string | null;
  operation: string | null;
  effect: string | null;
  secretRef: string | null;
  classification: string | null;
  grantPath: string | null;
  nowMs: number | null;
  exportName: string | null;
  callArgsJson: string | null;
}

function requireValue(flag: string, value: string | undefined): string {
  if (value === undefined) throw new Error(`missing value for ${flag}`);
  return value;
}

function parseArgs(argv: string[]): ParsedArgs {
  const command = argv[0] ?? "";
  const positional: string[] = [];
  let outDir: string | null = null;
  let profile: MtsProfile = "typed-mts";
  let definitionCid: string | null = null;
  let sourcePath: string | null = null;
  let sourceBlockCid: string | null = null;
  let target: string | null = null;
  let operation: string | null = null;
  let effect: string | null = null;
  let secretRef: string | null = null;
  let classification: string | null = null;
  let grantPath: string | null = null;
  let nowMs: number | null = null;
  let exportName: string | null = null;
  let callArgsJson: string | null = null;

  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--out") outDir = requireValue(a, argv[++i]);
    else if (a === "--profile") {
      const v = requireValue(a, argv[++i]);
      if (v === "typed-mts" || v === "restricted-mts") profile = v;
      else throw new Error(`--profile must be typed-mts or restricted-mts, got '${v}'`);
    } else if (a === "--definition-cid") definitionCid = requireValue(a, argv[++i]);
    else if (a === "--source") sourcePath = requireValue(a, argv[++i]);
    else if (a === "--source-block-cid") sourceBlockCid = requireValue(a, argv[++i]);
    else if (a === "--target") target = requireValue(a, argv[++i]);
    else if (a === "--operation") operation = requireValue(a, argv[++i]);
    else if (a === "--effect") effect = requireValue(a, argv[++i]);
    else if (a === "--secret-ref") secretRef = requireValue(a, argv[++i]);
    else if (a === "--classification") classification = requireValue(a, argv[++i]);
    else if (a === "--grant") grantPath = requireValue(a, argv[++i]);
    else if (a === "--now-ms") {
      const raw = requireValue(a, argv[++i]);
      const parsed = Number(raw);
      if (!Number.isInteger(parsed)) throw new Error(`--now-ms must be an integer, got '${raw}'`);
      nowMs = parsed;
    } else if (a === "--export") exportName = requireValue(a, argv[++i]);
    else if (a === "--args") callArgsJson = requireValue(a, argv[++i]);
    else if (a.startsWith("--")) throw new Error(`unknown flag '${a}'`);
    else positional.push(a);
  }
  return {
    command,
    positional,
    outDir,
    profile,
    definitionCid,
    sourcePath,
    sourceBlockCid,
    target,
    operation,
    effect,
    secretRef,
    classification,
    grantPath,
    nowMs,
    exportName,
    callArgsJson,
  };
}

function baseNameNoExt(file: string): string {
  const base = basename(file);
  return base.endsWith(".kotoba") ? base.slice(0, -".kotoba".length) : base.replace(/\.[^.]+$/, "");
}

function evaluateCliAdmission(
  mtsPath: string,
  mapPath: string,
  receiptPath: string,
  args: ParsedArgs,
): {
  envelope: AdmissionEnvelope;
  mtsSource: string | null;
  mapJson: string | null;
  receipt: GeneratedArtifactReceipt | null;
  expectedSourceBlockCid: string | null;
} {
  let expectedSourceBlockCid = args.sourceBlockCid;
  if (args.sourcePath) {
    if (!existsSync(args.sourcePath)) {
      const env = admitGeneratedArtifact({
        receipt: null,
        mtsSource: null,
        mapJson: null,
        target: args.target,
        operation: args.operation,
        effect: args.effect,
        secretRef: args.secretRef,
        classification: args.classification,
        nowMs: args.nowMs,
      });
      env.violations[0] = {
        axis: "receipt",
        problem: "cid-mismatch",
        reason: "source-file-missing",
        detail: `source file '${args.sourcePath}' does not exist`,
      };
      env.denied = "cid-mismatch";
      env["capability/refused"] = "cid-mismatch";
      return { envelope: env, mtsSource: null, mapJson: null, receipt: null, expectedSourceBlockCid };
    }
    try {
      const computed = computeSourceBlockCid(parsePureForms(readFileSync(args.sourcePath, "utf8")));
      if (expectedSourceBlockCid !== null && expectedSourceBlockCid !== computed) {
        const env = admitGeneratedArtifact({
          receipt: null,
          mtsSource: null,
          mapJson: null,
          target: args.target,
          operation: args.operation,
          effect: args.effect,
          secretRef: args.secretRef,
          classification: args.classification,
          nowMs: args.nowMs,
        });
        env.violations[0] = {
          axis: "receipt",
          problem: "cid-mismatch",
          reason: "source-block-cid-mismatch",
          detail: `--source CID ${computed} != --source-block-cid ${expectedSourceBlockCid}`,
        };
        env.denied = "cid-mismatch";
        env["capability/refused"] = "cid-mismatch";
        return { envelope: env, mtsSource: null, mapJson: null, receipt: null, expectedSourceBlockCid: computed };
      }
      expectedSourceBlockCid = computed;
    } catch (err) {
      const env = admitGeneratedArtifact({
        receipt: null,
        mtsSource: null,
        mapJson: null,
        target: args.target,
        operation: args.operation,
        effect: args.effect,
        secretRef: args.secretRef,
        classification: args.classification,
        nowMs: args.nowMs,
      });
      env.violations[0] = {
        axis: "receipt",
        problem: "cid-mismatch",
        reason: "source-parse-failed",
        detail: err instanceof Error ? err.message : String(err),
      };
      env.denied = "cid-mismatch";
      env["capability/refused"] = "cid-mismatch";
      return { envelope: env, mtsSource: null, mapJson: null, receipt: null, expectedSourceBlockCid };
    }
  }

  let grant: HostGrantInput | null | undefined = undefined;
  if (args.grantPath) {
    if (!existsSync(args.grantPath)) {
      const env = admitGeneratedArtifact({
        receipt: null,
        mtsSource: null,
        mapJson: null,
        target: args.target,
        operation: args.operation,
        effect: args.effect,
        secretRef: args.secretRef,
        classification: args.classification,
        nowMs: args.nowMs,
      });
      env.violations[0] = {
        axis: "target",
        problem: "missing-grant",
        reason: "missing-grant",
        detail: `grant file '${args.grantPath}' does not exist`,
      };
      env.denied = "missing-grant";
      env["capability/refused"] = "missing-grant";
      return { envelope: env, mtsSource: null, mapJson: null, receipt: null, expectedSourceBlockCid };
    }
    try {
      const parsedGrant = JSON.parse(readFileSync(args.grantPath, "utf8"));
      grant = parsedGrant as HostGrantInput;
    } catch (err) {
      const env = admitGeneratedArtifact({
        receipt: null,
        mtsSource: null,
        mapJson: null,
        target: args.target,
        operation: args.operation,
        effect: args.effect,
        secretRef: args.secretRef,
        classification: args.classification,
        nowMs: args.nowMs,
      });
      env.violations[0] = {
        axis: "target",
        problem: "missing-grant",
        reason: "malformed-grant-json",
        detail: err instanceof Error ? err.message : String(err),
      };
      env.denied = "missing-grant";
      env["capability/refused"] = "missing-grant";
      return { envelope: env, mtsSource: null, mapJson: null, receipt: null, expectedSourceBlockCid };
    }
  }

  const mtsSource = existsSync(mtsPath) ? readFileSync(mtsPath, "utf8") : null;
  const mapJson = existsSync(mapPath) ? readFileSync(mapPath, "utf8") : null;
  let receipt: GeneratedArtifactReceipt | null = null;
  let receiptParseError: string | null = null;
  if (existsSync(receiptPath)) {
    try {
      receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as GeneratedArtifactReceipt;
    } catch (err) {
      receiptParseError = err instanceof Error ? err.message : String(err);
    }
  }

  const envelope = admitGeneratedArtifact({
    receipt,
    mtsSource,
    mapJson,
    expectedSourceBlockCid,
    target: args.target,
    operation: args.operation,
    effect: args.effect,
    secretRef: args.secretRef,
    classification: args.classification,
    grant,
    nowMs: args.nowMs,
  });

  if (receiptParseError !== null && envelope.violations.length > 0) {
    envelope.violations[0] = {
      axis: "receipt",
      problem: "receipt-missing",
      reason: "malformed-receipt-json",
      detail: `receipt JSON parse failed: ${receiptParseError}`,
    };
  }
  return { envelope, mtsSource, mapJson, receipt, expectedSourceBlockCid };
}

async function main(argv: string[]): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    console.error(usage());
    return 2;
  }

  if (args.command === "lower" || args.command === "check") {
    const file = args.positional[0];
    if (!file) {
      console.error(usage());
      return 2;
    }
    const sourceText = readFileSync(file, "utf8");
    let result;
    try {
      result = lowerPureForm({
        sourceText,
        sourcePath: file,
        profile: args.profile,
        definitionCid: args.definitionCid,
      });
    } catch (err) {
      if (err instanceof TypedMtsLoweringError) {
        console.error(JSON.stringify({ ok: false, reason: err.reason, error: err.message, span: err.span }));
        return 1;
      }
      throw err;
    }
    const outDir = args.outDir ?? dirname(resolve(file));
    const base = baseNameNoExt(file);
    mkdirSync(outDir, { recursive: true });
    const mtsPath = join(outDir, `${base}.mts`);
    const mapPath = `${mtsPath}.map`;
    const receiptPath = join(outDir, `${base}.receipt.json`);
    writeFileSync(mtsPath, result.mtsSource, "utf8");
    writeFileSync(mapPath, result.mapJson, "utf8");
    writeFileSync(receiptPath, `${JSON.stringify(result.receipt, null, 2)}\n`, "utf8");
    if (args.command === "check") {
      const tsc = runTscStrict({ mtsPath, cwd: process.cwd(), sourceMap: result.map });
      console.log(
        JSON.stringify(
          {
            ok: tsc.diagnostics.length === 0 && !tsc.skipped,
            tscSkipped: tsc.skipped,
            tscSkipReason: tsc.skipReason,
            exitCode: tsc.exitCode,
            diagnostics: tsc.diagnostics,
            sourceBlockCid: result.sourceBlockCid,
            receipt: result.receipt,
          },
          null,
          2,
        ),
      );
      return tsc.skipped ? 3 : tsc.diagnostics.length === 0 ? 0 : 1;
    }
    console.log(
      JSON.stringify(
        { ok: true, mtsPath, mapPath, receiptPath, sourceBlockCid: result.sourceBlockCid, receipt: result.receipt },
        null,
        2,
      ),
    );
    return 0;
  }

  if (args.command === "verify") {
    const [mtsPath, mapPath, receiptPath] = args.positional;
    if (!mtsPath || !mapPath || !receiptPath) {
      console.error(usage());
      return 2;
    }
    const { envelope, mtsSource, mapJson, receipt, expectedSourceBlockCid } = evaluateCliAdmission(
      mtsPath,
      mapPath,
      receiptPath,
      args,
    );
    const verdict =
      receipt !== null && mtsSource !== null && mapJson !== null
        ? verifyGeneratedArtifact(receipt, mtsSource, mapJson, {
            expectedSourceBlockCid,
            requireManifestSha256: true,
          })
        : {
            ok: false as const,
            reason: envelope.violations[0]?.reason ?? "missing-receipt-field",
            denied: envelope.denied ?? "receipt-missing",
            trap: CAPABILITY_REFUSED_TRAP,
            detail: envelope.violations[0]?.detail ?? "one of .mts/.mts.map/receipt is missing",
            violations: envelope.violations,
          };
    console.log(
      JSON.stringify(
        {
          ok: envelope.admitted,
          admitted: envelope.admitted,
          "admitted?": envelope["admitted?"],
          "receipt-ok?": envelope["receipt-ok?"],
          "kotoba.trap": envelope["kotoba.trap"],
          "capability/refused": envelope["capability/refused"],
          verdict,
          envelope,
        },
        null,
        2,
      ),
    );
    return envelope.admitted ? 0 : 1;
  }

  if (args.command === "admit") {
    const [mtsPath, mapPath, receiptPath] = args.positional;
    if (!mtsPath || !mapPath || !receiptPath) {
      console.error(usage());
      return 2;
    }
    const { envelope } = evaluateCliAdmission(mtsPath, mapPath, receiptPath, args);
    console.log(JSON.stringify(envelope, null, 2));
    return envelope.admitted ? 0 : 1;
  }

  if (args.command === "run-admitted") {
    const [mtsPath, mapPath, receiptPath] = args.positional;
    if (!mtsPath || !mapPath || !receiptPath) {
      console.error(usage());
      return 2;
    }
    const { envelope } = evaluateCliAdmission(mtsPath, mapPath, receiptPath, args);
    // Fail-closed gate BEFORE any dynamic import() or execution.
    if (!envelope.admitted || !envelope["receipt-ok?"]) {
      console.log(
        JSON.stringify(
          {
            ok: false,
            admitted: false,
            "admitted?": false,
            "receipt-ok?": envelope["receipt-ok?"],
            executed: false,
            "kotoba.trap": CAPABILITY_REFUSED_TRAP,
            trap: CAPABILITY_REFUSED_TRAP,
            "capability/refused": envelope["capability/refused"],
            denied: envelope.denied,
            admission: envelope,
          },
          null,
          2,
        ),
      );
      return 1;
    }

    let callArgs: unknown[] = [];
    if (args.callArgsJson !== null) {
      try {
        const parsed = JSON.parse(args.callArgsJson);
        if (!Array.isArray(parsed)) {
          console.error(JSON.stringify({ ok: false, admitted: true, executed: false, error: "--args must be a JSON array" }));
          return 2;
        }
        callArgs = parsed;
      } catch (err) {
        console.error(
          JSON.stringify({
            ok: false,
            admitted: true,
            executed: false,
            error: `invalid --args JSON: ${err instanceof Error ? err.message : String(err)}`,
          }),
        );
        return 2;
      }
    }

    const mod = (await import(pathToFileURL(resolve(mtsPath)).href)) as Record<string, unknown>;
    if (!args.exportName) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            admitted: true,
            executed: true,
            exports: Object.keys(mod).sort(),
            admission: envelope,
          },
          null,
          2,
        ),
      );
      return 0;
    }

    const targetFn = mod[args.exportName];
    if (typeof targetFn !== "function") {
      console.log(
        JSON.stringify(
          {
            ok: false,
            admitted: true,
            executed: false,
            export: args.exportName,
            error: `export '${args.exportName}' not found or not callable`,
            admission: envelope,
          },
          null,
          2,
        ),
      );
      return 1;
    }

    try {
      const result = await (targetFn as (...fnArgs: unknown[]) => unknown)(...callArgs);
      console.log(
        JSON.stringify(
          {
            ok: true,
            admitted: true,
            executed: true,
            export: args.exportName,
            result,
            admission: envelope,
          },
          null,
          2,
        ),
      );
      return 0;
    } catch (err) {
      const isTrap =
        err instanceof CapabilityRefusedError ||
        (err !== null &&
          typeof err === "object" &&
          (err as Record<string, unknown>)["kotoba.trap"] === CAPABILITY_REFUSED_TRAP);
      if (isTrap) {
        const denied =
          err instanceof CapabilityRefusedError
            ? err.denied
            : String((err as Record<string, unknown>)["capability/refused"] ?? "refused");
        console.log(
          JSON.stringify(
            {
              ok: false,
              admitted: true,
              executed: true,
              environmental: false,
              "kotoba.trap": CAPABILITY_REFUSED_TRAP,
              trap: CAPABILITY_REFUSED_TRAP,
              "capability/refused": denied,
              denied,
              error: err instanceof Error ? err.message : String(err),
              admission: envelope,
            },
            null,
            2,
          ),
        );
        return 1;
      }
      console.log(
        JSON.stringify(
          {
            ok: false,
            admitted: true,
            executed: true,
            environmental: true,
            error: err instanceof Error ? err.message : String(err),
            admission: envelope,
          },
          null,
          2,
        ),
      );
      return 1;
    }
  }

  console.error(usage());
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}
