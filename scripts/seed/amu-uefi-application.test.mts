// Native PE32+ EFI application verification suite (KOTOBA-1045 / KOTOBA-1088, ADR 0433 part B; part C lands here too).
// Split out of amu-wave7-engineering.test.mts to stay under scripts/evidence.py's 110,000-byte per-file limit.
//
// Run: node --experimental-strip-types --test scripts/seed/amu-uefi-application.test.mts

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { runNativeRoot } from "./defcid-cache-bench.mts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const AMU_ROOT = path.join(ROOT, "seed/bootstrap/aarch64-macos/amu-full-root.macho");

function runCmd(
  bin: string,
  args: readonly string[],
  cwd: string,
): { stdout: string; stderr: string; status: number } {
  try {
    const out = execFileSync(bin, [...args], {
      cwd,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 32 * 1024 * 1024,
    });
    return { stdout: out, stderr: "", status: 0 };
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      stdout: typeof e.stdout === "string" ? e.stdout : "",
      stderr: typeof e.stderr === "string" ? e.stderr : String(err),
      status: typeof e.status === "number" ? e.status : 1,
    };
  }
}

function findLlvmTool(candidates: readonly string[]): string {
  for (const cand of candidates) {
    const probe = runCmd(cand, ["--version"], ROOT);
    if (probe.status === 0) return cand;
  }
  throw new Error(`Required LLVM tool not found among: ${candidates.join(", ")}`);
}

