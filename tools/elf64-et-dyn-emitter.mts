// Pure Node 26 TypeScript ELF64 ET_DYN / PIC / PLT / GOT emitter & fail-closed verifier
// for Android Bionic linker64 and AIUEOS (KOTOBA-1045 / KOTOBA-1047).
//
// Consumes real Amu-compiled ELF64 ET_REL (.o) objects for BOTH:
//   - EM_AARCH64 (183): --target aarch64-aiueos-kernel-v1
//   - EM_X86_64  (62):  --target x86_64-aiueos-kernel-v1
// and emits strict W^X, full-RELRO, zero-DT_TEXTREL ELF64 ET_DYN shared objects / PIE modules.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// --- ELF64 Constants (no TS enum for Node 26 native type stripping) ---

export const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);
export const ELFCLASS64 = 2;
export const ELFDATA2LSB = 1;
export const EV_CURRENT = 1;

export const ET_REL = 1;
export const ET_EXEC = 2;
export const ET_DYN = 3;

export const EM_X86_64 = 62;
export const EM_AARCH64 = 183;

export const PT_LOAD = 1;
export const PT_DYNAMIC = 2;
export const PT_PHDR = 6;
export const PT_TLS = 7;
export const PT_GNU_STACK = 0x6474e551;
export const PT_GNU_RELRO = 0x6474e552;

export const PF_X = 0x1;
export const PF_W = 0x2;
export const PF_R = 0x4;

export const SHT_NULL = 0;
export const SHT_PROGBITS = 1;
export const SHT_SYMTAB = 2;
export const SHT_STRTAB = 3;
export const SHT_RELA = 4;
export const SHT_HASH = 5;
export const SHT_DYNAMIC = 6;
export const SHT_NOBITS = 8;
export const SHT_DYNSYM = 11;
export const SHT_GNU_HASH = 0x6ffffff6;
export const SHT_GNU_VERDEF = 0x6ffffffd;
export const SHT_GNU_VERNEED = 0x6ffffffe;
export const SHT_GNU_VERSYM = 0x6fffffff;

export const SHF_WRITE = 0x1n;
export const SHF_ALLOC = 0x2n;
export const SHF_EXECINSTR = 0x4n;
export const SHF_INFO_LINK = 0x40n;
export const SHF_TLS = 0x400n;

export const STB_LOCAL = 0;
export const STB_GLOBAL = 1;
export const STB_WEAK = 2;

export const STT_NOTYPE = 0;
export const STT_OBJECT = 1;
export const STT_FUNC = 2;
export const STT_SECTION = 3;
export const STT_TLS = 6;

export const SHN_UNDEF = 0;
export const SHN_ABS = 0xfff1;
export const SHN_COMMON = 0xfff2;

// Dynamic tags
export const DT_NULL = 0n;
export const DT_NEEDED = 1n;
export const DT_PLTRELSZ = 2n;
export const DT_PLTGOT = 3n;
export const DT_HASH = 4n;
export const DT_STRTAB = 5n;
export const DT_SYMTAB = 6n;
export const DT_RELA = 7n;
export const DT_RELASZ = 8n;
export const DT_RELAENT = 9n;
export const DT_STRSZ = 10n;
export const DT_SYMENT = 11n;
export const DT_SONAME = 14n;
export const DT_PLTREL = 20n;
export const DT_TEXTREL = 22n;
export const DT_JMPREL = 23n;
export const DT_BIND_NOW = 24n;
export const DT_FLAGS = 30n;
export const DT_GNU_HASH = 0x6ffffef5n;
export const DT_VERSYM = 0x6ffffff0n;
export const DT_RELACOUNT = 0x6ffffff9n;
export const DT_FLAGS_1 = 0x6ffffffbn;
export const DT_VERDEF = 0x6ffffffcn;
export const DT_VERDEFNUM = 0x6ffffffdn;
export const DT_VERNEED = 0x6ffffffen;
export const DT_VERNEEDNUM = 0x6fffffffn;

export const VER_DEF_CURRENT = 1;
export const VER_FLG_BASE = 1;
export const VER_NEED_CURRENT = 1;
export const VER_NDX_LOCAL = 0;
export const VER_NDX_GLOBAL = 1;

export const DF_TEXTREL = 0x4n;
export const DF_BIND_NOW = 0x8n;
export const DF_1_NOW = 0x1n;
export const DF_1_PIE = 0x08000000n;

// x86_64 relocations
export const R_X86_64_NONE = 0;
export const R_X86_64_64 = 1;
export const R_X86_64_PC32 = 2;
export const R_X86_64_PLT32 = 4;
export const R_X86_64_GLOB_DAT = 6;
export const R_X86_64_JUMP_SLOT = 7;
export const R_X86_64_RELATIVE = 8;
export const R_X86_64_GOTPCREL = 9;
export const R_X86_64_TPOFF64 = 18;
export const R_X86_64_DTPMOD64 = 16;
export const R_X86_64_DTPOFF64 = 17;
export const R_X86_64_GOTTPOFF = 22;
export const R_X86_64_TPOFF32 = 23;
export const R_X86_64_GOTPCRELX = 41;
export const R_X86_64_REX_GOTPCRELX = 42;

// AArch64 relocations
export const R_AARCH64_NONE = 0;
export const R_AARCH64_ABS64 = 257;
export const R_AARCH64_PREL32 = 261;
export const R_AARCH64_ADR_PREL_PG_HI21 = 275;
export const R_AARCH64_ADD_ABS_LO12_NC = 277;
export const R_AARCH64_JUMP26 = 282;
export const R_AARCH64_CALL26 = 283;
export const R_AARCH64_ADR_GOT_PAGE = 311;
export const R_AARCH64_LD64_GOT_LO12_NC = 312;
export const R_AARCH64_TLSIE_ADR_GOTTPREL_PAGE21 = 541;
export const R_AARCH64_TLSIE_LD64_GOTTPREL_LO12_NC = 542;
export const R_AARCH64_GLOB_DAT = 1025;
export const R_AARCH64_JUMP_SLOT = 1026;
export const R_AARCH64_RELATIVE = 1027;
export const R_AARCH64_TLS_DTPMOD = 1028;
export const R_AARCH64_TLS_DTPREL = 1029;
export const R_AARCH64_TLS_TPREL = 1030;

export type SupportedMachine = typeof EM_AARCH64 | typeof EM_X86_64;

export type Elf64ErrorCode =
  | "EELF_MALFORMED_INPUT"
  | "EELF_UNSUPPORTED_MACHINE"
  | "EELF_UNSUPPORTED_RELOC"
  | "EELF_RELOC_OVERFLOW"
  | "EELF_WX_VIOLATION"
  | "EELF_TEXTREL_FORBIDDEN"
  | "EELF_MISSING_SONAME"
  | "EELF_MISSING_PT_DYNAMIC"
  | "EELF_MISSING_RELRO"
  | "EELF_INVALID_LAYOUT"
  | "EELF_INVALID_DYNAMIC"
  | "EELF_INVALID_HASH"
  | "EELF_INVALID_TLS"
  | "EELF_INVALID_VERSIONING"
  | "EELF_INVALID_UNWIND_DWARF";

export class Elf64ValidationError extends Error {
  readonly code: Elf64ErrorCode;

  constructor(code: Elf64ErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "Elf64ValidationError";
    this.code = code;
  }
}

export interface EtRelSection {
  readonly index: number;
  readonly name: string;
  readonly type: number;
  readonly flags: bigint;
  readonly addr: bigint;
  readonly offset: bigint;
  readonly size: bigint;
  readonly link: number;
  readonly info: number;
  readonly align: bigint;
  readonly entsize: bigint;
  readonly data: Buffer;
}

export interface EtRelSymbol {
  readonly index: number;
  readonly name: string;
  readonly bind: number;
  readonly type: number;
  readonly other: number;
  readonly shndx: number;
  readonly value: bigint;
  readonly size: bigint;
}

export interface EtRelRela {
  readonly targetSectionIndex: number;
  readonly offset: bigint;
  readonly symIndex: number;
  readonly type: number;
  readonly addend: bigint;
}

export interface ParsedEtRel {
  readonly machine: SupportedMachine;
  readonly sections: readonly EtRelSection[];
  readonly sectionsByName: ReadonlyMap<string, EtRelSection>;
  readonly symbols: readonly EtRelSymbol[];
  readonly relasBySection: ReadonlyMap<number, readonly EtRelRela[]>;
}

export interface GdTlsAccessorSpec {
  /** Exported STT_TLS symbol inside PT_TLS (must have size >= 8). */
  readonly tlsSymbol: string;
  /** Exported x86_64 function symbol returning current i64 value via __tls_get_addr. */
  readonly getName: string;
  /** Exported x86_64 function symbol atomically adding arg0 (rdi) and returning new i64 value. */
  readonly addName: string;
}

export interface TlsEmitOptions {
  /** Initialized TLS template bytes (.tdata). Appended after any ET_REL .tdata. */
  readonly tdata?: Uint8Array;
  /** Zero-initialized TLS tail bytes (.tbss). Added after any ET_REL .tbss. */
  readonly tbssSize?: number;
  /** Minimum PT_TLS alignment (must be power of 2 >= 1; default 8). */
  readonly align?: number;
  /** Extra STT_TLS exported symbols (offset is within TLS template). */
  readonly symbols?: readonly { readonly name: string; readonly offset: bigint; readonly size: bigint }[];
  /** Optional x86_64 General-Dynamic (__tls_get_addr) i64 accessor functions emitted into .text/.got. */
  readonly gdI64Accessors?: readonly GdTlsAccessorSpec[];
}

export interface SymbolVersionDefSpec {
  readonly name: string;
  readonly parent?: string;
}

export interface SymbolVersionNeedSpec {
  readonly library: string;
  readonly versions: readonly string[];
  /** Optional map of imported symbol name -> required version name from this library. */
  readonly symbols?: Readonly<Record<string, string>>;
}

export interface SymbolVersioningOptions {
  /** Primary default export version tag (e.g. "AMU_1.0"). */
  readonly versionName: string;
  /** Additional version definitions (e.g. [{ name: "AMU_1.1", parent: "AMU_1.0" }]). */
  readonly extraVersions?: readonly SymbolVersionDefSpec[];
  /** Optional explicit mapping of exported symbol name -> version name. */
  readonly symbolVersions?: Readonly<Record<string, string>>;
  /** Optional version requirements from DT_NEEDED libraries (.gnu.version_r). */
  readonly neededVersions?: readonly SymbolVersionNeedSpec[];
}

export interface DwarfDebugOptions {
  /** Source file name recorded in DW_AT_name of DW_TAG_compile_unit. */
  readonly sourceFile?: string;
  /** Producer string recorded in DW_AT_producer (default: "Amu Native Compiler (Kotoba-Lisp)"). */
  readonly producer?: string;
}

export interface EmitElf64EtDynOptions {
  /** Required DT_SONAME value (e.g. "libamu_demo.so"). Refused fail-closed if empty. */
  readonly soname: string;
  /** DT_NEEDED shared library dependencies (e.g. ["libc.so"]). */
  readonly needed?: readonly string[];
  /** Emit DF_1_PIE in DT_FLAGS_1 (and optionally set e_entry from entrySymbol). */
  readonly pie?: boolean;
  /** Exported function symbol name to set as e_entry (used when pie=true). */
  readonly entrySymbol?: string;
  /** Segment page alignment (default: 0x4000 for EM_AARCH64 Android 16KB pages, 0x1000 for EM_X86_64). */
  readonly pageSize?: number;
  /** Optional additional external function imports to bind via PLT + .got.plt (R_*_JUMP_SLOT). */
  readonly pltImports?: readonly string[];
  /** Optional additional external symbol imports to bind via .got (R_*_GLOB_DAT). */
  readonly gotImports?: readonly string[];
  /** Optional TLS symbol names to bind via .got with R_X86_64_TPOFF64 / R_AARCH64_TLS_TPREL. */
  readonly tlsGotImports?: readonly string[];
  /** Emit a base-relative module context anchor in .got (R_*_RELATIVE). Default: true. */
  readonly emitContextRelativeSlot?: boolean;
  /** Optional PT_TLS (.tdata / .tbss) configuration (merged with any ET_REL SHF_TLS sections). */
  readonly tls?: TlsEmitOptions;
  /** Optional ELF Symbol Versioning (.gnu.version / .gnu.version_d / .gnu.version_r). */
  readonly symbolVersioning?: SymbolVersioningOptions;
  /** Emit .eh_frame (CIE + FDE unwind frames using PIC DW_EH_PE_pcrel|sdata4). */
  readonly emitEhFrame?: boolean;
  /** Emit DWARF v4 .debug_abbrev and .debug_info sections (true or detailed options). */
  readonly emitDwarf?: boolean | DwarfDebugOptions;
}

export interface EmittedSectionInfo {
  readonly name: string;
  readonly index: number;
  readonly type: number;
  readonly flags: bigint;
  readonly addr: bigint;
  readonly offset: bigint;
  readonly size: bigint;
  readonly link: number;
  readonly info: number;
  readonly align: bigint;
  readonly entsize: bigint;
}

export interface EmittedPhdrInfo {
  readonly type: number;
  readonly flags: number;
  readonly offset: bigint;
  readonly vaddr: bigint;
  readonly paddr: bigint;
  readonly filesz: bigint;
  readonly memsz: bigint;
  readonly align: bigint;
}

export interface DynamicRelaRecord {
  readonly offset: bigint;
  readonly symIndex: number;
  readonly symName: string;
  readonly type: number;
  readonly addend: bigint;
}

export interface DynamicSymbolRecord {
  readonly index: number;
  readonly name: string;
  readonly bind: number;
  readonly type: number;
  readonly other: number;
  readonly shndx: number;
  readonly value: bigint;
  readonly size: bigint;
}

export interface VerifiedVersionDef {
  readonly index: number;
  readonly flags: number;
  readonly name: string;
  readonly hash: number;
  readonly parents: readonly string[];
}

export interface VerifiedVersionNeed {
  readonly library: string;
  readonly entries: readonly { readonly index: number; readonly name: string; readonly hash: number }[];
}

export interface VerifiedVersioningInfo {
  readonly symbolVersions: ReadonlyMap<string, { readonly index: number; readonly versionName: string | null }>;
  readonly verdefs: readonly VerifiedVersionDef[];
  readonly verneeds: readonly VerifiedVersionNeed[];
}

export interface VerifiedEhFrameInfo {
  readonly cieCount: number;
  readonly fdeCount: number;
  readonly fdeRanges: readonly { readonly pcBegin: bigint; readonly pcEnd: bigint }[];
}

export interface VerifiedDwarfInfo {
  readonly version: number;
  readonly addressSize: number;
  readonly producer: string;
  readonly compileUnitName: string;
  readonly subprograms: readonly { readonly name: string; readonly lowPc: bigint; readonly highPc: bigint }[];
  readonly variables: readonly string[];
}

export interface EmitElf64EtDynResult {
  readonly bytes: Buffer;
  readonly machine: SupportedMachine;
  readonly soname: string;
  readonly needed: readonly string[];
  readonly pageSize: bigint;
  readonly entry: bigint;
  readonly programHeaders: readonly EmittedPhdrInfo[];
  readonly sections: readonly EmittedSectionInfo[];
  readonly dynsym: readonly DynamicSymbolRecord[];
  readonly relaDyn: readonly DynamicRelaRecord[];
  readonly relaPlt: readonly DynamicRelaRecord[];
  readonly pltSlots: ReadonlyMap<string, { readonly pltAddr: bigint; readonly gotPltAddr: bigint }>;
  readonly gotSlots: ReadonlyMap<string, bigint>;
  readonly tlsGotSlots: ReadonlyMap<string, bigint>;
  readonly tlsGdSlots: ReadonlyMap<string, bigint>;
}

export interface VerifiedEtDynReport {
  readonly valid: true;
  readonly machine: SupportedMachine;
  readonly type: number;
  readonly entry: bigint;
  readonly soname: string;
  readonly needed: readonly string[];
  readonly pie: boolean;
  readonly bindNow: boolean;
  readonly pageSize: bigint;
  readonly loadSegments: readonly EmittedPhdrInfo[];
  readonly dynamicSegment: EmittedPhdrInfo;
  readonly relroSegment: EmittedPhdrInfo;
  readonly stackSegment: EmittedPhdrInfo | null;
  readonly tlsSegment: EmittedPhdrInfo | null;
  readonly dynamicTags: ReadonlyMap<bigint, readonly bigint[]>;
  readonly sections: ReadonlyMap<string, EmittedSectionInfo>;
  readonly dynsym: readonly DynamicSymbolRecord[];
  readonly exportedSymbols: readonly DynamicSymbolRecord[];
  readonly importedSymbols: readonly DynamicSymbolRecord[];
  readonly relaDyn: readonly DynamicRelaRecord[];
  readonly relaPlt: readonly DynamicRelaRecord[];
  readonly hasSysvHash: boolean;
  readonly hasGnuHash: boolean;
  readonly relroCoversDynamic: boolean;
  readonly relroCoversGot: boolean;
  readonly relroCoversGotPlt: boolean;
  readonly versioning: VerifiedVersioningInfo | null;
  readonly ehFrame: VerifiedEhFrameInfo | null;
  readonly dwarf: VerifiedDwarfInfo | null;
  readonly wxViolations: 0;
  readonly textRelocations: 0;
}

export interface VerifyEtDynOptions {
  readonly expectedMachine?: SupportedMachine;
  readonly expectedSoname?: string;
  readonly requirePie?: boolean;
  readonly requirePlt?: boolean;
  readonly requireRelro?: boolean;
  readonly requireTls?: boolean;
  readonly requireVersioning?: boolean;
  readonly requireEhFrame?: boolean;
  readonly requireDwarf?: boolean;
}

// --- Helpers ---

function fail(code: Elf64ErrorCode, message: string): never {
  throw new Elf64ValidationError(code, message);
}

function alignUp(value: bigint, align: bigint): bigint {
  if (align <= 1n) return value;
  const rem = value % align;
  return rem === 0n ? value : value + (align - rem);
}

function isPowerOfTwo(v: bigint): boolean {
  return v > 0n && (v & (v - 1n)) === 0n;
}

function readCStr(buf: Uint8Array, offset: number, label: string): string {
  if (offset < 0 || offset >= buf.length) {
    fail("EELF_MALFORMED_INPUT", `${label}: string offset ${offset} out of bounds (len ${buf.length})`);
  }
  let end = offset;
  while (end < buf.length && buf[end] !== 0) {
    end++;
  }
  if (end >= buf.length) {
    fail("EELF_MALFORMED_INPUT", `${label}: unterminated NUL string at offset ${offset}`);
  }
  return Buffer.from(buf.subarray(offset, end)).toString("utf8");
}

function checkSignedRange(val: bigint, bits: number, context: string): void {
  const min = -(1n << BigInt(bits - 1));
  const max = (1n << BigInt(bits - 1)) - 1n;
  if (val < min || val > max) {
    fail(
      "EELF_RELOC_OVERFLOW",
      `${context}: value ${val} out of signed ${bits}-bit range [${min}, ${max}]`,
    );
  }
}

export function sysvHash(name: string): number {
  let h = 0;
  for (const b of Buffer.from(name, "utf8")) {
    h = ((h << 4) + b) >>> 0;
    const g = h & 0xf0000000;
    if (g !== 0) {
      h = (h ^ (g >>> 24)) >>> 0;
    }
    h = (h & ~g) >>> 0;
  }
  return h >>> 0;
}

export function gnuHash(name: string): number {
  let h = 5381;
  for (const b of Buffer.from(name, "utf8")) {
    h = (Math.imul(h, 33) + b) >>> 0;
  }
  return h >>> 0;
}

// --- ELF64 ET_REL Parser (Fail-Closed) ---

export function parseElf64EtRel(raw: Uint8Array): ParsedEtRel {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length < 64) {
    fail("EELF_MALFORMED_INPUT", `truncated ELF64 header (${buf.length} bytes < 64)`);
  }
  if (!buf.subarray(0, 4).equals(ELF_MAGIC)) {
    fail("EELF_MALFORMED_INPUT", "invalid ELF magic bytes");
  }
  if (buf[4] !== ELFCLASS64 || buf[5] !== ELFDATA2LSB || buf[6] !== EV_CURRENT) {
    fail(
      "EELF_MALFORMED_INPUT",
      `expected ELF64 LE v1 (got class=${buf[4]} data=${buf[5]} ver=${buf[6]})`,
    );
  }

  const eType = buf.readUInt16LE(16);
  const eMachine = buf.readUInt16LE(18);
  const eVersion = buf.readUInt32LE(20);
  const eShoff = buf.readBigUInt64LE(40);
  const eEhsize = buf.readUInt16LE(52);
  const eShentsize = buf.readUInt16LE(58);
  const eShnum = buf.readUInt16LE(60);
  const eShstrndx = buf.readUInt16LE(62);

  if (eType !== ET_REL) {
    fail("EELF_MALFORMED_INPUT", `expected ET_REL (${ET_REL}), got e_type=${eType}`);
  }
  if (eMachine !== EM_AARCH64 && eMachine !== EM_X86_64) {
    fail(
      "EELF_UNSUPPORTED_MACHINE",
      `unsupported e_machine=${eMachine} (expected EM_AARCH64=183 or EM_X86_64=62)`,
    );
  }
  if (eVersion !== EV_CURRENT || eEhsize !== 64 || eShentsize !== 64) {
    fail(
      "EELF_MALFORMED_INPUT",
      `invalid ELF64 header dimensions (ver=${eVersion}, ehsize=${eEhsize}, shentsize=${eShentsize})`,
    );
  }
  if (eShnum === 0 || eShstrndx >= eShnum) {
    fail("EELF_MALFORMED_INPUT", `invalid section header count/shstrndx (${eShnum}/${eShstrndx})`);
  }
  const shTableEnd = eShoff + BigInt(eShnum) * 64n;
  if (eShoff < 64n || shTableEnd > BigInt(buf.length)) {
    fail(
      "EELF_MALFORMED_INPUT",
      `section header table [${eShoff}, ${shTableEnd}) exceeds file length ${buf.length}`,
    );
  }

  interface RawShdr {
    nameOff: number;
    type: number;
    flags: bigint;
    addr: bigint;
    offset: bigint;
    size: bigint;
    link: number;
    info: number;
    align: bigint;
    entsize: bigint;
  }

  const rawShdrs: RawShdr[] = [];
  for (let i = 0; i < eShnum; i++) {
    const base = Number(eShoff) + i * 64;
    const type = buf.readUInt32LE(base + 4);
    const offset = buf.readBigUInt64LE(base + 24);
    const size = buf.readBigUInt64LE(base + 32);
    if (type !== SHT_NOBITS && type !== SHT_NULL) {
      if (offset + size > BigInt(buf.length)) {
        fail(
          "EELF_MALFORMED_INPUT",
          `section ${i} data [${offset}, ${offset + size}) exceeds file length ${buf.length}`,
        );
      }
    }
    rawShdrs.push({
      nameOff: buf.readUInt32LE(base),
      type,
      flags: buf.readBigUInt64LE(base + 8),
      addr: buf.readBigUInt64LE(base + 16),
      offset,
      size,
      link: buf.readUInt32LE(base + 40),
      info: buf.readUInt32LE(base + 44),
      align: buf.readBigUInt64LE(base + 48),
      entsize: buf.readBigUInt64LE(base + 56),
    });
  }

  const shstrRaw = rawShdrs[eShstrndx];
  if (shstrRaw.type !== SHT_STRTAB) {
    fail("EELF_MALFORMED_INPUT", `.shstrtab (index ${eShstrndx}) is not SHT_STRTAB`);
  }
  const shstrData = buf.subarray(
    Number(shstrRaw.offset),
    Number(shstrRaw.offset + shstrRaw.size),
  );

  const sections: EtRelSection[] = [];
  const sectionsByName = new Map<string, EtRelSection>();
  for (let i = 0; i < rawShdrs.length; i++) {
    const r = rawShdrs[i];
    const name = readCStr(shstrData, r.nameOff, `shdr[${i}].sh_name`);
    const data =
      r.type === SHT_NOBITS || r.type === SHT_NULL
        ? Buffer.alloc(0)
        : Buffer.from(buf.subarray(Number(r.offset), Number(r.offset + r.size)));
    const sec: EtRelSection = {
      index: i,
      name,
      type: r.type,
      flags: r.flags,
      addr: r.addr,
      offset: r.offset,
      size: r.size,
      link: r.link,
      info: r.info,
      align: r.align,
      entsize: r.entsize,
      data,
    };
    sections.push(sec);
    if (!sectionsByName.has(name)) {
      sectionsByName.set(name, sec);
    }
  }

  const symtabSec = sections.find((s) => s.type === SHT_SYMTAB);
  if (!symtabSec) {
    fail("EELF_MALFORMED_INPUT", "missing SHT_SYMTAB section in ET_REL object");
  }
  if (symtabSec.entsize !== 24n || symtabSec.size % 24n !== 0n) {
    fail(
      "EELF_MALFORMED_INPUT",
      `invalid .symtab entsize=${symtabSec.entsize} size=${symtabSec.size}`,
    );
  }
  if (symtabSec.link >= sections.length || sections[symtabSec.link].type !== SHT_STRTAB) {
    fail("EELF_MALFORMED_INPUT", `.symtab sh_link=${symtabSec.link} does not name SHT_STRTAB`);
  }
  const strtabData = sections[symtabSec.link].data;

  const symbols: EtRelSymbol[] = [];
  const symCount = Number(symtabSec.size / 24n);
  for (let i = 0; i < symCount; i++) {
    const off = i * 24;
    const stName = symtabSec.data.readUInt32LE(off);
    const stInfo = symtabSec.data[off + 4];
    const stOther = symtabSec.data[off + 5];
    const stShndx = symtabSec.data.readUInt16LE(off + 6);
    const stValue = symtabSec.data.readBigUInt64LE(off + 8);
    const stSize = symtabSec.data.readBigUInt64LE(off + 16);
    const name = i === 0 && stName === 0 ? "" : readCStr(strtabData, stName, `sym[${i}].st_name`);
    symbols.push({
      index: i,
      name,
      bind: stInfo >>> 4,
      type: stInfo & 0xf,
      other: stOther,
      shndx: stShndx,
      value: stValue,
      size: stSize,
    });
  }

  const relasBySection = new Map<number, EtRelRela[]>();
  for (const sec of sections) {
    if (sec.type !== SHT_RELA) continue;
    if (sec.entsize !== 24n || sec.size % 24n !== 0n) {
      fail(
        "EELF_MALFORMED_INPUT",
        `invalid RELA section ${sec.name}: entsize=${sec.entsize} size=${sec.size}`,
      );
    }
    if (sec.link !== symtabSec.index) {
      fail("EELF_MALFORMED_INPUT", `RELA section ${sec.name} sh_link=${sec.link} != .symtab`);
    }
    if (sec.info === 0 || sec.info >= sections.length) {
      fail("EELF_MALFORMED_INPUT", `RELA section ${sec.name} invalid target sh_info=${sec.info}`);
    }
    const targetSec = sections[sec.info];
    const list: EtRelRela[] = [];
    const count = Number(sec.size / 24n);
    for (let i = 0; i < count; i++) {
      const off = i * 24;
      const rOffset = sec.data.readBigUInt64LE(off);
      const rInfo = sec.data.readBigUInt64LE(off + 8);
      const rAddend = sec.data.readBigInt64LE(off + 16);
      const symIndex = Number(rInfo >> 32n);
      const type = Number(rInfo & 0xffffffffn);
      if (symIndex >= symbols.length) {
        fail(
          "EELF_MALFORMED_INPUT",
          `${sec.name}[${i}]: symbol index ${symIndex} >= symtab count ${symbols.length}`,
        );
      }
      if (rOffset > targetSec.size) {
        fail(
          "EELF_MALFORMED_INPUT",
          `${sec.name}[${i}]: r_offset ${rOffset} exceeds ${targetSec.name} size ${targetSec.size}`,
        );
      }
      list.push({
        targetSectionIndex: sec.info,
        offset: rOffset,
        symIndex,
        type,
        addend: rAddend,
      });
    }
    relasBySection.set(sec.info, list);
  }

  return {
    machine: eMachine,
    sections,
    sectionsByName,
    symbols,
    relasBySection,
  };
}

