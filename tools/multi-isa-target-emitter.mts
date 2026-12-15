// Multi-ISA Target Emitter & Fail-Closed Verifier (Wave 5B, KOTOBA-1047 / KOTOBA-1045):
//   1. wasm32-unknown-unknown : Real WebAssembly 1.0 binary module lowered from Amu Kotoba kernels,
//                               verified via Node 26 WebAssembly.validate() + live instantiation.
//   2. x86_64-windows PE32+   : Real Windows x64 PE32+ DLL emitted from Amu x86_64 ELF64 ET_REL
//                               with strict W^X .text/.rdata/.pdata (SEH unwind)/.edata/.data.
//   3. arm64-ios Mach-O       : Real 64-bit ARM64 MH_DYLIB emitted from Amu aarch64 ELF64 ET_REL
//                               with LC_BUILD_VERSION (PLATFORM_IOS), strict W^X __TEXT/__DATA,
//                               LC_ID_DYLIB, and LC_SYMTAB.

import { createHash } from "node:crypto";
import {
  EM_AARCH64,
  EM_X86_64,
  R_AARCH64_ADD_ABS_LO12_NC,
  R_AARCH64_ADR_PREL_PG_HI21,
  R_AARCH64_NONE,
  R_X86_64_NONE,
  R_X86_64_PC32,
  SHF_ALLOC,
  SHF_EXECINSTR,
  SHF_WRITE,
  SHN_UNDEF,
  SHT_NOBITS,
  SHT_PROGBITS,
  STB_GLOBAL,
  STB_WEAK,
  STT_FUNC,
  parseElf64EtRel,
} from "./elf64-et-dyn-emitter.mts";

// --- Shared Error Handling ---

export type MultiIsaErrorCode =
  | "EMISA_WX_VIOLATION"
  | "EMISA_WASM_PARSE_ERROR"
  | "EMISA_WASM_INVALID_MAGIC"
  | "EMISA_WASM_INVALID_VERSION"
  | "EMISA_WASM_TRUNCATED"
  | "EMISA_WASM_OVERFLOW"
  | "EMISA_WASM_INVALID_MODULE"
  | "EMISA_PE_MALFORMED"
  | "EMISA_PE_INVALID_PDATA"
  | "EMISA_PE_INVALID_EDATA"
  | "EMISA_MACHO_MALFORMED"
  | "EMISA_MACHO_WRONG_PLATFORM"
  | "EMISA_UNSUPPORTED_RELOC";

export class MultiIsaValidationError extends Error {
  readonly code: MultiIsaErrorCode;

  constructor(code: MultiIsaErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "MultiIsaValidationError";
    this.code = code;
  }
}

function fail(code: MultiIsaErrorCode, message: string): never {
  throw new MultiIsaValidationError(code, message);
}

function alignUpNum(v: number, align: number): number {
  if (align <= 1) return v;
  const rem = v % align;
  return rem === 0 ? v : v + (align - rem);
}

function alignUpBig(v: bigint, align: bigint): bigint {
  if (align <= 1n) return v;
  const rem = v % align;
  return rem === 0n ? v : v + (align - rem);
}

// ============================================================================
// 1. wasm32-unknown-unknown Target Emitter & Verifier
// ============================================================================

export const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d]);
export const WASM_VERSION = Buffer.from([0x01, 0x00, 0x00, 0x00]);

const WASM_VALTYPE_I64 = 0x7e;

function encodeWasmUleb128(value: number): number[] {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    fail("EMISA_WASM_OVERFLOW", `ULEB128 value out of range: ${value}`);
  }
  let v = value >>> 0;
  const out: number[] = [];
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
  return out;
}

function encodeWasmSleb128Big(value: bigint): number[] {
  const minI64 = -(1n << 63n);
  const maxI64 = (1n << 63n) - 1n;
  if (value < minI64 || value > maxI64) {
    fail("EMISA_WASM_OVERFLOW", `i64 SLEB128 value out of range: ${value}`);
  }
  let v = value;
  const out: number[] = [];
  for (;;) {
    const byte = Number(v & 0x7fn);
    v >>= 7n;
    const signBit = (byte & 0x40) !== 0;
    if ((v === 0n && !signBit) || (v === -1n && signBit)) {
      out.push(byte);
      break;
    }
    out.push(byte | 0x80);
  }
  return out;
}

function readWasmUleb128(
  buf: Uint8Array,
  start: number,
  label: string,
): { readonly value: number; readonly next: number } {
  let result = 0;
  let shift = 0;
  let pos = start;
  while (pos < buf.length) {
    const b = buf[pos++];
    if (shift >= 35 || (shift === 28 && (b & 0xf0) !== 0)) {
      fail("EMISA_WASM_OVERFLOW", `${label}: ULEB128 exceeds 32 bits`);
    }
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) {
      return { value: result >>> 0, next: pos };
    }
    shift += 7;
  }
  fail("EMISA_WASM_TRUNCATED", `${label}: truncated ULEB128`);
}

function wasmSection(id: number, payload: readonly number[]): number[] {
  return [id, ...encodeWasmUleb128(payload.length), ...payload];
}

function wasmVec(items: readonly (readonly number[])[]): number[] {
  const out: number[] = [...encodeWasmUleb128(items.length)];
  for (const item of items) {
    for (const b of item) out.push(b);
  }
  return out;
}

function wasmStr(s: string): number[] {
  const b = Buffer.from(s, "utf8");
  return [...encodeWasmUleb128(b.length), ...b];
}

// Minimal S-expression parser for canonical Amu Kotoba kernel sources
type SExpr = string | SExpr[];

function tokenizeKotoba(source: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === ",") {
      i++;
      continue;
    }
    if (ch === ";") {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === "[" || ch === "]") {
      tokens.push(ch);
      i++;
      continue;
    }
    let j = i;
    while (
      j < source.length &&
      !" \t\r\n,()[]\";".includes(source[j])
    ) {
      j++;
    }
    tokens.push(source.slice(i, j));
    i = j;
  }
  return tokens;
}

function parseSExprs(source: string): SExpr[] {
  const tokens = tokenizeKotoba(source);
  let pos = 0;
  const parseOne = (): SExpr => {
    if (pos >= tokens.length) {
      fail("EMISA_WASM_PARSE_ERROR", "unexpected EOF while parsing Kotoba source");
    }
    const tok = tokens[pos++];
    if (tok === "(" || tok === "[") {
      const close = tok === "(" ? ")" : "]";
      const list: SExpr[] = [];
      while (pos < tokens.length && tokens[pos] !== close) {
        list.push(parseOne());
      }
      if (pos >= tokens.length || tokens[pos] !== close) {
        fail("EMISA_WASM_PARSE_ERROR", `unclosed "${tok}"`);
      }
      pos++;
      return list;
    }
    if (tok === ")" || tok === "]") {
      fail("EMISA_WASM_PARSE_ERROR", `unexpected closing delimiter "${tok}"`);
    }
    return tok;
  };
  const forms: SExpr[] = [];
  while (pos < tokens.length) {
    forms.push(parseOne());
  }
  return forms;
}

interface KotobaFnAst {
  readonly name: string;
  readonly params: readonly string[];
  readonly body: SExpr;
  readonly isPrivate: boolean;
}

function parseKotobaKernel(source: string): {
  readonly nsName: string;
  readonly exports: readonly string[];
  readonly functions: readonly KotobaFnAst[];
} {
  const forms = parseSExprs(source);
  let nsName = "amu_wasm";
  const explicitExports = new Set<string>();
  const functions: KotobaFnAst[] = [];

  for (const form of forms) {
    if (!Array.isArray(form) || form.length === 0 || typeof form[0] !== "string") {
      fail("EMISA_WASM_PARSE_ERROR", "expected top-level list form");
    }
    const head = form[0];
    if (head === "ns") {
      if (typeof form[1] !== "string") fail("EMISA_WASM_PARSE_ERROR", "ns missing name");
      nsName = form[1];
      for (let i = 2; i < form.length; i++) {
        const clause = form[i];
        if (Array.isArray(clause) && clause[0] === ":export" && Array.isArray(clause[1])) {
          for (const sym of clause[1]) {
            if (typeof sym === "string") explicitExports.add(sym);
          }
        }
      }
    } else if (head === "defn" || head === "defn-") {
      if (typeof form[1] !== "string" || !Array.isArray(form[2])) {
        fail("EMISA_WASM_PARSE_ERROR", `malformed ${head} declaration`);
      }
      const fnName = form[1];
      const rawParams = form[2];
      const params: string[] = [];
      for (let i = 0; i < rawParams.length; i++) {
        const p = rawParams[i];
        if (typeof p !== "string") fail("EMISA_WASM_PARSE_ERROR", `non-symbol param in ${fnName}`);
        if (p.startsWith(":")) continue; // skip type annotations like :i64
        params.push(p);
      }
      // Body is the last form (skip optional return type annotation like :i64)
      const body = form[form.length - 1];
      functions.push({
        name: fnName,
        params,
        body,
        isPrivate: head === "defn-",
      });
    } else {
      fail("EMISA_WASM_PARSE_ERROR", `unsupported top-level Kotoba form "${head}"`);
    }
  }

  if (functions.length === 0) {
    fail("EMISA_WASM_PARSE_ERROR", "Kotoba source defines no functions");
  }
  const exports =
    explicitExports.size > 0
      ? [...explicitExports]
      : functions.filter((f) => !f.isPrivate).map((f) => f.name);
  return { nsName, exports, functions };
}

