/**
 * Deterministic N / 10N Compile & Check Performance Contract for Amu (KOTOBA-1119 / AWAI-4729 §7.4).
 *
 * Implements `perf-kotoba-compile-sir-kexe` using pure deterministic operation counts
 * (AST passes, check passes, SIR passes, reads, writes, IR nodes, quadratic re-analyses)
 * rather than noisy wall-clock timers. Wall-clock time stays explicitly "unmeasured" (AWAI-18).
 *
 * Pure module: zero node:fs sync I/O, zero child_process, zero polling timers
 * (ratchet-sync-io-and-polling = 0). Dependency-free Node built-ins only.
 */
import { createHash } from "node:crypto";

export const PERF_CONTRACT_ID = "perf-kotoba-compile-sir-kexe" as const;
export const PERF_CONTRACT_SCHEMA = "amu.perf-contract.compile-check.v1" as const;

export const PERF_BUDGETS = {
  maxPassesPerModule: 4,
  maxReadsPerModule: 2,
  maxTenNRatio: 10.5,
  maxQuadraticReanalyses: 0,
} as const;

export interface ModuleSourceProvider {
  readSource(moduleId: string): string;
}

export interface SirArtifactSink {
  writeSir(moduleId: string, sirSha256: string, sirBytes: Uint8Array): void;
}

export interface PerfOperationCounters {
  readonly moduleCount: number;
  readonly astPasses: number;
  readonly sirPasses: number;
  readonly totalPasses: number;
  readonly fileReads: number;
  readonly fileWrites: number;
  readonly irNodes: number;
  readonly quadraticReanalyses: number;
  readonly passesPerModule: number;
  readonly readsPerModule: number;
  readonly wallClockMs: "unmeasured";
}

export interface SExprAtom {
  readonly kind: "symbol" | "keyword" | "number" | "string";
  readonly value: string;
}
export interface SExprCollection {
  readonly kind: "list" | "vector" | "map" | "set";
  readonly items: readonly SExpr[];
}
export type SExpr = SExprAtom | SExprCollection;

export interface AmuDefinition {
  readonly kind: "defn" | "defn-";
  readonly name: string;
  readonly paramCount: number;
  readonly bodyNodeCount: number;
  readonly hasValidParams: boolean;
}

export interface ParsedAmuModule {
  readonly moduleId: string;
  readonly namespaceName: string;
  readonly requires: readonly string[];
  readonly exports: readonly string[];
  readonly definitions: readonly AmuDefinition[];
  readonly astNodeCount: number;
}

export interface CompiledAmuModule {
  readonly moduleId: string;
  readonly namespaceName: string;
  readonly sirSha256: string;
  readonly sirBytes: Uint8Array;
  readonly irNodeCount: number;
  readonly importedDigests: readonly string[];
}

export interface BatchCompileResult {
  readonly contractId: typeof PERF_CONTRACT_ID;
  readonly schema: typeof PERF_CONTRACT_SCHEMA;
  readonly modules: readonly CompiledAmuModule[];
  readonly counters: PerfOperationCounters;
}

export interface PerfContractViolation {
  readonly code:
    | "invalid-module-scale"
    | "passes-per-module-exceeded"
    | "reads-per-module-exceeded"
    | "quadratic-reanalysis"
    | "scaling-ratio-exceeded"
    | "wall-clock-coerced";
  readonly message: string;
}

export interface PerfContractEvaluation {
  readonly contractId: typeof PERF_CONTRACT_ID;
  readonly ok: boolean;
  readonly violations: readonly PerfContractViolation[];
  readonly ratios: {
    readonly totalPassesRatio: number | "unmeasured";
    readonly fileReadsRatio: number | "unmeasured";
    readonly irNodesRatio: number | "unmeasured";
  };
}

/**
 * Generates a valid canonical Amu `.kotoba` module for deterministic N / 10N DAG checks.
 */