// --- AArch64 / x86_64 Instruction Patchers & PLT Synthesizers ---

function encodeAarch64Adrp(baseWord: number, pageDelta: bigint, context: string): number {
  checkSignedRange(pageDelta, 21, context);
  const imm21 = Number(pageDelta & 0x1fffffn);
  const immlo = imm21 & 0x3;
  const immhi = (imm21 >>> 2) & 0x7ffff;
  return ((baseWord & 0x9f00001f) | (immlo << 29) | (immhi << 5)) >>> 0;
}

function encodeAarch64AddLo12(baseWord: number, targetAddr: bigint): number {
  const imm12 = Number(targetAddr & 0xfffn);
  return ((baseWord & 0xffc003ff) | (imm12 << 10)) >>> 0;
}

function encodeAarch64Ldr64Lo12(baseWord: number, targetAddr: bigint, context: string): number {
  if ((targetAddr & 7n) !== 0n) {
    fail("EELF_RELOC_OVERFLOW", `${context}: GOT slot 0x${targetAddr.toString(16)} not 8-byte aligned`);
  }
  const imm12 = Number((targetAddr & 0xfffn) >> 3n);
  return ((baseWord & 0xffc003ff) | (imm12 << 10)) >>> 0;
}

function encodeAarch64Branch26(baseWord: number, byteDelta: bigint, context: string): number {
  if ((byteDelta & 3n) !== 0n) {
    fail("EELF_RELOC_OVERFLOW", `${context}: branch delta ${byteDelta} not 4-byte aligned`);
  }
  const imm26Signed = byteDelta >> 2n;
  checkSignedRange(imm26Signed, 26, context);
  return ((baseWord & 0xfc000000) | Number(imm26Signed & 0x03ffffffn)) >>> 0;
}

function buildX86Plt(
  pltVaddr: bigint,
  gotPltVaddr: bigint,
  importCount: number,
): Buffer {
  if (importCount === 0) return Buffer.alloc(0);
  const buf = Buffer.alloc(16 * (1 + importCount));

  // PLT[0]:
  //   ff 35 <disp32>   pushq got.plt[1](%rip)
  //   ff 25 <disp32>   jmpq  *got.plt[2](%rip)
  //   0f 1f 40 00      nopl  0(%rax)
  const dispGot1 = gotPltVaddr + 8n - (pltVaddr + 6n);
  const dispGot2 = gotPltVaddr + 16n - (pltVaddr + 12n);
  checkSignedRange(dispGot1, 32, "x86_64 PLT[0] push got.plt[1]");
  checkSignedRange(dispGot2, 32, "x86_64 PLT[0] jmp got.plt[2]");

  buf[0] = 0xff;
  buf[1] = 0x35;
  buf.writeInt32LE(Number(dispGot1), 2);
  buf[6] = 0xff;
  buf[7] = 0x25;
  buf.writeInt32LE(Number(dispGot2), 8);
  buf[12] = 0x0f;
  buf[13] = 0x1f;
  buf[14] = 0x40;
  buf[15] = 0x00;

  for (let i = 0; i < importCount; i++) {
    const off = 16 * (1 + i);
    const entryVaddr = pltVaddr + BigInt(off);
    const slotVaddr = gotPltVaddr + 24n + BigInt(i) * 8n;
    const dispSlot = slotVaddr - (entryVaddr + 6n);
    const relPlt0 = pltVaddr - (entryVaddr + 16n);
    checkSignedRange(dispSlot, 32, `x86_64 PLT[${i + 1}] jmp *got.plt[${i + 3}]`);
    checkSignedRange(relPlt0, 32, `x86_64 PLT[${i + 1}] jmp PLT[0]`);

    // ff 25 <disp32> : jmpq *got.plt[3 + i](%rip)
    buf[off] = 0xff;
    buf[off + 1] = 0x25;
    buf.writeInt32LE(Number(dispSlot), off + 2);
    // 68 <u32> : pushq $i
    buf[off + 6] = 0x68;
    buf.writeUInt32LE(i, off + 7);
    // e9 <rel32> : jmpq PLT[0]
    buf[off + 11] = 0xe9;
    buf.writeInt32LE(Number(relPlt0), off + 12);
  }
  return buf;
}

function buildAarch64Plt(
  pltVaddr: bigint,
  gotPltVaddr: bigint,
  importCount: number,
): Buffer {
  if (importCount === 0) return Buffer.alloc(0);
  // PLT[0] = 32 bytes (8 words), each PLT[1+i] = 16 bytes (4 words)
  const buf = Buffer.alloc(32 + 16 * importCount);

  // PLT[0]:
  //   stp  x16, x30, [sp, #-16]!
  //   adrp x16, Page(got.plt[2])
  //   ldr  x17, [x16, #:lo12:got.plt[2]]
  //   add  x16, x16, #:lo12:got.plt[2]
  //   br   x17
  //   nop; nop; nop
  const got2Addr = gotPltVaddr + 16n;
  const plt0PageDelta = (got2Addr >> 12n) - ((pltVaddr + 4n) >> 12n);
  buf.writeUInt32LE(0xa9bf7bf0, 0);
  buf.writeUInt32LE(encodeAarch64Adrp(0x90000010, plt0PageDelta, "aarch64 PLT[0] adrp"), 4);
  buf.writeUInt32LE(encodeAarch64Ldr64Lo12(0xf9400211, got2Addr, "aarch64 PLT[0] ldr"), 8);
  buf.writeUInt32LE(encodeAarch64AddLo12(0x91000210, got2Addr), 12);
  buf.writeUInt32LE(0xd61f0220, 16);
  buf.writeUInt32LE(0xd503201f, 20);
  buf.writeUInt32LE(0xd503201f, 24);
  buf.writeUInt32LE(0xd503201f, 28);

  for (let i = 0; i < importCount; i++) {
    const off = 32 + 16 * i;
    const entryVaddr = pltVaddr + BigInt(off);
    const slotAddr = gotPltVaddr + 24n + BigInt(i) * 8n;
    const pageDelta = (slotAddr >> 12n) - (entryVaddr >> 12n);
    // adrp x16, Page(got.plt[3 + i])
    buf.writeUInt32LE(encodeAarch64Adrp(0x90000010, pageDelta, `aarch64 PLT[${i + 1}] adrp`), off);
    // ldr  x17, [x16, #:lo12:got.plt[3 + i]]
    buf.writeUInt32LE(encodeAarch64Ldr64Lo12(0xf9400211, slotAddr, `aarch64 PLT[${i + 1}] ldr`), off + 4);
    // add  x16, x16, #:lo12:got.plt[3 + i]
    buf.writeUInt32LE(encodeAarch64AddLo12(0x91000210, slotAddr), off + 8);
    // br   x17
    buf.writeUInt32LE(0xd61f0220, off + 12);
  }
  return buf;
}

// --- String Table Builder ---

class StringTableBuilder {
  private readonly chunks: Buffer[] = [Buffer.from([0])];
  private readonly offsets = new Map<string, number>([["", 0]]);
  private length = 1;

  add(str: string): number {
    const existing = this.offsets.get(str);
    if (existing !== undefined) return existing;
    const off = this.length;
    const bytes = Buffer.from(str, "utf8");
    this.chunks.push(bytes, Buffer.from([0]));
    this.length += bytes.length + 1;
    this.offsets.set(str, off);
    return off;
  }

  getOffset(str: string): number {
    const off = this.offsets.get(str);
    if (off === undefined) {
      fail("EELF_INVALID_LAYOUT", `string table missing expected entry "${str}"`);
    }
    return off;
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks, this.length);
  }
}

// --- DWARF v4 (.debug_abbrev / .debug_info) & .eh_frame (CIE + FDE) Builders ---

interface FunctionUnwindSpan {
  readonly name: string;
  readonly startVaddr: bigint;
  readonly size: bigint;
}

function encodeUleb128(value: number): number[] {
  let v = value >>> 0;
  const out: number[] = [];
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return out;
}

function readUleb128(buf: Uint8Array, start: number, label: string): { readonly value: number; readonly next: number } {
  let result = 0;
  let shift = 0;
  let idx = start;
  while (idx < buf.length) {
    const byte = buf[idx++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result >>> 0, next: idx };
    }
    shift += 7;
    if (shift > 35) {
      fail("EELF_INVALID_UNWIND_DWARF", `${label}: ULEB128 overflow`);
    }
  }
  fail("EELF_INVALID_UNWIND_DWARF", `${label}: truncated ULEB128`);
}

function computeEhFrameByteSize(fdeCount: number): bigint {
  // CIE = 24 bytes, each FDE = 24 bytes, terminator = 4 bytes
  return BigInt(24 + 24 * fdeCount + 4);
}

function buildEhFrameBuffer(
  machine: SupportedMachine,
  ehFrameVaddr: bigint,
  spans: readonly FunctionUnwindSpan[],
): Buffer {
  const totalBytes = Number(computeEhFrameByteSize(spans.length));
  const buf = Buffer.alloc(totalBytes);

  // CIE (24 bytes total: 4-byte length = 20, followed by 20 bytes)
  // Using augmentation "zR" with DW_EH_PE_pcrel | DW_EH_PE_sdata4 (0x1b) for strict PIC zero-reloc FDEs.
  buf.writeUInt32LE(20, 0); // length
  buf.writeUInt32LE(0, 4); // CIE_id = 0 in .eh_frame
  buf[8] = 1; // version = 1
  buf[9] = 0x7a; // 'z'
  buf[10] = 0x52; // 'R'
  buf[11] = 0x00; // '\0'
  if (machine === EM_X86_64) {
    buf[12] = 1; // code_alignment_factor = 1
    buf[13] = 0x78; // data_alignment_factor = -8 (SLEB128)
    buf[14] = 16; // return_address_register = RIP (16)
    buf[15] = 1; // augmentation data length = 1
    buf[16] = 0x1b; // DW_EH_PE_pcrel | DW_EH_PE_sdata4
    // DW_CFA_def_cfa reg=7 (rsp), offset=8
    buf[17] = 0x0c;
    buf[18] = 7;
    buf[19] = 8;
    // DW_CFA_offset reg=16 (rip), factored_offset=1 (CFA - 8)
    buf[20] = 0x80 | 16;
    buf[21] = 1;
    // 2x DW_CFA_nop padding (bytes 22..23 = 0)
  } else {
    buf[12] = 4; // code_alignment_factor = 4
    buf[13] = 0x78; // data_alignment_factor = -8 (SLEB128)
    buf[14] = 30; // return_address_register = x30/LR (30)
    buf[15] = 1; // augmentation data length = 1
    buf[16] = 0x1b; // DW_EH_PE_pcrel | DW_EH_PE_sdata4
    // DW_CFA_def_cfa reg=31 (sp), offset=0
    buf[17] = 0x0c;
    buf[18] = 31;
    buf[19] = 0;
    // 4x DW_CFA_nop padding (bytes 20..23 = 0)
  }

  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    const fdeOff = 24 + i * 24;
    const ciePtrFieldOff = fdeOff + 4;
    const pcBeginFieldVaddr = ehFrameVaddr + BigInt(fdeOff + 8);
    const pcRel = span.startVaddr - pcBeginFieldVaddr;
    checkSignedRange(pcRel, 32, `.eh_frame FDE[${i}] (${span.name}) pc_begin`);
    if (span.size <= 0n || span.size > 0xffffffffn) {
      fail("EELF_INVALID_UNWIND_DWARF", `.eh_frame FDE[${i}] (${span.name}) invalid size ${span.size}`);
    }
    buf.writeUInt32LE(20, fdeOff); // length
    buf.writeUInt32LE(ciePtrFieldOff, ciePtrFieldOff); // CIE_pointer (distance back to CIE at offset 0)
    buf.writeInt32LE(Number(pcRel), fdeOff + 8); // pc_begin (DW_EH_PE_pcrel | sdata4)
    buf.writeUInt32LE(Number(span.size), fdeOff + 12); // pc_range (u32)
    buf[fdeOff + 16] = 0; // augmentation data length = 0
    // bytes 17..23 = DW_CFA_nop padding (0)
  }

  // Zero-length terminator at end
  buf.writeUInt32LE(0, 24 + spans.length * 24);
  return buf;
}

function buildDwarfV4Sections(params: {
  readonly producer: string;
  readonly compileUnitName: string;
  readonly textStart: bigint;
  readonly textSize: bigint;
  readonly functions: readonly FunctionUnwindSpan[];
  readonly variables: readonly string[];
}): { readonly debugAbbrev: Buffer; readonly debugInfo: Buffer } {
  // .debug_abbrev:
  //   1: DW_TAG_compile_unit (0x11), DW_CHILDREN_yes (1)
  //        DW_AT_producer (0x25)  DW_FORM_string (0x08)
  //        DW_AT_language (0x13)  DW_FORM_data2  (0x05)
  //        DW_AT_name     (0x03)  DW_FORM_string (0x08)
  //        DW_AT_low_pc   (0x11)  DW_FORM_addr   (0x01)
  //        DW_AT_high_pc  (0x12)  DW_FORM_data4  (0x06)
  //   2: DW_TAG_subprogram (0x2e), DW_CHILDREN_no (0)
  //        DW_AT_name     (0x03)  DW_FORM_string (0x08)
  //        DW_AT_low_pc   (0x11)  DW_FORM_addr   (0x01)
  //        DW_AT_high_pc  (0x12)  DW_FORM_data4  (0x06)
  //        DW_AT_external (0x3f)  DW_FORM_flag_present (0x19)
  //   3: DW_TAG_variable (0x34), DW_CHILDREN_no (0)
  //        DW_AT_name     (0x03)  DW_FORM_string (0x08)
  //        DW_AT_external (0x3f)  DW_FORM_flag_present (0x19)
  const abbrevBytes: number[] = [
    ...encodeUleb128(1), ...encodeUleb128(0x11), 0x01,
    ...encodeUleb128(0x25), ...encodeUleb128(0x08),
    ...encodeUleb128(0x13), ...encodeUleb128(0x05),
    ...encodeUleb128(0x03), ...encodeUleb128(0x08),
    ...encodeUleb128(0x11), ...encodeUleb128(0x01),
    ...encodeUleb128(0x12), ...encodeUleb128(0x06),
    0x00, 0x00,

    ...encodeUleb128(2), ...encodeUleb128(0x2e), 0x00,
    ...encodeUleb128(0x03), ...encodeUleb128(0x08),
    ...encodeUleb128(0x11), ...encodeUleb128(0x01),
    ...encodeUleb128(0x12), ...encodeUleb128(0x06),
    ...encodeUleb128(0x3f), ...encodeUleb128(0x19),
    0x00, 0x00,

    ...encodeUleb128(3), ...encodeUleb128(0x34), 0x00,
    ...encodeUleb128(0x03), ...encodeUleb128(0x08),
    ...encodeUleb128(0x3f), ...encodeUleb128(0x19),
    0x00, 0x00,

    0x00,
  ];
  const debugAbbrev = Buffer.from(abbrevBytes);

  // .debug_info body (after 4-byte unit_length):
  //   u16 version=4, u32 debug_abbrev_offset=0, u8 address_size=8
  const chunks: Buffer[] = [];
  const hdrRest = Buffer.alloc(7);
  hdrRest.writeUInt16LE(4, 0); // DWARF v4
  hdrRest.writeUInt32LE(0, 2); // debug_abbrev_offset = 0
  hdrRest[6] = 8; // 64-bit address_size
  chunks.push(hdrRest);

  const pushCStr = (s: string): void => {
    chunks.push(Buffer.from(s, "utf8"), Buffer.from([0]));
  };
  const pushU16 = (v: number): void => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(v, 0);
    chunks.push(b);
  };
  const pushU32 = (v: number): void => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0, 0);
    chunks.push(b);
  };
  const pushU64 = (v: bigint): void => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(v, 0);
    chunks.push(b);
  };

  // DIE 1: DW_TAG_compile_unit
  chunks.push(Buffer.from(encodeUleb128(1)));
  pushCStr(params.producer);
  pushU16(0x8001); // DW_LANG_lo_user + 1 (Kotoba / Amu)
  pushCStr(params.compileUnitName);
  pushU64(params.textStart);
  pushU32(Number(params.textSize));

  // Children DIEs: subprograms
  for (const fn of params.functions) {
    chunks.push(Buffer.from(encodeUleb128(2)));
    pushCStr(fn.name);
    pushU64(fn.startVaddr);
    pushU32(Number(fn.size));
    // DW_AT_external uses DW_FORM_flag_present (0 bytes)
  }

  // Children DIEs: exported variables
  for (const vname of params.variables) {
    chunks.push(Buffer.from(encodeUleb128(3)));
    pushCStr(vname);
  }

  // End of compile_unit children
  chunks.push(Buffer.from([0]));

  const body = Buffer.concat(chunks);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(body.length, 0);
  const debugInfo = Buffer.concat([lenBuf, body]);
  return { debugAbbrev, debugInfo };
}

function computeFunctionUnwindSpans(
  exportedSyms: readonly DynamicSymbolRecord[],
  textStart: bigint,
  textSize: bigint,
): FunctionUnwindSpan[] {
  const funcs = exportedSyms
    .filter((s) => s.type === STT_FUNC && s.shndx !== SHN_UNDEF && s.value >= textStart && s.value < textStart + textSize)
    .sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));

  if (funcs.length === 0) {
    return [{ name: ".text", startVaddr: textStart, size: textSize > 0n ? textSize : 1n }];
  }

  const spans: FunctionUnwindSpan[] = [];
  for (let i = 0; i < funcs.length; i++) {
    const f = funcs[i];
    const nextStart = i + 1 < funcs.length ? funcs[i + 1].value : textStart + textSize;
    const inferredSize = nextStart > f.value ? nextStart - f.value : 1n;
    const size = f.size > 0n && f.value + f.size <= textStart + textSize ? f.size : inferredSize;
    spans.push({ name: f.name, startVaddr: f.value, size });
  }
  return spans;
}

// --- Core ELF64 ET_DYN Emitter ---

