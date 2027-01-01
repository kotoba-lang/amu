// Regression & negative-control test for KOTOBA-1047 PR 2:
// 1. kernel-try-lock-u32 / kernel-unlock-u32 on x86_64-aiueos-kernel-v1 and aarch64-aiueos-kernel-v1
// 2. Locked multi-module --artifact object (ET_REL) with --source-path / --source-lock on both ISAs
// 3. Live execution on gad@gad (native x86_64 + qemu-aarch64-static) when reachable (Rule 38: ssh gad@gad)
// Run: TMPDIR=... node --experimental-strip-types --test --test-concurrency=1 scripts/seed/amu-k1047-pr2-lock-multimod-obj.test.mts
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const AMU_ROOT = path.join(ROOT, "seed/bootstrap/aarch64-macos/amu-full-root.macho");
const X64_ONE_EXPORT_SHA256 = "4d68de1d09d2404b9df5bfabed223ae8b084962e26acee44f73a519e78122af7";
const A64_ONE_EXPORT_SHA256 = "d710bd0170d39382cce70b3ebd795c1cb54beee248f5a15e25b010842aa84181";

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function runRoot(work: string, args: readonly string[]): { status: number; stdout: string; stderr: string } {
  const fd = openSync(work, "r");
  try {
    const r = spawnSync(AMU_ROOT, [...args], {
      stdio: ["ignore", "pipe", "pipe", fd],
      encoding: "utf8",
      env: { ...process.env, KEXE_STACK_BYTES: "8388608" },
      timeout: 60_000,
    });
    return { status: r.status ?? -1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  } finally {
    closeSync(fd);
  }
}

function canReachGad(): boolean {
  const r = spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "gad@gad", "true"], {
    stdio: "ignore",
    timeout: 10_000,
  });
  return r.status === 0;
}

function findLlvmObjdump(): string {
  for (const cand of [
    "/opt/homebrew/Cellar/llvm@20/20.1.8/bin/llvm-objdump",
    "/opt/homebrew/opt/llvm/bin/llvm-objdump",
    "llvm-objdump",
  ]) {
    if (cand === "llvm-objdump" || existsSync(cand)) return cand;
  }
  return "llvm-objdump";
}

function parseCString(buf: Buffer, off: number): string {
  let end = off;
  while (end < buf.length && buf[end] !== 0) end += 1;
  return buf.subarray(off, end).toString("utf8");
}

function parseElf64(buf: Buffer) {
  assert.equal(buf.subarray(0, 4).toString("latin1"), "\x7fELF");
  assert.equal(buf[4], 2);
  assert.equal(buf[5], 1);
  const type = buf.readUInt16LE(16);
  const machine = buf.readUInt16LE(18);
  const phnum = buf.readUInt16LE(56);
  const shoff = Number(buf.readBigUInt64LE(40));
  const shentsize = buf.readUInt16LE(58);
  const shnum = buf.readUInt16LE(60);
  const shstrndx = buf.readUInt16LE(62);
  const shstrOff = Number(buf.readBigUInt64LE(shoff + shstrndx * shentsize + 24));
  const secs = [];
  for (let i = 0; i < shnum; i += 1) {
    const o = shoff + i * shentsize;
    secs.push({
      name: parseCString(buf, shstrOff + buf.readUInt32LE(o)),
      type: buf.readUInt32LE(o + 4),
      offset: buf.readBigUInt64LE(o + 24),
      size: buf.readBigUInt64LE(o + 32),
      info: buf.readUInt32LE(o + 44),
    });
  }
  const symSec = secs.find((s) => s.name === ".symtab")!;
  const strSec = secs.find((s) => s.name === ".strtab")!;
  const syms = [];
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
  return { type, machine, phnum, secs, syms };
}

