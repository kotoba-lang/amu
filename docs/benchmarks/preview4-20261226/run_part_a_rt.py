import hashlib, json, os, platform, shutil, subprocess, sys, time
from pathlib import Path

D = Path("/private/tmp/amu-p4-af328")
SRC = D / "src"
P4_CC = D / "cli-p4/amu-full-root.macho"
P4_PK = D / "cli-p4/kotoba-packager-root.macho"
P3_CC = Path("/private/tmp/amu-p4-bench/preview3/amu-full-p3.macho")
P3_PK = Path("/private/tmp/amu-p4-bench/preview3/packager-p3.macho")
PROJECTS = SRC / "docs/benchmarks/real-projects-20261221/projects"
CLANG = "/usr/bin/clang"
RUSTC = "/opt/homebrew/bin/rustc"
WORK = D / "work-pa"
if WORK.exists(): shutil.rmtree(WORK)
WORK.mkdir(parents=True, mode=0o700)
REPS = 24
WARMUP = 2

sys.path.insert(0, str(SRC / "docs/benchmarks/preview4-20261226/vectors"))
import bench_vectors_p4 as bv
bv.BASE = D
bv.WORK = WORK
bv.P3_CC = P3_CC
bv.P3_PK = P3_PK
bv.P4_CC = P4_CC
bv.P4_PK = P4_PK
bv.PROJ = PROJECTS / "refactor-suite"
bv.REPS = REPS

def r3(x): return round(x, 3)
def q(s, p):
    i = (len(s) - 1) * p; lo = int(i); hi = min(lo + 1, len(s) - 1)
    return s[lo] + (s[hi] - s[lo]) * (i - lo)
def summarize(runs):
    ms = sorted(r["ms"] for r in runs)
    rss = sorted(r["max_rss"] for r in runs)
    return {
        "n": len(ms), "p50Ms": r3(q(ms, 0.5)), "p95Ms": r3(q(ms, 0.95)),
        "minMs": r3(ms[0]), "maxMs": r3(ms[-1]),
        "maxRssMiB": r3(q(rss, 0.5) / (1024 * 1024)),
        "ms": [r3(r["ms"]) for r in runs], "rssBytes": [r["max_rss"] for r in runs],
    }

meta = {
    "collectedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    "host": platform.node(),
    "platform": platform.platform(),
    "clang": subprocess.check_output([CLANG, "--version"], text=True).splitlines()[0],
    "rustc": subprocess.check_output([RUSTC, "--version"], text=True).strip(),
    "loadBefore": subprocess.check_output(["/usr/bin/uptime"], text=True).strip(),
    "p4Commit": "af3288f2f245b60d12da20bcd8aa7de50445d1fb",
    "p4CompilerSha256": hashlib.sha256(P4_CC.read_bytes()).hexdigest(),
    "p4PackagerSha256": hashlib.sha256(P4_PK.read_bytes()).hexdigest(),
    "p3Commit": "ce9bc4f08",
    "p3CompilerSha256": hashlib.sha256(P3_CC.read_bytes()).hexdigest(),
    "p3PackagerSha256": hashlib.sha256(P3_PK.read_bytes()).hexdigest(),
    "reps": REPS, "warmup": WARMUP,
}

out = {}

# 1. refactor-suite and syntax-conv (C, Rust, preview.3, af3288f2f)
for pname, kentry in [
    ("refactor_suite", "refactor_suite/entry.kotoba"),
    ("syntax_conv", "kotoba/compiler/refactor/syntax_conv.kotoba"),
]:
    pd = PROJECTS / pname.replace("_", "-")
    want = json.loads((pd / "expected.json").read_text())["stdout"]["base"].strip()
    cd = WORK / f"{pname}_c"; shutil.copytree(pd / "c", cd)
    cb = cd / f"{pname}-c"
    subprocess.run([CLANG, "-O2", *sorted(str(p) for p in cd.glob("*.c")), "-o", str(cb)], check=True)
    rd = WORK / f"{pname}_rs"; shutil.copytree(pd / "rust", rd)
    rb = rd / f"{pname}-rs"
    subprocess.run([RUSTC, "--edition=2021", "-O", str(rd / "src/main.rs"), "-o", str(rb)], check=True)
    p3b = bv.build_kotoba_multimodule(P3_CC, P3_PK, f"{pname}_p3", pd / "kotoba", kentry)
    p4b = bv.build_kotoba_multimodule(P4_CC, P4_PK, f"{pname}_p4", pd / "kotoba", kentry)
    grp = bv.bench_group(pname, {"clang_o2": cb, "rustc_o": rb, "preview3": p3b, "p4": p4b}, want)
    out[pname] = {k: summarize(v["runs"]) if (isinstance(v, dict) and "runs" in v) else v for k, v in grp.items() if k not in ("expected", "reps")}