export function emitElf64EtDyn(
  objectBytes: Uint8Array,
  options: EmitElf64EtDynOptions,
): EmitElf64EtDynResult {
  if (!options.soname || options.soname.trim().length === 0 || options.soname.includes("\0")) {
    fail("EELF_MISSING_SONAME", "DT_SONAME must be a non-empty string without NUL bytes");
  }
  const needed = [...new Set(options.needed ?? [])];
  for (const lib of needed) {
    if (!lib || lib.includes("\0")) {
      fail("EELF_INVALID_DYNAMIC", `invalid DT_NEEDED library name: "${lib}"`);
    }
  }

  const parsed = parseElf64EtRel(objectBytes);
  const machine = parsed.machine;
  const defaultPageSize = machine === EM_AARCH64 ? 0x4000 : 0x1000;
  const pageSize = BigInt(options.pageSize ?? defaultPageSize);
  if (pageSize < 0x1000n || !isPowerOfTwo(pageSize)) {
    fail("EELF_INVALID_LAYOUT", `pageSize must be a power of 2 >= 4096 (got ${pageSize})`);
  }

  const textSec = parsed.sectionsByName.get(".text");
  if (!textSec || textSec.type !== SHT_PROGBITS || (textSec.flags & SHF_EXECINSTR) === 0n) {
    fail("EELF_MALFORMED_INPUT", "ET_REL input missing executable .text section");
  }

  // Classify input allocatable sections into output buckets: .rodata, .text, .data, .bss, .tdata, .tbss
  const rodataSections: EtRelSection[] = [];
  const dataSections: EtRelSection[] = [];
  const bssSections: EtRelSection[] = [];
  const tdataSections: EtRelSection[] = [];
  const tbssSections: EtRelSection[] = [];

  for (const sec of parsed.sections) {
    if (sec.index === 0 || (sec.flags & SHF_ALLOC) === 0n) continue;
    if (sec.index === textSec.index) continue;
    if ((sec.flags & SHF_EXECINSTR) !== 0n && (sec.flags & SHF_WRITE) !== 0n) {
      fail("EELF_WX_VIOLATION", `input section ${sec.name} has both SHF_WRITE and SHF_EXECINSTR`);
    }
    if ((sec.flags & SHF_TLS) !== 0n || sec.name === ".tdata" || sec.name === ".tbss") {
      if ((sec.flags & SHF_EXECINSTR) !== 0n) {
        fail("EELF_WX_VIOLATION", `TLS input section ${sec.name} cannot be executable`);
      }
      if (sec.type === SHT_NOBITS) {
        tbssSections.push(sec);
      } else {
        tdataSections.push(sec);
      }
    } else if (sec.type === SHT_NOBITS) {
      bssSections.push(sec);
    } else if ((sec.flags & SHF_WRITE) !== 0n) {
      dataSections.push(sec);
    } else if ((sec.flags & SHF_EXECINSTR) === 0n) {
      rodataSections.push(sec);
    } else {
      fail("EELF_MALFORMED_INPUT", `unsupported extra executable section ${sec.name}`);
    }
  }

  // Merge .rodata, .data, .bss, .tdata, .tbss payloads and remember per-input-section relative offsets
  type BucketName = "rodata" | "text" | "data" | "bss" | "tdata" | "tbss";
  const inputSecRelOffset = new Map<number, { bucket: BucketName; offset: bigint }>();
  inputSecRelOffset.set(textSec.index, { bucket: "text", offset: 0n });

  const mergeBucket = (
    secs: readonly EtRelSection[],
    bucket: "rodata" | "data" | "tdata",
  ): { buf: Buffer; align: bigint } => {
    let cur = 0n;
    let maxAlign = 8n;
    const pieces: { offset: number; data: Buffer }[] = [];
    for (const sec of secs) {
      const a = sec.align > 1n ? sec.align : 1n;
      if (a > maxAlign) maxAlign = a;
      cur = alignUp(cur, a);
      inputSecRelOffset.set(sec.index, { bucket, offset: cur });
      pieces.push({ offset: Number(cur), data: sec.data });
      cur += sec.size;
    }
    const out = Buffer.alloc(Number(cur));
    for (const p of pieces) {
      p.data.copy(out, p.offset);
    }
    return { buf: out, align: maxAlign };
  };

  const mergedRodata = mergeBucket(rodataSections, "rodata");
  const mergedData = mergeBucket(dataSections, "data");
  const mergedTdataRaw = mergeBucket(tdataSections, "tdata");

  // Merge optional explicit options.tls.tdata / options.tls.tbssSize
  let tdataBuf = mergedTdataRaw.buf;
  let tdataAlign = mergedTdataRaw.align;
  if (options.tls?.tdata && options.tls.tdata.length > 0) {
    const extraTdata = Buffer.from(options.tls.tdata);
    tdataBuf = tdataBuf.length > 0 ? Buffer.concat([tdataBuf, extraTdata]) : extraTdata;
  }

  let tbssSize = 0n;
  let tbssAlign = 8n;
  for (const sec of tbssSections) {
    const a = sec.align > 1n ? sec.align : 1n;
    if (a > tbssAlign) tbssAlign = a;
    tbssSize = alignUp(tbssSize, a);
    inputSecRelOffset.set(sec.index, { bucket: "tbss", offset: tbssSize });
    tbssSize += sec.size;
  }
  if (options.tls?.tbssSize !== undefined) {
    if (!Number.isInteger(options.tls.tbssSize) || options.tls.tbssSize < 0) {
      fail("EELF_INVALID_TLS", `invalid options.tls.tbssSize=${options.tls.tbssSize}`);
    }
    tbssSize += BigInt(options.tls.tbssSize);
  }

  let tlsAlign = tdataAlign > tbssAlign ? tdataAlign : tbssAlign;
  if (options.tls?.align !== undefined) {
    const reqAlign = BigInt(options.tls.align);
    if (reqAlign < 1n || !isPowerOfTwo(reqAlign)) {
      fail("EELF_INVALID_TLS", `PT_TLS alignment must be a power of 2 >= 1 (got ${reqAlign})`);
    }
    if (reqAlign > tlsAlign) tlsAlign = reqAlign;
  }

  const tlsFileSize = BigInt(tdataBuf.length);
  const tbssRelOffset = tbssSize > 0n ? alignUp(tlsFileSize, tbssAlign) : tlsFileSize;
  const tlsMemSize = tbssSize > 0n ? tbssRelOffset + tbssSize : tlsFileSize;
  const hasTls = tlsMemSize > 0n || (options.tls !== undefined && (options.tls.symbols?.length ?? 0) > 0);
  if (hasTls && tlsMemSize < tlsFileSize) {
    fail("EELF_INVALID_TLS", `PT_TLS p_memsz (${tlsMemSize}) < p_filesz (${tlsFileSize})`);
  }

  let bssSize = 0n;
  let bssAlign = 8n;
  for (const sec of bssSections) {
    const a = sec.align > 1n ? sec.align : 1n;
    if (a > bssAlign) bssAlign = a;
    bssSize = alignUp(bssSize, a);
    inputSecRelOffset.set(sec.index, { bucket: "bss", offset: bssSize });
    bssSize += sec.size;
  }

  let textBuf = Buffer.from(textSec.data);
  const textAlign = textSec.align > 16n ? textSec.align : 16n;

  // Analyze relocations to discover PLT imports, GOT imports, TLS GOT imports, and .rela.dyn data relocations
  const pltImportSet = new Set<string>();
  const gotImportSet = new Set<string>();
  const tlsGotImportSet = new Set<string>();

  for (const imp of options.pltImports ?? []) {
    if (!imp || imp.includes("\0")) {
      fail("EELF_INVALID_DYNAMIC", `invalid pltImport name "${imp}"`);
    }
    pltImportSet.add(imp);
  }
  for (const imp of options.gotImports ?? []) {
    if (!imp || imp.includes("\0")) {
      fail("EELF_INVALID_DYNAMIC", `invalid gotImport name "${imp}"`);
    }
    gotImportSet.add(imp);
  }
  for (const imp of options.tlsGotImports ?? []) {
    if (!imp || imp.includes("\0")) {
      fail("EELF_INVALID_TLS", `invalid tlsGotImport name "${imp}"`);
    }
    tlsGotImportSet.add(imp);
  }

  const textRelas = parsed.relasBySection.get(textSec.index) ?? [];
  const dataRelas: { secIndex: number; rela: EtRelRela }[] = [];
  for (const sec of dataSections) {
    for (const rela of parsed.relasBySection.get(sec.index) ?? []) {
      dataRelas.push({ secIndex: sec.index, rela });
    }
  }
  for (const sec of rodataSections) {
    const roRelas = parsed.relasBySection.get(sec.index) ?? [];
    if (roRelas.length > 0) {
      fail(
        "EELF_TEXTREL_FORBIDDEN",
        `relocations in read-only section ${sec.name} are forbidden without dynamic RELRO`,
      );
    }
  }

  // Validate text relocations upfront and collect imported symbols
  for (const rela of textRelas) {
    const sym = parsed.symbols[rela.symIndex];
    const isUndef = sym.shndx === SHN_UNDEF;
    if (machine === EM_X86_64) {
      if (rela.type === R_X86_64_NONE) continue;
      if (rela.type === R_X86_64_64) {
        fail("EELF_TEXTREL_FORBIDDEN", `R_X86_64_64 in .text at 0x${rela.offset.toString(16)} requires DT_TEXTREL`);
      }
      if (rela.type === R_X86_64_PC32) {
        if (isUndef) {
          fail(
            "EELF_TEXTREL_FORBIDDEN",
            `R_X86_64_PC32 against undefined symbol "${sym.name}" in .text is non-PIC`,
          );
        }
      } else if (rela.type === R_X86_64_PLT32) {
        if (isUndef) {
          if (!sym.name) fail("EELF_MALFORMED_INPUT", "unnamed undefined symbol in R_X86_64_PLT32");
          pltImportSet.add(sym.name);
        }
      } else if (
        rela.type === R_X86_64_GOTPCREL ||
        rela.type === R_X86_64_GOTPCRELX ||
        rela.type === R_X86_64_REX_GOTPCRELX
      ) {
        if (!sym.name) fail("EELF_MALFORMED_INPUT", "unnamed symbol in GOTPCREL relocation");
        gotImportSet.add(sym.name);
      } else if (rela.type === R_X86_64_GOTTPOFF) {
        if (!sym.name) fail("EELF_INVALID_TLS", "unnamed symbol in R_X86_64_GOTTPOFF relocation");
        tlsGotImportSet.add(sym.name);
      } else if (rela.type === R_X86_64_TPOFF32) {
        if (!options.pie || isUndef || !hasTls) {
          fail(
            "EELF_TEXTREL_FORBIDDEN",
            `R_X86_64_TPOFF32 against "${sym.name}" requires PIE with local PT_TLS`,
          );
        }
      } else {
        fail("EELF_UNSUPPORTED_RELOC", `unsupported x86_64 .text relocation type ${rela.type}`);
      }
    } else {
      // EM_AARCH64
      if (rela.type === R_AARCH64_NONE) continue;
      if (rela.type === R_AARCH64_ABS64) {
        fail("EELF_TEXTREL_FORBIDDEN", `R_AARCH64_ABS64 in .text at 0x${rela.offset.toString(16)} requires DT_TEXTREL`);
      }
      if (rela.type === R_AARCH64_ADR_PREL_PG_HI21 || rela.type === R_AARCH64_ADD_ABS_LO12_NC || rela.type === R_AARCH64_PREL32) {
        if (isUndef) {
          fail(
            "EELF_TEXTREL_FORBIDDEN",
            `PC-relative relocation ${rela.type} against undefined symbol "${sym.name}" in .text is non-PIC`,
          );
        }
      } else if (rela.type === R_AARCH64_CALL26 || rela.type === R_AARCH64_JUMP26) {
        if (isUndef) {
          if (!sym.name) fail("EELF_MALFORMED_INPUT", "unnamed undefined symbol in AArch64 branch relocation");
          pltImportSet.add(sym.name);
        }
      } else if (rela.type === R_AARCH64_ADR_GOT_PAGE || rela.type === R_AARCH64_LD64_GOT_LO12_NC) {
        if (!sym.name) fail("EELF_MALFORMED_INPUT", "unnamed symbol in AArch64 GOT relocation");
        gotImportSet.add(sym.name);
      } else if (
        rela.type === R_AARCH64_TLSIE_ADR_GOTTPREL_PAGE21 ||
        rela.type === R_AARCH64_TLSIE_LD64_GOTTPREL_LO12_NC
      ) {
        if (!sym.name) fail("EELF_INVALID_TLS", "unnamed symbol in AArch64 TLS IE GOT relocation");
        tlsGotImportSet.add(sym.name);
      } else {
        fail("EELF_UNSUPPORTED_RELOC", `unsupported AArch64 .text relocation type ${rela.type}`);
      }
    }
  }

  const dataAbsUndefSet = new Set<string>();
  for (const { rela } of dataRelas) {
    const sym = parsed.symbols[rela.symIndex];
    const isAbs64 =
      (machine === EM_X86_64 && rela.type === R_X86_64_64) ||
      (machine === EM_AARCH64 && rela.type === R_AARCH64_ABS64);
    if (!isAbs64) {
      fail("EELF_UNSUPPORTED_RELOC", `unsupported .data relocation type ${rela.type}`);
    }
    if (sym.shndx === SHN_UNDEF) {
      if (!sym.name) fail("EELF_MALFORMED_INPUT", "unnamed undefined symbol in .data relocation");
      dataAbsUndefSet.add(sym.name);
    }
  }

  // Collect exported (defined global/weak) symbols from ET_REL + optional extra TLS symbols
  interface ExportPlanSym {
    readonly name: string;
    readonly bind: number;
    readonly type: number;
    readonly other: number;
    readonly sourceSym: EtRelSymbol | null;
    readonly syntheticTls?: { readonly offset: bigint; readonly size: bigint };
    readonly syntheticText?: { readonly offset: bigint; readonly size: bigint };
  }
  const exportedInputSyms: ExportPlanSym[] = [];
  const definedByName = new Map<string, ExportPlanSym>();
  for (const sym of parsed.symbols) {
    if (sym.index === 0) continue;
    if ((sym.bind === STB_GLOBAL || sym.bind === STB_WEAK) && sym.shndx !== SHN_UNDEF) {
      if (!sym.name) continue;
      if (!inputSecRelOffset.has(sym.shndx) && sym.shndx !== SHN_ABS) {
        fail("EELF_MALFORMED_INPUT", `exported symbol "${sym.name}" references non-alloc section ${sym.shndx}`);
      }
      const rec: ExportPlanSym = {
        name: sym.name,
        bind: sym.bind,
        type: sym.type,
        other: sym.other,
        sourceSym: sym,
      };
      exportedInputSyms.push(rec);
      definedByName.set(sym.name, rec);
    }
  }
  for (const extraTls of options.tls?.symbols ?? []) {
    if (!extraTls.name || extraTls.name.includes("\0")) {
      fail("EELF_INVALID_TLS", `invalid extra TLS symbol name "${extraTls.name}"`);
    }
    if (extraTls.offset < 0n || extraTls.offset + extraTls.size > tlsMemSize) {
      fail(
        "EELF_INVALID_TLS",
        `TLS symbol "${extraTls.name}" [${extraTls.offset}, ${extraTls.offset + extraTls.size}) exceeds PT_TLS memsz ${tlsMemSize}`,
      );
    }
    if (!definedByName.has(extraTls.name)) {
      const rec: ExportPlanSym = {
        name: extraTls.name,
        bind: STB_GLOBAL,
        type: STT_TLS,
        other: 0,
        sourceSym: null,
        syntheticTls: { offset: extraTls.offset, size: extraTls.size },
      };
      exportedInputSyms.push(rec);
      definedByName.set(extraTls.name, rec);
    }
  }

  interface PlannedGdTlsAccessor {
    readonly tlsSymbol: string;
    readonly getName: string;
    readonly getOffset: bigint;
    readonly addName: string;
    readonly addOffset: bigint;
  }
  const plannedGdTlsAccessors: PlannedGdTlsAccessor[] = [];
  const tlsGdSymbols: string[] = [];
  const tlsGdSymbolSet = new Set<string>();
  const requestedGdAccessors = options.tls?.gdI64Accessors ?? [];
  if (requestedGdAccessors.length > 0) {
    if (machine !== EM_X86_64) {
      fail("EELF_UNSUPPORTED_MACHINE", "gdI64Accessors currently requires EM_X86_64");
    }
    if (!hasTls) {
      fail("EELF_INVALID_TLS", "gdI64Accessors requires PT_TLS");
    }
    pltImportSet.add("__tls_get_addr");
    let synthTextCursor = alignUp(BigInt(textBuf.length), 16n);
    for (const acc of requestedGdAccessors) {
      if (!acc.tlsSymbol || acc.tlsSymbol.includes("\0")) {
        fail("EELF_INVALID_TLS", `invalid gdI64Accessors tlsSymbol "${acc.tlsSymbol}"`);
      }
      if (!acc.getName || acc.getName.includes("\0") || !acc.addName || acc.addName.includes("\0")) {
        fail("EELF_INVALID_TLS", "gdI64Accessors getName and addName must be non-empty without NUL");
      }
      if (acc.getName === acc.addName) {
        fail("EELF_INVALID_TLS", `gdI64Accessors getName and addName must be distinct ("${acc.getName}")`);
      }
      const tlsSym = definedByName.get(acc.tlsSymbol);
      if (!tlsSym || tlsSym.type !== STT_TLS) {
        fail("EELF_INVALID_TLS", `gdI64Accessors symbol "${acc.tlsSymbol}" is not a defined STT_TLS export`);
      }
      const tlsSymSize = tlsSym.syntheticTls ? tlsSym.syntheticTls.size : tlsSym.sourceSym!.size;
      if (tlsSymSize < 8n) {
        fail("EELF_INVALID_TLS", `gdI64Accessors TLS symbol "${acc.tlsSymbol}" size ${tlsSymSize} < 8`);
      }
      if (definedByName.has(acc.getName) || definedByName.has(acc.addName)) {
        fail(
          "EELF_INVALID_TLS",
          `gdI64Accessors names ("${acc.getName}", "${acc.addName}") collide with existing exported symbols`,
        );
      }
      if (!tlsGdSymbolSet.has(acc.tlsSymbol)) {
        tlsGdSymbolSet.add(acc.tlsSymbol);
        tlsGdSymbols.push(acc.tlsSymbol);
      }
      const getOffset = synthTextCursor;
      const addOffset = synthTextCursor + 32n;
      synthTextCursor += 64n;
      plannedGdTlsAccessors.push({
        tlsSymbol: acc.tlsSymbol,
        getName: acc.getName,
        getOffset,
        addName: acc.addName,
        addOffset,
      });
      const getRec: ExportPlanSym = {
        name: acc.getName,
        bind: STB_GLOBAL,
        type: STT_FUNC,
        other: 0,
        sourceSym: null,
        syntheticText: { offset: getOffset, size: 24n },
      };
      const addRec: ExportPlanSym = {
        name: acc.addName,
        bind: STB_GLOBAL,
        type: STT_FUNC,
        other: 0,
        sourceSym: null,
        syntheticText: { offset: addOffset, size: 24n },
      };
      exportedInputSyms.push(getRec, addRec);
      definedByName.set(acc.getName, getRec);
      definedByName.set(acc.addName, addRec);
    }
    const expanded = Buffer.alloc(Number(synthTextCursor), 0x90);
    textBuf.copy(expanded, 0);
    textBuf = expanded;
  }

  // Collect all undefined dynamic imports (ordered deterministically)
  const pltImports = [...pltImportSet];
  const gotImports = [...gotImportSet];
  const tlsGotImports = [...tlsGotImportSet];
  const undefDynSymNames: string[] = [];
  const undefDynSymSet = new Set<string>();
  const addUndef = (name: string) => {
    if (!definedByName.has(name) && !undefDynSymSet.has(name)) {
      undefDynSymSet.add(name);
      undefDynSymNames.push(name);
    }
  };
  for (const s of pltImports) addUndef(s);
  for (const s of gotImports) addUndef(s);
  for (const s of tlsGotImports) addUndef(s);
  for (const s of dataAbsUndefSet) addUndef(s);
  // Also include any explicit SHN_UNDEF global symbol from input .symtab that wasn't referenced
  for (const sym of parsed.symbols) {
    if (sym.index !== 0 && sym.shndx === SHN_UNDEF && sym.name && (sym.bind === STB_GLOBAL || sym.bind === STB_WEAK)) {
      addUndef(sym.name);
    }
  }

  // Build .dynsym ordering required by .gnu.hash:
  //   [0]              STN_UNDEF
  //   [1..symoffset-1] undefined (imported) symbols
  //   [symoffset..n-1] defined (exported) symbols sorted by gnuHash(name) % nbuckets
  const symoffset = 1 + undefDynSymNames.length;
  const gnuNbuckets = Math.max(1, exportedInputSyms.length);
  const sortedExports = [...exportedInputSyms].sort((a, b) => {
    const ba = gnuHash(a.name) % gnuNbuckets;
    const bb = gnuHash(b.name) % gnuNbuckets;
    if (ba !== bb) return ba - bb;
    return a.name.localeCompare(b.name);
  });

  interface DynSymPlan {
    readonly index: number;
    readonly name: string;
    readonly bind: number;
    readonly type: number;
    readonly other: number;
    readonly exportPlan: ExportPlanSym | null; // null => undefined import
  }

  const dynSymPlan: DynSymPlan[] = [
    { index: 0, name: "", bind: STB_LOCAL, type: STT_NOTYPE, other: 0, exportPlan: null },
  ];
  const dynSymIndexByName = new Map<string, number>();

  for (const name of undefDynSymNames) {
    const idx = dynSymPlan.length;
    const isFunc = pltImportSet.has(name);
    const isTls = tlsGotImportSet.has(name);
    dynSymPlan.push({
      index: idx,
      name,
      bind: STB_GLOBAL,
      type: isTls ? STT_TLS : isFunc ? STT_FUNC : STT_OBJECT,
      other: 0,
      exportPlan: null,
    });
    dynSymIndexByName.set(name, idx);
  }
  for (const sym of sortedExports) {
    const idx = dynSymPlan.length;
    dynSymPlan.push({
      index: idx,
      name: sym.name,
      bind: sym.bind,
      type: sym.type,
      other: sym.other,
      exportPlan: sym,
    });
    dynSymIndexByName.set(sym.name, idx);
  }

  // Prepare Symbol Versioning plan (if requested) BEFORE finalizing .dynstr
  const versioningOpt = options.symbolVersioning;
  const hasVersioning = versioningOpt !== undefined;
  interface VerdefBuildEntry {
    readonly ndx: number;
    readonly flags: number;
    readonly name: string;
    readonly parent?: string;
  }
  interface VerneedBuildEntry {
    readonly library: string;
    readonly entries: { readonly name: string; readonly other: number }[];
  }
  const verdefEntries: VerdefBuildEntry[] = [];
  const verdefIndexByName = new Map<string, number>();
  const verneedEntries: VerneedBuildEntry[] = [];
  const importSymVersionNdx = new Map<string, number>();

  if (versioningOpt) {
    if (!versioningOpt.versionName || versioningOpt.versionName.includes("\0")) {
      fail("EELF_INVALID_VERSIONING", "symbolVersioning.versionName must be non-empty without NUL");
    }
    // Index 1: VER_FLG_BASE = SONAME
    verdefEntries.push({ ndx: 1, flags: VER_FLG_BASE, name: options.soname });
    // Index 2: primary version
    verdefEntries.push({ ndx: 2, flags: 0, name: versioningOpt.versionName });
    verdefIndexByName.set(versioningOpt.versionName, 2);

    let nextVerNdx = 3;
    for (const extra of versioningOpt.extraVersions ?? []) {
      if (!extra.name || extra.name.includes("\0")) {
        fail("EELF_INVALID_VERSIONING", `invalid extra version name "${extra.name}"`);
      }
      if (verdefIndexByName.has(extra.name)) {
        fail("EELF_INVALID_VERSIONING", `duplicate version definition "${extra.name}"`);
      }
      if (extra.parent !== undefined && !verdefIndexByName.has(extra.parent)) {
        fail("EELF_INVALID_VERSIONING", `version "${extra.name}" references unknown parent "${extra.parent}"`);
      }
      verdefEntries.push({ ndx: nextVerNdx, flags: 0, name: extra.name, parent: extra.parent });
      verdefIndexByName.set(extra.name, nextVerNdx);
      nextVerNdx++;
    }

    for (const needSpec of versioningOpt.neededVersions ?? []) {
      if (!needSpec.library || needSpec.library.includes("\0")) {
        fail("EELF_INVALID_VERSIONING", `invalid neededVersions library "${needSpec.library}"`);
      }
      if (!needed.includes(needSpec.library)) {
        needed.push(needSpec.library);
      }
      const needAuxList: { readonly name: string; readonly other: number }[] = [];
      const needVerByName = new Map<string, number>();
      for (const vname of needSpec.versions) {
        if (!vname || vname.includes("\0")) {
          fail("EELF_INVALID_VERSIONING", `invalid needed version name "${vname}"`);
        }
        const other = nextVerNdx++;
        needAuxList.push({ name: vname, other });
        needVerByName.set(vname, other);
      }
      if (needAuxList.length > 0) {
        verneedEntries.push({ library: needSpec.library, entries: needAuxList });
      }
      for (const [symName, vname] of Object.entries(needSpec.symbols ?? {})) {
        const ndx = needVerByName.get(vname);
        if (ndx === undefined) {
          fail("EELF_INVALID_VERSIONING", `import "${symName}" references undeclared needed version "${vname}"`);
        }
        importSymVersionNdx.set(symName, ndx);
      }
    }
  }

  // Build .dynstr (including SONAME, DT_NEEDED, symbol names, and versioning strings)
  const dynstr = new StringTableBuilder();
  const sonameOff = dynstr.add(options.soname);
  const neededOffs = needed.map((lib) => dynstr.add(lib));
  for (let i = 1; i < dynSymPlan.length; i++) {
    dynstr.add(dynSymPlan[i].name);
  }
  for (const vd of verdefEntries) {
    dynstr.add(vd.name);
    if (vd.parent) dynstr.add(vd.parent);
  }
  for (const vn of verneedEntries) {
    dynstr.add(vn.library);
    for (const aux of vn.entries) dynstr.add(aux.name);
  }
  const dynstrBuf = dynstr.toBuffer();

  // Build .gnu.version, .gnu.version_d, .gnu.version_r buffers
  const nsyms = dynSymPlan.length;
  let versymBuf = Buffer.alloc(0);
  let verdefBuf = Buffer.alloc(0);
  let verneedBuf = Buffer.alloc(0);
  const verdefNum = verdefEntries.length;
  const verneedNum = verneedEntries.length;

  if (hasVersioning) {
    versymBuf = Buffer.alloc(nsyms * 2);
    versymBuf.writeUInt16LE(VER_NDX_LOCAL, 0);
    for (let i = 1; i < nsyms; i++) {
      const p = dynSymPlan[i];
      if (p.exportPlan !== null) {
        const explicitVer = versioningOpt.symbolVersions?.[p.name];
        let vNdx = 2; // default primary version
        if (explicitVer !== undefined) {
          const hit = verdefIndexByName.get(explicitVer);
          if (hit === undefined) {
            fail("EELF_INVALID_VERSIONING", `exported symbol "${p.name}" references unknown version "${explicitVer}"`);
          }
          vNdx = hit;
        }
        versymBuf.writeUInt16LE(vNdx, i * 2);
      } else {
        const reqNdx = importSymVersionNdx.get(p.name) ?? VER_NDX_GLOBAL;
        versymBuf.writeUInt16LE(reqNdx, i * 2);
      }
    }

    const verdefChunks: Buffer[] = [];
    for (let i = 0; i < verdefEntries.length; i++) {
      const vd = verdefEntries[i];
      const auxCount = vd.parent ? 2 : 1;
      const entrySize = 20 + auxCount * 8;
      const b = Buffer.alloc(entrySize);
      b.writeUInt16LE(VER_DEF_CURRENT, 0);
      b.writeUInt16LE(vd.flags, 2);
      b.writeUInt16LE(vd.ndx, 4);
      b.writeUInt16LE(auxCount, 6);
      b.writeUInt32LE(sysvHash(vd.name), 8);
      b.writeUInt32LE(20, 12); // vd_aux
      b.writeUInt32LE(i + 1 < verdefEntries.length ? entrySize : 0, 16); // vd_next
      // Primary Verdaux
      b.writeUInt32LE(dynstr.getOffset(vd.name), 20);
      b.writeUInt32LE(vd.parent ? 8 : 0, 24);
      if (vd.parent) {
        b.writeUInt32LE(dynstr.getOffset(vd.parent), 28);
        b.writeUInt32LE(0, 32);
      }
      verdefChunks.push(b);
    }
    verdefBuf = Buffer.concat(verdefChunks);

    if (verneedEntries.length > 0) {
      const verneedChunks: Buffer[] = [];
      for (let i = 0; i < verneedEntries.length; i++) {
        const vn = verneedEntries[i];
        const entrySize = 16 + vn.entries.length * 16;
        const b = Buffer.alloc(entrySize);
        b.writeUInt16LE(VER_NEED_CURRENT, 0);
        b.writeUInt16LE(vn.entries.length, 2);
        b.writeUInt32LE(dynstr.getOffset(vn.library), 4);
        b.writeUInt32LE(16, 8); // vn_aux
        b.writeUInt32LE(i + 1 < verneedEntries.length ? entrySize : 0, 12); // vn_next
        for (let j = 0; j < vn.entries.length; j++) {
          const aux = vn.entries[j];
          const off = 16 + j * 16;
          b.writeUInt32LE(sysvHash(aux.name), off);
          b.writeUInt16LE(0, off + 4); // vna_flags
          b.writeUInt16LE(aux.other, off + 6); // vna_other
          b.writeUInt32LE(dynstr.getOffset(aux.name), off + 8); // vna_name
          b.writeUInt32LE(j + 1 < vn.entries.length ? 16 : 0, off + 12); // vna_next
        }
        verneedChunks.push(b);
      }
      verneedBuf = Buffer.concat(verneedChunks);
    }
  }

  // Build SysV .hash (covers all dynamic symbols 0..nsyms-1)
  const sysvNbucket = Math.max(1, nsyms);
  const sysvBuckets = new Uint32Array(sysvNbucket);
  const sysvChains = new Uint32Array(nsyms);
  for (let i = 1; i < nsyms; i++) {
    const b = sysvHash(dynSymPlan[i].name) % sysvNbucket;
    sysvChains[i] = sysvBuckets[b];
    sysvBuckets[b] = i;
  }
  const hashBuf = Buffer.alloc(8 + 4 * sysvNbucket + 4 * nsyms);
  hashBuf.writeUInt32LE(sysvNbucket, 0);
  hashBuf.writeUInt32LE(nsyms, 4);
  for (let i = 0; i < sysvNbucket; i++) hashBuf.writeUInt32LE(sysvBuckets[i], 8 + i * 4);
  for (let i = 0; i < nsyms; i++) hashBuf.writeUInt32LE(sysvChains[i], 8 + sysvNbucket * 4 + i * 4);

  // Build .gnu.hash (exact spec)
  const bloomSize = 1;
  const bloomShift = 6;
  let bloomWord = 0n;
  const gnuBuckets = new Uint32Array(gnuNbuckets);
  const gnuChains = new Uint32Array(sortedExports.length);
  for (let i = 0; i < sortedExports.length; i++) {
    const symIdx = symoffset + i;
    const h = gnuHash(sortedExports[i].name);
    const bucket = h % gnuNbuckets;
    bloomWord |= 1n << BigInt(h & 63);
    bloomWord |= 1n << BigInt((h >>> bloomShift) & 63);
    if (gnuBuckets[bucket] === 0) {
      gnuBuckets[bucket] = symIdx;
    }
    const nextSameBucket =
      i + 1 < sortedExports.length &&
      gnuHash(sortedExports[i + 1].name) % gnuNbuckets === bucket;
    gnuChains[i] = ((h & ~1) | (nextSameBucket ? 0 : 1)) >>> 0;
  }
  const gnuHashBuf = Buffer.alloc(16 + 8 * bloomSize + 4 * gnuNbuckets + 4 * sortedExports.length);
  gnuHashBuf.writeUInt32LE(gnuNbuckets, 0);
  gnuHashBuf.writeUInt32LE(symoffset, 4);
  gnuHashBuf.writeUInt32LE(bloomSize, 8);
  gnuHashBuf.writeUInt32LE(bloomShift, 12);
  gnuHashBuf.writeBigUInt64LE(bloomWord, 16);
  for (let i = 0; i < gnuNbuckets; i++) {
    gnuHashBuf.writeUInt32LE(gnuBuckets[i], 24 + i * 4);
  }
  for (let i = 0; i < sortedExports.length; i++) {
    gnuHashBuf.writeUInt32LE(gnuChains[i], 24 + gnuNbuckets * 4 + i * 4);
  }

  // Plan GOT and .got.plt sizes:
  //   .got:
  //     slot 0: optional R_*_RELATIVE module anchor (points to .data context or .text start)
  //     next gotImports.length slots: R_*_GLOB_DAT
  //     next tlsGotImports.length slots: R_X86_64_TPOFF64 / R_AARCH64_TLS_TPREL
  //   .got.plt (when pltImports.length > 0):
  //     slots 0..2: [_DYNAMIC, 0, 0]
  //     slots 3..3+pltImports.length-1: one 8-byte slot per pltImport (R_*_JUMP_SLOT)
  const emitContextRelative = options.emitContextRelativeSlot !== false;
  const gotRelativeSlotCount = emitContextRelative ? 1 : 0;
  const gotSlotCount = Math.max(
    1,
    gotRelativeSlotCount + gotImports.length + tlsGotImports.length + tlsGdSymbols.length * 2,
  );
  const gotSize = BigInt(gotSlotCount * 8);

  const hasPlt = pltImports.length > 0;
  const gotPltSize = hasPlt ? BigInt((3 + pltImports.length) * 8) : 0n;
  const pltSize = hasPlt
    ? machine === EM_AARCH64
      ? BigInt(32 + 16 * pltImports.length)
      : BigInt(16 * (1 + pltImports.length))
    : 0n;

  // Count .rela.dyn entries:
  //   1. leading R_*_RELATIVE entries (gotRelativeSlot + defined .data abs64 relas)
  //   2. R_*_GLOB_DAT entries (gotImports)
  //   3. R_X86_64_TPOFF64 / R_AARCH64_TLS_TPREL entries (tlsGotImports)
  //   4. R_X86_64_DTPMOD64 + R_X86_64_DTPOFF64 pairs (tlsGdSymbols)
  //   5. undefined .data R_*_ABS64 / R_*_64 entries
  const dataDefinedRelas = dataRelas.filter(({ rela }) => parsed.symbols[rela.symIndex].shndx !== SHN_UNDEF);
  const dataUndefRelas = dataRelas.filter(({ rela }) => parsed.symbols[rela.symIndex].shndx === SHN_UNDEF);
  const relativeCount = gotRelativeSlotCount + dataDefinedRelas.length;
  const relaDynCount =
    relativeCount + gotImports.length + tlsGotImports.length + tlsGdSymbols.length * 2 + dataUndefRelas.length;
  const relaDynSize = BigInt(relaDynCount * 24);
  const relaPltSize = BigInt(pltImports.length * 24);

  // Plan .eh_frame & DWARF v4 sizes
  const emitEhFrame = options.emitEhFrame === true;
  const emitDwarf = options.emitDwarf !== undefined && options.emitDwarf !== false;
  const dwarfOpts: DwarfDebugOptions = typeof options.emitDwarf === "object" ? options.emitDwarf : {};
  const exportedFuncCount = sortedExports.filter(
    (s) =>
      s.type === STT_FUNC &&
      ((s.sourceSym !== null && inputSecRelOffset.get(s.sourceSym.shndx)?.bucket === "text") ||
        s.syntheticText !== undefined),
  ).length;
  const ehFrameFdeCount = emitEhFrame ? Math.max(1, exportedFuncCount) : 0;
  const ehFrameSize = emitEhFrame ? computeEhFrameByteSize(ehFrameFdeCount) : 0n;

  // Plan .dynamic entry count
  const dynEntryCount =
    needed.length +
    1 + // DT_SONAME
    1 + // DT_HASH
    1 + // DT_GNU_HASH
    1 + // DT_STRTAB
    1 + // DT_SYMTAB
    1 + // DT_STRSZ
    1 + // DT_SYMENT
    1 + // DT_PLTGOT
    (hasVersioning ? 3 + (verneedNum > 0 ? 2 : 0) : 0) + // DT_VERSYM, DT_VERDEF, DT_VERDEFNUM [+ DT_VERNEED, DT_VERNEEDNUM]
    (relaDynCount > 0 ? 3 + (relativeCount > 0 ? 1 : 0) : 0) +
    (hasPlt ? 3 : 0) +
    1 + // DT_FLAGS
    1 + // DT_FLAGS_1
    1; // DT_NULL
  const dynamicSize = BigInt(dynEntryCount * 16);

  // --- Compute Exact Virtual Addresses & File Offsets (p_vaddr === p_offset) ---
  const phnum = 7 + (hasTls ? 1 : 0); // PT_PHDR, 3x PT_LOAD, PT_DYNAMIC, [PT_TLS], PT_GNU_RELRO, PT_GNU_STACK
  const ehdrSize = 64n;
  const phdrTableSize = BigInt(phnum * 56);

  // Segment 0: PF_R (ELF header + PHDRs + dynamic metadata + versioning + .rodata + .eh_frame)
  let cursor = ehdrSize + phdrTableSize;

  cursor = alignUp(cursor, 4n);
  const hashOff = cursor;
  cursor += BigInt(hashBuf.length);

  cursor = alignUp(cursor, 8n);
  const gnuHashOff = cursor;
  cursor += BigInt(gnuHashBuf.length);

  cursor = alignUp(cursor, 8n);
  const dynsymOff = cursor;
  const dynsymSize = BigInt(nsyms * 24);
  cursor += dynsymSize;

  const dynstrOff = cursor;
  cursor += BigInt(dynstrBuf.length);

  let versymOff = 0n;
  let verdefOff = 0n;
  let verneedOff = 0n;
  if (hasVersioning) {
    cursor = alignUp(cursor, 2n);
    versymOff = cursor;
    cursor += BigInt(versymBuf.length);

    cursor = alignUp(cursor, 8n);
    verdefOff = cursor;
    cursor += BigInt(verdefBuf.length);

    if (verneedBuf.length > 0) {
      cursor = alignUp(cursor, 8n);
      verneedOff = cursor;
      cursor += BigInt(verneedBuf.length);
    }
  }

  let relaDynOff = 0n;
  if (relaDynCount > 0) {
    cursor = alignUp(cursor, 8n);
    relaDynOff = cursor;
    cursor += relaDynSize;
  }

  let relaPltOff = 0n;
  if (hasPlt) {
    cursor = alignUp(cursor, 8n);
    relaPltOff = cursor;
    cursor += relaPltSize;
  }

  let rodataOff = 0n;
  if (mergedRodata.buf.length > 0) {
    cursor = alignUp(cursor, mergedRodata.align);
    rodataOff = cursor;
    cursor += BigInt(mergedRodata.buf.length);
  }

  let ehFrameOff = 0n;
  if (emitEhFrame) {
    cursor = alignUp(cursor, 8n);
    ehFrameOff = cursor;
    cursor += ehFrameSize;
  }
  const seg0End = cursor;

  // Segment 1: PF_R | PF_X (.plt + .text)
  const seg1Start = alignUp(seg0End, pageSize);
  cursor = seg1Start;

  let pltOff = 0n;
  if (hasPlt) {
    cursor = alignUp(cursor, 16n);
    pltOff = cursor;
    cursor += pltSize;
  }

  cursor = alignUp(cursor, textAlign);
  const textOff = cursor;
  cursor += BigInt(textBuf.length);
  const seg1End = cursor;
  const seg1Size = seg1End - seg1Start;

  // Segment 2: PF_R | PF_W ([RELRO: .dynamic, .got, .got.plt] + page boundary + [.data, .tdata, .bss])
  const seg2Start = alignUp(seg1End, pageSize);
  cursor = seg2Start;

  const dynamicOff = cursor;
  cursor += dynamicSize;

  cursor = alignUp(cursor, 8n);
  const gotOff = cursor;
  cursor += gotSize;

  let gotPltOff = 0n;
  if (hasPlt) {
    cursor = alignUp(cursor, 8n);
    gotPltOff = cursor;
    cursor += gotPltSize;
  }

  // Page-align RELRO end so mprotect(seg2Start, relroSize, PROT_READ) never spills into .data
  const relroEnd = alignUp(cursor, pageSize);
  const relroSize = relroEnd - seg2Start;

  cursor = relroEnd;
  cursor = alignUp(cursor, mergedData.align);
  const dataOff = cursor;
  cursor += BigInt(mergedData.buf.length);

  let tdataOff = 0n;
  if (hasTls) {
    cursor = alignUp(cursor, tlsAlign);
    tdataOff = cursor;
    cursor += tlsFileSize;
  }
  const seg2FileEnd = cursor;

  let bssOff = seg2FileEnd;
  let seg2MemEnd = seg2FileEnd;
  if (bssSize > 0n) {
    bssOff = alignUp(seg2FileEnd, bssAlign);
    seg2MemEnd = bssOff + bssSize;
  }
  const seg2FileSize = seg2FileEnd - seg2Start;
  const seg2MemSize = seg2MemEnd - seg2Start;

  // Map bucket -> base VMA (for non-TLS sections) or TLS template offset (for TLS sections)
  const bucketBaseVaddr = (bucket: "rodata" | "text" | "data" | "bss"): bigint => {
    switch (bucket) {
      case "rodata":
        return rodataOff;
      case "text":
        return textOff;
      case "data":
        return dataOff;
      case "bss":
        return bssOff;
    }
  };

  const resolveInputSymbolVaddr = (sym: EtRelSymbol): bigint => {
    if (sym.shndx === SHN_ABS) return sym.value;
    const mapping = inputSecRelOffset.get(sym.shndx);
    if (!mapping) {
      fail("EELF_MALFORMED_INPUT", `cannot resolve symbol "${sym.name}" in section ${sym.shndx}`);
    }
    if (mapping.bucket === "tdata") {
      return mapping.offset + sym.value;
    }
    if (mapping.bucket === "tbss") {
      return tbssRelOffset + mapping.offset + sym.value;
    }
    return bucketBaseVaddr(mapping.bucket) + mapping.offset + sym.value;
  };

  // Assign GOT, TLS GOT, & PLT slot VMAs
  const gotSlots = new Map<string, bigint>();
  for (let i = 0; i < gotImports.length; i++) {
    gotSlots.set(gotImports[i], gotOff + BigInt((gotRelativeSlotCount + i) * 8));
  }
  const tlsGotSlots = new Map<string, bigint>();
  for (let i = 0; i < tlsGotImports.length; i++) {
    tlsGotSlots.set(tlsGotImports[i], gotOff + BigInt((gotRelativeSlotCount + gotImports.length + i) * 8));
  }
  const tlsGdSlots = new Map<string, bigint>();
  const tlsGdBaseIdx = gotRelativeSlotCount + gotImports.length + tlsGotImports.length;
  for (let i = 0; i < tlsGdSymbols.length; i++) {
    tlsGdSlots.set(tlsGdSymbols[i], gotOff + BigInt((tlsGdBaseIdx + i * 2) * 8));
  }
  const pltSlots = new Map<string, { readonly pltAddr: bigint; readonly gotPltAddr: bigint }>();
  for (let i = 0; i < pltImports.length; i++) {
    const pltAddr =
      machine === EM_AARCH64
        ? pltOff + 32n + BigInt(i) * 16n
        : pltOff + 16n + BigInt(i) * 16n;
    const gotPltAddr = gotPltOff + 24n + BigInt(i) * 8n;
    pltSlots.set(pltImports[i], { pltAddr, gotPltAddr });
  }

  // --- Patch .text Relocations (Strict PIC, Zero DT_TEXTREL) ---
  for (const rela of textRelas) {
    const sym = parsed.symbols[rela.symIndex];
    const patchOff = Number(rela.offset);
    const patchVaddr = textOff + rela.offset;
    const isUndef = sym.shndx === SHN_UNDEF;

    if (machine === EM_X86_64) {
      if (rela.type === R_X86_64_NONE) continue;
      if (patchOff + 4 > textBuf.length) {
        fail("EELF_MALFORMED_INPUT", `x86_64 .text relocation at 0x${patchOff.toString(16)} out of bounds`);
      }
      if (rela.type === R_X86_64_PC32) {
        const target = resolveInputSymbolVaddr(sym);
        const val = target + rela.addend - patchVaddr;
        checkSignedRange(val, 32, `R_X86_64_PC32(${sym.name}) at 0x${patchVaddr.toString(16)}`);
        textBuf.writeInt32LE(Number(val), patchOff);
      } else if (rela.type === R_X86_64_PLT32) {
        const target = isUndef
          ? pltSlots.get(sym.name)!.pltAddr
          : resolveInputSymbolVaddr(sym);
        const val = target + rela.addend - patchVaddr;
        checkSignedRange(val, 32, `R_X86_64_PLT32(${sym.name}) at 0x${patchVaddr.toString(16)}`);
        textBuf.writeInt32LE(Number(val), patchOff);
      } else if (
        rela.type === R_X86_64_GOTPCREL ||
        rela.type === R_X86_64_GOTPCRELX ||
        rela.type === R_X86_64_REX_GOTPCRELX
      ) {
        const gotSlot = gotSlots.get(sym.name)!;
        const val = gotSlot + rela.addend - patchVaddr;
        checkSignedRange(val, 32, `R_X86_64_GOTPCREL(${sym.name}) at 0x${patchVaddr.toString(16)}`);
        textBuf.writeInt32LE(Number(val), patchOff);
      } else if (rela.type === R_X86_64_GOTTPOFF) {
        const gotSlot = tlsGotSlots.get(sym.name)!;
        const val = gotSlot + rela.addend - patchVaddr;
        checkSignedRange(val, 32, `R_X86_64_GOTTPOFF(${sym.name}) at 0x${patchVaddr.toString(16)}`);
        textBuf.writeInt32LE(Number(val), patchOff);
      } else if (rela.type === R_X86_64_TPOFF32) {
        const tlsOff = resolveInputSymbolVaddr(sym);
        const alignedTlsSize = alignUp(tlsMemSize, tlsAlign);
        const tpoff = tlsOff + rela.addend - alignedTlsSize;
        checkSignedRange(tpoff, 32, `R_X86_64_TPOFF32(${sym.name}) at 0x${patchVaddr.toString(16)}`);
        textBuf.writeInt32LE(Number(tpoff), patchOff);
      }
    } else {
      // EM_AARCH64
      if (rela.type === R_AARCH64_NONE) continue;
      if (patchOff + 4 > textBuf.length || (patchOff & 3) !== 0) {
        fail("EELF_MALFORMED_INPUT", `AArch64 .text relocation at 0x${patchOff.toString(16)} misaligned/out of bounds`);
      }
      const word = textBuf.readUInt32LE(patchOff);
      if (rela.type === R_AARCH64_ADR_PREL_PG_HI21) {
        const target = resolveInputSymbolVaddr(sym) + rela.addend;
        const pageDelta = (target >> 12n) - (patchVaddr >> 12n);
        textBuf.writeUInt32LE(
          encodeAarch64Adrp(word, pageDelta, `R_AARCH64_ADR_PREL_PG_HI21(${sym.name})`),
          patchOff,
        );
      } else if (rela.type === R_AARCH64_ADD_ABS_LO12_NC) {
        const target = resolveInputSymbolVaddr(sym) + rela.addend;
        textBuf.writeUInt32LE(encodeAarch64AddLo12(word, target), patchOff);
      } else if (rela.type === R_AARCH64_CALL26 || rela.type === R_AARCH64_JUMP26) {
        const target = isUndef
          ? pltSlots.get(sym.name)!.pltAddr
          : resolveInputSymbolVaddr(sym);
        const delta = target + rela.addend - patchVaddr;
        textBuf.writeUInt32LE(
          encodeAarch64Branch26(word, delta, `R_AARCH64_CALL26(${sym.name})`),
          patchOff,
        );
      } else if (rela.type === R_AARCH64_ADR_GOT_PAGE) {
        const gotSlot = gotSlots.get(sym.name)!;
        const pageDelta = ((gotSlot + rela.addend) >> 12n) - (patchVaddr >> 12n);
        textBuf.writeUInt32LE(
          encodeAarch64Adrp(word, pageDelta, `R_AARCH64_ADR_GOT_PAGE(${sym.name})`),
          patchOff,
        );
      } else if (rela.type === R_AARCH64_LD64_GOT_LO12_NC) {
        const gotSlot = gotSlots.get(sym.name)!;
        textBuf.writeUInt32LE(
          encodeAarch64Ldr64Lo12(word, gotSlot + rela.addend, `R_AARCH64_LD64_GOT_LO12_NC(${sym.name})`),
          patchOff,
        );
      } else if (rela.type === R_AARCH64_TLSIE_ADR_GOTTPREL_PAGE21) {
        const gotSlot = tlsGotSlots.get(sym.name)!;
        const pageDelta = ((gotSlot + rela.addend) >> 12n) - (patchVaddr >> 12n);
        textBuf.writeUInt32LE(
          encodeAarch64Adrp(word, pageDelta, `R_AARCH64_TLSIE_ADR_GOTTPREL_PAGE21(${sym.name})`),
          patchOff,
        );
      } else if (rela.type === R_AARCH64_TLSIE_LD64_GOTTPREL_LO12_NC) {
        const gotSlot = tlsGotSlots.get(sym.name)!;
        textBuf.writeUInt32LE(
          encodeAarch64Ldr64Lo12(word, gotSlot + rela.addend, `R_AARCH64_TLSIE_LD64_GOTTPREL_LO12_NC(${sym.name})`),
          patchOff,
        );
      } else if (rela.type === R_AARCH64_PREL32) {
        const target = resolveInputSymbolVaddr(sym);
        const val = target + rela.addend - patchVaddr;
        checkSignedRange(val, 32, `R_AARCH64_PREL32(${sym.name})`);
        textBuf.writeInt32LE(Number(val), patchOff);
      }
    }
  }

  // Emit x86_64 General-Dynamic (__tls_get_addr) accessor stubs if configured
  if (plannedGdTlsAccessors.length > 0) {
    const tlsGetAddrPlt = pltSlots.get("__tls_get_addr")?.pltAddr;
    if (tlsGetAddrPlt === undefined) {
      fail("EELF_INVALID_TLS", "missing __tls_get_addr PLT slot for gdI64Accessors");
    }
    for (const acc of plannedGdTlsAccessors) {
      const tlsIndexVaddr = tlsGdSlots.get(acc.tlsSymbol)!;

      // getName() -> i64 (24 bytes):
      //   sub rsp, 8
      //   lea rdi, [rip + disp32(tls_index)]
      //   call __tls_get_addr@PLT
      //   mov rax, [rax]
      //   add rsp, 8
      //   ret
      const gOff = Number(acc.getOffset);
      const gVaddr = textOff + acc.getOffset;
      const gLeaDisp = tlsIndexVaddr - (gVaddr + 11n);
      const gCallRel = tlsGetAddrPlt - (gVaddr + 16n);
      checkSignedRange(gLeaDisp, 32, `GD TLS get(${acc.getName}) lea tls_index`);
      checkSignedRange(gCallRel, 32, `GD TLS get(${acc.getName}) call __tls_get_addr`);
      textBuf[gOff] = 0x48;
      textBuf[gOff + 1] = 0x83;
      textBuf[gOff + 2] = 0xec;
      textBuf[gOff + 3] = 0x08;
      textBuf[gOff + 4] = 0x48;
      textBuf[gOff + 5] = 0x8d;
      textBuf[gOff + 6] = 0x3d;
      textBuf.writeInt32LE(Number(gLeaDisp), gOff + 7);
      textBuf[gOff + 11] = 0xe8;
      textBuf.writeInt32LE(Number(gCallRel), gOff + 12);
      textBuf[gOff + 16] = 0x48;
      textBuf[gOff + 17] = 0x8b;
      textBuf[gOff + 18] = 0x00;
      textBuf[gOff + 19] = 0x48;
      textBuf[gOff + 20] = 0x83;
      textBuf[gOff + 21] = 0xc4;
      textBuf[gOff + 22] = 0x08;
      textBuf[gOff + 23] = 0xc3;

      // addName(delta: i64) -> i64 (24 bytes):
      //   push rbx
      //   mov rbx, rdi
      //   lea rdi, [rip + disp32(tls_index)]
      //   call __tls_get_addr@PLT
      //   add [rax], rbx
      //   mov rax, [rax]
      //   pop rbx
      //   ret
      const aOff = Number(acc.addOffset);
      const aVaddr = textOff + acc.addOffset;
      const aLeaDisp = tlsIndexVaddr - (aVaddr + 11n);
      const aCallRel = tlsGetAddrPlt - (aVaddr + 16n);
      checkSignedRange(aLeaDisp, 32, `GD TLS add(${acc.addName}) lea tls_index`);
      checkSignedRange(aCallRel, 32, `GD TLS add(${acc.addName}) call __tls_get_addr`);
      textBuf[aOff] = 0x53;
      textBuf[aOff + 1] = 0x48;
      textBuf[aOff + 2] = 0x89;
      textBuf[aOff + 3] = 0xfb;
      textBuf[aOff + 4] = 0x48;
      textBuf[aOff + 5] = 0x8d;
      textBuf[aOff + 6] = 0x3d;
      textBuf.writeInt32LE(Number(aLeaDisp), aOff + 7);
      textBuf[aOff + 11] = 0xe8;
      textBuf.writeInt32LE(Number(aCallRel), aOff + 12);
      textBuf[aOff + 16] = 0x48;
      textBuf[aOff + 17] = 0x01;
      textBuf[aOff + 18] = 0x18;
      textBuf[aOff + 19] = 0x48;
      textBuf[aOff + 20] = 0x8b;
      textBuf[aOff + 21] = 0x00;
      textBuf[aOff + 22] = 0x5b;
      textBuf[aOff + 23] = 0xc3;
    }
  }

  // --- Synthesize .plt, .got, .got.plt, .rela.dyn, .rela.plt ---
  const pltBuf = hasPlt
    ? machine === EM_AARCH64
      ? buildAarch64Plt(pltOff, gotPltOff, pltImports.length)
      : buildX86Plt(pltOff, gotPltOff, pltImports.length)
    : Buffer.alloc(0);

  const gotBuf = Buffer.alloc(Number(gotSize));
  const gotPltBuf = Buffer.alloc(Number(gotPltSize));
  if (hasPlt) {
    gotPltBuf.writeBigUInt64LE(dynamicOff, 0); // got.plt[0] = _DYNAMIC
    gotPltBuf.writeBigUInt64LE(0n, 8); // got.plt[1] = link_map*
    gotPltBuf.writeBigUInt64LE(0n, 16); // got.plt[2] = _dl_runtime_resolve
    for (let i = 0; i < pltImports.length; i++) {
      const initTarget =
        machine === EM_AARCH64
          ? pltOff // AAELF64: PLT[0]
          : pltOff + 16n + BigInt(i) * 16n + 6n; // x86_64: pushq $i inside PLT[1+i]
      gotPltBuf.writeBigUInt64LE(initTarget, 24 + i * 8);
    }
  }

  const relaDynRecords: DynamicRelaRecord[] = [];
  const relativeType = machine === EM_AARCH64 ? R_AARCH64_RELATIVE : R_X86_64_RELATIVE;
  const globDatType = machine === EM_AARCH64 ? R_AARCH64_GLOB_DAT : R_X86_64_GLOB_DAT;
  const jumpSlotType = machine === EM_AARCH64 ? R_AARCH64_JUMP_SLOT : R_X86_64_JUMP_SLOT;
  const abs64Type = machine === EM_AARCH64 ? R_AARCH64_ABS64 : R_X86_64_64;
  const tlsTprelType = machine === EM_AARCH64 ? R_AARCH64_TLS_TPREL : R_X86_64_TPOFF64;

  // 1. Leading R_*_RELATIVE entries
  if (emitContextRelative) {
    // Point .got[0] at .data (Amu's private 80-byte context if .data exists, else .text)
    const anchorTarget = mergedData.buf.length > 0 ? dataOff : textOff;
    gotBuf.writeBigUInt64LE(anchorTarget, 0);
    relaDynRecords.push({
      offset: gotOff,
      symIndex: 0,
      symName: "",
      type: relativeType,
      addend: anchorTarget,
    });
  }
  for (const { secIndex, rela } of dataDefinedRelas) {
    const mapping = inputSecRelOffset.get(secIndex)!;
    const slotVaddr = dataOff + mapping.offset + rela.offset;
    const sym = parsed.symbols[rela.symIndex];
    const targetVaddr = resolveInputSymbolVaddr(sym) + rela.addend;
    const dataPatchOff = Number(mapping.offset + rela.offset);
    if (dataPatchOff + 8 > mergedData.buf.length) {
      fail("EELF_MALFORMED_INPUT", `.data relocation at 0x${dataPatchOff.toString(16)} out of bounds`);
    }
    mergedData.buf.writeBigUInt64LE(targetVaddr, dataPatchOff);
    relaDynRecords.push({
      offset: slotVaddr,
      symIndex: 0,
      symName: "",
      type: relativeType,
      addend: targetVaddr,
    });
  }

  // 2. R_*_GLOB_DAT entries for .got imports
  for (const name of gotImports) {
    const slotVaddr = gotSlots.get(name)!;
    const symIdx = dynSymIndexByName.get(name);
    if (symIdx === undefined) {
      fail("EELF_INVALID_DYNAMIC", `GOT import "${name}" missing from .dynsym`);
    }
    relaDynRecords.push({
      offset: slotVaddr,
      symIndex: symIdx,
      symName: name,
      type: globDatType,
      addend: 0n,
    });
  }

  // 3. R_X86_64_TPOFF64 / R_AARCH64_TLS_TPREL entries for TLS GOT slots
  for (const name of tlsGotImports) {
    const slotVaddr = tlsGotSlots.get(name)!;
    const symIdx = dynSymIndexByName.get(name);
    if (symIdx !== undefined) {
      relaDynRecords.push({
        offset: slotVaddr,
        symIndex: symIdx,
        symName: name,
        type: tlsTprelType,
        addend: 0n,
      });
    } else {
      // Local TLS symbol in input .symtab -> module-local TPOFF64/TLS_TPREL with symIndex=0 and addend=tlsOffset
      const localSym = parsed.symbols.find((s) => s.name === name && s.shndx !== SHN_UNDEF);
      if (!localSym) {
        fail("EELF_INVALID_TLS", `TLS GOT symbol "${name}" missing from symbol table`);
      }
      const tlsOffset = resolveInputSymbolVaddr(localSym);
      relaDynRecords.push({
        offset: slotVaddr,
        symIndex: 0,
        symName: "",
        type: tlsTprelType,
        addend: tlsOffset,
      });
    }
  }

  // 4. R_X86_64_DTPMOD64 + R_X86_64_DTPOFF64 General-Dynamic TLS pairs
  for (const tlsSymName of tlsGdSymbols) {
    const slotVaddr = tlsGdSlots.get(tlsSymName)!;
    const symIdx = dynSymIndexByName.get(tlsSymName);
    if (symIdx === undefined) {
      fail("EELF_INVALID_TLS", `GD TLS symbol "${tlsSymName}" missing from .dynsym`);
    }
    relaDynRecords.push({
      offset: slotVaddr,
      symIndex: symIdx,
      symName: tlsSymName,
      type: R_X86_64_DTPMOD64,
      addend: 0n,
    });
    relaDynRecords.push({
      offset: slotVaddr + 8n,
      symIndex: symIdx,
      symName: tlsSymName,
      type: R_X86_64_DTPOFF64,
      addend: 0n,
    });
  }

  // 5. Undefined .data absolute 64-bit relocations
  for (const { secIndex, rela } of dataUndefRelas) {
    const mapping = inputSecRelOffset.get(secIndex)!;
    const slotVaddr = dataOff + mapping.offset + rela.offset;
    const sym = parsed.symbols[rela.symIndex];
    const symIdx = dynSymIndexByName.get(sym.name);
    if (symIdx === undefined) {
      fail("EELF_INVALID_DYNAMIC", `undefined data symbol "${sym.name}" missing from .dynsym`);
    }
    relaDynRecords.push({
      offset: slotVaddr,
      symIndex: symIdx,
      symName: sym.name,
      type: abs64Type,
      addend: rela.addend,
    });
  }

  // .rela.plt entries (R_*_JUMP_SLOT)
  const relaPltRecords: DynamicRelaRecord[] = [];
  for (const name of pltImports) {
    const { gotPltAddr } = pltSlots.get(name)!;
    const symIdx = dynSymIndexByName.get(name);
    if (symIdx === undefined) {
      fail("EELF_INVALID_DYNAMIC", `PLT import "${name}" missing from .dynsym`);
    }
    relaPltRecords.push({
      offset: gotPltAddr,
      symIndex: symIdx,
      symName: name,
      type: jumpSlotType,
      addend: 0n,
    });
  }

  const encodeRelaTable = (records: readonly DynamicRelaRecord[]): Buffer => {
    const b = Buffer.alloc(records.length * 24);
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      b.writeBigUInt64LE(r.offset, i * 24);
      b.writeBigUInt64LE((BigInt(r.symIndex) << 32n) | BigInt(r.type >>> 0), i * 24 + 8);
      b.writeBigInt64LE(r.addend, i * 24 + 16);
    }
    return b;
  };

  const relaDynBuf = encodeRelaTable(relaDynRecords);
  const relaPltBuf = encodeRelaTable(relaPltRecords);

  // --- Build Section Table Plan (to assign exact shndx for .dynsym & .shstrtab) ---
  const shstr = new StringTableBuilder();
  interface SectionPlan {
    name: string;
    type: number;
    flags: bigint;
    addr: bigint;
    offset: bigint;
    size: bigint;
    linkName?: string;
    info: number;
    infoSectionName?: string;
    align: bigint;
    entsize: bigint;
  }

  const secPlans: SectionPlan[] = [
    { name: "", type: SHT_NULL, flags: 0n, addr: 0n, offset: 0n, size: 0n, info: 0, align: 0n, entsize: 0n },
    { name: ".hash", type: SHT_HASH, flags: SHF_ALLOC, addr: hashOff, offset: hashOff, size: BigInt(hashBuf.length), linkName: ".dynsym", info: 0, align: 4n, entsize: 4n },
    { name: ".gnu.hash", type: SHT_GNU_HASH, flags: SHF_ALLOC, addr: gnuHashOff, offset: gnuHashOff, size: BigInt(gnuHashBuf.length), linkName: ".dynsym", info: 0, align: 8n, entsize: 0n },
    { name: ".dynsym", type: SHT_DYNSYM, flags: SHF_ALLOC, addr: dynsymOff, offset: dynsymOff, size: dynsymSize, linkName: ".dynstr", info: 1, align: 8n, entsize: 24n },
    { name: ".dynstr", type: SHT_STRTAB, flags: SHF_ALLOC, addr: dynstrOff, offset: dynstrOff, size: BigInt(dynstrBuf.length), info: 0, align: 1n, entsize: 0n },
  ];
  if (hasVersioning) {
    secPlans.push({
      name: ".gnu.version",
      type: SHT_GNU_VERSYM,
      flags: SHF_ALLOC,
      addr: versymOff,
      offset: versymOff,
      size: BigInt(versymBuf.length),
      linkName: ".dynsym",
      info: 0,
      align: 2n,
      entsize: 2n,
    });
    secPlans.push({
      name: ".gnu.version_d",
      type: SHT_GNU_VERDEF,
      flags: SHF_ALLOC,
      addr: verdefOff,
      offset: verdefOff,
      size: BigInt(verdefBuf.length),
      linkName: ".dynstr",
      info: verdefNum,
      align: 8n,
      entsize: 0n,
    });
    if (verneedBuf.length > 0) {
      secPlans.push({
        name: ".gnu.version_r",
        type: SHT_GNU_VERNEED,
        flags: SHF_ALLOC,
        addr: verneedOff,
        offset: verneedOff,
        size: BigInt(verneedBuf.length),
        linkName: ".dynstr",
        info: verneedNum,
        align: 8n,
        entsize: 0n,
      });
    }
  }
  if (relaDynCount > 0) {
    secPlans.push({
      name: ".rela.dyn",
      type: SHT_RELA,
      flags: SHF_ALLOC,
      addr: relaDynOff,
      offset: relaDynOff,
      size: relaDynSize,
      linkName: ".dynsym",
      info: 0,
      align: 8n,
      entsize: 24n,
    });
  }
  if (hasPlt) {
    secPlans.push({
      name: ".rela.plt",
      type: SHT_RELA,
      flags: SHF_ALLOC | SHF_INFO_LINK,
      addr: relaPltOff,
      offset: relaPltOff,
      size: relaPltSize,
      linkName: ".dynsym",
      info: 0,
      infoSectionName: ".got.plt",
      align: 8n,
      entsize: 24n,
    });
  }
  if (mergedRodata.buf.length > 0) {
    secPlans.push({
      name: ".rodata",
      type: SHT_PROGBITS,
      flags: SHF_ALLOC,
      addr: rodataOff,
      offset: rodataOff,
      size: BigInt(mergedRodata.buf.length),
      info: 0,
      align: mergedRodata.align,
      entsize: 0n,
    });
  }
  if (emitEhFrame) {
    secPlans.push({
      name: ".eh_frame",
      type: SHT_PROGBITS,
      flags: SHF_ALLOC,
      addr: ehFrameOff,
      offset: ehFrameOff,
      size: ehFrameSize,
      info: 0,
      align: 8n,
      entsize: 0n,
    });
  }
  if (hasPlt) {
    secPlans.push({
      name: ".plt",
      type: SHT_PROGBITS,
      flags: SHF_ALLOC | SHF_EXECINSTR,
      addr: pltOff,
      offset: pltOff,
      size: pltSize,
      info: 0,
      align: 16n,
      entsize: 16n,
    });
  }
  secPlans.push({
    name: ".text",
    type: SHT_PROGBITS,
    flags: SHF_ALLOC | SHF_EXECINSTR,
    addr: textOff,
    offset: textOff,
    size: BigInt(textBuf.length),
    info: 0,
    align: textAlign,
    entsize: 0n,
  });
  secPlans.push({
    name: ".dynamic",
    type: SHT_DYNAMIC,
    flags: SHF_WRITE | SHF_ALLOC,
    addr: dynamicOff,
    offset: dynamicOff,
    size: dynamicSize,
    linkName: ".dynstr",
    info: 0,
    align: 8n,
    entsize: 16n,
  });
  secPlans.push({
    name: ".got",
    type: SHT_PROGBITS,
    flags: SHF_WRITE | SHF_ALLOC,
    addr: gotOff,
    offset: gotOff,
    size: gotSize,
    info: 0,
    align: 8n,
    entsize: 8n,
  });
  if (hasPlt) {
    secPlans.push({
      name: ".got.plt",
      type: SHT_PROGBITS,
      flags: SHF_WRITE | SHF_ALLOC,
      addr: gotPltOff,
      offset: gotPltOff,
      size: gotPltSize,
      info: 0,
      align: 8n,
      entsize: 8n,
    });
  }
  if (mergedData.buf.length > 0) {
    secPlans.push({
      name: ".data",
      type: SHT_PROGBITS,
      flags: SHF_WRITE | SHF_ALLOC,
      addr: dataOff,
      offset: dataOff,
      size: BigInt(mergedData.buf.length),
      info: 0,
      align: mergedData.align,
      entsize: 0n,
    });
  }
  if (tdataBuf.length > 0) {
    secPlans.push({
      name: ".tdata",
      type: SHT_PROGBITS,
      flags: SHF_WRITE | SHF_ALLOC | SHF_TLS,
      addr: tdataOff,
      offset: tdataOff,
      size: tlsFileSize,
      info: 0,
      align: tlsAlign,
      entsize: 0n,
    });
  }
  if (tbssSize > 0n) {
    secPlans.push({
      name: ".tbss",
      type: SHT_NOBITS,
      flags: SHF_WRITE | SHF_ALLOC | SHF_TLS,
      addr: tdataOff + tbssRelOffset,
      offset: tdataOff + tlsFileSize,
      size: tbssSize,
      info: 0,
      align: tbssAlign,
      entsize: 0n,
    });
  }
  if (bssSize > 0n) {
    secPlans.push({
      name: ".bss",
      type: SHT_NOBITS,
      flags: SHF_WRITE | SHF_ALLOC,
      addr: bssOff,
      offset: seg2FileEnd,
      size: bssSize,
      info: 0,
      align: bssAlign,
      entsize: 0n,
    });
  }

  // Assign indices for allocatable sections first so .dynsym can reference them
  const allocSecIndexByName = new Map<string, number>();
  for (let i = 0; i < secPlans.length; i++) {
    allocSecIndexByName.set(secPlans[i].name, i);
  }

  // --- Encode .dynsym ---
  const dynsymBuf = Buffer.alloc(Number(dynsymSize));
  const dynsymRecords: DynamicSymbolRecord[] = [];
  for (const plan of dynSymPlan) {
    const off = plan.index * 24;
    const nameOff = plan.index === 0 ? 0 : dynstr.getOffset(plan.name);
    let shndx = SHN_UNDEF;
    let value = 0n;
    let size = 0n;
    if (plan.exportPlan !== null) {
      if (plan.exportPlan.syntheticTls) {
        shndx =
          plan.exportPlan.syntheticTls.offset < tlsFileSize
            ? allocSecIndexByName.get(".tdata")!
            : allocSecIndexByName.get(".tbss") ?? allocSecIndexByName.get(".tdata")!;
        value = plan.exportPlan.syntheticTls.offset;
        size = plan.exportPlan.syntheticTls.size;
      } else if (plan.exportPlan.syntheticText) {
        shndx = allocSecIndexByName.get(".text")!;
        value = textOff + plan.exportPlan.syntheticText.offset;
        size = plan.exportPlan.syntheticText.size;
      } else {
        const src = plan.exportPlan.sourceSym!;
        if (src.shndx === SHN_ABS) {
          shndx = SHN_ABS;
        } else {
          const mapping = inputSecRelOffset.get(src.shndx)!;
          const outSecName = `.${mapping.bucket}`;
          shndx = allocSecIndexByName.get(outSecName)!;
        }
        value = resolveInputSymbolVaddr(src);
        size = src.size;
      }
    }
    dynsymBuf.writeUInt32LE(nameOff, off);
    dynsymBuf[off + 4] = ((plan.bind & 0xf) << 4) | (plan.type & 0xf);
    dynsymBuf[off + 5] = plan.other & 0xff;
    dynsymBuf.writeUInt16LE(shndx, off + 6);
    dynsymBuf.writeBigUInt64LE(value, off + 8);
    dynsymBuf.writeBigUInt64LE(size, off + 16);
    dynsymRecords.push({
      index: plan.index,
      name: plan.name,
      bind: plan.bind,
      type: plan.type,
      other: plan.other,
      shndx,
      value,
      size,
    });
  }

  // Synthesize .eh_frame and DWARF v4 sections now that final symbol VMAs are known
  const exportedRecs = dynsymRecords.filter((s) => s.index > 0 && s.shndx !== SHN_UNDEF);
  const funcSpans = computeFunctionUnwindSpans(exportedRecs, textOff, BigInt(textBuf.length));
  const ehFrameBuf = emitEhFrame ? buildEhFrameBuffer(machine, ehFrameOff, funcSpans) : Buffer.alloc(0);

  let nonAllocCursor = seg2FileEnd;
  let debugAbbrevOff = 0n;
  let debugAbbrevBuf = Buffer.alloc(0);
  let debugInfoOff = 0n;
  let debugInfoBuf = Buffer.alloc(0);
  if (emitDwarf) {
    const varNames = exportedRecs
      .filter((s) => s.type === STT_OBJECT || s.type === STT_TLS)
      .map((s) => s.name);
    const dwarf = buildDwarfV4Sections({
      producer: dwarfOpts.producer ?? "Amu Native Compiler (Kotoba-Lisp)",
      compileUnitName: dwarfOpts.sourceFile ?? options.soname,
      textStart: textOff,
      textSize: BigInt(textBuf.length),
      functions: funcSpans,
      variables: varNames,
    });
    debugAbbrevBuf = dwarf.debugAbbrev;
    debugInfoBuf = dwarf.debugInfo;

    debugAbbrevOff = nonAllocCursor;
    nonAllocCursor += BigInt(debugAbbrevBuf.length);
    secPlans.push({
      name: ".debug_abbrev",
      type: SHT_PROGBITS,
      flags: 0n,
      addr: 0n,
      offset: debugAbbrevOff,
      size: BigInt(debugAbbrevBuf.length),
      info: 0,
      align: 1n,
      entsize: 0n,
    });

    debugInfoOff = nonAllocCursor;
    nonAllocCursor += BigInt(debugInfoBuf.length);
    secPlans.push({
      name: ".debug_info",
      type: SHT_PROGBITS,
      flags: 0n,
      addr: 0n,
      offset: debugInfoOff,
      size: BigInt(debugInfoBuf.length),
      info: 0,
      align: 1n,
      entsize: 0n,
    });
  }

  for (const sp of secPlans) {
    if (sp.name) shstr.add(sp.name);
  }
  shstr.add(".shstrtab");
  const shstrBuf = shstr.toBuffer();
  const shstrOff = nonAllocCursor;
  const shstrtabIndex = secPlans.length;
  secPlans.push({
    name: ".shstrtab",
    type: SHT_STRTAB,
    flags: 0n,
    addr: 0n,
    offset: shstrOff,
    size: BigInt(shstrBuf.length),
    info: 0,
    align: 1n,
    entsize: 0n,
  });

  const secIndexByName = new Map<string, number>();
  for (let i = 0; i < secPlans.length; i++) {
    secIndexByName.set(secPlans[i].name, i);
  }

  // Determine e_entry (0 for shared libraries; symbol VMA if entrySymbol provided)
  let entryVaddr = 0n;
  if (options.entrySymbol) {
    const entryRec = dynsymRecords.find((s) => s.name === options.entrySymbol && s.shndx !== SHN_UNDEF);
    if (!entryRec) {
      fail("EELF_INVALID_LAYOUT", `entrySymbol "${options.entrySymbol}" not found among exported symbols`);
    }
    entryVaddr = entryRec.value;
  }

  // --- Encode .dynamic ---
  const dynEntries: [bigint, bigint][] = [];
  for (const off of neededOffs) {
    dynEntries.push([DT_NEEDED, BigInt(off)]);
  }
  dynEntries.push([DT_SONAME, BigInt(sonameOff)]);
  dynEntries.push([DT_HASH, hashOff]);
  dynEntries.push([DT_GNU_HASH, gnuHashOff]);
  dynEntries.push([DT_STRTAB, dynstrOff]);
  dynEntries.push([DT_SYMTAB, dynsymOff]);
  dynEntries.push([DT_STRSZ, BigInt(dynstrBuf.length)]);
  dynEntries.push([DT_SYMENT, 24n]);
  dynEntries.push([DT_PLTGOT, hasPlt ? gotPltOff : gotOff]);
  if (hasVersioning) {
    dynEntries.push([DT_VERSYM, versymOff]);
    dynEntries.push([DT_VERDEF, verdefOff]);
    dynEntries.push([DT_VERDEFNUM, BigInt(verdefNum)]);
    if (verneedNum > 0) {
      dynEntries.push([DT_VERNEED, verneedOff]);
      dynEntries.push([DT_VERNEEDNUM, BigInt(verneedNum)]);
    }
  }
  if (relaDynCount > 0) {
    dynEntries.push([DT_RELA, relaDynOff]);
    dynEntries.push([DT_RELASZ, relaDynSize]);
    dynEntries.push([DT_RELAENT, 24n]);
    if (relativeCount > 0) {
      dynEntries.push([DT_RELACOUNT, BigInt(relativeCount)]);
    }
  }
  if (hasPlt) {
    dynEntries.push([DT_JMPREL, relaPltOff]);
    dynEntries.push([DT_PLTRELSZ, relaPltSize]);
    dynEntries.push([DT_PLTREL, DT_RELA]);
  }
  dynEntries.push([DT_FLAGS, DF_BIND_NOW]);
  dynEntries.push([DT_FLAGS_1, options.pie ? DF_1_NOW | DF_1_PIE : DF_1_NOW]);
  dynEntries.push([DT_NULL, 0n]);

  if (dynEntries.length !== dynEntryCount) {
    fail("EELF_INVALID_LAYOUT", `internal .dynamic count mismatch (${dynEntries.length} != ${dynEntryCount})`);
  }
  const dynamicBuf = Buffer.alloc(Number(dynamicSize));
  for (let i = 0; i < dynEntries.length; i++) {
    dynamicBuf.writeBigInt64LE(dynEntries[i][0], i * 16);
    dynamicBuf.writeBigUInt64LE(dynEntries[i][1], i * 16 + 8);
  }

  // --- Assemble Final ELF64 ET_DYN Image ---
  const shoff = alignUp(shstrOff + BigInt(shstrBuf.length), 8n);
  const totalFileSize = shoff + BigInt(secPlans.length * 64);
  const out = Buffer.alloc(Number(totalFileSize));

  // ELF64 Header
  ELF_MAGIC.copy(out, 0);
  out[4] = ELFCLASS64;
  out[5] = ELFDATA2LSB;
  out[6] = EV_CURRENT;
  out[7] = 0; // ELFOSABI_NONE
  out.writeUInt16LE(ET_DYN, 16);
  out.writeUInt16LE(machine, 18);
  out.writeUInt32LE(EV_CURRENT, 20);
  out.writeBigUInt64LE(entryVaddr, 24);
  out.writeBigUInt64LE(ehdrSize, 32); // e_phoff
  out.writeBigUInt64LE(shoff, 40); // e_shoff
  out.writeUInt32LE(0, 48); // e_flags
  out.writeUInt16LE(64, 52); // e_ehsize
  out.writeUInt16LE(56, 54); // e_phentsize
  out.writeUInt16LE(phnum, 56); // e_phnum
  out.writeUInt16LE(64, 58); // e_shentsize
  out.writeUInt16LE(secPlans.length, 60); // e_shnum
  out.writeUInt16LE(shstrtabIndex, 62); // e_shstrndx

  // Program Headers (strict W^X, sorted PT_LOADs, optional PT_TLS, full RELRO + NX stack)
  const programHeaders: EmittedPhdrInfo[] = [
    {
      type: PT_PHDR,
      flags: PF_R,
      offset: ehdrSize,
      vaddr: ehdrSize,
      paddr: ehdrSize,
      filesz: phdrTableSize,
      memsz: phdrTableSize,
      align: 8n,
    },
    {
      type: PT_LOAD,
      flags: PF_R,
      offset: 0n,
      vaddr: 0n,
      paddr: 0n,
      filesz: seg0End,
      memsz: seg0End,
      align: pageSize,
    },
    {
      type: PT_LOAD,
      flags: PF_R | PF_X,
      offset: seg1Start,
      vaddr: seg1Start,
      paddr: seg1Start,
      filesz: seg1Size,
      memsz: seg1Size,
      align: pageSize,
    },
    {
      type: PT_LOAD,
      flags: PF_R | PF_W,
      offset: seg2Start,
      vaddr: seg2Start,
      paddr: seg2Start,
      filesz: seg2FileSize,
      memsz: seg2MemSize,
      align: pageSize,
    },
    {
      type: PT_DYNAMIC,
      flags: PF_R | PF_W,
      offset: dynamicOff,
      vaddr: dynamicOff,
      paddr: dynamicOff,
      filesz: dynamicSize,
      memsz: dynamicSize,
      align: 8n,
    },
  ];
  if (hasTls) {
    programHeaders.push({
      type: PT_TLS,
      flags: PF_R,
      offset: tdataOff,
      vaddr: tdataOff,
      paddr: tdataOff,
      filesz: tlsFileSize,
      memsz: tlsMemSize,
      align: tlsAlign,
    });
  }
  programHeaders.push(
    {
      type: PT_GNU_RELRO,
      flags: PF_R,
      offset: seg2Start,
      vaddr: seg2Start,
      paddr: seg2Start,
      filesz: relroSize,
      memsz: relroSize,
      align: 1n,
    },
    {
      type: PT_GNU_STACK,
      flags: PF_R | PF_W,
      offset: 0n,
      vaddr: 0n,
      paddr: 0n,
      filesz: 0n,
      memsz: 0n,
      align: 16n,
    },
  );

  for (let i = 0; i < programHeaders.length; i++) {
    const ph = programHeaders[i];
    const base = Number(ehdrSize) + i * 56;
    out.writeUInt32LE(ph.type, base);
    out.writeUInt32LE(ph.flags, base + 4);
    out.writeBigUInt64LE(ph.offset, base + 8);
    out.writeBigUInt64LE(ph.vaddr, base + 16);
    out.writeBigUInt64LE(ph.paddr, base + 24);
    out.writeBigUInt64LE(ph.filesz, base + 32);
    out.writeBigUInt64LE(ph.memsz, base + 40);
    out.writeBigUInt64LE(ph.align, base + 48);
  }

  // Copy section payloads
  hashBuf.copy(out, Number(hashOff));
  gnuHashBuf.copy(out, Number(gnuHashOff));
  dynsymBuf.copy(out, Number(dynsymOff));
  dynstrBuf.copy(out, Number(dynstrOff));
  if (hasVersioning) {
    versymBuf.copy(out, Number(versymOff));
    verdefBuf.copy(out, Number(verdefOff));
    if (verneedBuf.length > 0) verneedBuf.copy(out, Number(verneedOff));
  }
  if (relaDynCount > 0) relaDynBuf.copy(out, Number(relaDynOff));
  if (hasPlt) relaPltBuf.copy(out, Number(relaPltOff));
  if (mergedRodata.buf.length > 0) mergedRodata.buf.copy(out, Number(rodataOff));
  if (emitEhFrame) ehFrameBuf.copy(out, Number(ehFrameOff));
  if (hasPlt) pltBuf.copy(out, Number(pltOff));
  textBuf.copy(out, Number(textOff));
  dynamicBuf.copy(out, Number(dynamicOff));
  gotBuf.copy(out, Number(gotOff));
  if (hasPlt) gotPltBuf.copy(out, Number(gotPltOff));
  if (mergedData.buf.length > 0) mergedData.buf.copy(out, Number(dataOff));
  if (tdataBuf.length > 0) tdataBuf.copy(out, Number(tdataOff));
  if (emitDwarf) {
    debugAbbrevBuf.copy(out, Number(debugAbbrevOff));
    debugInfoBuf.copy(out, Number(debugInfoOff));
  }
  shstrBuf.copy(out, Number(shstrOff));

  // Write Section Header Table
  const emittedSections: EmittedSectionInfo[] = [];
  for (let i = 0; i < secPlans.length; i++) {
    const sp = secPlans[i];
    const link = sp.linkName ? secIndexByName.get(sp.linkName)! : 0;
    const info = sp.infoSectionName ? secIndexByName.get(sp.infoSectionName)! : sp.info;
    const nameOff = sp.name ? shstr.getOffset(sp.name) : 0;
    const base = Number(shoff) + i * 64;
    out.writeUInt32LE(nameOff, base);
    out.writeUInt32LE(sp.type, base + 4);
    out.writeBigUInt64LE(sp.flags, base + 8);
    out.writeBigUInt64LE(sp.addr, base + 16);
    out.writeBigUInt64LE(sp.offset, base + 24);
    out.writeBigUInt64LE(sp.size, base + 32);
    out.writeUInt32LE(link, base + 40);
    out.writeUInt32LE(info, base + 44);
    out.writeBigUInt64LE(sp.align, base + 48);
    out.writeBigUInt64LE(sp.entsize, base + 56);
    emittedSections.push({
      name: sp.name,
      index: i,
      type: sp.type,
      flags: sp.flags,
      addr: sp.addr,
      offset: sp.offset,
      size: sp.size,
      link,
      info,
      align: sp.align,
      entsize: sp.entsize,
    });
  }

  return {
    bytes: out,
    machine,
    soname: options.soname,
    needed,
    pageSize,
    entry: entryVaddr,
    programHeaders,
    sections: emittedSections,
    dynsym: dynsymRecords,
    relaDyn: relaDynRecords,
    relaPlt: relaPltRecords,
    pltSlots,
    gotSlots,
    tlsGotSlots,
    tlsGdSlots,
  };
}

