// Regression & negative-control test for KOTOBA-1047:
// aarch64-aiueos-kernel-v1 .bss / .high_bss array stubs (ADR 0385 / ADR 0387).
// Run: TMPDIR=... node --experimental-strip-types --test --test-concurrency=1 scripts/seed/amu-k1047-a64-bss.test.mts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const AMU_ROOT = path.join(ROOT, "seed/bootstrap/aarch64-macos/amu-full-root.macho");
const AARCH64_ONE_EXPORT_SHA256 = "d710bd0170d39382cce70b3ebd795c1cb54beee248f5a15e25b010842aa84181";

function sha256Hex(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function runRoot(work: string, args: readonly string[]): { status: number; stdout: string; stderr: string } {
  const fd = openSync(work, "r");
  try {
    const r = spawnSync(AMU_ROOT, [...args], {
      stdio: ["ignore", "pipe", "pipe", fd],
      encoding: "utf8",
      timeout: 60_000,
    });
    return { status: r.status ?? -1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  } finally {
    closeSync(fd);
  }
}

function parseCString(buf: Buffer, off: number): string {
  let end = off;
  while (end < buf.length && buf[end] !== 0) end += 1;
  return buf.subarray(off, end).toString("utf8");
}

interface ParsedElf {
  type: number;
  machine: number;
  phdrs: { type: number; flags: number; offset: number; filesz: number; memsz: number }[];
  secs: { name: string; type: number; flags: bigint; addr: bigint; offset: bigint; size: bigint; link: number; info: number; align: bigint; entsize: bigint }[];
  syms: { name: string; info: number; shndx: number; value: bigint; size: bigint }[];
  relas: { offset: bigint; sym: number; type: number; addend: bigint }[];
  text: Buffer;
}

function parseElf64(buf: Buffer): ParsedElf {
  assert.equal(buf.subarray(0, 4).toString("latin1"), "\x7fELF");
  assert.equal(buf[4], 2); // ELFCLASS64
  assert.equal(buf[5], 1); // ELFDATA2LSB
  const type = buf.readUInt16LE(16);
  const machine = buf.readUInt16LE(18);
  const phoff = Number(buf.readBigUInt64LE(32));
  const shoff = Number(buf.readBigUInt64LE(40));
  const phentsize = buf.readUInt16LE(54);
  const phnum = buf.readUInt16LE(56);
  const shentsize = buf.readUInt16LE(58);
  const shnum = buf.readUInt16LE(60);
  const shstrndx = buf.readUInt16LE(62);

  const phdrs = [];
  for (let i = 0; i < phnum; i += 1) {
    const o = phoff + i * phentsize;
    phdrs.push({
      type: buf.readUInt32LE(o),
      flags: buf.readUInt32LE(o + 4),
      offset: Number(buf.readBigUInt64LE(o + 8)),
      filesz: Number(buf.readBigUInt64LE(o + 32)),
      memsz: Number(buf.readBigUInt64LE(o + 40)),
    });
  }

  const shstrOff = Number(buf.readBigUInt64LE(shoff + shstrndx * shentsize + 24));
  const secs = [];
  for (let i = 0; i < shnum; i += 1) {
    const o = shoff + i * shentsize;
    secs.push({
      name: parseCString(buf, shstrOff + buf.readUInt32LE(o)),
      type: buf.readUInt32LE(o + 4),
      flags: buf.readBigUInt64LE(o + 8),
      addr: buf.readBigUInt64LE(o + 16),
      offset: buf.readBigUInt64LE(o + 24),
      size: buf.readBigUInt64LE(o + 32),
      link: buf.readUInt32LE(o + 40),
      info: buf.readUInt32LE(o + 44),
      align: buf.readBigUInt64LE(o + 48),
      entsize: buf.readBigUInt64LE(o + 56),
    });
  }

  const symSec = secs.find((s) => s.name === ".symtab");
  const strSec = secs.find((s) => s.name === ".strtab");
  const syms = [];
  if (symSec && strSec) {
    const strOff = Number(strSec.offset);
    for (let o = Number(symSec.offset); o < Number(symSec.offset + symSec.size); o += 24) {
      syms.push({
        name: parseCString(buf, strOff + buf.readUInt32LE(o)),
        info: buf[o + 4],
        shndx: buf.readUInt16LE(o + 6),
        value: buf.readBigUInt64LE(o + 8),
        size: buf.readBigUInt64LE(o + 16),
      });
    }
  }

  const relaSec = secs.find((s) => s.name === ".rela.text");
  const relas = [];
  if (relaSec) {
    for (let o = Number(relaSec.offset); o < Number(relaSec.offset + relaSec.size); o += 24) {
      const info = buf.readBigUInt64LE(o + 8);
      relas.push({
        offset: buf.readBigUInt64LE(o),
        sym: Number(info >> 32n),
        type: Number(info & 0xffffffffn),
        addend: buf.readBigInt64LE(o + 16),
      });
    }
  }

  const textSec = secs.find((s) => s.name === ".text");
  const text = textSec ? buf.subarray(Number(textSec.offset), Number(textSec.offset + textSec.size)) : Buffer.alloc(0);
  return { type, machine, phdrs, secs, syms, relas, text };
}

function refusedSrc(decl: string, call: string, params = "x :i64"): string {
  return `(ns r (:export [f]))\n(defn- extern-sink [a :i64] :i64 0)\n${decl}\n(defn f [${params}] :i64 ${call})\n`;
}

function oneStub(name: string, body = "0", params = ""): string {
  return refusedSrc(`(defn- ${name} [${params}] :i64 ${body})`, `(extern-sink (${name}${params ? " x" : ""}))`);
}

describe("KOTOBA-1047: aarch64-aiueos-kernel-v1 .bss / .high_bss arrays", () => {
  it("emits valid ET_REL EM_AARCH64 with .bss/.high_bss sections, ADRP+ADD relocs, shifted CALL26, and byte-identical no-array output", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-k1047-"));
    try {
      const pos = [
        "(ns arrays (:export [f g]))",
        "(defn- extern-memset [p :i64 v :i64 n :i64] :i64 0)",
        "(defn- bss-addr-0-1280 [] :i64 0)",
        "(defn- bss-addr-1-24 [] :i64 0)",
        "(defn- highbss-addr-0-1536 [] :i64 0)",
        "(defn f [x :i64 i :i64] :i64 (let [w (kernel-store-u8-4k (bss-addr-0-1280) 1280 i x) s (kernel-subregion (bss-addr-1-24) 24 0 16) v (kernel-load-u8 s 16 0)] (+ (+ w v) (+ (extern-memset (bss-addr-0-1280) x 1280) (extern-memset (bss-addr-1-24) 0 24)))))",
        "(defn g [i :i64] :i64 (let [w (kernel-store-u16-16k (highbss-addr-0-1536) 1536 i 7) v (kernel-load-u16-16k (highbss-addr-0-1536) 1536 i)] (+ (+ w v) (extern-memset (highbss-addr-0-1536) 0 1536))))",
      ].join("\n") + "\n";
      writeFileSync(path.join(work, "arrays.kotoba"), pos);
      const r = runRoot(work, ["compile", "arrays.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--output", "arrays.o"]);
      assert.equal(r.status, 0, r.stderr);
      const elf = parseElf64(readFileSync(path.join(work, "arrays.o")));
      assert.equal(elf.type, 1); // ET_REL
      assert.equal(elf.machine, 183); // EM_AARCH64
      assert.deepEqual(
        elf.secs.map((s) => s.name),
        ["", ".text", ".data", ".rela.text", ".symtab", ".strtab", ".shstrtab", ".bss", ".high_bss"],
      );
      assert.equal(elf.secs[7].type, 8); // SHT_NOBITS
      assert.equal(elf.secs[7].flags, 3n); // SHF_WRITE | SHF_ALLOC
      assert.equal(elf.secs[7].size, 1312n); // align16(1280) + align16(24)
      assert.equal(elf.secs[7].align, 16n);
      assert.equal(elf.secs[8].type, 8);
      assert.equal(elf.secs[8].flags, 3n);
      assert.equal(elf.secs[8].size, 1536n);
      assert.equal(elf.secs[8].align, 16n);
      assert.equal(elf.secs[4].info, 4); // sh_info = first global after null, context, .bss, .high_bss
      assert.equal(elf.syms[2].info, 0x03);
      assert.equal(elf.syms[2].shndx, 7);
      assert.equal(elf.syms[3].info, 0x03);
      assert.equal(elf.syms[3].shndx, 8);
      assert.deepEqual(elf.syms.slice(4).map((s) => s.name), ["f", "g", "memset"]);

      const ctxAdrp = elf.relas.filter((x) => x.type === 275 && x.sym === 1);
      const ctxAdd = elf.relas.filter((x) => x.type === 277 && x.sym === 1);
      assert.equal(ctxAdrp.length, 2); // 1 per export shim (f, g)
      assert.equal(ctxAdd.length, 2);
      const adrp = elf.relas.filter((x) => x.type === 275 && x.sym !== 1); // R_AARCH64_ADR_PREL_PG_HI21 (arrays)
      const addLo = elf.relas.filter((x) => x.type === 277 && x.sym !== 1); // R_AARCH64_ADD_ABS_LO12_NC (arrays)
      const calls = elf.relas.filter((x) => x.type === 283); // R_AARCH64_CALL26
      assert.equal(adrp.length, 7);
      assert.equal(addLo.length, 7);
      assert.equal(calls.length, 3);
      for (const c of calls) {
        assert.equal(c.sym, 6); // shifted past 2 local section symbols
        assert.equal(c.addend, 0n);
      }
      const pairs = new Set(adrp.map((x) => `${x.sym}:${x.addend}`));
      assert.deepEqual(pairs, new Set(["2:0", "2:1280", "3:0"]));
      for (let i = 0; i < adrp.length; i += 1) {
        assert.equal(addLo[i].sym, adrp[i].sym);
        assert.equal(addLo[i].addend, adrp[i].addend);
        assert.equal(addLo[i].offset, adrp[i].offset + 4n);
      }

      // Check ET_DYN (--artifact shared)
      const dynRes = runRoot(work, ["compile", "arrays.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--artifact", "shared", "--output", "arrays.so"]);
      assert.equal(dynRes.status, 0, dynRes.stderr);
      const so = parseElf64(readFileSync(path.join(work, "arrays.so")));
      assert.equal(so.type, 3); // ET_DYN
      assert.equal(so.machine, 183);
      assert.ok(so.secs.some((s) => s.name === ".bss" && s.size === 1312n));
      assert.ok(so.secs.some((s) => s.name === ".high_bss" && s.size === 1536n));
      const rw = so.phdrs.find((p) => p.type === 1 && p.flags === 6);
      assert.ok(rw && rw.memsz > rw.filesz);
      // Verify patched ADRP x9 + ADD x9, x9, #lo12 instructions exist in ET_DYN .text
      let adrpHits = 0;
      for (let off = 0; off + 8 <= so.text.length; off += 4) {
        const w0 = so.text.readUInt32LE(off);
        const w1 = so.text.readUInt32LE(off + 4);
        if (((w0 & 0x9f00001f) >>> 0) === 0x90000009 && ((w1 & 0xffc003ff) >>> 0) === 0x91000129) adrpHits += 1;
      }
      assert.ok(adrpHits >= 7, `expected >= 7 patched ADRP/ADD x9 pairs, got ${adrpHits}`);

      // Byte-identity for no-array object
      writeFileSync(path.join(work, "one_a64.kotoba"), "(ns a64one (:export [f]))\n(defn f [x :i64] :i64 (+ x 1))\n");
      const oneRes = runRoot(work, ["compile", "one_a64.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--artifact", "object", "--output", "one_a64.o", "--fuel", "1024"]);
      assert.equal(oneRes.status, 0, oneRes.stderr);
      assert.equal(sha256Hex(readFileSync(path.join(work, "one_a64.o"))), AARCH64_ONE_EXPORT_SHA256);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("refuses malformed stubs (E7102), unsafe windows/arithmetic (E7106), and arm64-ios dylib arrays (E7102) without writing output", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-k1047-neg-"));
    try {
      const cases7102: [string, string][] = [
        ["k-8", oneStub("bss-addr-8-16")],
        ["n-not-multiple-of-8", oneStub("bss-addr-0-12")],
        ["n-too-large", oneStub("bss-addr-0-65544")],
        ["n-leading-zero", oneStub("bss-addr-0-016")],
        ["n-missing", oneStub("bss-addr-0-")],
        ["high-k-two-digits", oneStub("highbss-addr-10-16")],
        ["with-param", oneStub("bss-addr-0-16", "0", "v :i64")],
        ["body-not-zero", oneStub("bss-addr-0-16", "7", "")],
        ["two-sizes", refusedSrc("(defn- bss-addr-0-16 [] :i64 0)\n(defn- bss-addr-0-32 [] :i64 0)", "(+ (extern-sink (bss-addr-0-16)) (extern-sink (bss-addr-0-32)))")],
      ];
      for (const [name, src] of cases7102) {
        writeFileSync(path.join(work, `${name}.kotoba`), src);
        const out = `${name}.o`;
        const r = runRoot(work, ["compile", `${name}.kotoba`, "--target", "aarch64-aiueos-kernel-v1", "--output", out]);
        assert.equal(r.status, 1, `${name}: expected rc=1, got ${r.status}`);
        assert.match(r.stderr, /E7102/, `${name}: ${r.stderr}`);
        assert.equal(existsSync(path.join(work, out)), false, `${name}: wrote output`);
      }

      const cases7106: [string, string][] = [
        ["param-length", "(ns r (:export [f]))\n(defn- bss-addr-0-64 [] :i64 0)\n(defn f [i :i64 n :i64] :i64 (kernel-load-u8 (bss-addr-0-64) n i))\n"],
        ["wrong-literal", "(ns r (:export [f]))\n(defn- bss-addr-0-64 [] :i64 0)\n(defn f [i :i64] :i64 (kernel-load-u8 (bss-addr-0-64) 128 i))\n"],
        ["arithmetic", "(ns r (:export [f]))\n(defn- bss-addr-0-64 [] :i64 0)\n(defn f [i :i64] :i64 (kernel-load-u8 (+ (bss-addr-0-64) 1) 64 i))\n"],
      ];
      for (const [name, src] of cases7106) {
        writeFileSync(path.join(work, `${name}.kotoba`), src);
        const out = `${name}.o`;
        const r = runRoot(work, ["compile", `${name}.kotoba`, "--target", "aarch64-aiueos-kernel-v1", "--output", out]);
        assert.equal(r.status, 1, `${name}: expected rc=1, got ${r.status}`);
        assert.match(r.stderr, /E7106/, `${name}: ${r.stderr}`);
        assert.equal(existsSync(path.join(work, out)), false, `${name}: wrote output`);
      }

      writeFileSync(path.join(work, "ios_arr.kotoba"), "(ns r (:export [f]))\n(defn- bss-addr-0-64 [] :i64 0)\n(defn f [i :i64] :i64 (kernel-load-u8 (bss-addr-0-64) 64 i))\n");
      const ios = runRoot(work, ["compile", "ios_arr.kotoba", "--target", "arm64-ios", "--artifact", "dylib", "--output", "ios_arr.dylib"]);
      assert.equal(ios.status, 1, `ios: expected rc=1, got ${ios.status}`);
      assert.match(ios.stderr, /E7102/, `ios: ${ios.stderr}`);
      assert.equal(existsSync(path.join(work, "ios_arr.dylib")), false, "ios: wrote output");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
