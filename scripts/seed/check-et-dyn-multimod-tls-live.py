#!/usr/bin/env python3
"""KOTOBA-1045 amu-s3: live check of seed-built multi-module ELF64 ET_DYN with DT_VERNEED and General-Dynamic PT_TLS.

Hosted tooling only (Python, readelf, the NDK clang probe, adb): the two shared objects under test are produced by
the Amu compiler given with --compiler (a seed-built x86_64-linux static compiler or the Mac root), never by a host
linker. The probe is a C dlopen harness built with the Android NDK; it only loads and calls the Amu objects.

  check-et-dyn-multimod-tls-live.py --compiler G1.elf --ndk-clang .../x86_64-linux-android35-clang \
      --adb-serial 127.0.0.1:6520 --work DIR --receipt OUT.json

Steps: compile libamu_math.so (exports + tls-load-u64 / tls-add-u64, --system-needed libc.so) and libamu_app.so
(extern-* imports, --needed libamu_math.so); check the dynamic section, versions, relocations and segments with
readelf; dlopen the app on bionic linker64 and call across both modules from three threads; run three bionic
negative controls (missing DT_NEEDED, a flipped vna_hash, a missing versioned symbol) and seven compile refusals.
Only the given adb serial is used.
"""
import argparse
import datetime
import hashlib
import json
import pathlib
import re
import subprocess
import sys

MATH = """(ns amu-math (:export [math_add1 math_mul2 tls_get tls_add]))
(defn- tls-load-u64 [] :i64 0)
(defn- tls-add-u64 [v :i64] :i64 0)
(defn math_add1 [a :i64] :i64 (+ a 1))
(defn math_mul2 [a :i64] :i64 (* a 2))
(defn tls_get [] :i64 (tls-load-u64))
(defn tls_add [v :i64] :i64 (tls-add-u64 v))
"""
MATH_NOSYM = """(ns amu-math (:export [math_add1 math_mul2 tls_add]))
(defn- tls-add-u64 [v :i64] :i64 0)
(defn math_add1 [a :i64] :i64 (+ a 1))
(defn math_mul2 [a :i64] :i64 (* a 2))
(defn tls_add [v :i64] :i64 (tls-add-u64 v))
"""
APP = """(ns amu-app (:export [app_compute app_tls_bump app_tls_read]))
(defn- extern-math_add1 [a :i64] :i64 0)
(defn- extern-math_mul2 [a :i64] :i64 0)
(defn- extern-tls_add [v :i64] :i64 0)
(defn- extern-tls_get [] :i64 0)
(defn app_compute [x :i64] :i64 (extern-math_mul2 (extern-math_add1 x)))
(defn app_tls_bump [v :i64] :i64 (extern-tls_add v))
(defn app_tls_read [] :i64 (extern-tls_get))
"""
PURE = "(ns w7-pure (:export [add_two]))\n(defn add_two [a :i64 b :i64] :i64 (+ a b))\n"
PROBE = r"""#include <dlfcn.h>
#include <pthread.h>
#include <stdio.h>
#include <stdint.h>
typedef int64_t (*f1)(int64_t); typedef int64_t (*f0)(void);
static f1 bump; static f0 rd; static int64_t init;
static void *w(void *p) { int64_t k = (int64_t)(intptr_t)p, a = rd() - init;
  for (int i = 0; i < 1000; i++) bump(k); return (void *)(intptr_t)((rd() - init) * 1000 + a); }
int main(int c, char **v) {
  void *h = dlopen(v[1], RTLD_NOW);
  if (!h) { printf("{\"ok\":false,\"dlerror\":\"%s\"}\n", dlerror()); return 1; }
  f1 comp = (f1)dlsym(h, "app_compute"); bump = (f1)dlsym(h, "app_tls_bump"); rd = (f0)dlsym(h, "app_tls_read");
  init = rd(); int64_t c20 = comp(20);
  pthread_t t[3]; void *r[3];
  for (long i = 0; i < 3; i++) pthread_create(&t[i], 0, w, (void *)(i + 1));
  for (int i = 0; i < 3; i++) pthread_join(t[i], &r[i]);
  int64_t after = rd() - init;
  printf("{\"ok\":true,\"app_compute_20\":%lld,\"tlsInit\":\"0x%llx\",\"threads\":[%lld,%lld,%lld],\"mainAfterJoin\":%lld,\"dlcloseRc\":%d}\n",
    (long long)c20, (unsigned long long)init, (long long)(intptr_t)r[0], (long long)(intptr_t)r[1], (long long)(intptr_t)r[2],
    (long long)after, dlclose(h));
  return 0; }
"""
AMU_1_0_HASH = 103490640


