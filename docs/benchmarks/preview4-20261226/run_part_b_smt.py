"""SMT-sibling-idle-guarded Linux x86-64 Part B benchmark runner (KOTOBA-1064 / preview.4).
Follows coordinator rules (msg_4eb5bc55c9b4):
1. Look up sibling thread via /sys/devices/system/cpu/cpuN/topology/thread_siblings_list; pin ONLY to first thread.
2. Read sibling busy/idle time from /proc/stat directly before and after each run; count run only if sibling >= 95% idle.
   Repeat until 24 counted alternating rounds per kernel (5 counted runs per 10 MB tool). Track discarded counts separately.
3. Rotate to another core if current core fails to stay quiet for 5 minutes.
4. Run perf stat -x , -e cycles,instructions once per kernel for C and Amu.
"""
import json, math, os, platform, shutil, statistics, subprocess, sys, time
from pathlib import Path

D = Path(sys.argv[1])  # /tmp/amu-p4-smt
SRC = D / "src"
OUT = D / "out-partb-smt"
OUT.mkdir(parents=True, exist_ok=True)
WORK = D / "work-partb-smt"
if WORK.exists():
    shutil.rmtree(WORK)
WORK.mkdir(parents=True, exist_ok=True)

AMU = D / "amu-p4"
CLANG = "/usr/bin/clang"
EM_DIR = SRC / "bench/embench/release-cli-suite"
REPS = 24
TOOL_REPS = 5
WARMUP = 2
CORE_TIMEOUT_S = 300.0

def siblings_of(cpu):
    txt = Path(f"/sys/devices/system/cpu/cpu{cpu}/topology/thread_siblings_list").read_text().strip()
    xs = []
    for part in txt.split(","):
        if "-" in part:
            a, b = part.split("-")
            xs.extend(range(int(a), int(b) + 1))
        else:
            xs.append(int(part))
    return xs, txt

def read_cpu_stat(cpu):
    for ln in Path("/proc/stat").read_text().splitlines():
        if ln.startswith(f"cpu{cpu} "):
            vals = [int(x) for x in ln.split()[1:]]
            idle = vals[3] + vals[4]  # idle + iowait
            total = sum(vals)
            return idle, total
    raise RuntimeError(f"cpu{cpu} not in /proc/stat")

def pick_quiet_core(exclude=set()):
    # Sample all SMT pairs for 0.5s and pick the pair whose sibling is quietest (prefer >= 99% idle on both).
    pairs = []
    seen = set()
    for p in sorted(Path("/sys/devices/system/cpu").glob("cpu[0-9]*"), key=lambda x: int(x.name[3:])):
        c = int(p.name[3:])
        if c in seen:
            continue
        xs, txt = siblings_of(c)
        for x in xs:
            seen.add(x)
        if len(xs) >= 2 and xs[0] not in exclude:
            pairs.append((xs[0], xs[1], txt))
    s0 = {x: read_cpu_stat(x) for a, b, _ in pairs for x in (a, b)}
    time.sleep(0.5)
    s1 = {x: read_cpu_stat(x) for a, b, _ in pairs for x in (a, b)}
    best = None
    for a, b, txt in pairs:
        di_b = s1[b][0] - s0[b][0]; dt_b = s1[b][1] - s0[b][1]
        di_a = s1[a][0] - s0[a][0]; dt_a = s1[a][1] - s0[a][1]
        idle_b = (100.0 * di_b / dt_b) if dt_b > 0 else 100.0
        idle_a = (100.0 * di_a / dt_a) if dt_a > 0 else 100.0
        if idle_b >= 95.0:
            score = (idle_b + idle_a, a)
            if best is None or score > best[0]:
                best = (score, a, b, txt, round(idle_a, 1), round(idle_b, 1))
    if best is None:
        return None
    _, a, b, txt, ia, ib = best
    return a, b, txt, ia, ib

def run_guarded(cpu, sib, cmd, input_bytes=None, text=True, timeout=120):
    s0 = read_cpu_stat(sib)
    t0 = time.perf_counter()
    p = subprocess.run(["/usr/bin/taskset", "-c", str(cpu), "/usr/bin/nice", "-n", "19"] + cmd,
                       input=input_bytes, capture_output=True, text=text, timeout=timeout)
    ms = (time.perf_counter() - t0) * 1000.0
    s1 = read_cpu_stat(sib)
    di = s1[0] - s0[0]
    dt = s1[1] - s0[1]
    busy = dt - di
    if dt == 0:
        idle_pct = 100.0
    else:
        idle_pct = 100.0 * di / dt
    ok_idle = (idle_pct >= 95.0)
    return ok_idle, round(ms, 3), round(idle_pct, 2), dt, busy, p