// --- Independent Fail-Closed ELF64 ET_DYN Verifier ---

function vaddrToFileOffset(
  vaddr: bigint,
  size: bigint,
  loadSegments: readonly EmittedPhdrInfo[],
): number {
  for (const seg of loadSegments) {
    if (vaddr >= seg.vaddr && vaddr + size <= seg.vaddr + seg.filesz) {
      return Number(seg.offset + (vaddr - seg.vaddr));
    }
  }
  fail(
    "EELF_INVALID_LAYOUT",
    `virtual range [0x${vaddr.toString(16)}, 0x${(vaddr + size).toString(16)}) not backed by any PT_LOAD segment`,
  );
}

export function verifyElf64EtDyn(
  raw: Uint8Array,
  options: VerifyEtDynOptions = {},
): VerifiedEtDynReport {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length < 64) {
    fail("EELF_MALFORMED_INPUT", `truncated ELF64 image (${buf.length} bytes)`);
  }
  if (!buf.subarray(0, 4).equals(ELF_MAGIC)) {
    fail("EELF_MALFORMED_INPUT", "invalid ELF magic bytes");
  }
  if (buf[4] !== ELFCLASS64 || buf[5] !== ELFDATA2LSB || buf[6] !== EV_CURRENT) {
    fail("EELF_MALFORMED_INPUT", "expected ELF64 LE v1");
  }

  const eType = buf.readUInt16LE(16);
  const eMachine = buf.readUInt16LE(18);
  const eVersion = buf.readUInt32LE(20);
  const eEntry = buf.readBigUInt64LE(24);
  const ePhoff = buf.readBigUInt64LE(32);
  const eShoff = buf.readBigUInt64LE(40);
  const eEhsize = buf.readUInt16LE(52);
  const ePhentsize = buf.readUInt16LE(54);
  const ePhnum = buf.readUInt16LE(56);
  const eShentsize = buf.readUInt16LE(58);
  const eShnum = buf.readUInt16LE(60);
  const eShstrndx = buf.readUInt16LE(62);

  if (eType !== ET_DYN) {
    fail("EELF_MALFORMED_INPUT", `expected ET_DYN (${ET_DYN}), got e_type=${eType}`);
  }
  if (eMachine !== EM_AARCH64 && eMachine !== EM_X86_64) {
    fail("EELF_UNSUPPORTED_MACHINE", `unsupported e_machine=${eMachine}`);
  }
  if (options.expectedMachine !== undefined && eMachine !== options.expectedMachine) {
    fail(
      "EELF_UNSUPPORTED_MACHINE",
      `machine mismatch: got ${eMachine}, expected ${options.expectedMachine}`,
    );
  }
  if (eVersion !== EV_CURRENT || eEhsize !== 64 || ePhentsize !== 56 || ePhnum === 0) {
    fail("EELF_MALFORMED_INPUT", "invalid ELF64 header or missing program headers");
  }
  const phTableEnd = ePhoff + BigInt(ePhnum) * 56n;
  if (phTableEnd > BigInt(buf.length)) {
    fail("EELF_MALFORMED_INPUT", `program header table exceeds file length ${buf.length}`);
  }

  const phdrs: EmittedPhdrInfo[] = [];
  for (let i = 0; i < ePhnum; i++) {
    const base = Number(ePhoff) + i * 56;
    const ph: EmittedPhdrInfo = {
      type: buf.readUInt32LE(base),
      flags: buf.readUInt32LE(base + 4),
      offset: buf.readBigUInt64LE(base + 8),
      vaddr: buf.readBigUInt64LE(base + 16),
      paddr: buf.readBigUInt64LE(base + 24),
      filesz: buf.readBigUInt64LE(base + 32),
      memsz: buf.readBigUInt64LE(base + 40),
      align: buf.readBigUInt64LE(base + 48),
    };
    // Strict W^X check on EVERY program header (including PT_LOAD & PT_GNU_STACK)
    if ((ph.flags & PF_W) !== 0 && (ph.flags & PF_X) !== 0) {
      fail(
        "EELF_WX_VIOLATION",
        `program header #${i} (type 0x${ph.type.toString(16)}) has forbidden PF_W | PF_X flags`,
      );
    }
    if (ph.type === PT_GNU_STACK && (ph.flags & PF_X) !== 0) {
      fail("EELF_WX_VIOLATION", "PT_GNU_STACK must not be executable (PF_X forbidden)");
    }
    if (ph.type === PT_TLS && (ph.flags & PF_X) !== 0) {
      fail("EELF_WX_VIOLATION", "PT_TLS must not be executable (PF_X forbidden)");
    }
    phdrs.push(ph);
  }

  const loadSegments = phdrs.filter((p) => p.type === PT_LOAD);
  if (loadSegments.length < 3) {
    fail("EELF_INVALID_LAYOUT", `expected >= 3 W^X PT_LOAD segments (R, RX, RW), got ${loadSegments.length}`);
  }
  let hasRO = false;
  let hasRX = false;
  let hasRW = false;
  let prevEnd = -1n;
  for (let i = 0; i < loadSegments.length; i++) {
    const seg = loadSegments[i];
    if (seg.filesz > seg.memsz) {
      fail("EELF_INVALID_LAYOUT", `PT_LOAD[${i}] p_filesz > p_memsz`);
    }
    if (seg.offset + seg.filesz > BigInt(buf.length)) {
      fail("EELF_INVALID_LAYOUT", `PT_LOAD[${i}] file range exceeds image length`);
    }
    if (seg.align < 0x1000n || !isPowerOfTwo(seg.align)) {
      fail("EELF_INVALID_LAYOUT", `PT_LOAD[${i}] invalid p_align=${seg.align}`);
    }
    if (seg.offset % seg.align !== seg.vaddr % seg.align) {
      fail("EELF_INVALID_LAYOUT", `PT_LOAD[${i}] violates p_offset % p_align === p_vaddr % p_align`);
    }
    if (seg.vaddr < prevEnd) {
      fail("EELF_INVALID_LAYOUT", `PT_LOAD[${i}] overlaps or is unsorted relative to previous PT_LOAD`);
    }
    prevEnd = seg.vaddr + seg.memsz;
    if (seg.flags === PF_R) hasRO = true;
    if (seg.flags === (PF_R | PF_X)) hasRX = true;
    if (seg.flags === (PF_R | PF_W)) hasRW = true;
  }
  if (!hasRO || !hasRX || !hasRW) {
    fail("EELF_INVALID_LAYOUT", `missing required W^X PT_LOAD triad (RO=${hasRO}, RX=${hasRX}, RW=${hasRW})`);
  }

  const dynamicSegment = phdrs.find((p) => p.type === PT_DYNAMIC);
  if (!dynamicSegment || dynamicSegment.filesz === 0n || dynamicSegment.filesz % 16n !== 0n) {
    fail("EELF_MISSING_PT_DYNAMIC", "missing or malformed PT_DYNAMIC program header");
  }
  const relroSegment = phdrs.find((p) => p.type === PT_GNU_RELRO);
  if (!relroSegment || relroSegment.memsz === 0n) {
    fail("EELF_MISSING_RELRO", "missing PT_GNU_RELRO program header");
  }
  const stackSegment = phdrs.find((p) => p.type === PT_GNU_STACK) ?? null;
  const tlsSegment = phdrs.find((p) => p.type === PT_TLS) ?? null;

  // Verify PT_TLS invariants when present (or required)
  if (tlsSegment) {
    if (tlsSegment.memsz < tlsSegment.filesz) {
      fail(
        "EELF_INVALID_TLS",
        `PT_TLS violates p_memsz >= p_filesz (memsz=${tlsSegment.memsz}, filesz=${tlsSegment.filesz})`,
      );
    }
    if (tlsSegment.align < 1n || !isPowerOfTwo(tlsSegment.align)) {
      fail("EELF_INVALID_TLS", `PT_TLS invalid alignment p_align=${tlsSegment.align}`);
    }
    if (tlsSegment.offset % tlsSegment.align !== tlsSegment.vaddr % tlsSegment.align) {
      fail("EELF_INVALID_TLS", "PT_TLS violates p_offset % p_align === p_vaddr % p_align");
    }
    if (tlsSegment.filesz > 0n) {
      vaddrToFileOffset(tlsSegment.vaddr, tlsSegment.filesz, loadSegments);
    }
  } else if (options.requireTls) {
    fail("EELF_INVALID_TLS", "expected PT_TLS program header");
  }

  // Verify PT_GNU_RELRO lies inside a PF_R | PF_W PT_LOAD segment
  const relroContainer = loadSegments.find(
    (s) =>
      (s.flags & PF_W) !== 0 &&
      relroSegment.vaddr >= s.vaddr &&
      relroSegment.vaddr + relroSegment.memsz <= s.vaddr + s.memsz,
  );
  if (!relroContainer) {
    fail("EELF_MISSING_RELRO", "PT_GNU_RELRO is not contained within a writable PT_LOAD segment");
  }

  // Parse .dynamic entries
  const dynFileOff = vaddrToFileOffset(dynamicSegment.vaddr, dynamicSegment.filesz, loadSegments);
  const dynamicTags = new Map<bigint, bigint[]>();
  let sawNull = false;
  for (let off = 0; off < Number(dynamicSegment.filesz); off += 16) {
    const tag = buf.readBigInt64LE(dynFileOff + off);
    const val = buf.readBigUInt64LE(dynFileOff + off + 8);
    if (tag === DT_NULL) {
      sawNull = true;
      break;
    }
    const list = dynamicTags.get(tag) ?? [];
    list.push(val);
    dynamicTags.set(tag, list);
  }
  if (!sawNull) {
    fail("EELF_INVALID_DYNAMIC", "PT_DYNAMIC table missing DT_NULL terminator");
  }

  // Refuse DT_TEXTREL and DF_TEXTREL
  if (dynamicTags.has(DT_TEXTREL)) {
    fail("EELF_TEXTREL_FORBIDDEN", "DT_TEXTREL entry is forbidden in W^X Android Bionic ET_DYN");
  }
  const dtFlags = (dynamicTags.get(DT_FLAGS)?.[0] ?? 0n);
  if ((dtFlags & DF_TEXTREL) !== 0n) {
    fail("EELF_TEXTREL_FORBIDDEN", "DF_TEXTREL flag in DT_FLAGS is forbidden");
  }

  const singleTag = (tag: bigint, name: string): bigint => {
    const vals = dynamicTags.get(tag);
    if (!vals || vals.length !== 1) {
      fail("EELF_INVALID_DYNAMIC", `missing or duplicate ${name} in PT_DYNAMIC`);
    }
    return vals[0];
  };

  const strtabVaddr = singleTag(DT_STRTAB, "DT_STRTAB");
  const strsz = singleTag(DT_STRSZ, "DT_STRSZ");
  const symtabVaddr = singleTag(DT_SYMTAB, "DT_SYMTAB");
  const syment = singleTag(DT_SYMENT, "DT_SYMENT");
  if (syment !== 24n) {
    fail("EELF_INVALID_DYNAMIC", `DT_SYMENT must be 24, got ${syment}`);
  }

  const strtabFileOff = vaddrToFileOffset(strtabVaddr, strsz, loadSegments);
  const dynstrSlice = buf.subarray(strtabFileOff, strtabFileOff + Number(strsz));

  const sonameVals = dynamicTags.get(DT_SONAME);
  if (!sonameVals || sonameVals.length !== 1) {
    fail("EELF_MISSING_SONAME", "PT_DYNAMIC missing required DT_SONAME");
  }
  const soname = readCStr(dynstrSlice, Number(sonameVals[0]), "DT_SONAME");
  if (!soname) {
    fail("EELF_MISSING_SONAME", "DT_SONAME resolves to empty string");
  }
  if (options.expectedSoname !== undefined && soname !== options.expectedSoname) {
    fail("EELF_MISSING_SONAME", `DT_SONAME mismatch: got "${soname}", expected "${options.expectedSoname}"`);
  }

  const needed = (dynamicTags.get(DT_NEEDED) ?? []).map((off, idx) =>
    readCStr(dynstrSlice, Number(off), `DT_NEEDED[${idx}]`),
  );

  const flags1 = dynamicTags.get(DT_FLAGS_1)?.[0] ?? 0n;
  const bindNow =
    (flags1 & DF_1_NOW) !== 0n || (dtFlags & DF_BIND_NOW) !== 0n || dynamicTags.has(DT_BIND_NOW);
  const pie = (flags1 & DF_1_PIE) !== 0n;
  if (options.requirePie && !pie) {
    fail("EELF_INVALID_DYNAMIC", "expected DF_1_PIE in DT_FLAGS_1");
  }

  // Parse Section Headers (if present)
  const sections = new Map<string, EmittedSectionInfo>();
  if (eShnum > 0) {
    if (eShentsize !== 64 || eShstrndx >= eShnum || eShoff + BigInt(eShnum) * 64n > BigInt(buf.length)) {
      fail("EELF_MALFORMED_INPUT", "section header table out of bounds");
    }
    const shstrBase = Number(eShoff) + eShstrndx * 64;
    const shstrOff = Number(buf.readBigUInt64LE(shstrBase + 24));
    const shstrSize = Number(buf.readBigUInt64LE(shstrBase + 32));
    if (shstrOff + shstrSize > buf.length) {
      fail("EELF_MALFORMED_INPUT", ".shstrtab exceeds file length");
    }
    const shstrData = buf.subarray(shstrOff, shstrOff + shstrSize);
    for (let i = 0; i < eShnum; i++) {
      const base = Number(eShoff) + i * 64;
      const name = readCStr(shstrData, buf.readUInt32LE(base), `shdr[${i}]`);
      const type = buf.readUInt32LE(base + 4);
      const flags = buf.readBigUInt64LE(base + 8);
      if ((flags & SHF_WRITE) !== 0n && (flags & SHF_EXECINSTR) !== 0n) {
        fail("EELF_WX_VIOLATION", `section "${name}" has both SHF_WRITE and SHF_EXECINSTR`);
      }
      sections.set(name, {
        name,
        index: i,
        type,
        flags,
        addr: buf.readBigUInt64LE(base + 16),
        offset: buf.readBigUInt64LE(base + 24),
        size: buf.readBigUInt64LE(base + 32),
        link: buf.readUInt32LE(base + 40),
        info: buf.readUInt32LE(base + 44),
        align: buf.readBigUInt64LE(base + 48),
        entsize: buf.readBigUInt64LE(base + 56),
      });
    }
  }

  // Verify PT_GNU_RELRO covers .dynamic and .got (and .got.plt when present)
  const relroCoversRange = (start: bigint, size: bigint): boolean =>
    start >= relroSegment.vaddr && start + size <= relroSegment.vaddr + relroSegment.memsz;

  const relroCoversDynamic = relroCoversRange(dynamicSegment.vaddr, dynamicSegment.memsz);
  const gotSec = sections.get(".got");
  const gotPltSec = sections.get(".got.plt");
  const dtPltgot = dynamicTags.get(DT_PLTGOT)?.[0];
  const relroCoversGot = gotSec
    ? relroCoversRange(gotSec.addr, gotSec.size)
    : dtPltgot !== undefined
      ? relroCoversRange(dtPltgot, 8n)
      : false;
  const relroCoversGotPlt = gotPltSec ? relroCoversRange(gotPltSec.addr, gotPltSec.size) : true;

  if (!relroCoversDynamic) {
    fail("EELF_MISSING_RELRO", "PT_GNU_RELRO does not cover PT_DYNAMIC");
  }
  if (!relroCoversGot) {
    fail("EELF_MISSING_RELRO", "PT_GNU_RELRO does not cover .got");
  }
  if (gotPltSec && bindNow && !relroCoversGotPlt) {
    fail("EELF_MISSING_RELRO", "PT_GNU_RELRO does not cover .got.plt under BIND_NOW");
  }

  // Determine dynamic symbol count via DT_HASH / .dynsym
  const dtHash = dynamicTags.get(DT_HASH)?.[0];
  const dtGnuHash = dynamicTags.get(DT_GNU_HASH)?.[0];
  if (dtHash === undefined && dtGnuHash === undefined) {
    fail("EELF_INVALID_HASH", "PT_DYNAMIC must contain DT_HASH and/or DT_GNU_HASH");
  }

  let nsyms = 0;
  let sysvHashOff = -1;
  if (dtHash !== undefined) {
    sysvHashOff = vaddrToFileOffset(dtHash, 8n, loadSegments);
    const nbucket = buf.readUInt32LE(sysvHashOff);
    const nchain = buf.readUInt32LE(sysvHashOff + 4);
    if (nbucket === 0 || nchain === 0) {
      fail("EELF_INVALID_HASH", `invalid SysV DT_HASH header nbucket=${nbucket} nchain=${nchain}`);
    }
    vaddrToFileOffset(dtHash, BigInt(8 + 4 * nbucket + 4 * nchain), loadSegments);
    nsyms = nchain;
  } else {
    const dynsymSec = sections.get(".dynsym");
    if (!dynsymSec || dynsymSec.size % 24n !== 0n) {
      fail("EELF_INVALID_DYNAMIC", "cannot determine .dynsym count without DT_HASH or .dynsym section");
    }
    nsyms = Number(dynsymSec.size / 24n);
  }

  const symtabFileOff = vaddrToFileOffset(symtabVaddr, BigInt(nsyms * 24), loadSegments);
  const dynsym: DynamicSymbolRecord[] = [];
  for (let i = 0; i < nsyms; i++) {
    const off = symtabFileOff + i * 24;
    const stName = buf.readUInt32LE(off);
    const stInfo = buf[off + 4];
    const stOther = buf[off + 5];
    const stShndx = buf.readUInt16LE(off + 6);
    const stValue = buf.readBigUInt64LE(off + 8);
    const stSize = buf.readBigUInt64LE(off + 16);
    const name = i === 0 && stName === 0 ? "" : readCStr(dynstrSlice, stName, `dynsym[${i}]`);
    dynsym.push({
      index: i,
      name,
      bind: stInfo >>> 4,
      type: stInfo & 0xf,
      other: stOther,
      shndx: stShndx,
      value: stValue,
      size: stSize,
    });
  }

  const exportedSymbols = dynsym.filter((s) => s.index > 0 && s.shndx !== SHN_UNDEF);
  const importedSymbols = dynsym.filter((s) => s.index > 0 && s.shndx === SHN_UNDEF);

  // Independently verify SysV DT_HASH lookup for every exported symbol
  if (dtHash !== undefined) {
    const nbucket = buf.readUInt32LE(sysvHashOff);
    const nchain = buf.readUInt32LE(sysvHashOff + 4);
    const lookupSysv = (name: string): DynamicSymbolRecord | null => {
      const b = sysvHash(name) % nbucket;
      let idx = buf.readUInt32LE(sysvHashOff + 8 + b * 4);
      let steps = 0;
      while (idx !== 0) {
        if (idx >= nchain || ++steps > nchain) {
          fail("EELF_INVALID_HASH", `corrupt SysV hash chain for "${name}"`);
        }
        if (dynsym[idx].name === name) return dynsym[idx];
        idx = buf.readUInt32LE(sysvHashOff + 8 + nbucket * 4 + idx * 4);
      }
      return null;
    };
    for (const exp of exportedSymbols) {
      const hit = lookupSysv(exp.name);
      if (!hit || hit.index !== exp.index) {
        fail("EELF_INVALID_HASH", `SysV DT_HASH failed to resolve exported symbol "${exp.name}"`);
      }
    }
    if (lookupSysv("__amu_nonexistent_sentinel__") !== null) {
      fail("EELF_INVALID_HASH", "SysV DT_HASH falsely resolved nonexistent sentinel");
    }
  }

  // Independently verify DT_GNU_HASH lookup for every exported symbol
  if (dtGnuHash !== undefined) {
    const ghOff = vaddrToFileOffset(dtGnuHash, 16n, loadSegments);
    const nbuckets = buf.readUInt32LE(ghOff);
    const symoffset = buf.readUInt32LE(ghOff + 4);
    const bloomSize = buf.readUInt32LE(ghOff + 8);
    const bloomShift = buf.readUInt32LE(ghOff + 12);
    if (nbuckets === 0 || bloomSize === 0 || symoffset > nsyms) {
      fail("EELF_INVALID_HASH", "malformed DT_GNU_HASH header");
    }
    const bloomOff = ghOff + 16;
    const bucketsOff = bloomOff + bloomSize * 8;
    const chainsOff = bucketsOff + nbuckets * 4;
    const chainCount = nsyms - symoffset;
    vaddrToFileOffset(dtGnuHash, BigInt(16 + bloomSize * 8 + nbuckets * 4 + chainCount * 4), loadSegments);

    const lookupGnu = (name: string): DynamicSymbolRecord | null => {
      const h = gnuHash(name);
      const word = buf.readBigUInt64LE(bloomOff + (Math.floor(h / 64) % bloomSize) * 8);
      const mask = (1n << BigInt(h & 63)) | (1n << BigInt((h >>> bloomShift) & 63));
      if ((word & mask) !== mask) return null;
      let idx = buf.readUInt32LE(bucketsOff + (h % nbuckets) * 4);
      if (idx === 0) return null;
      for (;;) {
        if (idx < symoffset || idx >= nsyms) {
          fail("EELF_INVALID_HASH", `DT_GNU_HASH chain index ${idx} out of range`);
        }
        const chainHash = buf.readUInt32LE(chainsOff + (idx - symoffset) * 4);
        if ((chainHash | 1) === (h | 1) && dynsym[idx].name === name) {
          return dynsym[idx];
        }
        if ((chainHash & 1) !== 0) return null;
        idx++;
      }
    };
    for (const exp of exportedSymbols) {
      const hit = lookupGnu(exp.name);
      if (!hit || hit.index !== exp.index) {
        fail("EELF_INVALID_HASH", `DT_GNU_HASH failed to resolve exported symbol "${exp.name}"`);
      }
    }
    if (lookupGnu("__amu_nonexistent_sentinel__") !== null) {
      fail("EELF_INVALID_HASH", "DT_GNU_HASH falsely resolved nonexistent sentinel");
    }
  }

  // Parse and validate .rela.dyn & .rela.plt (ensuring zero relocations target PF_X segments!)
  const assertWritableTarget = (rOffset: bigint, label: string): void => {
    const seg = loadSegments.find((s) => rOffset >= s.vaddr && rOffset < s.vaddr + s.memsz);
    if (!seg) {
      fail("EELF_INVALID_LAYOUT", `${label}: r_offset 0x${rOffset.toString(16)} outside PT_LOAD`);
    }
    if ((seg.flags & PF_X) !== 0 || (seg.flags & PF_W) === 0) {
      fail(
        "EELF_TEXTREL_FORBIDDEN",
        `${label}: r_offset 0x${rOffset.toString(16)} targets non-writable/executable segment (flags=${seg.flags})`,
      );
    }
    if (rOffset + 8n > seg.vaddr + seg.memsz) {
      fail("EELF_INVALID_LAYOUT", `${label}: 8-byte slot at 0x${rOffset.toString(16)} overflows PT_LOAD`);
    }
  };

  const allowedDynTypes =
    eMachine === EM_AARCH64
      ? new Set([
          R_AARCH64_RELATIVE,
          R_AARCH64_GLOB_DAT,
          R_AARCH64_ABS64,
          R_AARCH64_TLS_DTPMOD,
          R_AARCH64_TLS_DTPREL,
          R_AARCH64_TLS_TPREL,
        ])
      : new Set([
          R_X86_64_RELATIVE,
          R_X86_64_GLOB_DAT,
          R_X86_64_64,
          R_X86_64_DTPMOD64,
          R_X86_64_DTPOFF64,
          R_X86_64_TPOFF64,
        ]);
  const expectedRelativeType = eMachine === EM_AARCH64 ? R_AARCH64_RELATIVE : R_X86_64_RELATIVE;
  const expectedJumpSlotType = eMachine === EM_AARCH64 ? R_AARCH64_JUMP_SLOT : R_X86_64_JUMP_SLOT;
  const expectedTlsTprelType = eMachine === EM_AARCH64 ? R_AARCH64_TLS_TPREL : R_X86_64_TPOFF64;
  const expectedTlsDtpmodType = eMachine === EM_AARCH64 ? R_AARCH64_TLS_DTPMOD : R_X86_64_DTPMOD64;
  const expectedTlsDtprelType = eMachine === EM_AARCH64 ? R_AARCH64_TLS_DTPREL : R_X86_64_DTPOFF64;

  const relaDyn: DynamicRelaRecord[] = [];
  if (dynamicTags.has(DT_RELA)) {
    const relaVaddr = singleTag(DT_RELA, "DT_RELA");
    const relaSz = singleTag(DT_RELASZ, "DT_RELASZ");
    const relaEnt = singleTag(DT_RELAENT, "DT_RELAENT");
    if (relaEnt !== 24n || relaSz % 24n !== 0n) {
      fail("EELF_INVALID_DYNAMIC", `invalid DT_RELASZ=${relaSz} or DT_RELAENT=${relaEnt}`);
    }
    const off0 = vaddrToFileOffset(relaVaddr, relaSz, loadSegments);
    const count = Number(relaSz / 24n);
    for (let i = 0; i < count; i++) {
      const rOffset = buf.readBigUInt64LE(off0 + i * 24);
      const rInfo = buf.readBigUInt64LE(off0 + i * 24 + 8);
      const rAddend = buf.readBigInt64LE(off0 + i * 24 + 16);
      const symIndex = Number(rInfo >> 32n);
      const type = Number(rInfo & 0xffffffffn);
      if (!allowedDynTypes.has(type)) {
        fail("EELF_UNSUPPORTED_RELOC", `.rela.dyn[${i}] invalid dynamic relocation type ${type}`);
      }
      if (symIndex >= nsyms) {
        fail("EELF_INVALID_DYNAMIC", `.rela.dyn[${i}] symIndex ${symIndex} >= ${nsyms}`);
      }
      assertWritableTarget(rOffset, `.rela.dyn[${i}]`);
      if (type === expectedRelativeType) {
        if (symIndex !== 0) {
          fail("EELF_INVALID_DYNAMIC", `.rela.dyn[${i}] RELATIVE relocation must have symIndex 0`);
        }
        const targetSeg = loadSegments.find((s) => rAddend >= s.vaddr && rAddend < s.vaddr + s.memsz);
        if (!targetSeg) {
          fail("EELF_INVALID_LAYOUT", `.rela.dyn[${i}] RELATIVE addend 0x${rAddend.toString(16)} outside PT_LOAD`);
        }
      } else if (type === expectedTlsTprelType) {
        if (symIndex === 0 && !tlsSegment) {
          fail("EELF_INVALID_TLS", `.rela.dyn[${i}] module-local TLS TPREL relocation requires PT_TLS`);
        }
        if (symIndex === 0 && tlsSegment && (rAddend < 0n || rAddend >= tlsSegment.memsz)) {
          fail("EELF_INVALID_TLS", `.rela.dyn[${i}] TLS addend ${rAddend} outside PT_TLS memsz ${tlsSegment.memsz}`);
        }
      } else if (type === expectedTlsDtpmodType || type === expectedTlsDtprelType) {
        const symRec = dynsym[symIndex];
        if (symIndex === 0 || symRec.shndx !== SHN_UNDEF) {
          if (!tlsSegment) {
            fail("EELF_INVALID_TLS", `.rela.dyn[${i}] local GD TLS relocation requires PT_TLS`);
          }
          if (symIndex !== 0 && symRec.type !== STT_TLS) {
            fail(
              "EELF_INVALID_TLS",
              `.rela.dyn[${i}] GD TLS symbol "${symRec.name}" must be STT_TLS (got type ${symRec.type})`,
            );
          }
        }
      }
      relaDyn.push({
        offset: rOffset,
        symIndex,
        symName: dynsym[symIndex].name,
        type,
        addend: rAddend,
      });
    }
    const dtRelacount = dynamicTags.get(DT_RELACOUNT)?.[0];
    if (dtRelacount !== undefined) {
      let leadingRel = 0n;
      for (const r of relaDyn) {
        if (r.type === expectedRelativeType) leadingRel++;
        else break;
      }
      if (leadingRel !== dtRelacount) {
        fail(
          "EELF_INVALID_DYNAMIC",
          `DT_RELACOUNT=${dtRelacount} does not match leading RELATIVE count ${leadingRel}`,
        );
      }
    }
  }

  const relaPlt: DynamicRelaRecord[] = [];
  if (dynamicTags.has(DT_JMPREL)) {
    const jmpVaddr = singleTag(DT_JMPREL, "DT_JMPREL");
    const pltRelSz = singleTag(DT_PLTRELSZ, "DT_PLTRELSZ");
    const pltRel = singleTag(DT_PLTREL, "DT_PLTREL");
    if (pltRel !== DT_RELA || pltRelSz % 24n !== 0n) {
      fail("EELF_INVALID_DYNAMIC", `invalid DT_PLTREL=${pltRel} or DT_PLTRELSZ=${pltRelSz}`);
    }
    const off0 = vaddrToFileOffset(jmpVaddr, pltRelSz, loadSegments);
    const count = Number(pltRelSz / 24n);
    for (let i = 0; i < count; i++) {
      const rOffset = buf.readBigUInt64LE(off0 + i * 24);
      const rInfo = buf.readBigUInt64LE(off0 + i * 24 + 8);
      const rAddend = buf.readBigInt64LE(off0 + i * 24 + 16);
      const symIndex = Number(rInfo >> 32n);
      const type = Number(rInfo & 0xffffffffn);
      if (type !== expectedJumpSlotType) {
        fail("EELF_UNSUPPORTED_RELOC", `.rela.plt[${i}] expected JUMP_SLOT (${expectedJumpSlotType}), got ${type}`);
      }
      if (symIndex === 0 || symIndex >= nsyms) {
        fail("EELF_INVALID_DYNAMIC", `.rela.plt[${i}] invalid symIndex ${symIndex}`);
      }
      assertWritableTarget(rOffset, `.rela.plt[${i}]`);
      relaPlt.push({
        offset: rOffset,
        symIndex,
        symName: dynsym[symIndex].name,
        type,
        addend: rAddend,
      });
    }
  } else if (options.requirePlt) {
    fail("EELF_INVALID_DYNAMIC", "expected DT_JMPREL / .rela.plt entries");
  }

  // --- Verify ELF Symbol Versioning (DT_VERSYM / DT_VERDEF / DT_VERNEED) ---
  let versioning: VerifiedVersioningInfo | null = null;
  const hasAnyVerTag =
    dynamicTags.has(DT_VERSYM) || dynamicTags.has(DT_VERDEF) || dynamicTags.has(DT_VERNEED);
  if (hasAnyVerTag) {
    const versymVaddr = singleTag(DT_VERSYM, "DT_VERSYM");
    const versymOff = vaddrToFileOffset(versymVaddr, BigInt(nsyms * 2), loadSegments);
    const verdefs: VerifiedVersionDef[] = [];
    const verNameByIndex = new Map<number, string>();

    if (dynamicTags.has(DT_VERDEF)) {
      const verdefVaddr = singleTag(DT_VERDEF, "DT_VERDEF");
      const verdefNum = Number(singleTag(DT_VERDEFNUM, "DT_VERDEFNUM"));
      if (verdefNum <= 0) {
        fail("EELF_INVALID_VERSIONING", `DT_VERDEFNUM must be > 0 (got ${verdefNum})`);
      }
      let curVaddr = verdefVaddr;
      for (let i = 0; i < verdefNum; i++) {
        const off = vaddrToFileOffset(curVaddr, 20n, loadSegments);
        const vdVersion = buf.readUInt16LE(off);
        const vdFlags = buf.readUInt16LE(off + 2);
        const vdNdx = buf.readUInt16LE(off + 4);
        const vdCnt = buf.readUInt16LE(off + 6);
        const vdHash = buf.readUInt32LE(off + 8);
        const vdAux = buf.readUInt32LE(off + 12);
        const vdNext = buf.readUInt32LE(off + 16);
        if (vdVersion !== VER_DEF_CURRENT || vdCnt === 0 || vdAux < 20) {
          fail("EELF_INVALID_VERSIONING", `malformed Elf64_Verdef[${i}] (ver=${vdVersion}, cnt=${vdCnt}, aux=${vdAux})`);
        }
        let auxVaddr = curVaddr + BigInt(vdAux);
        const names: string[] = [];
        for (let j = 0; j < vdCnt; j++) {
          const auxOff = vaddrToFileOffset(auxVaddr, 8n, loadSegments);
          const vdaName = buf.readUInt32LE(auxOff);
          const vdaNext = buf.readUInt32LE(auxOff + 4);
          names.push(readCStr(dynstrSlice, vdaName, `verdef[${i}].aux[${j}]`));
          if (j + 1 < vdCnt) {
            if (vdaNext === 0) {
              fail("EELF_INVALID_VERSIONING", `verdef[${i}].aux[${j}] truncated vda_next=0`);
            }
            auxVaddr += BigInt(vdaNext);
          }
        }
        const primaryName = names[0];
        if (sysvHash(primaryName) !== vdHash) {
          fail(
            "EELF_INVALID_VERSIONING",
            `verdef[${i}] ("${primaryName}") hash mismatch: got 0x${vdHash.toString(16)}, expected 0x${sysvHash(primaryName).toString(16)}`,
          );
        }
        verdefs.push({
          index: vdNdx,
          flags: vdFlags,
          name: primaryName,
          hash: vdHash,
          parents: names.slice(1),
        });
        verNameByIndex.set(vdNdx, primaryName);
        if (i + 1 < verdefNum) {
          if (vdNext === 0) {
            fail("EELF_INVALID_VERSIONING", `verdef[${i}] truncated vd_next=0 before DT_VERDEFNUM=${verdefNum}`);
          }
          curVaddr += BigInt(vdNext);
        }
      }
    }

    const verneeds: VerifiedVersionNeed[] = [];
    if (dynamicTags.has(DT_VERNEED)) {
      const verneedVaddr = singleTag(DT_VERNEED, "DT_VERNEED");
      const verneedNum = Number(singleTag(DT_VERNEEDNUM, "DT_VERNEEDNUM"));
      if (verneedNum <= 0) {
        fail("EELF_INVALID_VERSIONING", `DT_VERNEEDNUM must be > 0 (got ${verneedNum})`);
      }
      let curVaddr = verneedVaddr;
      for (let i = 0; i < verneedNum; i++) {
        const off = vaddrToFileOffset(curVaddr, 16n, loadSegments);
        const vnVersion = buf.readUInt16LE(off);
        const vnCnt = buf.readUInt16LE(off + 2);
        const vnFile = buf.readUInt32LE(off + 4);
        const vnAux = buf.readUInt32LE(off + 8);
        const vnNext = buf.readUInt32LE(off + 12);
        if (vnVersion !== VER_NEED_CURRENT || vnCnt === 0 || vnAux < 16) {
          fail("EELF_INVALID_VERSIONING", `malformed Elf64_Verneed[${i}]`);
        }
        const libName = readCStr(dynstrSlice, vnFile, `verneed[${i}].vn_file`);
        if (!libName || !needed.includes(libName)) {
          fail("EELF_INVALID_VERSIONING", `verneed[${i}] library "${libName}" missing from DT_NEEDED`);
        }
        const entries: { readonly index: number; readonly name: string; readonly hash: number }[] = [];
        let auxVaddr = curVaddr + BigInt(vnAux);
        for (let j = 0; j < vnCnt; j++) {
          const auxOff = vaddrToFileOffset(auxVaddr, 16n, loadSegments);
          const vnaHash = buf.readUInt32LE(auxOff);
          const vnaOther = buf.readUInt16LE(auxOff + 6);
          const vnaName = buf.readUInt32LE(auxOff + 8);
          const vnaNext = buf.readUInt32LE(auxOff + 12);
          const name = readCStr(dynstrSlice, vnaName, `verneed[${i}].aux[${j}]`);
          if (sysvHash(name) !== vnaHash) {
            fail("EELF_INVALID_VERSIONING", `verneed[${i}] ("${name}") hash mismatch`);
          }
          entries.push({ index: vnaOther & 0x7fff, name, hash: vnaHash });
          verNameByIndex.set(vnaOther & 0x7fff, name);
          if (j + 1 < vnCnt) {
            if (vnaNext === 0) fail("EELF_INVALID_VERSIONING", `verneed[${i}].aux[${j}] truncated vna_next=0`);
            auxVaddr += BigInt(vnaNext);
          }
        }
        verneeds.push({ library: libName, entries });
        if (i + 1 < verneedNum) {
          if (vnNext === 0) fail("EELF_INVALID_VERSIONING", `verneed[${i}] truncated vn_next=0`);
          curVaddr += BigInt(vnNext);
        }
      }
    }

    const symbolVersions = new Map<string, { readonly index: number; readonly versionName: string | null }>();
    for (let i = 1; i < nsyms; i++) {
      const rawIdx = buf.readUInt16LE(versymOff + i * 2) & 0x7fff;
      if (rawIdx > 1 && !verNameByIndex.has(rawIdx)) {
        fail(
          "EELF_INVALID_VERSIONING",
          `.gnu.version[${i}] ("${dynsym[i].name}") references unknown version index ${rawIdx}`,
        );
      }
      symbolVersions.set(dynsym[i].name, {
        index: rawIdx,
        versionName: rawIdx <= 1 ? null : (verNameByIndex.get(rawIdx) ?? null),
      });
    }
    versioning = { symbolVersions, verdefs, verneeds };
  } else if (options.requireVersioning) {
    fail("EELF_INVALID_VERSIONING", "expected DT_VERSYM / DT_VERDEF symbol versioning");
  }

  // --- Verify .eh_frame (CIE + FDE unwind frames) ---
  let ehFrame: VerifiedEhFrameInfo | null = null;
  const ehFrameSec = sections.get(".eh_frame");
  if (ehFrameSec) {
    if (ehFrameSec.size < 8n || ehFrameSec.offset + ehFrameSec.size > BigInt(buf.length)) {
      fail("EELF_INVALID_UNWIND_DWARF", ".eh_frame section out of bounds or truncated");
    }
    const secStart = Number(ehFrameSec.offset);
    const secEnd = secStart + Number(ehFrameSec.size);
    let pos = secStart;
    let cieCount = 0;
    let fdeCount = 0;
    const cieOffsets = new Set<number>();
    const fdeRanges: { readonly pcBegin: bigint; readonly pcEnd: bigint }[] = [];
    const rxSeg = loadSegments.find((s) => (s.flags & PF_X) !== 0)!;
    let sawTerminator = false;
    while (pos + 4 <= secEnd) {
      const len = buf.readUInt32LE(pos);
      if (len === 0) {
        sawTerminator = true;
        break;
      }
      if (pos + 4 + len > secEnd || len < 8) {
        fail("EELF_INVALID_UNWIND_DWARF", `.eh_frame record at +0x${(pos - secStart).toString(16)} length ${len} out of bounds`);
      }
      const id = buf.readUInt32LE(pos + 4);
      if (id === 0) {
        // CIE
        const ver = buf[pos + 8];
        if (ver !== 1 && ver !== 3) {
          fail("EELF_INVALID_UNWIND_DWARF", `.eh_frame CIE version ${ver} unsupported`);
        }
        cieOffsets.add(pos - secStart);
        cieCount++;
      } else {
        // FDE
        const cieRelOff = pos - secStart + 4 - id;
        if (!cieOffsets.has(cieRelOff)) {
          fail("EELF_INVALID_UNWIND_DWARF", `.eh_frame FDE CIE_pointer ${id} does not reference a prior CIE`);
        }
        const pcRel = buf.readInt32LE(pos + 8);
        const pcRange = buf.readUInt32LE(pos + 12);
        const pcBeginFieldVaddr = ehFrameSec.addr + BigInt(pos - secStart + 8);
        const pcBegin = pcBeginFieldVaddr + BigInt(pcRel);
        const pcEnd = pcBegin + BigInt(pcRange);
        if (pcRange === 0 || pcBegin < rxSeg.vaddr || pcEnd > rxSeg.vaddr + rxSeg.memsz) {
          fail(
            "EELF_INVALID_UNWIND_DWARF",
            `.eh_frame FDE range [0x${pcBegin.toString(16)}, 0x${pcEnd.toString(16)}) outside executable PT_LOAD`,
          );
        }
        fdeRanges.push({ pcBegin, pcEnd });
        fdeCount++;
      }
      pos += 4 + len;
    }
    if (!sawTerminator || cieCount === 0 || fdeCount === 0) {
      fail(
        "EELF_INVALID_UNWIND_DWARF",
        `.eh_frame incomplete (cieCount=${cieCount}, fdeCount=${fdeCount}, terminator=${sawTerminator})`,
      );
    }
    ehFrame = { cieCount, fdeCount, fdeRanges };
  } else if (options.requireEhFrame) {
    fail("EELF_INVALID_UNWIND_DWARF", "expected .eh_frame section");
  }

  // --- Verify DWARF v4 (.debug_abbrev + .debug_info) ---
  let dwarf: VerifiedDwarfInfo | null = null;
  const debugInfoSec = sections.get(".debug_info");
  const debugAbbrevSec = sections.get(".debug_abbrev");
  if (debugInfoSec || debugAbbrevSec) {
    if (!debugInfoSec || !debugAbbrevSec) {
      fail("EELF_INVALID_UNWIND_DWARF", "both .debug_info and .debug_abbrev must be present together");
    }
    if (
      debugInfoSec.offset + debugInfoSec.size > BigInt(buf.length) ||
      debugAbbrevSec.offset + debugAbbrevSec.size > BigInt(buf.length)
    ) {
      fail("EELF_INVALID_UNWIND_DWARF", "DWARF debug section exceeds file bounds");
    }
    const infoSlice = buf.subarray(
      Number(debugInfoSec.offset),
      Number(debugInfoSec.offset + debugInfoSec.size),
    );
    const abbrevSlice = buf.subarray(
      Number(debugAbbrevSec.offset),
      Number(debugAbbrevSec.offset + debugAbbrevSec.size),
    );
    if (infoSlice.length < 11) {
      fail("EELF_INVALID_UNWIND_DWARF", ".debug_info truncated (< 11 bytes)");
    }
    const unitLen = infoSlice.readUInt32LE(0);
    if (4 + unitLen > infoSlice.length) {
      fail("EELF_INVALID_UNWIND_DWARF", `.debug_info unit_length ${unitLen} exceeds section size ${infoSlice.length}`);
    }
    const dwarfVer = infoSlice.readUInt16LE(4);
    const abbrevOff = infoSlice.readUInt32LE(6);
    const addrSize = infoSlice[10];
    if (dwarfVer !== 4 || addrSize !== 8 || abbrevOff >= abbrevSlice.length) {
      fail(
        "EELF_INVALID_UNWIND_DWARF",
        `invalid DWARF CU header (ver=${dwarfVer}, addrSize=${addrSize}, abbrevOff=${abbrevOff})`,
      );
    }

    // Parse abbrev table at abbrevOff
    interface AbbrevDecl {
      readonly tag: number;
      readonly hasChildren: boolean;
      readonly attrs: readonly { readonly attr: number; readonly form: number }[];
    }
    const abbrevs = new Map<number, AbbrevDecl>();
    let ap = abbrevOff;
    while (ap < abbrevSlice.length) {
      const code = readUleb128(abbrevSlice, ap, ".debug_abbrev code");
      ap = code.next;
      if (code.value === 0) break;
      const tag = readUleb128(abbrevSlice, ap, ".debug_abbrev tag");
      ap = tag.next;
      if (ap >= abbrevSlice.length) fail("EELF_INVALID_UNWIND_DWARF", ".debug_abbrev truncated has_children");
      const hasChildren = abbrevSlice[ap++] !== 0;
      const attrs: { readonly attr: number; readonly form: number }[] = [];
      for (;;) {
        const at = readUleb128(abbrevSlice, ap, ".debug_abbrev attr");
        ap = at.next;
        const fm = readUleb128(abbrevSlice, ap, ".debug_abbrev form");
        ap = fm.next;
        if (at.value === 0 && fm.value === 0) break;
        attrs.push({ attr: at.value, form: fm.value });
      }
      abbrevs.set(code.value, { tag: tag.value, hasChildren, attrs });
    }

    // Walk DIEs in .debug_info
    let dp = 11;
    const cuEnd = 4 + unitLen;
    let producer = "";
    let compileUnitName = "";
    const subprograms: { readonly name: string; readonly lowPc: bigint; readonly highPc: bigint }[] = [];
    const variables: string[] = [];

    while (dp < cuEnd) {
      const abbrevCode = readUleb128(infoSlice, dp, ".debug_info DIE code");
      dp = abbrevCode.next;
      if (abbrevCode.value === 0) continue;
      const decl = abbrevs.get(abbrevCode.value);
      if (!decl) {
        fail("EELF_INVALID_UNWIND_DWARF", `.debug_info references unknown abbrev code ${abbrevCode.value}`);
      }
      let dieName = "";
      let dieLowPc = 0n;
      let dieHighPcOff = 0n;
      for (const { attr, form } of decl.attrs) {
        if (form === 0x08) {
          // DW_FORM_string
          const s = readCStr(infoSlice, dp, ".debug_info DW_FORM_string");
          dp += Buffer.byteLength(s, "utf8") + 1;
          if (attr === 0x25) producer = s;
          if (attr === 0x03) dieName = s;
        } else if (form === 0x05) {
          // DW_FORM_data2
          if (dp + 2 > cuEnd) fail("EELF_INVALID_UNWIND_DWARF", ".debug_info truncated DW_FORM_data2");
          dp += 2;
        } else if (form === 0x06) {
          // DW_FORM_data4
          if (dp + 4 > cuEnd) fail("EELF_INVALID_UNWIND_DWARF", ".debug_info truncated DW_FORM_data4");
          const v = BigInt(infoSlice.readUInt32LE(dp));
          dp += 4;
          if (attr === 0x12) dieHighPcOff = v;
        } else if (form === 0x01) {
          // DW_FORM_addr (8 bytes)
          if (dp + 8 > cuEnd) fail("EELF_INVALID_UNWIND_DWARF", ".debug_info truncated DW_FORM_addr");
          const v = infoSlice.readBigUInt64LE(dp);
          dp += 8;
          if (attr === 0x11) dieLowPc = v;
        } else if (form === 0x19) {
          // DW_FORM_flag_present (0 bytes)
        } else {
          fail("EELF_INVALID_UNWIND_DWARF", `unsupported DWARF form 0x${form.toString(16)}`);
        }
      }
      if (decl.tag === 0x11) {
        compileUnitName = dieName;
      } else if (decl.tag === 0x2e) {
        subprograms.push({ name: dieName, lowPc: dieLowPc, highPc: dieLowPc + dieHighPcOff });
      } else if (decl.tag === 0x34) {
        variables.push(dieName);
      }
    }

    if (!producer || !compileUnitName) {
      fail("EELF_INVALID_UNWIND_DWARF", ".debug_info missing DW_TAG_compile_unit producer/name");
    }
    dwarf = {
      version: dwarfVer,
      addressSize: addrSize,
      producer,
      compileUnitName,
      subprograms,
      variables,
    };
  } else if (options.requireDwarf) {
    fail("EELF_INVALID_UNWIND_DWARF", "expected DWARF v4 .debug_info and .debug_abbrev sections");
  }

  return {
    valid: true,
    machine: eMachine,
    type: eType,
    entry: eEntry,
    soname,
    needed,
    pie,
    bindNow,
    pageSize: loadSegments[0].align,
    loadSegments,
    dynamicSegment,
    relroSegment,
    stackSegment,
    tlsSegment,
    dynamicTags,
    sections,
    dynsym,
    exportedSymbols,
    importedSymbols,
    relaDyn,
    relaPlt,
    hasSysvHash: dtHash !== undefined,
    hasGnuHash: dtGnuHash !== undefined,
    relroCoversDynamic,
    relroCoversGot,
    relroCoversGotPlt,
    versioning,
    ehFrame,
    dwarf,
    wxViolations: 0,
    textRelocations: 0,
  };
}

