// Regression & negative-control test for KOTOBA-1047 dual-ISA driver boundaries:
// 1. kernel-fence-load / kernel-fence-store / kernel-fence-full (dmb ld / dmb st / dmb sy) on aarch64-aiueos-kernel-v1
// 2. OP-STR + string-length + odd-length .text 8-byte padding + AAPCS64 :f64 exports on aarch64-aiueos-kernel-v1 object route
// 3. Honest fail-closed boundaries: kernel-out-u32 / kernel-in-u32 (E2101), OP-STR on --artifact shared (E7101),
//    :string export (refused), and kernel-sysreg-* + kernel-fence-* on --artifact shared (E7113)
// 4. Live execution parity on gad@gad (native x86_64 + qemu-aarch64-static via Android NDK) when reachable
// Run: TMPDIR=... node --experimental-strip-types --test --test-concurrency=1 scripts/seed/amu-k1047-drivers-dual-isa.test.mts
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

function parseElf64DataAlign(buf: Buffer): { machine: number; dataOff: bigint; shAddralign: bigint } {
  assert.equal(buf.subarray(0, 4).toString("latin1"), "\x7fELF");
  const machine = buf.readUInt16LE(18);
  const shoff = Number(buf.readBigUInt64LE(40));
  const shentsize = buf.readUInt16LE(58);
  const shnum = buf.readUInt16LE(60);
  const shstrndx = buf.readUInt16LE(62);
  const shstrOff = Number(buf.readBigUInt64LE(shoff + shstrndx * shentsize + 24));
  for (let i = 0; i < shnum; i += 1) {
    const o = shoff + i * shentsize;
    const nameOff = shstrOff + buf.readUInt32LE(o);
    let end = nameOff;
    while (end < buf.length && buf[end] !== 0) end += 1;
    if (buf.subarray(nameOff, end).toString("utf8") === ".data") {
      return {
        machine,
        dataOff: buf.readBigUInt64LE(o + 24),
        shAddralign: buf.readBigUInt64LE(o + 48),
      };
    }
  }
  throw new Error(".data section not found");
}

const FENCE_SRC = `(ns fencetest (:export [f_load f_store f_full]))
(defn f_load [] :i64 (kernel-fence-load))
(defn f_store [] :i64 (kernel-fence-store))
(defn f_full [] :i64 (kernel-fence-full))
`;

const KCG_PARITY_SRC = `(ns kcgtest (:export [ident_len tsc_ns_bits tsc_ns mix_f64]))
(defn- s0 [] :string "AIUEOS-O1")
(defn- s1 [] :string "x86_64-aiueos-kernel-v1")
(defn- s2 [] :string "7735HS/日本")
(defn- s3 [] :string "x")
(defn- s_empty [] :string "")
(defn- pick [sel :i64] :string
  (cond (= sel 0) (s0) (= sel 1) (s1) (= sel 2) (s2) (= sel 3) (s3) :else (s_empty)))
(defn- blen [s :string] :i64 (string-length s))
(defn ident_len [sel :i64] :i64
  (if (and (>= sel 0) (<= sel 4)) (blen (pick sel)) -1201))
(defn- i2f [n :i64] :f64
  (f64-sub (f64-from-bits (bit-or 4841369599423283200 n)) (f64-from-bits 4841369599423283200)))
(defn- ns_of [ticks :f64 khz :f64] :f64
  (f64-div (f64-mul ticks (f64-from-bits 4696837146684686336)) khz))
(defn tsc_ns_bits [ticks :i64 khz :i64] :i64 (f64-to-bits (ns_of (i2f ticks) (i2f khz))))
(defn tsc_ns [ticks :f64 khz :f64] :f64 (ns_of ticks khz))
(defn mix_f64 [a :i64 b :f64 c :i64 d :f64 e :i64] :f64
  (f64-add (f64-add (i2f a) b) (f64-add (f64-add (i2f c) d) (i2f e))))
`;

