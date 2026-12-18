#!/usr/bin/env python3
"""Live AArch64 SMP execution of Amu-emitted kernel atomics (KOTOBA-1045, amu-s2 agent part).

The native Amu compiler compiles a Kotoba fixture with --target aarch64-aiueos-kernel-v1. This script
links one copy of that ET_REL object per core into a flat EL1 image, behind a fixed boot stub whose
instruction words are listed below, and runs the image on QEMU `virt` with 4 cores. The stub turns the
MMU on (identity map: 0..1 GiB Device-nGnRnE, 1..2 GiB Normal write-back, inner shareable), starts
cores 1..3 with PSCI CPU_ON, and calls the fixture's `work` export on every core at once. `work`
counts with kernel-atomic-fetch-add64 and increments a plain u64 under a kernel-atomic-cas64 spin
lock released with kernel-atomic-store-rel. Core 0 waits for the others, reads the counter with the
fixture's `total` export (kernel-atomic-load-acq) and writes a record to the PL011 UART.

A third run (KOTOBA-1045, amu-s2-aarch64-smp-mmio) passes the PL011 UART as a window: on every core the
fixture reads MPIDR_EL1, writes and reads back TPIDR_EL1 and reads CNTVCT_EL0 through kernel-sysreg-read /
kernel-sysreg-write (ADR 0416), and core 0 writes "AMU-MMIO" to the UART data register through kernel-store-u32 with
kernel-dsb-sy after each byte. PASS needs the banner before the stub's record, each core's MPIDR equal to the stub's,
TPIDR read back as 0xA0 + Aff0 and a non-decreasing virtual count.

PASS needs: counter == plain == cores * iterations, `total` == counter, four distinct MPIDR values,
and PSCI CPU_ON success for cores 1..3. A negative control runs the same increment without the lock
and expects a lost update (plain < cores * iterations); it shows the lock is what keeps the count.

Every compile is the native compiler's. This script links, stages and observes; it does not qualify
ADR 0410 L1 (no physical device) and it is not a native CDCI gate.
Run: python3 scripts/seed/check-aiueos-aarch64-smp-live.py --output DIR [--accel hvf|tcg] [--iterations N]
"""

import argparse
import hashlib
import importlib.util
import json
import pathlib
import platform
import struct
import subprocess
import time

ROOT = pathlib.Path(__file__).resolve().parents[2]
CORES = 4
LOAD = 0x40100000
TABLE = LOAD + 0x1000
SHARED = LOAD + 0x2000
OBJS = LOAD + 0x4000
OBJ_STRIDE = 0x2000
STACKS = 0x40400000
UART = 0x09000000
COUNTER, LOCK, PLAIN, DONE, MPIDR, CPUON, TOTAL = 0x0, 0x40, 0x80, 0x300, 0x340, 0x380, 0x3C0
RECORD_LEN = 0x400
MAGIC = b"AMU-SMP1"

FIXTURE = """(ns smp (:export [work total]))
(defn- spin [l :i64] :i64 (if (= (kernel-atomic-cas64 l 0 1) 0) 0 (spin l)))
(defn work [c :i64 l :i64 b :i64 n :i64 k :i64] :i64
  (loop [i k]
    (if (= i 0) 0
      (let [x (kernel-atomic-fetch-add64 c 1)
            y (spin l)
            v (kernel-load-u64 b n 0)
            z (kernel-store-u64 b n 0 (+ v 1))
            w (kernel-atomic-store-rel l 0)]
        (recur (- i 1))))))
(defn total [c :i64] :i64 (kernel-atomic-load-acq c))
"""

# Negative control: the same plain increment with no lock. `c` and `l` are unused on purpose.
CONTROL = """(ns smp (:export [work total]))
(defn work [c :i64 l :i64 b :i64 n :i64 k :i64] :i64
  (loop [i k]
    (if (= i 0) 0
      (let [x (kernel-atomic-fetch-add64 c 1)
            v (kernel-load-u64 b n 0)
            z (kernel-store-u64 b n 0 (+ v 1))]
        (recur (- i 1))))))
(defn total [c :i64] :i64 (kernel-atomic-load-acq c))
"""


