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

export const SHF_WRITE = 0x1n;
export const SHF_ALLOC = 0x2n;
export const SHF_EXECINSTR = 0x4n;
export const SHF_INFO_LINK = 0x40n;

export const STB_LOCAL = 0;
export const STB_GLOBAL = 1;
export const STB_WEAK = 2;

export const STT_NOTYPE = 0;
export const STT_OBJECT = 1;
export const STT_FUNC = 2;
export const STT_SECTION = 3;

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
export const DT_RELACOUNT = 0x6ffffff9n;
export const DT_FLAGS_1 = 0x6ffffffbn;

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
export const R_AARCH64_GLOB_DAT = 1025;
export const R_AARCH64_JUMP_SLOT = 1026;
export const R_AARCH64_RELATIVE = 1027;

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
  | "EELF_INVALID_HASH";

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
  /** Emit a base-relative module context anchor in .got (R_*_RELATIVE). Default: true. */
  readonly emitContextRelativeSlot?: boolean;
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
  readonly wxViolations: 0;
  readonly textRelocations: 0;
}

export interface VerifyEtDynOptions {
  readonly expectedMachine?: SupportedMachine;
  readonly expectedSoname?: string;
  readonly requirePie?: boolean;
  readonly requirePlt?: boolean;
  readonly requireRelro?: boolean;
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

  // Classify input allocatable sections into output buckets: .rodata, .text, .data, .bss
  const rodataSections: EtRelSection[] = [];
  const dataSections: EtRelSection[] = [];
  const bssSections: EtRelSection[] = [];

  for (const sec of parsed.sections) {
    if (sec.index === 0 || (sec.flags & SHF_ALLOC) === 0n) continue;
    if (sec.index === textSec.index) continue;
    if (sec.type === SHT_NOBITS) {
      bssSections.push(sec);
    } else if ((sec.flags & SHF_EXECINSTR) !== 0n && (sec.flags & SHF_WRITE) !== 0n) {
      fail("EELF_WX_VIOLATION", `input section ${sec.name} has both SHF_WRITE and SHF_EXECINSTR`);
    } else if ((sec.flags & SHF_WRITE) !== 0n) {
      dataSections.push(sec);
    } else if ((sec.flags & SHF_EXECINSTR) === 0n) {
      rodataSections.push(sec);
    } else {
      fail("EELF_MALFORMED_INPUT", `unsupported extra executable section ${sec.name}`);
    }
  }

  // Merge .rodata, .data, .bss payloads and remember per-input-section relative offsets
  const inputSecRelOffset = new Map<number, { bucket: "rodata" | "text" | "data" | "bss"; offset: bigint }>();
  inputSecRelOffset.set(textSec.index, { bucket: "text", offset: 0n });

  const mergeBucket = (
    secs: readonly EtRelSection[],
    bucket: "rodata" | "data",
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

  let bssSize = 0n;
  let bssAlign = 8n;
  for (const sec of bssSections) {
    const a = sec.align > 1n ? sec.align : 1n;
    if (a > bssAlign) bssAlign = a;
    bssSize = alignUp(bssSize, a);
    inputSecRelOffset.set(sec.index, { bucket: "bss", offset: bssSize });
    bssSize += sec.size;
  }

  const textBuf = Buffer.from(textSec.data);
  const textAlign = textSec.align > 16n ? textSec.align : 16n;

  // Analyze relocations to discover PLT imports, GOT imports, and .rela.dyn data relocations
  const pltImportSet = new Set<string>();
  const gotImportSet = new Set<string>();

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

  // Collect exported (defined global/weak) symbols from ET_REL
  const exportedInputSyms: EtRelSymbol[] = [];
  const definedByName = new Map<string, EtRelSymbol>();
  for (const sym of parsed.symbols) {
    if (sym.index === 0) continue;
    if ((sym.bind === STB_GLOBAL || sym.bind === STB_WEAK) && sym.shndx !== SHN_UNDEF) {
      if (!sym.name) continue;
      if (!inputSecRelOffset.has(sym.shndx) && sym.shndx !== SHN_ABS) {
        fail("EELF_MALFORMED_INPUT", `exported symbol "${sym.name}" references non-alloc section ${sym.shndx}`);
      }
      exportedInputSyms.push(sym);
      definedByName.set(sym.name, sym);
    }
  }

  // Collect all undefined dynamic imports (ordered deterministically)
  const pltImports = [...pltImportSet];
  const gotImports = [...gotImportSet];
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
    readonly sourceSym: EtRelSymbol | null; // null => undefined import
  }

