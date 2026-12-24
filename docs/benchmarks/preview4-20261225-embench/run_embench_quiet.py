"""Quiet-M4 repeat of the 19 release-CLI kernels: clang -O2, preview.2, preview.3 (24 rotating rounds).
Reports median AND minimum per kernel, plus unweighted geometric mean of both.
"""
import hashlib, json, math, os, platform, re, shutil, statistics, subprocess, sys, time
from pathlib import Path

BASE = Path("/private/tmp/amu-embench-q")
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
        r = subprocess.run(cmd, cwd=d, env={"PATH": "/usr/bin:/bin", "LANG": "C"}, capture_output=True, text=True, timeout=timeout, pass_fds=(3,))
        return r.returncode, r.stdout, r.stderr
    finally:
        if fd != 3:
            if sv is None: os.close(3)
            else: os.dup2(sv, 3); os.close(sv)
        os.close(fd)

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
    exe = d / "p.macho"; shutil.copy2(d / "p-u.macho", exe)
    subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", "--timestamp=none", str(exe)], check=True, capture_output=True)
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
    return r.returncode, r.stdout.strip(), (time.perf_counter_ns() - t0) / 1e6

def geomean(xs):
    return math.exp(sum(math.log(x) for x in xs) / len(xs))

def main():
    toolchains = {
        "preview2": (BASE / "p2/amu-full.macho", BASE / "p2/packager.macho"),
        "preview3": (BASE / "p3/amu-full.macho", BASE / "p3/packager.macho"),
    }
    def sha(p): return hashlib.sha256(Path(p).read_bytes()).hexdigest()
    # Build all binaries first so codesign/compile finishes before quiet measurement starts!
    manifest = json.loads((SUITE / "manifest.json").read_text())
    mode = sys.argv[1] if len(sys.argv) > 1 else "all"
    all_bins = {}
    for ks in manifest["kernels"]:
        kid = ks["id"]
        if mode == "run":
            all_bins[kid] = {"clang_o2": WORK / ("c_" + kid) / "p",
                             "preview2": WORK / ("preview2_" + kid) / "p.macho",
                             "preview3": WORK / ("preview3_" + kid) / "p.macho"}
        else:
            bins = {"clang_o2": build_c("c_" + kid, SUITE / ks["cFile"])}
            for tk, (cc, pk) in toolchains.items():
                bins[tk] = build_kotoba_prog(cc, pk, tk + "_" + kid, SUITE / ks["kotobaFile"])
            all_bins[kid] = bins
    if mode != "run":
        for ks in manifest["kernels"]:
            kid = ks["id"]; want = ks["expectedOutput"]
            for lbl, b in all_bins[kid].items():
                rc, out, _ = run_once(b)
                assert rc == 0 and out == want, (kid, lbl, rc, out, want)
        print("PREBUILT & AMFI-WARMED ALL 57 BINARIES.", flush=True)
        if mode == "build":
            return
    # Record load before measurement
    load_before = subprocess.check_output(["/usr/bin/uptime"], text=True).strip()
    top_before = subprocess.check_output(["/bin/ps", "-Arco", "%cpu,comm"], text=True).splitlines()[:8]
    print("LOAD_BEFORE:", load_before, flush=True)
    print("TOP_BEFORE:", " | ".join(top_before), flush=True)

    meta = {
        "cpu": subprocess.check_output(["/usr/sbin/sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip(),
        "memory_bytes": int(subprocess.check_output(["/usr/sbin/sysctl", "-n", "hw.memsize"], text=True).strip()),
        "os": platform.platform(),
        "clang": subprocess.check_output([CLANG, "--version"], text=True).splitlines()[0],
        "load_before": load_before,
        "top_before": top_before,
        "warmup": 2,
        "reps": REPS,
        "toolchains": {k: {"ref": {"preview2": "v0.1.0-preview.2", "preview3": "ce9bc4f08"}[k],
                           "compiler_sha256": sha(c), "packager_sha256": sha(p)} for k, (c, p) in toolchains.items()},
    }

    kernels_out = []
    med_ratios = {k: [] for k in toolchains}
    min_ratios = {k: [] for k in toolchains}

    for ks in manifest["kernels"]:
        kid = ks["id"]; want = ks["expectedOutput"]; bins = all_bins[kid]
        labels = list(bins.keys())
        for lbl in labels:
            for _ in range(2):
                rc, out, _ = run_once(bins[lbl])
                assert rc == 0 and out == want
        samples = {lbl: [] for lbl in labels}
        for rep in range(REPS):
            rot = rep % len(labels)
            for lbl in labels[rot:] + labels[:rot]:
                rc, out, ms = run_once(bins[lbl])
                assert rc == 0 and out == want
                samples[lbl].append(round(ms, 3))
        med = {lbl: statistics.median(samples[lbl]) for lbl in labels}
        mn = {lbl: min(samples[lbl]) for lbl in labels}
        entry = {
            "id": kid,
            "expectedOutput": want,
            "medians_ms": {lbl: round(med[lbl], 3) for lbl in labels},
            "mins_ms": {lbl: round(mn[lbl], 3) for lbl in labels},
            "maxs_ms": {lbl: round(max(samples[lbl]), 3) for lbl in labels},
            "median_ratios_vs_c": {tk: round(med[tk] / med["clang_o2"], 4) for tk in toolchains},
            "min_ratios_vs_c": {tk: round(mn[tk] / mn["clang_o2"], 4) for tk in toolchains},
            "samples_ms": samples,
        }
        for tk in toolchains:
            med_ratios[tk].append(med[tk] / med["clang_o2"])
            min_ratios[tk].append(mn[tk] / mn["clang_o2"])
        kernels_out.append(entry)
        print("%-14s | C med %6.3f min %6.3f | p2 med %6.3f (%.3fx) min %6.3f (%.3fx) | p3 med %6.3f (%.3fx) min %6.3f (%.3fx)" % (
            kid, med["clang_o2"], mn["clang_o2"],
            med["preview2"], med["preview2"]/med["clang_o2"], mn["preview2"], mn["preview2"]/mn["clang_o2"],
            med["preview3"], med["preview3"]/med["clang_o2"], mn["preview3"], mn["preview3"]/mn["clang_o2"]), flush=True)

    summary = {}
    for tk in toolchains:
        mr = med_ratios[tk]; xr = min_ratios[tk]
        summary[tk] = {
            "geomean_19_median": round(geomean(mr), 4),
            "geomean_14_median": round(geomean(mr[:14]), 4),
            "geomean_19_min": round(geomean(xr), 4),
            "geomean_14_min": round(geomean(xr[:14]), 4),
            "min_ratio_median": round(min(mr), 4), "max_ratio_median": round(max(mr), 4),
            "min_kernel_median": kernels_out[mr.index(min(mr))]["id"], "max_kernel_median": kernels_out[mr.index(max(mr))]["id"],
            "min_ratio_min": round(min(xr), 4), "max_ratio_min": round(max(xr), 4),
            "min_kernel_min": kernels_out[xr.index(min(xr))]["id"], "max_kernel_min": kernels_out[xr.index(max(xr))]["id"],
        }
        print("SUMMARY %-8s: med geo19=%.4fx geo14=%.4fx [%.3fx..%.3fx] | min geo19=%.4fx geo14=%.4fx [%.3fx..%.3fx]" % (
            tk, summary[tk]["geomean_19_median"], summary[tk]["geomean_14_median"],
            summary[tk]["min_ratio_median"], summary[tk]["max_ratio_median"],
            summary[tk]["geomean_19_min"], summary[tk]["geomean_14_min"],
            summary[tk]["min_ratio_min"], summary[tk]["max_ratio_min"]), flush=True)

    meta["load_after"] = subprocess.check_output(["/usr/bin/uptime"], text=True).strip()
    out_json = BASE / "embench-quiet-m4.json"
    out_json.write_text(json.dumps({"meta": meta, "summary": summary, "kernels": kernels_out}, indent=2) + "\n")
    print("SAVED", out_json, flush=True)

if __name__ == "__main__":
    main()