const WASM_BINOP_I64: Readonly<Record<string, number>> = {
  "+": 0x7c, // i64.add
  "-": 0x7d, // i64.sub
  "*": 0x7e, // i64.mul
  "/": 0x7f, // i64.div_s
  rem: 0x81, // i64.rem_s
  "bit-and": 0x83, // i64.and
  "bit-or": 0x84, // i64.or
  "bit-xor": 0x85, // i64.xor
  "bit-shift-left": 0x86, // i64.shl
  "bit-shift-right": 0x87, // i64.shr_s
};

const WASM_CMP_I64: Readonly<Record<string, number>> = {
  "=": 0x51, // i64.eq
  "not=": 0x52, // i64.ne
  "<": 0x53, // i64.lt_s
  ">": 0x55, // i64.gt_s
  "<=": 0x57, // i64.le_s
  ">=": 0x59, // i64.ge_s
};

export interface EmitWasm32Result {
  readonly target: "wasm32-unknown-unknown";
  readonly bytes: Buffer;
  readonly exports: readonly string[];
  readonly functionSignatures: readonly { readonly name: string; readonly paramCount: number }[];
}

export function emitWasm32FromKotoba(kotobaSource: string): EmitWasm32Result {
  const kernel = parseKotobaKernel(kotobaSource);
  const fnIndexByName = new Map<string, number>();
  for (let i = 0; i < kernel.functions.length; i++) {
    fnIndexByName.set(kernel.functions[i].name, i);
  }

  // Deduplicate function types by param count (all params & result are i64)
  const typeIndexByArity = new Map<number, number>();
  const typeEntries: number[][] = [];
  const funcTypeIndices: number[] = [];

  for (const fn of kernel.functions) {
    const arity = fn.params.length;
    let typeIdx = typeIndexByArity.get(arity);
    if (typeIdx === undefined) {
      typeIdx = typeEntries.length;
      typeIndexByArity.set(arity, typeIdx);
      const paramTypes = new Array<number>(arity).fill(WASM_VALTYPE_I64);
      typeEntries.push([
        0x60, // func type
        ...encodeWasmUleb128(arity),
        ...paramTypes,
        1,
        WASM_VALTYPE_I64,
      ]);
    }
    funcTypeIndices.push(typeIdx);
  }

  // Compile each function body to Wasm bytecode
  const codeBodies: number[][] = [];
  for (const fn of kernel.functions) {
    const baseScope = new Map<string, number>();
    for (let i = 0; i < fn.params.length; i++) {
      baseScope.set(fn.params[i], i);
    }
    let nextLocal = fn.params.length;
    const code: number[] = [];

    const emitExpr = (expr: SExpr, scope: ReadonlyMap<string, number>, wantI32Cond = false): void => {
      if (typeof expr === "string") {
        const localIdx = scope.get(expr);
        if (localIdx !== undefined) {
          code.push(0x20, ...encodeWasmUleb128(localIdx)); // local.get
        } else if (/^-?\d+$/.test(expr)) {
          code.push(0x42, ...encodeWasmSleb128Big(BigInt(expr))); // i64.const
        } else {
          fail("EMISA_WASM_PARSE_ERROR", `unresolved identifier "${expr}" in function "${fn.name}"`);
        }
        if (wantI32Cond) {
          code.push(0x42, 0x00, 0x52); // i64.const 0; i64.ne -> i32
        }
        return;
      }

      if (expr.length === 0 || typeof expr[0] !== "string") {
        fail("EMISA_WASM_PARSE_ERROR", `malformed expression in function "${fn.name}"`);
      }
      const op = expr[0];

      if (op in WASM_BINOP_I64) {
        if (expr.length !== 3) {
          fail("EMISA_WASM_PARSE_ERROR", `binary op "${op}" expects 2 arguments`);
        }
        emitExpr(expr[1], scope, false);
        emitExpr(expr[2], scope, false);
        code.push(WASM_BINOP_I64[op]);
        if (wantI32Cond) code.push(0x42, 0x00, 0x52);
        return;
      }

      if (op in WASM_CMP_I64) {
        if (expr.length !== 3) {
          fail("EMISA_WASM_PARSE_ERROR", `comparison op "${op}" expects 2 arguments`);
        }
        emitExpr(expr[1], scope, false);
        emitExpr(expr[2], scope, false);
        code.push(WASM_CMP_I64[op]); // produces i32
        if (!wantI32Cond) {
          code.push(0xad); // i64.extend_i32_u
        }
        return;
      }

      if (op === "if") {
        if (expr.length !== 4) {
          fail("EMISA_WASM_PARSE_ERROR", `"if" expects (if cond then else)`);
        }
        emitExpr(expr[1], scope, true); // i32 condition
        code.push(0x04, WASM_VALTYPE_I64); // if (result i64)
        emitExpr(expr[2], scope, false);
        code.push(0x05); // else
        emitExpr(expr[3], scope, false);
        code.push(0x0b); // end
        if (wantI32Cond) code.push(0x42, 0x00, 0x52);
        return;
      }

      if (op === "let") {
        if (!Array.isArray(expr[1]) || expr[1].length % 2 !== 0 || expr.length < 3) {
          fail("EMISA_WASM_PARSE_ERROR", `malformed "let" bindings in function "${fn.name}"`);
        }
        const innerScope = new Map(scope);
        const bindings = expr[1];
        for (let bi = 0; bi < bindings.length; bi += 2) {
          const bName = bindings[bi];
          if (typeof bName !== "string") {
            fail("EMISA_WASM_PARSE_ERROR", `non-symbol let binding in "${fn.name}"`);
          }
          emitExpr(bindings[bi + 1], innerScope, false);
          const loc = nextLocal++;
          code.push(0x21, ...encodeWasmUleb128(loc)); // local.set
          innerScope.set(bName, loc);
        }
        for (let ei = 2; ei < expr.length; ei++) {
          const isLast = ei === expr.length - 1;
          emitExpr(expr[ei], innerScope, isLast && wantI32Cond);
          if (!isLast) code.push(0x1a); // drop
        }
        return;
      }

      const calleeIdx = fnIndexByName.get(op);
      if (calleeIdx !== undefined) {
        const callee = kernel.functions[calleeIdx];
        if (expr.length - 1 !== callee.params.length) {
          fail(
            "EMISA_WASM_PARSE_ERROR",
            `call to "${op}" expected ${callee.params.length} args, got ${expr.length - 1}`,
          );
        }
        for (let ai = 1; ai < expr.length; ai++) {
          emitExpr(expr[ai], scope, false);
        }
        code.push(0x10, ...encodeWasmUleb128(calleeIdx)); // call
        if (wantI32Cond) code.push(0x42, 0x00, 0x52);
        return;
      }

      fail("EMISA_WASM_PARSE_ERROR", `unsupported Kotoba operator "${op}" in wasm32 lowering`);
    };

    emitExpr(fn.body, baseScope, false);
    code.push(0x0b); // end function

    const extraLocals = nextLocal - fn.params.length;
    const localDecls =
      extraLocals > 0 ? [1, ...encodeWasmUleb128(extraLocals), WASM_VALTYPE_I64] : [0];
    const bodyBytes = [...localDecls, ...code];
    codeBodies.push([...encodeWasmUleb128(bodyBytes.length), ...bodyBytes]);
  }

  // Export section: exported functions + linear memory
  const exportEntries: number[][] = [];
  for (const expName of kernel.exports) {
    const idx = fnIndexByName.get(expName);
    if (idx === undefined) {
      fail("EMISA_WASM_PARSE_ERROR", `exported function "${expName}" not defined`);
    }
    exportEntries.push([...wasmStr(expName), 0x00, ...encodeWasmUleb128(idx)]);
  }
  exportEntries.push([...wasmStr("memory"), 0x02, 0x00]);

  // Producers custom section (provenance)
  const producersPayload = [
    ...wasmStr("producers"),
    1, // 1 field: "processed-by"
    ...wasmStr("processed-by"),
    1,
    ...wasmStr("amu-wave5b-wasm32-emitter"),
    ...wasmStr(kernel.nsName),
  ];

  const moduleBytes = Buffer.from([
    ...WASM_MAGIC,
    ...WASM_VERSION,
    ...wasmSection(1, wasmVec(typeEntries)), // Type
    ...wasmSection(3, wasmVec(funcTypeIndices.map((idx) => encodeWasmUleb128(idx)))), // Function
    ...wasmSection(5, [1, 0x01, 1, 16]), // Memory: min=1 page, max=16 pages
    ...wasmSection(7, wasmVec(exportEntries)), // Export
    ...wasmSection(10, wasmVec(codeBodies)), // Code
    ...wasmSection(0, producersPayload), // Custom provenance
  ]);

  return {
    target: "wasm32-unknown-unknown",
    bytes: moduleBytes,
    exports: [...kernel.exports, "memory"],
    functionSignatures: kernel.functions.map((f) => ({ name: f.name, paramCount: f.params.length })),
  };
}

