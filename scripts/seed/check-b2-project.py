#!/usr/bin/env python3
"""Route B2 for a multi-module program (ADR 0375; kusanagi amu-vulkan-profile): 95-flatten and 85-boot.

The x86_64-linux compiler takes one namespace. tools/b2/95-flatten.kotoba, built as a B2 image (MANIFEST without
90-vk-probe, then that file), turns a project into one: every module's top-level names are prefixed with the
module's name, alias/name references point at the prefixed names, ADR 0405's wire 42 becomes 85-boot's boot
function, and the B2 files come first. The project tools/b2/tests/project is written as kusanagi's engine is (its
base module reaches native code only through boot(op, a, b): loads, stores, C calls, a dlsym at the scratch base);
two modules define the same private name and a local shadows a top-level name.

  check-b2-project.py cpu --compiler F.elf --output OUT    (any x86_64 Linux: the CI job b2-route)
  check-b2-project.py gpu --compiler F.elf --output OUT    (gad: also vkCreateInstance through the boot function)

Checked, receipt OUT/b2-project.json:
* the flattener runs and the flattened unit compiles with --format b2;
* cpu: the image writes through write(2) and malloc found with dlsym(RTLD_DEFAULT, ...) via the boot function;
* gpu: through the boot function only, dlopen libvulkan.so.1 and vkCreateInstance, vkEnumeratePhysicalDevices and
  vkGetPhysicalDeviceProperties succeed, the device name equals the system loader's (Python ctypes, a comparison
  only), and the image's own /proc/self/maps (read through the boot function) has no libc.so.6 or ld-linux line;
* negative controls, each refused by name: a require cycle, a missing module, alias/name of a name the module does
  not define, :refer, and an ns name that is not the file's.
"""
import argparse
import hashlib
import json
import os
import platform
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
B2 = ROOT / "tools/b2"
PROJECT = B2 / "tests/project"
NS = "(ns g (:export [main]))\n"
ORACLE = r'''
import ctypes
lib = ctypes.CDLL("libvulkan.so.1")
ci = (ctypes.c_uint8 * 64)(); ctypes.memmove(ctypes.addressof(ci), ctypes.byref(ctypes.c_uint32(1)), 4)
inst = ctypes.c_void_p(0)
lib.vkCreateInstance.restype = ctypes.c_int32
assert lib.vkCreateInstance(ctypes.byref(ci), None, ctypes.byref(inst)) == 0
cnt = ctypes.c_uint32(1); dev = (ctypes.c_void_p * 1)()
lib.vkEnumeratePhysicalDevices(inst, ctypes.byref(cnt), dev)
p = (ctypes.c_uint8 * 1024)(); lib.vkGetPhysicalDeviceProperties(ctypes.c_void_p(dev[0]), p)
print(bytes(p)[20:276].split(b"\0")[0].decode())
lib.vkDestroyInstance(inst, None)
'''
# name -> ({relative path: source}, the refusal expected in stderr)
CONTROLS = {
    "cycle": ({"main.kotoba": "(ns c.main (:require [c.a :as a]) (:export [main]))\n(defn main [] :i64 (a/f))\n",
               "c/a.kotoba": "(ns c.a (:require [c.b :as b]))\n(defn f [] :i64 (b/g))\n",
               "c/b.kotoba": "(ns c.b (:require [c.a :as a]))\n(defn g [] :i64 (a/f))\n"}, "a require cycle through c.a"),
    "missing": ({"main.kotoba": "(ns c.main (:require [c.nowhere :as n]) (:export [main]))\n(defn main [] :i64 0)\n"},
                "module c.nowhere is under no root"),
    "undefined": ({"main.kotoba": "(ns c.main (:require [c.a :as a]) (:export [main]))\n(defn main [] :i64 (a/nope))\n",
                   "c/a.kotoba": "(ns c.a)\n(defn f [] :i64 0)\n"}, "a/nope names nothing its module defines"),
    "refer": ({"main.kotoba": "(ns c.main (:require [c.a :refer [f]]) (:export [main]))\n(defn main [] :i64 (f))\n",
               "c/a.kotoba": "(ns c.a)\n(defn f [] :i64 0)\n"}, ":refer and :use are not supported"),
    "ns-name": ({"main.kotoba": "(ns c.main (:require [c.a :as a]) (:export [main]))\n(defn main [] :i64 (a/f))\n",
                 "c/a.kotoba": "(ns c.other)\n(defn f [] :i64 0)\n"}, "ns c.other is not the file's name"),
}


def pin(path):
    b = Path(path).read_bytes()
    return dict(bytes=len(b), sha256=hashlib.sha256(b).hexdigest())


def unit_files(program):
    files = [l.replace("@ARCH@", "x86_64") for l in (B2 / "MANIFEST").read_text().splitlines() if l and not l.startswith("#")]
    return [f for f in files if not f.endswith("90-vk-probe.kotoba")] + [program]


def compile_b2(producer, src, img, art):
    z = subprocess.run([str(producer), "compile", str(src), "--target", "x86_64-linux", "--output", str(img), "--format", "b2"],
                       cwd=art, env={"PATH": "/usr/bin:/bin", "KEXE_CAP_RESOURCES_35": str(art)}, capture_output=True, timeout=900)
    assert z.returncode == 0 and not z.stderr and b":format :b2" in z.stdout, (src.name, z.returncode, z.stderr[-400:])
    img.chmod(0o755)


