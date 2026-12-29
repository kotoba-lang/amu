#!/usr/bin/env python3
"""Preview 5 reproducible benchmark runner for macOS ARM64 and Linux x86-64.

Runs:
  1. 19 Embench kernels (24 alternating rounds vs clang -O2; perf stat on Linux)
  2. 4 CLI tools on 10 MB (tally, csvsum, top, wc vs clang -O2 and python3; 24 alternating rounds + peak RSS)
  3. 4-file refactor-suite build & runtime (24 rounds vs clang -O0 and clang -O2)
  4. FULL-MANIFEST self-compile (5 runs)

On Linux (mode='gad'), every timed run is pinned to the first thread of a quiet SMT pair
(`taskset -c PIN nice -n 19`) and counted only when `/proc/stat` shows the sibling thread
was >= 95% idle across the run (dt == 0 sub-tick runs counted and recorded).
"""
import hashlib
import json
import math
import os
import pathlib
import platform
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import time

MODE = sys.argv[1]  # "mac" or "gad"
SRC = pathlib.Path(sys.argv[2]).resolve()
OUT_JSON = pathlib.Path(sys.argv[3]).resolve()
REPS = int(sys.argv[4]) if len(sys.argv) > 4 else 24
WARMUP = 2
CORE_TIMEOUT_S = 300.0

AMU = SRC / ("bin/amu" if MODE == "mac" else "bin/x86_64-linux/amu")
CLANG = shutil.which("clang") or "/usr/bin/clang"
PY = sys.executable
EM_DIR = SRC / "bench/embench/release-cli-suite"
TOOLS_REF = SRC / "docs/benchmarks/kotoba-1073-tools-20261225"
REFACTOR_DIR = SRC / "docs/benchmarks/real-projects-20261221/projects/refactor-suite"

WORK = pathlib.Path(tempfile.mkdtemp(prefix="amu-p5-bench-"))
HOME = WORK / "home"
HOME.mkdir(mode=0o700)
if MODE == "mac":
    (HOME / "Library/Caches").mkdir(parents=True, mode=0o700)
BASE_ENV = {
    "HOME": str(HOME),
    "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
    "TMPDIR": str(WORK),
    "LANG": "C",
}