function canReachGad(): boolean {
  return runCmd("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "gad", "true"], ROOT).status === 0;
}

describe("x86_64-aiueos-uefi-v1 PE32+ application (KOTOBA-1045 / KOTOBA-1088)", () => {
  it("supports kernel-jump-to, scratch/alloc regions, ucs2/guid/bytes-literal, and kernel-function-address on x86_64-aiueos-uefi-v1 (ADR 0433, KOTOBA-1045 part B)", (t) => {
    const objdump = findLlvmTool([
      "/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-objdump",
      "/opt/homebrew/opt/llvm/bin/llvm-objdump",
      "llvm-objdump",
    ]);
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-w7-efi-b-"));
    try {
      const sfSrc = readFileSync(path.join(ROOT, "examples/aiueos-uefi-scratch-firmware.kotoba"));
      const litSrc = readFileSync(path.join(ROOT, "examples/aiueos-uefi-literals.kotoba"), "utf8");
      const scrSrc = readFileSync(path.join(ROOT, "examples/aiueos-uefi-scratch.kotoba"), "utf8");
      const stripPorts = (s: string) =>
        s.replaceAll("(kernel-out-u8 233 byte)", "byte")
          .replaceAll("(kernel-out-u8 233 74)", "74")
          .replaceAll("(kernel-out-u32 244 16)", "16");
      writeFileSync(path.join(work, "sf.kotoba"), sfSrc);
      writeFileSync(path.join(work, "lit.kotoba"), litSrc);
      writeFileSync(path.join(work, "scr.kotoba"), scrSrc);
      writeFileSync(path.join(work, "lit-np.kotoba"), stripPorts(litSrc));
      writeFileSync(path.join(work, "scr-np.kotoba"), stripPorts(scrSrc));
      writeFileSync(path.join(work, "emoji.kotoba"), '(defn efi-main [h s] (ucs2 "\u{1f600}"))\n', "utf8");
      writeFileSync(
        path.join(work, "mix-tag.kotoba"),
        '(defn efi-main [h s] (let [a (ucs2 "0102") b (bytes-literal "0102")] a))\n',
      );
      const compile = (src: string, out: string, target = "x86_64-aiueos-uefi-v1", extra: readonly string[] = []) =>
        runNativeRoot(AMU_ROOT, work, ["compile", src, "--target", target, ...extra, "--output", out]);
      for (const [src, out] of [
        ["sf.kotoba", "sf.efi"],
        ["lit-np.kotoba", "lit-np.efi"],
        ["scr-np.kotoba", "scr-np.efi"],
        ["emoji.kotoba", "emoji.efi"],
        ["mix-tag.kotoba", "mix-tag.efi"],
      ] as const) {
        const r = compile(src, out);
        assert.equal(r.status, 0, `${src} failed: ${r.stderr}`);
        assert.match(r.stdout, /:target :x86_64-aiueos-uefi-v1, :format :pe32-efi-application/);
      }
      const img = readFileSync(path.join(work, "sf.efi"));
      const pe = img.readUInt32LE(0x3c);
      assert.equal(img.readBigUInt64LE(pe + 24 + 24), 0x05000000n, "Part B PE32+ ImageBase >= 80 MiB (no 0x400000 collision)");
      const shData = pe + 24 + 240 + 40;
      assert.equal(img.subarray(shData, shData + 8).toString("ascii").replace(/\0+$/, ""), ".data");
      assert.equal(img.readUInt32LE(shData + 8), 16480, ".data VirtualSize = 96 + 16384");
      assert.equal(img.readUInt32LE(shData + 16), 16896, ".data SizeOfRawData");
      assert.ok(img.includes(Buffer.from("AIUEOS\r\n\0", "utf16le")), "ucs2 UTF-16LE + NUL");
      assert.ok(img.includes(Buffer.from("a1311b5b6295d2118e3f00a0c969723b", "hex")), "mixed-endian GUID");
      assert.ok(img.includes(Buffer.from("0102030405060708", "hex")), "bytes-literal raw bytes");
      const emojiImg = readFileSync(path.join(work, "emoji.efi"));
      assert.ok(emojiImg.includes(Buffer.from("\u{1f600}\0", "utf16le")), "UTF-8 4-byte surrogate pair");
      const mixImg = readFileSync(path.join(work, "mix-tag.efi"));
      assert.ok(mixImg.includes(Buffer.from("0102\0", "utf16le")), "mix-tag ucs2 entry");
      assert.ok(mixImg.includes(Buffer.from("0102", "hex")), "mix-tag bytes-literal entry");
      const d = runCmd(objdump, ["-d", "--no-show-raw-insn", path.join(work, "sf.efi")], work);
      assert.equal(d.status, 0, d.stderr);
      assert.match(d.stdout, /leaq\s+0x60\(%r9\), %rax/, "kernel-scratch-region lea");
      assert.match(d.stdout, /movq\s+%r10, 0x20\(%rsp\)\n(.*\n){0,4}?.*leaq\s+0x20\(%rsp\), %r9/, "kernel-uefi-alloc-region hint store into out-word");
      assert.match(
        d.stdout,
        /callq\s+\*%rax\n.*movq\s+0x20\(%rsp\), %r10\n.*xorl\s+%r11d, %r11d\n.*testq\s+%rax, %rax\n.*cmovneq\s+%r11, %r10\n.*movq\s+%r10, %rax/,
        "kernel-uefi-alloc-region zero on nonzero EFI_STATUS",
      );
      assert.match(
        d.stdout,
        /testq\s+%rax, %rax\n.*jne\s+.*\n.*ud2\n.*movq\s+-0x8\(%rbp\), %r9\n.*leave\n.*jmpq\s+\*%rax/,
        "kernel-jump-to tail jmp",
      );
      const negs: readonly [string, string, string, RegExp][] = [
        ["bad-guid.kotoba", '(defn efi-main [h s] (guid "5B1B31A1-9562-11D2-8E3F-00A0C969723"))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["odd-hex.kotoba", '(defn efi-main [h s] (bytes-literal "abc"))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["non-hex.kotoba", '(defn efi-main [h s] (bytes-literal "zz"))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["odd-hex-len.kotoba", '(defn efi-main [h s] (bytes-literal-length "123"))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["dyn-ucs2.kotoba", '(defn efi-main [h s] (let [x "hi"] (ucs2 x)))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["pg-zero.kotoba", '(defn efi-main [h s] (kernel-uefi-alloc-region s 40 0 2 0 0))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["pg-big.kotoba", '(defn efi-main [h s] (kernel-uefi-alloc-region s 40 0 2 1099511627777 0))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["pg-dyn.kotoba", '(defn efi-main [h s] (kernel-uefi-alloc-region s 40 0 2 h 0))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["kfa-int.kotoba", '(defn efi-main [h s] (kernel-function-address 1))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["kfa-shadow.kotoba", '(defn f [x] x) (defn efi-main [h s] (let [f 1] (kernel-function-address f)))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["kfa-when-let.kotoba", '(defn f [x] x) (defn efi-main [h s] (when-let [f (if (= h 0) 1 0)] (kernel-function-address f)))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["kfa-param.kotoba", '(defn f [x] x) (defn g [f] (kernel-function-address f)) (defn efi-main [h s] (g 1))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["kfa-def.kotoba", '(def x 1) (defn efi-main [h s] (kernel-function-address x))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["kfa-miss.kotoba", '(defn efi-main [h s] (kernel-function-address nope))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["kfa-stub.kotoba", '(defn efi-main [h s] (kernel-function-address kernel-load-ptr))', "x86_64-aiueos-uefi-v1", /E7109/],
        ["ro-store-b.kotoba", '(defn efi-main [h s] (kernel-store-u8 (bytes-literal "01020304") 4 0 9))', "x86_64-aiueos-uefi-v1", /E7106/],
        ["ro-store-u.kotoba", '(defn efi-main [h s] (kernel-store-u8 (ucs2 "hi") 6 0 9))', "x86_64-aiueos-uefi-v1", /E7106/],
        ["ro-store-g.kotoba", '(defn efi-main [h s] (kernel-store-u8 (guid "5B1B31A1-9562-11D2-8E3F-00A0C969723B") 16 0 9))', "x86_64-aiueos-uefi-v1", /E7106/],
        ["ro-store-sub.kotoba", '(defn efi-main [h s] (kernel-store-u8 (kernel-subregion (bytes-literal "01020304") 4 0 4) 4 0 9))', "x86_64-aiueos-uefi-v1", /E7106/],
        ["ro-store-hlp.kotoba", '(defn- w [p n] (kernel-store-u8 p n 0 9)) (defn efi-main [h s] (w (bytes-literal "01020304") 4))', "x86_64-aiueos-uefi-v1", /E7106/],
        ["over-scr.kotoba", '(defn efi-main [h s] (kernel-load-u8-16k (kernel-scratch-region) 16385 0))', "x86_64-aiueos-uefi-v1", /E7106/],
        ["over-own.kotoba", '(defn efi-main [h s] (let [p (kernel-uefi-alloc-region s 40 0 2 1 0)] (kernel-load-u8-16k p 4097 0)))', "x86_64-aiueos-uefi-v1", /E7106/],
        ["off-tgt-k.kotoba", '(defn efi-main [h s] (kernel-scratch-region))', "x86_64-aiueos-kernel-v1", /E7109/],
        ["off-tgt-w.kotoba", '(defn efi-main [h s] (ucs2 "hi"))', "x86_64-windows", /E7109/],
      ];
      for (const [name, src, target, code] of negs) {
        writeFileSync(path.join(work, name), src + "\n");
        const out = name + ".out";
        const r = compile(name, out, target);
        assert.notEqual(r.status, 0, `${name} (${target}) was admitted`);
        assert.match(r.stderr, code, `${name}: ${r.stderr}`);
        assert.ok(!existsSync(path.join(work, out)), `${out} was written`);
      }
      for (const name of ["lit.kotoba", "scr.kotoba"]) {
        const out = name + ".efi";
        const r = compile(name, out);
        assert.notEqual(r.status, 0, `${name} should be refused for ports 0xe9/0xf4`);
        assert.match(r.stderr, /E7107/, `${name}: ${r.stderr}`);
        assert.ok(!existsSync(path.join(work, out)), `${out} was written`);
      }
      if (!canReachGad()) {
        t.skip("gad unreachable: the Part B OVMF boot was not run");
        return;
      }
      const remoteDir = execFileSync(
        "ssh",
        ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad", "mktemp -d /tmp/amu-w7-efi-b.XXXXXX"],
        { cwd: ROOT, encoding: "utf8", timeout: 20_000 },
      ).trim();
      assert.ok(remoteDir.startsWith("/tmp/amu-w7-efi-b."), `unexpected gad remote dir: ${remoteDir}`);
      try {
        execFileSync("scp", ["-q", "-o", "BatchMode=yes", path.join(work, "sf.efi"), `gad:${remoteDir}/sf.efi`], {
          cwd: ROOT,
          timeout: 60_000,
        });
        const py = [
          "import json, shutil, subprocess",
          "from pathlib import Path",
          `d = Path(${JSON.stringify(remoteDir)})`,
          "(d / 'boot/EFI/BOOT').mkdir(parents=True)",
          "shutil.copy(d / 'sf.efi', d / 'boot/EFI/BOOT/BOOTX64.EFI')",
          "shutil.copy('/usr/share/OVMF/OVMF_VARS_4M.fd', d / 'vars.fd')",
          "cmd = ['qemu-system-x86_64', '-enable-kvm', '-m', '256', '-machine', 'q35',",
          "  '-drive', 'if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd',",
          "  '-drive', 'if=pflash,format=raw,file=' + str(d / 'vars.fd'),",
          "  '-drive', 'format=raw,file=fat:rw:' + str(d / 'boot'),",
          "  '-display', 'none', '-serial', 'file:' + str(d / 'serial.log'), '-net', 'none', '-no-reboot']",
          "try:",
          "  status = subprocess.run(cmd, capture_output=True, timeout=60).returncode",
          "except subprocess.TimeoutExpired:",
          "  status = 'timeout'",
          "log = (d / 'serial.log').read_bytes().decode('latin-1')",
          "print(json.dumps({'status': status, 'log': log}))",
        ].join("\n");
        const raw = execFileSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "gad", "python3 -"], {
          cwd: ROOT,
          input: py,
          encoding: "utf8",
          timeout: 120_000,
        });
        const run = JSON.parse(raw) as { status: number | string; log: string };
        assert.equal(run.status, 0, run.log);
        const after = run.log.slice(run.log.indexOf("BdsDxe: starting"));
        assert.match(after, /AIUEOS\r\nUGLWOZRAPMFDHJ\r\n/, after);
      } finally {
        runCmd("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad", `rm -rf ${remoteDir}`], ROOT);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("compiles multi-module --source-path/--source-lock loader, enforces cross-module safety, and boots on gad OVMF KVM (ADR 0434, KOTOBA-1045 part C)", (t) => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-uefi-c-"));
    const loaderDir = path.join(ROOT, "examples/aiueos-uefi-loader");
    try {
      cpSync(path.join(loaderDir, "lib"), path.join(work, "lib"), { recursive: true });
      cpSync(path.join(loaderDir, "loader.kotoba"), path.join(work, "loader.kotoba"));
      cpSync(path.join(loaderDir, "kernel.kotoba"), path.join(work, "kernel.kotoba"));

      const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");
      const mkLock = (entryRel: string, rootName = "lib"): { file: string; sha: string } => {
        const files = new Map<string, string>();
        const visit = (rel: string): void => {
          const full = path.join(work, rel.replace(/^\//, ""));
          const data = readFileSync(full);
          files.set(rel, sha256(data));
          const text = data.toString("utf8");
          for (const m of text.matchAll(/\[([A-Za-z0-9_.\-]+)\s+:as\s+[A-Za-z0-9_.\-]+\]/g)) {
            const rpath = `/${rootName}/${m[1].replaceAll(".", "/").replaceAll("-", "_")}.kotoba`;
            if (!files.has(rpath) && existsSync(path.join(work, rpath.replace(/^\//, "")))) {
              visit(rpath);
            }
          }
        };
        visit(entryRel);
        const body =
          `KSL1\nentry ${entryRel}\nroot /${rootName}\n` +
          [...files.keys()]
            .sort()
            .map((rel) => `file ${files.get(rel)} ${rel}\n`)
            .join("");
        const lockName = `lock-${sha256(entryRel).slice(0, 8)}.ksl`;
        writeFileSync(path.join(work, lockName), body);
        return { file: lockName, sha: sha256(body) };
      };

      const compileKernel = runNativeRoot(
        AMU_ROOT,
        work,
        ["compile", "/kernel.kotoba", "--target", "x86_64-aiueos-kernel-v1", "--artifact", "image", "--fuel", "32768", "--output", "KERNEL.ELF"],
      );
      assert.equal(compileKernel.status, 0, compileKernel.stderr);
      const kernelBytes = readFileSync(path.join(work, "KERNEL.ELF"));
      assert.equal(kernelBytes.length, 110872);

      const loaderLock = mkLock("/loader.kotoba", "lib");
      const compileLoader = runNativeRoot(AMU_ROOT, work, [
        "compile",
        "/loader.kotoba",
        "--target",
        "x86_64-aiueos-uefi-v1",
        "--source-path",
        "/lib",
        "--source-lock",
        loaderLock.file,
        "--source-lock-sha256",
        loaderLock.sha,
        "--fuel",
        "16777216",
        "--output",
        "BOOTX64.EFI",
      ]);
      assert.equal(compileLoader.status, 0, compileLoader.stderr);
      const efiBytes = readFileSync(path.join(work, "BOOTX64.EFI"));
      const pe = efiBytes.readUInt32LE(60);
      assert.equal(efiBytes.readUInt16LE(0), 0x5a4d);
      assert.equal(efiBytes.readUInt32LE(pe), 0x00004550);
      assert.equal(efiBytes.readUInt16LE(pe + 24 + 68), 10);
      assert.equal(efiBytes.readUInt32LE(pe + 24 + 16), 0x1000);
      assert.equal(efiBytes.readBigUInt64LE(pe + 24 + 24), 0x05000000n, "Part C multi-module PE32+ ImageBase >= 80 MiB (no 0x400000 collision)");
      const objdump = findLlvmTool(["llvm-objdump", "/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-objdump", "/opt/homebrew/opt/llvm/bin/llvm-objdump"]);
      const asm = runCmd(objdump, ["-d", path.join(work, "BOOTX64.EFI")], work);
      assert.equal(asm.status, 0, asm.stderr);
      assert.doesNotMatch(asm.stdout, /callq\s+\*0x38\(%rdi\)/, "OP-STR must use RIP-relative lea, never xr-str");

      const negHelper =
        "(ns bad-h (:export [wr rd]))\n(defn wr [p n] (kernel-store-u8 p n 0 1))\n(defn rd [p n] (kernel-load-u8 p n 0))\n";
      writeFileSync(path.join(work, "lib/bad_h.kotoba"), negHelper);
      const checkRefuse = (name: string, args: readonly string[], code: RegExp, outName: string): void => {
        const r = runNativeRoot(AMU_ROOT, work, args);
        assert.notEqual(r.status, 0, `${name} should fail`);
        assert.match(r.stderr, code, `${name}: ${r.stderr}`);
        assert.ok(!existsSync(path.join(work, outName)), `${name} wrote ${outName}`);
      };
      checkRefuse(
        "missing-lock",
        ["compile", "/loader.kotoba", "--target", "x86_64-aiueos-uefi-v1", "--source-path", "/lib", "--output", "n1.efi"],
        /E6015/,
        "n1.efi",
      );
      checkRefuse(
        "bad-digest",
        ["compile", "/loader.kotoba", "--target", "x86_64-aiueos-uefi-v1", "--source-path", "/lib", "--source-lock", loaderLock.file, "--source-lock-sha256", "0".repeat(64), "--output", "n2.efi"],
        /E6015/,
        "n2.efi",
      );
      checkRefuse(
        "unpinned",
        ["compile", "/loader.kotoba", "--target", "x86_64-aiueos-uefi-v1", "--source-path", "/lib", "--source-lock", loaderLock.file, "--unpinned", "--output", "n3.efi"],
        /E6015/,
        "n3.efi",
      );
      checkRefuse(
        "artifact-dll",
        ["compile", "/loader.kotoba", "--target", "x86_64-aiueos-uefi-v1", "--artifact", "dll", "--source-path", "/lib", "--source-lock", loaderLock.file, "--source-lock-sha256", loaderLock.sha, "--output", "n4.efi"],
        /E7100/,
        "n4.efi",
      );

      const negCases: readonly [string, string, RegExp][] = [
        ["port-refused", "(ns t (:require [bad-h :as h]) (:export [efi-main]))\n(defn efi-main [a b] (+ (kernel-out-u8 233 75) (h/rd (bytes-literal \"0102\") 2)))\n", /E7107/],
        ["no-efi-main", "(ns t (:require [bad-h :as h]) (:export [other]))\n(defn other [a b] (h/rd (bytes-literal \"0102\") 2))\n", /E7102/],
        ["one-arg-efi-main", "(ns t (:require [bad-h :as h]) (:export [efi-main]))\n(defn efi-main [a] (h/rd (bytes-literal \"0102\") 2))\n", /E7102/],
        ["xmod-ro-write", "(ns t (:require [bad-h :as h]) (:export [efi-main]))\n(defn efi-main [a b] (h/wr (bytes-literal \"0102\") 2))\n", /E7106/],
        ["xmod-ro-mixed-write", "(ns t (:require [bad-h :as h]) (:export [efi-main]))\n(defn efi-main [a b] (+ (h/wr (kernel-scratch-region) 2) (h/wr (bytes-literal \"0102\") 2)))\n", /E7106/],
        ["xmod-oob", "(ns t (:require [bad-h :as h]) (:export [efi-main]))\n(defn efi-main [a b] (h/rd (bytes-literal \"0102\") 4))\n", /E7106/],
        ["xmod-unrooted", "(ns t (:require [bad-h :as h]) (:export [efi-main]))\n(defn efi-main [a b] (h/rd b 4))\n", /E7106/],
        ["xmod-efi-main-handle-pair", "(ns t (:require [bad-h :as h]) (:export [efi-main]))\n(defn efi-main [a b] (h/rd a b))\n", /E7106/],
        ["kfa-import", "(ns t (:require [bad-h :as h]) (:export [efi-main]))\n(defn efi-main [a b] (kernel-jump-to (kernel-function-address h/rd) b))\n", /E7109/],
      ];
      for (const [idx, [nm, src, code]] of negCases.entries()) {
        const entryRel = `/neg-${idx}.kotoba`;
        writeFileSync(path.join(work, entryRel.slice(1)), src);
        const lk = mkLock(entryRel, "lib");
        checkRefuse(
          nm,
          ["compile", entryRel, "--target", "x86_64-aiueos-uefi-v1", "--source-path", "/lib", "--source-lock", lk.file, "--source-lock-sha256", lk.sha, "--output", `neg-${idx}.efi`],
          code,
          `neg-${idx}.efi`,
        );
      }

      if (!canReachGad()) {
        t.skip("gad unreachable: the Part C OVMF boot was not run");
        return;
      }
      const remoteDir = execFileSync(
        "ssh",
        ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad", "mktemp -d /tmp/amu-w7-efi-c.XXXXXX"],
        { cwd: ROOT, encoding: "utf8", timeout: 20_000 },
      ).trim();
      assert.ok(remoteDir.startsWith("/tmp/amu-w7-efi-c."), `unexpected gad remote dir: ${remoteDir}`);
      try {
        execFileSync(
          "scp",
          ["-q", "-o", "BatchMode=yes", path.join(work, "BOOTX64.EFI"), path.join(work, "KERNEL.ELF"), `gad:${remoteDir}/`],
          { cwd: ROOT, timeout: 60_000 },
        );
        const py = [
          "import json, shutil, subprocess",
          "from pathlib import Path",
          `d = Path(${JSON.stringify(remoteDir)})`,
          "(d / 'boot/EFI/BOOT').mkdir(parents=True)",
          "(d / 'boot/EFI/AIUEOS').mkdir(parents=True)",
          "shutil.copy(d / 'BOOTX64.EFI', d / 'boot/EFI/BOOT/BOOTX64.EFI')",
          "shutil.copy(d / 'KERNEL.ELF', d / 'boot/EFI/AIUEOS/KERNEL.ELF')",
          "shutil.copy('/usr/share/OVMF/OVMF_VARS_4M.fd', d / 'vars.fd')",
          "cmd = ['qemu-system-x86_64', '-enable-kvm', '-cpu', 'host', '-m', '512M', '-nographic', '-no-reboot',",
          "  '-drive', 'if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd',",
          "  '-drive', 'if=pflash,format=raw,file=' + str(d / 'vars.fd'),",
          "  '-drive', 'format=raw,file=fat:rw:' + str(d / 'boot'),",
          "  '-serial', 'file:' + str(d / 'serial.log'), '-display', 'none']",
          "try:",
          "  status = subprocess.run(cmd, capture_output=True, timeout=60).returncode",
          "except subprocess.TimeoutExpired:",
          "  status = 'timeout'",
          "log = (d / 'serial.log').read_bytes().decode('latin-1')",
          "print(json.dumps({'status': status, 'log': log}))",
        ].join("\n");
        const raw = execFileSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "gad", "python3 -"], {
          cwd: ROOT,
          input: py,
          encoding: "utf8",
          timeout: 120_000,
        });
        const run = JSON.parse(raw) as { status: number | string; log: string };
        assert.equal(run.status, 0, run.log);
        const after = run.log.slice(run.log.indexOf("BdsDxe: starting"));
        assert.match(after, /AIUEOS LOADER\r\n/, after);
        assert.match(after, /entry  0000000000101000\r\n/, after);
        assert.match(after, /verdict 0 2 5 24 23 41\r\n/, after);
        assert.match(after, /page 1\r\n/, after);
        assert.match(after, /window 0 4 3 6 7\r\n/, after);
        assert.match(after, /digest 0 4\r\n/, after);
        assert.match(after, /esp 0 0 3 0 0 0\r\n/, after);
        assert.match(after, /boot 1 1 0 110872 110872 1052672 1081344 1052672 1081344\r\n/, after);
        assert.match(after, /map 0 \d+ (?:48|[5-9]\d|\d{3,})\r\n/, after);
        assert.match(after, /parked 1\r\n/, after);
        assert.doesNotMatch(after, /xstat /, after);
      } finally {
        runCmd("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad", `rm -rf ${remoteDir}`], ROOT);
      }
      assert.ok(readdirSync(loaderDir).length >= 3);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("admits compiler-appended generic __nm-* templates on kernel/UEFI/scalar routes without weakening refusals (KOTOBA-1088)", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-k1088-nm-lib-"));
    try {
      const compile = (name: string, src: string, target: string, extra: readonly string[] = []) => {
        const srcFile = `${name}.kotoba`;
        const outFile = `${name}-${target}-${extra.join("_")}.out`;
        writeFileSync(path.join(work, srcFile), src);
        return {
          res: runNativeRoot(AMU_ROOT, work, ["compile", `/${srcFile}`, "--target", target, ...extra, "--output", `/${outFile}`]),
          outPath: path.join(work, outFile),
        };
      };

      const locals: readonly [string, string][] = [
        ["local_min", "(ns t (:export [foo]))\n(defn foo [a :i64] :i64 (let [min a] (if (< min 0) 1 0)))\n"],
        ["local_max", "(ns t (:export [foo]))\n(defn foo [a :i64] :i64 (let [max a] (if (> max 0) 1 0)))\n"],
        ["local_abs", "(ns t (:export [foo]))\n(defn foo [a :i64] :i64 (let [abs a] abs))\n"],
        ["local_even", "(ns t (:export [foo]))\n(defn foo [a :i64] :i64 (let [even? a] even?))\n"],
        ["local_odd", "(ns t (:export [foo]))\n(defn foo [a :i64] :i64 (let [odd? a] odd?))\n"],
        ["param_all", "(ns t (:export [foo]))\n(defn foo [min :i64 max :i64 abs :i64 even? :i64 odd? :i64] :i64 (+ (+ (+ min max) abs) (+ even? odd?)))\n"],
      ];
      for (const [nm, src] of locals) {
        for (const tgt of ["x86_64-aiueos-kernel-v1", "aarch64-aiueos-kernel-v1"]) {
          const { res, outPath } = compile(nm, src, tgt, ["--artifact", "object"]);
          assert.equal(res.status, 0, `${nm} (${tgt}): ${res.stderr}`);
          const hdr = readFileSync(outPath).subarray(0, 20);
          assert.equal(hdr.subarray(0, 4).toString("latin1"), "\x7fELF", `${nm} (${tgt}) ELF magic`);
          assert.equal(hdr.readUInt16LE(16), 1, `${nm} (${tgt}) ET_REL`);
        }
      }

      const scalarAll = "(ns t (:export [main]))\n(defn main [] :i64 (let [min 7 max 9 abs 1 even? 2 odd? 3] (+ (+ min max) (+ abs (+ even? odd?)))))\n";
      assert.equal(compile("scalar_all_linux", scalarAll, "x86_64-linux").res.status, 0);
      assert.equal(compile("scalar_all_img", scalarAll, "x86_64-aiueos-kernel-v1", ["--artifact", "image"]).res.status, 0);
      const uefiAll = "(ns t (:export [efi-main]))\n(defn efi-main [h :i64 st :i64] :i64 (let [min h max st abs 1 even? 2 odd? 3] (+ (+ min max) (+ abs (+ even? odd?)))))\n";
      assert.equal(compile("uefi_all", uefiAll, "x86_64-aiueos-uefi-v1", ["--artifact", "application"]).res.status, 0);

      const calledKernel =
        "(ns t (:export [check_even check_odd check_abs check_min3 check_max3]))\n" +
        "(defn check_even [x :i64] :bool (even? x))\n" +
        "(defn check_odd [x :i64] :bool (odd? x))\n" +
        "(defn check_abs [x :i64] :i64 (abs x))\n" +
        "(defn check_min3 [a :i64 b :i64 c :i64] :i64 (min a b c))\n" +
        "(defn check_max3 [a :i64 b :i64 c :i64] :i64 (max a b c))\n";
      for (const tgt of ["x86_64-aiueos-kernel-v1", "aarch64-aiueos-kernel-v1"]) {
        const { res } = compile("called_nm", calledKernel, tgt, ["--artifact", "object"]);
        assert.equal(res.status, 0, `called_nm (${tgt}): ${res.stderr}`);
      }
      const calledUefi =
        "(ns t (:export [efi-main]))\n" +
        "(defn efi-main [h :i64 st :i64] :i64 (+ (if (even? h) 1 0) (+ (if (odd? st) 2 0) (+ (abs -5) (+ (min 9 3 7) (max 1 8 4))))))\n";
      const uefiCallRes = compile("called_nm_uefi", calledUefi, "x86_64-aiueos-uefi-v1", ["--artifact", "application"]);
      assert.equal(uefiCallRes.res.status, 0, `called_nm_uefi: ${uefiCallRes.res.stderr}`);

      const negatives: readonly [string, string, string, readonly string[], readonly string[]][] = [
        ["user_any_alone", "(ns t (:export [foo]))\n(defn- bad [x :any] :i64 0)\n(defn foo [x :i64] :i64 x)\n", "E7102", ["x86_64-aiueos-kernel-v1", "aarch64-aiueos-kernel-v1"], ["--artifact", "object"]],
        ["user_any_with_min", "(ns t (:export [foo]))\n(defn- bad [x :any] :i64 0)\n(defn foo [x :i64] :i64 (let [min x] min))\n", "E7102", ["x86_64-aiueos-kernel-v1", "aarch64-aiueos-kernel-v1"], ["--artifact", "object"]],
        ["user_nm_fake_alone", "(ns t (:export [foo]))\n(defn- __nm-fake [x :any] :i64 0)\n(defn foo [x :i64] :i64 x)\n", "E7102", ["x86_64-aiueos-kernel-v1", "aarch64-aiueos-kernel-v1"], ["--artifact", "object"]],
        ["user_nm_fake_with_min", "(ns t (:export [foo]))\n(defn- __nm-fake [x :any] :i64 0)\n(defn foo [x :i64] :i64 (let [min x] min))\n", "E7102", ["x86_64-aiueos-kernel-v1", "aarch64-aiueos-kernel-v1"], ["--artifact", "object"]],
        ["user_nm_fake_scalar", "(ns t (:export [foo]))\n(defn- __nm-fake [x :any] :i64 0)\n(defn foo [x :i64] :i64 (let [min x] min))\n", "E7102", ["x86_64-linux"], []],
        ["exported_any", "(ns t (:export [bad]))\n(defn bad [x :any] :i64 0)\n", "E2183", ["x86_64-aiueos-kernel-v1"], ["--artifact", "object"]],
        ["extern_nonzero_with_min", "(ns t (:export [foo]))\n(defn foo [x :i64] :i64 (let [min x] (extern-bad min)))\n(defn- extern-bad [x :i64] :i64 (+ x 1))\n", "E7102", ["x86_64-aiueos-kernel-v1"], ["--artifact", "object"]],
        ["non_scalar_range", "(ns t (:export [foo]))\n(defn foo [] :i64 (count (range 5)))\n", "E710", ["x86_64-aiueos-kernel-v1"], ["--artifact", "object"]],
        ["non_scalar_first", "(ns t (:export [foo]))\n(defn foo [] :i64 (first [1 2]))\n", "E710", ["x86_64-aiueos-kernel-v1"], ["--artifact", "object"]],
        ["non_scalar_println", "(ns t (:export [foo]))\n(defn foo [] :i64 (do (println \"hi\") 0))\n", "E710", ["x86_64-aiueos-kernel-v1"], ["--artifact", "object"]],
        ["non_scalar_trim", "(ns t (:export [foo]))\n(defn foo [] :i64 (string-length (string-trim \" a \")))\n", "E710", ["x86_64-aiueos-kernel-v1"], ["--artifact", "object"]],
        ["non_scalar_user_vec", "(ns t (:export [foo]))\n(defn- bad [v :vector-i64] :i64 (vector-count v))\n(defn foo [x :i64] :i64 x)\n", "E7102", ["x86_64-aiueos-kernel-v1"], ["--artifact", "object"]],
      ];
      for (const [nm, src, expected, tgts, extra] of negatives) {
        for (const tgt of tgts) {
          const { res, outPath } = compile(`neg_${nm}`, src, tgt, extra);
          assert.notEqual(res.status, 0, `${nm} (${tgt}) must fail`);
          assert.ok(res.stderr.includes(expected), `${nm} (${tgt}): expected ${expected}, got ${res.stderr}`);
          assert.ok(!existsSync(outPath), `${nm} (${tgt}) wrote ${outPath}`);
        }
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("loads at high ImageBase (0x05000000) and allocates kernel/linker.ld .high_bss [0x400000, 0x600000) on gad OVMF KVM (KOTOBA-1045 / KOTOBA-1048)", (t) => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-uefi-hbase-"));
    try {
      const src = [
        "(defn- put [out s] (kernel-uefi-call2 out 8 out s))",
        "(defn- shutdown [st] (let [rt (kernel-load-ptr st 88)] (kernel-uefi-call4 rt 104 2 0 0 0)))",
        "(defn efi-main [h st]",
        "  (let [out (kernel-load-ptr st 64)",
        "        bs (kernel-load-ptr st 96)",
        "        scr (kernel-scratch-region)",
        "        clr-li (kernel-store-u64-16k scr 16384 0 0)",
        "        li-st (kernel-uefi-call4 bs 152 h (guid \"5B1B31A1-9562-11D2-8E3F-00A0C969723B\") (kernel-subregion scr 16384 0 8) 0)",
        "        li (kernel-load-u64-16k scr 16384 0)",
        "        base (if (and (= li-st 0) (not= li 0)) (kernel-load-ptr li 64) 0)",
        "        set-hint (kernel-store-u64-16k scr 16384 64 4194304)",
        "        al-st (kernel-uefi-call4 bs 40 2 2 512 (kernel-subregion scr 16384 64 8))",
        "        got (kernel-load-u64-16k scr 16384 64)",
        "        p0 (if (= base 83886080) (put out (ucs2 \"IMAGE_BASE_OK\\r\\n\")) (put out (ucs2 \"IMAGE_BASE_BAD\\r\\n\")))",
        "        p1 (if (and (= al-st 0) (= got 4194304)) (put out (ucs2 \"HIGH_BSS_OK\\r\\n\")) (put out (ucs2 \"HIGH_BSS_BAD\\r\\n\")))]",
        "    (kernel-jump-to (kernel-function-address shutdown) st)))",
      ].join("\n");
      writeFileSync(path.join(work, "hbase.kotoba"), src + "\n");
      const r = runNativeRoot(AMU_ROOT, work, ["compile", "hbase.kotoba", "--target", "x86_64-aiueos-uefi-v1", "--output", "hbase.efi"]);
      assert.equal(r.status, 0, r.stderr);
      const img = readFileSync(path.join(work, "hbase.efi"));
      const pe = img.readUInt32LE(0x3c);
      assert.equal(img.readBigUInt64LE(pe + 24 + 24), 0x05000000n, "ImageBase must be 0x05000000");
      if (runCmd("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "gad@gad", "true"], ROOT).status !== 0) {
        t.skip("gad@gad unreachable: high ImageBase OVMF boot skipped");
        return;
      }
      const remoteDir = execFileSync(
        "ssh",
        ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad@gad", "mktemp -d /tmp/amu-uefi-hbase.XXXXXX"],
        { cwd: ROOT, encoding: "utf8", timeout: 20_000 },
      ).trim();
      assert.ok(remoteDir.startsWith("/tmp/amu-uefi-hbase."), `unexpected remote dir: ${remoteDir}`);
      try {
        execFileSync("scp", ["-q", "-o", "BatchMode=yes", path.join(work, "hbase.efi"), `gad@gad:${remoteDir}/hbase.efi`], {
          cwd: ROOT,
          timeout: 60_000,
        });
        const py = [
          "import json, shutil, subprocess",
          "from pathlib import Path",
          `d = Path(${JSON.stringify(remoteDir)})`,
          "(d / 'boot/EFI/BOOT').mkdir(parents=True)",
          "shutil.copy(d / 'hbase.efi', d / 'boot/EFI/BOOT/BOOTX64.EFI')",
          "shutil.copy('/usr/share/OVMF/OVMF_VARS_4M.fd', d / 'vars.fd')",
          "cmd = ['qemu-system-x86_64', '-enable-kvm', '-m', '256', '-machine', 'q35',",
          "  '-drive', 'if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd',",
          "  '-drive', 'if=pflash,format=raw,file=' + str(d / 'vars.fd'),",
          "  '-drive', 'format=raw,file=fat:rw:' + str(d / 'boot'),",
          "  '-display', 'none', '-serial', 'file:' + str(d / 'serial.log'), '-net', 'none', '-no-reboot']",
          "try:",
          "  status = subprocess.run(cmd, capture_output=True, timeout=60).returncode",
          "except subprocess.TimeoutExpired:",
          "  status = 'timeout'",
          "log = (d / 'serial.log').read_bytes().decode('latin-1')",
          "print(json.dumps({'status': status, 'log': log}))",
        ].join("\n");
        const raw = execFileSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "gad@gad", "python3 -"], {
          cwd: ROOT,
          input: py,
          encoding: "utf8",
          timeout: 120_000,
        });
        const run = JSON.parse(raw) as { status: number | string; log: string };
        assert.equal(run.status, 0, run.log);
        const after = run.log.slice(run.log.indexOf("BdsDxe: starting"));
        assert.match(after, /IMAGE_BASE_OK\r\n/, after);
        assert.match(after, /HIGH_BSS_OK\r\n/, after);
      } finally {
        runCmd("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad@gad", `rm -rf ${remoteDir}`], ROOT);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