def flatten(flat, out, entry, root):
    return subprocess.run([str(flat), "x86_64", str(ROOT), str(out), str(entry), str(root)], capture_output=True, timeout=600)


def main(mode, compiler, output):
    assert platform.system() == "Linux" and platform.machine() == "x86_64", "an x86_64 Linux host"
    output.mkdir(parents=True, exist_ok=False)
    art = output / "artifacts"
    art.mkdir()
    producer = art / "compiler.elf"
    producer.write_bytes(compiler.read_bytes())
    producer.chmod(0o755)
    # the flattener
    fsrc, flat = art / "b2-flatten.kotoba", art / "b2-flatten.elf"
    fsrc.write_text(NS + "".join((ROOT / f).read_text() + "\n" for f in unit_files("tools/b2/95-flatten.kotoba")))
    compile_b2(producer, fsrc, flat, art)
    # the project
    unit, img = art / "b2-project.kotoba", art / "b2-project.elf"
    z = flatten(flat, unit, PROJECT / "main.kotoba", PROJECT)
    (output / "flatten.stdout").write_bytes(z.stdout)
    (output / "flatten.stderr").write_bytes(z.stderr)
    assert z.returncode == 0 and b"flatten: 3 modules" in z.stdout, (z.returncode, z.stderr[-400:])
    text = unit.read_text()
    assert "(defn- b2t-base--helper " in text and "(defn- b2t-vk--helper " in text, "the private names were not kept apart"
    assert "(b2-boot-fn)" in text and "typed-cap-call :gpu/compute" not in text, "wire 42 was not replaced"
    compile_b2(producer, unit, img, art)
    env = {k: v for k, v in os.environ.items() if not k.startswith(("VK_", "MESA_", "LD_", "RADV_", "AMD_"))}
    r = subprocess.run([str(img), "cpu"], env=env, capture_output=True, timeout=300)
    (output / "cpu.stdout").write_bytes(r.stdout)
    (output / "cpu.stderr").write_bytes(r.stderr)
    assert r.returncode == 0 and r.stdout.decode() == "b2 project: boot function ready\ndlsym(RTLD_DEFAULT, write) nonzero=1\n", (r.returncode, r.stdout, r.stderr[-300:])
    report: dict[str, object] = dict(status="PASS_B2_PROJECT_CPU", compiler=pin(compiler), flattener=pin(flat), unit=pin(unit), image=pin(img),
                  sources={str(p.relative_to(ROOT)): pin(p) for p in sorted(PROJECT.rglob("*.kotoba"))}
                  | {f: pin(ROOT / f) for f in unit_files("tools/b2/95-flatten.kotoba")})
    # negative controls
    controls = {}
    for name, (files, want) in CONTROLS.items():
        d = output / "controls" / name
        for rel, src in files.items():
            (d / rel).parent.mkdir(parents=True, exist_ok=True)
            (d / rel).write_text(src)
        z = flatten(flat, d / "unit.kotoba", d / "main.kotoba", d)
        err = z.stderr.decode()
        assert z.returncode != 0 and "b2: refused: flatten" in err and want in err, (name, z.returncode, err[-300:])
        controls[name] = dict(exit=z.returncode, stderr=err.strip().splitlines()[-1][:200])
    report["negative_controls"] = controls
    if mode == "gpu":
        genv = dict(env, VK_DRIVER_FILES="/usr/share/vulkan/icd.d/radeon_icd.json", MESA_SHADER_CACHE_DISABLE="true")
        p = subprocess.Popen([str(img), "gpu", "x"], env=genv, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        out, err = p.communicate(timeout=300)
        (output / "gpu.stdout").write_bytes(out)
        (output / "gpu.stderr").write_bytes(err)
        lines = out.decode().splitlines()
        assert p.returncode == 0 and "vkCreateInstance result=0" in lines and "vkEnumeratePhysicalDevices result=0" in lines, (p.returncode, out, err[-300:])
        dev = next(l[7:] for l in lines if l.startswith("device "))
        zo = subprocess.run(["python3", "-I", "-c", ORACLE], env=genv, capture_output=True, timeout=300)
        assert zo.returncode == 0, zo.stderr[-300:]
        oracle = zo.stdout.decode().strip()
        assert dev == oracle, (dev, oracle)
        maps = {k: int(next(l.split()[-1] for l in lines if l.startswith(f"maps {k} "))) for k in ("libc.so.6", "ld-linux", "libvulkan")}
        assert maps["libc.so.6"] == 0 and maps["ld-linux"] == 0 and maps["libvulkan"] > 0, maps
        report.update(status="PASS_B2_PROJECT_GPU", device=dev, oracle=oracle, oracle_equal=True, maps=maps,
                      environment=dict(VK_DRIVER_FILES=genv["VK_DRIVER_FILES"], MESA_SHADER_CACHE_DISABLE="true"))
    (output / "b2-project.json").write_text(json.dumps(report, indent=1) + "\n")
    print(report["status"], len(controls), "negative controls", report.get("device", ""))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("mode", choices=["cpu", "gpu"])
    parser.add_argument("--compiler", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    main(args.mode, args.compiler.resolve(), args.output.resolve())