export interface VerifiedWasm32Report {
  readonly valid: true;
  readonly target: "wasm32-unknown-unknown";
  readonly byteLength: number;
  readonly sectionIds: readonly number[];
  readonly webAssemblyValidated: true;
}

export function verifyWasm32Module(raw: Uint8Array): VerifiedWasm32Report {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length < 8) {
    fail("EMISA_WASM_TRUNCATED", `truncated Wasm binary (${buf.length} bytes < 8)`);
  }
  if (!buf.subarray(0, 4).equals(WASM_MAGIC)) {
    fail("EMISA_WASM_INVALID_MAGIC", `invalid Wasm magic: ${buf.subarray(0, 4).toString("hex")}`);
  }
  if (!buf.subarray(4, 8).equals(WASM_VERSION)) {
    fail("EMISA_WASM_INVALID_VERSION", `unsupported Wasm version: ${buf.subarray(4, 8).toString("hex")}`);
  }

  const sectionIds: number[] = [];
  let pos = 8;
  let lastOrderedId = 0;
  while (pos < buf.length) {
    const secId = buf[pos++];
    if (secId > 12) {
      fail("EMISA_WASM_INVALID_MODULE", `unknown Wasm section id ${secId}`);
    }
    if (secId !== 0) {
      if (secId <= lastOrderedId) {
        fail("EMISA_WASM_INVALID_MODULE", `out-of-order Wasm section id ${secId} after ${lastOrderedId}`);
      }
      lastOrderedId = secId;
    }
    const secSize = readWasmUleb128(buf, pos, `section[${secId}] size`);
    pos = secSize.next;
    if (pos + secSize.value > buf.length) {
      fail(
        "EMISA_WASM_TRUNCATED",
        `Wasm section ${secId} length ${secSize.value} exceeds module size ${buf.length}`,
      );
    }
    sectionIds.push(secId);
    pos += secSize.value;
  }

  if (!WebAssembly.validate(buf)) {
    fail("EMISA_WASM_INVALID_MODULE", "Node 26 WebAssembly.validate() rejected module");
  }

  return {
    valid: true,
    target: "wasm32-unknown-unknown",
    byteLength: buf.length,
    sectionIds,
    webAssemblyValidated: true,
  };
}

export async function executeWasm32Exports(
  raw: Uint8Array,
  invocations: readonly { readonly fn: string; readonly args: readonly bigint[]; readonly expected: bigint }[],
): Promise<readonly { readonly fn: string; readonly actual: bigint; readonly expected: bigint }[]> {
  verifyWasm32Module(raw);
  const { instance } = await WebAssembly.instantiate(raw);
  const results: { readonly fn: string; readonly actual: bigint; readonly expected: bigint }[] = [];
  for (const call of invocations) {
    const exported = instance.exports[call.fn];
    if (typeof exported !== "function") {
      fail("EMISA_WASM_INVALID_MODULE", `Wasm export "${call.fn}" missing or not a function`);
    }
    const actual = (exported as (...a: bigint[]) => bigint)(...call.args);
    if (actual !== call.expected) {
      fail(
        "EMISA_WASM_INVALID_MODULE",
        `Wasm export "${call.fn}" returned ${actual}, expected ${call.expected}`,
      );
    }
    results.push({ fn: call.fn, actual, expected: call.expected });
  }
  return results;
}

// ============================================================================
// 2. x86_64-windows PE32+ Emitter & Verifier
// ============================================================================

export const IMAGE_FILE_MACHINE_AMD64 = 0x8664;
export const IMAGE_NT_OPTIONAL_HDR64_MAGIC = 0x020b;
export const IMAGE_SCN_CNT_CODE = 0x00000020;
export const IMAGE_SCN_CNT_INITIALIZED_DATA = 0x00000040;
export const IMAGE_SCN_MEM_EXECUTE = 0x20000000;
export const IMAGE_SCN_MEM_READ = 0x40000000;
export const IMAGE_SCN_MEM_WRITE = 0x80000000;

export interface EmitPe32PlusOptions {
  readonly dllName: string;
  readonly imageBase?: bigint;
}

export interface EmitPe32PlusResult {
  readonly target: "x86_64-windows";
  readonly bytes: Buffer;
  readonly dllName: string;
  readonly exports: readonly string[];
  readonly pdataCount: number;
}

