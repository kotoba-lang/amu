// Comprehensive unit + live Amu end-to-end tests for tools/elf64-et-dyn-emitter.mts
// (KOTOBA-1045 / KOTOBA-1047: Dynamic ELF64 ET_DYN / PIC / PLT / GOT for Android Bionic linker64).

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  DF_1_NOW,
  DF_1_PIE,
  DF_TEXTREL,
  DT_FLAGS,
  DT_FLAGS_1,
  DT_GNU_HASH,
  DT_HASH,
  DT_JMPREL,
  DT_NEEDED,
  DT_PLTGOT,
  DT_PLTREL,
  DT_PLTRELSZ,
  DT_RELA,
  DT_RELACOUNT,
  DT_RELAENT,
  DT_RELASZ,
  DT_SONAME,
  DT_STRTAB,
  DT_SYMTAB,
  DT_TEXTREL,
  DT_VERDEF,
  DT_VERDEFNUM,
  DT_VERNEED,
  DT_VERNEEDNUM,
  DT_VERSYM,
  ELFCLASS64,
  ELFDATA2LSB,
  ELF_MAGIC,
  EM_AARCH64,
  EM_X86_64,
  ET_DYN,
  ET_EXEC,
  ET_REL,
  EV_CURRENT,
  Elf64ValidationError,
  PF_R,
  PF_W,
  PF_X,
  PT_DYNAMIC,
  PT_GNU_RELRO,
  PT_GNU_STACK,
  PT_LOAD,
  PT_TLS,
  R_AARCH64_ABS64,
  R_AARCH64_ADD_ABS_LO12_NC,
  R_AARCH64_ADR_GOT_PAGE,
  R_AARCH64_ADR_PREL_PG_HI21,
  R_AARCH64_CALL26,
  R_AARCH64_GLOB_DAT,
  R_AARCH64_JUMP_SLOT,
  R_AARCH64_LD64_GOT_LO12_NC,
  R_AARCH64_RELATIVE,
  R_AARCH64_TLSIE_ADR_GOTTPREL_PAGE21,
  R_AARCH64_TLSIE_LD64_GOTTPREL_LO12_NC,
  R_AARCH64_TLS_TPREL,
  R_X86_64_64,
  R_X86_64_DTPMOD64,
  R_X86_64_DTPOFF64,
  R_X86_64_GLOB_DAT,
  R_X86_64_GOTPCRELX,
  R_X86_64_GOTTPOFF,
  R_X86_64_JUMP_SLOT,
  R_X86_64_PC32,
  R_X86_64_PLT32,
  R_X86_64_RELATIVE,
  R_X86_64_TPOFF64,
  SHF_ALLOC,
  SHF_EXECINSTR,
  SHF_INFO_LINK,
  SHF_TLS,
  SHF_WRITE,
  SHT_NOBITS,
  SHT_NULL,
  SHT_PROGBITS,
  SHT_RELA,
  SHT_STRTAB,
  SHT_SYMTAB,
  STB_GLOBAL,
  STB_LOCAL,
  STT_FUNC,
  STT_NOTYPE,
  STT_OBJECT,
  STT_TLS,
  attachDwarfAndEhFrameToEtRel,
  emitElf64EtDyn,
  parseElf64EtRel,
  resolveMultiModuleEtDynGraph,
  verifyElf64EtDyn,
} from "./elf64-et-dyn-emitter.mts";
import type { Elf64ErrorCode, SupportedMachine } from "./elf64-et-dyn-emitter.mts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function resolveNativeAmuCompiler(): { readonly path: string; readonly isMacho: boolean } {
  const plat = process.platform;
  const arch = process.arch;
  if (plat === "darwin" && arch === "arm64") {
    const p = path.join(REPO_ROOT, "seed/bootstrap/aarch64-macos/amu-full-root.macho");
    assert.ok(existsSync(p), `missing native macOS compiler ${p}`);
    return { path: p, isMacho: true };
  }
  if (plat === "linux" && arch === "x64") {
    const p = path.join(REPO_ROOT, "bin/amu-linux-x86_64");
    assert.ok(existsSync(p), `missing native Linux x86_64 compiler ${p}`);
    return { path: p, isMacho: false };
  }
  if (plat === "linux" && arch === "arm64") {
    const p = path.join(REPO_ROOT, "seed/bootstrap/aarch64-linux-static-root.elf");
    assert.ok(existsSync(p), `missing native Linux arm64 compiler ${p}`);
    return { path: p, isMacho: false };
  }
  throw new Error(`unsupported host platform for native Amu compiler: ${plat}/${arch}`);
}

function compileKotobaToEtRel(
  workDir: string,
  baseName: string,
  source: string,
  target: "aarch64-aiueos-kernel-v1" | "x86_64-aiueos-kernel-v1",
  fuel = 1024,
): { readonly objectPath: string; readonly objectBytes: Buffer; readonly stdout: string } {
  const compiler = resolveNativeAmuCompiler();
  const srcName = `${baseName}.kotoba`;
  const objName = `${baseName}.o`;
  writeFileSync(path.join(workDir, srcName), source, "utf8");

  const args = [
    "compile",
    srcName,
    "--target",
    target,
    "--output",
    objName,
    "--fuel",
    String(fuel),
  ];

  let stdout = "";
  if (compiler.isMacho) {
    const dirFd = openSync(workDir, "r");
    try {
      stdout = execFileSync(compiler.path, args, {
        cwd: workDir,
        stdio: ["ignore", "pipe", "pipe", dirFd],
        env: { PATH: "/usr/bin:/bin", LANG: "C" },
        encoding: "utf8",
        timeout: 120_000,
      });
    } finally {
      closeSync(dirFd);
    }
  } else {
    stdout = execFileSync(compiler.path, args, {
      cwd: workDir,
      env: {
        PATH: "/nonexistent",
        KEXE_ALLOW: "35,37,38,39",
        KEXE_CAP_RESOURCES_35: workDir,
        KEXE_STACK_BYTES: "8388608",
      },
      encoding: "utf8",
      timeout: 120_000,
    });
  }

  const objectPath = path.join(workDir, objName);
  return {
    objectPath,
    objectBytes: readFileSync(objectPath),
    stdout,
  };
}

function findExternalElfInspector(): { readonly kind: "readelf" | "objdump"; readonly bin: string } | null {
  for (const bin of ["llvm-readelf", "readelf", "/opt/homebrew/opt/llvm/bin/llvm-readelf"]) {
    const r = spawnSync(bin, ["--version"], { encoding: "utf8" });
    if (r.status === 0) return { kind: "readelf", bin };
  }
  for (const bin of [
    "llvm-objdump",
    "/usr/bin/objdump",
    "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/llvm-objdump",
  ]) {
    const r = spawnSync(bin, ["--version"], { encoding: "utf8" });
    if (r.status === 0) return { kind: "objdump", bin };
  }
  return null;
}

function withTempDir<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function expectValidationError(fn: () => unknown, expectedCode: Elf64ErrorCode): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof Elf64ValidationError, `expected Elf64ValidationError, got ${String(err)}`);
    assert.equal(err.code, expectedCode, `expected error code ${expectedCode}, got ${err.code}: ${err.message}`);
    return true;
  });
}