  const dynSymPlan: DynSymPlan[] = [
    { index: 0, name: "", bind: STB_LOCAL, type: STT_NOTYPE, other: 0, sourceSym: null },
  ];
  const dynSymIndexByName = new Map<string, number>();

  for (const name of undefDynSymNames) {
    const idx = dynSymPlan.length;
    const isFunc = pltImportSet.has(name);
    dynSymPlan.push({
      index: idx,
      name,
      bind: STB_GLOBAL,
      type: isFunc ? STT_FUNC : STT_OBJECT,
      other: 0,
      sourceSym: null,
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
      sourceSym: sym,
    });
    dynSymIndexByName.set(sym.name, idx);
  }

  // Build .dynstr
  const dynstr = new StringTableBuilder();
  const sonameOff = dynstr.add(options.soname);
  const neededOffs = needed.map((lib) => dynstr.add(lib));
  for (let i = 1; i < dynSymPlan.length; i++) {
    dynstr.add(dynSymPlan[i].name);
  }
  const dynstrBuf = dynstr.toBuffer();

  // Build SysV .hash (covers all dynamic symbols 0..nsyms-1)
  const nsyms = dynSymPlan.length;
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
  //     slots 1..: one 8-byte slot per gotImport (R_*_GLOB_DAT)
  //   .got.plt (when pltImports.length > 0):
  //     slots 0..2: [_DYNAMIC, 0, 0]
  //     slots 3..3+pltImports.length-1: one 8-byte slot per pltImport (R_*_JUMP_SLOT)
  const emitContextRelative = options.emitContextRelativeSlot !== false;
  const gotRelativeSlotCount = emitContextRelative ? 1 : 0;
  const gotSlotCount = Math.max(1, gotRelativeSlotCount + gotImports.length);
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
  //   3. undefined .data R_*_ABS64 / R_*_64 entries
  const dataDefinedRelas = dataRelas.filter(({ rela }) => parsed.symbols[rela.symIndex].shndx !== SHN_UNDEF);
  const dataUndefRelas = dataRelas.filter(({ rela }) => parsed.symbols[rela.symIndex].shndx === SHN_UNDEF);
  const relativeCount = gotRelativeSlotCount + dataDefinedRelas.length;
  const relaDynCount = relativeCount + gotImports.length + dataUndefRelas.length;
  const relaDynSize = BigInt(relaDynCount * 24);
  const relaPltSize = BigInt(pltImports.length * 24);

  // Plan .dynamic entry count:
  //   DT_NEEDED * needed.length
  //   DT_SONAME (1)
  //   DT_HASH (1)
  //   DT_GNU_HASH (1)
  //   DT_STRTAB (1)
  //   DT_SYMTAB (1)
  //   DT_STRSZ (1)
  //   DT_SYMENT (1)
  //   DT_PLTGOT (1)
  //   if relaDynCount > 0: DT_RELA, DT_RELASZ, DT_RELAENT (+ DT_RELACOUNT if relativeCount > 0)
  //   if hasPlt: DT_JMPREL, DT_PLTRELSZ, DT_PLTREL
  //   DT_FLAGS (1)
  //   DT_FLAGS_1 (1)
  //   DT_NULL (1)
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
    (relaDynCount > 0 ? 3 + (relativeCount > 0 ? 1 : 0) : 0) +
    (hasPlt ? 3 : 0) +
    1 + // DT_FLAGS
    1 + // DT_FLAGS_1
    1; // DT_NULL
  const dynamicSize = BigInt(dynEntryCount * 16);

  // --- Compute Exact Virtual Addresses & File Offsets (p_vaddr === p_offset) ---
  const phnum = 7; // PT_PHDR, 3x PT_LOAD, PT_DYNAMIC, PT_GNU_RELRO, PT_GNU_STACK
  const ehdrSize = 64n;
  const phdrTableSize = BigInt(phnum * 56);