export function emitPe32PlusFromX64EtRel(
  etRelBytes: Uint8Array,
  options: EmitPe32PlusOptions,
): EmitPe32PlusResult {
  if (!options.dllName || options.dllName.includes("\0")) {
    fail("EMISA_PE_MALFORMED", "dllName must be non-empty without NUL bytes");
  }
  const parsed = parseElf64EtRel(etRelBytes);
  if (parsed.machine !== EM_X86_64) {
    fail("EMISA_PE_MALFORMED", `x86_64-windows PE32+ requires EM_X86_64 input, got ${parsed.machine}`);
  }
  const textSec = parsed.sectionsByName.get(".text");
  if (!textSec || textSec.type !== SHT_PROGBITS || (textSec.flags & SHF_EXECINSTR) === 0n) {
    fail("EMISA_PE_MALFORMED", "ET_REL input missing executable .text");
  }

  const rodataSec = parsed.sectionsByName.get(".rodata");
  const dataSec = parsed.sectionsByName.get(".data");
  const textBuf = Buffer.from(textSec.data);
  const dataBuf = dataSec ? Buffer.from(dataSec.data) : Buffer.alloc(16);
  const rodataPrefix = rodataSec ? Buffer.from(rodataSec.data) : Buffer.alloc(0);

  // Collect exported symbols
  const exports = parsed.symbols
    .filter((s) => s.index > 0 && (s.bind === STB_GLOBAL || s.bind === STB_WEAK) && s.shndx !== SHN_UNDEF && s.name)
    .sort((a, b) => a.name.localeCompare(b.name));
  const funcExports = exports
    .filter((s) => s.type === STT_FUNC && s.shndx === textSec.index)
    .sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));

  const sectionAlign = 0x1000;
  const fileAlign = 0x200;
  const headersSize = 0x400; // 1024 bytes >= DOS(128) + PE(4) + COFF(20) + Opt(240) + 5*40(200) = 592

  // Compute .rdata (rodata prefix + 4-byte aligned UNWIND_INFO records, 8 bytes each)
  const unwindStartInRdata = alignUpNum(rodataPrefix.length, 4);
  const unwindCount = Math.max(1, funcExports.length);
  const rdataBuf = Buffer.alloc(unwindStartInRdata + unwindCount * 8);
  rodataPrefix.copy(rdataBuf, 0);
  for (let i = 0; i < unwindCount; i++) {
    const off = unwindStartInRdata + i * 8;
    // Windows x64 UNWIND_INFO: Version=1, Flags=0 (byte 0 = 0x01), SizeOfProlog=4, CountOfCodes=1, FrameReg/Off=0
    rdataBuf[off] = 0x01;
    rdataBuf[off + 1] = 0x04;
    rdataBuf[off + 2] = 0x01;
    rdataBuf[off + 3] = 0x00;
    // UNWIND_CODE: CodeOffset=4, UnwindOp=UWOP_ALLOC_SMALL(2) | OpInfo=0 (8-byte alloc) -> 0x02
    rdataBuf[off + 4] = 0x04;
    rdataBuf[off + 5] = 0x02;
    // 2 bytes padding (UNWIND_CODE count rounded to even = 2 slots)
    rdataBuf[off + 6] = 0x00;
    rdataBuf[off + 7] = 0x00;
  }

  // Compute exact RVAs for all 5 sections: .text, .rdata, .pdata, .edata, .data
  const textRva = 0x1000;
  const rdataRva = alignUpNum(textRva + Math.max(1, textBuf.length), sectionAlign);
  const pdataRva = alignUpNum(rdataRva + Math.max(1, rdataBuf.length), sectionAlign);

  // Build .pdata (RUNTIME_FUNCTION: 12 bytes per exported function)
  const pdataEntries: { readonly begin: number; readonly end: number; readonly unwind: number }[] = [];
  if (funcExports.length > 0) {
    for (let i = 0; i < funcExports.length; i++) {
      const f = funcExports[i];
      const nextStart = i + 1 < funcExports.length ? Number(funcExports[i + 1].value) : textBuf.length;
      const startOff = Number(f.value);
      const size = f.size > 0n && startOff + Number(f.size) <= textBuf.length ? Number(f.size) : Math.max(1, nextStart - startOff);
      pdataEntries.push({
        begin: textRva + startOff,
        end: textRva + startOff + size,
        unwind: rdataRva + unwindStartInRdata + i * 8,
      });
    }
  } else {
    pdataEntries.push({
      begin: textRva,
      end: textRva + Math.max(1, textBuf.length),
      unwind: rdataRva + unwindStartInRdata,
    });
  }
  const pdataBuf = Buffer.alloc(pdataEntries.length * 12);
  for (let i = 0; i < pdataEntries.length; i++) {
    pdataBuf.writeUInt32LE(pdataEntries[i].begin, i * 12);
    pdataBuf.writeUInt32LE(pdataEntries[i].end, i * 12 + 4);
    pdataBuf.writeUInt32LE(pdataEntries[i].unwind, i * 12 + 8);
  }

  const edataRva = alignUpNum(pdataRva + Math.max(1, pdataBuf.length), sectionAlign);

  // Estimate .edata size first to compute dataRva (needed for export RVAs & .text PC32 patching!)
  const exportCount = exports.length;
  const edataHeaderLen = 40;
  const eatOff = edataHeaderLen;
  const nptOff = eatOff + exportCount * 4;
  const ordOff = nptOff + exportCount * 4;
  let strCur = ordOff + exportCount * 2;
  const dllNameOff = strCur;
  strCur += Buffer.byteLength(options.dllName, "utf8") + 1;
  const symNameOffs: number[] = [];
  for (const s of exports) {
    symNameOffs.push(strCur);
    strCur += Buffer.byteLength(s.name, "utf8") + 1;
  }
  const edataSize = strCur;
  const dataRva = alignUpNum(edataRva + Math.max(1, edataSize), sectionAlign);

  // Patch R_X86_64_PC32 relocations in .text (resolving .data / .rodata / .text targets)
  const textRelas = parsed.relasBySection.get(textSec.index) ?? [];
  for (const rela of textRelas) {
    if (rela.type === R_X86_64_NONE) continue;
    const sym = parsed.symbols[rela.symIndex];
    if (rela.type !== R_X86_64_PC32 || sym.shndx === SHN_UNDEF) {
      fail(
        "EMISA_UNSUPPORTED_RELOC",
        `PE32+ emitter supports PC32 to defined sections (got type=${rela.type} sym="${sym.name}" shndx=${sym.shndx})`,
      );
    }
    let targetRva = 0;
    if (sym.shndx === textSec.index) targetRva = textRva + Number(sym.value);
    else if (dataSec && sym.shndx === dataSec.index) targetRva = dataRva + Number(sym.value);
    else if (rodataSec && sym.shndx === rodataSec.index) targetRva = rdataRva + Number(sym.value);
    else fail("EMISA_PE_MALFORMED", `relocation target section ${sym.shndx} not mapped in PE32+`);

    const patchOff = Number(rela.offset);
    const patchRva = textRva + patchOff;
    const disp = targetRva + Number(rela.addend) - patchRva;
    textBuf.writeInt32LE(disp, patchOff);
  }

  // Encode .edata (IMAGE_EXPORT_DIRECTORY + EAT + NPT + Ordinal Table + Strings)
  const edataBuf = Buffer.alloc(edataSize);
  edataBuf.writeUInt32LE(0, 0); // Characteristics
  edataBuf.writeUInt32LE(0, 4); // TimeDateStamp
  edataBuf.writeUInt16LE(1, 8); // MajorVersion
  edataBuf.writeUInt16LE(0, 10); // MinorVersion
  edataBuf.writeUInt32LE(edataRva + dllNameOff, 12); // Name RVA
  edataBuf.writeUInt32LE(1, 16); // Ordinal Base
  edataBuf.writeUInt32LE(exportCount, 20); // NumberOfFunctions
  edataBuf.writeUInt32LE(exportCount, 24); // NumberOfNames
  edataBuf.writeUInt32LE(edataRva + eatOff, 28); // AddressOfFunctions
  edataBuf.writeUInt32LE(edataRva + nptOff, 32); // AddressOfNames
  edataBuf.writeUInt32LE(edataRva + ordOff, 36); // AddressOfNameOrdinals

  for (let i = 0; i < exportCount; i++) {
    const sym = exports[i];
    let symRva = textRva + Number(sym.value);
    if (dataSec && sym.shndx === dataSec.index) symRva = dataRva + Number(sym.value);
    else if (rodataSec && sym.shndx === rodataSec.index) symRva = rdataRva + Number(sym.value);
    edataBuf.writeUInt32LE(symRva, eatOff + i * 4);
    edataBuf.writeUInt32LE(edataRva + symNameOffs[i], nptOff + i * 4);
    edataBuf.writeUInt16LE(i, ordOff + i * 2);
  }
  Buffer.from(options.dllName, "utf8").copy(edataBuf, dllNameOff);
  for (let i = 0; i < exportCount; i++) {
    Buffer.from(exports[i].name, "utf8").copy(edataBuf, symNameOffs[i]);
  }

  // Layout PE32+ sections on disk (FileAlignment = 0x200)
  interface PeSec {
    readonly name: string;
    readonly rva: number;
    readonly buf: Buffer;
    readonly chars: number;
    readonly rawOff: number;
    readonly rawSize: number;
  }
  const rawList: { name: string; rva: number; buf: Buffer; chars: number }[] = [
    { name: ".text", rva: textRva, buf: textBuf, chars: IMAGE_SCN_CNT_CODE | IMAGE_SCN_MEM_EXECUTE | IMAGE_SCN_MEM_READ },
    { name: ".rdata", rva: rdataRva, buf: rdataBuf, chars: IMAGE_SCN_CNT_INITIALIZED_DATA | IMAGE_SCN_MEM_READ },
    { name: ".pdata", rva: pdataRva, buf: pdataBuf, chars: IMAGE_SCN_CNT_INITIALIZED_DATA | IMAGE_SCN_MEM_READ },
    { name: ".edata", rva: edataRva, buf: edataBuf, chars: IMAGE_SCN_CNT_INITIALIZED_DATA | IMAGE_SCN_MEM_READ },
    { name: ".data", rva: dataRva, buf: dataBuf, chars: IMAGE_SCN_CNT_INITIALIZED_DATA | IMAGE_SCN_MEM_READ | IMAGE_SCN_MEM_WRITE },
  ];

  let fileCursor = headersSize;
  const peSecs: PeSec[] = [];
  for (const s of rawList) {
    const rawSize = alignUpNum(Math.max(1, s.buf.length), fileAlign);
    peSecs.push({ ...s, rawOff: fileCursor, rawSize });
    fileCursor += rawSize;
  }

  const sizeOfImage = alignUpNum(dataRva + Math.max(1, dataBuf.length), sectionAlign);
  const out = Buffer.alloc(fileCursor);

  // DOS Header
  out[0] = 0x4d; // 'M'
  out[1] = 0x5a; // 'Z'
  out.writeUInt32LE(0x80, 0x3c); // e_lfanew

  // PE Signature
  const peOff = 0x80;
  out.write("PE\0\0", peOff, "ascii");

  // COFF File Header (20 bytes at peOff + 4)
  const coffOff = peOff + 4;
  out.writeUInt16LE(IMAGE_FILE_MACHINE_AMD64, coffOff);
  out.writeUInt16LE(peSecs.length, coffOff + 2);
  out.writeUInt32LE(0, coffOff + 4); // TimeDateStamp
  out.writeUInt32LE(0, coffOff + 8); // PointerToSymbolTable
  out.writeUInt32LE(0, coffOff + 12); // NumberOfSymbols
  out.writeUInt16LE(240, coffOff + 16); // SizeOfOptionalHeader
  out.writeUInt16LE(0x2022, coffOff + 18); // EXECUTABLE_IMAGE | LARGE_ADDRESS_AWARE | DLL

  // Optional Header PE32+ (240 bytes at coffOff + 20)
  const optOff = coffOff + 20;
  out.writeUInt16LE(IMAGE_NT_OPTIONAL_HDR64_MAGIC, optOff);
  out[optOff + 2] = 14; // MajorLinkerVersion
  out[optOff + 3] = 0;
  out.writeUInt32LE(peSecs[0].rawSize, optOff + 4); // SizeOfCode
  out.writeUInt32LE(
    peSecs[1].rawSize + peSecs[2].rawSize + peSecs[3].rawSize + peSecs[4].rawSize,
    optOff + 8,
  ); // SizeOfInitializedData
  out.writeUInt32LE(0, optOff + 12); // SizeOfUninitializedData
  out.writeUInt32LE(0, optOff + 16); // AddressOfEntryPoint
  out.writeUInt32LE(textRva, optOff + 20); // BaseOfCode
  out.writeBigUInt64LE(options.imageBase ?? 0x180000000n, optOff + 24); // ImageBase
  out.writeUInt32LE(sectionAlign, optOff + 32);
  out.writeUInt32LE(fileAlign, optOff + 36);
  out.writeUInt16LE(6, optOff + 40); // MajorOSVersion
  out.writeUInt16LE(6, optOff + 48); // MajorSubsystemVersion
  out.writeUInt32LE(sizeOfImage, optOff + 56);
  out.writeUInt32LE(headersSize, optOff + 60);
  out.writeUInt16LE(3, optOff + 68); // IMAGE_SUBSYSTEM_WINDOWS_CUI
  out.writeUInt16LE(0x0160, optOff + 70); // HIGH_ENTROPY_VA | DYNAMIC_BASE | NX_COMPAT
  out.writeBigUInt64LE(0x100000n, optOff + 72); // SizeOfStackReserve
  out.writeBigUInt64LE(0x1000n, optOff + 80); // SizeOfStackCommit
  out.writeBigUInt64LE(0x100000n, optOff + 88); // SizeOfHeapReserve
  out.writeBigUInt64LE(0x1000n, optOff + 96); // SizeOfHeapCommit
  out.writeUInt32LE(16, optOff + 108); // NumberOfRvaAndSizes

  // Data Directories (at optOff + 112, 16 * 8 bytes)
  const ddOff = optOff + 112;
  // Dir 0: Export Table (.edata)
  out.writeUInt32LE(edataRva, ddOff);
  out.writeUInt32LE(edataSize, ddOff + 4);
  // Dir 3: Exception Table (.pdata)
  out.writeUInt32LE(pdataRva, ddOff + 3 * 8);
  out.writeUInt32LE(pdataBuf.length, ddOff + 3 * 8 + 4);

  // Section Headers (40 bytes each at optOff + 240)
  const secHdrOff = optOff + 240;
  for (let i = 0; i < peSecs.length; i++) {
    const s = peSecs[i];
    const base = secHdrOff + i * 40;
    Buffer.from(s.name, "ascii").copy(out, base, 0, Math.min(8, s.name.length));
    out.writeUInt32LE(s.buf.length, base + 8); // VirtualSize
    out.writeUInt32LE(s.rva, base + 12); // VirtualAddress
    out.writeUInt32LE(s.rawSize, base + 16); // SizeOfRawData
    out.writeUInt32LE(s.rawOff, base + 20); // PointerToRawData
    out.writeUInt32LE(s.chars >>> 0, base + 36); // Characteristics
    s.buf.copy(out, s.rawOff);
  }

  return {
    target: "x86_64-windows",
    bytes: out,
    dllName: options.dllName,
    exports: exports.map((s) => s.name),
    pdataCount: pdataEntries.length,
  };
}