// --- Attach DWARF v4 + .eh_frame to ELF64 ET_REL (.o) ---

export function attachDwarfAndEhFrameToEtRel(
  objectBytes: Uint8Array,
  options: DwarfDebugOptions = {},
): Buffer {
  const parsed = parseElf64EtRel(objectBytes);
  const textSec = parsed.sectionsByName.get(".text");
  if (!textSec) {
    fail("EELF_MALFORMED_INPUT", "ET_REL missing .text section");
  }

  const funcSyms = parsed.symbols
    .filter((s) => s.index > 0 && s.type === STT_FUNC && s.shndx === textSec.index)
    .sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));

  const spans: FunctionUnwindSpan[] =
    funcSyms.length > 0
      ? funcSyms.map((f, idx) => {
          const next = idx + 1 < funcSyms.length ? funcSyms[idx + 1].value : textSec.size;
          const inferred = next > f.value ? next - f.value : 1n;
          const size = f.size > 0n && f.value + f.size <= textSec.size ? f.size : inferred;
          return { name: f.name, startVaddr: f.value, size };
        })
      : [{ name: ".text", startVaddr: 0n, size: textSec.size > 0n ? textSec.size : 1n }];

  const varNames = parsed.symbols
    .filter((s) => s.index > 0 && (s.type === STT_OBJECT || s.type === STT_TLS) && (s.bind === STB_GLOBAL || s.bind === STB_WEAK))
    .map((s) => s.name);

  const ehFrameBuf = buildEhFrameBuffer(parsed.machine, 0n, spans);
  const { debugAbbrev, debugInfo } = buildDwarfV4Sections({
    producer: options.producer ?? "Amu Native Compiler (Kotoba-Lisp)",
    compileUnitName: options.sourceFile ?? "amu-module.kotoba",
    textStart: 0n,
    textSize: textSec.size,
    functions: spans,
    variables: varNames,
  });

  // Rebuild ET_REL preserving all original sections + appending .eh_frame, .debug_abbrev, .debug_info
  const shstr = new StringTableBuilder();
  interface OutSec {
    name: string;
    type: number;
    flags: bigint;
    addr: bigint;
    size: bigint;
    link: number;
    info: number;
    align: bigint;
    entsize: bigint;
    data: Buffer;
  }

  const shstrIdxOrig = Buffer.from(objectBytes).readUInt16LE(62);
  const outSecs: OutSec[] = [];
  for (const s of parsed.sections) {
    if (s.index === shstrIdxOrig) continue;
    outSecs.push({
      name: s.name,
      type: s.type,
      flags: s.flags,
      addr: s.addr,
      size: s.size,
      link: s.link,
      info: s.info,
      align: s.align,
      entsize: s.entsize,
      data: s.data,
    });
  }

  // Note: because we remove original .shstrtab (usually last), remap any link/info indices > shstrIdxOrig
  const remapIdx = (idx: number): number => {
    if (idx === 0) return 0;
    return idx > shstrIdxOrig ? idx - 1 : idx;
  };
  for (const s of outSecs) {
    s.link = remapIdx(s.link);
    if (s.type === SHT_RELA) s.info = remapIdx(s.info);
  }

  outSecs.push({
    name: ".eh_frame",
    type: SHT_PROGBITS,
    flags: SHF_ALLOC,
    addr: 0n,
    size: BigInt(ehFrameBuf.length),
    link: 0,
    info: 0,
    align: 8n,
    entsize: 0n,
    data: ehFrameBuf,
  });
  outSecs.push({
    name: ".debug_abbrev",
    type: SHT_PROGBITS,
    flags: 0n,
    addr: 0n,
    size: BigInt(debugAbbrev.length),
    link: 0,
    info: 0,
    align: 1n,
    entsize: 0n,
    data: debugAbbrev,
  });
  outSecs.push({
    name: ".debug_info",
    type: SHT_PROGBITS,
    flags: 0n,
    addr: 0n,
    size: BigInt(debugInfo.length),
    link: 0,
    info: 0,
    align: 1n,
    entsize: 0n,
    data: debugInfo,
  });

  for (const s of outSecs) {
    if (s.name) shstr.add(s.name);
  }
  shstr.add(".shstrtab");
  const shstrBuf = shstr.toBuffer();
  const newShstrIdx = outSecs.length;
  outSecs.push({
    name: ".shstrtab",
    type: SHT_STRTAB,
    flags: 0n,
    addr: 0n,
    size: BigInt(shstrBuf.length),
    link: 0,
    info: 0,
    align: 1n,
    entsize: 0n,
    data: shstrBuf,
  });

  let cursor = 64n;
  const offsets: bigint[] = [];
  for (const s of outSecs) {
    if (s.type === SHT_NULL || s.type === SHT_NOBITS) {
      offsets.push(0n);
      continue;
    }
    const a = s.align > 1n ? s.align : 1n;
    cursor = alignUp(cursor, a);
    offsets.push(cursor);
    cursor += BigInt(s.data.length);
  }
  const shoff = alignUp(cursor, 8n);
  const out = Buffer.alloc(Number(shoff) + outSecs.length * 64);

  ELF_MAGIC.copy(out, 0);
  out[4] = ELFCLASS64;
  out[5] = ELFDATA2LSB;
  out[6] = EV_CURRENT;
  out.writeUInt16LE(ET_REL, 16);
  out.writeUInt16LE(parsed.machine, 18);
  out.writeUInt32LE(EV_CURRENT, 20);
  out.writeBigUInt64LE(shoff, 40);
  out.writeUInt16LE(64, 52);
  out.writeUInt16LE(64, 58);
  out.writeUInt16LE(outSecs.length, 60);
  out.writeUInt16LE(newShstrIdx, 62);

  for (let i = 0; i < outSecs.length; i++) {
    const s = outSecs[i];
    if (s.data.length > 0 && s.type !== SHT_NOBITS && s.type !== SHT_NULL) {
      s.data.copy(out, Number(offsets[i]));
    }
    const base = Number(shoff) + i * 64;
    out.writeUInt32LE(s.name ? shstr.getOffset(s.name) : 0, base);
    out.writeUInt32LE(s.type, base + 4);
    out.writeBigUInt64LE(s.flags, base + 8);
    out.writeBigUInt64LE(s.addr, base + 16);
    out.writeBigUInt64LE(offsets[i], base + 24);
    out.writeBigUInt64LE(s.size, base + 32);
    out.writeUInt32LE(s.link, base + 40);
    out.writeUInt32LE(s.info, base + 44);
    out.writeBigUInt64LE(s.align, base + 48);
    out.writeBigUInt64LE(s.entsize, base + 56);
  }

  return out;
}