  // Segment 0: PF_R (ELF header + PHDRs + dynamic metadata + .rodata)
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

  // Segment 2: PF_R | PF_W ([RELRO: .dynamic, .got, .got.plt] + page boundary + [.data, .bss])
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
  const seg2FileEnd = cursor;

  let bssOff = seg2FileEnd;
  let seg2MemEnd = seg2FileEnd;
  if (bssSize > 0n) {
    bssOff = alignUp(seg2FileEnd, bssAlign);
    seg2MemEnd = bssOff + bssSize;
  }
  const seg2FileSize = seg2FileEnd - seg2Start;
  const seg2MemSize = seg2MemEnd - seg2Start;

  // Map bucket -> base VMA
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
    return bucketBaseVaddr(mapping.bucket) + mapping.offset + sym.value;
  };

  // Assign GOT & PLT slot VMAs
  const gotSlots = new Map<string, bigint>();
  for (let i = 0; i < gotImports.length; i++) {
    gotSlots.set(gotImports[i], gotOff + BigInt((gotRelativeSlotCount + i) * 8));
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
      } else if (rela.type === R_AARCH64_PREL32) {
        const target = resolveInputSymbolVaddr(sym);
        const val = target + rela.addend - patchVaddr;
        checkSignedRange(val, 32, `R_AARCH64_PREL32(${sym.name})`);
        textBuf.writeInt32LE(Number(val), patchOff);
      }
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

  // 3. Undefined .data absolute 64-bit relocations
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

  for (const sp of secPlans) {
    if (sp.name) shstr.add(sp.name);
  }
  shstr.add(".shstrtab");
  const shstrBuf = shstr.toBuffer();
  const shstrOff = seg2FileEnd;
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

  // --- Encode .dynsym ---
  const dynsymBuf = Buffer.alloc(Number(dynsymSize));
  const dynsymRecords: DynamicSymbolRecord[] = [];
  for (const plan of dynSymPlan) {
    const off = plan.index * 24;
    const nameOff = plan.index === 0 ? 0 : dynstr.getOffset(plan.name);
    let shndx = SHN_UNDEF;
    let value = 0n;
    let size = 0n;
    if (plan.sourceSym !== null) {
      if (plan.sourceSym.shndx === SHN_ABS) {
        shndx = SHN_ABS;
      } else {
        const mapping = inputSecRelOffset.get(plan.sourceSym.shndx)!;
        const outSecName = `.${mapping.bucket}`;
        shndx = secIndexByName.get(outSecName)!;
      }
      value = resolveInputSymbolVaddr(plan.sourceSym);
      size = plan.sourceSym.size;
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

  // Program Headers (strict W^X, sorted PT_LOADs, full RELRO + NX stack)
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
  ];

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
  if (relaDynCount > 0) relaDynBuf.copy(out, Number(relaDynOff));
  if (hasPlt) relaPltBuf.copy(out, Number(relaPltOff));
  if (mergedRodata.buf.length > 0) mergedRodata.buf.copy(out, Number(rodataOff));
  if (hasPlt) pltBuf.copy(out, Number(pltOff));
  textBuf.copy(out, Number(textOff));
  dynamicBuf.copy(out, Number(dynamicOff));
  gotBuf.copy(out, Number(gotOff));
  if (hasPlt) gotPltBuf.copy(out, Number(gotPltOff));
  if (mergedData.buf.length > 0) mergedData.buf.copy(out, Number(dataOff));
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
      ? new Set([R_AARCH64_RELATIVE, R_AARCH64_GLOB_DAT, R_AARCH64_ABS64])
      : new Set([R_X86_64_RELATIVE, R_X86_64_GLOB_DAT, R_X86_64_64]);
  const expectedRelativeType = eMachine === EM_AARCH64 ? R_AARCH64_RELATIVE : R_X86_64_RELATIVE;
  const expectedJumpSlotType = eMachine === EM_AARCH64 ? R_AARCH64_JUMP_SLOT : R_X86_64_JUMP_SLOT;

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
    wxViolations: 0,
    textRelocations: 0,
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
