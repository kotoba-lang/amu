"""19-kernel Embench-modeled suite + picojpeg-full (floor-quot) on Apple M4.

Compares clang -O2, preview.2 (v0.1.0-preview.2), preview.3 (ce9bc4f08), and
kotoba-preview-4 (5f8a80d9e, built fresh from seed/). 2 warmups + 24 rotating rounds.
"""
import hashlib, json, math, os, platform, re, shutil, statistics, subprocess, sys, time
from pathlib import Path

BASE = Path("/private/tmp/amu-embench")
SUITE = BASE / "suite"
WORK = BASE / "work"
WORK.mkdir(parents=True, exist_ok=True)
REPS = 24
CLANG = "/usr/bin/clang"

def fd3(cmd, cwd, timeout=300):
    d = str(cwd); fd = os.open(d, os.O_RDONLY | os.O_DIRECTORY); sv = None
    try:
        if fd != 3:
            try: sv = os.dup(3)
            except OSError: pass
            os.dup2(fd, 3)
        r = subprocess.run(cmd, cwd=d, env={"PATH":"/usr/bin:/bin","LANG":"C"}, capture_output=True, text=True, timeout=timeout, pass_fds=(3,))
        return r.returncode, r.stdout, r.stderr
    finally:
        if fd != 3:
            if sv is None: os.close(3)
            else: os.dup2(sv, 3); os.close(sv)
        os.close(fd)

def build_img(cc, pk, outdir, stem, src_name, mode="fs2-cli-stdio-general"):
    rc, out, err = fd3([str(cc), "compile", src_name, "--target", "aarch64-macos", "--output", stem+".kseed"], outdir)
    assert rc == 0, "compile %s: %s\n%s" % (stem, out[-200:], err[-400:])
    rc, out, err = fd3([str(cc), "extract-native", stem+".kseed", "--symbol", "main", "--output", stem+".raw"], outdir)
    assert rc == 0, "extract %s: %s" % (stem, err[-300:])
    off = re.search(r":offset (\d+),", out).group(1)
    rc, out, err = fd3([str(pk), stem+"-u.macho", stem+".raw", mode, off], outdir)
    assert rc == 0, "pack %s: %s" % (stem, err[-300:])
    exe = outdir / (stem + ".macho"); shutil.copy2(outdir/(stem+"-u.macho"), exe)
    subprocess.run(["/usr/bin/codesign","--force","--sign","-","--timestamp=none",str(exe)], check=True, capture_output=True)
    os.chmod(exe, 0o755)
    return exe

def build_kotoba_prog(cc, pk, name, src_path):
    d = WORK / name
    if d.exists(): shutil.rmtree(d)
    d.mkdir(parents=True)
    shutil.copy2(src_path, d / "p.kotoba")
    rc, out, err = fd3([str(cc), "compile", "p.kotoba", "--target", "aarch64-macos", "--output", "p.kseed"], d, timeout=120)
    assert rc == 0, "compile %s: %s" % (name, err[-300:])
    rc, out, err = fd3([str(cc), "extract-native", "p.kseed", "--symbol", "main", "--output", "p.raw"], d, timeout=60)
    assert rc == 0, "extract %s: %s" % (name, err[-300:])
    off = re.search(r":offset (\d+),", out).group(1)
    rc, out, err = fd3([str(pk), "p-u.macho", "p.raw", "amu-program", off, "p.kotoba"], d, timeout=60)
    assert rc == 0, "pack %s: %s" % (name, err[-300:])
    exe = d / "p.macho"; shutil.copy2(d/"p-u.macho", exe)
    subprocess.run(["/usr/bin/codesign","--force","--sign","-","--timestamp=none",str(exe)], check=True, capture_output=True)
    os.chmod(exe, 0o755)
    return exe

def build_c(name, src_path):
    d = WORK / name
    if d.exists(): shutil.rmtree(d)
    d.mkdir(parents=True)
    exe = d / "p"
    subprocess.run([CLANG, "-O2", str(src_path), "-o", str(exe)], check=True)
    return exe

def run_once(exe):
    t0 = time.perf_counter_ns()
    r = subprocess.run([str(exe)], capture_output=True, text=True, timeout=60)
    ms = (time.perf_counter_ns() - t0) / 1e6
    return r.returncode, r.stdout.strip(), ms

