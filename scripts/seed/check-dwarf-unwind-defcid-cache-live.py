#!/usr/bin/env python3
"""KOTOBA-1045 amu-s5: in-compiler DWARF variables/frames and the in-CLI DefCID build cache, observed live on Linux.

Hosted tooling only (Python, cc, readelf, llvm-dwarfdump). Every artifact under test is produced by the Amu compiler
given with --compiler (the checked-in bin/amu-linux-x86_64 or a seed-built image); cc builds only the probe library and
the loader harness. Nothing here is a compiler, packaging or runtime path.

DWARF (phase all/produce):
  compile an x86_64 ET_DYN with --dwarf that calls into a C probe library through an extern import; verify the
  DWARF with llvm-dwarfdump --verify, the typed body DIEs, one FDE per described range and the .eh_frame_hdr table
  (PT_GNU_EH_FRAME); then call it through dlopen and let the probe run _Unwind_Backtrace: the unwind must pass through
  dw-inner, the dw_outer body and the dw_outer shim back to main. Negative controls: the same library without --dwarf
  and a copy whose .eh_frame_hdr fde_count is zeroed both stop at the first Amu frame.

DefCID cache (`definition-cache-build`, KOTOBA-988):
  phase produce: cold / reference / cached builds of a KIR v4 module agree byte for byte and execute; a second cached
  build reuses every object; a leaf edit and a caller edit rebuild exactly the dependent definitions; a tampered
  object, a loose store mode and a foreign context are refused or not reused. The store is copied to --cache-out with
  a digest manifest.
  phase consume: a separate job (another runner) restores --cache-in into a fresh private store, checks the
  manifest, and its cached build must reuse every object and equal its own uncached reference build.

  check-dwarf-unwind-defcid-cache-live.py --compiler bin/amu-linux-x86_64 --work W --receipt R.json \\
      [--phase all|produce|consume] [--cache-out DIR | --cache-in DIR]
"""
import argparse
import hashlib
import json
import os
import pathlib
import platform
import re
import shutil
import subprocess
import sys

DW = """(ns amu-dw (:export [dw_outer]))
(defn- extern-probe_unwind [t :i64] :i64 0)
(defn- dw-inner [x :i64 y :i64] :i64 (+ (extern-probe_unwind (+ x y)) 1))
(defn dw_outer [x :i64] :i64 (+ (dw-inner (+ x 1) 2) 1000))
"""
PROBE = r"""#include <stdint.h>
#include <unwind.h>
uintptr_t probe_pcs[64]; int probe_n;
static _Unwind_Reason_Code cb(struct _Unwind_Context *c, void *a) {
  (void)a; if (probe_n >= 64) return _URC_END_OF_STACK;
  probe_pcs[probe_n++] = (uintptr_t)_Unwind_GetIP(c); return _URC_NO_REASON; }
int64_t probe_unwind(int64_t t) { probe_n = 0; _Unwind_Backtrace(cb, 0); return t * 100 + probe_n; }
"""
PROBE_MAP = "AMU_1.0 { global: probe_unwind; probe_pcs; probe_n; local: *; };\n"
MAIN = r"""#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
int main(int c, char **v) {
  (void)c; void *h = dlopen(v[1], RTLD_NOW);
  if (!h) { printf("{\"ok\":false,\"dlerror\":\"%s\"}\n", dlerror()); return 1; }
  int64_t (*outer)(int64_t) = (int64_t (*)(int64_t))dlsym(h, "dw_outer");
  uintptr_t *pcs = dlsym(h, "probe_pcs"); int *n = dlsym(h, "probe_n");
  if (!outer || !pcs || !n) { printf("{\"ok\":false,\"dlerror\":\"missing symbol\"}\n"); return 1; }
  int64_t r = outer(5);
  printf("{\"ok\":true,\"result\":%ld,\"frames\":[", (long)r);
  for (int i = 0; i < *n; i++) { Dl_info d; const char *f = "", *s = ""; uintptr_t off = 0;
    if (dladdr((void *)pcs[i], &d)) { f = d.dli_fname ? d.dli_fname : ""; s = d.dli_sname ? d.dli_sname : "";
      off = pcs[i] - (uintptr_t)d.dli_fbase; }
    printf("%s{\"file\":\"%s\",\"sym\":\"%s\",\"off\":%lu}", i ? "," : "", f, s, (unsigned long)off); }
  printf("]}\n"); dlclose(h); return 0; }
"""