function sha256(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

// Helper to construct minimal valid synthetic ELF64 ET_REL objects for relocation & negative-control testing
interface SyntheticEtRelSpec {
  readonly machine: SupportedMachine;
  readonly text: Buffer;
  readonly rodata?: Buffer;
  readonly data?: Buffer;
  readonly bssSize?: number;
  readonly tdata?: Buffer;
  readonly tbssSize?: number;
  readonly symbols: readonly {
    readonly name: string;
    readonly bind: number;
    readonly type: number;
    readonly section: "UNDEF" | ".text" | ".rodata" | ".data" | ".bss" | ".tdata" | ".tbss";
    readonly value: bigint;
    readonly size: bigint;
  }[];
  readonly textRelas?: readonly { readonly offset: bigint; readonly symIndex: number; readonly type: number; readonly addend: bigint }[];
  readonly dataRelas?: readonly { readonly offset: bigint; readonly symIndex: number; readonly type: number; readonly addend: bigint }[];
}

function buildSyntheticEtRel(spec: SyntheticEtRelSpec): Buffer {
  const strChunks: Buffer[] = [Buffer.from([0])];
  const strOffsets = new Map<string, number>([["", 0]]);
  let strLen = 1;
  const addStr = (s: string): number => {
    const hit = strOffsets.get(s);
    if (hit !== undefined) return hit;
    const off = strLen;
    const b = Buffer.from(s, "utf8");
    strChunks.push(b, Buffer.from([0]));
    strLen += b.length + 1;
    strOffsets.set(s, off);
    return off;
  };

  const shstrChunks: Buffer[] = [Buffer.from([0])];
  const shstrOffsets = new Map<string, number>([["", 0]]);
  let shstrLen = 1;
  const addShStr = (s: string): number => {
    const hit = shstrOffsets.get(s);
    if (hit !== undefined) return hit;
    const off = shstrLen;
    const b = Buffer.from(s, "utf8");
    shstrChunks.push(b, Buffer.from([0]));
    shstrLen += b.length + 1;
    shstrOffsets.set(s, off);
    return off;
  };

  interface SecEntry {
    name: string;
    type: number;
    flags: bigint;
    align: bigint;
    entsize: bigint;
    data: Buffer;
    nobitsSize?: number;
    linkName?: string;
    info?: number;
    infoSecName?: string;
  }

  const secs: SecEntry[] = [
    { name: "", type: SHT_NULL, flags: 0n, align: 0n, entsize: 0n, data: Buffer.alloc(0) },
    { name: ".text", type: SHT_PROGBITS, flags: SHF_ALLOC | SHF_EXECINSTR, align: 16n, entsize: 0n, data: spec.text },
  ];
  if (spec.rodata && spec.rodata.length > 0) {
    secs.push({ name: ".rodata", type: SHT_PROGBITS, flags: SHF_ALLOC, align: 8n, entsize: 0n, data: spec.rodata });
  }
  if (spec.data && spec.data.length > 0) {
    secs.push({ name: ".data", type: SHT_PROGBITS, flags: SHF_ALLOC | SHF_WRITE, align: 8n, entsize: 0n, data: spec.data });
  }
  if (spec.bssSize && spec.bssSize > 0) {
    secs.push({ name: ".bss", type: SHT_NOBITS, flags: SHF_ALLOC | SHF_WRITE, align: 8n, entsize: 0n, data: Buffer.alloc(0), nobitsSize: spec.bssSize });
  }
  if (spec.tdata && spec.tdata.length > 0) {
    secs.push({ name: ".tdata", type: SHT_PROGBITS, flags: SHF_ALLOC | SHF_WRITE | SHF_TLS, align: 16n, entsize: 0n, data: spec.tdata });
  }
  if (spec.tbssSize && spec.tbssSize > 0) {
    secs.push({ name: ".tbss", type: SHT_NOBITS, flags: SHF_ALLOC | SHF_WRITE | SHF_TLS, align: 16n, entsize: 0n, data: Buffer.alloc(0), nobitsSize: spec.tbssSize });
  }

  const secIdx = new Map<string, number>();
  for (let i = 0; i < secs.length; i++) secIdx.set(secs[i].name, i);

  // Build .symtab
  const symBuf = Buffer.alloc((1 + spec.symbols.length) * 24);
  let firstGlobal = 1;
  for (let i = 0; i < spec.symbols.length; i++) {
    const s = spec.symbols[i];
    if (s.bind === STB_LOCAL) firstGlobal = i + 2;
    const off = (i + 1) * 24;
    symBuf.writeUInt32LE(addStr(s.name), off);
    symBuf[off + 4] = ((s.bind & 0xf) << 4) | (s.type & 0xf);
    symBuf[off + 5] = 0;
    symBuf.writeUInt16LE(s.section === "UNDEF" ? 0 : secIdx.get(s.section)!, off + 6);
    symBuf.writeBigUInt64LE(s.value, off + 8);
    symBuf.writeBigUInt64LE(s.size, off + 16);
  }
  const strBuf = Buffer.concat(strChunks, strLen);

  const encodeRelas = (
    list: readonly { readonly offset: bigint; readonly symIndex: number; readonly type: number; readonly addend: bigint }[],
  ): Buffer => {
    const b = Buffer.alloc(list.length * 24);
    for (let i = 0; i < list.length; i++) {
      b.writeBigUInt64LE(list[i].offset, i * 24);
      b.writeBigUInt64LE((BigInt(list[i].symIndex) << 32n) | BigInt(list[i].type >>> 0), i * 24 + 8);
      b.writeBigInt64LE(list[i].addend, i * 24 + 16);
    }
    return b;
  };

  if (spec.textRelas && spec.textRelas.length > 0) {
    secs.push({
      name: ".rela.text",
      type: SHT_RELA,
      flags: SHF_INFO_LINK,
      align: 8n,
      entsize: 24n,
      data: encodeRelas(spec.textRelas),
      linkName: ".symtab",
      infoSecName: ".text",
    });
  }
  if (spec.dataRelas && spec.dataRelas.length > 0) {
    secs.push({
      name: ".rela.data",
      type: SHT_RELA,
      flags: SHF_INFO_LINK,
      align: 8n,
      entsize: 24n,
      data: encodeRelas(spec.dataRelas),
      linkName: ".symtab",
      infoSecName: ".data",
    });
  }

  secs.push({
    name: ".symtab",
    type: SHT_SYMTAB,
    flags: 0n,
    align: 8n,
    entsize: 24n,
    data: symBuf,
    linkName: ".strtab",
    info: firstGlobal,
  });
  secs.push({
    name: ".strtab",
    type: SHT_STRTAB,
    flags: 0n,
    align: 1n,
    entsize: 0n,
    data: strBuf,
  });
  for (const s of secs) {
    if (s.name) addShStr(s.name);
  }
  addShStr(".shstrtab");
  const shstrBuf = Buffer.concat(shstrChunks, shstrLen);
  const shstrIdx = secs.length;
  secs.push({
    name: ".shstrtab",
    type: SHT_STRTAB,
    flags: 0n,
    align: 1n,
    entsize: 0n,
    data: shstrBuf,
  });

  const finalIdx = new Map<string, number>();
  for (let i = 0; i < secs.length; i++) finalIdx.set(secs[i].name, i);

  let cursor = 64;
  const offsets: number[] = [];
  for (const s of secs) {
    if (s.type === SHT_NULL || s.type === SHT_NOBITS) {
      offsets.push(0);
      continue;
    }
    const align = Math.max(1, Number(s.align));
    cursor = (cursor + align - 1) & ~(align - 1);
    offsets.push(cursor);
    cursor += s.data.length;
  }
  const shoff = (cursor + 7) & ~7;
  const out = Buffer.alloc(shoff + secs.length * 64);

  ELF_MAGIC.copy(out, 0);
  out[4] = ELFCLASS64;
  out[5] = ELFDATA2LSB;
  out[6] = EV_CURRENT;
  out.writeUInt16LE(ET_REL, 16);
  out.writeUInt16LE(spec.machine, 18);
  out.writeUInt32LE(EV_CURRENT, 20);
  out.writeBigUInt64LE(BigInt(shoff), 40);
  out.writeUInt16LE(64, 52);
  out.writeUInt16LE(64, 58);
  out.writeUInt16LE(secs.length, 60);
  out.writeUInt16LE(shstrIdx, 62);

  for (let i = 0; i < secs.length; i++) {
    const s = secs[i];
    if (s.data.length > 0) s.data.copy(out, offsets[i]);
    const base = shoff + i * 64;
    out.writeUInt32LE(s.name ? shstrOffsets.get(s.name)! : 0, base);
    out.writeUInt32LE(s.type, base + 4);
    out.writeBigUInt64LE(s.flags, base + 8);
    out.writeBigUInt64LE(0n, base + 16);
    out.writeBigUInt64LE(BigInt(offsets[i]), base + 24);
    out.writeBigUInt64LE(BigInt(s.nobitsSize ?? s.data.length), base + 32);
    out.writeUInt32LE(s.linkName ? finalIdx.get(s.linkName)! : 0, base + 40);
    out.writeUInt32LE(s.infoSecName ? finalIdx.get(s.infoSecName)! : (s.info ?? 0), base + 44);
    out.writeBigUInt64LE(s.align, base + 48);
    out.writeBigUInt64LE(s.entsize, base + 56);
  }
  return out;
}

describe("ELF64 ET_DYN / PIC / PLT / GOT emitter (Android Bionic linker64)", () => {
  it("compiles real Amu aarch64-aiueos-kernel-v1 ET_REL into W^X full-RELRO ET_DYN .so with PLT/GOT and verifies with external tool", () => {
    withTempDir("amu-etdyn-a64-", (dir) => {
      const source = [
        "(ns a64dyn (:export [add1 mul2 sum6 barrier_ok]))",
        "(defn add1 [x :i64] :i64 (+ x 1))",
        "(defn mul2 [x :i64 y :i64] :i64 (* x y))",
        "(defn sum6 [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64] :i64 (+ a0 (+ a1 (+ a2 (+ a3 (+ a4 a5))))))",
        "(defn barrier_ok [] :i64 (kernel-dmb-ish))",
        "",
      ].join("\n");

      const compiled = compileKotobaToEtRel(dir, "a64dyn", source, "aarch64-aiueos-kernel-v1", 2048);
      assert.match(compiled.stdout, /:target :aarch64-aiueos-kernel-v1/);
      assert.match(compiled.stdout, /:format :elf64-rel/);

      const relParsed = parseElf64EtRel(compiled.objectBytes);
      assert.equal(relParsed.machine, EM_AARCH64);

      const emitted = emitElf64EtDyn(compiled.objectBytes, {
        soname: "libamu_a64_bionic.so",
        needed: ["libc.so", "liblog.so"],
        pltImports: ["__android_log_print"],
        gotImports: ["__stack_chk_guard"],
      });

      const report = verifyElf64EtDyn(emitted.bytes, {
        expectedMachine: EM_AARCH64,
        expectedSoname: "libamu_a64_bionic.so",
        requirePlt: true,
        requireRelro: true,
      });

      assert.equal(report.type, ET_DYN);
      assert.equal(report.machine, EM_AARCH64);
      assert.equal(report.pageSize, 0x4000n);
      assert.equal(report.wxViolations, 0);
      assert.equal(report.textRelocations, 0);
      assert.equal(report.bindNow, true);
      assert.equal(report.pie, false);
      assert.equal(report.hasSysvHash, true);
      assert.equal(report.hasGnuHash, true);
      assert.equal(report.relroCoversDynamic, true);
      assert.equal(report.relroCoversGot, true);
      assert.equal(report.relroCoversGotPlt, true);
      assert.deepEqual(report.needed, ["libc.so", "liblog.so"]);
      assert.equal(report.dynamicTags.has(DT_TEXTREL), false);
      assert.equal(report.dynamicTags.has(DT_SONAME), true);
      assert.equal(report.dynamicTags.has(DT_HASH), true);
      assert.equal(report.dynamicTags.has(DT_GNU_HASH), true);
      assert.equal(report.dynamicTags.has(DT_STRTAB), true);
      assert.equal(report.dynamicTags.has(DT_SYMTAB), true);
      assert.equal(report.dynamicTags.has(DT_RELA), true);
      assert.equal(report.dynamicTags.has(DT_RELASZ), true);
      assert.equal(report.dynamicTags.has(DT_RELAENT), true);
      assert.equal(report.dynamicTags.has(DT_RELACOUNT), true);
      assert.equal(report.dynamicTags.has(DT_PLTGOT), true);
      assert.equal(report.dynamicTags.has(DT_JMPREL), true);
      assert.equal(report.dynamicTags.has(DT_PLTRELSZ), true);
      assert.equal(report.dynamicTags.has(DT_PLTREL), true);
      assert.equal(report.dynamicTags.get(DT_FLAGS_1)?.[0], DF_1_NOW);

      // Verify exact AArch64 dynamic relocation triad: RELATIVE, GLOB_DAT, JUMP_SLOT
      assert.equal(report.relaDyn.some((r) => r.type === R_AARCH64_RELATIVE), true);
      assert.equal(
        report.relaDyn.some((r) => r.type === R_AARCH64_GLOB_DAT && r.symName === "__stack_chk_guard"),
        true,
      );
      assert.equal(
        report.relaPlt.some((r) => r.type === R_AARCH64_JUMP_SLOT && r.symName === "__android_log_print"),
        true,
      );

      // Verify all 4 Kotoba exports are in .dynsym and point inside .text
      const exportNames = report.exportedSymbols.map((s) => s.name).sort();
      assert.deepEqual(exportNames, ["add1", "barrier_ok", "mul2", "sum6"]);
      const textSec = report.sections.get(".text")!;
      const dataSec = report.sections.get(".data")!;
      assert.ok(dataSec.addr >= report.relroSegment.vaddr + report.relroSegment.memsz, ".data must stay writable outside PT_GNU_RELRO");

      // Verify patched ADRP + ADD in add1 shim resolves directly to .data context VMA
      const add1Sym = report.exportedSymbols.find((s) => s.name === "add1")!;
      const adrpFileOff = Number(add1Sym.value - textSec.addr + textSec.offset) + 8;
      const adrpWord = emitted.bytes.readUInt32LE(adrpFileOff);
      const addWord = emitted.bytes.readUInt32LE(adrpFileOff + 4);
      const immlo = (adrpWord >>> 29) & 0x3;
      const immhi = (adrpWord >>> 5) & 0x7ffff;
      let imm21 = (immhi << 2) | immlo;
      if (imm21 & 0x100000) imm21 -= 0x200000;
      const adrpPc = add1Sym.value + 8n;
      const resolvedPage = ((adrpPc >> 12n) + BigInt(imm21)) << 12n;
      const addLo12 = BigInt((addWord >>> 10) & 0xfff);
      assert.equal(resolvedPage + addLo12, dataSec.addr, "ADRP+ADD must target exact .data context VMA");

      // External ELF inspector verification (llvm-readelf / readelf / llvm-objdump)
      const soPath = path.join(dir, "libamu_a64_bionic.so");
      writeFileSync(soPath, emitted.bytes);
      const inspector = findExternalElfInspector();
      if (inspector) {
        const args =
          inspector.kind === "readelf"
            ? ["-h", "-l", "-d", "-r", "--dyn-syms", soPath]
            : ["-p", "-h", "-T", "-R", "-d", "-j", ".plt", soPath];
        const out = execFileSync(inspector.bin, args, { encoding: "utf8" });
        assert.match(out, /libamu_a64_bionic\.so/);
        assert.match(out, /libc\.so/);
        assert.match(out, /RELRO/);
        assert.match(out, /R_AARCH64_RELATIVE/);
        assert.match(out, /R_AARCH64_GLOB_DAT/);
        assert.match(out, /R_AARCH64_JUMP_SLOT/);
        if (inspector.kind === "objdump") {
          assert.match(out, /<__android_log_print@plt>/);
        }
      }
    });
  });

  it("compiles real Amu x86_64-aiueos-kernel-v1 ET_REL with extern-* PLT calls and cell-name-* data export into ET_DYN .so", () => {
    withTempDir("amu-etdyn-x64-", (dir) => {
      const source = [
        "(ns x64dyn (:export [entry_a entry_b]))",
        "(defn- extern-bionic_sink [a :i64 b :i64] :i64 0)",
        "(defn- extern-bionic_log [a :i64] :i64 0)",
        "(defn- cell-load-0 [] :i64 0)",
        "(defn- cell-store-0 [v :i64] :i64 0)",
        "(defn- cell-name-0-amu_ticks [] :i64 0)",
        "(defn entry_a [x :i64] :i64 (extern-bionic_sink x (cell-load-0)))",
        "(defn entry_b [x :i64] :i64 (extern-bionic_log (cell-store-0 (+ x 1))))",
        "",
      ].join("\n");

      const compiled = compileKotobaToEtRel(dir, "x64dyn", source, "x86_64-aiueos-kernel-v1", 2048);
      assert.match(compiled.stdout, /:target :x86_64-aiueos-kernel-v1/);
      assert.match(compiled.stdout, /:format :elf64-rel/);

      const relParsed = parseElf64EtRel(compiled.objectBytes);
      assert.equal(relParsed.machine, EM_X86_64);
      const textRelas = relParsed.relasBySection.get(relParsed.sectionsByName.get(".text")!.index)!;
      assert.ok(textRelas.some((r) => r.type === R_X86_64_PLT32), "Amu x86_64 object must emit real R_X86_64_PLT32");

      // Note: bionic_sink and bionic_log are discovered AUTOMATICALLY from Amu's R_X86_64_PLT32 relocations!
      const emitted = emitElf64EtDyn(compiled.objectBytes, {
        soname: "libamu_x64_bionic.so",
        needed: ["libc.so", "liblog.so"],
        gotImports: ["__stack_chk_guard"],
      });

      const report = verifyElf64EtDyn(emitted.bytes, {
        expectedMachine: EM_X86_64,
        expectedSoname: "libamu_x64_bionic.so",
        requirePlt: true,
        requireRelro: true,
      });

      assert.equal(report.type, ET_DYN);
      assert.equal(report.machine, EM_X86_64);
      assert.equal(report.wxViolations, 0);
      assert.equal(report.textRelocations, 0);
      assert.equal(report.relroCoversDynamic, true);
      assert.equal(report.relroCoversGot, true);
      assert.equal(report.relroCoversGotPlt, true);

      // Exports include both .text functions and .data cell global
      const exportNames = report.exportedSymbols.map((s) => s.name).sort();
      assert.deepEqual(exportNames, ["amu_ticks", "entry_a", "entry_b"]);
      const dataSec = report.sections.get(".data")!;
      const ticksSym = report.exportedSymbols.find((s) => s.name === "amu_ticks")!;
      assert.equal(ticksSym.type, STT_OBJECT);
      assert.equal(ticksSym.value, dataSec.addr + 0x50n);

      // Relocations cover RELATIVE + GLOB_DAT + two JUMP_SLOTs
      assert.equal(report.relaDyn.some((r) => r.type === R_X86_64_RELATIVE), true);
      assert.equal(
        report.relaDyn.some((r) => r.type === R_X86_64_GLOB_DAT && r.symName === "__stack_chk_guard"),
        true,
      );
      const jumpSlotSyms = report.relaPlt.map((r) => r.symName).sort();
      assert.deepEqual(jumpSlotSyms, ["bionic_log", "bionic_sink"]);
      assert.ok(report.relaPlt.every((r) => r.type === R_X86_64_JUMP_SLOT));

      // Verify every patched R_X86_64_PLT32 call site in .text actually targets the exact PLT entry!
      const textSec = report.sections.get(".text")!;
      for (const rela of textRelas) {
        if (rela.type !== R_X86_64_PLT32) continue;
        const symName = relParsed.symbols[rela.symIndex].name;
        const patchFileOff = Number(textSec.offset + rela.offset);
        assert.equal(emitted.bytes[patchFileOff - 1], 0xe8, "expected x86_64 call rel32 opcode 0xe8");
        const disp = emitted.bytes.readInt32LE(patchFileOff);
        const nextRip = textSec.addr + rela.offset + 4n;
        const callTarget = nextRip + BigInt(disp);
        assert.equal(
          callTarget,
          emitted.pltSlots.get(symName)!.pltAddr,
          `patched call rel32 must target exact <${symName}@plt> VMA`,
        );
      }

      // External ELF inspector verification
      const soPath = path.join(dir, "libamu_x64_bionic.so");
      writeFileSync(soPath, emitted.bytes);
      const inspector = findExternalElfInspector();
      if (inspector) {
        const args =
          inspector.kind === "readelf"
            ? ["-h", "-l", "-d", "-r", "--dyn-syms", soPath]
            : ["-p", "-h", "-T", "-R", "-d", "-j", ".plt", soPath];
        const out = execFileSync(inspector.bin, args, { encoding: "utf8" });
        assert.match(out, /libamu_x64_bionic\.so/);
        assert.match(out, /R_X86_64_RELATIVE/);
        assert.match(out, /R_X86_64_GLOB_DAT/);
        assert.match(out, /R_X86_64_JUMP_SLOT/);
        if (inspector.kind === "objdump") {
          assert.match(out, /<bionic_sink@plt>/);
          assert.match(out, /<bionic_log@plt>/);
        }
      }
    });
  });

  it("supports PIE mode (DF_1_PIE + e_entry) and custom 16 KiB / 4 KiB page alignment on both architectures", () => {
    withTempDir("amu-etdyn-pie-", (dir) => {
      const source = "(ns piedemo (:export [amu_main]))\n(defn amu_main [x :i64] :i64 (+ x 41))\n";
      const a64Obj = compileKotobaToEtRel(dir, "pie-a64", source, "aarch64-aiueos-kernel-v1");
      const x64Obj = compileKotobaToEtRel(dir, "pie-x64", source, "x86_64-aiueos-kernel-v1");

      const a64Pie = emitElf64EtDyn(a64Obj.objectBytes, {
        soname: "amu_pie_a64",
        needed: ["libc.so"],
        pie: true,
        entrySymbol: "amu_main",
        pageSize: 0x4000,
      });
      const a64Rep = verifyElf64EtDyn(a64Pie.bytes, {
        expectedMachine: EM_AARCH64,
        expectedSoname: "amu_pie_a64",
        requirePie: true,
      });
      assert.equal(a64Rep.pie, true);
      assert.equal(a64Rep.dynamicTags.get(DT_FLAGS_1)?.[0], DF_1_NOW | DF_1_PIE);
      assert.equal(a64Rep.entry, a64Rep.exportedSymbols.find((s) => s.name === "amu_main")!.value);
      assert.equal(a64Rep.pageSize, 0x4000n);

      const x64Pie = emitElf64EtDyn(x64Obj.objectBytes, {
        soname: "amu_pie_x64",
        needed: ["libc.so"],
        pie: true,
        entrySymbol: "amu_main",
        pageSize: 0x4000,
      });
      const x64Rep = verifyElf64EtDyn(x64Pie.bytes, {
        expectedMachine: EM_X86_64,
        expectedSoname: "amu_pie_x64",
        requirePie: true,
      });
      assert.equal(x64Rep.pie, true);
      assert.equal(x64Rep.entry, x64Rep.exportedSymbols.find((s) => s.name === "amu_main")!.value);
      assert.equal(x64Rep.pageSize, 0x4000n);
      assert.notEqual(sha256(a64Pie.bytes), sha256(x64Pie.bytes));
    });
  });

  it("patches AArch64 CALL26, ADR_GOT_PAGE/LD64_GOT_LO12_NC, .rela.data ABS64 -> RELATIVE, .rodata, and .bss", () => {
    // 4-instruction AArch64 function:
    //   0: adrp x0, #0        (0x90000000) <- R_AARCH64_ADR_GOT_PAGE(ext_var)
    //   4: ldr  x0, [x0, #0]  (0xf9400000) <- R_AARCH64_LD64_GOT_LO12_NC(ext_var)
    //   8: bl   #0            (0x94000000) <- R_AARCH64_CALL26(ext_fn)
    //  12: ret                (0xd65f03c0)
    const text = Buffer.alloc(16);
    text.writeUInt32LE(0x90000000, 0);
    text.writeUInt32LE(0xf9400000, 4);
    text.writeUInt32LE(0x94000000, 8);
    text.writeUInt32LE(0xd65f03c0, 12);

    const obj = buildSyntheticEtRel({
      machine: EM_AARCH64,
      text,
      rodata: Buffer.from("amu-bionic-ro\0", "utf8"),
      data: Buffer.alloc(16), // 8-byte function pointer slot + 8-byte padding
      bssSize: 256,
      symbols: [
        { name: "caller", bind: STB_GLOBAL, type: STT_FUNC, section: ".text", value: 0n, size: 16n },
        { name: "ext_fn", bind: STB_GLOBAL, type: STT_NOTYPE, section: "UNDEF", value: 0n, size: 0n },
        { name: "ext_var", bind: STB_GLOBAL, type: STT_NOTYPE, section: "UNDEF", value: 0n, size: 0n },
      ],
      textRelas: [
        { offset: 0n, symIndex: 3, type: R_AARCH64_ADR_GOT_PAGE, addend: 0n },
        { offset: 4n, symIndex: 3, type: R_AARCH64_LD64_GOT_LO12_NC, addend: 0n },
        { offset: 8n, symIndex: 2, type: R_AARCH64_CALL26, addend: 0n },
      ],
      dataRelas: [
        { offset: 0n, symIndex: 1, type: R_AARCH64_ABS64, addend: 0n },
      ],
    });

    const emitted = emitElf64EtDyn(obj, {
      soname: "libamu_a64_full_pic.so",
      needed: ["libc.so"],
    });
    const rep = verifyElf64EtDyn(emitted.bytes, {
      expectedMachine: EM_AARCH64,
      expectedSoname: "libamu_a64_full_pic.so",
      requirePlt: true,
    });

    // .rodata in PF_R, .bss reflected in RW PT_LOAD memsz > filesz
    assert.ok(rep.sections.has(".rodata"));
    assert.ok(rep.sections.has(".bss"));
    const rwLoad = rep.loadSegments.find((s) => s.flags === (PF_R | PF_W))!;
    assert.ok(rwLoad.memsz - rwLoad.filesz >= 256n, ".bss must extend PT_LOAD RW p_memsz beyond p_filesz");

    // 2 R_AARCH64_RELATIVE entries (.got[0] anchor + .data[0] caller pointer) + 1 GLOB_DAT + 1 JUMP_SLOT
    const rels = rep.relaDyn.filter((r) => r.type === R_AARCH64_RELATIVE);
    assert.equal(rels.length, 2);
    assert.equal(rep.dynamicTags.get(DT_RELACOUNT)?.[0], 2n);
    assert.equal(rep.relaDyn.some((r) => r.type === R_AARCH64_GLOB_DAT && r.symName === "ext_var"), true);
    assert.equal(rep.relaPlt.some((r) => r.type === R_AARCH64_JUMP_SLOT && r.symName === "ext_fn"), true);

    // Decode patched BL at .text+8 and confirm it targets <ext_fn@plt>
    const textSec = rep.sections.get(".text")!;
    const blWord = emitted.bytes.readUInt32LE(Number(textSec.offset) + 8);
    assert.equal((blWord >>> 26) & 0x3f, 0x25); // BL opcode
    let imm26 = blWord & 0x03ffffff;
    if (imm26 & 0x02000000) imm26 -= 0x04000000;
    const blTarget = textSec.addr + 8n + BigInt(imm26 * 4);
    assert.equal(blTarget, emitted.pltSlots.get("ext_fn")!.pltAddr);

    // Decode patched ADRP + LDR at .text+0/+4 and confirm they target exact .got slot of ext_var
    const adrpW = emitted.bytes.readUInt32LE(Number(textSec.offset));
    const ldrW = emitted.bytes.readUInt32LE(Number(textSec.offset) + 4);
    let imm21 = (((adrpW >>> 5) & 0x7ffff) << 2) | ((adrpW >>> 29) & 0x3);
    if (imm21 & 0x100000) imm21 -= 0x200000;
    const gotPage = ((textSec.addr >> 12n) + BigInt(imm21)) << 12n;
    const gotOff = BigInt(((ldrW >>> 10) & 0xfff) * 8);
    assert.equal(gotPage + gotOff, emitted.gotSlots.get("ext_var")!);
  });

  it("patches x86_64 R_X86_64_GOTPCRELX and .rela.data R_X86_64_64 -> R_X86_64_RELATIVE with .rodata/.bss", () => {
    // 48 8b 05 00 00 00 00  movq ext_var@GOTPCREL(%rip), %rax
    // c3                    retq
    const text = Buffer.from([0x48, 0x8b, 0x05, 0, 0, 0, 0, 0xc3]);
    const obj = buildSyntheticEtRel({
      machine: EM_X86_64,
      text,
      rodata: Buffer.from("x64-ro\0", "utf8"),
      data: Buffer.alloc(16),
      bssSize: 128,
      symbols: [
        { name: "load_ext", bind: STB_GLOBAL, type: STT_FUNC, section: ".text", value: 0n, size: 8n },
        { name: "ext_var", bind: STB_GLOBAL, type: STT_NOTYPE, section: "UNDEF", value: 0n, size: 0n },
      ],
      textRelas: [
        { offset: 3n, symIndex: 2, type: R_X86_64_GOTPCRELX, addend: -4n },
      ],
      dataRelas: [
        { offset: 0n, symIndex: 1, type: R_X86_64_64, addend: 0n },
      ],
    });

    const emitted = emitElf64EtDyn(obj, {
      soname: "libamu_x64_got.so",
      needed: ["libc.so"],
    });
    const rep = verifyElf64EtDyn(emitted.bytes, {
      expectedMachine: EM_X86_64,
      expectedSoname: "libamu_x64_got.so",
    });

    const textSec = rep.sections.get(".text")!;
    const disp = emitted.bytes.readInt32LE(Number(textSec.offset) + 3);
    const resolvedGot = textSec.addr + 7n + BigInt(disp);
    assert.equal(resolvedGot, emitted.gotSlots.get("ext_var")!);
    assert.equal(rep.relaDyn.filter((r) => r.type === R_X86_64_RELATIVE).length, 2);
    assert.equal(rep.relaDyn.some((r) => r.type === R_X86_64_GLOB_DAT && r.symName === "ext_var"), true);
  });

  it("supports standalone CLI emit + verify execution", () => {
    withTempDir("amu-etdyn-cli-", (dir) => {
      const source = "(ns clidemo (:export [ping]))\n(defn ping [x :i64] :i64 (+ x 7))\n";
      const compiled = compileKotobaToEtRel(dir, "clidemo", source, "aarch64-aiueos-kernel-v1");
      const outSo = path.join(dir, "libamu_cli.so");

      const emitStdout = execFileSync(
        process.execPath,
        [
          path.join(REPO_ROOT, "tools/elf64-et-dyn-emitter.mts"),
          "--input",
          compiled.objectPath,
          "--output",
          outSo,
          "--soname",
          "libamu_cli.so",
          "--needed",
          "libc.so",
          "--plt-import",
          "__android_log_print",
        ],
        { encoding: "utf8" },
      );
      const emitJson = JSON.parse(emitStdout) as { ok: boolean; soname: string; exports: string[] };
      assert.equal(emitJson.ok, true);
      assert.equal(emitJson.soname, "libamu_cli.so");
      assert.deepEqual(emitJson.exports, ["ping"]);

      const verifyStdout = execFileSync(
        process.execPath,
        [path.join(REPO_ROOT, "tools/elf64-et-dyn-emitter.mts"), "--verify", "--input", outSo],
        { encoding: "utf8" },
      );
      const verifyJson = JSON.parse(verifyStdout) as { valid: boolean; wxViolations: number; textRelocations: number };
      assert.equal(verifyJson.valid, true);
      assert.equal(verifyJson.wxViolations, 0);
      assert.equal(verifyJson.textRelocations, 0);
    });
  });

  describe("Fail-closed negative verification suite", () => {
    const validBaseObj = buildSyntheticEtRel({
      machine: EM_AARCH64,
      text: Buffer.from([0xc0, 0x03, 0x5f, 0xd6]), // ret
      data: Buffer.alloc(16),
      symbols: [{ name: "ok_fn", bind: STB_GLOBAL, type: STT_FUNC, section: ".text", value: 0n, size: 4n }],
    });
    const validSo = emitElf64EtDyn(validBaseObj, {
      soname: "libvalid.so",
      needed: ["libc.so"],
      pltImports: ["ext_call"],
      gotImports: ["ext_sym"],
    }).bytes;

    it("refuses PF_W | PF_X writable+executable PT_LOAD segment (W^X violation)", () => {
      const mutated = Buffer.from(validSo);
      const phoff = Number(mutated.readBigUInt64LE(32));
      const phnum = mutated.readUInt16LE(56);
      let patched = false;
      for (let i = 0; i < phnum; i++) {
        const base = phoff + i * 56;
        if (mutated.readUInt32LE(base) === PT_LOAD && mutated.readUInt32LE(base + 4) === (PF_R | PF_W)) {
          mutated.writeUInt32LE(PF_R | PF_W | PF_X, base + 4);
          patched = true;
          break;
        }
      }
      assert.ok(patched);
      expectValidationError(() => verifyElf64EtDyn(mutated), "EELF_WX_VIOLATION");
    });

    it("refuses executable PT_GNU_STACK (PF_X)", () => {
      const mutated = Buffer.from(validSo);
      const phoff = Number(mutated.readBigUInt64LE(32));
      const phnum = mutated.readUInt16LE(56);
      let patched = false;
      for (let i = 0; i < phnum; i++) {
        const base = phoff + i * 56;
        if (mutated.readUInt32LE(base) === PT_GNU_STACK) {
          mutated.writeUInt32LE(PF_R | PF_X, base + 4);
          patched = true;
          break;
        }
      }
      assert.ok(patched);
      expectValidationError(() => verifyElf64EtDyn(mutated), "EELF_WX_VIOLATION");
    });

    it("refuses DT_TEXTREL and DF_TEXTREL in .dynamic", () => {
      const mutatedTag = Buffer.from(validSo);
      const rep = verifyElf64EtDyn(validSo);
      const dynOff = Number(rep.dynamicSegment.offset);
      // Replace first DT_NEEDED tag with DT_TEXTREL
      mutatedTag.writeBigInt64LE(DT_TEXTREL, dynOff);
      expectValidationError(() => verifyElf64EtDyn(mutatedTag), "EELF_TEXTREL_FORBIDDEN");

      const mutatedFlag = Buffer.from(validSo);
      for (let off = 0; off < Number(rep.dynamicSegment.filesz); off += 16) {
        if (mutatedFlag.readBigInt64LE(dynOff + off) === DT_FLAGS) {
          const cur = mutatedFlag.readBigUInt64LE(dynOff + off + 8);
          mutatedFlag.writeBigUInt64LE(cur | DF_TEXTREL, dynOff + off + 8);
          break;
        }
      }
      expectValidationError(() => verifyElf64EtDyn(mutatedFlag), "EELF_TEXTREL_FORBIDDEN");
    });

    it("refuses dynamic relocation targeting executable .text segment", () => {
      const mutated = Buffer.from(validSo);
      const rep = verifyElf64EtDyn(validSo);
      const relaSec = rep.sections.get(".rela.dyn")!;
      const textSec = rep.sections.get(".text")!;
      // Point .rela.dyn[0].r_offset into .text
      mutated.writeBigUInt64LE(textSec.addr, Number(relaSec.offset));
      expectValidationError(() => verifyElf64EtDyn(mutated), "EELF_TEXTREL_FORBIDDEN");
    });

    it("refuses non-PIC absolute text relocation in ET_REL input (R_X86_64_64 / R_AARCH64_ABS64)", () => {
      const badX64 = buildSyntheticEtRel({
        machine: EM_X86_64,
        text: Buffer.alloc(16),
        data: Buffer.alloc(16),
        symbols: [
          { name: "f", bind: STB_GLOBAL, type: STT_FUNC, section: ".text", value: 0n, size: 16n },
          { name: "d", bind: STB_LOCAL, type: STT_OBJECT, section: ".data", value: 0n, size: 16n },
        ],
        textRelas: [{ offset: 0n, symIndex: 2, type: R_X86_64_64, addend: 0n }],
      });
      expectValidationError(() => emitElf64EtDyn(badX64, { soname: "libbad.so" }), "EELF_TEXTREL_FORBIDDEN");

      const badA64 = buildSyntheticEtRel({
        machine: EM_AARCH64,
        text: Buffer.alloc(16),
        data: Buffer.alloc(16),
        symbols: [
          { name: "f", bind: STB_GLOBAL, type: STT_FUNC, section: ".text", value: 0n, size: 16n },
          { name: "d", bind: STB_LOCAL, type: STT_OBJECT, section: ".data", value: 0n, size: 16n },
        ],
        textRelas: [{ offset: 0n, symIndex: 2, type: R_AARCH64_ABS64, addend: 0n }],
      });
      expectValidationError(() => emitElf64EtDyn(badA64, { soname: "libbad.so" }), "EELF_TEXTREL_FORBIDDEN");
    });

    it("refuses missing DT_SONAME on both emit and verify", () => {
      expectValidationError(() => emitElf64EtDyn(validBaseObj, { soname: "" }), "EELF_MISSING_SONAME");

      const mutated = Buffer.from(validSo);
      const rep = verifyElf64EtDyn(validSo);
      const dynOff = Number(rep.dynamicSegment.offset);
      for (let off = 0; off < Number(rep.dynamicSegment.filesz); off += 16) {
        if (mutated.readBigInt64LE(dynOff + off) === DT_SONAME) {
          // Turn DT_SONAME into a harmless DT_NEEDED
          mutated.writeBigInt64LE(DT_NEEDED, dynOff + off);
          break;
        }
      }
      expectValidationError(() => verifyElf64EtDyn(mutated), "EELF_MISSING_SONAME");
    });

    it("refuses missing PT_DYNAMIC and missing or undersized PT_GNU_RELRO", () => {
      const noDyn = Buffer.from(validSo);
      const phoff = Number(noDyn.readBigUInt64LE(32));
      const phnum = noDyn.readUInt16LE(56);
      for (let i = 0; i < phnum; i++) {
        const base = phoff + i * 56;
        if (noDyn.readUInt32LE(base) === PT_DYNAMIC) {
          noDyn.writeUInt32LE(0, base); // PT_NULL
          break;
        }
      }
      expectValidationError(() => verifyElf64EtDyn(noDyn), "EELF_MISSING_PT_DYNAMIC");

      const noRelro = Buffer.from(validSo);
      for (let i = 0; i < phnum; i++) {
        const base = phoff + i * 56;
        if (noRelro.readUInt32LE(base) === PT_GNU_RELRO) {
          noRelro.writeUInt32LE(0, base);
          break;
        }
      }
      expectValidationError(() => verifyElf64EtDyn(noRelro), "EELF_MISSING_RELRO");

      // Shrink PT_GNU_RELRO so it fails to cover .got
      const tinyRelro = Buffer.from(validSo);
      for (let i = 0; i < phnum; i++) {
        const base = phoff + i * 56;
        if (tinyRelro.readUInt32LE(base) === PT_GNU_RELRO) {
          tinyRelro.writeBigUInt64LE(16n, base + 32);
          tinyRelro.writeBigUInt64LE(16n, base + 40);
          break;
        }
      }
      expectValidationError(() => verifyElf64EtDyn(tinyRelro), "EELF_MISSING_RELRO");
    });

    it("refuses malformed, truncated, wrong-type, and unsupported-machine ET_REL inputs", () => {
      expectValidationError(() => emitElf64EtDyn(Buffer.alloc(16), { soname: "libx.so" }), "EELF_MALFORMED_INPUT");
      expectValidationError(() => verifyElf64EtDyn(Buffer.alloc(32)), "EELF_MALFORMED_INPUT");

      const wrongType = Buffer.from(validBaseObj);
      wrongType.writeUInt16LE(ET_EXEC, 16);
      expectValidationError(() => emitElf64EtDyn(wrongType, { soname: "libx.so" }), "EELF_MALFORMED_INPUT");

      const badMachine = Buffer.from(validBaseObj);
      badMachine.writeUInt16LE(40, 18); // EM_ARM (32-bit)
      expectValidationError(() => emitElf64EtDyn(badMachine, { soname: "libx.so" }), "EELF_UNSUPPORTED_MACHINE");

      const truncated = validBaseObj.subarray(0, validBaseObj.length - 12);
      expectValidationError(() => emitElf64EtDyn(truncated, { soname: "libx.so" }), "EELF_MALFORMED_INPUT");
    });

    it("refuses unsupported relocation types and relocation arithmetic overflow", () => {
      const unsupportedRel = buildSyntheticEtRel({
        machine: EM_AARCH64,
        text: Buffer.from([0xc0, 0x03, 0x5f, 0xd6]),
        data: Buffer.alloc(16),
        symbols: [
          { name: "f", bind: STB_GLOBAL, type: STT_FUNC, section: ".text", value: 0n, size: 4n },
          { name: "d", bind: STB_LOCAL, type: STT_OBJECT, section: ".data", value: 0n, size: 16n },
        ],
        textRelas: [{ offset: 0n, symIndex: 2, type: 9999, addend: 0n }],
      });
      expectValidationError(() => emitElf64EtDyn(unsupportedRel, { soname: "libx.so" }), "EELF_UNSUPPORTED_RELOC");

      // AArch64 ADRP page-delta overflow (> ±4 GiB)
      const adrpOverflow = buildSyntheticEtRel({
        machine: EM_AARCH64,
        text: Buffer.from([0x07, 0x00, 0x00, 0x90]), // adrp x7, #0
        data: Buffer.alloc(16),
        symbols: [
          { name: "f", bind: STB_GLOBAL, type: STT_FUNC, section: ".text", value: 0n, size: 4n },
          { name: "d", bind: STB_LOCAL, type: STT_OBJECT, section: ".data", value: 0n, size: 16n },
        ],
        textRelas: [{ offset: 0n, symIndex: 2, type: R_AARCH64_ADR_PREL_PG_HI21, addend: 0x2_0000_0000n }],
      });
      expectValidationError(() => emitElf64EtDyn(adrpOverflow, { soname: "libx.so" }), "EELF_RELOC_OVERFLOW");

      // AArch64 CALL26 overflow (> ±128 MiB)
      const call26Overflow = buildSyntheticEtRel({
        machine: EM_AARCH64,
        text: Buffer.from([0x00, 0x00, 0x00, 0x94]), // bl #0
        data: Buffer.alloc(16),
        symbols: [
          { name: "f", bind: STB_GLOBAL, type: STT_FUNC, section: ".text", value: 0n, size: 4n },
          { name: "ext_fn", bind: STB_GLOBAL, type: STT_NOTYPE, section: "UNDEF", value: 0n, size: 0n },
        ],
        textRelas: [{ offset: 0n, symIndex: 2, type: R_AARCH64_CALL26, addend: 0x2000_0000n }],
      });
      expectValidationError(() => emitElf64EtDyn(call26Overflow, { soname: "libx.so" }), "EELF_RELOC_OVERFLOW");

      // x86_64 PC32 signed 32-bit overflow (> ±2 GiB)
      const pc32Overflow = buildSyntheticEtRel({
        machine: EM_X86_64,
        text: Buffer.from([0x4c, 0x8d, 0x0d, 0, 0, 0, 0, 0xc3]),
        data: Buffer.alloc(16),
        symbols: [
          { name: "f", bind: STB_GLOBAL, type: STT_FUNC, section: ".text", value: 0n, size: 8n },
          { name: "d", bind: STB_LOCAL, type: STT_OBJECT, section: ".data", value: 0n, size: 16n },
        ],
        textRelas: [{ offset: 3n, symIndex: 2, type: R_X86_64_PC32, addend: 0x1_0000_0000n }],
      });
      expectValidationError(() => emitElf64EtDyn(pc32Overflow, { soname: "libx.so" }), "EELF_RELOC_OVERFLOW");
    });

    it("refuses invalid PT_TLS (p_memsz < p_filesz, bad align, PF_X), corrupt symbol versioning, and corrupt DWARF/.eh_frame", () => {
      const fullSo = emitElf64EtDyn(validBaseObj, {
        soname: "libfullcheck.so",
        needed: ["libc.so"],
        tls: {
          tdata: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]),
          tbssSize: 32,
          align: 16,
          symbols: [{ name: "tls_seed", offset: 0n, size: 8n }],
        },
        symbolVersioning: { versionName: "AMU_1.0" },
        emitEhFrame: true,
        emitDwarf: { sourceFile: "fullcheck.kotoba" },
      }).bytes;
      const rep = verifyElf64EtDyn(fullSo, {
        requireTls: true,
        requireVersioning: true,
        requireEhFrame: true,
        requireDwarf: true,
      });
      assert.ok(rep.tlsSegment !== null);
      assert.ok(rep.versioning !== null);
      assert.ok(rep.ehFrame !== null);
      assert.ok(rep.dwarf !== null);

      const phoff = Number(fullSo.readBigUInt64LE(32));
      const phnum = fullSo.readUInt16LE(56);
      const findTlsPhdrBase = (b: Buffer): number => {
        for (let i = 0; i < phnum; i++) {
          const base = phoff + i * 56;
          if (b.readUInt32LE(base) === PT_TLS) return base;
        }
        throw new Error("PT_TLS not found");
      };

      // PT_TLS p_memsz < p_filesz -> EELF_INVALID_TLS
      const badTlsSize = Buffer.from(fullSo);
      badTlsSize.writeBigUInt64LE(4n, findTlsPhdrBase(badTlsSize) + 40);
      expectValidationError(() => verifyElf64EtDyn(badTlsSize), "EELF_INVALID_TLS");

      // PT_TLS non-power-of-two alignment -> EELF_INVALID_TLS
      const badTlsAlign = Buffer.from(fullSo);
      badTlsAlign.writeBigUInt64LE(12n, findTlsPhdrBase(badTlsAlign) + 48);
      expectValidationError(() => verifyElf64EtDyn(badTlsAlign), "EELF_INVALID_TLS");

      // PT_TLS executable PF_X -> EELF_WX_VIOLATION
      const badTlsWx = Buffer.from(fullSo);
      badTlsWx.writeUInt32LE(PF_R | PF_X, findTlsPhdrBase(badTlsWx) + 4);
      expectValidationError(() => verifyElf64EtDyn(badTlsWx), "EELF_WX_VIOLATION");

      // Corrupt .gnu.version_d vd_hash -> EELF_INVALID_VERSIONING
      const badVerHash = Buffer.from(fullSo);
      const verdefSec = rep.sections.get(".gnu.version_d")!;
      badVerHash.writeUInt32LE(0xdeadbeef, Number(verdefSec.offset) + 8);
      expectValidationError(() => verifyElf64EtDyn(badVerHash), "EELF_INVALID_VERSIONING");

      // Corrupt .gnu.version unknown version index -> EELF_INVALID_VERSIONING
      const badVerNdx = Buffer.from(fullSo);
      const versymSec = rep.sections.get(".gnu.version")!;
      badVerNdx.writeUInt16LE(99, Number(versymSec.offset) + 2);
      expectValidationError(() => verifyElf64EtDyn(badVerNdx), "EELF_INVALID_VERSIONING");

      // Corrupt .eh_frame FDE CIE_pointer -> EELF_INVALID_UNWIND_DWARF
      const badEhFrame = Buffer.from(fullSo);
      const ehSec = rep.sections.get(".eh_frame")!;
      badEhFrame.writeUInt32LE(0x1234, Number(ehSec.offset) + 24 + 4);
      expectValidationError(() => verifyElf64EtDyn(badEhFrame), "EELF_INVALID_UNWIND_DWARF");

      // Corrupt .debug_info DWARF version -> EELF_INVALID_UNWIND_DWARF
      const badDwarf = Buffer.from(fullSo);
      const dbgSec = rep.sections.get(".debug_info")!;
      badDwarf.writeUInt16LE(99, Number(dbgSec.offset) + 4);
      expectValidationError(() => verifyElf64EtDyn(badDwarf), "EELF_INVALID_UNWIND_DWARF");
    });
  });

  describe("Wave 5B: PT_TLS, ELF Symbol Versioning, Multi-Module Resolution, DWARF v4 & .eh_frame", () => {
    it("emits and verifies PT_TLS (.tdata/.tbss) with R_X86_64_TPOFF64 and R_AARCH64_TLS_TPREL relocations", () => {
      // x86_64 Initial-Exec TLS: movq tls_counter@GOTTPOFF(%rip), %rax; movq %fs:(%rax), %rax; ret
      const x64Text = Buffer.from([0x48, 0x8b, 0x05, 0, 0, 0, 0, 0x64, 0x48, 0x8b, 0x00, 0xc3]);
      const x64Tdata = Buffer.alloc(16);
      x64Tdata.writeBigInt64LE(42n, 0);
      x64Tdata.writeBigInt64LE(99n, 8);
      const x64Obj = buildSyntheticEtRel({
        machine: EM_X86_64,
        text: x64Text,
        data: Buffer.alloc(16),
        tdata: x64Tdata,
        tbssSize: 48,
        symbols: [
          { name: "read_tls", bind: STB_GLOBAL, type: STT_FUNC, section: ".text", value: 0n, size: BigInt(x64Text.length) },
          { name: "tls_counter", bind: STB_GLOBAL, type: STT_TLS, section: ".tdata", value: 0n, size: 8n },
          { name: "tls_scratch", bind: STB_GLOBAL, type: STT_TLS, section: ".tbss", value: 0n, size: 16n },
        ],
        textRelas: [
          { offset: 3n, symIndex: 2, type: R_X86_64_GOTTPOFF, addend: -4n },
        ],
      });

      const x64Emitted = emitElf64EtDyn(x64Obj, {
        soname: "libamu_x64_tls.so",
        needed: ["libc.so"],
        tls: { align: 32 },
      });
      const x64Rep = verifyElf64EtDyn(x64Emitted.bytes, {
        expectedMachine: EM_X86_64,
        expectedSoname: "libamu_x64_tls.so",
        requireTls: true,
      });

      assert.ok(x64Rep.tlsSegment !== null);
      assert.equal(x64Rep.tlsSegment.filesz, 16n);
      assert.equal(x64Rep.tlsSegment.memsz, 64n);
      assert.ok(x64Rep.tlsSegment.memsz >= x64Rep.tlsSegment.filesz);
      assert.equal(x64Rep.tlsSegment.align, 32n);
      assert.equal(x64Rep.sections.has(".tdata"), true);
      assert.equal(x64Rep.sections.has(".tbss"), true);
      assert.equal(x64Rep.exportedSymbols.find((s) => s.name === "tls_counter")!.value, 0n);
      assert.equal(x64Rep.exportedSymbols.find((s) => s.name === "tls_scratch")!.value, 16n);
      assert.equal(
        x64Rep.relaDyn.some((r) => r.type === R_X86_64_TPOFF64 && r.symName === "tls_counter"),
        true,
      );
      // Confirm patched GOTTPOFF disp32 in .text points to exact TLS GOT slot
      const x64TextSec = x64Rep.sections.get(".text")!;
      const x64Disp = x64Emitted.bytes.readInt32LE(Number(x64TextSec.offset) + 3);
      assert.equal(x64TextSec.addr + 7n + BigInt(x64Disp), x64Emitted.tlsGotSlots.get("tls_counter")!);

      // AArch64 Initial-Exec TLS: adrp x0, :gottprel:tls_val; ldr x0, [x0, #:gottprel_lo12:tls_val]; ret
      const a64Text = Buffer.alloc(12);
      a64Text.writeUInt32LE(0x90000000, 0);
      a64Text.writeUInt32LE(0xf9400000, 4);
      a64Text.writeUInt32LE(0xd65f03c0, 8);
      const a64Obj = buildSyntheticEtRel({
        machine: EM_AARCH64,
        text: a64Text,
        data: Buffer.alloc(16),
        tdata: Buffer.from([7, 0, 0, 0, 0, 0, 0, 0]),
        tbssSize: 24,
        symbols: [
          { name: "read_tls_a64", bind: STB_GLOBAL, type: STT_FUNC, section: ".text", value: 0n, size: 12n },
          { name: "tls_val", bind: STB_GLOBAL, type: STT_TLS, section: ".tdata", value: 0n, size: 8n },
        ],
        textRelas: [
          { offset: 0n, symIndex: 2, type: R_AARCH64_TLSIE_ADR_GOTTPREL_PAGE21, addend: 0n },
          { offset: 4n, symIndex: 2, type: R_AARCH64_TLSIE_LD64_GOTTPREL_LO12_NC, addend: 0n },
        ],
      });
      const a64Emitted = emitElf64EtDyn(a64Obj, {
        soname: "libamu_a64_tls.so",
        needed: ["libc.so"],
      });
      const a64Rep = verifyElf64EtDyn(a64Emitted.bytes, {
        expectedMachine: EM_AARCH64,
        expectedSoname: "libamu_a64_tls.so",
        requireTls: true,
      });
      assert.ok(a64Rep.tlsSegment !== null);
      assert.equal(a64Rep.tlsSegment.filesz, 8n);
      assert.equal(a64Rep.tlsSegment.memsz, 40n); // 8 tdata aligned up to 16 tbss align + 24 tbss
      assert.equal(
        a64Rep.relaDyn.some((r) => r.type === R_AARCH64_TLS_TPREL && r.symName === "tls_val"),
        true,
      );
    });

    it("emits ELF Symbol Versioning (DT_VERSYM/DT_VERDEF/DT_VERNEED) and resolves multi-module .so graphs fail-closed", () => {
      withTempDir("amu-etdyn-ver-", (dir) => {
        const mathSrc = [
          "(ns mathlib (:export [add1 mul2]))",
          "(defn add1 [x :i64] :i64 (+ x 1))",
          "(defn mul2 [x :i64 y :i64] :i64 (* x y))",
          "",
        ].join("\n");
        const appSrc = [
          "(ns appmod (:export [compute]))",
          "(defn- extern-add1 [x :i64] :i64 0)",
          "(defn- extern-mul2 [x :i64 y :i64] :i64 0)",
          "(defn compute [x :i64] :i64 (extern-mul2 (extern-add1 x) 3))",
          "",
        ].join("\n");

        const mathObj = compileKotobaToEtRel(dir, "mathlib", mathSrc, "x86_64-aiueos-kernel-v1");
        const appObj = compileKotobaToEtRel(dir, "appmod", appSrc, "x86_64-aiueos-kernel-v1");

        const mathSo = emitElf64EtDyn(mathObj.objectBytes, {
          soname: "libamu_math.so",
          needed: ["libc.so"],
          symbolVersioning: {
            versionName: "AMU_MATH_1.0",
            extraVersions: [{ name: "AMU_MATH_1.1", parent: "AMU_MATH_1.0" }],
            symbolVersions: { add1: "AMU_MATH_1.0", mul2: "AMU_MATH_1.1" },
          },
        });
        const appSo = emitElf64EtDyn(appObj.objectBytes, {
          soname: "libamu_app.so",
          needed: ["libamu_math.so", "libc.so"],
          symbolVersioning: {
            versionName: "AMU_APP_1.0",
            neededVersions: [
              {
                library: "libamu_math.so",
                versions: ["AMU_MATH_1.0", "AMU_MATH_1.1"],
                symbols: { add1: "AMU_MATH_1.0", mul2: "AMU_MATH_1.1" },
              },
            ],
          },
        });

        const mathRep = verifyElf64EtDyn(mathSo.bytes, { requireVersioning: true });
        assert.equal(mathRep.dynamicTags.has(DT_VERSYM), true);
        assert.equal(mathRep.dynamicTags.has(DT_VERDEF), true);
        assert.equal(mathRep.dynamicTags.get(DT_VERDEFNUM)?.[0], 3n); // base + 1.0 + 1.1
        assert.equal(mathRep.versioning?.symbolVersions.get("add1")?.versionName, "AMU_MATH_1.0");
        assert.equal(mathRep.versioning?.symbolVersions.get("mul2")?.versionName, "AMU_MATH_1.1");

        const appRep = verifyElf64EtDyn(appSo.bytes, { requireVersioning: true });
        assert.equal(appRep.dynamicTags.has(DT_VERNEED), true);
        assert.equal(appRep.dynamicTags.get(DT_VERNEEDNUM)?.[0], 1n);

        // Multi-module resolution succeeds when versions match
        const graph = resolveMultiModuleEtDynGraph([mathSo.bytes, appSo.bytes]);
        assert.equal(graph.ok, true);
        assert.equal(graph.bindings.length, 2);
        const add1Bind = graph.bindings.find((b) => b.symbol === "add1")!;
        assert.equal(add1Bind.providerSoname, "libamu_math.so");
        assert.equal(add1Bind.requiredVersion, "AMU_MATH_1.0");
        assert.equal(add1Bind.providerVersion, "AMU_MATH_1.0");
        const mul2Bind = graph.bindings.find((b) => b.symbol === "mul2")!;
        assert.equal(mul2Bind.requiredVersion, "AMU_MATH_1.1");
        assert.equal(mul2Bind.providerVersion, "AMU_MATH_1.1");

        // Fail-closed refusal on version mismatch!
        const mismatchedApp = emitElf64EtDyn(appObj.objectBytes, {
          soname: "libamu_app_bad.so",
          needed: ["libamu_math.so", "libc.so"],
          symbolVersioning: {
            versionName: "AMU_APP_1.0",
            neededVersions: [
              {
                library: "libamu_math.so",
                versions: ["AMU_MATH_2.0"],
                symbols: { add1: "AMU_MATH_2.0" },
              },
            ],
          },
        });
        expectValidationError(
          () => resolveMultiModuleEtDynGraph([mathSo.bytes, mismatchedApp.bytes]),
          "EELF_INVALID_VERSIONING",
        );

        // Fail-closed refusal on missing provider module!
        expectValidationError(
          () => resolveMultiModuleEtDynGraph([appSo.bytes]),
          "EELF_INVALID_DYNAMIC",
        );
      });
    });

    it("emits DWARF v4 (.debug_info/.debug_abbrev) and .eh_frame (CIE+FDE) into ET_DYN and ET_REL and verifies with external tool", () => {
      withTempDir("amu-etdyn-dwarf-", (dir) => {
        const src = [
          "(ns dwarfprobe (:export [inc_x mul_xy]))",
          "(defn inc_x [x :i64] :i64 (+ x 1))",
          "(defn mul_xy [x :i64 y :i64] :i64 (* x y))",
          "",
        ].join("\n");

        const x64Obj = compileKotobaToEtRel(dir, "dwarfprobe_x64", src, "x86_64-aiueos-kernel-v1");
        const a64Obj = compileKotobaToEtRel(dir, "dwarfprobe_a64", src, "aarch64-aiueos-kernel-v1");

        // 1. ET_DYN with PT_TLS + Versioning + DWARF v4 + .eh_frame on x86_64
        const x64So = emitElf64EtDyn(x64Obj.objectBytes, {
          soname: "libamu_dwarf_x64.so",
          needed: ["libc.so"],
          tls: {
            tdata: Buffer.from([1, 0, 0, 0, 0, 0, 0, 0]),
            tbssSize: 16,
            align: 16,
            symbols: [{ name: "amu_tls_slot", offset: 0n, size: 8n }],
          },
          symbolVersioning: { versionName: "AMU_1.0" },
          emitEhFrame: true,
          emitDwarf: { sourceFile: "dwarfprobe.kotoba" },
        });
        const x64Rep = verifyElf64EtDyn(x64So.bytes, {
          expectedMachine: EM_X86_64,
          requireTls: true,
          requireVersioning: true,
          requireEhFrame: true,
          requireDwarf: true,
        });
        assert.equal(x64Rep.ehFrame!.cieCount, 1);
        assert.equal(x64Rep.ehFrame!.fdeCount, 2);
        assert.equal(x64Rep.dwarf!.version, 4);
        assert.equal(x64Rep.dwarf!.compileUnitName, "dwarfprobe.kotoba");
        assert.deepEqual(x64Rep.dwarf!.subprograms.map((s) => s.name).sort(), ["inc_x", "mul_xy"]);
        assert.deepEqual(x64Rep.dwarf!.variables, ["amu_tls_slot"]);

        // 2. ET_DYN with DWARF v4 + .eh_frame on AArch64
        const a64So = emitElf64EtDyn(a64Obj.objectBytes, {
          soname: "libamu_dwarf_a64.so",
          needed: ["libc.so"],
          emitEhFrame: true,
          emitDwarf: { sourceFile: "dwarfprobe_a64.kotoba" },
        });
        const a64Rep = verifyElf64EtDyn(a64So.bytes, {
          expectedMachine: EM_AARCH64,
          requireEhFrame: true,
          requireDwarf: true,
        });
        assert.equal(a64Rep.ehFrame!.fdeCount, 2);
        assert.deepEqual(a64Rep.dwarf!.subprograms.map((s) => s.name).sort(), ["inc_x", "mul_xy"]);

        // 3. ET_REL enriched with DWARF v4 + .eh_frame
        const x64ObjWithDwarf = attachDwarfAndEhFrameToEtRel(x64Obj.objectBytes, {
          sourceFile: "dwarfprobe_rel.kotoba",
        });
        const relParsed = parseElf64EtRel(x64ObjWithDwarf);
        assert.equal(relParsed.sectionsByName.has(".eh_frame"), true);
        assert.equal(relParsed.sectionsByName.has(".debug_abbrev"), true);
        assert.equal(relParsed.sectionsByName.has(".debug_info"), true);

        // 4. External tool inspection (readelf / objdump) on BOTH ET_DYN and ET_REL
        const soPath = path.join(dir, "libamu_dwarf_x64.so");
        const relPath = path.join(dir, "dwarfprobe_with_dwarf.o");
        writeFileSync(soPath, x64So.bytes);
        writeFileSync(relPath, x64ObjWithDwarf);

        const inspector = findExternalElfInspector();
        if (inspector) {
          if (inspector.kind === "readelf") {
            const out = execFileSync(inspector.bin, ["-S", "-l", "-V", "-wi", "-wf", soPath], { encoding: "utf8" });
            assert.match(out, /TLS/);
            assert.match(out, /AMU_1\.0/);
            assert.match(out, /DW_TAG_compile_unit/);
            assert.match(out, /inc_x/);
            assert.match(out, /mul_xy/);
            assert.match(out, /CIE/);
            assert.match(out, /FDE/);
          } else {
            const hdrOut = execFileSync(inspector.bin, ["-p", "-h", "-T", soPath], { encoding: "utf8" });
            assert.match(hdrOut, /TLS/);
            assert.match(hdrOut, /\.eh_frame/);
            assert.match(hdrOut, /\.debug_info/);
            assert.match(hdrOut, /\.debug_abbrev/);
            assert.match(hdrOut, /\.gnu\.version_d/);
            const framesOut = execFileSync(inspector.bin, ["--dwarf=frames", soPath], { encoding: "utf8" });
            assert.match(framesOut, /CIE/);
            assert.match(framesOut, /FDE/);
            assert.match(framesOut, /ZERO terminator/);
            const relFramesOut = execFileSync(inspector.bin, ["--dwarf=frames", relPath], { encoding: "utf8" });
            assert.match(relFramesOut, /CIE/);
            assert.match(relFramesOut, /FDE/);
            if (existsSync("/usr/bin/dwarfdump")) {
              const dbgOut = execFileSync("/usr/bin/dwarfdump", ["--debug-info", "--debug-abbrev", soPath], { encoding: "utf8" });
              assert.match(dbgOut, /DW_TAG_compile_unit/);
              assert.match(dbgOut, /dwarfprobe\.kotoba/);
              assert.match(dbgOut, /DW_TAG_subprogram/);
              assert.match(dbgOut, /inc_x/);
              assert.match(dbgOut, /mul_xy/);
              assert.match(dbgOut, /amu_tls_slot/);
              const verifyOut = execFileSync("/usr/bin/dwarfdump", ["--verify", soPath], { encoding: "utf8" });
              assert.match(verifyOut, /No errors/);
              const relDbgOut = execFileSync("/usr/bin/dwarfdump", ["--debug-info", relPath], { encoding: "utf8" });
              assert.match(relDbgOut, /dwarfprobe_rel\.kotoba/);
              assert.match(relDbgOut, /DW_TAG_subprogram/);
            }
          }
        }
      });
    });

    it("emits multi-module libamu_math.so (DT_VERDEF + PT_TLS GD __tls_get_addr) and libamu_app.so (DT_NEEDED + DT_VERNEED + libc.so PLT) with structural inspection", () => {
      withTempDir("amu-etdyn-multimod-", (dir) => {
        const mathSrc = [
          "(ns amu_math_mod (:export [math_add1 math_mul2]))",
          "(defn math_add1 [x :i64] :i64 (+ x 1))",
          "(defn math_mul2 [x :i64 y :i64] :i64 (* x y))",
          "",
        ].join("\n");
        const appSrc = [
          "(ns amu_app_mod (:export [app_compute app_tls_read app_tls_bump app_abs]))",
          "(defn- extern-math_add1 [x :i64] :i64 0)",
          "(defn- extern-math_mul2 [x :i64 y :i64] :i64 0)",
          "(defn- extern-amu_tls_acc_get [] :i64 0)",
          "(defn- extern-amu_tls_acc_add [delta :i64] :i64 0)",
          "(defn- extern-llabs [x :i64] :i64 0)",
          "(defn app_compute [x :i64 y :i64] :i64 (extern-math_mul2 (extern-math_add1 x) y))",
          "(defn app_tls_read [] :i64 (extern-amu_tls_acc_get))",
          "(defn app_tls_bump [d :i64] :i64 (extern-amu_tls_acc_add d))",
          "(defn app_abs [x :i64] :i64 (extern-llabs x))",
          "",
        ].join("\n");

        const mathObj = compileKotobaToEtRel(dir, "amu_math_mod", mathSrc, "x86_64-aiueos-kernel-v1");
        const appObj = compileKotobaToEtRel(dir, "amu_app_mod", appSrc, "x86_64-aiueos-kernel-v1");

        const tlsSeed = Buffer.alloc(8);
        tlsSeed.writeBigInt64LE(100n, 0);
        const mathSo = emitElf64EtDyn(mathObj.objectBytes, {
          soname: "libamu_math.so",
          needed: ["libc.so"],
          tls: {
            tdata: tlsSeed,
            tbssSize: 24,
            align: 16,
            symbols: [{ name: "amu_tls_acc", offset: 0n, size: 8n }],
            gdI64Accessors: [
              { tlsSymbol: "amu_tls_acc", getName: "amu_tls_acc_get", addName: "amu_tls_acc_add" },
            ],
          },
          symbolVersioning: { versionName: "AMU_MATH_1.0" },
          emitEhFrame: true,
          emitDwarf: { sourceFile: "amu_math_mod.kotoba" },
        });
        const appSo = emitElf64EtDyn(appObj.objectBytes, {
          soname: "libamu_app.so",
          needed: ["libamu_math.so", "libc.so"],
          symbolVersioning: {
            versionName: "AMU_APP_1.0",
            neededVersions: [
              {
                library: "libamu_math.so",
                versions: ["AMU_MATH_1.0"],
                symbols: {
                  math_add1: "AMU_MATH_1.0",
                  math_mul2: "AMU_MATH_1.0",
                  amu_tls_acc_get: "AMU_MATH_1.0",
                  amu_tls_acc_add: "AMU_MATH_1.0",
                },
              },
            ],
          },
          emitEhFrame: true,
          emitDwarf: { sourceFile: "amu_app_mod.kotoba" },
        });

        const mathRep = verifyElf64EtDyn(mathSo.bytes, {
          expectedMachine: EM_X86_64,
          expectedSoname: "libamu_math.so",
          requirePlt: true,
          requireRelro: true,
          requireTls: true,
          requireVersioning: true,
          requireEhFrame: true,
          requireDwarf: true,
        });
        assert.equal(mathRep.wxViolations, 0);
        assert.equal(mathRep.textRelocations, 0);
        assert.ok(mathSo.tlsGdSlots.has("amu_tls_acc"));
        assert.equal(
          mathRep.relaDyn.some((r) => r.type === R_X86_64_DTPMOD64 && r.symName === "amu_tls_acc"),
          true,
        );
        assert.equal(
          mathRep.relaDyn.some((r) => r.type === R_X86_64_DTPOFF64 && r.symName === "amu_tls_acc"),
          true,
        );
        assert.equal(
          mathRep.relaPlt.some((r) => r.type === R_X86_64_JUMP_SLOT && r.symName === "__tls_get_addr"),
          true,
        );
        assert.equal(mathRep.versioning?.symbolVersions.get("amu_tls_acc")?.versionName, "AMU_MATH_1.0");
        assert.equal(mathRep.versioning?.symbolVersions.get("amu_tls_acc_get")?.versionName, "AMU_MATH_1.0");
        assert.equal(mathRep.versioning?.symbolVersions.get("amu_tls_acc_add")?.versionName, "AMU_MATH_1.0");
        assert.equal(mathRep.ehFrame!.fdeCount, 4);

        const appRep = verifyElf64EtDyn(appSo.bytes, {
          expectedMachine: EM_X86_64,
          expectedSoname: "libamu_app.so",
          requirePlt: true,
          requireRelro: true,
          requireVersioning: true,
          requireEhFrame: true,
          requireDwarf: true,
        });
        assert.deepEqual(appRep.needed, ["libamu_math.so", "libc.so"]);
        assert.equal(appRep.wxViolations, 0);
        assert.equal(appRep.textRelocations, 0);
        assert.equal(appRep.relaPlt.some((r) => r.symName === "llabs"), true);
        assert.equal(appRep.relaPlt.some((r) => r.symName === "amu_tls_acc_get"), true);
        assert.equal(appRep.relaPlt.some((r) => r.symName === "amu_tls_acc_add"), true);
        assert.equal(appRep.versioning?.symbolVersions.get("math_add1")?.versionName, "AMU_MATH_1.0");
        assert.equal(appRep.versioning?.symbolVersions.get("llabs")?.versionName, null);

        const graph = resolveMultiModuleEtDynGraph([mathSo.bytes, appSo.bytes]);
        assert.equal(graph.ok, true);
        assert.equal(graph.bindings.length, 4);
        assert.deepEqual(
          graph.externalSystemBindings.map((b) => `${b.consumerSoname}:${b.symbol}`).sort(),
          ["libamu_app.so:llabs", "libamu_math.so:__tls_get_addr"],
        );

        // Fail-closed negative controls:
        // 1. gdI64Accessors referencing unknown/non-TLS symbol -> EELF_INVALID_TLS
        expectValidationError(
          () =>
            emitElf64EtDyn(mathObj.objectBytes, {
              soname: "libbad_tls.so",
              tls: {
                tdata: tlsSeed,
                gdI64Accessors: [{ tlsSymbol: "missing_tls", getName: "g", addName: "a" }],
              },
            }),
          "EELF_INVALID_TLS",
        );

        // 2. gdI64Accessors colliding with existing exported symbol -> EELF_INVALID_TLS
        expectValidationError(
          () =>
            emitElf64EtDyn(mathObj.objectBytes, {
              soname: "libbad_collide.so",
              tls: {
                tdata: tlsSeed,
                symbols: [{ name: "amu_tls_acc", offset: 0n, size: 8n }],
                gdI64Accessors: [{ tlsSymbol: "amu_tls_acc", getName: "math_add1", addName: "a" }],
              },
            }),
          "EELF_INVALID_TLS",
        );

        // 3. gdI64Accessors on AArch64 -> EELF_UNSUPPORTED_MACHINE
        const a64Obj = compileKotobaToEtRel(dir, "amu_math_a64", mathSrc, "aarch64-aiueos-kernel-v1");
        expectValidationError(
          () =>
            emitElf64EtDyn(a64Obj.objectBytes, {
              soname: "libbad_a64_gd.so",
              tls: {
                tdata: tlsSeed,
                symbols: [{ name: "amu_tls_acc", offset: 0n, size: 8n }],
                gdI64Accessors: [{ tlsSymbol: "amu_tls_acc", getName: "g", addName: "a" }],
              },
            }),
          "EELF_UNSUPPORTED_MACHINE",
        );

        // 4. Corrupt DTPMOD64 pointing at non-TLS symbol -> EELF_INVALID_TLS
        const badDtpmod = Buffer.from(mathSo.bytes);
        const relaDynSec = mathRep.sections.get(".rela.dyn")!;
        const dtpIdx = mathRep.relaDyn.findIndex((r) => r.type === R_X86_64_DTPMOD64);
        assert.ok(dtpIdx >= 0);
        const funcSymIdx = mathRep.dynsym.find((s) => s.name === "math_add1")!.index;
        badDtpmod.writeBigUInt64LE(
          (BigInt(funcSymIdx) << 32n) | BigInt(R_X86_64_DTPMOD64),
          Number(relaDynSec.offset) + dtpIdx * 24 + 8,
        );
        expectValidationError(() => verifyElf64EtDyn(badDtpmod), "EELF_INVALID_TLS");

        // 5. Missing DT_NEEDED library referenced by .gnu.version_r -> EELF_INVALID_VERSIONING
        const badVerNeed = Buffer.from(appSo.bytes);
        const dynOff = Number(appRep.dynamicSegment.offset);
        for (let off = 0; off < Number(appRep.dynamicSegment.filesz); off += 16) {
          if (badVerNeed.readBigInt64LE(dynOff + off) === DT_NEEDED) {
            // Point first DT_NEEDED to libc.so's string offset (dropping libamu_math.so)
            const libcNeedOff = badVerNeed.readBigUInt64LE(dynOff + off + 24);
            badVerNeed.writeBigUInt64LE(libcNeedOff, dynOff + off + 8);
            break;
          }
        }
        expectValidationError(() => verifyElf64EtDyn(badVerNeed), "EELF_INVALID_VERSIONING");

        // 6. External llvm-objdump / readelf structural check on both DSOs
        const mathPath = path.join(dir, "libamu_math.so");
        const appPath = path.join(dir, "libamu_app.so");
        writeFileSync(mathPath, mathSo.bytes);
        writeFileSync(appPath, appSo.bytes);
        const inspector = findExternalElfInspector();
        if (inspector) {
          if (inspector.kind === "readelf") {
            const mOut = execFileSync(inspector.bin, ["-h", "-l", "-V", "-d", "-r", mathPath], { encoding: "utf8" });
            assert.match(mOut, /TLS/);
            assert.match(mOut, /GNU_RELRO/);
            assert.match(mOut, /AMU_MATH_1\.0/);
            assert.match(mOut, /R_X86_64_DTPMOD64/);
            assert.match(mOut, /R_X86_64_DTPOFF64/);
            assert.match(mOut, /__tls_get_addr/);
            const aOut = execFileSync(inspector.bin, ["-d", "-V", "-r", appPath], { encoding: "utf8" });
            assert.match(aOut, /libamu_math\.so/);
            assert.match(aOut, /AMU_MATH_1\.0/);
            assert.match(aOut, /llabs/);
          } else {
            const mHdr = execFileSync(inspector.bin, ["-p", "-h", "-T", "-R", "-d", mathPath], { encoding: "utf8" });
            assert.match(mHdr, /TLS/);
            assert.match(mHdr, /RELRO/);
            assert.match(mHdr, /R_X86_64_DTPMOD64|R_X86_64_TLS/);
            assert.match(mHdr, /R_X86_64_DTPOFF64/);
            assert.match(mHdr, /__tls_get_addr/);
            assert.match(mHdr, /<amu_tls_acc_get>/);
            assert.match(mHdr, /<amu_tls_acc_add>/);
            const aHdr = execFileSync(inspector.bin, ["-p", "-T", "-R", appPath], { encoding: "utf8" });
            assert.match(aHdr, /NEEDED\s+libamu_math\.so/);
            assert.match(aHdr, /NEEDED\s+libc\.so/);
            assert.match(aHdr, /AMU_MATH_1\.0/);
            assert.match(aHdr, /R_X86_64_JUMP_SLOT\s+llabs/);
          }
        }
      });
    });
  });
});