export interface VerifiedPe32PlusReport {
  readonly valid: true;
  readonly target: "x86_64-windows";
  readonly machine: number;
  readonly magic: number;
  readonly dllName: string;
  readonly sections: readonly { readonly name: string; readonly rva: number; readonly virtualSize: number; readonly characteristics: number }[];
  readonly exports: readonly string[];
  readonly pdataEntries: readonly { readonly beginRva: number; readonly endRva: number; readonly unwindInfoRva: number }[];
  readonly wxViolations: 0;
}

export function verifyPe32Plus(raw: Uint8Array): VerifiedPe32PlusReport {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length < 0x100 || buf[0] !== 0x4d || buf[1] !== 0x5a) {
    fail("EMISA_PE_MALFORMED", "invalid MZ DOS header");
  }
  const lfanew = buf.readUInt32LE(0x3c);
  if (lfanew + 24 + 240 > buf.length) {
    fail("EMISA_PE_MALFORMED", `e_lfanew 0x${lfanew.toString(16)} out of bounds`);
  }
  if (buf.subarray(lfanew, lfanew + 4).toString("ascii") !== "PE\0\0") {
    fail("EMISA_PE_MALFORMED", "missing PE\\0\\0 signature");
  }
  const coffOff = lfanew + 4;
  const machine = buf.readUInt16LE(coffOff);
  const numSections = buf.readUInt16LE(coffOff + 2);
  const optSize = buf.readUInt16LE(coffOff + 16);
  if (machine !== IMAGE_FILE_MACHINE_AMD64) {
    fail("EMISA_PE_MALFORMED", `expected IMAGE_FILE_MACHINE_AMD64 (0x8664), got 0x${machine.toString(16)}`);
  }
  if (optSize < 240) {
    fail("EMISA_PE_MALFORMED", `PE32+ optional header too small (${optSize} < 240)`);
  }
  const optOff = coffOff + 20;
  const magic = buf.readUInt16LE(optOff);
  if (magic !== IMAGE_NT_OPTIONAL_HDR64_MAGIC) {
    fail("EMISA_PE_MALFORMED", `expected PE32+ Magic 0x20b, got 0x${magic.toString(16)}`);
  }
  const ddOff = optOff + 112;
  const exportDirRva = buf.readUInt32LE(ddOff);
  const exportDirSize = buf.readUInt32LE(ddOff + 4);
  const excDirRva = buf.readUInt32LE(ddOff + 3 * 8);
  const excDirSize = buf.readUInt32LE(ddOff + 3 * 8 + 4);

  const secHdrOff = optOff + optSize;
  if (secHdrOff + numSections * 40 > buf.length) {
    fail("EMISA_PE_MALFORMED", "PE section header table exceeds file length");
  }

  interface ParsedPeSec {
    readonly name: string;
    readonly virtualSize: number;
    readonly rva: number;
    readonly rawSize: number;
    readonly rawOff: number;
    readonly characteristics: number;
  }
  const sections: ParsedPeSec[] = [];
  for (let i = 0; i < numSections; i++) {
    const base = secHdrOff + i * 40;
    const rawName = buf.subarray(base, base + 8);
    const nulIdx = rawName.indexOf(0);
    const name = rawName.subarray(0, nulIdx === -1 ? 8 : nulIdx).toString("ascii");
    const virtualSize = buf.readUInt32LE(base + 8);
    const rva = buf.readUInt32LE(base + 12);
    const rawSize = buf.readUInt32LE(base + 16);
    const rawOff = buf.readUInt32LE(base + 20);
    const characteristics = buf.readUInt32LE(base + 36);

    if ((characteristics & IMAGE_SCN_MEM_WRITE) !== 0 && (characteristics & IMAGE_SCN_MEM_EXECUTE) !== 0) {
      fail("EMISA_WX_VIOLATION", `PE32+ section "${name}" has forbidden WRITE | EXECUTE characteristics`);
    }
    if (rawOff + rawSize > buf.length) {
      fail("EMISA_PE_MALFORMED", `PE32+ section "${name}" raw data exceeds file length`);
    }
    sections.push({ name, virtualSize, rva, rawSize, rawOff, characteristics });
  }

  const rvaToFileOff = (rva: number, size: number, errCode: MultiIsaErrorCode): number => {
    for (const s of sections) {
      if (rva >= s.rva && rva + size <= s.rva + Math.max(s.virtualSize, s.rawSize)) {
        const off = s.rawOff + (rva - s.rva);
        if (off + size <= buf.length) return off;
      }
    }
    fail(errCode, `RVA range [0x${rva.toString(16)}, 0x${(rva + size).toString(16)}) not mapped in any PE32+ section`);
  };

  const readPeCStr = (rva: number, errCode: MultiIsaErrorCode): string => {
    const off = rvaToFileOff(rva, 1, errCode);
    let end = off;
    while (end < buf.length && buf[end] !== 0) end++;
    if (end >= buf.length) fail(errCode, `unterminated PE string at RVA 0x${rva.toString(16)}`);
    return buf.subarray(off, end).toString("utf8");
  };

  // Validate .pdata RUNTIME_FUNCTION + UNWIND_INFO
  if (excDirRva === 0 || excDirSize === 0 || excDirSize % 12 !== 0) {
    fail("EMISA_PE_INVALID_PDATA", `invalid EXCEPTION directory (.pdata) RVA=0x${excDirRva.toString(16)} size=${excDirSize}`);
  }
  const textSec = sections.find((s) => s.name === ".text");
  if (!textSec) fail("EMISA_PE_MALFORMED", "missing .text section");
  const pdataOff = rvaToFileOff(excDirRva, excDirSize, "EMISA_PE_INVALID_PDATA");
  const pdataEntries: { readonly beginRva: number; readonly endRva: number; readonly unwindInfoRva: number }[] = [];
  let prevBegin = -1;
  for (let i = 0; i < excDirSize / 12; i++) {
    const beginRva = buf.readUInt32LE(pdataOff + i * 12);
    const endRva = buf.readUInt32LE(pdataOff + i * 12 + 4);
    const unwindInfoRva = buf.readUInt32LE(pdataOff + i * 12 + 8);
    if (beginRva >= endRva || beginRva < textSec.rva || endRva > textSec.rva + textSec.virtualSize) {
      fail("EMISA_PE_INVALID_PDATA", `.pdata[${i}] range [0x${beginRva.toString(16)}, 0x${endRva.toString(16)}) invalid`);
    }
    if (beginRva < prevBegin) {
      fail("EMISA_PE_INVALID_PDATA", `.pdata[${i}] entries must be sorted by BeginAddress`);
    }
    prevBegin = beginRva;
    const unwindOff = rvaToFileOff(unwindInfoRva, 4, "EMISA_PE_INVALID_PDATA");
    const unwindVer = buf[unwindOff] & 0x07;
    if (unwindVer !== 1 && unwindVer !== 2) {
      fail("EMISA_PE_INVALID_PDATA", `.pdata[${i}] UNWIND_INFO version ${unwindVer} invalid`);
    }
    pdataEntries.push({ beginRva, endRva, unwindInfoRva });
  }

  // Validate .edata IMAGE_EXPORT_DIRECTORY
  if (exportDirRva === 0 || exportDirSize < 40) {
    fail("EMISA_PE_INVALID_EDATA", `missing or undersized EXPORT directory (.edata)`);
  }
  const edataOff = rvaToFileOff(exportDirRva, 40, "EMISA_PE_INVALID_EDATA");
  const dllNameRva = buf.readUInt32LE(edataOff + 12);
  const numFuncs = buf.readUInt32LE(edataOff + 20);
  const numNames = buf.readUInt32LE(edataOff + 24);
  const eatRva = buf.readUInt32LE(edataOff + 28);
  const nptRva = buf.readUInt32LE(edataOff + 32);
  const ordRva = buf.readUInt32LE(edataOff + 36);
  const dllName = readPeCStr(dllNameRva, "EMISA_PE_INVALID_EDATA");
  if (!dllName) fail("EMISA_PE_INVALID_EDATA", "empty DLL name in .edata");

  const eatFileOff = rvaToFileOff(eatRva, numFuncs * 4, "EMISA_PE_INVALID_EDATA");
  const nptFileOff = rvaToFileOff(nptRva, numNames * 4, "EMISA_PE_INVALID_EDATA");
  const ordFileOff = rvaToFileOff(ordRva, numNames * 2, "EMISA_PE_INVALID_EDATA");

  const exportedNames: string[] = [];
  for (let i = 0; i < numNames; i++) {
    const nameRva = buf.readUInt32LE(nptFileOff + i * 4);
    const ord = buf.readUInt16LE(ordFileOff + i * 2);
    if (ord >= numFuncs) {
      fail("EMISA_PE_INVALID_EDATA", `.edata ordinal ${ord} >= NumberOfFunctions ${numFuncs}`);
    }
    const fnRva = buf.readUInt32LE(eatFileOff + ord * 4);
    rvaToFileOff(fnRva, 1, "EMISA_PE_INVALID_EDATA");
    const symName = readPeCStr(nameRva, "EMISA_PE_INVALID_EDATA");
    if (i > 0 && symName.localeCompare(exportedNames[i - 1]) < 0) {
      fail("EMISA_PE_INVALID_EDATA", `.edata export name table not sorted ("${symName}" after "${exportedNames[i - 1]}")`);
    }
    exportedNames.push(symName);
  }

  return {
    valid: true,
    target: "x86_64-windows",
    machine,
    magic,
    dllName,
    sections: sections.map((s) => ({
      name: s.name,
      rva: s.rva,
      virtualSize: s.virtualSize,
      characteristics: s.characteristics,
    })),
    exports: exportedNames,
    pdataEntries,
    wxViolations: 0,
  };
}