def kir_fn(name, body, params="x"):
    return ("{:name %s :params [%s] :param-types [%s] :result :i64 :effects #{} :body %s}"
            % (name, params, ":i64" if params else "", body))


def kir_module(fns):
    return "{:format :kotoba.kir/v4 :entry main :exports [main] :effects #{} :functions [%s]}\n" % " ".join(fns)


HELPER = kir_fn("helper", "(if (< x 0) 0 (+ x 2))")
ENTRY = kir_fn("main", "(helper 40)", "")
M0 = kir_module([HELPER, ENTRY])
M_LEAF = kir_module([kir_fn("helper", "(if (< x 0) 0 (+ x 3))"), ENTRY])
M_CALLER = kir_module([HELPER, kir_fn("main", "(helper 41)", "")])


def sha(p):
    return hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()


def pin(p):
    b = pathlib.Path(p).read_bytes()
    return {"bytes": len(b), "sha256": hashlib.sha256(b).hexdigest()}


def run(argv, check=True, **kw):
    p = subprocess.run([str(a) for a in argv], capture_output=True, text=True, **kw)
    if check and p.returncode != 0:
        raise AssertionError(f"{argv[0]} {argv[1:4]} rc={p.returncode}\n{p.stdout[-800:]}\n{p.stderr[-800:]}")
    return p


def tool(name, *alts):
    for n in (name, *alts):
        p = shutil.which(n)
        if p:
            return p
    raise AssertionError(f"missing hosted tool {name}")


class Amu:
    def __init__(self, compiler, work):
        self.compiler = compiler
        self.work = work
        self.env = {"PATH": "/nonexistent", "KEXE_CAP_RESOURCES_35": str(work), "KEXE_STACK_BYTES": "8388608"}

    def __call__(self, *args, check=True):
        return run([self.compiler, *args], check=check, cwd=self.work, env=self.env)


def subprograms(dwarfdump, so):
    """[(name, low, high, has_frame_base, [(param, type, location)])] from --debug-info."""
    text = run([dwarfdump, "--debug-info", so]).stdout
    out, cur = [], None
    for block in re.split(r"\n(?=0x[0-9a-f]+:)", text):
        head = block.strip().splitlines()[0] if block.strip() else ""
        attrs = dict(re.findall(r"(DW_AT_\w+)\s+\((.*)\)", block))
        if "DW_TAG_subprogram" in head:
            cur = [attrs["DW_AT_name"].strip('"'), int(attrs["DW_AT_low_pc"], 16), int(attrs["DW_AT_high_pc"], 16),
                   "DW_AT_frame_base" in attrs, []]
            out.append(cur)
        elif "DW_TAG_formal_parameter" in head and cur is not None:
            cur[4].append((attrs["DW_AT_name"].strip('"'), re.sub(r'^0x[0-9a-f]+ ', "", attrs.get("DW_AT_type", "")).strip('"'),
                           attrs.get("DW_AT_location", "")))
        elif "DW_TAG_compile_unit" in head:
            cur = None
    return out


def fde_ranges(dwarfdump, so):
    text = run([dwarfdump, "--eh-frame", so]).stdout
    return [(int(a, 16), int(b, 16)) for a, b in re.findall(r"FDE cie=\w+ pc=([0-9a-f]+)\.\.\.([0-9a-f]+)", text)]


def phdrs(readelf, so):
    return run([readelf, "-lW", so]).stdout


def eh_frame_hdr(so):
    """Parse the PT_GNU_EH_FRAME table: returns (eh_frame_ptr target, [(pc, fde)]), or None without the segment."""
    b = pathlib.Path(so).read_bytes()
    phoff, phnum = int.from_bytes(b[32:40], "little"), int.from_bytes(b[56:58], "little")
    for i in range(phnum):
        ph = b[phoff + 56 * i: phoff + 56 * (i + 1)]
        if int.from_bytes(ph[0:4], "little") == 0x6474E550:
            off = int.from_bytes(ph[8:16], "little")
            size = int.from_bytes(ph[32:40], "little")
            assert b[off:off + 4] == bytes([1, 0x1B, 0x03, 0x3B]), "eh_frame_hdr encodings"
            ptr = off + 4 + int.from_bytes(b[off + 4:off + 8], "little", signed=True)
            n = int.from_bytes(b[off + 8:off + 12], "little")
            assert size == 12 + 8 * n, "eh_frame_hdr size"
            rows = [(off + int.from_bytes(b[off + 12 + 8 * k:off + 16 + 8 * k], "little", signed=True),
                     off + int.from_bytes(b[off + 16 + 8 * k:off + 20 + 8 * k], "little", signed=True)) for k in range(n)]
            return off, ptr, rows
    return None