# 2. primecount (C, Rust, preview.3, af3288f2f)
EM_DIR = SRC / "bench/embench/release-cli-suite"
RS_PRIMECOUNT = """use std::hint::black_box;
fn is_prime(n: i64) -> bool {
    if n < 2 { return false; }
    if n == 2 { return true; }
    if (n & 1) == 0 { return false; }
    let mut d: i64 = 3;
    while d * d <= n {
        let q = n / d;
        if q * d == n { return false; }
        d += 2;
    }
    true
}
fn main() {
    let limit = black_box(300_000i64);
    let mut cnt: i64 = 0;
    let mut checksum: u64 = 0;
    for n in 2..=limit {
        if is_prime(n) {
            checksum = checksum.wrapping_add(n as u64) ^ (cnt as u64).wrapping_mul(131);
            cnt += 1;
        }
    }
    let out = (cnt as u64).wrapping_mul(1_000_000_007).wrapping_add(checksum) as i64;
    println!("{out}");
}
"""
manifest = json.loads((EM_DIR / "manifest.json").read_text())
pc_want = next(k["expectedOutput"] for k in manifest["kernels"] if k["id"] == "primecount")
grp = bv.bench_group("primecount", {
    "clang_o2": bv.build_c("primecount_c", (EM_DIR / "primecount.c").read_text()),
    "rustc_o": bv.build_rs("primecount_rs", RS_PRIMECOUNT),
    "preview3": bv.build_kotoba(P3_CC, P3_PK, "primecount_p3", (EM_DIR / "primecount.kotoba").read_text()),
    "p4": bv.build_kotoba(P4_CC, P4_PK, "primecount_p4", (EM_DIR / "primecount.kotoba").read_text()),
}, pc_want)
out["primecount"] = {k: summarize(v["runs"]) if (isinstance(v, dict) and "runs" in v) else v for k, v in grp.items() if k not in ("expected", "reps")}

# 3. binary_heap_10k, sieve_10m, one_user_{heap,queue,stack}, scope_conj_outer_loop_300k
for name, want, ksrc, csrc, rssrc in [
    ("binary_heap_10k", "479874", bv.K_BINARY_HEAP_10K, bv.C_BINARY_HEAP_10K, bv.RS_BINARY_HEAP_10K),
    ("sieve_10m", "664579", bv.K_SIEVE_10M, bv.C_SIEVE_10M, bv.RS_SIEVE_10M),
    ("one_user_heap", "5506223971", bv.K_ONE_USER_HEAP, bv.C_ONE_USER_HEAP, bv.RS_ONE_USER_HEAP),
    ("one_user_queue", "7530113091", bv.K_ONE_USER_QUEUE, bv.C_ONE_USER_QUEUE, bv.RS_ONE_USER_QUEUE),
    ("one_user_stack", "510168411", bv.K_ONE_USER_STACK, bv.C_ONE_USER_STACK, bv.RS_ONE_USER_STACK),
]:
    grp = bv.bench_group(name, {
        "clang_o2": bv.build_c(f"{name}_c", csrc),
        "rustc_o": bv.build_rs(f"{name}_rs", rssrc),
        "preview3": bv.build_kotoba(P3_CC, P3_PK, f"{name}_p3", ksrc),
        "p4": bv.build_kotoba(P4_CC, P4_PK, f"{name}_p4", ksrc),
    }, want)
    out[name] = {k: summarize(v["runs"]) if (isinstance(v, dict) and "runs" in v) else v for k, v in grp.items() if k not in ("expected", "reps")}