export function generateSyntheticAmuModule(index: number, requireNs?: string): string {
  const padded = String(index).padStart(3, "0");
  const reqClause = requireNs !== undefined ? `\n  (:require [${requireNs} :as dep])` : "";
  const mainBody = requireNs !== undefined ? `(dep/compute (compute ${index + 1}))` : `(compute 41)`;
  return [
    `;; Synthetic N/10N compile benchmark module ${padded} (KOTOBA-1119).`,
    `(ns bench.mod-${padded}${reqClause}`,
    `  (:export [compute main]))`,
    ``,
    `(defn compute [x :i64] :i64`,
    `  (+ x ${index + 1}))`,
    ``,
    `(defn main [] :i64`,
    `  ${mainBody})`,
    ``,
  ].join("\n");
}

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === ",";
}
function isDelimiter(ch: string): boolean {
  return ch === "(" || ch === ")" || ch === "[" || ch === "]" || ch === "{" || ch === "}" || ch === "\"" || ch === ";";
}

function tokenizeSExpr(source: string, moduleId: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (isWhitespace(ch)) { i += 1; continue; }
    if (ch === ";") {
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "#" && source[i + 1] === "{") { tokens.push("#{"); i += 2; continue; }
    if (ch === "(" || ch === ")" || ch === "[" || ch === "]" || ch === "{" || ch === "}") {
      tokens.push(ch); i += 1; continue;
    }
    if (ch === "\"") {
      let j = i + 1;
      let escaped = false;
      while (j < source.length) {
        const sc = source[j]!;
        if (escaped) { escaped = false; j += 1; continue; }
        if (sc === "\\") { escaped = true; j += 1; continue; }
        if (sc === "\"") { break; }
        j += 1;
      }
      if (j >= source.length || source[j] !== "\"") {
        throw new Error(`Unterminated string literal in ${moduleId}`);
      }
      tokens.push(source.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    let j = i;
    while (j < source.length && !isWhitespace(source[j]!) && !isDelimiter(source[j]!)) j += 1;
    tokens.push(source.slice(i, j));
    i = j;
  }
  return tokens;
}

function countAstNodes(node: SExpr): number {
  if (node.kind === "list" || node.kind === "vector" || node.kind === "map" || node.kind === "set") {
    let total = 1;
    for (const item of node.items) total += countAstNodes(item);
    return total;
  }
  return 1;
}

function parseAtom(token: string): SExprAtom {
  if (token.startsWith("\"")) return { kind: "string", value: token };
  if (token.startsWith(":")) return { kind: "keyword", value: token };
  if (/^-?[0-9]+(?:\.[0-9]+)?$/.test(token)) return { kind: "number", value: token };
  return { kind: "symbol", value: token };
}

/**
 * Parses a canonical Amu `.kotoba` module fail-closed into structured AST declarations.
 */
export function parseAmuModule(source: string, moduleId: string): ParsedAmuModule {
  const tokens = tokenizeSExpr(source, moduleId);
  let pos = 0;

  const parseOne = (): SExpr => {
    const tok = tokens[pos++];
    if (tok === undefined) throw new Error(`Unexpected end of input in ${moduleId}`);
    if (tok === ")" || tok === "]" || tok === "}") {
      throw new Error(`Unexpected closing delimiter '${tok}' in ${moduleId}`);
    }
    const closeMap: Record<string, [SExprCollection["kind"], string]> = {
      "(": ["list", ")"],
      "[": ["vector", "]"],
      "{": ["map", "}"],
      "#{": ["set", "}"],
    };
    const spec = closeMap[tok];
    if (!spec) return parseAtom(tok);
    const [kind, closeTok] = spec;
    const items: SExpr[] = [];
    while (pos < tokens.length && tokens[pos] !== closeTok) {
      items.push(parseOne());
    }
    if (tokens[pos] !== closeTok) {
      throw new Error(`Unclosed delimiter '${tok}' expecting '${closeTok}' in ${moduleId}`);
    }
    pos += 1;
    return { kind, items };
  };

  const forms: SExpr[] = [];
  let astNodeCount = 0;
  while (pos < tokens.length) {
    const form = parseOne();
    if (form.kind !== "list") {
      throw new Error(`Expected top-level list form in ${moduleId}, got ${form.kind}`);
    }
    forms.push(form);
    astNodeCount += countAstNodes(form);
  }

  let namespaceName = "";
  const requires = new Set<string>();
  const exports = new Set<string>();
  const definitions: AmuDefinition[] = [];

  for (const form of forms) {
    if (form.kind !== "list" || form.items.length === 0) continue;
    const head = form.items[0]!;
    if (head.kind !== "symbol") continue;

    if (head.value === "ns") {
      const nsNode = form.items[1];
      if (!nsNode || nsNode.kind !== "symbol") {
        throw new Error(`Invalid (ns ...) declaration in ${moduleId}`);
      }
      namespaceName = nsNode.value;
      for (const clause of form.items.slice(2)) {
        if (clause.kind !== "list" || clause.items.length === 0) continue;
        const tag = clause.items[0]!;
        if (tag.kind !== "keyword") continue;
        if (tag.value === ":require") {
          for (const spec of clause.items.slice(1)) {
            if (spec.kind === "vector" && spec.items[0]?.kind === "symbol") {
              requires.add(spec.items[0].value);
            } else if (spec.kind === "symbol") {
              requires.add(spec.value);
            }
          }
        } else if (tag.value === ":export") {
          const expVec = clause.items[1];
          if (expVec && (expVec.kind === "vector" || expVec.kind === "list")) {
            for (const item of expVec.items) {
              if (item.kind === "symbol") exports.add(item.value);
            }
          }
        }
      }
    } else if (head.value === "defn" || head.value === "defn-") {
      const nameNode = form.items[1];
      if (!nameNode || nameNode.kind !== "symbol") {
        throw new Error(`Invalid (${head.value} ...) name in ${moduleId}`);
      }
      const paramsNode = form.items[2];
      const hasValidParams = paramsNode !== undefined && paramsNode.kind === "vector";
      const bodyNodes = form.items.slice(3);
      let bodyNodeCount = 0;
      for (const b of bodyNodes) bodyNodeCount += countAstNodes(b);
      definitions.push({
        kind: head.value,
        name: nameNode.value,
        paramCount: hasValidParams ? paramsNode.items.length : 0,
        bodyNodeCount,
        hasValidParams,
      });
    }
  }

  if (namespaceName.length === 0) {
    throw new Error(`Missing (ns ...) header in ${moduleId}`);
  }

  return {
    moduleId,
    namespaceName,
    requires: [...requires].sort(),
    exports: [...exports].sort(),
    definitions,
    astNodeCount,
  };
}

/**
 * Performs fail-closed structural static checks on a parsed Amu module.
 */
export function checkAmuModule(parsed: ParsedAmuModule): void {
  const seen = new Set<string>();
  for (const def of parsed.definitions) {
    if (!def.hasValidParams) {
      throw new Error(`Missing parameter vector in ${parsed.moduleId} definition '${def.name}'`);
    }
    if (seen.has(def.name)) {
      throw new Error(`Duplicate top-level definition '${def.name}' in ${parsed.moduleId}`);
    }
    seen.add(def.name);
  }
  for (const exp of parsed.exports) {
    if (!seen.has(exp)) {
      throw new Error(`Exported symbol '${exp}' is not defined in ${parsed.moduleId}`);
    }
  }
}

function buildNamespaceSuffixIndex(moduleIds: readonly string[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const id of moduleIds) {
    const norm = id.replaceAll("\\", "/");
    if (!norm.endsWith(".kotoba")) continue;
    const withoutExt = norm.slice(0, -".kotoba".length);
    const parts = withoutExt.split("/");
    for (let start = 0; start < parts.length; start += 1) {
      const suffix = parts.slice(start).join("/");
      const dotKey = suffix.replaceAll("/", ".");
      if (!index.has(dotKey)) index.set(dotKey, id);
      const hyphenKey = dotKey.replaceAll("_", "-");
      if (!index.has(hyphenKey)) index.set(hyphenKey, id);
    }
  }
  return index;
}

function lowerToCanonicalSir(
  parsed: ParsedAmuModule,
  importedDigests: readonly string[],
): CompiledAmuModule {
  const sortedDefs = [...parsed.definitions].sort((a, b) => a.name.localeCompare(b.name));
  const irNodeCount =
    1 + sortedDefs.reduce((sum, d) => sum + 1 + d.bodyNodeCount, 0);
  const payload = JSON.stringify({
    schema: PERF_CONTRACT_SCHEMA,
    moduleId: parsed.moduleId,
    namespaceName: parsed.namespaceName,
    exports: [...parsed.exports],
    importedDigests: [...importedDigests],
    definitions: sortedDefs.map((d) => ({
      kind: d.kind,
      name: d.name,
      paramCount: d.paramCount,
      bodyNodeCount: d.bodyNodeCount,
    })),
    irNodeCount,
  });
  const sirBytes = new TextEncoder().encode(payload);
  const sirSha256 = createHash("sha256").update(sirBytes).digest("hex");
  return {
    moduleId: parsed.moduleId,
    namespaceName: parsed.namespaceName,
    sirSha256,
    sirBytes,
    irNodeCount,
    importedDigests: [...importedDigests],
  };
}

/**
 * Compiles/checks a batch of Amu `.kotoba` modules into canonical SIR digests in O(1)/module.
 * Each module is read once, parsed once, checked once, and lowered once.
 * Intra-batch `:require` edges resolve via memoized suffix lookup with zero re-reads.
 */
export function compileAmuBatch(
  moduleIds: readonly string[],
  provider: ModuleSourceProvider,
  sink?: SirArtifactSink,
): BatchCompileResult {
  const uniqueIds = [...new Set(moduleIds)];
  const nsIndex = buildNamespaceSuffixIndex(uniqueIds);
  const visitCounts = new Map<string, number>();
  const compiledMap = new Map<string, CompiledAmuModule>();
  const inProgress = new Set<string>();
  const orderedOutput: CompiledAmuModule[] = [];

  let astPasses = 0;
  let sirPasses = 0;
  let fileReads = 0;
  let fileWrites = 0;
  let irNodes = 0;
  let quadraticReanalyses = 0;

  const compileOne = (id: string): CompiledAmuModule => {
    const existing = compiledMap.get(id);
    if (existing !== undefined) return existing;
    if (inProgress.has(id)) {
      throw new Error(`Cyclic module require detected involving '${id}'`);
    }

    inProgress.add(id);
    const prevVisits = visitCounts.get(id) ?? 0;
    visitCounts.set(id, prevVisits + 1);
    if (prevVisits >= 1) quadraticReanalyses += 1;

    const source = provider.readSource(id);
    fileReads += 1;

    // Pass 1: S-expression tokenize & AST parse
    const parsed = parseAmuModule(source, id);
    astPasses += 1;

    // Pass 2: structural static check (fail closed)
    checkAmuModule(parsed);
    astPasses += 1;

    // Resolve intra-batch :require dependencies in O(1) via suffix index + memoized compiledMap
    const importedDigests: string[] = [];
    for (const reqNs of parsed.requires) {
      const depId = nsIndex.get(reqNs);
      if (depId !== undefined) {
        importedDigests.push(compileOne(depId).sirSha256);
      }
    }
    importedDigests.sort();

    // Pass 3: canonical SIR lowering + SHA-256 + emit
    const compiled = lowerToCanonicalSir(parsed, importedDigests);
    sirPasses += 1;
    irNodes += compiled.irNodeCount;
    if (sink !== undefined) sink.writeSir(id, compiled.sirSha256, compiled.sirBytes);
    fileWrites += 1;

    inProgress.delete(id);
    compiledMap.set(id, compiled);
    orderedOutput.push(compiled);
    return compiled;
  };

  for (const id of uniqueIds) compileOne(id);

  const moduleCount = uniqueIds.length;
  const totalPasses = astPasses + sirPasses;
  return {
    contractId: PERF_CONTRACT_ID,
    schema: PERF_CONTRACT_SCHEMA,
    modules: orderedOutput,
    counters: {
      moduleCount,
      astPasses,
      sirPasses,
      totalPasses,
      fileReads,
      fileWrites,
      irNodes,
      quadraticReanalyses,
      passesPerModule: moduleCount > 0 ? totalPasses / moduleCount : 0,
      readsPerModule: moduleCount > 0 ? fileReads / moduleCount : 0,
      wallClockMs: "unmeasured",
    },
  };
}

function safeRatio(high: number, low: number): number | "unmeasured" {
  if (!Number.isFinite(high) || !Number.isFinite(low) || low <= 0) return "unmeasured";
  return high / low;
}

/**
 * Evaluates deterministic N vs 10N performance contract invariants (fail-closed).
 */
export function evaluatePerfContractN10N(
  runN: PerfOperationCounters,
  run10N: PerfOperationCounters,
): PerfContractEvaluation {
  const violations: PerfContractViolation[] = [];

  if (runN.moduleCount <= 0 || run10N.moduleCount !== runN.moduleCount * 10) {
    violations.push({
      code: "invalid-module-scale",
      message: `Expected 10N scale (${runN.moduleCount} -> ${runN.moduleCount * 10}), got ${runN.moduleCount} -> ${run10N.moduleCount}`,
    });
  }
  if (runN.passesPerModule > PERF_BUDGETS.maxPassesPerModule) {
    violations.push({ code: "passes-per-module-exceeded", message: `N passes/module ${runN.passesPerModule} exceeds ${PERF_BUDGETS.maxPassesPerModule}` });
  }
  if (run10N.passesPerModule > PERF_BUDGETS.maxPassesPerModule) {
    violations.push({ code: "passes-per-module-exceeded", message: `10N passes/module ${run10N.passesPerModule} exceeds ${PERF_BUDGETS.maxPassesPerModule}` });
  }
  if (runN.readsPerModule > PERF_BUDGETS.maxReadsPerModule) {
    violations.push({ code: "reads-per-module-exceeded", message: `N reads/module ${runN.readsPerModule} exceeds ${PERF_BUDGETS.maxReadsPerModule}` });
  }
  if (run10N.readsPerModule > PERF_BUDGETS.maxReadsPerModule) {
    violations.push({ code: "reads-per-module-exceeded", message: `10N reads/module ${run10N.readsPerModule} exceeds ${PERF_BUDGETS.maxReadsPerModule}` });
  }
  if (runN.quadraticReanalyses > PERF_BUDGETS.maxQuadraticReanalyses || run10N.quadraticReanalyses > PERF_BUDGETS.maxQuadraticReanalyses) {
    violations.push({ code: "quadratic-reanalysis", message: `Quadratic re-analysis detected (N=${runN.quadraticReanalyses}, 10N=${run10N.quadraticReanalyses})` });
  }
  if (runN.wallClockMs !== "unmeasured" || run10N.wallClockMs !== "unmeasured") {
    violations.push({ code: "wall-clock-coerced", message: "Wall-clock timer must remain 'unmeasured' under deterministic count contract (AWAI-18)" });
  }

  const totalPassesRatio = safeRatio(run10N.totalPasses, runN.totalPasses);
  const fileReadsRatio = safeRatio(run10N.fileReads, runN.fileReads);
  const irNodesRatio = safeRatio(run10N.irNodes, runN.irNodes);

  for (const [label, ratio] of [
    ["totalPasses", totalPassesRatio],
    ["fileReads", fileReadsRatio],
    ["irNodes", irNodesRatio],
  ] as const) {
    if (ratio === "unmeasured") {
      violations.push({ code: "scaling-ratio-exceeded", message: `${label} ratio is unmeasured (cannot verify <= ${PERF_BUDGETS.maxTenNRatio}x)` });
    } else if (ratio > PERF_BUDGETS.maxTenNRatio) {
      violations.push({ code: "scaling-ratio-exceeded", message: `${label} 10N/N ratio ${ratio.toFixed(3)} exceeds ${PERF_BUDGETS.maxTenNRatio}x` });
    }
  }

  return {
    contractId: PERF_CONTRACT_ID,
    ok: violations.length === 0,
    violations,
    ratios: { totalPassesRatio, fileReadsRatio, irNodesRatio },
  };
}
