"""Route B2, slices 2 and 3 (ADR 0375): a Vulkan ICD and its whole DT_NEEDED closure through the Kotoba loader, up to
an instance and the physical devices (slice 2), then one compute dispatch of a KIR v2 module (slice 3). GPU hosts
only: an x86_64 Linux host with the ICD's GPU (gad: RADV on the Radeon 8060S, GFX1151).

The unit tools/b2 (MANIFEST, with 91-icd-probe.kotoba and 92-dispatch.kotoba in place of the slice-1 program
90-vk-probe.kotoba, then the KIR v2 builder KERNEL_MODULES without their ns lines) is compiled with --compiler
(--format b2) and the image is run on this host. No ld.so and no glibc are loaded into the image: it maps
libvulkan.so.1, which dlopen's the ICD through the Kotoba loader, which maps the ICD's closure from disk (DT_NEEDED,
DT_RUNPATH with $ORIGIN, the library directories), applies the relocations (with static TLS: DTPMOD64, DTPOFF64,
TPOFF64, TLSDESC), runs the initializers dependencies first, and binds every libc import to the libc subset of
tools/b2 (or to a stub that refuses by name when it is called).

Checked, with the receipt written to --output/b2-icd.json:
* closure: the image's list of loaded objects equals the closure computed here from the files (breadth-first over
  DT_NEEDED, without the C library's objects), and its TLS modules are the objects with PT_TLS;
* init: every initializer of the closure runs (LLVM's and libstdc++'s static constructors among them);
* instance: through the system libvulkan.so.1 with VK_DRIVER_FILES naming the ICD's manifest only,
  vkCreateInstance, vkEnumeratePhysicalDevices and vkGetPhysicalDeviceProperties succeed, and every device's name,
  type, vendor and device ids, API and driver versions and pipeline-cache UUID equal an independent oracle: the same
  calls through the system's own ld.so and glibc (Python ctypes) under the same environment (a comparison only, not
  part of the product route); /proc/self/maps of the image has no line of libc.so.6 or ld-linux-x86-64.so.2;
* dispatch: the image builds the KIR v2 module dot_rows in its own process (tools/gpu_kernels_v2.kotoba) and runs
  it once on device 0 (64 rows of 1000, W and x from the LCG of check-gpu-kernel-spirv.py, 66 workgroups). The
  module's bytes and the output's bytes must equal the ones the ADR 0371 provider route recorded on the same GPU
  (KIR2_RECEIPT: modules["kir2-dot-rows.spv"], gpu.rows.dot_rows.outputSHA256), and the output is within 1e-4 of
  an f64 reference computed here;
* the environment sets MESA_SHADER_CACHE_DISABLE=true: Mesa's shader disk cache starts a thread, and the image has
  one thread (ADR 0375 E3). The negative control runs without it and must stop with exit 127 and
  `b2: refused: pthread_create`.

  python3 check-b2-icd.py --compiler F.elf --output OUT [--icd-json PATH]      (gad)
"""
import argparse
import ctypes
import hashlib
import json
import os
import platform
import re
import struct
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
B2 = ROOT / "tools/b2"
NS = "(ns g (:export [main]))\n"
LIBVULKAN = ["/usr/lib/x86_64-linux-gnu/libvulkan.so.1", "/lib/x86_64-linux-gnu/libvulkan.so.1"]
LIB_DIRS = ["/lib/x86_64-linux-gnu", "/usr/lib/x86_64-linux-gnu", "/lib64", "/usr/lib64"]
C_LIBRARY = {"libc.so.6", "libm.so.6", "libdl.so.2", "libpthread.so.0", "librt.so.1", "ld-linux-x86-64.so.2"}
ORACLE = r'''
import ctypes, sys
lib = ctypes.CDLL("libvulkan.so.1")
app = (ctypes.c_uint8 * 64)(); ci = (ctypes.c_uint8 * 64)()
name = ctypes.create_string_buffer(b"amu-b2-icd-probe")
ctypes.memmove(ctypes.addressof(app) + 16, ctypes.byref(ctypes.c_void_p(ctypes.addressof(name))), 8)
ctypes.memmove(ctypes.addressof(app) + 32, ctypes.byref(ctypes.c_void_p(ctypes.addressof(name))), 8)
for off, v in ((0, 0), (24, 1), (40, 1), (44, 4202496)):
    ctypes.memmove(ctypes.addressof(app) + off, ctypes.byref(ctypes.c_uint32(v)), 4)
ctypes.memmove(ctypes.addressof(ci), ctypes.byref(ctypes.c_uint32(1)), 4)
ctypes.memmove(ctypes.addressof(ci) + 24, ctypes.byref(ctypes.c_void_p(ctypes.addressof(app))), 8)
inst = ctypes.c_void_p(0)
lib.vkCreateInstance.restype = ctypes.c_int32
r = lib.vkCreateInstance(ctypes.byref(ci), None, ctypes.byref(inst))
print("create", r)
cnt = ctypes.c_uint32(0)
lib.vkEnumeratePhysicalDevices.restype = ctypes.c_int32
print("count", lib.vkEnumeratePhysicalDevices(inst, ctypes.byref(cnt), None), cnt.value)
devs = (ctypes.c_void_p * max(cnt.value, 1))()
print("list", lib.vkEnumeratePhysicalDevices(inst, ctypes.byref(cnt), devs), cnt.value)
for k in range(cnt.value):
    p = (ctypes.c_uint8 * 1024)()
    lib.vkGetPhysicalDeviceProperties(ctypes.c_void_p(devs[k]), p)
    b = bytes(p)
    u = lambda o: int.from_bytes(b[o:o + 4], "little")
    print("device", k, b[20:276].split(b"\0")[0].decode(), u(16), hex(u(8)), hex(u(12)), u(0), hex(u(4)), b[276:292].hex())
lib.vkDestroyInstance(inst, None)
'''
TYPES = {0: "other", 1: "integrated-gpu", 2: "discrete-gpu", 3: "virtual-gpu", 4: "cpu"}