function makeLock(work: string, entryRel: string, rootName: string, filesRel: readonly string[]): { file: string; sha: string } {
  const lines = ["KSL1", `entry ${entryRel}`, `root /${rootName}`];
  for (const rel of [...filesRel].sort()) {
    const h = sha256Hex(readFileSync(path.join(work, rel.replace(/^\//, ""))));
    lines.push(`file ${h} ${rel}`);
  }
  const body = lines.join("\n") + "\n";
  const file = `lock-${sha256Hex(entryRel).slice(0, 8)}.ksl`;
  writeFileSync(path.join(work, file), body);
  return { file, sha: sha256Hex(body) };
}

const LOCK_HARNESS_SRC = `(ns locktest (:export [lock_ops lock_try lock_unlock]))
(defn lock_try [b :i64 n :i64 i :i64] :i64 (kernel-try-lock-u32 b n i))
(defn lock_unlock [b :i64 n :i64 i :i64] :i64 (kernel-unlock-u32 b n i))
(defn lock_ops [b :i64 n :i64] :i64
  (let [c0 (kernel-store-u32-4k b n 0 0)
        a1 (kernel-try-lock-u32 b n 0)
        v1 (kernel-load-u32-4k b n 0)
        a2 (kernel-try-lock-u32 b n 0)
        u1 (kernel-unlock-u32 b n 0)
        v2 (kernel-load-u32-4k b n 0)
        u2 (kernel-unlock-u32 b n 0)
        c2 (kernel-store-u32-4k b n 0 2)
        u3 (kernel-unlock-u32 b n 0)
        v3 (kernel-load-u32-4k b n 0)]
    (if (and (= c0 0) (= a1 1) (= v1 1) (= a2 0)
             (= u1 1) (= v2 0) (= u2 0) (= c2 2) (= u3 0) (= v3 2))
      42 0)))
`;

describe("KOTOBA-1047 PR 2: dual-ISA kernel-try-lock-u32/unlock-u32 and locked multi-module --artifact object", () => {
  it("preserves single-file byte identity, emits valid lock instructions on x86_64 & aarch64, and runs live on gad@gad", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-k1047-p2-"));
    const objdump = findLlvmObjdump();
    try {
      // Single-file invariance checks
      writeFileSync(path.join(work, "one_x64.kotoba"), "(ns one (:export [f]))\n(defn f [x :i64] :i64 (+ x 1))\n");
      const rx1 = runRoot(work, ["compile", "one_x64.kotoba", "--target", "x86_64-aiueos-kernel-v1", "--artifact", "object", "--output", "one_x64.o", "--fuel", "1024"]);
      assert.equal(rx1.status, 0, rx1.stderr);
      assert.equal(sha256Hex(readFileSync(path.join(work, "one_x64.o"))), X64_ONE_EXPORT_SHA256);

      writeFileSync(path.join(work, "one_a64.kotoba"), "(ns a64one (:export [f]))\n(defn f [x :i64] :i64 (+ x 1))\n");
      const ra1 = runRoot(work, ["compile", "one_a64.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--artifact", "object", "--output", "one_a64.o", "--fuel", "1024"]);
      assert.equal(ra1.status, 0, ra1.stderr);
      assert.equal(sha256Hex(readFileSync(path.join(work, "one_a64.o"))), A64_ONE_EXPORT_SHA256);

      // Single-file lock objects
      writeFileSync(path.join(work, "lock.kotoba"), LOCK_HARNESS_SRC);
      const rxLock = runRoot(work, ["compile", "lock.kotoba", "--target", "x86_64-aiueos-kernel-v1", "--artifact", "object", "--output", "lock_x64.o"]);
      assert.equal(rxLock.status, 0, rxLock.stderr);
      const raLock = runRoot(work, ["compile", "lock.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--artifact", "object", "--output", "lock_a64.o"]);
      assert.equal(raLock.status, 0, raLock.stderr);

      const dx = spawnSync(objdump, ["-d", "--no-show-raw-insn", path.join(work, "lock_x64.o")], { encoding: "utf8" });
      assert.equal(dx.status, 0, dx.stderr);
      assert.match(dx.stdout, /lock[\s\S]*cmpxchgl/);
      const da = spawnSync(objdump, ["-d", "--no-show-raw-insn", path.join(work, "lock_a64.o")], { encoding: "utf8" });
      assert.equal(da.status, 0, da.stderr);
      assert.match(da.stdout, /ldaxr\s+w12,\s*\[x9\]/);
      assert.match(da.stdout, /stlxr\s+w13,\s*w11,\s*\[x9\]/);
      assert.match(da.stdout, /clrex/);

      // Locked multi-module diamond object with 12-param library helper (aiueos.sha256 pattern)
      mkdirSync(path.join(work, "src/lib"), { recursive: true });
      writeFileSync(
        path.join(work, "src/lib/base.kotoba"),
        "(ns lib.base (:export [sum12 lock_step]))\n" +
          "(defn sum12 [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64 a6 :i64 a7 :i64 a8 :i64 a9 :i64 a10 :i64 a11 :i64] :i64 " +
          "(+ (+ (+ (+ a0 a1) (+ a2 a3)) (+ (+ a4 a5) (+ a6 a7))) (+ (+ a8 a9) (+ a10 a11))))\n" +
          "(defn lock_step [b :i64 n :i64 v :i64] :i64 " +
          "(if (= (kernel-try-lock-u32 b n 0) 1) " +
          "(let [s (kernel-store-u8 b n 4 v) r (kernel-load-u8 b n 4) u (kernel-unlock-u32 b n 0)] (if (= u 1) (+ s r) -1)) -2))\n",
      );
      writeFileSync(
        path.join(work, "src/lib/left.kotoba"),
        "(ns lib.left (:require [lib.base :as b]) (:export [run_l]))\n" +
          "(defn run_l [x :i64] :i64 (b/sum12 x 1 2 3 4 5 6 7 8 9 10 11))\n",
      );
      writeFileSync(
        path.join(work, "src/lib/right.kotoba"),
        "(ns lib.right (:require [lib.base :refer [lock_step]]) (:export [run_r]))\n" +
          "(defn run_r [b :i64 n :i64 v :i64] :i64 (lock_step b n v))\n",
      );
      writeFileSync(
        path.join(work, "src/entry.kotoba"),
        "(ns entry (:require [lib.left :as l] [lib.right :as r]) (:export [mm_run mm_sum]))\n" +
          "(defn mm_sum [x :i64] :i64 (l/run_l x))\n" +
          "(defn mm_run [b :i64 n :i64 v :i64] :i64 (+ (r/run_r b n v) (l/run_l 0)))\n",
      );
      const lock = makeLock(work, "/src/entry.kotoba", "src", [
        "/src/entry.kotoba",
        "/src/lib/base.kotoba",
        "/src/lib/left.kotoba",
        "/src/lib/right.kotoba",
      ]);

      for (const [arch, mach, out] of [
        ["x86_64-aiueos-kernel-v1", 62, "mm_x64.o"],
        ["aarch64-aiueos-kernel-v1", 183, "mm_a64.o"],
      ] as const) {
        const rm = runRoot(work, [
          "compile", "/src/entry.kotoba",
          "--target", arch, "--artifact", "object",
          "--source-path", "/src", "--source-lock", lock.file, "--source-lock-sha256", lock.sha,
          "--output", out,
        ]);
        assert.equal(rm.status, 0, `${arch}: ${rm.stderr}`);
        assert.match(rm.stdout, /:format :elf64-rel/);
        const elf = parseElf64(readFileSync(path.join(work, out)));
        assert.equal(elf.type, 1);
        assert.equal(elf.machine, mach);
        assert.equal(elf.phnum, 0);
        assert.deepEqual(elf.secs.map((s) => s.name), ["", ".text", ".data", ".rela.text", ".symtab", ".strtab", ".shstrtab"]);
        assert.equal(elf.syms[1].name, "context");
        assert.equal(elf.syms[1].info, 0x01);
        assert.equal(elf.syms[1].size, 80n);
        assert.equal(elf.secs[4].info, 2);
        assert.deepEqual(elf.syms.slice(2).map((s) => s.name), ["mm_sum", "mm_run"]);
        assert.equal(elf.syms[2].value, 0n);
      }

      if (canReachGad()) {
        const remote = execFileSync(
          "ssh",
          ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "gad@gad", "mktemp -d /tmp/amu-k1047-p2.XXXXXX"],
          { encoding: "utf8", timeout: 20_000 },
        ).trim();
        try {
          execFileSync(
            "scp",
            ["-q", "-o", "BatchMode=yes",
              path.join(work, "lock_x64.o"), path.join(work, "lock_a64.o"),
              path.join(work, "mm_x64.o"), path.join(work, "mm_a64.o"),
              `gad@gad:${remote}/`],
            { timeout: 60_000 },
          );
          const py = `
import subprocess, pathlib
d = pathlib.Path(${JSON.stringify(remote)})
(d / "t.c").write_text(r'''
#include <stdint.h>
#include <stdio.h>
#include <string.h>
extern int64_t lock_ops(uint8_t *b, int64_t n);
extern int64_t lock_try(uint8_t *b, int64_t n, int64_t i);
extern int64_t lock_unlock(uint8_t *b, int64_t n, int64_t i);
extern int64_t mm_sum(int64_t x);
extern int64_t mm_run(uint8_t *b, int64_t n, int64_t v);
int main(void) {
  _Alignas(16) uint8_t buf[512];
  memset(buf, 0, sizeof(buf));
  int64_t r_ops = lock_ops(buf, 512);
  memset(buf, 0, sizeof(buf));
  int64_t r_t1 = lock_try(buf, 512, 0);
  int64_t r_t2 = lock_try(buf, 512, 0);
  int64_t r_u1 = lock_unlock(buf, 512, 0);
  int64_t r_ms = mm_sum(10);
  int64_t r_mr = mm_run(buf, 512, 17);
  printf("ops=%lld t1=%lld t2=%lld u1=%lld ms=%lld mr=%lld\\n",
         (long long)r_ops, (long long)r_t1, (long long)r_t2,
         (long long)r_u1, (long long)r_ms, (long long)r_mr);
  return (r_ops==42 && r_t1==1 && r_t2==0 && r_u1==1 && r_ms==76 && r_mr==100) ? 0 : 1;
}
''')
subprocess.check_call(["cc", "-O2", str(d/"t.c"), str(d/"lock_x64.o"), str(d/"mm_x64.o"), "-o", str(d/"tx64")])
print("X64:", subprocess.check_output([str(d/"tx64")], text=True).strip())
import glob, os, shutil
cands = (
    sorted(glob.glob(os.path.expanduser("~/android-sdk/ndk/*/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android35-clang")))
    + sorted(glob.glob("/usr/lib/android-sdk/ndk/*/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android35-clang"))
    + [os.path.expanduser("~/android-ndk-r27c/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android35-clang")]
)
ndk = next((p for p in cands if pathlib.Path(p).exists()), "")
assert ndk and shutil.which("qemu-aarch64-static"), f"missing aarch64 NDK ({ndk}) or qemu-aarch64-static"
subprocess.check_call([ndk, "-static", "-O2", str(d/"t.c"), str(d/"lock_a64.o"), str(d/"mm_a64.o"), "-o", str(d/"ta64")])
print("A64:", subprocess.check_output(["qemu-aarch64-static", str(d/"ta64")], text=True).strip())
`;
          const out = execFileSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "gad@gad", "timeout 60 python3 -"], {
            input: py,
            encoding: "utf8",
            timeout: 120_000,
          });
          assert.match(out, /X64: ops=42 t1=1 t2=0 u1=1 ms=76 mr=100/);
          assert.match(out, /A64: ops=42 t1=1 t2=0 u1=1 ms=76 mr=100/);
        } finally {
          spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad@gad", `rm -rf ${remote}`], { stdio: "ignore" });
        }
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("enforces fail-closed refusals (E6015, E7106, E2101, E2108, E7107, E7102, E2) with zero output written", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-k1047-p2-neg-"));
    try {
      mkdirSync(path.join(work, "src/lib"), { recursive: true });
      const checkRefused = (name: string, args: readonly string[], out: string, re: RegExp) => {
        const r = runRoot(work, args);
        assert.notEqual(r.status, 0, `${name}: expected refusal, got 0`);
        assert.match(r.stderr, re, `${name}: ${r.stderr}`);
        assert.equal(existsSync(path.join(work, out)), false, `${name}: wrote output`);
      };

      // Single-file E7106 on lock ops + E2101 on image-private intrinsic
      for (const arch of ["x86_64-aiueos-kernel-v1", "aarch64-aiueos-kernel-v1"] as const) {
        const tag = arch.startsWith("x86") ? "x64" : "a64";
        writeFileSync(path.join(work, "lit_lock.kotoba"), "(ns r (:export [f]))\n(defn f [n :i64] :i64 (kernel-try-lock-u32 4096 n 0))\n");
        checkRefused(`${tag}-lit-lock`, ["compile", "lit_lock.kotoba", "--target", arch, "--output", `${tag}-lit.o`], `${tag}-lit.o`, /E7106/);

        writeFileSync(path.join(work, "badlen_lock.kotoba"), "(ns r (:export [f]))\n(defn f [b :i64 n :i64] :i64 (kernel-unlock-u32 b 64 0))\n");
        checkRefused(`${tag}-badlen-lock`, ["compile", "badlen_lock.kotoba", "--target", arch, "--output", `${tag}-badlen.o`], `${tag}-badlen.o`, /E7106/);

        writeFileSync(path.join(work, "lv_priv.kotoba"), "(ns r (:export [f]))\n(defn f [] :i64 (kernel-value-runtime-capability-table))\n");
        checkRefused(`${tag}-lv-priv`, ["compile", "lv_priv.kotoba", "--target", arch, "--output", `${tag}-lv.o`], `${tag}-lv.o`, /E2101/);

        // 9-param root export refused (E2108, ADR 0384)
        writeFileSync(path.join(work, "nine_p.kotoba"), "(ns r (:export [f]))\n(defn f [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64 a6 :i64 a7 :i64 a8 :i64] :i64 a0)\n");
        checkRefused(`${tag}-nine-p`, ["compile", "nine_p.kotoba", "--target", arch, "--output", `${tag}-9p.o`], `${tag}-9p.o`, /E2108/);

        // Multi-module lock refusals
        writeFileSync(path.join(work, "src/lib/ok.kotoba"), "(ns lib.ok (:export [g]))\n(defn g [b :i64 n :i64] :i64 (kernel-load-u8 b n 0))\n");
        writeFileSync(path.join(work, "src/e_ok.kotoba"), "(ns eok (:require [lib.ok :as o]) (:export [f]))\n(defn f [b :i64 n :i64] :i64 (o/g b n))\n");
        const okLock = makeLock(work, "/src/e_ok.kotoba", "src", ["/src/e_ok.kotoba", "/src/lib/ok.kotoba"]);
        checkRefused(`${tag}-no-lock`, ["compile", "/src/e_ok.kotoba", "--target", arch, "--artifact", "object", "--source-path", "/src", "--output", `${tag}-nl.o`], `${tag}-nl.o`, /E6015/);
        checkRefused(`${tag}-bad-digest`, ["compile", "/src/e_ok.kotoba", "--target", arch, "--artifact", "object", "--source-path", "/src", "--source-lock", okLock.file, "--source-lock-sha256", "0".repeat(64), "--output", `${tag}-bd.o`], `${tag}-bd.o`, /E6015/);
        checkRefused(`${tag}-unpinned`, ["compile", "/src/e_ok.kotoba", "--target", arch, "--artifact", "object", "--source-path", "/src", "--unpinned", "--output", `${tag}-up.o`], `${tag}-up.o`, /E6015/);

        // Cross-module wrong length
        writeFileSync(path.join(work, "src/e_badlen.kotoba"), "(ns eb (:require [lib.ok :as o]) (:export [f]))\n(defn f [b :i64 n :i64] :i64 (o/g b 64))\n");
        const blLock = makeLock(work, "/src/e_badlen.kotoba", "src", ["/src/e_badlen.kotoba", "/src/lib/ok.kotoba"]);
        checkRefused(`${tag}-xmod-badlen`, ["compile", "/src/e_badlen.kotoba", "--target", arch, "--artifact", "object", "--source-path", "/src", "--source-lock", blLock.file, "--source-lock-sha256", blLock.sha, "--output", `${tag}-xbl.o`], `${tag}-xbl.o`, /E7106/);

        // Cross-module unpaired C-ABI export base (cas-verify/cid-v1-admit shape)
        writeFileSync(path.join(work, "src/e_unpaired.kotoba"), "(ns eu (:require [lib.ok :as o]) (:export [f]))\n(defn f [b :i64] :i64 (o/g b 32))\n");
        const upLock = makeLock(work, "/src/e_unpaired.kotoba", "src", ["/src/e_unpaired.kotoba", "/src/lib/ok.kotoba"]);
        checkRefused(`${tag}-xmod-unpaired`, ["compile", "/src/e_unpaired.kotoba", "--target", arch, "--artifact", "object", "--source-path", "/src", "--source-lock", upLock.file, "--source-lock-sha256", upLock.sha, "--output", `${tag}-xup.o`], `${tag}-xup.o`, /E7106/);

        // Multi-module 9-param root export (E2108)
        writeFileSync(path.join(work, "src/e_9p.kotoba"), "(ns e9 (:require [lib.ok :as o]) (:export [f]))\n(defn f [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64 a6 :i64 a7 :i64 a8 :i64] :i64 a0)\n");
        const p9Lock = makeLock(work, "/src/e_9p.kotoba", "src", ["/src/e_9p.kotoba", "/src/lib/ok.kotoba"]);
        checkRefused(`${tag}-xmod-9p`, ["compile", "/src/e_9p.kotoba", "--target", arch, "--artifact", "object", "--source-path", "/src", "--source-lock", p9Lock.file, "--source-lock-sha256", p9Lock.sha, "--output", `${tag}-x9p.o`], `${tag}-x9p.o`, /E2108/);

        // Multi-module 9 exports (E7102)
        const fns = Array.from({ length: 9 }, (_, i) => `(defn f${i} [x :i64] :i64 (+ x ${i}))`).join("\n");
        const names = Array.from({ length: 9 }, (_, i) => `f${i}`).join(" ");
        writeFileSync(path.join(work, "src/e_9x.kotoba"), `(ns e9x (:require [lib.ok :as o]) (:export [${names}]))\n${fns}\n`);
        const x9Lock = makeLock(work, "/src/e_9x.kotoba", "src", ["/src/e_9x.kotoba", "/src/lib/ok.kotoba"]);
        checkRefused(`${tag}-xmod-9x`, ["compile", "/src/e_9x.kotoba", "--target", arch, "--artifact", "object", "--source-path", "/src", "--source-lock", x9Lock.file, "--source-lock-sha256", x9Lock.sha, "--output", `${tag}-x9x.o`], `${tag}-x9x.o`, /E7102/);

        // Multi-module extern-* refused (E7102)
        writeFileSync(path.join(work, "src/e_ext.kotoba"), "(ns ee (:require [lib.ok :as o]) (:export [f]))\n(defn- extern-foo [x :i64] :i64 0)\n(defn f [x :i64] :i64 (extern-foo x))\n");
        const extLock = makeLock(work, "/src/e_ext.kotoba", "src", ["/src/e_ext.kotoba", "/src/lib/ok.kotoba"]);
        checkRefused(`${tag}-xmod-ext`, ["compile", "/src/e_ext.kotoba", "--target", arch, "--artifact", "object", "--source-path", "/src", "--source-lock", extLock.file, "--source-lock-sha256", extLock.sha, "--output", `${tag}-xext.o`], `${tag}-xext.o`, /E7102/);
      }

      // ADR 0400 port 0xe9 refused in multi-module x86_64 object (E7107)
      writeFileSync(path.join(work, "src/lib/port.kotoba"), "(ns lib.port (:export [p]))\n(defn p [x :i64] :i64 (kernel-out-u8 233 x))\n");
      writeFileSync(path.join(work, "src/e_port.kotoba"), "(ns ep (:require [lib.port :as p]) (:export [f]))\n(defn f [x :i64] :i64 (p/p x))\n");
      const portLock = makeLock(work, "/src/e_port.kotoba", "src", ["/src/e_port.kotoba", "/src/lib/port.kotoba"]);
      checkRefused("x64-xmod-port-0xe9", ["compile", "/src/e_port.kotoba", "--target", "x86_64-aiueos-kernel-v1", "--artifact", "object", "--source-path", "/src", "--source-lock", portLock.file, "--source-lock-sha256", portLock.sha, "--output", "x64-port.o"], "x64-port.o", /E7107/);

      // --artifact image refused on aarch64-aiueos-kernel-v1 --source-lock (drv-usage E1)
      const okLock2 = makeLock(work, "/src/e_ok.kotoba", "src", ["/src/e_ok.kotoba", "/src/lib/ok.kotoba"]);
      checkRefused("a64-xmod-image-e1", ["compile", "/src/e_ok.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--artifact", "image", "--source-path", "/src", "--source-lock", okLock2.file, "--source-lock-sha256", okLock2.sha, "--output", "a64-img.elf"], "a64-img.elf", /E1 usage:/);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
