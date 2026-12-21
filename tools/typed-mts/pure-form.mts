// KOTOBA-1034 Slice S-A: pure single S-Form reader with :form/r spans.
//
// Normative input is lang/pure-form.ipldsch + lang/pure-form.edn in
// kotoba-lang/kotoba-lang (spec lang/typed-mts-osdk.edn). The reader admits
// only the pure spelling: lists, vectors, maps, sets, strings, integers,
// decimal floats, symbols, keywords, booleans and ; comments. Reader macros
// (#?, #?@, #(, #', #_, quote/backquote/tilde/@/^/backslash dispatch) are
// refused fail-closed. Every node carries a 1-based (line, column) span so
// the lowering can emit a column-accurate v3 SourceMap.
//
// Prototype reuse: the span-tracking reader pattern from
// itonami-agent-sform-osdk/compiler/sform-parser.mts, with the reader-macro
// refusal tightened to the pure-form reader set and float support added.

import { createHash } from "node:crypto";

export interface Span {
  line: number; // 1-based
  column: number; // 1-based
  offset: number; // 0-based
}

export type FormNode =
  | { kind: "bool"; value: boolean; span: Span }
  | { kind: "int"; value: number; span: Span }
  | { kind: "float"; value: number; span: Span }
  | { kind: "string"; value: string; span: Span }
  | { kind: "sym"; value: string; span: Span }
  | { kind: "kw"; value: string; span: Span }
  | { kind: "call"; items: FormNode[]; span: Span }
  | { kind: "vec"; items: FormNode[]; span: Span }
  | { kind: "set"; items: FormNode[]; span: Span }
  | { kind: "map"; entries: Array<{ key: FormNode; value: FormNode }>; span: Span };

export class PureFormParseError extends Error {
  readonly span: Span;
  readonly reason: string;
  constructor(message: string, span: Span, reason = "reader-refused") {
    super(`${message} (at ${span.line}:${span.column})`);
    this.name = "PureFormParseError";
    this.span = span;
    this.reason = reason;
  }
}

const READER_MACRO_CHARS = new Set(["'", "`", "~", "@", "^", "\\"]);
const INT_RE = /^-?[0-9]+$/;
const FLOAT_RE = /^-?[0-9]+\.[0-9]+([eE][+-]?[0-9]+)?$/;