def fde_pc(so, fde_off):
    b = pathlib.Path(so).read_bytes()
    return fde_off + 8 + int.from_bytes(b[fde_off + 8:fde_off + 12], "little", signed=True)


def dwarf_phase(a, work, amu, receipt):
    cc, readelf, dwarfdump = tool(a.cc), tool(a.readelf), tool(a.dwarfdump, "llvm-dwarfdump-18", "llvm-dwarfdump")
    for name, text in (("dw.kotoba", DW), ("probe.c", PROBE), ("probe.map", PROBE_MAP), ("main.c", MAIN)):
        (work / name).write_text(text)
    run([cc, "-O1", "-fPIC", "-shared", f"-Wl,--version-script={work / 'probe.map'}", "-Wl,-soname,libamuprobe.so",
         "-o", work / "libamuprobe.so", work / "probe.c"])
    run([cc, "-O0", "-rdynamic", "-o", work / "harness", work / "main.c", "-ldl"])
    x86 = ["--target", "x86_64-aiueos-kernel-v1", "--artifact", "shared", "--soname", "libamu_dw.so",
           "--needed", "libamuprobe.so"]
    (work / "nodwarf").mkdir()
    amu("compile", "dw.kotoba", *x86, "--dwarf", "--output", "libamu_dw.so")
    amu("compile", "dw.kotoba", *x86, "--output", "nodwarf/libamu_dw.so")
    so, plain = work / "libamu_dw.so", work / "nodwarf/libamu_dw.so"

    verify = run([dwarfdump, "--verify", so], check=False)
    assert verify.returncode == 0 and "No errors." in verify.stdout, verify.stdout[-800:]
    frames_txt = run([readelf, "--debug-dump=frames", so], check=False)
    assert frames_txt.returncode == 0 and "warning" not in frames_txt.stderr.lower(), frames_txt.stderr[-400:]
    assert "GNU_EH_FRAME" in phdrs(readelf, so) and "GNU_EH_FRAME" not in phdrs(readelf, plain)

    subs = subprograms(dwarfdump, so)
    by = {}
    for name, lo, hi, fb, params in subs:
        by.setdefault(name, []).append((lo, hi, fb, params))
    inner = [s for s in by["dw-inner"] if s[2]]
    outer_body = [s for s in by["dw_outer"] if s[2]]
    outer_shim = [s for s in by["dw_outer"] if not s[2]]
    assert len(inner) == 1 and len(outer_body) == 1 and len(outer_shim) == 1, by.keys()
    assert inner[0][3] == [("x", "i64", "DW_OP_fbreg -16"), ("y", "i64", "DW_OP_fbreg -24")], inner[0][3]
    assert outer_body[0][3] == [("x", "i64", "DW_OP_fbreg -16")], outer_body[0][3]
    fdes = fde_ranges(dwarfdump, so)
    described = sorted((s[1], s[2]) for s in subs)
    assert sorted(fdes) == described, ("one FDE per described range", fdes, described)

    hdr = eh_frame_hdr(so)
    assert hdr is not None and eh_frame_hdr(plain) is None
    hdr_off, eh_ptr, rows = hdr
    eh_sec = re.search(r"\.eh_frame\s+PROGBITS\s+([0-9a-f]+)", run([readelf, "-SW", so]).stdout)
    assert eh_sec and int(eh_sec.group(1), 16) == eh_ptr, "eh_frame_ptr names .eh_frame"
    assert [r[0] for r in rows] == sorted(r[0] for r in rows) and len(rows) == len(fdes)
    for pc, fde in rows:
        assert fde_pc(so, fde) == pc, ("table row points at its FDE", hex(pc), hex(fde))
    assert sorted(r[0] for r in rows) == sorted(f[0] for f in fdes)

    def live(lib_dir):
        env = {"PATH": "/usr/bin:/bin", "LD_LIBRARY_PATH": str(lib_dir)}
        if lib_dir != work:
            shutil.copy(work / "libamuprobe.so", lib_dir / "libamuprobe.so")
        p = run([work / "harness", lib_dir / "libamu_dw.so"], check=False, env=env)
        assert p.returncode == 0, (p.returncode, p.stdout[-400:], p.stderr[-400:])
        return json.loads(p.stdout)

    def where(fr):
        if fr["file"].endswith("libamu_dw.so"):
            for name, lo, hi, fb, _ in subs:
                if lo <= fr["off"] - 1 < hi:
                    return f"{name}:{'body' if fb else 'shim'}"
            return "amu:?"
        if fr["file"].endswith("libamuprobe.so"):
            return "probe:" + fr["sym"]
        return fr["sym"] or "?"

    good = live(work)
    seq = [where(f) for f in good["frames"]]
    assert seq[:5] == ["probe:probe_unwind", "dw-inner:body", "dw_outer:body", "dw_outer:shim", "main"], seq
    assert "__libc_start_main" in seq, seq
    assert good["result"] == ((5 + 1) + 2) * 100 + len(good["frames"]) + 1 + 1000, good["result"]

    nod = live(plain.parent)
    nseq = [where(f) for f in nod["frames"]]
    # Without --dwarf there is no .eh_frame_hdr, so the unwinder cannot find any Amu FDE: it stops in the first Amu frame.
    assert "main" not in nseq and len(nseq) <= 2, nseq

    zero = work / "zerohdr"
    zero.mkdir()
    b = bytearray(so.read_bytes())
    b[hdr_off + 8:hdr_off + 12] = (0).to_bytes(4, "little")
    (zero / "libamu_dw.so").write_bytes(b)
    zseq = [where(f) for f in live(zero)["frames"]]
    assert "main" not in zseq and len(zseq) <= 2, zseq

    receipt["dwarf"] = {
        "module": pin(so), "moduleWithoutDwarf": pin(plain),
        "llvmDwarfdumpVerify": "No errors.",
        "subprograms": [{"name": n, "low": lo, "high": hi, "frameBase": fb, "params": [list(p) for p in ps]}
                        for n, lo, hi, fb, ps in subs],
        "fdeCount": len(fdes), "ehFrameHdr": {"offset": hdr_off, "rows": len(rows), "sortedAndBound": True},
        "liveUnwind": {"loader": "glibc " + platform.libc_ver()[1], "result": good["result"], "frames": seq},
        "negativeControls": {"withoutDwarf": nseq, "zeroedHdrFdeCount": zseq},
    }


