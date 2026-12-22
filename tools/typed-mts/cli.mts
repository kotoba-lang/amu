// KOTOBA-1034: CLI for the typed-mts lowering (S-A) and restricted-mts
// checks (S-B). Zero .sh/.mjs; run with node (type stripping) directly:
//
//   node tools/typed-mts/cli.mts lower FILE.kotoba --out DIR [--profile typed-mts|restricted-mts]
//   node tools/typed-mts/cli.mts check FILE.kotoba [--profile ...]
//   node tools/typed-mts/cli.mts verify DIR/FILE.mts DIR/FILE.mts.map DIR/receipt.json
//
// lower writes FILE.mts + FILE.mts.map + receipt.json beside the output and
// prints the receipt. check lowers in memory, runs the restricted scan when
// requested and tsc --noEmit --strict with SourceMap reverse mapping.
// verify refuses a tampered .mts/.mts.map (S5) before any admission.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { lowerPureForm, TypedMtsLoweringError, type MtsProfile } from "./lowering.mts";
import { verifyGeneratedArtifact, type GeneratedArtifactReceipt } from "./integrity.mts";
import { runTscStrict } from "./tsc-check.mts";

function usage(): string {
  return [
    "usage:",
    "  node tools/typed-mts/cli.mts lower FILE.kotoba --out DIR [--profile typed-mts|restricted-mts] [--definition-cid CID]",
    "  node tools/typed-mts/cli.mts check FILE.kotoba [--profile typed-mts|restricted-mts]",
    "  node tools/typed-mts/cli.mts verify FILE.mts FILE.mts.map RECEIPT.json",
  ].join("\n");
}

interface ParsedArgs {
  command: string;
  positional: string[];
  outDir: string | null;
  profile: MtsProfile;
  definitionCid: string | null;
}

function parseArgs(argv: string[]): ParsedArgs {
  const command = argv[0] ?? "";
  const positional: string[] = [];
  let outDir: string | null = null;
  let profile: MtsProfile = "typed-mts";
  let definitionCid: string | null = null;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--out") outDir = argv[++i] ?? null;
    else if (a === "--profile") {
      const v = argv[++i];
      if (v === "typed-mts" || v === "restricted-mts") profile = v;
      else throw new Error(`--profile must be typed-mts or restricted-mts, got '${v}'`);
    } else if (a === "--definition-cid") definitionCid = argv[++i] ?? null;
    else if (a.startsWith("--")) throw new Error(`unknown flag '${a}'`);
    else positional.push(a);
  }
  return { command, positional, outDir, profile, definitionCid };
}

function baseNameNoExt(file: string): string {
  const base = basename(file);
  return base.endsWith(".kotoba") ? base.slice(0, -".kotoba".length) : base.replace(/\.[^.]+$/, "");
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
    if (!existsSync(mtsPath) || !existsSync(mapPath) || !existsSync(receiptPath)) {
      console.error(JSON.stringify({ ok: false, reason: "missing-file", detail: "one of .mts/.mts.map/receipt is missing" }));
      return 1;
    }
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as GeneratedArtifactReceipt;
    const verdict = verifyGeneratedArtifact(receipt, readFileSync(mtsPath, "utf8"), readFileSync(mapPath, "utf8"));
    console.log(JSON.stringify({ ok: verdict.ok, verdict }, null, 2));
    return verdict.ok ? 0 : 1;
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
