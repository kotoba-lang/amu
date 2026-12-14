// Wave 1 native verification suite (KOTOBA-1045 / KOTOBA-988):
// AC1 (:document nesting >= 32), AC2 (string-byte-at / string-to-utf8),
// AC3 (document-set-at), AC4 (multi-module reader diagnostic fidelity),
// AC7 (run --source-path), DefCID incremental cache, and ELF64 DWARF .debug_line + .symtab.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  buildWithDefCidCache,
  computeDefCidCacheKey,
  computeNativeDefCids,
  runBenchmark,
  runNativeRoot,
  sha256Hex,
  verifyAndReadCacheEntry,
} from "./defcid-cache-bench.mts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const AMU_CLI = path.join(REPO_ROOT, "bin/amu");
const AMU_ROOT = path.join(REPO_ROOT, "seed/bootstrap/aarch64-macos/amu-full-root.macho");

function runAmu(args: readonly string[], cwd: string): { status: number; stdout: string; stderr: string } {
  const r = spawnSync(AMU_CLI, [...args], {
    cwd,
    env: { PATH: "/usr/bin:/bin", LANG: "C" },
    encoding: "utf8",
    timeout: 120_000,
  });
  return {
    status: r.status ?? -1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

interface ParsedElfSection {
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
}

interface ParsedElfSymbol {
  readonly name: string;
  readonly bind: number;
  readonly type: number;
  readonly shndx: number;
  readonly value: bigint;
  readonly size: bigint;
}

interface ParsedDebugLine {
  readonly version: number;
  readonly unitLength: number;
  readonly headerLength: number;
  readonly fileName: string;
  readonly rows: readonly { address: bigint; line: number }[];
}

function readSleb128(buf: Buffer, offset: number): { value: number; next: number } {
  let result = 0;
  let shift = 0;
  let byte = 0;
  let pos = offset;
  do {
    if (pos >= buf.length) throw new Error("EDWARF truncated SLEB128");
    byte = buf[pos++];
    result |= (byte & 0x7f) << shift;
    shift += 7;
  } while ((byte & 0x80) !== 0);
  if (shift < 32 && (byte & 0x40) !== 0) {
    result |= -(1 << shift);
  }
  return { value: result, next: pos };
}

function parseStaticElfMetadata(elf: Buffer): {
  machine: number;
  sections: Map<string, ParsedElfSection>;
  symbols: ParsedElfSymbol[];
  debugLine: ParsedDebugLine;
} {
  if (elf.length < 64 || !elf.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) {
    throw new Error("EELF invalid ELF magic");
  }
  if (elf[4] !== 2 || elf[5] !== 1) throw new Error("EELF expected ELF64 LE");
  const machine = elf.readUInt16LE(18);
  const shoff = Number(elf.readBigUInt64LE(40));
  const shentsize = elf.readUInt16LE(58);
  const shnum = elf.readUInt16LE(60);
  const shstrndx = elf.readUInt16LE(62);
  if (shentsize !== 64 || shnum < 7 || shstrndx >= shnum) {
    throw new Error(`EELF malformed section header metadata: shentsize=${shentsize} shnum=${shnum} shstrndx=${shstrndx}`);
  }
  if (shoff <= 0 || shoff + shnum * shentsize > elf.length) {
    throw new Error("EELF section header table out of bounds");
  }
  const rawSections: Omit<ParsedElfSection, "name">[] = [];
  const nameOffsets: number[] = [];
  for (let i = 0; i < shnum; i++) {
    const base = shoff + i * 64;
    nameOffsets.push(elf.readUInt32LE(base));
    const sec = {
      type: elf.readUInt32LE(base + 4),
      flags: elf.readBigUInt64LE(base + 8),
      addr: elf.readBigUInt64LE(base + 16),
      offset: elf.readBigUInt64LE(base + 24),
      size: elf.readBigUInt64LE(base + 32),
      link: elf.readUInt32LE(base + 40),
      info: elf.readUInt32LE(base + 44),
      align: elf.readBigUInt64LE(base + 48),
      entsize: elf.readBigUInt64LE(base + 56),
    };
    if (Number(sec.offset) + Number(sec.size) > elf.length) {
      throw new Error(`EELF section ${i} exceeds file length`);
    }
    rawSections.push(sec);
  }
  const shstr = rawSections[shstrndx];
  const shstrBuf = elf.subarray(Number(shstr.offset), Number(shstr.offset) + Number(shstr.size));
  const readCStr = (buf: Buffer, off: number): string => {
    if (off >= buf.length) throw new Error("EELF string offset out of bounds");
    const nul = buf.indexOf(0, off);
    if (nul < 0) throw new Error("EELF unterminated string");
    return buf.subarray(off, nul).toString("utf8");
  };

  const sections = new Map<string, ParsedElfSection>();
  for (let i = 0; i < shnum; i++) {
    const name = readCStr(shstrBuf, nameOffsets[i]);
    sections.set(name, { name, ...rawSections[i] });
  }

  const symSec = sections.get(".symtab");
  const strSec = sections.get(".strtab");
  const dbgSec = sections.get(".debug_line");
  if (!symSec || !strSec || !dbgSec) {
    throw new Error("EELF missing .symtab, .strtab, or .debug_line");
  }
  if (symSec.entsize !== 24n || Number(symSec.size) % 24 !== 0) {
    throw new Error("EELF invalid .symtab entsize or alignment");
  }

  const strBuf = elf.subarray(Number(strSec.offset), Number(strSec.offset) + Number(strSec.size));
  const symCount = Number(symSec.size) / 24;
  if (symSec.info < 1 || symSec.info > symCount) {
    throw new Error("EELF invalid .symtab sh_info");
  }
  const symbols: ParsedElfSymbol[] = [];
  for (let i = 0; i < symCount; i++) {
    const base = Number(symSec.offset) + i * 24;
    const stName = elf.readUInt32LE(base);
    const stInfo = elf[base + 4];
    const bind = stInfo >> 4;
    const type = stInfo & 0xf;
    const shndx = elf.readUInt16LE(base + 6);
    const value = elf.readBigUInt64LE(base + 8);
    const size = elf.readBigUInt64LE(base + 16);
    if (i < symSec.info && bind !== 0) {
      throw new Error(`EELF non-LOCAL symbol at index ${i} < sh_info ${symSec.info}`);
    }
    if (i >= symSec.info && bind === 0) {
      throw new Error(`EELF LOCAL symbol at index ${i} >= sh_info ${symSec.info}`);
    }
    symbols.push({
      name: readCStr(strBuf, stName),
      bind,
      type,
      shndx,
      value,
      size,
    });
  }

  const dl = elf.subarray(Number(dbgSec.offset), Number(dbgSec.offset) + Number(dbgSec.size));
  if (dl.length < 28) throw new Error("EDWARF .debug_line too short");
  const unitLength = dl.readUInt32LE(0);
  if (unitLength + 4 !== dl.length) {
    throw new Error(`EDWARF unit_length mismatch: ${unitLength} + 4 != ${dl.length}`);
  }
  const version = dl.readUInt16LE(4);
  if (version !== 4) throw new Error(`EDWARF unsupported version ${version}`);
  const headerLength = dl.readUInt32LE(6);
  const progStart = 10 + headerLength;
  if (progStart > dl.length) throw new Error("EDWARF header_length exceeds unit");

  // Parse include_directories (1 byte 0x00) + first file_names entry
  const opcodeBase = dl[15];
  const stdLensEnd = 16 + (opcodeBase - 1);
  if (dl[stdLensEnd] !== 0) throw new Error("EDWARF unexpected include_directories");
  const fnStart = stdLensEnd + 1;
  const fnEnd = dl.indexOf(0, fnStart);
  if (fnEnd < 0 || fnEnd >= progStart) throw new Error("EDWARF malformed file_names table");
  const fileName = dl.subarray(fnStart, fnEnd).toString("utf8");

  let pos = progStart;
  let address = 0n;
  let line = 1;
  let ended = false;
  const rows: { address: bigint; line: number }[] = [];
  while (pos < dl.length) {
    const op = dl[pos++];
    if (op === 0) {
      if (pos >= dl.length) throw new Error("EDWARF truncated extended opcode");
      const extLen = dl[pos++];
      if (pos + extLen > dl.length) throw new Error("EDWARF extended opcode out of bounds");
      const sub = dl[pos];
      if (sub === 1) {
        ended = true;
      } else if (sub === 2) {
        if (extLen !== 9) throw new Error("EDWARF bad DW_LNE_set_address length");
        address = dl.readBigUInt64LE(pos + 1);
      } else {
        throw new Error(`EDWARF unsupported extended opcode ${sub}`);
      }
      pos += extLen;
    } else if (op === 1) {
      rows.push({ address, line });
    } else if (op === 3) {
      const { value, next } = readSleb128(dl, pos);
      line += value;
      pos = next;
    } else {
      throw new Error(`EDWARF unsupported opcode ${op}`);
    }
  }
  if (!ended) throw new Error("EDWARF missing DW_LNE_end_sequence");

  return {
    machine,
    sections,
    symbols,
    debugLine: { version, unitLength, headerLength, fileName, rows },
  };
}

describe("Amu Maturity 90+ Wave 1 (AC1-AC7, DefCID Cache, DWARF)", () => {
  it("AC1: raises :document nesting limit to 32 while failing closed at depth 33", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "amu-ac1-"));
    try {
      // 12-level kotoba/oac/v1-like tree + exact depth-32 boundary
      const positive = path.join(tmp, "ac1_pos.kotoba");
      writeFileSync(
        positive,
        `(ns ac1-pos (:export [main]))
(defn- wrap-vec [depth :i64 leaf :document] :document
  (loop [i 0 acc leaf]
    (if (>= i depth) acc
      (recur (+ i 1) (document-vector acc)))))
(defn- wrap-map [depth :i64 leaf :document] :document
  (loop [i 0 acc leaf]
    (if (>= i depth) acc
      (recur (+ i 1) (document-map :child acc)))))
(defn main [] :i64
  (let [oac12 (wrap-map 12 (document-i64 42))
        rt12 (document-read (document-print oac12))
        v32 (wrap-vec 32 (document-null))
        rt32 (document-read (document-print v32))]
    (if (and (document-equal? oac12 rt12)
             (document-equal? v32 rt32))
      42
      -1)))
`,
        "utf8",
      );
      const chk = runAmu(["check", positive], tmp);
      assert.equal(chk.status, 0, chk.stderr);
      const run = runAmu(["run", positive], tmp);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout.trim(), "42");

      // Negative: depth 33 must trap fail-closed
      const negative = path.join(tmp, "ac1_neg.kotoba");
      writeFileSync(
        negative,
        `(ns ac1-neg (:export [main]))
(defn- wrap-vec [depth :i64 leaf :document] :document
  (loop [i 0 acc leaf]
    (if (>= i depth) acc
      (recur (+ i 1) (document-vector acc)))))
(defn main [] :i64
  (string-length (document-print (wrap-vec 33 (document-null)))))
`,
        "utf8",
      );
      const negChk = runAmu(["check", negative], tmp);
      assert.equal(negChk.status, 0, negChk.stderr);
      const negRun = runAmu(["run", negative], tmp);
      assert.notEqual(negRun.status, 0, "depth 33 must trap fail-closed");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("AC2: lowers string-byte-at and string-to-utf8 across ASCII/UTF-8 and traps OOB", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "amu-ac2-"));
    try {
      const positive = path.join(tmp, "ac2_pos.kotoba");
      writeFileSync(
        positive,
        `(ns ac2-pos (:export [main]))
(defn main [] :i64
  (let [s "Aé日😀"
        bs (string-to-utf8 s)
        n (bytes-count bs)
        all-match (loop [i 0 ok true]
                    (if (>= i n) ok
                      (recur (+ i 1) (and ok (= (string-byte-at s i) (bytes-at bs i))))))]
    (if (and (= n 10)
             all-match
             (= (string-byte-at s 0) 65)
             (= (string-byte-at s 1) 195)
             (= (string-byte-at s 2) 169)
             (= (string-byte-at s 3) 230)
             (= (string-byte-at s 4) 151)
             (= (string-byte-at s 5) 165)
             (= (string-byte-at s 6) 240)
             (= (string-byte-at s 7) 159)
             (= (string-byte-at s 8) 152)
             (= (string-byte-at s 9) 128))
      42
      -1)))
`,
        "utf8",
      );
      const chk = runAmu(["check", positive], tmp);
      assert.equal(chk.status, 0, chk.stderr);
      const run = runAmu(["run", positive], tmp);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout.trim(), "42");

      // Negative: OOB index traps fail-closed
      for (const badIdx of ["-1", "3"]) {
        const neg = path.join(tmp, `ac2_neg_${badIdx}.kotoba`);
        writeFileSync(
          neg,
          `(ns ac2-neg (:export [main]))\n(defn main [] :i64 (string-byte-at "abc" ${badIdx}))\n`,
          "utf8",
        );
        const r = runAmu(["run", neg], tmp);
        assert.notEqual(r.status, 0, `string-byte-at OOB ${badIdx} must trap`);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("AC3: lowers document-set-at on canonical sets and traps on non-sets", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "amu-ac3-"));
    try {
      const positive = path.join(tmp, "ac3_pos.kotoba");
      writeFileSync(
        positive,
        `(ns ac3-pos (:export [main]))
(defn main [] :i64
  (let [s (document-set (document-i64 30) (document-i64 10) (document-i64 20))
        e0 (document-set-at s 0)
        e1 (document-set-at s 1)
        e2 (document-set-at s 2)
        e3 (document-set-at s 3)
        eneg (document-set-at s -1)
        empty (document-set-at (document-set) 0)]
    (if (and (option-some?-of [:option :document] e0)
             (option-some?-of [:option :document] e1)
             (option-some?-of [:option :document] e2)
             (not (option-some?-of [:option :document] e3))
             (not (option-some?-of [:option :document] eneg))
             (not (option-some?-of [:option :document] empty))
             (document-equal? (option-value-of [:option :document] e0 (document-null)) (document-i64 10))
             (document-equal? (option-value-of [:option :document] e1 (document-null)) (document-i64 20))
             (document-equal? (option-value-of [:option :document] e2 (document-null)) (document-i64 30)))
      42
      -1)))
`,
        "utf8",
      );
      const chk = runAmu(["check", positive], tmp);
      assert.equal(chk.status, 0, chk.stderr);
      const run = runAmu(["run", positive], tmp);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout.trim(), "42");

      // Negative: calling document-set-at on a vector must trap fail-closed
      const neg = path.join(tmp, "ac3_neg.kotoba");
      writeFileSync(
        neg,
        `(ns ac3-neg (:export [main]))
(defn main [] :i64
  (if (option-some?-of [:option :document] (document-set-at (document-vector (document-i64 1)) 0)) 1 0))
`,
        "utf8",
      );
      const negRun = runAmu(["run", neg], tmp);
      assert.notEqual(negRun.status, 0, "document-set-at on non-set must trap");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("AC4: preserves exact reader error E1101 + file context in multi-module check/compile", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "amu-ac4-"));
    try {
      const srcDir = path.join(tmp, "src");
      mkdirSync(path.join(srcDir, "lib"), { recursive: true });
      const utilPath = path.join(srcDir, "lib/util.kotoba");
      const entryBadPath = path.join(srcDir, "app.kotoba");
      writeFileSync(
        utilPath,
        "(ns lib.util (:export [add1]))\n(defn add1 [x :i64] :i64 (+ x 1))\n",
        "utf8",
      );
      writeFileSync(
        entryBadPath,
        "(ns app (:require [lib.util :as u]) (:export [main]))\n(defn main [] :i64 (u/add1 41)))\n",
        "utf8",
      );

      // 1. Entry file E1101 under --source-path must NOT collapse into E6015
      const rEntry = runAmu(["check", entryBadPath, "--source-path", srcDir], tmp);
      assert.equal(rEntry.status, 1);
      assert.match(rEntry.stderr, /E1101/, `expected E1101, got: ${rEntry.stderr}`);
      assert.doesNotMatch(rEntry.stderr, /E6015/, `must not collapse into E6015: ${rEntry.stderr}`);

      // 2. Imported dependency E1101 must preserve E1101 + dependency path
      const entryGoodPath = path.join(srcDir, "good_app.kotoba");
      const badDepPath = path.join(srcDir, "lib/bad_dep.kotoba");
      writeFileSync(
        badDepPath,
        "(ns lib.bad-dep (:export [f]))\n(defn f [x :i64] :i64 (+ x 1)))\n",
        "utf8",
      );
      writeFileSync(
        entryGoodPath,
        "(ns good-app (:require [lib.bad-dep :as b]) (:export [main]))\n(defn main [] :i64 (b/f 41))\n",
        "utf8",
      );
      const rDep = runAmu(["check", entryGoodPath, "--source-path", srcDir], tmp);
      assert.equal(rDep.status, 1);
      assert.match(rDep.stderr, /E1101/, `expected E1101 for dependency, got: ${rDep.stderr}`);
      assert.doesNotMatch(rDep.stderr, /E6015/, `must not collapse into E6015: ${rDep.stderr}`);

      // 3. Negative fail-closed: tampered --source-lock on syntax-error entry must STILL refuse E6015
      const badLockPath = path.join(tmp, "tampered.ksl");
      const wrongHash = "0".repeat(64);
      writeFileSync(
        badLockPath,
        `KSL2\nentry src/app.kotoba\nmodule app src/app.kotoba\nmodule lib.util src/lib/util.kotoba\nfile ${wrongHash} src/app.kotoba\nfile ${sha256Hex(readFileSync(utilPath))} src/lib/util.kotoba\n`,
        "utf8",
      );
      const rTampered = runNativeRoot(AMU_ROOT, tmp, [
        "check",
        "src/app.kotoba",
        "--source-lock",
        "tampered.ksl",
      ]);
      assert.equal(rTampered.status, 1);
      assert.match(rTampered.stderr, /E6015/, `tampered lock must still refuse E6015: ${rTampered.stderr}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("AC7: supports deterministic verified run --source-path and fails closed on invalid inputs", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "amu-ac7-"));
    try {
      const r1 = path.join(tmp, "r1");
      const r2 = path.join(tmp, "r2");
      mkdirSync(path.join(r1, "lib"), { recursive: true });
      mkdirSync(path.join(r2, "lib"), { recursive: true });
      const app = path.join(r1, "app.kotoba");
      writeFileSync(
        app,
        "(ns app (:require [lib.mid :as m]) (:export [main]))\n(defn main [] :i64 (m/compute 40))\n",
        "utf8",
      );
      writeFileSync(
        path.join(r1, "lib/mid.kotoba"),
        "(ns lib.mid (:require [lib.leaf :as l]) (:export [compute]))\n(defn compute [x :i64] :i64 (l/inc2 x))\n",
        "utf8",
      );
      writeFileSync(
        path.join(r2, "lib/leaf.kotoba"),
        "(ns lib.leaf (:export [inc2]))\n(defn inc2 [x :i64] :i64 (+ x 2))\n",
        "utf8",
      );

      const ok = runAmu(["run", app, "--source-path", r1, "--source-path", r2], tmp);
      assert.equal(ok.status, 0, ok.stderr);
      assert.equal(ok.stdout.trim(), "42");

      const withArgs = runAmu(["run", app, "--source-path", r1, "--source-path", r2, "--", "arg1"], tmp);
      assert.equal(withArgs.status, 0, withArgs.stderr);
      assert.equal(withArgs.stdout.trim(), "42");

      // Missing root fails closed with E6002
      const missing = runAmu(["run", app, "--source-path", r1], tmp);
      assert.equal(missing.status, 1);
      assert.match(missing.stderr, /E6002/);

      // Mixing --source-path and --source-lock fails closed with exit 2 usage
      const mixed = runAmu(["run", app, "--source-path", r1, "--source-lock", "fake.ksl"], tmp);
      assert.equal(mixed.status, 2);
      assert.match(mixed.stderr, /usage/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("DWARF & Symbol Table: emits valid .symtab/.strtab/.debug_line on static ELF64 and rejects tampered metadata", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "amu-dwarf-"));
    try {
      const srcName = "dwarf_demo.kotoba";
      const srcPath = path.join(tmp, srcName);
      writeFileSync(
        srcPath,
        `(ns dwarf-demo (:export [main]))
(defn- helper-add [a :i64 b :i64] :i64
  (+ a b))
(defn main [] :i64
  (helper-add 20 22))
`,
        "utf8",
      );

      for (const [target, expectedMachine] of [
        ["x86_64-linux", 62],
        ["aarch64-linux", 183],
      ] as const) {
        const outName = `dwarf_demo_${target}.elf`;
        const res = runNativeRoot(AMU_ROOT, tmp, [
          "compile",
          srcName,
          "--target",
          target,
          "--output",
          outName,
          "--format",
          "static",
        ]);
        assert.equal(res.status, 0, `${target} compile failed: ${res.stderr}`);
        const elfPath = path.join(tmp, outName);
        const elf = readFileSync(elfPath);
        const parsed = parseStaticElfMetadata(elf);

        assert.equal(parsed.machine, expectedMachine);
        assert.ok(parsed.sections.has(".symtab"));
        assert.ok(parsed.sections.has(".strtab"));
        assert.ok(parsed.sections.has(".debug_line"));
        assert.ok(parsed.sections.has(".shstrtab"));

        const byName = new Map(parsed.symbols.map((s) => [s.name, s]));
        assert.ok(byName.has("_start"), `${target}: missing _start symbol`);
        assert.ok(byName.has("main"), `${target}: missing main symbol`);
        assert.ok(byName.has("helper-add"), `${target}: missing helper-add symbol`);
        assert.equal(byName.get("_start")!.value, 0x401000n);
        assert.equal(byName.get("main")!.bind, 1, "main must be STB_GLOBAL");
        assert.equal(byName.get("helper-add")!.bind, 0, "helper-add must be STB_LOCAL");
        assert.ok(byName.get("main")!.size > 0n);

        assert.equal(parsed.debugLine.version, 4);
        assert.equal(parsed.debugLine.fileName, "dwarf-demo.kotoba");
        const lineNumbers = parsed.debugLine.rows.map((r) => r.line);
        assert.ok(lineNumbers.includes(2), `${target}: expected line 2 (helper-add) in ${lineNumbers}`);
        assert.ok(lineNumbers.includes(4), `${target}: expected line 4 (main) in ${lineNumbers}`);

        // External tool verification with nm, readelf.py / readelf, and dwarfdump
        const nmBin = existsSync("/usr/bin/nm") ? "/usr/bin/nm" : null;
        if (nmBin) {
          const nmOut = execFileSync(nmBin, [elfPath], { encoding: "utf8" });
          assert.match(nmOut, /T _start/);
          assert.match(nmOut, /T main/);
          assert.match(nmOut, /t helper-add/);
        }
        const readelfBin = existsSync("/usr/bin/readelf")
          ? "/usr/bin/readelf"
          : existsSync("/opt/homebrew/bin/readelf.py")
            ? "/opt/homebrew/bin/readelf.py"
            : null;
        if (readelfBin) {
          const symsOut = execFileSync(readelfBin, ["-s", elfPath], { encoding: "utf8" });
          assert.match(symsOut, /_start/);
          assert.match(symsOut, /main/);
          assert.match(symsOut, /helper-add/);
          if (readelfBin === "/usr/bin/readelf") {
            const lineOut = execFileSync(readelfBin, ["--debug-dump=line", elfPath], { encoding: "utf8" });
            assert.match(lineOut, /dwarf-demo\.kotoba/);
            assert.match(lineOut, /DWARF Version:\s*4/);
          }
        }
        if (existsSync("/usr/bin/dwarfdump")) {
          const dwarfOut = execFileSync("/usr/bin/dwarfdump", ["--debug-line", elfPath], { encoding: "utf8" });
          assert.match(dwarfOut, /version:\s*4/);
          assert.match(dwarfOut, /name:\s*"dwarf-demo\.kotoba"/);
          assert.match(dwarfOut, /0x0000000000401000\s+1\s+/);
        }

        // Negative fail-closed tests: tampered .debug_line unit_length and corrupted sh_info
        const tamperedDwarf = Buffer.from(elf);
        const dbgOff = Number(parsed.sections.get(".debug_line")!.offset);
        tamperedDwarf.writeUInt32LE(0xdeadbeef, dbgOff);
        assert.throws(() => parseStaticElfMetadata(tamperedDwarf), /EDWARF unit_length mismatch/);

        const tamperedSym = Buffer.from(elf);
        const shoff = Number(elf.readBigUInt64LE(40));
        // Section 3 is .symtab; sh_info is at offset +44 within the 64-byte header
        tamperedSym.writeUInt32LE(999999, shoff + 3 * 64 + 44);
        assert.throws(() => parseStaticElfMetadata(tamperedSym), /EELF invalid \.symtab sh_info/);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("DefCID Cache: verifies cold vs warm speedup, byte identity, and tampered cache refusal", () => {
    const bench = runBenchmark(REPO_ROOT, 5);
    assert.equal(bench.runs, 5);
    assert.equal(bench.byteIdentical, true);
    assert.ok(bench.defCidsCount >= 25);
    assert.ok(
      bench.warmMedianMs < bench.coldMedianMs,
      `expected warm (${bench.warmMedianMs}ms) < cold (${bench.coldMedianMs}ms)`,
    );

    // Negative fail-closed test: tampered cache artifact must be rejected
    const tmp = mkdtempSync(path.join(os.tmpdir(), "amu-defcid-neg-"));
    try {
      const srcPath = path.join(tmp, "mod.kotoba");
      const outPath = path.join(tmp, "mod.elf");
      const cacheDir = path.join(tmp, "cache");
      writeFileSync(srcPath, "(ns mod (:export [main]))\n(defn main [] :i64 42)\n", "utf8");
      const cold = buildWithDefCidCache({
        compilerPath: AMU_ROOT,
        sourcePath: srcPath,
        outputPath: outPath,
        cacheDir,
        target: "x86_64-linux",
        format: "static",
      });
      assert.equal(cold.hit, false);

      // Tamper one byte in the cached .bin file
      const binPath = path.join(cacheDir, `${cold.cacheKey}.bin`);
      const bytes = Buffer.from(readFileSync(binPath));
      bytes[bytes.length - 1] ^= 0xff;
      writeFileSync(binPath, bytes);

      const compilerSha = sha256Hex(readFileSync(AMU_ROOT));
      const cids = computeNativeDefCids(AMU_ROOT, srcPath);
      const key = computeDefCidCacheKey(compilerSha, "x86_64-linux", "static", cids);
      assert.throws(
        () => verifyAndReadCacheEntry(cacheDir, key, compilerSha, "x86_64-linux", "static", cids),
        /ECACHE artifact digest mismatch/,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