// ============================================================================
// 3. arm64-ios Mach-O MH_DYLIB Emitter & Verifier
// ============================================================================

export const MH_MAGIC_64 = 0xfeedfacf;
export const CPU_TYPE_ARM64 = 0x0100000c;
export const MH_DYLIB = 6;
export const LC_SEGMENT_64 = 0x19;
export const LC_SYMTAB = 0x02;
export const LC_DYSYMTAB = 0x0b;
export const LC_ID_DYLIB = 0x0d;
export const LC_UUID = 0x1b;
export const LC_BUILD_VERSION = 0x32;
export const PLATFORM_IOS = 2;
export const VM_PROT_READ = 1;
export const VM_PROT_WRITE = 2;
export const VM_PROT_EXECUTE = 4;

export interface EmitArm64IosMachOOptions {
  readonly installName: string;
  /** Encoded as (major << 16) | (minor << 8) | patch. Default iOS 17.0.0 (0x00110000). */
  readonly minIosVersion?: number;
  /** Default iOS 18.0.0 SDK (0x00120000). */
  readonly sdkVersion?: number;
}

export interface EmitArm64IosMachOResult {
  readonly target: "arm64-ios";
  readonly bytes: Buffer;
  readonly installName: string;
  readonly platform: typeof PLATFORM_IOS;
  readonly exports: readonly string[];
}

function writeFixedName16(buf: Buffer, off: number, name: string): void {
  Buffer.from(name, "ascii").copy(buf, off, 0, Math.min(16, name.length));
}

function readFixedName16(buf: Buffer, off: number): string {
  const slice = buf.subarray(off, off + 16);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul === -1 ? 16 : nul).toString("ascii");
}

function patchAarch64AdrpWord(baseWord: number, pageDelta: bigint): number {
  const imm21 = Number(pageDelta & 0x1fffffn);
  const immlo = imm21 & 0x3;
  const immhi = (imm21 >>> 2) & 0x7ffff;
  return ((baseWord & 0x9f00001f) | (immlo << 29) | (immhi << 5)) >>> 0;
}

function patchAarch64AddLo12Word(baseWord: number, targetAddr: bigint): number {
  const imm12 = Number(targetAddr & 0xfffn);
  return ((baseWord & 0xffc003ff) | (imm12 << 10)) >>> 0;
}