grp = bv.bench_group("scope_conj_outer_loop_300k", {
    "preview3": bv.build_kotoba(P3_CC, P3_PK, "scope_outer_p3", bv.K_SCOPE_OUTER_300K),
    "p4": bv.build_kotoba(P4_CC, P4_PK, "scope_outer_p4", bv.K_SCOPE_OUTER_300K),
}, "300599999")
out["scope_conj_outer_loop_300k"] = {k: summarize(v["runs"]) if (isinstance(v, dict) and "runs" in v) else v for k, v in grp.items() if k not in ("expected", "reps")}

# 4. Small-program warm `amu run` (2nd run) + `amu check --no-cache` (24 reps)
CLI = D / "cli-p4/amu"
tdir = WORK / "tiny_cli"; tdir.mkdir(exist_ok=True)
tfile = tdir / "tiny.kotoba"
tfile.write_text("(ns tiny (:export [main]))\n(defn main [] :i64 42)\n")
thome = tdir / "home"; (thome / "Library/Caches").mkdir(parents=True, exist_ok=True); os.chmod(thome, 0o700)
env_cli = {"PATH": "/usr/bin:/bin", "HOME": str(thome), "LANG": "C"}
# Warm once
r0 = subprocess.run([str(CLI), "run", str(tfile)], cwd=str(D / "cli-p4"), env=env_cli, capture_output=True, text=True)
assert r0.returncode == 0 and r0.stdout.strip() == "42", (r0.returncode, r0.stdout, r0.stderr)
t_run_warm, t_chk_nc, t_chk_warm = [], [], []
for i in range(WARMUP + REPS):
    t0 = time.perf_counter()
    rr = subprocess.run([str(CLI), "run", str(tfile)], cwd=str(D / "cli-p4"), env=env_cli, capture_output=True, text=True)
    dt = (time.perf_counter() - t0) * 1000.0
    assert rr.returncode == 0 and rr.stdout.strip() == "42"
    if i >= WARMUP: t_run_warm.append(r3(dt))
    t0 = time.perf_counter()
    rc = subprocess.run([str(CLI), "check", str(tfile), "--no-cache"], cwd=str(D / "cli-p4"), env=env_cli, capture_output=True, text=True)
    dt = (time.perf_counter() - t0) * 1000.0
    assert rc.returncode == 0
    if i >= WARMUP: t_chk_nc.append(r3(dt))
    t0 = time.perf_counter()
    rw = subprocess.run([str(CLI), "check", str(tfile)], cwd=str(D / "cli-p4"), env=env_cli, capture_output=True, text=True)
    dt = (time.perf_counter() - t0) * 1000.0
    assert rw.returncode == 0
    if i >= WARMUP: t_chk_warm.append(r3(dt))

def st_ms(arr):
    s = sorted(arr)
    return {"n": len(s), "p50Ms": r3(q(s, 0.5)), "p95Ms": r3(q(s, 0.95)), "minMs": s[0], "maxMs": s[-1], "ms": arr}

cli_tiny = {"warmRun": st_ms(t_run_warm), "checkNoCache": st_ms(t_chk_nc), "checkWarm": st_ms(t_chk_warm)}
meta["loadAfter"] = subprocess.check_output(["/usr/bin/uptime"], text=True).strip()
dst = D / "out-build/vectors-af3288f2f-m4.json"
dst.write_text(json.dumps({"schema": "amu.preview4-partA-runtime.v1", "meta": meta, "programs": out, "cliTiny": cli_tiny}, separators=(",", ":")) + "\n")
print("SAVED PART_A_RT:", dst, dst.stat().st_size, "bytes", flush=True)
for k, v in out.items():
    print("SUMMARY", k, {m: f"{v[m]['p50Ms']}ms/{v[m]['maxRssMiB']}MiB" for m in v if isinstance(v[m], dict) and 'p50Ms' in v[m]}, flush=True)
print("SUMMARY cliTiny", {k: f"{v['p50Ms']}ms" for k, v in cli_tiny.items()}, flush=True)
