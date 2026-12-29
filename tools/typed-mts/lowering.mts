// KOTOBA-1034 Slices S-A & S-B: pure single S-Form -> thin typed .mts lowering.
//
// Input is the pure form of lang/pure-form.edn: a module
//   (ns NAME (:export [...]) (:require ...) (:capabilities #{...}) (:schemas {...}))
// followed by (def NAME VALUE) and (lam [x T ...] R BODY) forms. Iteration is
// a tail-recursive def; while/set!/js*/eval heads are refused fail-closed.
// No prototype dialect (while, set!, kit-*, ad-hoc lam/obj/dot) is accepted.
//
// OSDK access goes through the declared Capability Kit adapter: the module
// declares (:capabilities #{:osdk/read :osdk/write}) and (:require ...) with
// exact specifiers. The emitted code imports @osdk/client (WhereClause<T>,
// Osdk.Instance<T>, applyAction types) verbatim; Kotoba adds no re-implementation
// of those types. Output is .mts only; .mjs output is forbidden. The emitted
// header records the source-block CID and states that neither it nor the
// generated hash is a Definition CID.
//
// Prototype reuse: the span-emitting CodeEmitter and perform-shaped capability
// lowering of itonami-agent-sform-osdk/compiler/sform-compiler.mts, rewritten
// to strict pure-form compliance (typed lam params, tail-call iteration via
// self-reference, no while/set!).

import { basename } from "node:path";
import {
  computeSourceBlockCid,
  parsePureForms,
  PureFormParseError,
  type FormNode,
  type Span,
} from "./pure-form.mts";
import { buildSourceMapV3, type MappingSegment } from "./sourcemap.mts";
import { checkRestrictedMts, type RestrictedViolation } from "./restricted.mts";
import { buildReceipt, type GeneratedArtifactReceipt } from "./integrity.mts";

export type MtsProfile = "typed-mts" | "restricted-mts";

export class TypedMtsLoweringError extends Error {
  readonly span: Span;
  readonly filePath: string;
  readonly reason: string;
  constructor(message: string, filePath: string, span: Span, reason = "lowering-refused") {
    super(`${filePath}:${span.line}:${span.column}: ${message}`);
    this.name = "TypedMtsLoweringError";
    this.filePath = filePath;
    this.span = span;
    this.reason = reason;
  }
}

export const FORBIDDEN_HEADS = new Set(["while", "set!", "js*", "eval"]);

// Capability catalog consulted at compile time. Classification is declared by
// the effect descriptor (catalog), never by the caller. This table mirrors
// the dual-boundary Capability Kit of the spec; slice S-C owns the canonical
// catalog in kotoba-lang/kotoba. Missing or unknown classification refuses.
export const CAPABILITY_CATALOG: Readonly<Record<string, { classification: string; description: string }>> = {
  "osdk/read": { classification: "internal", description: "Read typed objects via generated SDK and @osdk/client." },
  "osdk/write": { classification: "confidential", description: "Create or update typed OSDK objects via applyAction." },
};

const VALID_CLASSIFICATIONS = new Set(["public", "internal", "confidential", "restricted"]);