def perf_once(cpu, exe):
    p = subprocess.run(["/usr/bin/taskset", "-c", str(cpu), "/usr/bin/nice", "-n", "19",
                        "perf", "stat", "-x", ",", "-e", "cycles,instructions", str(exe)],
                       capture_output=True, text=True, timeout=60)
    if p.returncode != 0:
        return None
    cyc = ins = None
    for ln in p.stderr.splitlines():
        ps = ln.split(",")
        if len(ps) >= 3 and ps[0].isdigit():
            val = int(ps[0])
            ev = ps[2]
            if ev.startswith("cycles"):
                cyc = val
            elif ev.startswith("instructions"):
                ins = val
    if cyc is None or ins is None:
        return None
    return {"cycles": cyc, "instructions": ins, "ipc": round(ins / cyc, 3) if cyc else None}

def compile_kotoba(src_path, out_path):
    if out_path.exists():
        out_path.unlink()
    r = subprocess.run(["/usr/bin/nice", "-n", "19", str(AMU), "compile", str(src_path), "-o", str(out_path)],
                       cwd=str(out_path.parent), capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, (src_path, r.stderr[:300])
    os.chmod(out_path, 0o755)

picked = pick_quiet_core()
assert picked is not None, "No quiet SMT core found on gad"
PIN_CPU, SIB_CPU, SIB_TXT, init_ia, init_ib = picked
print(f"SELECTED core {SIB_TXT}: pin=cpu{PIN_CPU} ({init_ia}% idle), sibling=cpu{SIB_CPU} ({init_ib}% idle)", flush=True)

load_before = subprocess.check_output(["/usr/bin/uptime"], text=True).strip()
clang_ver = subprocess.check_output([CLANG, "--version"], text=True).splitlines()[0]
py_ver = subprocess.check_output(["/usr/bin/python3", "--version"], text=True).strip()
cpu_model = next((l.split(":", 1)[1].strip() for l in Path("/proc/cpuinfo").read_text().splitlines() if l.startswith("model name")), "unknown")
amu_sha = __import__("hashlib").sha256(AMU.read_bytes()).hexdigest()

manifest = json.loads((EM_DIR / "manifest.json").read_text())
emb_rows = []
used_cores = []
excluded_cpus = set()
used_cores.append({"siblings": SIB_TXT, "pinCpu": PIN_CPU, "siblingCpu": SIB_CPU, "initIdleA": init_ia, "initIdleB": init_ib})

def ensure_core(last_ok_time):
    global PIN_CPU, SIB_CPU, SIB_TXT
    if time.monotonic() - last_ok_time < CORE_TIMEOUT_S:
        return last_ok_time
    excluded_cpus.add(PIN_CPU)
    np = pick_quiet_core(excluded_cpus)
    assert np is not None, "No quiet SMT core available within 5 minutes"
    PIN_CPU, SIB_CPU, SIB_TXT, ia, ib = np
    used_cores.append({"siblings": SIB_TXT, "pinCpu": PIN_CPU, "siblingCpu": SIB_CPU, "initIdleA": ia, "initIdleB": ib})
    print(f"ROTATED to core {SIB_TXT}: pin=cpu{PIN_CPU} ({ia}% idle), sibling=cpu{SIB_CPU} ({ib}% idle)", flush=True)
    return time.monotonic()

for k in manifest["kernels"]:
    kid = k["id"]
    want = k["expectedOutput"]
    cbin = WORK / f"{kid}_c"
    kbin = WORK / f"{kid}_amu"
    subprocess.run([CLANG, "-O2", str(EM_DIR / k["cFile"]), "-o", str(cbin)], check=True)
    compile_kotoba(EM_DIR / k["kotobaFile"], kbin)
    # Warmup (unguarded)
    for _ in range(WARMUP):
        p1 = subprocess.run(["/usr/bin/taskset", "-c", str(PIN_CPU), str(cbin)], capture_output=True, text=True, timeout=60)
        p2 = subprocess.run(["/usr/bin/taskset", "-c", str(PIN_CPU), str(kbin)], capture_output=True, text=True, timeout=60)
        assert p1.returncode == 0 and p1.stdout.strip() == want
        assert p2.returncode == 0 and p2.stdout.strip() == want
    tc, ta = [], []
    disc_c = disc_a = 0
    zero_dt_c = zero_dt_a = 0
    last_ok = time.monotonic()
    for i in range(REPS):
        order = ("c", "a") if i % 2 == 0 else ("a", "c")
        for kind in order:
            exe = cbin if kind == "c" else kbin
            while True:
                last_ok = ensure_core(last_ok)
                ok_idle, ms, ipct, dt, busy, p = run_guarded(PIN_CPU, SIB_CPU, [str(exe)])
                assert p.returncode == 0 and p.stdout.strip() == want, (kid, kind, p.returncode, p.stdout[:60], p.stderr[:120])
                if ok_idle:
                    last_ok = time.monotonic()
                    if kind == "c":
                        tc.append(ms)
                        if dt == 0: zero_dt_c += 1
                    else:
                        ta.append(ms)
                        if dt == 0: zero_dt_a += 1
                    break
                else:
                    if kind == "c": disc_c += 1
                    else: disc_a += 1
                    time.sleep(0.05)
    pc = perf_once(PIN_CPU, cbin)
    pa = perf_once(PIN_CPU, kbin)
    mc = round(statistics.median(tc), 3)
    ma = round(statistics.median(ta), 3)
    ratio = round(ma / mc, 3)
    emb_rows.append({
        "id": kid, "expected": want,
        "clangO2": {"p50Ms": mc, "minMs": min(tc), "maxMs": max(tc)},
        "amu": {"p50Ms": ma, "minMs": min(ta), "maxMs": max(ta)},
        "amuOverC": ratio,
        "discardedC": disc_c, "discardedAmu": disc_a,
        "zeroTickC": zero_dt_c, "zeroTickAmu": zero_dt_a,
        "perfC": pc, "perfAmu": pa,
        "cSamples": tc, "amuSamples": ta,
    })
    ipc_c = f"{pc['ipc']:.2f}" if pc else "n/a"
    ipc_a = f"{pa['ipc']:.2f}" if pa else "n/a"
    print(f"SMT EMB {kid:14s}: clang={mc:6.2f}ms(ipc={ipc_c})  amu={ma:6.2f}ms(ipc={ipc_a})  amu/c={ratio:.3f}x  disc=(C:{disc_c},A:{disc_a})", flush=True)

gmean = round(math.exp(sum(math.log(r["amuOverC"]) for r in emb_rows) / len(emb_rows)), 4)

# ---- 3 tools on 10 MB (5 counted runs each, sibling >= 95% idle) ----
td = WORK / "tools"
td.mkdir(exist_ok=True)
tally_lines = ["alpha\n", "beta\n", "gamma\n", "delta\n", "epsilon\n", "zeta\n", "eta\n", "theta\n"]
tally_data = ("".join(tally_lines) * (10_000_000 // sum(len(x) for x in tally_lines))).encode()
csv_chunk = "".join(f"k{i%100},{i*7%1000}.{i%100:02d},{i%50}\n" for i in range(1000))
csv_data = ("name,val,grp\n" + csv_chunk * (10_000_000 // len(csv_chunk))).encode()
top_chunk = "".join(f"word{i%100} item{(i*3)%100} tok{(i*7)%100}\n" for i in range(200))
top_data = (top_chunk * (10_000_000 // len(top_chunk))).encode()

# Reuse exact C and Python sources from repo run_part_b.py
src_pb = (D / "run_part_b_ref.py").read_text()
ns_pb = {}
exec(src_pb[src_pb.index("TALLY_C = "):src_pb.index("(td / \"tally.c\")")], ns_pb)
(td / "tally.c").write_text(ns_pb["TALLY_C"])
(td / "tally.py").write_text(ns_pb["TALLY_PY"])
(td / "csvsum.c").write_text(ns_pb["CSVSUM_C"])
(td / "csvsum.py").write_text(ns_pb["CSVSUM_PY"])
(td / "top.c").write_text(ns_pb["TOP_C"])
(td / "top.py").write_text(ns_pb["TOP_PY"])

tools_rows = {}
for tname, targs, tdata in [("tally", [], tally_data), ("csvsum", ["val"], csv_data), ("top", ["5"], top_data)]:
    cbin = td / f"{tname}_c"
    kbin = td / f"{tname}_amu"
    subprocess.run([CLANG, "-O2", str(td / f"{tname}.c"), "-o", str(cbin)], check=True)
    compile_kotoba(SRC / "examples/tools" / f"{tname}.kotoba", kbin)
    def run_t(cmd):
        ts = []; disc = 0; out = None; last_ok = time.monotonic()
        while len(ts) < TOOL_REPS:
            last_ok = ensure_core(last_ok)
            ok_idle, ms, ipct, dt, busy, p = run_guarded(PIN_CPU, SIB_CPU, cmd, input_bytes=tdata, text=False, timeout=120)
            out = (p.returncode, p.stdout.decode("utf-8", errors="replace").strip(), p.stderr.decode("utf-8", errors="replace").strip())
            if ok_idle:
                last_ok = time.monotonic()
                ts.append(ms)
            else:
                disc += 1
                time.sleep(0.05)
        return {"p50Ms": round(statistics.median(ts), 3), "minMs": min(ts), "maxMs": max(ts), "rc": out[0], "err": out[2][:80], "discarded": disc, "samples": ts}, out
    rc_st, rc_out = run_t([str(cbin)] + targs)
    rp_st, rp_out = run_t(["/usr/bin/python3", str(td / f"{tname}.py")] + targs)
    rk_st, rk_out = run_t([str(kbin)] + targs)
    eq_c = (rk_out[0] == 0 and rk_out[1] == rc_out[1])
    eq_py = (rk_out[0] == 0 and rk_out[1] == rp_out[1])
    tools_rows[tname] = {
        "bytes": len(tdata), "clangO2": rc_st, "python3": rp_st, "amu": rk_st,
        "amuMatchesC": eq_c, "amuMatchesPy": eq_py,
        "amuOverC": round(rk_st["p50Ms"] / rc_st["p50Ms"], 3) if rc_st["p50Ms"] else None,
        "amuOverPy": round(rk_st["p50Ms"] / rp_st["p50Ms"], 3) if rp_st["p50Ms"] else None,
    }
    print(f"SMT TOOL {tname:7s}: clang={rc_st['p50Ms']:6.1f}ms(d={rc_st['discarded']})  py={rp_st['p50Ms']:6.1f}ms(d={rp_st['discarded']})  amu={rk_st['p50Ms']:6.1f}ms(d={rk_st['discarded']})  eqC={eq_c} eqPy={eq_py} rc={rk_st['rc']}", flush=True)

load_after = subprocess.check_output(["/usr/bin/uptime"], text=True).strip()
tot_disc_c = sum(r["discardedC"] for r in emb_rows)
tot_disc_a = sum(r["discardedAmu"] for r in emb_rows)
res = {
    "schema": "amu.preview4-gad-partB-smt.v1",
    "meta": {
        "collectedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "host": platform.node(),
        "cpu": cpu_model,
        "pinning": f"taskset -c {PIN_CPU} nice -n 19 (sibling cpu{SIB_CPU} idle >= 95% via /proc/stat)",
        "usedCores": used_cores,
        "clang": clang_ver,
        "python3": py_ver,
        "amuCommit": "ac1958415 (codegen identical to af3288f2f; TOK cap bump only)",
        "amuSha256": amu_sha,
        "loadBefore": load_before,
        "loadAfter": load_after,
        "repsEmbench": REPS,
        "toolReps": TOOL_REPS,
        "warmup": WARMUP,
        "totalDiscardedEmbenchC": tot_disc_c,
        "totalDiscardedEmbenchAmu": tot_disc_a,
    },
    "embench19": {"geomeanAmuOverC": gmean, "kernels": emb_rows},
    "tools10mb": tools_rows,
}
dst = OUT / "gad-partB-af3288f2f.json"
dst.write_text(json.dumps(res, separators=(",", ":")) + "\n")
print(f"SAVED SMT PART B: {dst} {dst.stat().st_size} bytes geomean={gmean}x discTotal=(C:{tot_disc_c},A:{tot_disc_a})", flush=True)