export function emitArm64IosMachOFromA64EtRel(
  etRelBytes: Uint8Array,
  options: EmitArm64IosMachOOptions,
): EmitArm64IosMachOResult {
  if (!options.installName || options.installName.includes("\0")) {
    fail("EMISA_MACHO_MALFORMED", "installName must be non-empty without NUL bytes");
  }
  const parsed = parseElf64EtRel(etRelBytes);
  if (parsed.machine !== EM_AARCH64) {
    fail("EMISA_MACHO_MALFORMED", `arm64-ios Mach-O requires EM_AARCH64 input, got ${parsed.machine}`);
  }
  const textSec = parsed.sectionsByName.get(".text");
  if (!textSec || textSec.type !== SHT_PROGBITS || (textSec.flags & SHF_EXECINSTR) === 0n) {
    fail("EMISA_MACHO_MALFORMED", "ET_REL input missing executable .text");
  }

  const dataSec = parsed.sectionsByName.get(".data");
  const rodataSec = parsed.sectionsByName.get(".rodata");
  const textBuf = Buffer.from(textSec.data);
  const dataBuf = dataSec ? Buffer.from(dataSec.data) : Buffer.alloc(16);
  const rodataBuf = rodataSec && rodataSec.type !== SHT_NOBITS ? Buffer.from(rodataSec.data) : Buffer.alloc(0);

  const pageSize = 0x4000; // 16 KiB iOS page alignment
  const textSegVm = 0x0000n;
  const textCodeOff = 0x1000; // Plenty of space for Mach-O header + 8 load commands
  const rodataOff = rodataBuf.length > 0 ? alignUpNum(textCodeOff + textBuf.length, 16) : 0;
  const textSegSize = alignUpNum(
    rodataBuf.length > 0 ? rodataOff + rodataBuf.length : textCodeOff + textBuf.length,
    pageSize,
  );
  const dataSegVm = BigInt(textSegSize);
  const dataSegOff = textSegSize;
  const dataSegSize = alignUpNum(Math.max(16, dataBuf.length), pageSize);
  const linkeditSegVm = dataSegVm + BigInt(dataSegSize);
  const linkeditSegOff = dataSegOff + dataSegSize;

  // Patch AArch64 PIC relocations in .text targeting __DATA,__data / __TEXT,__const
  const textRelas = parsed.relasBySection.get(textSec.index) ?? [];
  for (const rela of textRelas) {
    if (rela.type === R_AARCH64_NONE) continue;
    const sym = parsed.symbols[rela.symIndex];
    if (sym.shndx === SHN_UNDEF) {
      fail("EMISA_UNSUPPORTED_RELOC", `arm64-ios standalone dylib forbids undefined symbol "${sym.name}"`);
    }
    let targetVm = 0n;
    if (sym.shndx === textSec.index) targetVm = textSegVm + BigInt(textCodeOff) + sym.value + rela.addend;
    else if (dataSec && sym.shndx === dataSec.index) targetVm = dataSegVm + sym.value + rela.addend;
    else if (rodataSec && sym.shndx === rodataSec.index) targetVm = textSegVm + BigInt(rodataOff) + sym.value + rela.addend;
    else fail("EMISA_MACHO_MALFORMED", `unmapped relocation target section ${sym.shndx}`);

    const patchOff = Number(rela.offset);
    const patchVm = textSegVm + BigInt(textCodeOff) + rela.offset;
    const word = textBuf.readUInt32LE(patchOff);
    if (rela.type === R_AARCH64_ADR_PREL_PG_HI21) {
      const pageDelta = (targetVm >> 12n) - (patchVm >> 12n);
      textBuf.writeUInt32LE(patchAarch64AdrpWord(word, pageDelta), patchOff);
    } else if (rela.type === R_AARCH64_ADD_ABS_LO12_NC) {
      textBuf.writeUInt32LE(patchAarch64AddLo12Word(word, targetVm), patchOff);
    } else {
      fail("EMISA_UNSUPPORTED_RELOC", `unsupported AArch64 relocation ${rela.type} for arm64-ios Mach-O`);
    }
  }

  // Build __LINKEDIT symbol table (nlist_64) & string table
  const exportedSyms = parsed.symbols
    .filter((s) => s.index > 0 && (s.bind === STB_GLOBAL || s.bind === STB_WEAK) && s.shndx !== SHN_UNDEF && s.name)
    .sort((a, b) => a.name.localeCompare(b.name));

  const strChunks: Buffer[] = [Buffer.from([0x20, 0x00])]; // leading " \0" convention
  let strCursor = 2;
  const nlistBuf = Buffer.alloc(exportedSyms.length * 16);
  const textSectNum = 1;
  const dataSectNum = rodataBuf.length > 0 ? 3 : 2;

  for (let i = 0; i < exportedSyms.length; i++) {
    const sym = exportedSyms[i];
    const machName = sym.name.startsWith("_") ? sym.name : `_${sym.name}`;
    const nameOff = strCursor;
    const nameBytes = Buffer.from(machName, "utf8");
    strChunks.push(nameBytes, Buffer.from([0]));
    strCursor += nameBytes.length + 1;

    let sectNum = textSectNum;
    let nValue = textSegVm + BigInt(textCodeOff) + sym.value;
    if (dataSec && sym.shndx === dataSec.index) {
      sectNum = dataSectNum;
      nValue = dataSegVm + sym.value;
    } else if (rodataSec && sym.shndx === rodataSec.index) {
      sectNum = 2;
      nValue = textSegVm + BigInt(rodataOff) + sym.value;
    }

    const off = i * 16;
    nlistBuf.writeUInt32LE(nameOff, off); // n_strx
    nlistBuf[off + 4] = 0x0f; // N_SECT (0x0e) | N_EXT (0x01)
    nlistBuf[off + 5] = sectNum; // n_sect (1-based)
    nlistBuf.writeUInt16LE(0, off + 6); // n_desc
    nlistBuf.writeBigUInt64LE(nValue, off + 8); // n_value
  }

  // Pad string table to 8-byte boundary
  const strPaddedLen = alignUpNum(strCursor, 8);
  const strBuf = Buffer.alloc(strPaddedLen);
  Buffer.concat(strChunks, strCursor).copy(strBuf, 0);

  const symoff = linkeditSegOff;
  const stroff = symoff + nlistBuf.length;
  const linkeditFileSize = nlistBuf.length + strBuf.length;
  const linkeditVmSize = alignUpNum(Math.max(16, linkeditFileSize), pageSize);

  // Build Load Commands
  const cmds: Buffer[] = [];

  // 1. LC_SEGMENT_64 __TEXT (R|X)
  const textNsects = rodataBuf.length > 0 ? 2 : 1;
  const lcText = Buffer.alloc(72 + textNsects * 80);
  lcText.writeUInt32LE(LC_SEGMENT_64, 0);
  lcText.writeUInt32LE(lcText.length, 4);
  writeFixedName16(lcText, 8, "__TEXT");
  lcText.writeBigUInt64LE(textSegVm, 24);
  lcText.writeBigUInt64LE(BigInt(textSegSize), 32);
  lcText.writeBigUInt64LE(0n, 40); // fileoff
  lcText.writeBigUInt64LE(BigInt(textSegSize), 48); // filesize
  lcText.writeUInt32LE(VM_PROT_READ | VM_PROT_EXECUTE, 56); // maxprot
  lcText.writeUInt32LE(VM_PROT_READ | VM_PROT_EXECUTE, 60); // initprot
  lcText.writeUInt32LE(textNsects, 64);
  // section_64: __text
  writeFixedName16(lcText, 72, "__text");
  writeFixedName16(lcText, 88, "__TEXT");
  lcText.writeBigUInt64LE(textSegVm + BigInt(textCodeOff), 104); // addr
  lcText.writeBigUInt64LE(BigInt(textBuf.length), 112); // size
  lcText.writeUInt32LE(textCodeOff, 120); // offset
  lcText.writeUInt32LE(4, 124); // align = 2^4 = 16
  lcText.writeUInt32LE(0x80000400 >>> 0, 136); // S_ATTR_PURE_INSTRUCTIONS | S_ATTR_SOME_INSTRUCTIONS
  if (rodataBuf.length > 0) {
    const s2 = 72 + 80;
    writeFixedName16(lcText, s2, "__const");
    writeFixedName16(lcText, s2 + 16, "__TEXT");
    lcText.writeBigUInt64LE(textSegVm + BigInt(rodataOff), s2 + 32);
    lcText.writeBigUInt64LE(BigInt(rodataBuf.length), s2 + 40);
    lcText.writeUInt32LE(rodataOff, s2 + 48);
    lcText.writeUInt32LE(4, s2 + 52);
  }
  cmds.push(lcText);

  // 2. LC_SEGMENT_64 __DATA (R|W)
  const lcData = Buffer.alloc(72 + 80);
  lcData.writeUInt32LE(LC_SEGMENT_64, 0);
  lcData.writeUInt32LE(lcData.length, 4);
  writeFixedName16(lcData, 8, "__DATA");
  lcData.writeBigUInt64LE(dataSegVm, 24);
  lcData.writeBigUInt64LE(BigInt(dataSegSize), 32);
  lcData.writeBigUInt64LE(BigInt(dataSegOff), 40);
  lcData.writeBigUInt64LE(BigInt(dataSegSize), 48);
  lcData.writeUInt32LE(VM_PROT_READ | VM_PROT_WRITE, 56);
  lcData.writeUInt32LE(VM_PROT_READ | VM_PROT_WRITE, 60);
  lcData.writeUInt32LE(1, 64);
  writeFixedName16(lcData, 72, "__data");
  writeFixedName16(lcData, 88, "__DATA");
  lcData.writeBigUInt64LE(dataSegVm, 104);
  lcData.writeBigUInt64LE(BigInt(dataBuf.length), 112);
  lcData.writeUInt32LE(dataSegOff, 120);
  lcData.writeUInt32LE(3, 124); // align = 2^3 = 8
  cmds.push(lcData);

  // 3. LC_SEGMENT_64 __LINKEDIT (R)
  const lcLinkedit = Buffer.alloc(72);
  lcLinkedit.writeUInt32LE(LC_SEGMENT_64, 0);
  lcLinkedit.writeUInt32LE(72, 4);
  writeFixedName16(lcLinkedit, 8, "__LINKEDIT");
  lcLinkedit.writeBigUInt64LE(linkeditSegVm, 24);
  lcLinkedit.writeBigUInt64LE(BigInt(linkeditVmSize), 32);
  lcLinkedit.writeBigUInt64LE(BigInt(linkeditSegOff), 40);
  lcLinkedit.writeBigUInt64LE(BigInt(linkeditFileSize), 48);
  lcLinkedit.writeUInt32LE(VM_PROT_READ, 56);
  lcLinkedit.writeUInt32LE(VM_PROT_READ, 60);
  cmds.push(lcLinkedit);

  // 4. LC_ID_DYLIB
  const installBytes = Buffer.from(options.installName, "utf8");
  const idDylibCmdSize = alignUpNum(24 + installBytes.length + 1, 8);
  const lcIdDylib = Buffer.alloc(idDylibCmdSize);
  lcIdDylib.writeUInt32LE(LC_ID_DYLIB, 0);
  lcIdDylib.writeUInt32LE(idDylibCmdSize, 4);
  lcIdDylib.writeUInt32LE(24, 8); // name offset
  lcIdDylib.writeUInt32LE(2, 12); // timestamp
  lcIdDylib.writeUInt32LE(0x00010000, 16); // current_version 1.0.0
  lcIdDylib.writeUInt32LE(0x00010000, 20); // compatibility_version 1.0.0
  installBytes.copy(lcIdDylib, 24);
  cmds.push(lcIdDylib);

  // 5. LC_BUILD_VERSION (PLATFORM_IOS = 2)
  const lcBuildVer = Buffer.alloc(24);
  lcBuildVer.writeUInt32LE(LC_BUILD_VERSION, 0);
  lcBuildVer.writeUInt32LE(24, 4);
  lcBuildVer.writeUInt32LE(PLATFORM_IOS, 8);
  lcBuildVer.writeUInt32LE(options.minIosVersion ?? 0x00110000, 12); // iOS 17.0.0
  lcBuildVer.writeUInt32LE(options.sdkVersion ?? 0x00120000, 16); // SDK 18.0.0
  lcBuildVer.writeUInt32LE(0, 20); // ntools = 0
  cmds.push(lcBuildVer);

  // 6. LC_UUID (deterministic SHA-256 truncated to 16 bytes)
  const lcUuid = Buffer.alloc(24);
  lcUuid.writeUInt32LE(LC_UUID, 0);
  lcUuid.writeUInt32LE(24, 4);
  createHash("sha256").update(textBuf).update(dataBuf).update(options.installName).digest().copy(lcUuid, 8, 0, 16);
  cmds.push(lcUuid);

  // 7. LC_SYMTAB
  const lcSymtab = Buffer.alloc(24);
  lcSymtab.writeUInt32LE(LC_SYMTAB, 0);
  lcSymtab.writeUInt32LE(24, 4);
  lcSymtab.writeUInt32LE(symoff, 8);
  lcSymtab.writeUInt32LE(exportedSyms.length, 12);
  lcSymtab.writeUInt32LE(stroff, 16);
  lcSymtab.writeUInt32LE(strBuf.length, 20);
  cmds.push(lcSymtab);

  // 8. LC_DYSYMTAB
  const lcDysymtab = Buffer.alloc(80);
  lcDysymtab.writeUInt32LE(LC_DYSYMTAB, 0);
  lcDysymtab.writeUInt32LE(80, 4);
  lcDysymtab.writeUInt32LE(0, 8); // ilocalsym
  lcDysymtab.writeUInt32LE(0, 12); // nlocalsym
  lcDysymtab.writeUInt32LE(0, 16); // iextdefsym
  lcDysymtab.writeUInt32LE(exportedSyms.length, 20); // nextdefsym
  lcDysymtab.writeUInt32LE(exportedSyms.length, 24); // iundefsym
  lcDysymtab.writeUInt32LE(0, 28); // nundefsym
  cmds.push(lcDysymtab);

  const cmdsBuf = Buffer.concat(cmds);
  if (32 + cmdsBuf.length > textCodeOff) {
    fail("EMISA_MACHO_MALFORMED", "Mach-O load commands exceed reserved header space");
  }

  const totalSize = linkeditSegOff + linkeditFileSize;
  const out = Buffer.alloc(totalSize);

  // mach_header_64 (32 bytes)
  out.writeUInt32LE(MH_MAGIC_64, 0);
  out.writeUInt32LE(CPU_TYPE_ARM64, 4);
  out.writeUInt32LE(0, 8); // cpusubtype = ALL
  out.writeUInt32LE(MH_DYLIB, 12);
  out.writeUInt32LE(cmds.length, 16); // ncmds
  out.writeUInt32LE(cmdsBuf.length, 20); // sizeofcmds
  out.writeUInt32LE(0x00000085, 24); // MH_NOUNDEFS | MH_DYLDLINK | MH_TWOLEVEL
  out.writeUInt32LE(0, 28); // reserved

  cmdsBuf.copy(out, 32);
  textBuf.copy(out, textCodeOff);
  if (rodataBuf.length > 0) rodataBuf.copy(out, rodataOff);
  dataBuf.copy(out, dataSegOff);
  nlistBuf.copy(out, symoff);
  strBuf.copy(out, stroff);

  return {
    target: "arm64-ios",
    bytes: out,
    installName: options.installName,
    platform: PLATFORM_IOS,
    exports: exportedSyms.map((s) => (s.name.startsWith("_") ? s.name : `_${s.name}`)),
  };
}