export function parsePureForms(source: string): FormNode[] {
  let idx = 0;
  let line = 1;
  let column = 1;
  const len = source.length;

  function currentSpan(): Span {
    return { line, column, offset: idx };
  }

  function advance(count = 1): void {
    for (let i = 0; i < count && idx < len; i++) {
      if (source[idx] === "\n") {
        line++;
        column = 1;
      } else {
        column++;
      }
      idx++;
    }
  }

  function skipWsAndComments(): void {
    while (idx < len) {
      const ch = source[idx]!;
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === ",") {
        advance();
      } else if (ch === ";") {
        while (idx < len && source[idx] !== "\n") advance();
      } else {
        break;
      }
    }
  }

  function readString(): FormNode {
    const start = currentSpan();
    advance();
    let out = "";
    while (idx < len) {
      const ch = source[idx]!;
      if (ch === '"') {
        advance();
        return { kind: "string", value: out, span: start };
      }
      if (ch === "\\") {
        advance();
        if (idx >= len) throw new PureFormParseError("Unterminated string escape", currentSpan());
        const esc = source[idx]!;
        advance();
        if (esc === "n") out += "\n";
        else if (esc === "r") out += "\r";
        else if (esc === "t") out += "\t";
        else if (esc === '"') out += '"';
        else if (esc === "\\") out += "\\";
        else if (esc === "u") {
          const hex = source.slice(idx, idx + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            throw new PureFormParseError("Invalid \\u escape in string literal", currentSpan());
          }
          advance(4);
          out += String.fromCharCode(Number.parseInt(hex, 16));
        } else {
          out += esc;
        }
      } else {
        out += ch;
        advance();
      }
    }
    throw new PureFormParseError("Unterminated string literal", start);
  }

  function isDelimiter(ch: string): boolean {
    return (
      ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "," ||
      ch === ";" || ch === "(" || ch === ")" || ch === "[" || ch === "]" ||
      ch === "{" || ch === "}" || ch === '"'
    );
  }

  function readAtom(): FormNode {
    const start = currentSpan();
    let tok = "";
    while (idx < len && !isDelimiter(source[idx]!)) {
      tok += source[idx]!;
      advance();
    }
    if (tok.length === 0) {
      throw new PureFormParseError(`Unexpected token '${source[idx] ?? "EOF"}'`, start);
    }
    if (tok === "true") return { kind: "bool", value: true, span: start };
    if (tok === "false") return { kind: "bool", value: false, span: start };
    if (INT_RE.test(tok)) return { kind: "int", value: Number.parseInt(tok, 10), span: start };
    if (FLOAT_RE.test(tok)) return { kind: "float", value: Number.parseFloat(tok), span: start };
    if (tok.startsWith(":")) {
      if (tok.length === 1) throw new PureFormParseError("Empty keyword literal ':'", start);
      return { kind: "kw", value: tok.slice(1), span: start };
    }
    for (const ch of tok) {
      if (READER_MACRO_CHARS.has(ch) || ch === "#") {
        throw new PureFormParseError(`Reader macro character '${ch}' is forbidden in pure form: '${tok}'`, start);
      }
    }
    return { kind: "sym", value: tok, span: start };
  }

  function readSeq(closeChar: string): FormNode[] {
    const items: FormNode[] = [];
    while (true) {
      skipWsAndComments();
      if (idx >= len) throw new PureFormParseError(`Expected closing '${closeChar}' before EOF`, currentSpan());
      if (source[idx] === closeChar) {
        advance();
        return items;
      }
      items.push(readForm());
    }
  }

  function readForm(): FormNode {
    skipWsAndComments();
    if (idx >= len) throw new PureFormParseError("Unexpected EOF while reading pure form", currentSpan());
    const start = currentSpan();
    const ch = source[idx]!;
    if (ch === "(") {
      advance();
      return { kind: "call", items: readSeq(")"), span: start };
    }
    if (ch === "[") {
      advance();
      return { kind: "vec", items: readSeq("]"), span: start };
    }
    if (ch === "{") {
      advance();
      const raw = readSeq("}");
      if (raw.length % 2 !== 0) {
        throw new PureFormParseError("Map literal requires an even number of key/value forms", start);
      }
      const entries: Array<{ key: FormNode; value: FormNode }> = [];
      for (let i = 0; i < raw.length; i += 2) {
        entries.push({ key: raw[i]!, value: raw[i + 1]! });
      }
      return { kind: "map", entries, span: start };
    }
    if (ch === "#" && source[idx + 1] === "{") {
      advance(2);
      return { kind: "set", items: readSeq("}"), span: start };
    }
    if (ch === "#") {
      const next = source[idx + 1] ?? "";
      throw new PureFormParseError(`Reader macro '#${next}' is refused in pure form (no #?, #?@, #( or #_)`, start);
    }
    if (READER_MACRO_CHARS.has(ch)) {
      throw new PureFormParseError(`Reader macro '${ch}' is refused in pure form`, start);
    }
    if (ch === '"') return readString();
    if (ch === ")" || ch === "]" || ch === "}") {
      throw new PureFormParseError(`Unmatched closing delimiter '${ch}'`, start);
    }
    return readAtom();
  }

  const forms: FormNode[] = [];
  while (true) {
    skipWsAndComments();
    if (idx >= len) break;
    forms.push(readForm());
  }
  return forms;
}

// IPLD Data Model representation per lang/pure-form.ipldsch: a call is a list,
// a vector is {\"vec\": [...]}, a set is {\"set\": [...]}, a map is
// {\"map\": [[k, v], ...]}, a symbol is {\"sym\": name}, a keyword is
// {\"kw\": name}, a float is {\"f64\": \"<8 bytes hex>\"}.
export function toCanonicalIpldForm(node: FormNode): unknown {
  switch (node.kind) {
    case "bool":
    case "int":
    case "string":
      return node.value;
    case "float": {
      const buf = Buffer.alloc(8);
      buf.writeDoubleBE(node.value, 0);
      return { f64: buf.toString("hex") };
    }
    case "sym":
      return { sym: node.value };
    case "kw":
      return { kw: node.value };
    case "call":
      return node.items.map(toCanonicalIpldForm);
    case "vec":
      return { vec: node.items.map(toCanonicalIpldForm) };
    case "set":
      return { set: node.items.map(toCanonicalIpldForm) };
    case "map":
      return { map: node.entries.map((e) => [toCanonicalIpldForm(e.key), toCanonicalIpldForm(e.value)]) };
  }
}

// Source-block CID addresses the source form. It is never a Definition CID
// (Definition CID comes from checked typed KIR, payload-v2, owned by
// kotoba-lang/kotoba-lang lang/code-identity.edn). The generated .mts hash is
// likewise not an identity claim; see integrity.mts.
export function computeSourceBlockCid(nodes: FormNode[]): string {
  const payload = JSON.stringify(nodes.map(toCanonicalIpldForm));
  const digest = createHash("sha256").update(payload, "utf8").digest("hex");
  return `cidv1-sha256-${digest}`;
}