// --- Multi-Module .so Import/Export & Symbol-Version Resolution ---

export interface ResolvedImportBinding {
  readonly consumerSoname: string;
  readonly symbol: string;
  readonly requiredVersion: string | null;
  readonly providerSoname: string;
  readonly providerVersion: string | null;
  readonly providerVaddr: bigint;
}

export interface MultiModuleResolutionReport {
  readonly ok: true;
  readonly modules: readonly { readonly soname: string; readonly machine: SupportedMachine; readonly exports: readonly string[]; readonly needed: readonly string[] }[];
  readonly bindings: readonly ResolvedImportBinding[];
  readonly externalSystemBindings: readonly { readonly consumerSoname: string; readonly symbol: string; readonly viaLibraries: readonly string[] }[];
}

export function resolveMultiModuleEtDynGraph(
  moduleImages: readonly Uint8Array[],
  options: { readonly allowExternalSystemLibraries?: readonly string[] } = {},
): MultiModuleResolutionReport {
  if (moduleImages.length === 0) {
    fail("EELF_MALFORMED_INPUT", "multi-module resolution requires at least one ET_DYN module");
  }
  const externalLibs = new Set(options.allowExternalSystemLibraries ?? ["libc.so", "libdl.so", "liblog.so", "libm.so"]);
  const reportsBySoname = new Map<string, VerifiedEtDynReport>();
  let expectedMachine: SupportedMachine | undefined;

  for (const img of moduleImages) {
    const rep = verifyElf64EtDyn(img);
    if (expectedMachine === undefined) {
      expectedMachine = rep.machine;
    } else if (rep.machine !== expectedMachine) {
      fail(
        "EELF_UNSUPPORTED_MACHINE",
        `multi-module machine mismatch: "${rep.soname}" is ${rep.machine}, expected ${expectedMachine}`,
      );
    }
    if (reportsBySoname.has(rep.soname)) {
      fail("EELF_INVALID_DYNAMIC", `duplicate SONAME "${rep.soname}" in module graph`);
    }
    reportsBySoname.set(rep.soname, rep);
  }

  const bindings: ResolvedImportBinding[] = [];
  const externalSystemBindings: { readonly consumerSoname: string; readonly symbol: string; readonly viaLibraries: readonly string[] }[] = [];

  for (const consumer of reportsBySoname.values()) {
    const internalProviders: VerifiedEtDynReport[] = [];
    const extNeeded: string[] = [];

    for (const dep of consumer.needed) {
      const mod = reportsBySoname.get(dep);
      if (mod) {
        internalProviders.push(mod);
      } else if (externalLibs.has(dep)) {
        extNeeded.push(dep);
      } else {
        fail("EELF_INVALID_DYNAMIC", `module "${consumer.soname}" requires unresolved DT_NEEDED "${dep}"`);
      }
    }

    // Validate .gnu.version_r version requirements against internal providers
    if (consumer.versioning) {
      for (const vn of consumer.versioning.verneeds) {
        const provider = reportsBySoname.get(vn.library);
        if (!provider) {
          if (externalLibs.has(vn.library)) continue;
          fail("EELF_INVALID_VERSIONING", `module "${consumer.soname}" verneed references missing library "${vn.library}"`);
        }
        const providerVerNames = new Set((provider.versioning?.verdefs ?? []).map((vd) => vd.name));
        for (const req of vn.entries) {
          if (!providerVerNames.has(req.name)) {
            fail(
              "EELF_INVALID_VERSIONING",
              `module "${consumer.soname}" requires version "${req.name}" from "${vn.library}", which exports [${[...providerVerNames].join(", ")}]`,
            );
          }
        }
      }
    }

    for (const imp of consumer.importedSymbols) {
      const reqVer = consumer.versioning?.symbolVersions.get(imp.name)?.versionName ?? null;
      let resolved: ResolvedImportBinding | null = null;

      for (const provider of internalProviders) {
        const exp = provider.exportedSymbols.find((s) => s.name === imp.name);
        if (!exp) continue;
        const provVer = provider.versioning?.symbolVersions.get(exp.name)?.versionName ?? null;
        if (reqVer !== null && provVer !== reqVer) {
          fail(
            "EELF_INVALID_VERSIONING",
            `symbol "${imp.name}" imported by "${consumer.soname}" requires version "${reqVer}", but "${provider.soname}" exports version "${provVer ?? "<unversioned>"}"`,
          );
        }
        resolved = {
          consumerSoname: consumer.soname,
          symbol: imp.name,
          requiredVersion: reqVer,
          providerSoname: provider.soname,
          providerVersion: provVer,
          providerVaddr: exp.value,
        };
        break;
      }

      if (resolved) {
        bindings.push(resolved);
      } else if (extNeeded.length > 0) {
        externalSystemBindings.push({
          consumerSoname: consumer.soname,
          symbol: imp.name,
          viaLibraries: extNeeded,
        });
      } else {
        fail(
          "EELF_INVALID_DYNAMIC",
          `module "${consumer.soname}" has unresolved imported symbol "${imp.name}" (no internal provider or external system DT_NEEDED)`,
        );
      }
    }
  }

  return {
    ok: true,
    modules: [...reportsBySoname.values()].map((r) => ({
      soname: r.soname,
      machine: r.machine,
      exports: r.exportedSymbols.map((s) => s.name),
      needed: r.needed,
    })),
    bindings,
    externalSystemBindings,
  };
}