# MMIO / system registers on every core (ADR 0416 list, ADR 0410 L1 MMIO shape): the stub passes the PL011 UART window
# (u, un) and the shared PLAIN window (b, n). Each core reads MPIDR_EL1, writes TPIDR_EL1 = 0xA0 + Aff0 and reads it
# back, reads CNTVCT_EL0 twice, and stores [mpidr, tpidr, cntvct-delta-nonnegative] at b + 24 * Aff0. Core 0 also writes
# "AMU-MMIO\n" to the UART data register through a u32 window store, each byte followed by dsb sy.
MMIO = """(ns smp (:export [work total]))
(defn work [u :i64 un :i64 b :i64 n :i64 k :i64] :i64
  (let [m (kernel-sysreg-read 1573024)
        a (bit-and m 255)
        w (kernel-sysreg-write 1626240 (+ 160 a))
        t (kernel-sysreg-read 1626240)
        c0 (kernel-sysreg-read 1826880)
        c1 (kernel-sysreg-read 1826880)
        mono (if (>= c1 c0) 1 0)
        s0 (kernel-store-u64 b n (* 24 a) m)
        s1 (kernel-store-u64 b n (+ (* 24 a) 8) t)
        s2 (kernel-store-u64 b n (+ (* 24 a) 16) mono)
        z (kernel-dsb-sy)]
    (if (= a 0) (let [p0 (kernel-store-u32 u un 0 65) d0 (kernel-dsb-sy) p1 (kernel-store-u32 u un 0 77) d1 (kernel-dsb-sy) p2 (kernel-store-u32 u un 0 85) d2 (kernel-dsb-sy) p3 (kernel-store-u32 u un 0 45) d3 (kernel-dsb-sy) p4 (kernel-store-u32 u un 0 77) d4 (kernel-dsb-sy) p5 (kernel-store-u32 u un 0 77) d5 (kernel-dsb-sy) p6 (kernel-store-u32 u un 0 73) d6 (kernel-dsb-sy) p7 (kernel-store-u32 u un 0 79) d7 (kernel-dsb-sy) p8 (kernel-store-u32 u un 0 10) d8 (kernel-dsb-sy)] 0) 0)))
(defn total [c :i64] :i64 (kernel-atomic-load-acq c))
"""
MMIO_BANNER = b"AMU-MMIO\n"


def fail(msg):
    raise SystemExit(f"FAIL_AARCH64_SMP_LIVE: {msg}")


