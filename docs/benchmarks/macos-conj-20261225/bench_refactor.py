import json, os, re, shutil, statistics, struct, subprocess, sys, time
from pathlib import Path

BASE = Path("/private/tmp/amu-1084")
SRC = BASE / "src"
OUT = BASE / "out"
COMPILER = SRC / "seed/bootstrap/aarch64-macos/amu-full-root.macho"
OLD_PK = SRC / "seed/bootstrap/aarch64-macos/kotoba-packager-root.macho"
NEW_PK = OUT / "packager-1084.macho"
CLI = SRC / "seed/bootstrap/aarch64-macos/amu-cli.macho"
PROJ = Path("/private/tmp/amu-1071/proj/refactor-suite")
REPS = 24

def native_run(exe, cwd, args, timeout=180):
    fd = os.open(str(cwd), os.O_RDONLY | os.O_DIRECTORY)
    saved = None
    relocated = (fd != 3)
    try:
        if relocated:
            try: saved = os.dup(3)
            except OSError: saved = None
            os.dup2(fd, 3)
        r = subprocess.run([str(exe)] + list(args), cwd=str(cwd),
                           env={"PATH": "/usr/bin:/bin", "LANG": "C", "TMPDIR": str(cwd)},
                           capture_output=True, text=True, timeout=timeout,
                           pass_fds=(3,))
    finally:
        if relocated:
            if saved is not None:
                os.dup2(saved, 3)
                os.close(saved)
            else:
                os.close(3)
        os.close(fd)
    return r