// --- CLI Entrypoint ---

function runCli(argv: readonly string[]): void {
  let inputPath = "";
  let outputPath = "";
  let soname = "";
  const needed: string[] = [];
  const pltImports: string[] = [];
  const gotImports: string[] = [];
  let pie = false;
  let entrySymbol: string | undefined;
  let pageSize: number | undefined;
  let versionName: string | undefined;
  let emitEhFrame = false;
  let emitDwarf = false;
  let tlsTbss: number | undefined;
  let tlsAlign: number | undefined;
  let verifyOnly = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--input" && i + 1 < argv.length) {
      inputPath = argv[++i];
    } else if (arg === "--output" && i + 1 < argv.length) {
      outputPath = argv[++i];
    } else if (arg === "--soname" && i + 1 < argv.length) {
      soname = argv[++i];
    } else if (arg === "--needed" && i + 1 < argv.length) {
      needed.push(argv[++i]);
    } else if (arg === "--plt-import" && i + 1 < argv.length) {
      pltImports.push(argv[++i]);
    } else if (arg === "--got-import" && i + 1 < argv.length) {
      gotImports.push(argv[++i]);
    } else if (arg === "--pie") {
      pie = true;
    } else if (arg === "--entry" && i + 1 < argv.length) {
      entrySymbol = argv[++i];
    } else if (arg === "--page-size" && i + 1 < argv.length) {
      pageSize = Number(argv[++i]);
    } else if (arg === "--version" && i + 1 < argv.length) {
      versionName = argv[++i];
    } else if (arg === "--eh-frame") {
      emitEhFrame = true;
    } else if (arg === "--dwarf") {
      emitDwarf = true;
    } else if (arg === "--tls-tbss" && i + 1 < argv.length) {
      tlsTbss = Number(argv[++i]);
    } else if (arg === "--tls-align" && i + 1 < argv.length) {
      tlsAlign = Number(argv[++i]);
    } else if (arg === "--verify") {
      verifyOnly = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }

  if (verifyOnly) {
    if (!inputPath) throw new Error("--verify requires --input <file.so>");
    const report = verifyElf64EtDyn(readFileSync(inputPath));
    process.stdout.write(
      `${JSON.stringify(
        {
          valid: report.valid,
          machine: report.machine,
          soname: report.soname,
          needed: report.needed,
          pie: report.pie,
          bindNow: report.bindNow,
          pageSize: Number(report.pageSize),
          exports: report.exportedSymbols.map((s) => s.name),
          imports: report.importedSymbols.map((s) => s.name),
          relaDynCount: report.relaDyn.length,
          relaPltCount: report.relaPlt.length,
          wxViolations: report.wxViolations,
          textRelocations: report.textRelocations,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }

  if (!inputPath || !outputPath || !soname) {
    throw new Error(
      "usage: node tools/elf64-et-dyn-emitter.mts --input IN.o --output OUT.so --soname NAME [--needed LIB]... [--pie] [--entry SYM] [--page-size N]",
    );
  }

  const emitted = emitElf64EtDyn(readFileSync(inputPath), {
    soname,
    needed,
    pie,
    entrySymbol,
    pageSize,
    pltImports,
    gotImports,
    tls: tlsTbss !== undefined ? { tbssSize: tlsTbss, align: tlsAlign } : undefined,
    symbolVersioning: versionName ? { versionName } : undefined,
    emitEhFrame,
    emitDwarf,
  });
  const verified = verifyElf64EtDyn(emitted.bytes, {
    expectedMachine: emitted.machine,
    expectedSoname: soname,
    requirePie: pie,
  });
  writeFileSync(outputPath, emitted.bytes);
  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        output: path.resolve(outputPath),
        bytes: emitted.bytes.length,
        machine: verified.machine,
        soname: verified.soname,
        needed: verified.needed,
        exports: verified.exportedSymbols.map((s) => s.name),
        imports: verified.importedSymbols.map((s) => s.name),
        relaDynCount: verified.relaDyn.length,
        relaPltCount: verified.relaPlt.length,
      },
      null,
      2,
    )}\n`,
  );
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runCli(process.argv.slice(2));
}
