// Comprehensive unit, live native Amu integration, external inspector (objdump/otool/WebAssembly),
// and fail-closed tamper tests for tools/multi-isa-target-emitter.mts (Wave 5B, KOTOBA-1047).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  CPU_TYPE_ARM64,
  IMAGE_FILE_MACHINE_AMD64,
  IMAGE_NT_OPTIONAL_HDR64_MAGIC,
  IMAGE_SCN_MEM_EXECUTE,
  IMAGE_SCN_MEM_WRITE,
  LC_BUILD_VERSION,
  LC_SEGMENT_64,
  MH_DYLIB,
  MultiIsaValidationError,
  PLATFORM_IOS,
  VM_PROT_EXECUTE,
  VM_PROT_READ,
  VM_PROT_WRITE,
  emitArm64IosMachOFromA64EtRel,
  emitPe32PlusFromX64EtRel,
  emitWasm32FromKotoba,
  executeWasm32Exports,
  verifyArm64IosMachO,
  verifyPe32Plus,
  verifyWasm32Module,
} from "./multi-isa-target-emitter.mts";
import type { MultiIsaErrorCode } from "./multi-isa-target-emitter.mts";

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
  throw new Error(`unsupported host platform: ${plat}/${arch}`);
}

function compileKotobaToEtRel(
  workDir: string,
  baseName: string,
  source: string,
  target: "x86_64-aiueos-kernel-v1" | "aarch64-aiueos-kernel-v1",
): Buffer {
  const compiler = resolveNativeAmuCompiler();
  const srcName = `${baseName}.kotoba`;
  const objName = `${baseName}.o`;
  writeFileSync(path.join(workDir, srcName), source, "utf8");

  const args = ["compile", srcName, "--target", target, "--output", objName, "--fuel", "4096"];
  if (compiler.isMacho) {
    const dirFd = openSync(workDir, "r");
    try {
      execFileSync(compiler.path, args, {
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
    execFileSync(compiler.path, args, {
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
  return readFileSync(path.join(workDir, objName));
}

function withTempDir<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function expectMultiIsaError(fn: () => unknown, code: MultiIsaErrorCode): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof MultiIsaValidationError, `expected MultiIsaValidationError, got ${String(err)}`);
    assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
    return true;
  });
}

describe("Multi-ISA Target Emitter & Verifier (Wave 5B)", () => {
  const SHARED_KOTOBA_KERNEL = [
    "(ns multi_isa_kernel (:export [add1 affine abs_val max2 mix3]))",
    "(defn add1 [x :i64] :i64 (+ x 1))",
    "(defn affine [a :i64 b :i64 c :i64] :i64 (let [prod (* a b)] (+ prod c)))",
    "(defn abs_val [x :i64] :i64 (if (< x 0) (- 0 x) x))",
    "(defn max2 [x :i64 y :i64] :i64 (if (> x y) x y))",
    "(defn mix3 [a :i64 b :i64 c :i64] :i64 (+ (if (< a 0) (- 0 a) a) (if (> b c) b c)))",
    "",
  ].join("\n");

  const WASM_RECURSIVE_KERNEL = [
    "(ns wasm_rec (:export [fact]))",
    "(defn fact [n :i64] :i64 (if (<= n 1) 1 (* n (fact (- n 1)))))",
    "",
  ].join("\n");

  describe("1. wasm32-unknown-unknown target", () => {
    it("compiles Amu-verified Kotoba kernel to valid Wasm32 binary, passes WebAssembly.validate(), and executes live with exact results", async () => {
      // First prove the exact same Kotoba source compiles cleanly through the live native Amu compiler
      withTempDir("amu-wasm32-", (dir) => {
        const obj = compileKotobaToEtRel(dir, "kernel", SHARED_KOTOBA_KERNEL, "x86_64-aiueos-kernel-v1");
        assert.ok(obj.length > 64);
      });

      const emitted = emitWasm32FromKotoba(SHARED_KOTOBA_KERNEL);
      assert.equal(emitted.target, "wasm32-unknown-unknown");
      assert.deepEqual(emitted.exports, ["add1", "affine", "abs_val", "max2", "mix3", "memory"]);

      const report = verifyWasm32Module(emitted.bytes);
      assert.equal(report.valid, true);
      assert.equal(report.webAssemblyValidated, true);
      assert.deepEqual(report.sectionIds, [1, 3, 5, 7, 10, 0]);

      // Live Node 26 WebAssembly.instantiate() execution asserting exact return results!
      const results = await executeWasm32Exports(emitted.bytes, [
        { fn: "add1", args: [41n], expected: 42n },
        { fn: "affine", args: [6n, 7n, 10n], expected: 52n },
        { fn: "abs_val", args: [-99n], expected: 99n },
        { fn: "abs_val", args: [25n], expected: 25n },
        { fn: "max2", args: [10n, 33n], expected: 33n },
        { fn: "mix3", args: [-12n, 5n, 30n], expected: 42n },
      ]);
      assert.equal(results.length, 6);

      // Also verify recursive Wasm32 control-flow lowering (fact)
      const rec = emitWasm32FromKotoba(WASM_RECURSIVE_KERNEL);
      const recRes = await executeWasm32Exports(rec.bytes, [
        { fn: "fact", args: [6n], expected: 720n },
        { fn: "fact", args: [1n], expected: 1n },
      ]);
      assert.equal(recRes.length, 2);
    });

    it("refuses invalid magic, version, truncation, LEB128 overflow, and type-corrupted Wasm bytecode fail-closed", () => {
      const valid = emitWasm32FromKotoba(SHARED_KOTOBA_KERNEL).bytes;

      const badMagic = Buffer.from(valid);
      badMagic[3] = 0x00;
      expectMultiIsaError(() => verifyWasm32Module(badMagic), "EMISA_WASM_INVALID_MAGIC");

      const badVer = Buffer.from(valid);
      badVer[4] = 0x02;
      expectMultiIsaError(() => verifyWasm32Module(badVer), "EMISA_WASM_INVALID_VERSION");

      const truncated = valid.subarray(0, valid.length - 5);
      expectMultiIsaError(() => verifyWasm32Module(truncated), "EMISA_WASM_TRUNCATED");

      // LEB128 32-bit overflow in section length
      const overflow = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0xff, 0xff, 0xff, 0xff, 0x7f]);
      expectMultiIsaError(() => verifyWasm32Module(overflow), "EMISA_WASM_OVERFLOW");

      // Corrupt function type return value in Type section to invalid valtype 0x00 -> WebAssembly.validate rejects
      const badType = Buffer.from(valid);
      // Byte 8 = secId(1), 9 = secLen, 10 = vecCount, 11 = 0x60, 12 = 1 param, 13 = 0x7e, 14 = 1 res, 15 = 0x7e
      badType[15] = 0x7f; // change result from i64 to i32 while body returns i64 -> type mismatch!
      expectMultiIsaError(() => verifyWasm32Module(badType), "EMISA_WASM_INVALID_MODULE");
    });
  });

  describe("2. x86_64-windows PE32+ target", () => {
    it("emits valid strict-W^X PE32+ DLL with .text/.rdata/.pdata(SEH)/.edata/.data from live Amu x86_64 ET_REL and verifies via /usr/bin/objdump", () => {
      withTempDir("amu-pe32plus-", (dir) => {
        const obj = compileKotobaToEtRel(dir, "win_kernel", SHARED_KOTOBA_KERNEL, "x86_64-aiueos-kernel-v1");
        const emitted = emitPe32PlusFromX64EtRel(obj, { dllName: "amu_kernel_x64.dll" });
        assert.equal(emitted.target, "x86_64-windows");
        assert.equal(emitted.pdataCount, 5);

        const rep = verifyPe32Plus(emitted.bytes);
        assert.equal(rep.valid, true);
        assert.equal(rep.machine, IMAGE_FILE_MACHINE_AMD64);
        assert.equal(rep.magic, IMAGE_NT_OPTIONAL_HDR64_MAGIC);
        assert.equal(rep.dllName, "amu_kernel_x64.dll");
        assert.equal(rep.wxViolations, 0);
        assert.deepEqual(rep.exports, ["abs_val", "add1", "affine", "max2", "mix3"]);
        assert.equal(rep.pdataEntries.length, 5);
        assert.deepEqual(
          rep.sections.map((s) => s.name),
          [".text", ".rdata", ".pdata", ".edata", ".data"],
        );

        // External inspection with /usr/bin/objdump (macOS llvm-objdump supports PE/COFF!)
        const dllPath = path.join(dir, "amu_kernel_x64.dll");
        writeFileSync(dllPath, emitted.bytes);
        if (existsSync("/usr/bin/objdump")) {
          const out = execFileSync("/usr/bin/objdump", ["-p", "-h", dllPath], { encoding: "utf8" });
          assert.match(out, /coff-x86-64/i);
          assert.match(out, /\.text/);
          assert.match(out, /\.rdata/);
          assert.match(out, /\.pdata/);
          assert.match(out, /\.edata/);
          assert.match(out, /\.data/);
          assert.match(out, /amu_kernel_x64\.dll/);
          assert.match(out, /affine/);
          assert.match(out, /mix3/);
        }
      });
    });

    it("refuses PE32+ W^X violation, bad magic, corrupt .pdata, and corrupt .edata fail-closed", () => {
      withTempDir("amu-pe32plus-neg-", (dir) => {
        const obj = compileKotobaToEtRel(dir, "win_neg", SHARED_KOTOBA_KERNEL, "x86_64-aiueos-kernel-v1");
        const valid = emitPe32PlusFromX64EtRel(obj, { dllName: "amu_neg.dll" }).bytes;

        // Bad MZ magic
        const badMz = Buffer.from(valid);
        badMz[0] = 0x00;
        expectMultiIsaError(() => verifyPe32Plus(badMz), "EMISA_PE_MALFORMED");

        // Wrong machine (i386 = 0x014c)
        const badMachine = Buffer.from(valid);
        badMachine.writeUInt16LE(0x014c, 0x84);
        expectMultiIsaError(() => verifyPe32Plus(badMachine), "EMISA_PE_MALFORMED");

        // W^X violation on .text section header (add IMAGE_SCN_MEM_WRITE)
        const wxSec = Buffer.from(valid);
        const secHdrOff = 0x80 + 4 + 20 + 240;
        const curChars = wxSec.readUInt32LE(secHdrOff + 36);
        wxSec.writeUInt32LE((curChars | IMAGE_SCN_MEM_WRITE | IMAGE_SCN_MEM_EXECUTE) >>> 0, secHdrOff + 36);
        expectMultiIsaError(() => verifyPe32Plus(wxSec), "EMISA_WX_VIOLATION");

        // Corrupt .pdata BeginAddress >= EndAddress
        const badPdata = Buffer.from(valid);
        const pdataSecHdr = secHdrOff + 2 * 40;
        const pdataRawOff = badPdata.readUInt32LE(pdataSecHdr + 20);
        badPdata.writeUInt32LE(0x1fff, pdataRawOff); // BeginAddress > EndAddress
        expectMultiIsaError(() => verifyPe32Plus(badPdata), "EMISA_PE_INVALID_PDATA");

        // Corrupt .edata EAT RVA out of bounds
        const badEdata = Buffer.from(valid);
        const edataSecHdr = secHdrOff + 3 * 40;
        const edataRawOff = badEdata.readUInt32LE(edataSecHdr + 20);
        badEdata.writeUInt32LE(0xdead0000, edataRawOff + 40); // first EAT RVA invalid
        expectMultiIsaError(() => verifyPe32Plus(badEdata), "EMISA_PE_INVALID_EDATA");
      });
    });
  });

  describe("3. arm64-ios Mach-O MH_DYLIB target", () => {
    it("emits valid strict-W^X arm64-ios MH_DYLIB with LC_BUILD_VERSION(IOS), LC_ID_DYLIB, LC_SYMTAB from live Amu aarch64 ET_REL and verifies via /usr/bin/otool", () => {
      withTempDir("amu-ios-macho-", (dir) => {
        const obj = compileKotobaToEtRel(dir, "ios_kernel", SHARED_KOTOBA_KERNEL, "aarch64-aiueos-kernel-v1");
        const emitted = emitArm64IosMachOFromA64EtRel(obj, {
          installName: "@rpath/libamu_ios.dylib",
        });
        assert.equal(emitted.target, "arm64-ios");
        assert.equal(emitted.platform, PLATFORM_IOS);

        const rep = verifyArm64IosMachO(emitted.bytes);
        assert.equal(rep.valid, true);
        assert.equal(rep.cputype, CPU_TYPE_ARM64);
        assert.equal(rep.filetype, MH_DYLIB);
        assert.equal(rep.platform, PLATFORM_IOS);
        assert.equal(rep.installName, "@rpath/libamu_ios.dylib");
        assert.equal(rep.wxViolations, 0);
        assert.deepEqual(rep.symbols, ["_abs_val", "_add1", "_affine", "_max2", "_mix3"]);
        assert.deepEqual(
          rep.segments.map((s) => s.name),
          ["__TEXT", "__DATA", "__LINKEDIT"],
        );

        // External inspection via macOS /usr/bin/otool -hv -l -L
        const dylibPath = path.join(dir, "libamu_ios.dylib");
        writeFileSync(dylibPath, emitted.bytes);
        if (existsSync("/usr/bin/otool")) {
          const out = execFileSync("/usr/bin/otool", ["-hv", "-l", "-L", dylibPath], { encoding: "utf8" });
          assert.match(out, /ARM64/);
          assert.match(out, /DYLIB/);
          assert.match(out, /LC_BUILD_VERSION/);
          assert.match(out, /platform 2|IOS/i);
          assert.match(out, /LC_ID_DYLIB/);
          assert.match(out, /@rpath\/libamu_ios\.dylib/);
          assert.match(out, /__TEXT/);
          assert.match(out, /__DATA/);
          assert.match(out, /LC_SYMTAB/);
        }
      });
    });

    it("refuses arm64-ios Mach-O bad magic, wrong platform (macOS), W^X segment violation, and truncated load commands fail-closed", () => {
      withTempDir("amu-ios-macho-neg-", (dir) => {
        const obj = compileKotobaToEtRel(dir, "ios_neg", SHARED_KOTOBA_KERNEL, "aarch64-aiueos-kernel-v1");
        const valid = emitArm64IosMachOFromA64EtRel(obj, {
          installName: "@rpath/libamu_ios_neg.dylib",
        }).bytes;

        // Bad magic
        const badMagic = Buffer.from(valid);
        badMagic.writeUInt32LE(0xfeedface, 0); // 32-bit magic
        expectMultiIsaError(() => verifyArm64IosMachO(badMagic), "EMISA_MACHO_MALFORMED");

        // Wrong platform in LC_BUILD_VERSION (change PLATFORM_IOS=2 -> PLATFORM_MACOS=1)
        const wrongPlat = Buffer.from(valid);
        let pos = 32;
        const ncmds = wrongPlat.readUInt32LE(16);
        for (let i = 0; i < ncmds; i++) {
          const cmd = wrongPlat.readUInt32LE(pos);
          const cmdsize = wrongPlat.readUInt32LE(pos + 4);
          if (cmd === LC_BUILD_VERSION) {
            wrongPlat.writeUInt32LE(1, pos + 8); // PLATFORM_MACOS
            break;
          }
          pos += cmdsize;
        }
        expectMultiIsaError(() => verifyArm64IosMachO(wrongPlat), "EMISA_MACHO_WRONG_PLATFORM");

        // W^X violation on __TEXT LC_SEGMENT_64 (add VM_PROT_WRITE)
        const wxSeg = Buffer.from(valid);
        pos = 32;
        for (let i = 0; i < ncmds; i++) {
          const cmd = wxSeg.readUInt32LE(pos);
          const cmdsize = wxSeg.readUInt32LE(pos + 4);
          if (cmd === LC_SEGMENT_64) {
            wxSeg.writeUInt32LE(VM_PROT_READ | VM_PROT_WRITE | VM_PROT_EXECUTE, pos + 60);
            break;
          }
          pos += cmdsize;
        }
        expectMultiIsaError(() => verifyArm64IosMachO(wxSeg), "EMISA_WX_VIOLATION");

        // Truncated header / load commands
        expectMultiIsaError(() => verifyArm64IosMachO(valid.subarray(0, 48)), "EMISA_MACHO_MALFORMED");
      });
    });
  });
});