def geomean(xs):
    return math.exp(sum(math.log(x) for x in xs) / len(xs))

def main():
    # 1. Build pure 5f8a80d9e preview.4 compiler + packager from seed/
    s5 = BASE / "src-5f8"
    p4d = BASE / "p4"
    if not (p4d / "amu-full.macho").exists():
        p4d.mkdir(parents=True, exist_ok=True)
        rc_c = str(s5 / "seed/bootstrap/aarch64-macos/amu-full-root.macho")
        rc_p = str(s5 / "seed/bootstrap/aarch64-macos/kotoba-packager-root.macho")
        shutil.copy2(s5 / "seed/macos-fs2-runtime-packager.kotoba", p4d / "pk.kotoba")
        t0 = time.monotonic()
        pk4 = build_img(rc_c, rc_p, p4d, "packager", "pk.kotoba")
        print("Built preview.4 packager: %d B, %.2fs" % (pk4.stat().st_size, time.monotonic()-t0), flush=True)
        manifest = [l.strip() for l in (s5/"seed/FULL-MANIFEST").read_text().splitlines() if l.strip() and not l.strip().startswith("#")]
        with open(p4d / "full.kotoba", "wb") as f:
            for m in manifest:
                f.write((s5 / m).read_bytes()); f.write(b"\n")
        t1 = time.monotonic()
        cc4 = build_img(rc_c, str(pk4), p4d, "amu-full", "full.kotoba")
        print("Built preview.4 compiler: %d modules, %d B, %.2fs" % (len(manifest), cc4.stat().st_size, time.monotonic()-t1), flush=True)

    toolchains = {
        "preview2": (BASE / "p2/amu-full.macho", BASE / "p2/packager.macho"),
        "preview3": (BASE / "p3/amu-full.macho", BASE / "p3/packager.macho"),
        "preview4": (BASE / "p4/amu-full.macho", BASE / "p4/packager.macho"),
    }
    def sha(p): return hashlib.sha256(Path(p).read_bytes()).hexdigest()
    meta = {
        "cpu": subprocess.check_output(["/usr/sbin/sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip(),
        "memory_bytes": int(subprocess.check_output(["/usr/sbin/sysctl", "-n", "hw.memsize"], text=True).strip()),
        "os": platform.platform(),
        "clang": subprocess.check_output([CLANG, "--version"], text=True).splitlines()[0],
        "load_before": subprocess.check_output(["/usr/bin/uptime"], text=True).strip(),
        "warmup": 2,
        "reps": REPS,
        "toolchains": {k: {"ref": {"preview2": "v0.1.0-preview.2", "preview3": "ce9bc4f08", "preview4": "5f8a80d9e"}[k],
                           "compiler_sha256": sha(c), "packager_sha256": sha(p)} for k, (c, p) in toolchains.items()},
    }

    manifest = json.loads((SUITE / "manifest.json").read_text())
    kernels_out = []
    ratios = {k: [] for k in toolchains}

    for ks in manifest["kernels"]:
        kid = ks["id"]
        want = ks["expectedOutput"]
        bins = {"clang_o2": build_c("c_" + kid, SUITE / ks["cFile"])}
        for tk, (cc, pk) in toolchains.items():
            bins[tk] = build_kotoba_prog(cc, pk, tk + "_" + kid, SUITE / ks["kotobaFile"])
        for lbl, b in bins.items():
            for _ in range(2):
                rc, out, _ = run_once(b)
                assert rc == 0 and out == want, "%s[%s]: rc=%d out=%r want=%s" % (kid, lbl, rc, out, want)
        labels = list(bins.keys())
        samples = {lbl: [] for lbl in labels}
        for rep in range(REPS):
            rot = rep % len(labels)
            for lbl in labels[rot:] + labels[:rot]:
                rc, out, ms = run_once(bins[lbl])
                assert rc == 0 and out == want
                samples[lbl].append(round(ms, 3))
        med = {lbl: statistics.median(samples[lbl]) for lbl in labels}
        entry = {
            "id": kid,
            "category": ks["category"],
            "embenchAnalog": ks["embenchAnalog"],
            "expectedOutput": want,
            "medians_ms": {lbl: round(med[lbl], 3) for lbl in labels},
            "ratios_vs_c": {tk: round(med[tk] / med["clang_o2"], 4) for tk in toolchains},
            "binary_bytes": {lbl: bins[lbl].stat().st_size for lbl in labels},
            "samples_ms": samples,
        }
        for tk in toolchains: ratios[tk].append(med[tk] / med["clang_o2"])
        kernels_out.append(entry)
        print("%-14s | C %6.2f ms | p2 %6.2f (%.3fx) | p3 %6.2f (%.3fx) | p4 %6.2f (%.3fx)" % (
            kid, med["clang_o2"],
            med["preview2"], med["preview2"]/med["clang_o2"],
            med["preview3"], med["preview3"]/med["clang_o2"],
            med["preview4"], med["preview4"]/med["clang_o2"]), flush=True)

    summary = {}
    for tk in toolchains:
        rs = ratios[tk]
        summary[tk] = {
            "geomean_19": round(geomean(rs), 4),
            "geomean_14": round(geomean(rs[:14]), 4),
            "min_ratio": round(min(rs), 4),
            "max_ratio": round(max(rs), 4),
            "min_kernel": kernels_out[rs.index(min(rs))]["id"],
            "max_kernel": kernels_out[rs.index(max(rs))]["id"],
        }
        print("SUMMARY %-8s: geo19=%.4fx geo14=%.4fx range=[%.3fx (%s) .. %.3fx (%s)]" % (
            tk, summary[tk]["geomean_19"], summary[tk]["geomean_14"],
            summary[tk]["min_ratio"], summary[tk]["min_kernel"],
            summary[tk]["max_ratio"], summary[tk]["max_kernel"]), flush=True)

    # 2. picojpeg-full (has floor-quot!) preview.2 vs preview.3 vs preview.4
    pico_full = BASE / "picojpeg-full.kotoba"
    pico_res = {}
    if pico_full.exists():
        pbins = {}
        try:
            for tk, (cc, pk) in toolchains.items():
                pbins[tk] = build_kotoba_prog(cc, pk, "picofull_" + tk, pico_full)
            w0 = None
            for tk, b in pbins.items():
                rc, out, _ = run_once(b)
                if rc != 0:
                    print("picojpeg-full[%s]: rc=%d out=%r" % (tk, rc, out), flush=True)
                    pico_res[tk] = {"rc": rc, "stdout": out}
                    continue
                if w0 is None: w0 = out
                assert out == w0, "picojpeg-full mismatch %s: %r vs %r" % (tk, out, w0)
            active = [tk for tk in toolchains if tk not in pico_res]
            if active:
                for tk in active: run_once(pbins[tk])
                ps = {tk: [] for tk in active}
                for rep in range(REPS):
                    rot = rep % len(active)
                    for tk in active[rot:] + active[:rot]:
                        rc, out, ms = run_once(pbins[tk])
                        assert rc == 0 and out == w0
                        ps[tk].append(round(ms, 3))
                for tk in active:
                    pico_res[tk] = {"stdout": w0, "median_ms": round(statistics.median(ps[tk]), 3), "samples_ms": ps[tk]}
                print("picojpeg-full (floor-quot): " + ", ".join("%s=%.3f ms" % (tk, pico_res[tk]["median_ms"]) for tk in active), flush=True)
                if "preview2" in active and "preview3" in active:
                    print("  p3/p2 = %.4fx (%+.2f%%)" % (pico_res["preview3"]["median_ms"]/pico_res["preview2"]["median_ms"], (pico_res["preview3"]["median_ms"]/pico_res["preview2"]["median_ms"]-1)*100), flush=True)
                if "preview2" in active and "preview4" in active:
                    print("  p4/p2 = %.4fx (%+.2f%%)" % (pico_res["preview4"]["median_ms"]/pico_res["preview2"]["median_ms"], (pico_res["preview4"]["median_ms"]/pico_res["preview2"]["median_ms"]-1)*100), flush=True)
        except Exception as e:
            print("picojpeg-full note:", e, flush=True)
            pico_res["error"] = str(e)

    meta["load_after"] = subprocess.check_output(["/usr/bin/uptime"], text=True).strip()
    out_json = BASE / "embench-m4.json"
    out_json.write_text(json.dumps({"meta": meta, "summary": summary, "kernels": kernels_out, "picojpeg_full": pico_res}, indent=2) + "\n")
    print("SAVED", out_json, flush=True)

if __name__ == "__main__":
    main()