describe("KOTOBA-1047 dual-ISA driver boundaries (fences, string literals, AAPCS64 :f64 exports)", () => {
  it("preserves single-file byte identity, emits valid A64 barriers & :f64 shims, aligns .data, and runs live on gad@gad", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-k1047-drv-"));
    try {
      // Single-file byte identity
      writeFileSync(path.join(work, "one_x64.kotoba"), "(ns one (:export [f]))\n(defn f [x :i64] :i64 (+ x 1))\n");
      const rx1 = runRoot(work, ["compile", "one_x64.kotoba", "--target", "x86_64-aiueos-kernel-v1", "--artifact", "object", "--output", "one_x64.o", "--fuel", "1024"]);
      assert.equal(rx1.status, 0, rx1.stderr);
      assert.equal(sha256Hex(readFileSync(path.join(work, "one_x64.o"))), X64_ONE_EXPORT_SHA256);

      writeFileSync(path.join(work, "one_a64.kotoba"), "(ns a64one (:export [f]))\n(defn f [x :i64] :i64 (+ x 1))\n");
      const ra1 = runRoot(work, ["compile", "one_a64.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--artifact", "object", "--output", "one_a64.o", "--fuel", "1024"]);
      assert.equal(ra1.status, 0, ra1.stderr);
      assert.equal(sha256Hex(readFileSync(path.join(work, "one_a64.o"))), A64_ONE_EXPORT_SHA256);

      writeFileSync(path.join(work, "fences.kotoba"), FENCE_SRC);
      writeFileSync(path.join(work, "kcg.kotoba"), KCG_PARITY_SRC);

      for (const [name, arch, out] of [
        ["fences.kotoba", "x86_64-aiueos-kernel-v1", "fences_x64.o"],
        ["fences.kotoba", "aarch64-aiueos-kernel-v1", "fences_a64.o"],
        ["kcg.kotoba", "x86_64-aiueos-kernel-v1", "kcg_x64.o"],
        ["kcg.kotoba", "aarch64-aiueos-kernel-v1", "kcg_a64.o"],
      ] as const) {
        const r = runRoot(work, ["compile", name, "--target", arch, "--artifact", "object", "--output", out, "--fuel", "100000"]);
        assert.equal(r.status, 0, `${out}: ${r.stderr}`);
      }

      // .data must remain 8-byte aligned even with odd-byte-length strings in .text
      const kcgA64 = parseElf64DataAlign(readFileSync(path.join(work, "kcg_a64.o")));
      assert.equal(kcgA64.machine, 183);
      assert.equal(kcgA64.dataOff % 8n, 0n);

      if (canReachGad()) {
        const remote = execFileSync(
          "ssh",
          ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "gad@gad", "mktemp -d /tmp/amu-k1047-drv.XXXXXX"],
          { encoding: "utf8", timeout: 20_000 },
        ).trim();
        try {
          execFileSync(
            "scp",
            ["-q", "-o", "BatchMode=yes",
              path.join(work, "fences_x64.o"), path.join(work, "fences_a64.o"),
              path.join(work, "kcg_x64.o"), path.join(work, "kcg_a64.o"),
              `gad@gad:${remote}/`],
            { timeout: 60_000 },
          );
          const py = `
import glob, os, pathlib, re, shutil, subprocess
d = pathlib.Path(${JSON.stringify(remote)})
cands = (
    sorted(glob.glob(os.path.expanduser("~/android-sdk/ndk/*/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android35-clang")))
    + sorted(glob.glob("/usr/lib/android-sdk/ndk/*/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android35-clang"))
)
ndk = next((p for p in cands if pathlib.Path(p).exists()), "")
assert ndk and shutil.which("qemu-aarch64-static"), f"missing aarch64 NDK ({ndk}) or qemu-aarch64-static"
objdump = str(pathlib.Path(ndk).parent / "llvm-objdump")
fd = subprocess.check_output([objdump, "-d", "--no-show-raw-insn", str(d / "fences_a64.o")], text=True)
assert re.search(r"\\bdmb\\s+ld\\b", fd), fd
assert re.search(r"\\bdmb\\s+st\\b", fd), fd
assert re.search(r"\\bdmb\\s+sy\\b", fd), fd
kd = subprocess.check_output([objdump, "-d", "--no-show-raw-insn", str(d / "kcg_a64.o")], text=True)
assert re.search(r"\\bfmov\\s+x1,\\s*d0\\b", kd), kd
assert re.search(r"\\bfmov\\s+x3,\\s*d1\\b", kd), kd
assert re.search(r"\\bfmov\\s+d0,\\s*x0\\b", kd), kd
(d / "t.c").write_text(r'''
#include <stdint.h>
#include <stdio.h>
#include <string.h>
extern int64_t f_load(void);
extern int64_t f_store(void);
extern int64_t f_full(void);
extern int64_t ident_len(int64_t sel);
extern int64_t tsc_ns_bits(int64_t ticks, int64_t khz);
extern double tsc_ns(double ticks, double khz);
extern double mix_f64(int64_t a, double b, int64_t c, double d, int64_t e);
int main(void) {
  int64_t fl = f_load() + f_store() + f_full();
  int64_t l0 = ident_len(0), l1 = ident_len(1), l2 = ident_len(2), l3 = ident_len(3), l4 = ident_len(4), l9 = ident_len(9);
  int64_t nb = tsc_ns_bits(3500, 3500);
  double nbd = 0.0;
  memcpy(&nbd, &nb, 8);
  double ns = tsc_ns(7000.0, 3500.0);
  double mx = mix_f64(10, 0.25, 20, 0.5, 30);
  printf("fl=%lld l=[%lld,%lld,%lld,%lld,%lld,%lld] nbd=%.1f ns=%.1f mx=%.2f\\n",
         (long long)fl, (long long)l0, (long long)l1, (long long)l2, (long long)l3, (long long)l4, (long long)l9, nbd, ns, mx);
  return (fl==0 && l0==9 && l1==23 && l2==13 && l3==1 && l4==0 && l9==-1201 && nbd==1000000.0 && ns==2000000.0 && mx==60.75) ? 0 : 1;
}
''')
subprocess.check_call(["cc", "-O2", str(d/"t.c"), str(d/"fences_x64.o"), str(d/"kcg_x64.o"), "-o", str(d/"tx64")])
print("X64:", subprocess.check_output([str(d/"tx64")], text=True).strip())
subprocess.check_call([ndk, "-static", "-O2", str(d/"t.c"), str(d/"fences_a64.o"), str(d/"kcg_a64.o"), "-o", str(d/"ta64")])
print("A64:", subprocess.check_output(["qemu-aarch64-static", str(d/"ta64")], text=True).strip())
`;
          const out = execFileSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "gad@gad", "timeout 60 python3 -"], {
            input: py,
            encoding: "utf8",
            timeout: 120_000,
          });
          assert.match(out, /X64: fl=0 l=\[9,23,13,1,0,-1201\] nbd=1000000\.0 ns=2000000\.0 mx=60\.75/);
          assert.match(out, /A64: fl=0 l=\[9,23,13,1,0,-1201\] nbd=1000000\.0 ns=2000000\.0 mx=60\.75/);
        } finally {
          spawnSync("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "gad@gad", `rm -rf ${remote}`], { stdio: "ignore" });
        }
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("keeps honest fail-closed refusals (kernel-out-u32 E2101, shared OP-STR E7101, :string export, shared fence+sysreg E7113)", () => {
    const work = mkdtempSync(path.join(os.tmpdir(), "amu-k1047-drv-neg-"));
    try {
      const checkRefused = (name: string, args: readonly string[], out: string, re: RegExp) => {
        const r = runRoot(work, args);
        assert.notEqual(r.status, 0, `${name}: expected refusal, got 0`);
        assert.match(r.stderr, re, `${name}: ${r.stderr}`);
        assert.equal(existsSync(path.join(work, out)), false, `${name}: wrote output`);
      };

      writeFileSync(path.join(work, "outport.kotoba"), "(ns p (:export [f]))\n(defn f [v :i64] :i64 (kernel-out-u32 3320 v))\n");
      checkRefused("a64-out-u32", ["compile", "outport.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--artifact", "object", "--output", "outport.o"], "outport.o", /E2101.*kernel-out-u32/);

      writeFileSync(path.join(work, "inport.kotoba"), "(ns p (:export [f]))\n(defn f [] :i64 (kernel-in-u32 3324))\n");
      checkRefused("a64-in-u32", ["compile", "inport.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--artifact", "object", "--output", "inport.o"], "inport.o", /E2101.*kernel-in-u32/);

      writeFileSync(path.join(work, "str_shared.kotoba"), "(ns p (:export [f]))\n(defn- s [] :string \"abc\")\n(defn f [] :i64 (string-length (s)))\n");
      checkRefused("a64-str-shared", ["compile", "str_shared.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--artifact", "shared", "--output", "str.so"], "str.so", /E7101.*detail 16/);

      writeFileSync(path.join(work, "str_export.kotoba"), "(ns p (:export [f]))\n(defn f [] :string \"abc\")\n");
      checkRefused("a64-str-export", ["compile", "str_export.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--artifact", "object", "--output", "strexp.o"], "strexp.o", /E7102|E7101|E7106/);

      writeFileSync(path.join(work, "fence_sysreg.kotoba"), "(ns p (:export [f]))\n(defn f [] :i64 (+ (kernel-fence-load) (kernel-sysreg-read 1573024)))\n");
      checkRefused("a64-fence-sysreg-shared", ["compile", "fence_sysreg.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--artifact", "shared", "--output", "fs.so"], "fs.so", /E7113/);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