export interface VerifiedArm64IosMachOReport {
  readonly valid: true;
  readonly target: "arm64-ios";
  readonly cputype: number;
  readonly filetype: number;
  readonly platform: number;
  readonly minos: number;
  readonly sdk: number;
  readonly installName: string;
  readonly segments: readonly { readonly name: string; readonly vmaddr: bigint; readonly vmsize: bigint; readonly initprot: number; readonly maxprot: number }[];
  readonly symbols: readonly string[];
  readonly wxViolations: 0;
}

export function verifyArm64IosMachO(raw: Uint8Array): VerifiedArm64IosMachOReport {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length < 32) {
    fail("EMISA_MACHO_MALFORMED", `truncated Mach-O header (${buf.length} bytes < 32)`);
  }
  const magic = buf.readUInt32LE(0);
  if (magic !== MH_MAGIC_64) {
    fail("EMISA_MACHO_MALFORMED", `expected MH_MAGIC_64 (0xfeedfacf), got 0x${magic.toString(16)}`);
  }
  const cputype = buf.readUInt32LE(4);
  if (cputype !== CPU_TYPE_ARM64) {
    fail("EMISA_MACHO_MALFORMED", `expected CPU_TYPE_ARM64 (0x0100000c), got 0x${cputype.toString(16)}`);
  }
  const filetype = buf.readUInt32LE(12);
  if (filetype !== MH_DYLIB) {
    fail("EMISA_MACHO_MALFORMED", `expected MH_DYLIB (6), got filetype=${filetype}`);
  }
  const ncmds = buf.readUInt32LE(16);
  const sizeofcmds = buf.readUInt32LE(20);
  if (32 + sizeofcmds > buf.length) {
    fail("EMISA_MACHO_MALFORMED", `Mach-O load commands (32 + ${sizeofcmds}) exceed file size ${buf.length}`);
  }

  const segments: { readonly name: string; readonly vmaddr: bigint; readonly vmsize: bigint; readonly initprot: number; readonly maxprot: number }[] = [];
  let installName: string | null = null;
  let platform: number | null = null;
  let minos = 0;
  let sdk = 0;
  let symtab: { symoff: number; nsyms: number; stroff: number; strsize: number } | null = null;

  let pos = 32;
  const end = 32 + sizeofcmds;
  for (let i = 0; i < ncmds; i++) {
    if (pos + 8 > end) {
      fail("EMISA_MACHO_MALFORMED", `load command #${i} truncated`);
    }
    const cmd = buf.readUInt32LE(pos);
    const cmdsize = buf.readUInt32LE(pos + 4);
    if (cmdsize < 8 || pos + cmdsize > end) {
      fail("EMISA_MACHO_MALFORMED", `load command #${i} invalid cmdsize=${cmdsize}`);
    }
    if (cmd === LC_SEGMENT_64) {
      if (cmdsize < 72) fail("EMISA_MACHO_MALFORMED", "LC_SEGMENT_64 too small");
      const name = readFixedName16(buf, pos + 8);
      const vmaddr = buf.readBigUInt64LE(pos + 24);
      const vmsize = buf.readBigUInt64LE(pos + 32);
      const fileoff = buf.readBigUInt64LE(pos + 40);
      const filesize = buf.readBigUInt64LE(pos + 48);
      const maxprot = buf.readUInt32LE(pos + 56);
      const initprot = buf.readUInt32LE(pos + 60);
      if (
        ((initprot & VM_PROT_WRITE) !== 0 && (initprot & VM_PROT_EXECUTE) !== 0) ||
        ((maxprot & VM_PROT_WRITE) !== 0 && (maxprot & VM_PROT_EXECUTE) !== 0)
      ) {
        fail("EMISA_WX_VIOLATION", `Mach-O segment "${name}" violates W^X (initprot=${initprot}, maxprot=${maxprot})`);
      }
      if (fileoff + filesize > BigInt(buf.length)) {
        fail("EMISA_MACHO_MALFORMED", `Mach-O segment "${name}" file range exceeds binary length`);
      }
      segments.push({ name, vmaddr, vmsize, initprot, maxprot });
    } else if (cmd === LC_ID_DYLIB) {
      if (cmdsize < 24) fail("EMISA_MACHO_MALFORMED", "LC_ID_DYLIB too small");
      const nameOff = buf.readUInt32LE(pos + 8);
      if (nameOff < 24 || nameOff >= cmdsize) fail("EMISA_MACHO_MALFORMED", "LC_ID_DYLIB name offset invalid");
      let nul = pos + nameOff;
      while (nul < pos + cmdsize && buf[nul] !== 0) nul++;
      installName = buf.subarray(pos + nameOff, nul).toString("utf8");
    } else if (cmd === LC_BUILD_VERSION) {
      if (cmdsize < 24) fail("EMISA_MACHO_MALFORMED", "LC_BUILD_VERSION too small");
      platform = buf.readUInt32LE(pos + 8);
      minos = buf.readUInt32LE(pos + 12);
      sdk = buf.readUInt32LE(pos + 16);
    } else if (cmd === LC_SYMTAB) {
      if (cmdsize < 24) fail("EMISA_MACHO_MALFORMED", "LC_SYMTAB too small");
      symtab = {
        symoff: buf.readUInt32LE(pos + 8),
        nsyms: buf.readUInt32LE(pos + 12),
        stroff: buf.readUInt32LE(pos + 16),
        strsize: buf.readUInt32LE(pos + 20),
      };
    }
    pos += cmdsize;
  }

  if (platform === null) {
    fail("EMISA_MACHO_WRONG_PLATFORM", "missing LC_BUILD_VERSION load command");
  }
  if (platform !== PLATFORM_IOS) {
    fail("EMISA_MACHO_WRONG_PLATFORM", `expected PLATFORM_IOS (${PLATFORM_IOS}), got platform=${platform}`);
  }
  if (!installName) {
    fail("EMISA_MACHO_MALFORMED", "missing LC_ID_DYLIB install name");
  }
  const segNames = new Set(segments.map((s) => s.name));
  if (!segNames.has("__TEXT") || !segNames.has("__DATA")) {
    fail("EMISA_MACHO_MALFORMED", "Mach-O MH_DYLIB missing required __TEXT or __DATA segment");
  }
  if (!symtab) {
    fail("EMISA_MACHO_MALFORMED", "missing LC_SYMTAB load command");
  }
  if (
    symtab.symoff + symtab.nsyms * 16 > buf.length ||
    symtab.stroff + symtab.strsize > buf.length
  ) {
    fail("EMISA_MACHO_MALFORMED", "LC_SYMTAB table exceeds file length");
  }

  const symbols: string[] = [];
  for (let i = 0; i < symtab.nsyms; i++) {
    const strx = buf.readUInt32LE(symtab.symoff + i * 16);
    if (strx >= symtab.strsize) {
      fail("EMISA_MACHO_MALFORMED", `nlist_64[${i}].n_strx ${strx} >= strsize ${symtab.strsize}`);
    }
    let endIdx = symtab.stroff + strx;
    const strEnd = symtab.stroff + symtab.strsize;
    while (endIdx < strEnd && buf[endIdx] !== 0) endIdx++;
    symbols.push(buf.subarray(symtab.stroff + strx, endIdx).toString("utf8"));
  }

  return {
    valid: true,
    target: "arm64-ios",
    cputype,
    filetype,
    platform,
    minos,
    sdk,
    installName,
    segments,
    symbols,
    wxViolations: 0,
  };
}

// Keep unused helper reference clean
void alignUpBig;