def sha256_file(p: pathlib.Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def stats_of(xs):
    s = sorted(xs)
    def q(p):
        idx = (len(s) - 1) * p
        lo, hi = math.floor(idx), math.ceil(idx)
        return s[lo] if lo == hi else s[lo] + (s[hi] - s[lo]) * (idx - lo)
    return {
        "n": len(s),
        "p50Ms": round(statistics.median(s), 3),
        "p95Ms": round(q(0.95), 3),
        "minMs": round(s[0], 3),
        "maxMs": round(s[-1], 3),
        "samples": [round(x, 3) for x in xs],
    }


def siblings_of(cpu):
    txt = pathlib.Path(f"/sys/devices/system/cpu/cpu{cpu}/topology/thread_siblings_list").read_text().strip()
    xs = []
    for part in txt.split(","):
        if "-" in part:
            a, b = part.split("-")
            xs.extend(range(int(a), int(b) + 1))
        else:
            xs.append(int(part))
    return xs, txt


def read_cpu_stat(cpu):
    for ln in pathlib.Path("/proc/stat").read_text().splitlines():
        if ln.startswith(f"cpu{cpu} "):
            vals = [int(x) for x in ln.split()[1:]]
            return vals[3] + vals[4], sum(vals)
    raise RuntimeError(f"cpu{cpu} missing in /proc/stat")


def pick_quiet_core(exclude=set()):
    pairs = []
    seen = set()
    for p in sorted(pathlib.Path("/sys/devices/system/cpu").glob("cpu[0-9]*"), key=lambda x: int(x.name[3:])):
        c = int(p.name[3:])
        if c in seen:
            continue
        xs, txt = siblings_of(c)
        seen.update(xs)
        if len(xs) >= 2 and xs[0] not in exclude:
            pairs.append((xs[0], xs[1], txt))
    s0 = {x: read_cpu_stat(x) for a, b, _ in pairs for x in (a, b)}
    time.sleep(0.5)
    s1 = {x: read_cpu_stat(x) for a, b, _ in pairs for x in (a, b)}
    best = None
    for a, b, txt in pairs:
        di_b, dt_b = s1[b][0] - s0[b][0], s1[b][1] - s0[b][1]
        di_a, dt_a = s1[a][0] - s0[a][0], s1[a][1] - s0[a][1]
        ib = 100.0 * di_b / dt_b if dt_b > 0 else 100.0
        ia = 100.0 * di_a / dt_a if dt_a > 0 else 100.0
        if ib >= 95.0:
            sc = (ib + ia, a)
            if best is None or sc > best[0]:
                best = (sc, a, b, txt, round(ia, 1), round(ib, 1))
    assert best is not None, "no quiet SMT core found"
    _, a, b, txt, ia, ib = best
    return a, b, txt, ia, ib


PIN_CPU = SIB_CPU = SIB_TXT = None
USED_CORES = []
EXCLUDED = set()
if MODE == "gad":
    PIN_CPU, SIB_CPU, SIB_TXT, ia, ib = pick_quiet_core()
    USED_CORES.append({"siblings": SIB_TXT, "pinCpu": PIN_CPU, "siblingCpu": SIB_CPU, "initIdleA": ia, "initIdleB": ib})
    print(f"SELECTED core {SIB_TXT}: pin=cpu{PIN_CPU} ({ia}%), sibling=cpu{SIB_CPU} ({ib}%)", flush=True)


def ensure_core(last_ok):
    global PIN_CPU, SIB_CPU, SIB_TXT
    if MODE != "gad" or time.monotonic() - last_ok < CORE_TIMEOUT_S:
        return last_ok
    EXCLUDED.add(PIN_CPU)
    PIN_CPU, SIB_CPU, SIB_TXT, ia, ib = pick_quiet_core(EXCLUDED)
    USED_CORES.append({"siblings": SIB_TXT, "pinCpu": PIN_CPU, "siblingCpu": SIB_CPU, "initIdleA": ia, "initIdleB": ib})
    print(f"ROTATED core {SIB_TXT}: pin=cpu{PIN_CPU} ({ia}%), sibling=cpu{SIB_CPU} ({ib}%)", flush=True)
    return time.monotonic()


def run_timed(cmd, cwd=WORK, env=BASE_ENV, stdin_bytes=None, timeout=180):
    prefix = ["/usr/bin/taskset", "-c", str(PIN_CPU), "/usr/bin/nice", "-n", "19"] if MODE == "gad" else []
    s0 = read_cpu_stat(SIB_CPU) if MODE == "gad" else None
    t0 = time.perf_counter()
    p = subprocess.run(prefix + list(map(str, cmd)), cwd=str(cwd), env=env, input=stdin_bytes, capture_output=True, timeout=timeout)
    ms = (time.perf_counter() - t0) * 1000.0
    if MODE == "gad":
        s1 = read_cpu_stat(SIB_CPU)
        di, dt = s1[0] - s0[0], s1[1] - s0[1]
        idle = 100.0 * di / dt if dt > 0 else 100.0
        return idle >= 95.0, ms, dt == 0, round(idle, 2), p
    return True, ms, False, 100.0, p


def run_guarded_collect(cmd, count, check_fn=None, cwd=WORK, env=BASE_ENV, stdin_bytes=None):
    ts = []
    disc = 0
    zero_dt = 0
    last_ok = time.monotonic()
    out = None
    while len(ts) < count:
        last_ok = ensure_core(last_ok)
        ok_idle, ms, zdt, _, p = run_timed(cmd, cwd=cwd, env=env, stdin_bytes=stdin_bytes)
        if check_fn is not None:
            check_fn(p)
        out = p
        if ok_idle:
            last_ok = time.monotonic()
            ts.append(ms)
            if zdt:
                zero_dt += 1
        else:
            disc += 1
            time.sleep(0.05)
    return ts, disc, zero_dt, out


def peak_rss_mb(cmd, stdin_bytes=None):
    tcmd = ["/usr/bin/time", "-l"] if MODE == "mac" else ["/usr/bin/time", "-f", "%M"]
    prefix = ["/usr/bin/nice", "-n", "19"] if MODE == "gad" else []
    p = subprocess.run(prefix + tcmd + list(map(str, cmd)), cwd=str(WORK), env=BASE_ENV, input=stdin_bytes, capture_output=True, timeout=180)
    assert p.returncode == 0, (cmd, p.returncode, p.stderr[:200])
    err = p.stderr.decode("utf-8", errors="replace")
    if MODE == "mac":
        m = re.search(r"(\d+)\s+maximum resident set size", err)
        return round(int(m.group(1)) / (1024 * 1024), 2) if m else None
    return round(int(err.strip().splitlines()[-1]) / 1024.0, 2)


def perf_once(exe):
    if MODE != "gad":
        return None
    p = subprocess.run(
        ["/usr/bin/taskset", "-c", str(PIN_CPU), "/usr/bin/nice", "-n", "19", "perf", "stat", "-x", ",", "-e", "cycles,instructions", str(exe)],
        capture_output=True, text=True, timeout=60,
    )
    cyc = ins = None
    for ln in p.stderr.splitlines():
        ps = ln.split(",")
        if len(ps) >= 3 and ps[0].isdigit():
            v = int(ps[0])
            if ps[2].startswith("cycles"):
                cyc = v
            elif ps[2].startswith("instructions"):
                ins = v
    if cyc is None or ins is None:
        return None
    return {"cycles": cyc, "instructions": ins, "ipc": round(ins / cyc, 3) if cyc else None}


def compile_amu(args, cwd=WORK, env=BASE_ENV):
    prefix = ["/usr/bin/nice", "-n", "19"] if MODE == "gad" else []
    r = subprocess.run(prefix + [str(AMU)] + list(map(str, args)), cwd=str(cwd), env=env, capture_output=True, text=True, timeout=300)
    assert r.returncode == 0, (args, r.returncode, r.stdout[:200], r.stderr[:400])
    return r


load_before = subprocess.check_output(["uptime"], text=True).strip()
clang_ver = subprocess.check_output([CLANG, "--version"], text=True).splitlines()[0]
py_ver = subprocess.check_output([PY, "--version"], text=True).strip()
amu_ver = subprocess.check_output([str(AMU), "--version"], env=BASE_ENV, text=True).strip()
amu_sha = sha256_file(AMU)
cpu_model = (
    subprocess.check_output(["sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip()
    if MODE == "mac"
    else next((l.split(":", 1)[1].strip() for l in pathlib.Path("/proc/cpuinfo").read_text().splitlines() if l.startswith("model name")), "unknown")
)
print(f"=== preview.5 bench mode={MODE} cpu={cpu_model!r} amu={amu_ver} sha={amu_sha[:12]} ===", flush=True)

# 1. 19 Embench kernels
manifest = json.loads((EM_DIR / "manifest.json").read_text())
emb_rows = []
for k in manifest["kernels"]:
    kid = k["id"]
    want = k["expectedOutput"]
    cbin = WORK / f"{kid}_c"
    kbin = WORK / f"{kid}_amu"
    subprocess.run([CLANG, "-O2", str(EM_DIR / k["cFile"]), "-o", str(cbin)], check=True)
    compile_amu(["compile", EM_DIR / k["kotobaFile"], "-o", kbin])
    os.chmod(kbin, 0o755)
    for _ in range(WARMUP):
        assert subprocess.check_output([str(cbin)], text=True).strip() == want
        assert subprocess.check_output([str(kbin)], text=True).strip() == want
    tc, ta = [], []
    dc = da = zc = za = 0
    last_ok = time.monotonic()
    for i in range(REPS):
        for kind in (("c", "a") if i % 2 == 0 else ("a", "c")):
            exe = cbin if kind == "c" else kbin
            while True:
                last_ok = ensure_core(last_ok)
                ok_idle, ms, zdt, _, p = run_timed([exe])
                assert p.returncode == 0 and p.stdout.decode().strip() == want, (kid, kind, p.returncode, p.stdout[:80], p.stderr[:120])
                if ok_idle:
                    last_ok = time.monotonic()
                    if kind == "c":
                        tc.append(ms); zc += int(zdt)
                    else:
                        ta.append(ms); za += int(zdt)
                    break
                if kind == "c": dc += 1
                else: da += 1
                time.sleep(0.05)
    sc, sa = stats_of(tc), stats_of(ta)
    ratio = round(sa["p50Ms"] / sc["p50Ms"], 4)
    pc, pa = perf_once(cbin), perf_once(kbin)
    emb_rows.append({
        "id": kid, "expected": want, "clangO2": sc, "amu": sa, "amuOverC": ratio,
        "discardedC": dc, "discardedAmu": da, "zeroTickC": zc, "zeroTickAmu": za,
        "perfC": pc, "perfAmu": pa,
    })
    print(f"EMB {kid:14s}: c={sc['p50Ms']:6.2f}ms  amu={sa['p50Ms']:6.2f}ms  amu/c={ratio:.3f}x  disc=({dc},{da})", flush=True)
gmean_p50 = round(math.exp(sum(math.log(r["amuOverC"]) for r in emb_rows) / len(emb_rows)), 4)
gmean_min = round(math.exp(sum(math.log(r["amu"]["minMs"] / r["clangO2"]["minMs"]) for r in emb_rows) / len(emb_rows)), 4)
print(f"GEO19 p50={gmean_p50:.4f}x  min={gmean_min:.4f}x", flush=True)

# 2. 4 tools on 10 MB (tally, csvsum, top, wc)
td = WORK / "tools"
td.mkdir()
subprocess.run([PY, str(TOOLS_REF / "data.py"), "10000000"], cwd=str(td), check=True)
text_bytes = (td / "text.txt").read_bytes()
csv_bytes = (td / "sales.csv").read_bytes()

tools_spec = [
    ("tally", SRC / "examples/tools/tally.kotoba", [], TOOLS_REF / "tally.c", TOOLS_REF / "tally.py", text_bytes),
    ("wc", SRC / "seed/tests/small-tools/wc.kotoba", [], TOOLS_REF / "tally.c", TOOLS_REF / "tally.py", text_bytes),
    ("csvsum", SRC / "examples/tools/csvsum.kotoba", ["amount"], TOOLS_REF / "csvsum.c", TOOLS_REF / "csvsum.py", csv_bytes),
    ("top", SRC / "examples/tools/top.kotoba", ["10"], TOOLS_REF / "top.c", TOOLS_REF / "top.py", text_bytes),
]
tools_rows = {}
for tname, ksrc, targs, csrc, pysrc, data in tools_spec:
    cbin = td / f"{tname}_c"
    kbin = td / f"{tname}_amu"
    subprocess.run([CLANG, "-O2", f"-I{TOOLS_REF}", str(csrc), "-o", str(cbin)], check=True)
    compile_amu(["compile", ksrc, "-o", kbin])
    os.chmod(kbin, 0o755)
    cmds = {
        "c": [cbin] + targs,
        "py": [PY, pysrc] + targs,
        "amu": [kbin] + (["--"] + targs if targs else []),
    }
    outs = {}
    for k, cmd in cmds.items():
        p = subprocess.run(cmd, input=data, capture_output=True, timeout=180, env=BASE_ENV)
        assert p.returncode == 0, (tname, k, p.returncode, p.stderr[:200])
        outs[k] = p.stdout.decode("utf-8", errors="replace").strip()
    assert outs["amu"] == outs["c"] == outs["py"], (tname, outs)
    ts = {k: [] for k in cmds}
    disc = {k: 0 for k in cmds}
    zdt = {k: 0 for k in cmds}
    last_ok = time.monotonic()
    for i in range(REPS):
        order = ["c", "py", "amu"] if i % 2 == 0 else ["amu", "py", "c"]
        for k in order:
            while True:
                last_ok = ensure_core(last_ok)
                ok_idle, ms, z, _, p = run_timed(cmds[k], stdin_bytes=data)
                assert p.returncode == 0, (tname, k, p.returncode)
                if ok_idle:
                    last_ok = time.monotonic()
                    ts[k].append(ms); zdt[k] += int(z)
                    break
                disc[k] += 1
                time.sleep(0.05)
    rss = {k: peak_rss_mb(cmds[k], stdin_bytes=data) for k in cmds}
    sc, sp, sa = stats_of(ts["c"]), stats_of(ts["py"]), stats_of(ts["amu"])
    tools_rows[tname] = {
        "bytes": len(data), "source": str(ksrc.relative_to(SRC)),
        "clangO2": {**sc, "rssMb": rss["c"], "discarded": disc["c"], "zeroTick": zdt["c"]},
        "python3": {**sp, "rssMb": rss["py"], "discarded": disc["py"], "zeroTick": zdt["py"]},
        "amu": {**sa, "rssMb": rss["amu"], "discarded": disc["amu"], "zeroTick": zdt["amu"]},
        "amuOverC": round(sa["p50Ms"] / sc["p50Ms"], 3),
        "amuOverPy": round(sa["p50Ms"] / sp["p50Ms"], 3),
        "outputEqual": True,
    }
    print(f"TOOL {tname:7s}: c={sc['p50Ms']:6.1f}ms({rss['c']}MB)  py={sp['p50Ms']:6.1f}ms({rss['py']}MB)  amu={sa['p50Ms']:6.1f}ms({rss['amu']}MB)  /C={tools_rows[tname]['amuOverC']}x  /Py={tools_rows[tname]['amuOverPy']}x", flush=True)

# 3. 4-file refactor-suite build & run (24 rounds)
rf_work = WORK / "refactor"
shutil.copytree(REFACTOR_DIR, rf_work)
rf_k = rf_work / "kotoba"
rf_c = rf_work / "c"
rf_expected = json.loads((rf_work / "expected.json").read_text())
rf_out_bin = WORK / "rf_amu"
rf_c_o0 = WORK / "rf_c_o0"
rf_c_o2 = WORK / "rf_c_o2"
rf_c_files = sorted(rf_c.glob("*.c"))
rf_k_entry = rf_k / "refactor_suite/entry.kotoba"
rf_k_args_nocache = ["compile", rf_k_entry, "--source-path", rf_k, "--no-cache", "-o", rf_out_bin]
rf_k_args_cache = ["compile", rf_k_entry, "--source-path", rf_k, "-o", rf_out_bin]

def make_rf_build_fn(kind):
    if kind == "amu_no_cache":
        def run():
            if rf_out_bin.exists(): rf_out_bin.unlink()
            return run_timed([AMU] + rf_k_args_nocache, cwd=rf_k)
        return run
    if kind == "amu_cold":
        def run():
            ch = WORK / "rf-cold-home"
            if ch.exists(): shutil.rmtree(ch)
            ch.mkdir(mode=0o700)
            if MODE == "mac": (ch / "Library/Caches").mkdir(parents=True, mode=0o700)
            if rf_out_bin.exists(): rf_out_bin.unlink()
            return run_timed([AMU] + rf_k_args_cache, cwd=rf_k, env={**BASE_ENV, "HOME": str(ch)})
        return run
    if kind == "amu_hit":
        # warm cache once
        if rf_out_bin.exists(): rf_out_bin.unlink()
        run_timed([AMU] + rf_k_args_cache, cwd=rf_k)
        def run():
            if rf_out_bin.exists(): rf_out_bin.unlink()
            return run_timed([AMU] + rf_k_args_cache, cwd=rf_k)
        return run
    if kind == "clang_o0":
        return lambda: run_timed([CLANG, "-O0", "-o", rf_c_o0] + rf_c_files, cwd=rf_c)
    if kind == "clang_o2":
        return lambda: run_timed([CLANG, "-O2", "-o", rf_c_o2] + rf_c_files, cwd=rf_c)

rf_build = {}
for bk in ["amu_no_cache", "amu_cold", "amu_hit", "clang_o0", "clang_o2"]:
    if MODE == "gad" and bk in ("amu_cold", "amu_hit"):
        continue  # Linux x86-64 has no compile cache yet
    fn = make_rf_build_fn(bk)
    ok0, _, _, _, p0 = fn()
    assert p0.returncode == 0, (bk, p0.returncode, p0.stderr[:200])
    ts = []; disc = 0; last_ok = time.monotonic()
    while len(ts) < REPS:
        last_ok = ensure_core(last_ok)
        ok_idle, ms, _, _, p = fn()
        assert p.returncode == 0, (bk, p.returncode, p.stderr[:200])
        if ok_idle:
            last_ok = time.monotonic(); ts.append(ms)
        else:
            disc += 1; time.sleep(0.05)
    rf_build[bk] = {**stats_of(ts), "discarded": disc}
    print(f"RF_BUILD {bk:14s}: p50={rf_build[bk]['p50Ms']:6.2f}ms  p95={rf_build[bk]['p95Ms']:6.2f}ms", flush=True)

# refactor-suite runtime (24 alternating rounds: Amu vs clang -O2)
os.chmod(rf_out_bin, 0o755)
rf_tc, rf_ta = [], []
rf_dc = rf_da = 0
last_ok = time.monotonic()
for i in range(REPS):
    for kind in (("c", "a") if i % 2 == 0 else ("a", "c")):
        exe = rf_c_o2 if kind == "c" else rf_out_bin
        while True:
            last_ok = ensure_core(last_ok)
            ok_idle, ms, _, _, p = run_timed([exe])
            assert p.returncode == 0 and p.stdout.decode().strip() == rf_expected["stdout"]["base"].strip(), (kind, p.returncode, p.stdout[:80], p.stderr[:120])
            if ok_idle:
                last_ok = time.monotonic()
                if kind == "c": rf_tc.append(ms)
                else: rf_ta.append(ms)
                break
            if kind == "c": rf_dc += 1
            else: rf_da += 1
            time.sleep(0.05)
rf_run = {
    "clangO2": {**stats_of(rf_tc), "rssMb": peak_rss_mb([rf_c_o2]), "discarded": rf_dc},
    "amu": {**stats_of(rf_ta), "rssMb": peak_rss_mb([rf_out_bin]), "discarded": rf_da},
}
rf_run["amuOverC"] = round(rf_run["amu"]["p50Ms"] / rf_run["clangO2"]["p50Ms"], 3)
print(f"RF_RUN  : c={rf_run['clangO2']['p50Ms']:6.2f}ms({rf_run['clangO2']['rssMb']}MB)  amu={rf_run['amu']['p50Ms']:6.2f}ms({rf_run['amu']['rssMb']}MB)  /C={rf_run['amuOverC']}x", flush=True)

# 4. FULL-MANIFEST self-compile (5 runs)
mods = [l.strip() for l in (SRC / "seed/FULL-MANIFEST").read_text().splitlines() if l.strip() and not l.startswith("#")]
unity = WORK / "full-unity.kotoba"
unity.write_bytes(b"\n".join((SRC / m).read_bytes() for m in mods) + b"\n")
fm_out = WORK / "fm-out"
if MODE == "mac":
    root_bin = SRC / "seed/bootstrap/aarch64-macos/amu-full-root.macho"
    fm_cmd = ["/bin/sh", "-c", f'"{root_bin}" compile full-unity.kotoba --target aarch64-macos --output fm-out 3<.']
else:
    raw_amu = SRC / "bin/amu-linux-x86_64"
    fm_cmd = [str(raw_amu), "compile", str(unity), "--target", "x86_64-linux", "--output", str(fm_out), "--format", "host-entry"]
fm_env = {**BASE_ENV, "KEXE_ALLOW": "35,37,38,39", "KEXE_CAP_RESOURCES_35": str(WORK), "KEXE_STACK_BYTES": "8388608"} if MODE == "gad" else BASE_ENV
fm_ts = []
for _ in range(5):
    if fm_out.exists(): fm_out.unlink()
    ok_idle, ms, _, _, p = run_timed(fm_cmd, cwd=WORK, env=fm_env, timeout=300)
    assert p.returncode == 0, ("full-manifest", p.returncode, p.stderr[:300])
    fm_ts.append(ms)
fm_stats = {**stats_of(fm_ts), "outBytes": fm_out.stat().st_size, "outSha256": sha256_file(fm_out)}
print(f"FULL_MANIFEST: p50={fm_stats['p50Ms']:.2f}ms  bytes={fm_stats['outBytes']}", flush=True)

load_after = subprocess.check_output(["uptime"], text=True).strip()
res = {
    "schema": f"amu.preview5-{MODE}.v1",
    "meta": {
        "collectedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "host": platform.node(),
        "cpu": cpu_model,
        "mode": MODE,
        "pinning": f"taskset -c {PIN_CPU} nice -n 19 (sibling cpu{SIB_CPU} idle >= 95%)" if MODE == "gad" else "none",
        "usedCores": USED_CORES if MODE == "gad" else None,
        "clang": clang_ver,
        "python3": py_ver,
        "amuVersion": amu_ver,
        "amuSha256": amu_sha,
        "loadBefore": load_before,
        "loadAfter": load_after,
        "reps": REPS,
        "warmup": WARMUP,
        "command": " ".join(sys.argv),
    },
    "embench19": {"geomeanP50AmuOverC": gmean_p50, "geomeanMinAmuOverC": gmean_min, "kernels": emb_rows},
    "tools10mb": tools_rows,
    "refactorSuite": {"build": rf_build, "run": rf_run},
    "fullManifestSelfCompile": fm_stats,
}
OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
# Compact JSON (raw sample arrays on one line, well under 100 kB)
OUT_JSON.write_text(json.dumps(res, separators=(",", ":")) + "\n")
print(f"SAVED {OUT_JSON} ({OUT_JSON.stat().st_size} bytes)", flush=True)
shutil.rmtree(WORK, ignore_errors=True)
