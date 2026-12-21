// KOTOBA-1034 Slice S-B: :restricted-mts profile checks.
//
// - Forbidden token scan over the generated .mts: globalThis, node:, fetch,
//   import( (dynamic import). The scan runs before admission/execution.
// - Exact-imports enforcement: every import in the generated .mts must be
//   enumerated in the module (:require ...) declaration. No wildcard,
//   namespace or undeclared import. Specifiers must use the .mts extension
//   (NodeNext), never .mjs.
// - Forbidden source heads are enforced at lowering time (lowering.mts):
//   :while, :set!, :js*, :eval.
//
// Prototype reuse: the forbidden-symbol discipline of
// itonami-agent-sform-osdk/compiler/sform-compiler.mts, narrowed to the
// normative token list in lang/typed-mts-osdk.edn.

export const RESTRICTED_FORBIDDEN_TOKENS = ["globalThis", "node:", "fetch", "import("] as const;

export interface ForbiddenTokenHit {
  token: string;
  line: number; // 1-based
  column: number; // 1-based
  text: string;
}

export function scanForbiddenTokens(mtsSource: string): ForbiddenTokenHit[] {
  const hits: ForbiddenTokenHit[] = [];
  const lines = mtsSource.split("\n");
  for (let li = 0; li < lines.length; li++) {
    const lineText = lines[li]!;
    for (const token of RESTRICTED_FORBIDDEN_TOKENS) {
      let from = 0;
      while (true) {
        const at = lineText.indexOf(token, from);
        if (at === -1) break;
        hits.push({ token, line: li + 1, column: at + 1, text: lineText });
        from = at + Math.max(1, token.length);
      }
    }
  }
  return hits;
}

export interface RestrictedViolation {
  kind: "forbidden-token" | "undeclared-import" | "mjs-specifier" | "wildcard-import";
  detail: string;
  line: number;
  column: number;
}

const IMPORT_RE = /^\s*import\s+(?:type\s+)?(?:[^'"\n]*?\s+from\s+)?['"]([^'"]+)['"]/;
const IMPORT_TYPE_RE = /^\s*import\s+type\b/;

export function scanImports(mtsSource: string): Array<{ specifier: string; line: number; column: number; text: string }> {
  const out: Array<{ specifier: string; line: number; column: number; text: string }> = [];
  const lines = mtsSource.split("\n");
  for (let li = 0; li < lines.length; li++) {
    const m = lines[li]!.match(IMPORT_RE);
    if (m) {
      out.push({ specifier: m[1]!, line: li + 1, column: lines[li]!.indexOf(m[1]!) + 1, text: lines[li]! });
    }
  }
  return out;
}

// declaredSpecifiers: the exact specifiers the module enumerated in
// (:require ...), e.g. ["@osdk/client", "./osdk-runtime.mts"].
export function checkRestrictedMts(mtsSource: string, declaredSpecifiers: readonly string[]): RestrictedViolation[] {
  const violations: RestrictedViolation[] = [];
  for (const hit of scanForbiddenTokens(mtsSource)) {
    violations.push({
      kind: "forbidden-token",
      detail: `forbidden token '${hit.token}' in restricted-mts output`,
      line: hit.line,
      column: hit.column,
    });
  }
  const declared = new Set(declaredSpecifiers);
  const lines = mtsSource.split("\n");
  for (const imp of scanImports(mtsSource)) {
    if (imp.specifier.endsWith(".mjs") || imp.specifier.includes(".mjs'") || imp.specifier === "@osdk/client.mjs") {
      violations.push({
        kind: "mjs-specifier",
        detail: `import specifier '${imp.specifier}' uses .mjs; restricted-mts emits .mts only`,
        line: imp.line,
        column: imp.column,
      });
    }
    if (!declared.has(imp.specifier)) {
      violations.push({
        kind: "undeclared-import",
        detail: `import '${imp.specifier}' is not enumerated in (:require ...)`,
        line: imp.line,
        column: imp.column,
      });
    }
    const text = lines[imp.line - 1] ?? "";
    if (/import\s+\*/.test(text) && !IMPORT_TYPE_RE.test(text)) {
      violations.push({
        kind: "wildcard-import",
        detail: `wildcard import '${imp.specifier}' is not an exact enumeration`,
        line: imp.line,
        column: imp.column,
      });
    }
  }
  return violations;
}