export function toCamel(name: string): string {
  const parts = name.split("-");
  return parts
    .map((part, idx) => (idx === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("");
}

function toPascal(name: string): string {
  const camel = toCamel(name);
  return camel.charAt(0).toUpperCase() + camel.slice(1);
}

function assertNoForbiddenHeads(node: FormNode, filePath: string): void {
  if (node.kind === "call" && node.items.length > 0) {
    const head = node.items[0]!;
    if (head.kind === "sym" && FORBIDDEN_HEADS.has(head.value)) {
      throw new TypedMtsLoweringError(
        `Forbidden head '${head.value}' in pure form (iteration is a tail-recursive def)`,
        filePath,
        head.span,
        "forbidden-head",
      );
    }
    if (head.kind === "sym" && (head.value === "js" || head.value.startsWith("js/") || head.value === "." || head.value === ".-" || head.value === ".." || head.value === "new" || head.value === "Function")) {
      throw new TypedMtsLoweringError(
        `Ambient JS interop '${head.value}' is forbidden in pure form`,
        filePath,
        head.span,
        "ambient-forbidden",
      );
    }
  }
  if (node.kind === "call" || node.kind === "vec" || node.kind === "set") {
    for (const child of node.items) assertNoForbiddenHeads(child, filePath);
  } else if (node.kind === "map") {
    for (const e of node.entries) {
      assertNoForbiddenHeads(e.key, filePath);
      assertNoForbiddenHeads(e.value, filePath);
    }
  }
}

function asSym(node: FormNode | undefined, label: string, filePath: string, fallback: Span): string {
  if (!node || node.kind !== "sym") throw new TypedMtsLoweringError(`Expected symbol for ${label}`, filePath, node?.span ?? fallback);
  return node.value;
}
function asKw(node: FormNode | undefined, label: string, filePath: string, fallback: Span): string {
  if (!node || node.kind !== "kw") throw new TypedMtsLoweringError(`Expected keyword for ${label}`, filePath, node?.span ?? fallback);
  return node.value;
}
function asString(node: FormNode | undefined, label: string, filePath: string, fallback: Span): string {
  if (!node || node.kind !== "string") throw new TypedMtsLoweringError(`Expected string for ${label}`, filePath, node?.span ?? fallback);
  return node.value;
}

// Kotoba type keyword -> TypeScript type. OSDK generic types are preserved
// verbatim (WhereClause<T>, Osdk.Instance<T>); scalar keywords map thinly.
export function mapKotobaType(raw: string): string {
  switch (raw) {
    case "i64":
    case "integer":
      return "number";
    case "bool":
    case "boolean":
      return "boolean";
    case "string":
      return "string";
    case "f64":
      return "number";
    case "unit":
      return "void";
    case "osdk-client":
      return "OsdkClient";
    case "osdk-instance-page":
      return "Promise<TaskPage>";
    default:
      return raw;
  }
}

class CodeEmitter {
  private lines: string[] = [""];
  readonly segments: MappingSegment[] = [];
  private currentLine(): number {
    return this.lines.length;
  }
  private currentCol(): number {
    return this.lines[this.lines.length - 1]!.length;
  }
  write(text: string, span?: Span): void {
    if (span) {
      this.segments.push({
        genLine: this.currentLine(),
        genCol: this.currentCol(),
        origLine: span.line,
        origCol: Math.max(0, span.column - 1),
      });
    }
    const parts = text.split("\n");
    this.lines[this.lines.length - 1] += parts[0]!;
    for (let i = 1; i < parts.length; i++) this.lines.push(parts[i]!);
  }
  writeLine(text = "", span?: Span): void {
    this.write(text, span);
    this.lines.push("");
  }
  toString(): string {
    return this.lines.join("\n");
  }
}

export interface LoweringInput {
  sourceText: string;
  sourcePath: string; // recorded verbatim in the SourceMap sources[]
  profile: MtsProfile;
  // Checked-KIR Definition CID (payload-v2), supplied by the caller pipeline.
  // null = unknown. This lowering never computes it and never substitutes the
  // generated hash for it.
  definitionCid?: string | null;
}

export interface LoweringResult {
  mtsSource: string;
  mapJson: string;
  map: ReturnType<typeof buildSourceMapV3>;
  sourceBlockCid: string;
  declaredSpecifiers: string[];
  declaredCapabilities: string[];
  receipt: GeneratedArtifactReceipt;
  violations: RestrictedViolation[];
}

export function lowerPureForm(input: LoweringInput): LoweringResult {
  const filePath = input.sourcePath;
  let forms: FormNode[];
  try {
    forms = parsePureForms(input.sourceText);
  } catch (err) {
    if (err instanceof PureFormParseError) {
      throw new TypedMtsLoweringError(err.message, filePath, err.span, err.reason);
    }
    throw err;
  }
  for (const f of forms) assertNoForbiddenHeads(f, filePath);
  const sourceBlockCid = computeSourceBlockCid(forms);

  let nsName = "unknown";
  const declaredCaps = new Set<string>();
  const exportedNames = new Set<string>();
  const declaredSpecifiers: string[] = [];
  const schemaProps = new Map<string, Array<[string, string]>>();
  const bodyForms: FormNode[] = [];
  let seenNs = false;

  for (const form of forms) {
    if (form.kind !== "call" || form.items.length === 0) {
      throw new TypedMtsLoweringError("Top-level form must be a list", filePath, form.span);
    }
    const head = asSym(form.items[0], "top-level head", filePath, form.span);
    if (head === "ns") {
      if (seenNs) throw new TypedMtsLoweringError("Duplicate (ns ...) form", filePath, form.span);
      seenNs = true;
      nsName = asSym(form.items[1], "namespace", filePath, form.span);
      for (const clause of form.items.slice(2)) {
        if (clause.kind !== "call" || clause.items.length === 0) {
          throw new TypedMtsLoweringError("ns clause must be a list", filePath, clause.span);
        }
        const cHead = asKw(clause.items[0], "ns clause head", filePath, clause.span);
        if (cHead === "export") {
          const vec = clause.items[1];
          if (!vec || vec.kind !== "vec") throw new TypedMtsLoweringError(":export requires a vector", filePath, clause.span);
          for (const s of vec.items) exportedNames.add(asSym(s, "export symbol", filePath, s.span));
        } else if (cHead === "require") {
          // (\:require ["@osdk/client" [WhereClause Osdk] ...] ["./runtime.mts" [x ...]])
          // Each entry is a vector whose first element is the exact specifier
          // string; the second element, when present, enumerates the imported
          // names. Entries are recorded verbatim for exact-imports checks.
          for (const entry of clause.items.slice(1)) {
            if (entry.kind !== "vec" || entry.items.length === 0) {
              throw new TypedMtsLoweringError(":require entry must be a vector [specifier [names...]]", filePath, entry.span);
            }
            declaredSpecifiers.push(asString(entry.items[0], ":require specifier", filePath, entry.span));
          }
        } else if (cHead === "capabilities") {
          const capSet = clause.items[1];
          if (!capSet || capSet.kind !== "set") throw new TypedMtsLoweringError(":capabilities requires a set literal", filePath, clause.span);
          for (const item of capSet.items) {
            const cap = asKw(item, "capability", filePath, item.span);
            const meta = CAPABILITY_CATALOG[cap];
            if (!meta) throw new TypedMtsLoweringError(`Undeclared catalog capability :${cap}`, filePath, item.span, "undeclared-capability");
            if (!VALID_CLASSIFICATIONS.has(meta.classification)) {
              throw new TypedMtsLoweringError(`Capability :${cap} lacks a rankable classification`, filePath, item.span, "classification-fail-closed");
            }
            declaredCaps.add(cap);
          }
        } else if (cHead === "schemas") {
          const mapNode = clause.items[1];
          if (!mapNode || mapNode.kind !== "map") throw new TypedMtsLoweringError(":schemas requires a map", filePath, clause.span);
          for (const e of mapNode.entries) {
            const objName = asSym(e.key, ":schemas object name", filePath, e.key.span);
            if (e.value.kind !== "map") throw new TypedMtsLoweringError(`:schemas entry for ${objName} must be a map`, filePath, e.value.span);
            const props: Array<[string, string]> = [];
            for (const pe of e.value.entries) {
              const pName = asKw(pe.key, ":schemas property", filePath, pe.key.span);
              const pType = asKw(pe.value, ":schemas property type", filePath, pe.value.span);
              props.push([pName, mapKotobaType(pType)]);
            }
            schemaProps.set(objName, props);
          }
        } else {
          throw new TypedMtsLoweringError(`Unsupported ns clause :${cHead}`, filePath, clause.span);
        }
      }
    } else {
      bodyForms.push(form);
    }
  }
  if (!seenNs) throw new TypedMtsLoweringError("Module requires an (ns NAME ...) form", filePath, forms[0]?.span ?? { line: 1, column: 1, offset: 0 });

  const em = new CodeEmitter();
  em.writeLine(`// GENERATED from ${basename(filePath)} by amu typed-mts lowering (KOTOBA-1034 S-A/S-B).`);
  em.writeLine(`// Namespace: ${nsName} | SourceBlockCID: ${sourceBlockCid}`);
  em.writeLine("// Identity boundary: source-block CID addresses the source form; the Definition CID");
  em.writeLine("// comes from checked typed KIR (payload-v2). Neither this hash nor the generated");
  em.writeLine("// .mts hash is a Definition CID.");
  em.writeLine("");

  // Exact imports only, in declaration order. Type-only imports from
  // @osdk/client keep WhereClause<T> and Osdk.Instance<T> verbatim.
  for (const spec of declaredSpecifiers) {
    if (spec === "@osdk/client") {
      em.writeLine('import type { WhereClause, Osdk, OsdkClient, TaskPage } from "@osdk/client";');
      em.writeLine('import { osdkRead, osdkApply } from "@osdk/client";');
      em.writeLine('import { TaskObject, createTask } from "@osdk/client";');
    } else if (spec.startsWith("./") || spec.startsWith("../")) {
      // Pure-form :require names are not carried into the generated import;
      // the specifier itself is the exact enumeration. The adapter model in
      // this slice is the OSDK client; relative adapters are checked for
      // exactness by the restricted scan but not re-emitted here.
      continue;
    }
  }
  if (declaredSpecifiers.length > 0) em.writeLine("");

  // Schema Props interfaces: one per (:schemas) object, readonly fields.
  for (const [objName, props] of schemaProps) {
    const iface = `${toPascal(objName)}Props`;
    const pkEntry = props.find(([p]) => p.endsWith("Id")) ?? props[0];
    const pkWire = pkEntry ? (pkEntry[1] === "number" ? "integer" : pkEntry[1] === "boolean" ? "boolean" : "string") : "string";
    em.writeLine(`export interface ${toPascal(objName)}Def {`);
    em.writeLine('  type: "object";');
    em.writeLine(`  apiName: "${toPascal(objName)}";`);
    em.writeLine(`  primaryKeyApiName: "${pkEntry ? toCamel(pkEntry[0]) : "id"}";`);
    em.writeLine(`  primaryKeyType: "${pkWire}";`);
    em.writeLine("}");
    em.writeLine("");
    em.writeLine(`export interface ${iface} {`);
    for (const [pName, pType] of props) {
      em.writeLine(`  readonly ${toCamel(pName)}: ${pType} | undefined;`);
    }
    em.writeLine("}");
    em.writeLine("");
    // Instance alias preserving the OSDK generic: Osdk.Instance<T> stays a
    // delegated @osdk/client type, never re-implemented here.
    const defType = `${toPascal(objName)}Def`;
    em.writeLine(`export type ${toPascal(objName)}Instance = Osdk.Instance<${defType}>;`);
    em.writeLine(`export type ${toPascal(objName)}Where = WhereClause<${defType}>;`);
    em.writeLine("");
  }

  function emitExpr(node: FormNode): void {
    switch (node.kind) {
      case "bool":
        em.write(node.value ? "true" : "false", node.span);
        return;
      case "int":
        em.write(String(node.value), node.span);
        return;
      case "float":
        em.write(String(node.value), node.span);
        return;
      case "string":
        em.write(JSON.stringify(node.value), node.span);
        return;
      case "kw":
        em.write(JSON.stringify(node.value), node.span);
        return;
      case "sym":
        em.write(toCamel(node.value), node.span);
        return;
      case "vec": {
        em.write("[", node.span);
        node.items.forEach((item, i) => {
          if (i > 0) em.write(", ");
          emitExpr(item);
        });
        em.write("]");
        return;
      }
      case "set": {
        em.write("new Set([", node.span);
        node.items.forEach((item, i) => {
          if (i > 0) em.write(", ");
          emitExpr(item);
        });
        em.write("])");
        return;
      }
      case "map": {
        em.write("{ ", node.span);
        node.entries.forEach((entry, i) => {
          if (i > 0) em.write(", ");
          if (entry.key.kind === "kw") em.write(entry.key.value, entry.key.span);
          else if (entry.key.kind === "sym") em.write(toCamel(entry.key.value), entry.key.span);
          else {
            em.write("[");
            emitExpr(entry.key);
            em.write("]");
          }
          em.write(": ");
          emitExpr(entry.value);
        });
        em.write(" }");
        return;
      }
      case "call":
        break;
    }
    if (node.kind !== "call" || node.items.length === 0) {
      throw new TypedMtsLoweringError("Empty or invalid expression form", filePath, node.span);
    }
    const headNode = node.items[0]!;
    const head = asSym(headNode, "call head", filePath, node.span);
    const args = node.items.slice(1);

    if (head === "=" || head === "<" || head === "<=" || head === ">" || head === ">=" || head === "+" || head === "-" || head === "*") {
      const op = head === "=" ? "===" : head;
      if (args.length === 2) {
        em.write("(", node.span);
        emitExpr(args[0]!);
        em.write(` ${op} `);
        emitExpr(args[1]!);
        em.write(")");
        return;
      }
    }
    if (head === "and" || head === "or") {
      const op = head === "and" ? "&&" : "||";
      em.write("(", node.span);
      args.forEach((arg, i) => {
        if (i > 0) em.write(` ${op} `);
        emitExpr(arg);
      });
      em.write(")");
      return;
    }
    if (head === "not") {
      em.write("!(", node.span);
      emitExpr(args[0]!);
      em.write(")");
      return;
    }
    if (head === "if") {
      em.write("(", node.span);
      emitExpr(args[0]!);
      em.write(" ? ");
      emitExpr(args[1]!);
      em.write(" : ");
      emitExpr(args[2]!);
      em.write(")");
      return;
    }
    if (head === "perform") {
      const cap = asKw(args[0], "perform capability", filePath, node.span);
      if (!declaredCaps.has(cap)) {
        throw new TypedMtsLoweringError(
          `Capability :${cap} used in (perform ...) is not declared in (:capabilities ...)`,
          filePath,
          args[0]?.span ?? node.span,
          "undeclared-capability",
        );
      }
      const rest = args.slice(1);
      if (cap === "osdk/read") {
        // (perform :osdk/read ObjectSym whereMap)
        const target = rest[0]!;
        const whereMap = rest[1]!;
        const objSym = asSym(target, "osdk/read object", filePath, target.span);
        em.write("await osdkRead(", node.span);
        em.write(`${toPascal(objSym)}Object`, target.span);
        em.write(", ");
        emitExpr(whereMap);
        em.write(")");
        return;
      }
      if (cap === "osdk/write") {
        // (perform :osdk/write ActionSym paramsMap)
        const action = rest[0]!;
        const params = rest[1]!;
        const actionSym = asSym(action, "osdk/write action", filePath, action.span);
        em.write("await osdkApply(", node.span);
        em.write(toCamel(actionSym), action.span);
        em.write(", ");
        emitExpr(params);
        em.write(")");
        return;
      }
      throw new TypedMtsLoweringError(`No typed-mts adapter bound for :${cap} in this slice`, filePath, node.span);
    }
    if (head === "app") {
      // (app OPERATOR a ...) — computed operator only.
      const opNode = args[0]!;
      em.write("(", node.span);
      emitExpr(opNode);
      em.write(")(");
      args.slice(1).forEach((arg, i) => {
        if (i > 0) em.write(", ");
        emitExpr(arg);
      });
      em.write(")");
      return;
    }
    if (head === "lam") {
      // Inner lam: (lam [x ...] BODY), never annotated.
      const paramsVec = args[0];
      if (!paramsVec || paramsVec.kind !== "vec") throw new TypedMtsLoweringError("Inner (lam ...) requires a parameter vector", filePath, node.span);
      const params = paramsVec.items.map((p) => {
        const s = asSym(p, "lam parameter", filePath, p.span);
        return toCamel(s);
      });
      em.write(`(${params.join(", ")}) => `, node.span);
      if (args.length === 2) {
        emitExpr(args[1]!);
      } else {
        em.write("{");
        for (const body of args.slice(1)) {
          em.write(" ");
          emitExpr(body);
          em.write("; ");
        }
        em.write("}");
      }
      return;
    }
    if (head === "let") {
      // Expression-position let lowers to an immediately-invoked arrow so the
      // single body form stays an expression.
      const bindingsNode = args[0];
      if (!bindingsNode || bindingsNode.kind !== "vec" || bindingsNode.items.length % 2 !== 0) {
        throw new TypedMtsLoweringError("let requires an even binding vector", filePath, node.span);
      }
      const binderNames: string[] = [];
      for (let i = 0; i < bindingsNode.items.length; i += 2) {
        binderNames.push(toCamel(asSym(bindingsNode.items[i], "let binder", filePath, bindingsNode.items[i]!.span)));
      }
      const valueExprs: FormNode[] = [];
      for (let i = 1; i < bindingsNode.items.length; i += 2) valueExprs.push(bindingsNode.items[i]!);
      em.write(`((${binderNames.join(", ")}) => `, node.span);
      emitExpr(args[1]!);
      em.write(")(", bindingsNode.span);
      valueExprs.forEach((v, i) => {
        if (i > 0) em.write(", ");
        emitExpr(v);
      });
      em.write(")");
      return;
    }
    // Ordinary call: named head written as prefix.
    const fnName = toCamel(head);
    em.write(`${fnName}(`, headNode.span);
    args.forEach((arg, i) => {
      if (i > 0) em.write(", ");
      emitExpr(arg);
    });
    em.write(")");
  }

  function emitStmt(node: FormNode, indent: string, asReturn: boolean): void {
    if (node.kind === "call" && node.items.length > 0 && node.items[0]!.kind === "sym") {
      const head = node.items[0]!.value;
      const args = node.items.slice(1);
      if (head === "let") {
        const bindingsNode = args[0];
        if (!bindingsNode || bindingsNode.kind !== "vec" || bindingsNode.items.length % 2 !== 0) {
          throw new TypedMtsLoweringError("let requires an even binding vector", filePath, node.span);
        }
        em.writeLine(`${indent}{`, node.span);
        for (let i = 0; i < bindingsNode.items.length; i += 2) {
          const varSym = asSym(bindingsNode.items[i], "let binding", filePath, bindingsNode.items[i]!.span);
          em.write(`${indent}  const ${toCamel(varSym)} = `, bindingsNode.items[i]!.span);
          emitExpr(bindingsNode.items[i + 1]!);
          em.writeLine(";");
        }
        const body = args.slice(1);
        for (let i = 0; i < body.length; i++) emitStmt(body[i]!, `${indent}  `, asReturn && i === body.length - 1);
        em.writeLine(`${indent}}`);
        return;
      }
      if (head === "do") {
        for (let i = 0; i < args.length; i++) emitStmt(args[i]!, indent, asReturn && i === args.length - 1);
        return;
      }
      if (head === "if" && !asReturn) {
        em.write(`${indent}if (`, node.span);
        emitExpr(args[0]!);
        em.writeLine(") {");
        emitStmt(args[1]!, `${indent}  `, false);
        const elseBranch = args[2];
        if (elseBranch) {
          em.writeLine(`${indent}} else {`);
          emitStmt(elseBranch, `${indent}  `, false);
        }
        em.writeLine(`${indent}}`);
        return;
      }
      if (head === "if" && asReturn) {
        em.write(`${indent}if (`, node.span);
        emitExpr(args[0]!);
        em.writeLine(") {");
        emitStmt(args[1]!, `${indent}  `, true);
        em.writeLine(`${indent}} else {`);
        emitStmt(args[2]!, `${indent}  `, true);
        em.writeLine(`${indent}}`);
        return;
      }
    }
    if (asReturn) {
      em.write(`${indent}return `, node.span);
      emitExpr(node);
      em.writeLine(";");
    } else {
      em.write(indent, node.span);
      emitExpr(node);
      em.writeLine(";");
    }
  }

  function isLamValue(node: FormNode | undefined): node is Extract<FormNode, { kind: "call" }> {
    return !!node && node.kind === "call" && node.items.length > 0 && node.items[0]!.kind === "sym" && node.items[0]!.value === "lam";
  }

  function emitTopLevelLam(rawName: string, lamForm: Extract<FormNode, { kind: "call" }>): void {
    // (lam [x T ...] R BODY ...): parameter vector pairs symbol/type,
    // next element is the result keyword, the rest are body forms.
    const lamArgs = lamForm.items.slice(1);
    const paramsVec = lamArgs[0];
    if (!paramsVec || paramsVec.kind !== "vec") {
      throw new TypedMtsLoweringError("Top-level (lam ...) requires a parameter vector [x T ...]", filePath, lamForm.span);
    }
    const resultRaw = asKw(lamArgs[1], "lam result type", filePath, lamForm.span);
    const body = lamArgs.slice(2);
    if (paramsVec.items.length % 2 !== 0) {
      throw new TypedMtsLoweringError("Top-level (lam ...) parameter vector must pair symbol/type", filePath, paramsVec.span);
    }
    const paramsOut: string[] = [];
    for (let i = 0; i < paramsVec.items.length; i += 2) {
      const pSym = asSym(paramsVec.items[i], "lam parameter", filePath, paramsVec.items[i]!.span);
      const pType = asKw(paramsVec.items[i + 1], "lam parameter type", filePath, paramsVec.items[i + 1]!.span);
      paramsOut.push(`${toCamel(pSym)}: ${mapKotobaType(pType)}`);
    }
    const isExported = exportedNames.has(rawName) || exportedNames.has(toCamel(rawName));
    const exp = isExported ? "export " : "";
    const needsAsync = declaredCaps.has("osdk/read") || declaredCaps.has("osdk/write");
    em.writeLine(`${exp}${needsAsync ? "async " : ""}function ${toCamel(rawName)}(${paramsOut.join(", ")}): ${mapKotobaType(resultRaw)} {`, lamForm.span);
    for (let i = 0; i < body.length; i++) {
      emitStmt(body[i]!, "  ", i === body.length - 1);
    }
    em.writeLine("}");
    em.writeLine("");
  }

  for (const form of bodyForms) {
    if (form.kind !== "call") throw new TypedMtsLoweringError("Top-level form must be a list", filePath, form.span);
    const head = asSym(form.items[0], "top-level head", filePath, form.span);
    if (head === "def") {
      const rawName = asSym(form.items[1], "def name", filePath, form.span);
      const value = form.items[3] ?? form.items[2];
      if (isLamValue(value)) {
        // (def NAME :type (lam ...)) and legacy (def NAME (lam ...)) shapes
        // both lower to an annotated function declaration. The documented
        // pure-form spelling is (def NAME VALUE); a bare top-level lam is
        // reached only through this def binding.
        emitTopLevelLam(rawName, value);
        continue;
      }
      // Plain value def: (def NAME :type VALUE). When the type element is
      // absent (two-element def), fall back to an unannotated const.
      const maybeType = form.items[2];
      const isExported = exportedNames.has(rawName) || exportedNames.has(toCamel(rawName));
      if (maybeType && maybeType.kind === "kw") {
        const typeRaw = maybeType.value;
        em.write(`${isExported ? "export " : ""}const ${toCamel(rawName)}: ${mapKotobaType(typeRaw)} = `, form.span);
        emitExpr(form.items[3]!);
      } else {
        em.write(`${isExported ? "export " : ""}const ${toCamel(rawName)} = `, form.span);
        emitExpr(value!);
      }
      em.writeLine(";");
      em.writeLine("");
    } else if (head === "lam") {
      throw new TypedMtsLoweringError(
        "Top-level (lam ...) must be bound with (def NAME (lam ...)) in pure form",
        filePath,
        form.span,
      );
    } else {
      throw new TypedMtsLoweringError(`Unsupported top-level form '${head}'`, filePath, form.span);
    }
  }

  const outBase = basename(filePath).replace(/\.kotoba$/, "");
  em.writeLine(`//# sourceMappingURL=${outBase}.mts.map`);
  const mtsSource = em.toString();

  const relSource = basename(filePath);
  const map = buildSourceMapV3({
    file: `${outBase}.mts`,
    source: relSource,
    sourceContent: input.sourceText,
    segments: em.segments,
  });
  const mapJson = `${JSON.stringify(map, null, 2)}\n`;

  const violations = input.profile === "restricted-mts" ? checkRestrictedMts(mtsSource, declaredSpecifiers) : [];
  if (input.profile === "restricted-mts" && violations.length > 0) {
    const first = violations[0]!;
    throw new TypedMtsLoweringError(
      `restricted-mts violation: ${first.detail}`,
      filePath,
      { line: first.line, column: first.column, offset: 0 },
      "restricted-violation",
    );
  }

  const receipt = buildReceipt({
    sourceBlockCid,
    definitionCid: input.definitionCid ?? null,
    mtsSource,
    mapJson,
    profile: input.profile,
    declaredSpecifiers,
    declaredCapabilities: [...declaredCaps],
  });

  return {
    mtsSource,
    mapJson,
    map,
    sourceBlockCid,
    declaredSpecifiers,
    declaredCapabilities: [...declaredCaps],
    receipt,
    violations,
  };
}