def sha(path):
    return hashlib.sha256(pathlib.Path(path).read_bytes()).hexdigest()


def run(cmd, cwd=None, check=True, env=None):
    p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, env=env, timeout=600)
    if check and p.returncode != 0:
        sys.exit(f"FAIL {cmd!r} rc={p.returncode}\n{p.stdout}\n{p.stderr}")
    return p


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--compiler", required=True)
    ap.add_argument("--ndk-clang", required=True)
    ap.add_argument("--adb-serial", required=True)
    ap.add_argument("--readelf", default="readelf")
    ap.add_argument("--work", required=True)
    ap.add_argument("--receipt", required=True)
    a = ap.parse_args()
    work = pathlib.Path(a.work).resolve()
    work.mkdir(parents=True, exist_ok=False)
    compiler = pathlib.Path(a.compiler).resolve()
    env = dict(PATH="/nonexistent", KEXE_CAP_RESOURCES_35=str(work), KEXE_STACK_BYTES="8388608")
    for name, text in (("math.kotoba", MATH), ("math_nosym.kotoba", MATH_NOSYM), ("app.kotoba", APP), ("pure.kotoba", PURE)):
        (work / name).write_text(text)

    def amu(*args, check=True):
        return run([str(compiler), "compile", *args], cwd=work, env=env, check=check)

    x86 = ["--target", "x86_64-aiueos-kernel-v1", "--artifact", "shared"]
    amu("math.kotoba", *x86, "--soname", "libamu_math.so", "--system-needed", "libc.so", "--output", "libamu_math.so")
    amu("app.kotoba", *x86, "--soname", "libamu_app.so", "--needed", "libamu_math.so", "--output", "libamu_app.so")
    amu("app.kotoba", *x86, "--soname", "libamu_app_missingdep.so", "--needed", "libamu_nonexistent.so",
        "--output", "libamu_app_missingdep.so")
    (work / "nosym").mkdir()
    amu("math_nosym.kotoba", *x86, "--soname", "libamu_math.so", "--system-needed", "libc.so", "--output", "nosym/libamu_math.so")
    app = bytearray((work / "libamu_app.so").read_bytes())
    (work / "nosym/libamu_app_nosym.so").write_bytes(app)
    # flip one bit of the vernaux hash of AMU_1.0 in a copy: the loader must refuse the versioned binding
    hsh = AMU_1_0_HASH.to_bytes(4, "little")
    vneed = re.search(r"\(VERNEED\)\s+0x([0-9a-f]+)", run([a.readelf, "-W", "-d", str(work / "libamu_app.so")]).stdout)
    assert vneed is not None, "app has no VERNEED"
    vn = int(vneed.group(1), 16)
    assert app[vn + 16 + 0:vn + 16 + 4] == hsh, "vernaux hash not at VERNEED + 16"
    app[vn + 16] ^= 1
    (work / "libamu_app_badver.so").write_bytes(app)

    # static structure
    re_math = run([a.readelf, "-W", "-d", "-V", "-r", "-l", "--dyn-syms", str(work / "libamu_math.so")]).stdout
    re_app = run([a.readelf, "-W", "-d", "-V", "-r", "-l", "--dyn-syms", str(work / "libamu_app.so")]).stdout
    structure = {
        "math": {
            "soname": "libamu_math.so" in re.findall(r"Library soname: \[(.*?)\]", re_math),
            "needed": re.findall(r"Shared library: \[(.*?)\]", re_math),
            "ptTls": bool(re.search(r"^\s+TLS\s", re_math, re.M)),
            "dtpmod64": "R_X86_64_DTPMOD64" in re_math,
            "tlsGetAddrJumpSlot": bool(re.search(r"R_X86_64_JUMP_SLOT.*__tls_get_addr", re_math)),
            "verdef": re.findall(r"Index: \d+\s+Cnt: \d+\s+Name: (\S+)", re_math),
            "wx": len(re.findall(r"^\s+LOAD\s.*RWE", re_math, re.M)),
        },
        "app": {
            "soname": "libamu_app.so" in re.findall(r"Library soname: \[(.*?)\]", re_app),
            "needed": re.findall(r"Shared library: \[(.*?)\]", re_app),
            "verneed": re.findall(r"File: (\S+)\s+Cnt: \d+", re_app),
            "vernaux": re.findall(r"Name: (\S+)\s+Flags: none\s+Version: 3", re_app),
            "versionedImports": sorted(set(re.findall(r"UND (\w+)@AMU_1\.0", re_app))),
            "wx": len(re.findall(r"^\s+LOAD\s.*RWE", re_app, re.M)),
        },
    }
    s = structure
    assert s["math"]["soname"] and s["math"]["needed"] == ["libc.so"] and s["math"]["ptTls"] and s["math"]["dtpmod64"]
    assert s["math"]["tlsGetAddrJumpSlot"] and s["math"]["verdef"] == ["libamu_math.so", "AMU_1.0"] and s["math"]["wx"] == 0
    assert s["app"]["soname"] and s["app"]["needed"] == ["libamu_math.so"] and s["app"]["verneed"] == ["libamu_math.so"]
    assert s["app"]["vernaux"] == ["AMU_1.0"] and s["app"]["wx"] == 0
    assert s["app"]["versionedImports"] == ["math_add1", "math_mul2", "tls_add", "tls_get"], s["app"]["versionedImports"]

    # compile refusals (fail closed)
    refusals = {}
    for name, args in {
        "tlsOnEtRel": ["math.kotoba", "--target", "x86_64-aiueos-kernel-v1", "--artifact", "object", "--output", "r1.o"],
        "sonameOnObject": ["app.kotoba", "--target", "x86_64-aiueos-kernel-v1", "--artifact", "object", "--soname", "x.so", "--output", "r2.o"],
        "neededWithoutExtern": ["pure.kotoba", *x86, "--needed", "libx.so", "--output", "r3.so"],
        "systemNeededWithoutTls": ["pure.kotoba", *x86, "--system-needed", "libc.so", "--output", "r4.so"],
        "badSoname": ["app.kotoba", *x86, "--soname", "Bad/Name", "--output", "r5.so"],
        "aarch64Soname": ["app.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--artifact", "shared", "--soname", "x.so", "--output", "r6.so"],
        "aarch64Tls": ["math.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--artifact", "shared", "--output", "r7.so"],
    }.items():
        p = amu(*args, check=False)
        out = args[args.index("--output") + 1]
        refusals[name] = {"rc": p.returncode, "noOutput": not (work / out).exists(),
                          "error": (p.stderr.strip().splitlines() or [""])[0][:160]}
        assert p.returncode != 0 and refusals[name]["noOutput"], (name, p.returncode)

    # live bionic
    (work / "probe.c").write_text(PROBE)
    run([a.ndk_clang, "-O1", "-o", str(work / "probe"), str(work / "probe.c")])
    adb = ["adb", "-s", a.adb_serial]
    device = run([*adb, "shell", "getprop", "ro.product.device"]).stdout.strip()
    release = run([*adb, "shell", "getprop", "ro.build.version.release"]).stdout.strip()
    d = "/data/local/tmp/amu-s3-et-dyn"
    run([*adb, "shell", f"rm -rf {d}; mkdir -p {d}/nosym"])
    for f in ("probe", "libamu_math.so", "libamu_app.so", "libamu_app_missingdep.so", "libamu_app_badver.so"):
        run([*adb, "push", str(work / f), f"{d}/{f}"])
    for f in ("libamu_math.so", "libamu_app_nosym.so"):
        run([*adb, "push", str(work / "nosym" / f), f"{d}/nosym/{f}"])
    run([*adb, "shell", f"chmod 755 {d}/probe"])

    def probe(lib, libdir):
        p = run([*adb, "shell", f"cd {d} && LD_LIBRARY_PATH={libdir} ./probe {lib}; echo rc=$?"], check=False)
        lines = p.stdout.strip().splitlines()
        body = lines[0].replace('\\"', "'")
        body = re.sub(r'"dlerror":"(.*)"}', lambda m: '"dlerror":' + json.dumps(m.group(1).replace('"', "'")) + "}", body)
        return dict(json.loads(body), rc=int(lines[-1].split("=")[1]))

    live = probe(f"{d}/libamu_app.so", d)
    assert live["ok"] and live["rc"] == 0 and live["app_compute_20"] == 42 and live["dlcloseRc"] == 0, live
    # thread k adds k 1000 times from its own zero: (1000 k) * 1000 + 0; the main thread sees none of it
    assert live["threads"] == [1000000, 2000000, 3000000] and live["mainAfterJoin"] == 0, live
    assert live["tlsInit"] == "0x414d550000000001", live
    negative = {
        "missingDep": probe(f"{d}/libamu_app_missingdep.so", d),
        "badVersion": probe(f"{d}/libamu_app_badver.so", d),
        "missingSymbol": probe(f"{d}/nosym/libamu_app_nosym.so", f"{d}/nosym"),
    }
    for k, v in negative.items():
        assert v["ok"] is False and v["rc"] == 1, (k, v)
    assert "libamu_nonexistent.so" in negative["missingDep"]["dlerror"]
    assert "math_add1" in negative["badVersion"]["dlerror"]
    assert "tls_get" in negative["missingSymbol"]["dlerror"]
    run([*adb, "shell", f"rm -rf {d}"])

    receipt = {
        "schema": "amu.et-dyn.multimod-tls.live.v1",
        "node": "amu-s3-dynamic-elf64-pic-plt-got",
        "linear": "KOTOBA-1045",
        "verifiedAtUtc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "status": "passed",
        "compiler": {"path": str(compiler.name), "sha256": sha(compiler), "seedBuilt": True,
                     "target": "x86_64-aiueos-kernel-v1", "artifact": "shared"},
        "modules": {f: {"bytes": (work / f).stat().st_size, "sha256": sha(work / f)}
                    for f in ("libamu_math.so", "libamu_app.so")},
        "structure": structure,
        "compileRefusals": refusals,
        "probe": {"kind": "android-ndk-clang dlopen harness (hosted test tooling, loads only)",
                  "sha256": sha(work / "probe"), "bytes": (work / "probe").stat().st_size},
        "liveBionic": {"adbSerial": a.adb_serial, "productDevice": device, "androidRelease": release,
                       "result": live, "negativeControls": negative, "cleanedUp": True},
        "notCounted": ["glibc run is supporting evidence only", "aarch64 ET_DYN TLS / --soname are refused, not qualified"],
    }
    pathlib.Path(a.receipt).write_text(json.dumps(receipt, indent=2) + "\n")
    print("PASS_ET_DYN_MULTIMOD_TLS_LIVE", receipt["modules"]["libamu_app.so"]["sha256"], live["threads"])


if __name__ == "__main__":
    main()