def pin(data):
    return {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


# ---- AArch64 encoders for the boot stub (each checked against a known word in selftest())
def movz(d, imm, hw=0): return 0xD2800000 | hw << 21 | (imm & 0xFFFF) << 5 | d
def movk(d, imm, hw): return 0xF2800000 | hw << 21 | (imm & 0xFFFF) << 5 | d
def mov64(d, v): return [movz(d, v & 0xFFFF)] + [movk(d, (v >> (16 * h)) & 0xFFFF, h) for h in (1, 2, 3)]
def sysreg(L, op0, op1, crn, crm, op2, t): return 0xD5000000 | L << 21 | op0 << 19 | op1 << 16 | crn << 12 | crm << 8 | op2 << 5 | t
def msr(reg, t): return sysreg(0, *reg, t)
def mrs(t, reg): return sysreg(1, *reg, t)
MAIR, TCR, TTBR0, SCTLR, MPIDR_EL1 = (3, 0, 10, 2, 0), (3, 0, 2, 0, 2), (3, 0, 2, 0, 0), (3, 0, 1, 0, 0), (3, 0, 0, 0, 5)
HVC, DSB_ISH, ISB, TLBI_VMALLE1, WFE, NOP = 0xD4000002, 0xD5033B9F, 0xD5033FDF, 0xD508871F, 0xD503205F, 0xD503201F
def b(off): return 0x14000000 | ((off >> 2) & 0x3FFFFFF)
def bl(off): return 0x94000000 | ((off >> 2) & 0x3FFFFFF)
def cbz(t, off): return 0xB4000000 | ((off >> 2) & 0x7FFFF) << 5 | t
def cbnz(t, off): return 0xB5000000 | ((off >> 2) & 0x7FFFF) << 5 | t
def cbnz_w(t, off): return 0x35000000 | ((off >> 2) & 0x7FFFF) << 5 | t
def bne(off): return 0x54000001 | ((off >> 2) & 0x7FFFF) << 5
def ldaxr(t, n): return 0xC85FFC00 | n << 5 | t
def stlxr(s, t, n): return 0xC800FC00 | s << 16 | n << 5 | t
def ldar(t, n): return 0xC8DFFC00 | n << 5 | t
def add_i(d, n, imm): return 0x91000000 | imm << 10 | n << 5 | d
def cmp_i(n, imm): return 0xF100001F | imm << 10 | n << 5
def subs_i(d, n, imm): return 0xF1000000 | imm << 10 | n << 5 | d
def add_r(d, n, m): return 0x8B000000 | m << 16 | n << 5 | d
def orr_r(d, n, m): return 0xAA000000 | m << 16 | n << 5 | d
def mov_r(d, m): return orr_r(d, 31, m)
def lsl(d, n, s): return 0xD3400000 | ((64 - s) % 64) << 16 | (63 - s) << 10 | n << 5 | d
def str_u(t, n, off): return 0xF9000000 | (off // 8) << 10 | n << 5 | t
def ldrb_post(t, n): return 0x38401400 | n << 5 | t
def strb(t, n): return 0x39000000 | n << 5 | t
def blr(n): return 0xD63F0000 | n << 5
def mov_sp(n): return add_i(31, n, 0)


def selftest():
    known = [(mrs(0, MPIDR_EL1), 0xD53800A0), (msr(SCTLR, 0), 0xD5181000), (mrs(0, SCTLR), 0xD5381000),
             (msr(TTBR0, 1), 0xD5182001), (msr(TCR, 1), 0xD5182041), (msr(MAIR, 1), 0xD518A201),
             (ldaxr(1, 0), 0xC85FFC01), (stlxr(2, 1, 0), 0xC802FC01), (ldar(1, 0), 0xC8DFFC01),
             (lsl(1, 19, 16), 0xD370BE61), (lsl(1, 19, 3), 0xD37DF261), (mov_r(0, 19), 0xAA1303E0),
             (add_i(1, 1, 1), 0x91000421), (cmp_i(1, 4), 0xF100103F), (blr(9), 0xD63F0120),
             (mov_sp(1), 0x9100003F), (str_u(1, 0, 8), 0xF9000401), (strb(1, 2), 0x39000041),
             (ldrb_post(1, 0), 0x38401401), (movz(0, 8), 0xD2800100)]
    for got, want in known:
        if got != want:
            fail(f"stub encoder {got:#010x} != {want:#010x}")


class Asm:
    def __init__(self, base):
        self.base, self.words, self.labels, self.fix = base, [], {}, []

    def here(self): return self.base + 4 * len(self.words)

    def label(self, name): self.labels[name] = self.here()

    def emit(self, *ws):
        for w in ws:
            self.words.extend(w if isinstance(w, list) else [w])

    def to(self, enc, name, *pre):
        self.fix.append((len(self.words), enc, name, pre))
        self.words.append(0)

    def bytes(self):
        for i, enc, name, pre in self.fix:
            self.words[i] = enc(*pre, self.labels[name] - (self.base + 4 * i)) if pre else enc(self.labels[name] - (self.base + 4 * i))
        return struct.pack(f"<{len(self.words)}I", *self.words)


def stub(work, total, iterations, conduit_hvc=True, mmio=False):
    a = Asm(LOAD)
    a.emit(movz(19, 0)); a.to(b, "common")
    a.label("secondary"); a.emit(mov_r(19, 0))
    a.label("common")
    a.emit(mov64(1, 0xFF00), msr(MAIR, 1))
    tcr = 25 | 1 << 8 | 1 << 10 | 3 << 12 | 1 << 23
    a.emit(mov64(1, tcr), msr(TCR, 1), mov64(1, TABLE), msr(TTBR0, 1), DSB_ISH, TLBI_VMALLE1, DSB_ISH, ISB)
    a.emit(mrs(1, SCTLR), mov64(2, 1 | 1 << 2 | 1 << 12), orr_r(1, 1, 2), msr(SCTLR, 1), ISB)
    a.emit(add_i(1, 19, 1), lsl(1, 1, 16), mov64(2, STACKS), add_r(1, 1, 2), mov_sp(1))
    a.emit(mov64(20, SHARED), mrs(1, MPIDR_EL1), lsl(2, 19, 3), add_r(2, 2, 20), str_u(1, 2, MPIDR))
    a.to(cbnz, "worker", 19)
    for core in range(1, CORES):
        a.emit(mov64(0, 0xC4000003), mov64(1, core), mov64(2, a.labels["secondary"]), mov64(3, core), HVC,
               str_u(0, 20, CPUON + 8 * core))
    a.label("worker")
    first = [mov64(0, UART), mov64(1, 512)] if mmio else [mov64(0, SHARED + COUNTER), mov64(1, SHARED + LOCK)]
    a.emit(*first, mov64(2, SHARED + PLAIN), mov64(3, 512),
           mov64(4, iterations), lsl(9, 19, 13), mov64(10, work), add_r(9, 9, 10), blr(9))
    a.emit(mov64(0, SHARED + DONE))
    a.label("done"); a.emit(ldaxr(1, 0), add_i(1, 1, 1), stlxr(2, 1, 0)); a.to(cbnz_w, "done", 2)
    a.to(cbnz, "park", 19)
    a.label("wait"); a.emit(ldar(1, 0), cmp_i(1, CORES)); a.to(bne, "wait")
    a.emit(mov64(0, SHARED + COUNTER), mov64(9, total), blr(9), str_u(0, 20, TOTAL))
    a.emit(mov64(0, SHARED), mov64(2, UART), mov64(3, RECORD_LEN))
    a.label("out"); a.emit(ldrb_post(1, 0), strb(1, 2), subs_i(3, 3, 1)); a.to(bne, "out")
    a.emit(mov64(0, 0x84000008), HVC)
    a.label("park"); a.emit(WFE); a.to(b, "park")
    return a.bytes()


def parse_rel(obj):
    if obj[:4] != b"\x7fELF" or struct.unpack_from("<HH", obj, 16) != (1, 183):
        fail("not an ELF64 ET_REL for EM_AARCH64")
    shoff, = struct.unpack_from("<Q", obj, 40)
    shnum, shstrndx = struct.unpack_from("<HH", obj, 60)
    sh = [struct.unpack_from("<IIQQQQIIQQ", obj, shoff + 64 * i) for i in range(shnum)]
    names = sh[shstrndx]
    nm = lambda off: obj[names[4] + off: obj.index(b"\0", names[4] + off)].decode()
    sec = {nm(s[0]): s for s in sh}
    data = lambda n: obj[sec[n][4]: sec[n][4] + sec[n][5]]
    sym, strtab = sec[".symtab"], sec[".strtab"]
    syms = []
    for i in range(sym[5] // 24):
        st_name, info, other, shndx, value, size = struct.unpack_from("<IBBHQQ", obj, sym[4] + 24 * i)
        name = obj[strtab[4] + st_name: obj.index(b"\0", strtab[4] + st_name)].decode()
        syms.append((name, shndx, value))
    index = {nm(s[0]): i for i, s in enumerate(sh)}
    relas = [struct.unpack_from("<QQq", data(".rela.text"), 24 * i) for i in range(len(data(".rela.text")) // 24)]
    return data(".text"), data(".data"), syms, index, relas


def link(obj, base):
    text, data, syms, index, relas = parse_rel(obj)
    data_at = base + ((len(text) + 0xFFF) & ~0xFFF)
    if data_at + len(data) > base + OBJ_STRIDE:
        fail("object too large for its slot")
    t = bytearray(text)
    for off, info, addend in relas:
        kind, s = info & 0xFFFFFFFF, info >> 32
        name, shndx, value = syms[s]
        if name != "context" or shndx != index[".data"]:
            fail(f"unexpected relocation symbol {name}")
        target, place = data_at + value + addend, base + off
        w, = struct.unpack_from("<I", t, off)
        if kind == 275:
            pages = ((target >> 12) - (place >> 12)) & 0x1FFFFF
            w = (w & 0x9F00001F) | (pages & 3) << 29 | (pages >> 2) << 5
        elif kind == 277:
            w = (w & 0xFFC003FF) | (target & 0xFFF) << 10
        else:
            fail(f"unexpected relocation type {kind}")
        struct.pack_into("<I", t, off, w)
    exports = {n: base + v for n, sh, v in syms if sh == index[".text"] and n in ("work", "total")}
    return bytes(t), data, data_at, exports


def table():
    t = bytearray(4096)
    struct.pack_into("<Q", t, 0, 0x00000000 | 1 << 10 | 0 << 2 | 1)  # Device-nGnRnE block, AF
    struct.pack_into("<Q", t, 8, 0x40000000 | 1 << 10 | 3 << 8 | 1 << 2 | 1)  # Normal WB, inner shareable, AF
    return bytes(t)


def image(objs, iterations, mmio=False):
    linked = [link(o, OBJS + i * OBJ_STRIDE) for i, o in enumerate(objs)]
    works = {l[3]["work"] - OBJS - i * OBJ_STRIDE for i, l in enumerate(linked)}
    if len(works) != 1:
        fail("per-core copies differ in layout")
    code = stub(OBJS + works.pop(), linked[0][3]["total"], iterations, mmio=mmio)
    flat = bytearray(OBJS - LOAD + len(objs) * OBJ_STRIDE)
    flat[0:len(code)] = code
    if len(code) > 0x1000:
        fail("boot stub overflows its page")
    flat[TABLE - LOAD: TABLE - LOAD + 4096] = table()
    for i, (text, data, data_at, _) in enumerate(linked):
        base = OBJS + i * OBJ_STRIDE - LOAD
        flat[base: base + len(text)] = text
        flat[data_at - LOAD: data_at - LOAD + len(data)] = data
    eh = struct.pack("<4sBBBBBxxxxxxxHHIQQQIHHHHHH", b"\x7fELF", 2, 1, 1, 0, 0, 2, 183, 1, LOAD, 64, 0, 0, 64, 56, 1, 0, 0, 0)
    ph = struct.pack("<IIQQQQQQ", 1, 7, 0x1000, LOAD, LOAD, len(flat), len(flat), 0x1000)
    return eh + ph + bytes(0x1000 - 64 - 56) + bytes(flat)


def compile_obj(compiler, work, name, source, fuel):
    spec = importlib.util.spec_from_file_location("ckobj", ROOT / "scripts/seed/check-aiueos-aarch64-object.py")
    ck = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ck)
    (work / f"{name}.kotoba").write_text(source)
    r = ck.run_compiler(compiler, work, ["compile", f"{name}.kotoba", "--target", "aarch64-aiueos-kernel-v1",
                                         "--output", f"{name}.o", "--fuel", str(fuel)])
    if r.returncode != 0:
        fail(f"native compile of {name} failed: {r.stderr!r}")
    return (work / f"{name}.o").read_bytes()


def run_qemu(qemu, accel, elf_path, serial, timeout):
    cpu = "host" if accel == "hvf" else "cortex-a72"
    args = [qemu, "-M", "virt,gic-version=3" if accel == "hvf" else "virt", "-accel", accel, "-cpu", cpu,
            "-smp", str(CORES), "-m", "2048", "-nographic", "-no-reboot", "-monitor", "none",
            "-serial", f"file:{serial}", "-kernel", str(elf_path)]
    if accel == "tcg":
        args[args.index("-accel") + 1] = "tcg,thread=multi"
    started = time.monotonic()
    p = subprocess.run(args, capture_output=True, timeout=timeout)
    return args, p, time.monotonic() - started


def decode(rec):
    if len(rec) < RECORD_LEN:
        fail(f"short UART record ({len(rec)} bytes)")
    q = lambda off: struct.unpack_from("<Q", rec, off)[0]
    return {"counter": q(COUNTER), "plain": q(PLAIN), "done": q(DONE), "total": q(TOTAL),
            "mpidr": [q(MPIDR + 8 * i) for i in range(CORES)], "cpuOn": [q(CPUON + 8 * i) for i in range(1, CORES)]}


def check_mmio(rec, obj, elf, seconds):
    """Kotoba wrote the banner through the UART window before the stub's record; every core's sysreg row is right."""
    if not rec.startswith(MMIO_BANNER):
        fail(f"mmio: the UART does not start with the Kotoba banner: {rec[:16]!r}")
    body = rec[len(MMIO_BANNER):]
    r = decode(body)
    q = lambda off: struct.unpack_from("<Q", body, off)[0]
    rows = [(q(PLAIN + 24 * i), q(PLAIN + 24 * i + 8), q(PLAIN + 24 * i + 16)) for i in range(CORES)]
    if r["done"] != CORES or len(set(r["mpidr"])) != CORES or any(r["cpuOn"]):
        fail(f"mmio: cores did not all run: done {r['done']} mpidr {r['mpidr']} cpuOn {r['cpuOn']}")
    by_aff = {m & 255: m for m in r["mpidr"]}
    for aff, (m, tp, mono) in enumerate(rows):
        if by_aff.get(aff) != m:
            fail(f"mmio: core {aff} MPIDR_EL1 via kernel-sysreg-read {m:#x} differs from the stub's {by_aff.get(aff)}")
        if tp != 0xA0 + aff:
            fail(f"mmio: core {aff} TPIDR_EL1 read back {tp:#x}, want {0xA0 + aff:#x}")
        if mono != 1:
            fail(f"mmio: core {aff} CNTVCT_EL0 went backwards")
    return {"object": pin(obj), "image": pin(elf), "uart": pin(rec), "seconds": round(seconds, 2),
            "banner": MMIO_BANNER.decode().strip(), "mpidr": [m for m, _, _ in rows], "tpidr": [tp for _, tp, _ in rows],
            "cntvctMonotonic": True, "done": r["done"]}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--output", type=pathlib.Path, required=True)
    ap.add_argument("--compiler", type=pathlib.Path, default=ROOT / "seed/bootstrap/aarch64-macos/amu-full-root.macho")
    ap.add_argument("--qemu", default="qemu-system-aarch64")
    ap.add_argument("--accel", choices=["hvf", "tcg"], default="hvf")
    ap.add_argument("--iterations", type=int, default=200000)
    ap.add_argument("--timeout", type=int, default=600)
    a = ap.parse_args()
    selftest()
    out = a.output.resolve()
    out.mkdir(parents=True, exist_ok=False)
    compiler = a.compiler.resolve(strict=True)
    fuel = 1 << 40
    rows = {}
    for name, source, locked in (("smp", FIXTURE, True), ("control", CONTROL, False), ("mmio", MMIO, None)):
        obj = compile_obj(compiler, out, name, source, fuel)
        elf = image([obj] * CORES, a.iterations, mmio=locked is None)
        (out / f"{name}.elf").write_bytes(elf)
        serial = out / f"{name}.uart"
        args, p, seconds = run_qemu(a.qemu, a.accel, out / f"{name}.elf", serial, a.timeout)
        if p.returncode != 0:
            fail(f"qemu exited {p.returncode}: {p.stderr[-800:]!r}")
        rec = serial.read_bytes()
        if locked is None:
            rows[name] = check_mmio(rec, obj, elf, seconds)
            print(f"{name}: banner {MMIO_BANNER!r} tpidr {[hex(x) for x in rows[name]['tpidr']]} {rows[name]['seconds']}s", flush=True)
            continue
        r = decode(rec)
        want = CORES * a.iterations
        r.update(object=pin(obj), image=pin(elf), uart=pin(rec), seconds=round(seconds, 2), expected=want)
        if r["counter"] != want or r["total"] != want or r["done"] != CORES:
            fail(f"{name}: atomic counter {r['counter']} total {r['total']} done {r['done']}, want {want}")
        if len(set(r["mpidr"])) != CORES or any(r["cpuOn"]):
            fail(f"{name}: cores did not all run: mpidr {r['mpidr']} cpuOn {r['cpuOn']}")
        if locked and r["plain"] != want:
            fail(f"locked plain count {r['plain']} != {want}")
        if not locked and r["plain"] >= want:
            fail(f"unlocked control lost no update ({r['plain']}); the lock test would not discriminate")
        r["lostUpdates"] = want - r["plain"]
        rows[name] = r
        print(f"{name}: counter {r['counter']} plain {r['plain']} mpidr {[hex(m) for m in r['mpidr']]} {r['seconds']}s", flush=True)
    qv = subprocess.run([a.qemu, "--version"], capture_output=True, text=True).stdout.splitlines()[0]
    report = {"schema": "amu.aarch64-smp-live.v1", "status": "PASS_AARCH64_SMP_LIVE",
              "host": f"{platform.system()} {platform.machine()} {platform.release()}", "qemu": qv,
              "accel": a.accel, "cores": CORES, "iterations": a.iterations, "fuel": fuel,
              "compiler": pin(compiler.read_bytes()), "fixture": pin(FIXTURE.encode()), "control": pin(CONTROL.encode()),
              "runs": rows, "adr0410L1": False, "physicalDevice": False, "nativeCdciGate": False}
    (out / "aarch64-smp-live.json").write_text(json.dumps(report, indent=2) + "\n")
    print("PASS_AARCH64_SMP_LIVE", flush=True)


if __name__ == "__main__":
    main()