def main():
    d = OUT / "bench-refactor"
    if d.exists(): shutil.rmtree(d)
    d.mkdir(parents=True)
    shutil.copytree(PROJ / "kotoba", d / "proj")
    # Build real multi-module refactor-suite with origin/main amu-cli.macho
    r = subprocess.run([str(CLI), "compile", "proj/refactor_suite/entry.kotoba",
                        "--source-path", "proj", "-o", "rs-orig.macho", "--no-cache"],
                       cwd=str(d), env={"PATH": "/usr/bin:/bin", "LANG": "C", "HOME": str(d)},
                       capture_output=True, text=True, timeout=180)
    assert r.returncode == 0, f"cli compile failed: {r.returncode}\n{r.stdout}\n{r.stderr}"
    # Extract raw bytes & entry offset from rs-orig.macho (see wrapper-suffix lines 211-220)
    data = (d / "rs-orig.macho").read_bytes()
    movz, movk = struct.unpack_from("<II", data, 1192)
    raw_bytes = ((movz >> 5) & 0xffff) | (((movk >> 5) & 0xffff) << 16)
    bl = struct.unpack_from("<I", data, 1208)[0]
    imm26 = bl & 0x03ffffff
    if imm26 & 0x02000000: imm26 -= 0x04000000
    target = 1208 + imm26 * 4
    entry_off = target - 8192
    assert 0 < raw_bytes < len(data) - 8192 and 0 <= entry_off < raw_bytes, (raw_bytes, entry_off)
    (d / "rs.raw").write_bytes(data[8192:8192 + raw_bytes])
    print(f"Extracted rs.raw: {raw_bytes} bytes, entry_offset={entry_off}", file=sys.stderr, flush=True)

    bins = {}
    for label, pk in [("pre", OLD_PK), ("post", NEW_PK)]:
        u = d / f"rs-{label}-u.macho"
        b = d / f"rs-{label}.macho"
        r = native_run(pk, d, [u.name, "rs.raw", "amu-program", str(entry_off), "proj/refactor_suite/entry.kotoba"])
        assert r.returncode == 0, f"pack {label} failed: {r.stderr}"
        shutil.copy2(u, b)
        subprocess.run(["codesign", "--force", "--sign", "-", "--timestamp=none", str(b)], check=True, capture_output=True)
        os.chmod(b, 0o755)
        bins[label] = b

    c_ref = Path("/private/tmp/amu-1071/pair-pre/refactor-suite-c")
    if c_ref.exists():
        bins["clang_o2"] = c_ref

    for label, b in bins.items():
        for _ in range(2):
            r = subprocess.run([str(b)], capture_output=True, text=True, timeout=60)
            assert r.returncode == 0, f"{label} warmup failed: {r.returncode} {r.stderr}"
            if label in ("pre", "post"):
                assert r.stdout.strip() == "995581707", f"{label}: got {r.stdout.strip()}"

    results = {k: [] for k in bins}
    labels = list(bins.keys())
    for rep in range(REPS):
        order = labels if rep % 2 == 0 else list(reversed(labels))
        for label in order:
            t0 = time.perf_counter()
            r = subprocess.run(["/usr/bin/time", "-l", str(bins[label])], capture_output=True, text=True, timeout=60)
            wall_ms = (time.perf_counter() - t0) * 1000.0
            assert r.returncode == 0, f"{label} rep {rep}: {r.returncode}"
            m_rss = re.search(r"(\d+)\s+maximum resident set size", r.stderr)
            m_rec = re.search(r"(\d+)\s+page reclaims", r.stderr)
            results[label].append({
                "rep": rep,
                "wall_ms": round(wall_ms, 3),
                "max_rss_bytes": int(m_rss.group(1)) if m_rss else -1,
                "page_reclaims": int(m_rec.group(1)) if m_rec else -1,
                "stdout": r.stdout.strip(),
            })

    summary = {}
    for label, rows in results.items():
        ws = [x["wall_ms"] for x in rows]
        rs = [x["max_rss_bytes"] for x in rows]
        ps = [x["page_reclaims"] for x in rows]
        summary[label] = {
            "median_wall_ms": round(statistics.median(ws), 3),
            "min_wall_ms": round(min(ws), 3),
            "max_wall_ms": round(max(ws), 3),
            "median_rss_bytes": int(statistics.median(rs)),
            "median_rss_mb": round(statistics.median(rs) / 1e6, 2),
            "median_page_reclaims": int(statistics.median(ps)),
            "binary_bytes": bins[label].stat().st_size,
        }

    # Test check-macos-arena-scope.cljc's unscoped-main negative control (64 vs 256)
    unscoped = {}
    for sz in (64, 256):
        src = f"""(ns live-budget (:export [main]))
(defn- grow [v :vector-i64 i :i64] :vector-i64
  (let [a (vector-assoc! (vector-alloc {sz}) 0 41)
        b (vector-conj v (vector-at a 0))]
    (if (= i 0) b (vector-conj b i))))
(defn main [] :i64
  (loop [index 0 acc (vector-alloc 1)]
    (if (= index 600000) (vector-count acc)
      (recur (+ index 1) (grow acc index)))))
"""
        nm = f"unscoped-{sz}"
        (d / f"{nm}.kotoba").write_text(src)
        r = native_run(COMPILER, d, ["compile", f"{nm}.kotoba", "--target", "aarch64-macos", "--output", f"{nm}.kseed"])
        assert r.returncode == 0, r.stderr
        r = native_run(COMPILER, d, ["extract-native", f"{nm}.kseed", "--symbol", "main", "--output", f"{nm}.raw"])
        assert r.returncode == 0, r.stderr
        off_u = re.search(r":offset (\d+),", r.stdout).group(1)
        r = native_run(NEW_PK, d, [f"{nm}-u.macho", f"{nm}.raw", "amu-program", off_u, f"{nm}.kotoba"])
        assert r.returncode == 0, r.stderr
        shutil.copy2(d / f"{nm}-u.macho", d / f"{nm}.macho")
        subprocess.run(["codesign", "--force", "--sign", "-", "--timestamp=none", str(d / f"{nm}.macho")], check=True, capture_output=True)
        os.chmod(d / f"{nm}.macho", 0o755)
        r = subprocess.run(["/usr/bin/time", "-l", str(d / f"{nm}.macho")], capture_output=True, text=True, timeout=60)
        mr = re.search(r"(\d+)\s+maximum resident set size", r.stderr)
        unscoped[str(sz)] = {"rc": r.returncode, "out": r.stdout.strip(), "rss_mb": round(int(mr.group(1))/1e6, 2) if mr else -1}

    print(json.dumps({"reps": REPS, "summary": summary, "unscoped_check": unscoped, "rows": results}, indent=2))

main()