def cache_phase(a, work, amu, receipt):
    ctx = sha(a.compiler)
    machine = platform.machine()

    def build(mode, text, store, name, code=0, context=ctx):
        src = work / f"{name}.kir"
        out = work / f"{name}.elf"
        src.write_text(text)
        p = amu("definition-cache-build", mode, src.name, store, context, out.name, "1000000", check=False)
        if code:
            assert p.returncode != 0 and not out.exists(), (name, p.returncode, p.stderr[-300:])
            return p, None
        assert p.returncode == 0 and out.exists(), (name, p.returncode, p.stdout[-300:], p.stderr[-300:])
        return p, out

    def hits(p):
        m = re.search(r"DCB1 reused=(\d+) rebuilt=(\d+)", p.stdout)
        assert m, p.stdout[-300:]
        return [int(m.group(1)), int(m.group(2))]

    def execute(out, expect):
        if machine != "x86_64":
            return None
        out.chmod(0o755)
        p = run([out], check=False, env={"PATH": "/nonexistent"})
        assert p.returncode == 0 and p.stdout.encode("latin-1") == expect.to_bytes(8, "little", signed=True), p.stdout
        return expect

    def private(path):
        path.mkdir(mode=0o700)
        os.chmod(path, 0o700)
        return path

    rows = {}
    if a.phase in ("all", "produce"):
        store = private(work / "store")
        _, ref = build("reference", M0, store, "m0-reference")
        _, cold = build("cold", M0, store, "m0-cold")
        p1, c1 = build("cached", M0, store, "m0-cached-1")
        m0_objects = sorted(x.name for x in store.iterdir())
        assert len(m0_objects) == 2, m0_objects
        p2, c2 = build("cached", M0, store, "m0-cached-2")
        assert sha(ref) == sha(cold) == sha(c1) == sha(c2)
        assert hits(p1) == [0, 2] and hits(p2) == [2, 0], (hits(p1), hits(p2))
        rows["m0"] = {"reference": pin(ref), "hits": [hits(p1), hits(p2)], "executed": execute(c2, 42)}
        for name, text, want, value in (("leaf-edit", M_LEAF, [0, 2], 43), ("caller-edit", M_CALLER, [1, 1], 43)):
            _, r = build("reference", text, store, f"{name}-reference")
            p, c = build("cached", text, store, f"{name}-cached")
            assert hits(p) == want and sha(r) == sha(c), (name, hits(p))
            rows[name] = {"reference": pin(r), "hits": hits(p), "executed": execute(c, value)}
        objects = sorted(x.name for x in store.iterdir())
        # refusals: a flipped byte in a stored object, a store with a loose mode; a foreign context reuses nothing
        tampered = private(work / "tampered")
        for n in objects:
            shutil.copy(store / n, tampered / n)
        victim = tampered / m0_objects[0]
        data = bytearray(victim.read_bytes())
        data[len(data) // 2] ^= 1
        victim.chmod(0o600)
        victim.write_bytes(data)
        victim.chmod(0o400)
        for n in objects:
            (tampered / n).chmod(0o400)
        pt, _ = build("cached", M0, tampered, "tampered", code=1)
        loose = work / "loose"
        shutil.copytree(store, loose)
        loose.chmod(0o755)
        pl, _ = build("cached", M0, loose, "loose", code=1)
        pf, _ = build("cached", M0, store, "foreign-context", context=hashlib.sha256(b"foreign").hexdigest())
        assert hits(pf)[0] == 0
        rows["refusals"] = {"tamperedObject": pt.stderr.strip()[-120:], "looseStoreMode": pl.stderr.strip()[-120:],
                            "foreignContextReused": hits(pf)[0]}
        if a.cache_out:
            dst = pathlib.Path(a.cache_out)
            dst.mkdir(parents=True, exist_ok=True)
            manifest = {"schema": "amu.defcid-store-transfer.v1", "context": ctx,
                        "objects": {n: sha(store / n) for n in m0_objects}}
            for n in manifest["objects"]:
                shutil.copy(store / n, dst / n)
            (dst / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
            rows["exported"] = {"objects": len(manifest["objects"])}
    if a.phase == "consume":
        src = pathlib.Path(a.cache_in)
        manifest = json.loads((src / "manifest.json").read_text())
        assert manifest["schema"] == "amu.defcid-store-transfer.v1"
        assert manifest["context"] == ctx, "the producer used a different compiler image"
        store = private(work / "store")
        for n, digest in manifest["objects"].items():
            assert re.fullmatch(r"[0-9a-f]{64}\.kdo", n) and sha(src / n) == digest, n
            shutil.copy(src / n, store / n)
            (store / n).chmod(0o400)
        _, ref = build("reference", M0, store, "m0-reference")
        p, c = build("cached", M0, store, "m0-cached")
        assert hits(p) == [2, 0], ("an imported store must be reused in full", hits(p))
        assert sha(ref) == sha(c)
        rows["imported"] = {"objects": len(manifest["objects"]), "hits": hits(p), "reference": pin(ref),
                            "executed": execute(c, 42)}
    receipt["defcidCache"] = {"command": "definition-cache-build", "context": ctx, **rows}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--compiler", required=True)
    ap.add_argument("--work", required=True)
    ap.add_argument("--receipt", required=True)
    ap.add_argument("--phase", choices=["all", "produce", "consume"], default="all")
    ap.add_argument("--cache-out")
    ap.add_argument("--cache-in")
    ap.add_argument("--cc", default="cc")
    ap.add_argument("--readelf", default="readelf")
    ap.add_argument("--dwarfdump", default="llvm-dwarfdump")
    a = ap.parse_args()
    assert platform.system() == "Linux", "Linux only"
    assert a.phase != "consume" or a.cache_in, "--cache-in is required for consume"
    work = pathlib.Path(a.work).resolve()
    work.mkdir(parents=True, exist_ok=False)
    compiler = pathlib.Path(a.compiler).resolve()
    a.compiler = compiler
    amu = Amu(compiler, work)
    receipt = {"schema": "amu.dwarf-unwind.defcid-cache.live.v1", "node": "amu-s5-dwarf-defcid-cache-ksl2",
               "linear": "KOTOBA-1045", "phase": a.phase, "host": f"{platform.system()} {platform.machine()}",
               "compiler": {"path": compiler.name, **pin(compiler)}}
    if a.phase != "consume" and platform.machine() == "x86_64":
        dwarf_phase(a, work, amu, receipt)
    cache_phase(a, work, amu, receipt)
    receipt["status"] = "passed"
    pathlib.Path(a.receipt).write_text(json.dumps(receipt, indent=2) + "\n")
    print("PASS_DWARF_UNWIND_DEFCID_CACHE", a.phase, receipt["compiler"]["sha256"])


if __name__ == "__main__":
    sys.exit(main())