def pin(path):
    data = Path(path).read_bytes()
    return {"path": str(path), "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


KERNEL_MODULES = ["tools/spirv_encode.kotoba", "tools/gpu_kernel_kir2.kotoba", "tools/gpu_kernels_v2.kotoba"]
KIR2_RECEIPT = "docs/evidence/gpu-kernel-kir2-kdot-20261023/gad-radv.json"


def unit_files():
    files = [l.replace("@ARCH@", "x86_64") for l in (B2 / "MANIFEST").read_text().splitlines() if l and not l.startswith("#")]
    return [f for f in files if not f.endswith("90-vk-probe.kotoba")] + ["tools/b2/91-icd-probe.kotoba", "tools/b2/92-dispatch.kotoba"]


def unit_text():
    """the b2 files as they are, then the kernel modules without their ns lines"""
    parts = [(ROOT / f).read_text() + "\n" for f in unit_files()]
    for m in KERNEL_MODULES:
        first, rest = (ROOT / m).read_text().split("\n", 1)
        assert first.startswith("(ns ") and first.count("(") == first.count(")"), (m, first)
        parts.append(rest + "\n")
    return NS + "".join(parts)


def lcg(n, seed):
    out, x = [], seed
    for _ in range(n):
        x = (x * 6364136223846793005 + 1442695040888963407) % (1 << 64)
        out.append((x >> 40) / float(1 << 23) - 1.0)
    return out


def elf_dynamic(path):
    """DT_NEEDED names, DT_RUNPATH/DT_RPATH, and whether the file has PT_TLS (from the program headers)."""
    d = Path(path).read_bytes()
    phoff, = struct.unpack_from("<Q", d, 32)
    phnum, = struct.unpack_from("<H", d, 56)
    ph = [struct.unpack_from("<IIQQQQQQ", d, phoff + 56 * i) for i in range(phnum)]
    loads = [p for p in ph if p[0] == 1]
    dyn = next(p for p in ph if p[0] == 2)
    tls = any(p[0] == 7 for p in ph)

    def off(vaddr):
        p = next(p for p in loads if p[3] <= vaddr < p[3] + p[5])
        return vaddr - p[3] + p[2]
    tags, o = [], dyn[2]
    while True:
        t, v = struct.unpack_from("<qQ", d, o)
        o += 16
        if t == 0:
            break
        tags.append((t, v))
    strtab = off(next(v for t, v in tags if t == 5))
    cstr = lambda k: d[strtab + k:d.index(b"\0", strtab + k)].decode()
    needed = [cstr(v) for t, v in tags if t == 1]
    runpath = next((cstr(v) for t, v in tags if t == 29), next((cstr(v) for t, v in tags if t == 15), ""))
    return needed, runpath, tls


def closure(root):
    """The objects the loader must map for root, in its order: breadth-first over DT_NEEDED."""
    order, seen = [str(root)], {Path(root).name}
    i = 0
    while i < len(order):
        path = order[i]
        needed, runpath, _ = elf_dynamic(path)
        for n in needed:
            if n in C_LIBRARY or n in seen:
                continue
            dirs = [r.replace("$ORIGIN", str(Path(path).parent)) for r in runpath.split(":") if r] + LIB_DIRS
            f = next((str(Path(x) / n) for x in dirs if (Path(x) / n).exists()), None)
            assert f, (path, n)
            seen.add(n)
            order.append(f)
        i += 1
    return order


def run(img, args, env, timeout=600):
    z = subprocess.run([str(img), *args], env=env, capture_output=True, timeout=timeout)
    return z.returncode, z.stdout.decode(errors="replace"), z.stderr.decode(errors="replace")


def main(compiler, output, icd_json):
    assert platform.system() == "Linux" and platform.machine() == "x86_64", "an x86_64 Linux GPU host"
    manifest = json.loads(Path(icd_json).read_text())
    lp = manifest["ICD"]["library_path"]
    # a bare name is searched as dlopen searches it (the library directories)
    icd = Path(lp) if "/" in lp else next(Path(x) / lp for x in LIB_DIRS if (Path(x) / lp).exists())
    libvulkan = next(Path(p) for p in LIBVULKAN if Path(p).exists())
    output.mkdir(parents=True, exist_ok=False)
    art = output / "artifacts"
    art.mkdir()
    producer = art / "compiler.elf"
    producer.write_bytes(compiler.read_bytes())
    producer.chmod(0o755)
    src, img = art / "b2-icd-probe.kotoba", art / "b2-icd-probe.elf"
    src.write_text(unit_text())
    z = subprocess.run([str(producer), "compile", str(src), "--target", "x86_64-linux", "--output", str(img), "--format", "b2"],
                       cwd=art, env={"PATH": "/usr/bin:/bin", "KEXE_CAP_RESOURCES_35": str(art)}, capture_output=True, timeout=900)
    assert z.returncode == 0 and not z.stderr and b":format :b2" in z.stdout, (z.returncode, z.stderr[-400:])
    img.chmod(0o755)
    base_env = {k: v for k, v in os.environ.items() if not k.startswith(("VK_", "MESA_", "LD_", "RADV_", "AMD_"))}

    # closure and TLS modules against the files
    want = closure(icd)
    rc, out, err = run(img, ["closure", str(icd)], base_env)
    (output / "closure.stdout").write_text(out)
    (output / "closure.stderr").write_text(err)
    assert rc == 0, (rc, err[-400:])
    got = re.findall(r"^object (\S+) tls-module (\d+)$", out, re.M)
    assert [Path(g[0]).resolve() for g in got] == [Path(w).resolve() for w in want], ([g[0] for g in got], want)
    tls_want = [w for w in want if elf_dynamic(w)[2]]
    tls_got = [g[0] for g in got if g[1] != "0"]
    assert [Path(x).resolve() for x in tls_got] == [Path(x).resolve() for x in tls_want], (tls_got, tls_want)
    stubs = sorted(set(re.findall(r"^stub (\S+) ", out, re.M)))

    # every initializer
    rc, out, err = run(img, ["init", str(icd)], base_env)
    (output / "init.stdout").write_text(out)
    (output / "init.stderr").write_text(err)
    assert rc == 0 and "initializers done" in out, (rc, err[-400:])

    # instance and devices, against the oracle
    env = dict(base_env, VK_DRIVER_FILES=str(icd_json), MESA_SHADER_CACHE_DISABLE="true")
    rc, out, err = run(img, ["instance", str(libvulkan)], env)
    (output / "instance.stdout").write_text(out)
    (output / "instance.stderr").write_text(err)
    assert rc == 0, (rc, err[-600:])
    assert re.search(r"^vkCreateInstance result=0$", out, re.M), out
    devices = [dict(index=int(m[0]), name=m[1], type=m[2], vendor=m[3], device=m[4], api=m[5], driver=m[6], uuid=m[7]) for m in
               re.findall(r"^device (\d+) name=(.*) type=(\S+) vendor=0x(\S+) device=0x(\S+) api=(\S+) driver=0x(\S+) uuid=(\S+)$", out, re.M)]
    assert devices, out
    maps = re.search(r"^maps lines: libc.so.6 (\d+) ld-linux (\d+) libvulkan_radeon (\d+) libLLVM (\d+)$", out, re.M)
    assert maps and maps[1] == "0" and maps[2] == "0" and int(maps[3]) > 0, out
    zo = subprocess.run(["python3", "-I", "-c", ORACLE], env=env, capture_output=True, timeout=300)
    (output / "oracle.stdout").write_bytes(zo.stdout)
    assert zo.returncode == 0, zo.stderr[-400:]
    olines = zo.stdout.decode().splitlines()
    assert olines[0] == "create 0", olines
    oracle = []
    for ln in olines:
        if ln.startswith("device "):
            m = re.match(r"device (\d+) (.*) (\d+) 0x(\S+) 0x(\S+) (\d+) 0x(\S+) (\S+)$", ln)
            assert m, ln
            v = int(m[6])
            oracle.append(dict(index=int(m[1]), name=m[2], type=TYPES.get(int(m[3]), "unknown"), vendor=m[4], device=m[5],
                               api=f"{(v >> 22) & 127}.{(v >> 12) & 1023}.{v & 4095}", driver=m[7], uuid=m[8]))
    assert devices == oracle, (devices, oracle)

    # slice 3: one dispatch of the in-process KIR v2 module, against the provider route's receipt and f64
    kir2 = json.loads((ROOT / KIR2_RECEIPT).read_text())
    want_mod, want_out = kir2["modules"]["kir2-dot-rows.spv"], kir2["gpu"]["rows"]["dot_rows"]["outputSHA256"]
    rc, out, err = run(img, ["dispatch", str(libvulkan)], env)
    (output / "dispatch.stdout").write_text(out)
    (output / "dispatch.stderr").write_text(err)
    assert rc == 0 and re.search(r"^dispatch done$", out, re.M), (rc, err[-600:])
    mod = bytes.fromhex("".join(re.findall(r"^module ([0-9a-f]+)$", out, re.M)))
    assert len(mod) == want_mod["bytes"] and hashlib.sha256(mod).hexdigest() == want_mod["sha256"], ("module", len(mod))
    got_out = bytes.fromhex(re.search(r"^out ([0-9a-f]+)$", out, re.M)[1])
    assert len(got_out) == 256, len(got_out)
    wm, xv = lcg(64 * 1000, 52), lcg(1000, 53)
    vals = struct.unpack("<64f", got_out)
    derr = max(abs(g - sum(wm[r * 1000 + k] * xv[k] for k in range(1000))) for r, g in enumerate(vals))
    assert derr < 1e-4, ("dot_rows against f64", derr)
    out_sha = hashlib.sha256(got_out).hexdigest()
    assert out_sha == want_out, ("dot_rows output differs from the provider route's", out_sha, want_out)
    dispatch = dict(kernel="kir2-dot-rows", module=dict(bytes=len(mod), sha256=hashlib.sha256(mod).hexdigest()), rows=64, cols=1000,
                    groups=[66, 1, 1], outputSHA256=out_sha, maxAbsErrVsF64=derr, equalsReceipt=KIR2_RECEIPT)

    # negative control: the shader cache's thread
    rc_n, out_n, err_n = run(img, ["instance", str(libvulkan)], dict(base_env, VK_DRIVER_FILES=str(icd_json)))
    (output / "with-cache.stdout").write_text(out_n)
    (output / "with-cache.stderr").write_text(err_n)
    assert rc_n == 127 and "b2: refused: pthread_create" in err_n, (rc_n, err_n[-300:])

    report = dict(status="PASS_B2_ICD", arch="x86_64", compiler=pin(compiler), image=pin(img),
                  unit={f: pin(ROOT / f) for f in unit_files() + KERNEL_MODULES}, libvulkan=pin(libvulkan.resolve()), icd_manifest=pin(icd_json),
                  closure=[pin(Path(w).resolve()) for w in want], tls_modules=[str(x) for x in tls_got], stubs_bound=len(stubs),
                  devices=devices, oracle_equal=True, dispatch=dispatch, maps=dict(libc=0, ld_linux=0, icd=int(maps[3]), llvm=int(maps[4])),
                  environment=dict(VK_DRIVER_FILES=str(icd_json), MESA_SHADER_CACHE_DISABLE="true"),
                  negative_control=dict(environment="without MESA_SHADER_CACHE_DISABLE", exit=rc_n, stderr=err_n.strip().splitlines()[-1][:200]))
    (output / "b2-icd.json").write_text(json.dumps(report, indent=1) + "\n")
    print("PASS_B2_ICD", len(want), "objects", len(tls_got), "TLS modules;", ", ".join(str(d["name"]) for d in devices),
          "; dispatch dot_rows", out_sha[:16], "max err", f"{derr:.3g}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--compiler", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--icd-json", type=Path, default=Path("/usr/share/vulkan/icd.d/radeon_icd.json"))
    args = parser.parse_args()
    main(args.compiler.resolve(), args.output.resolve(), args.icd_json.resolve())
