#!/usr/bin/env python3
"""Cross-platform KOTOBA-1064 incremental, fresh-build, and runtime benchmark.

Measures Amu vs Clang vs Rust across the 33 build conditions of
docs/benchmarks/real-projects-20261221/projects/{syntax-conv,refactor-suite,ksl-manifest}:
  - dev-fresh:     clean, noop, leaf, caller vs clang -O0 (unity) & rustc -C opt-level=0
  - release-fresh: clean, leaf, caller       vs clang -O2 (unity) & rustc -C opt-level=2
  - incremental:   clean, noop, leaf, caller vs split clang -O0 -c + link & cargo build --offline
Plus:
  - runtime:       warm runtime (amu, clang -O2, rustc -O2 + -O0 refs), peak RSS, binary size
  - incr-audit:    per-module tc/reused verification across all 3 projects, 61-module chain (p61),
                   and a 5-module diamond with an independent unrelated branch (body, sig+caller, export-add).

Zero shell scripts, zero .mjs scripts, zero external dependencies.
Uses 6 balanced permutations (rounds divisible by 6, >= 24 rounds).
"""

import argparse
import hashlib
import json
import math
import os
import pathlib
import platform
import re
import shutil
import socket
import subprocess
import sys
import time

PERMS = (
    ("amu", "c", "rs"),
    ("rs", "c", "amu"),
    ("c", "amu", "rs"),
    ("c", "rs", "amu"),
    ("rs", "amu", "c"),
    ("amu", "rs", "c"),
)

PROJECTS = (
    {
        "name": "syntax-conv",
        "modules": 2,
        "topology": "chain",
        "kotoba_entry": "kotoba/kotoba/compiler/refactor/syntax_conv.kotoba",
        "c_sources": ("c/cst.c", "c/syntax_conv.c"),
        "c_leaf": "c/cst.c",
        "c_caller": "c/syntax_conv.c",
        "rust_bin": "syntax-conv",
        "rust_main": "rust/src/main.rs",
    },
    {
        "name": "refactor-suite",
        "modules": 4,
        "topology": "diamond",
        "kotoba_entry": "kotoba/refactor_suite/entry.kotoba",
        "c_sources": ("c/cst.c", "c/syntax_conv.c", "c/test_conv.c", "c/entry.c"),
        "c_leaf": "c/cst.c",
        "c_caller": "c/test_conv.c",
        "rust_bin": "refactor-suite",
        "rust_main": "rust/src/main.rs",
    },
    {
        "name": "ksl-manifest",
        "modules": 5,
        "topology": "fan-in",
        "kotoba_entry": "kotoba/ksl_bench/entry.kotoba",
        "c_sources": ("c/sha256.c", "c/posix_path.c", "c/source_path.c", "c/ksl_lock.c", "c/entry.c"),
        "c_leaf": "c/sha256.c",
        "c_caller": "c/ksl_lock.c",
        "rust_bin": "ksl-manifest",
        "rust_main": "rust/src/main.rs",
    },
)

CACHE_RE = re.compile(r"cache=([a-z-]+)(?:\s+reason=([a-z-]+))?(?:\s+key=([0-9a-f]+))?")
TC_RU_RE = re.compile(r"\btc=(\d+)\s+reused=(\d+)")


def sha256_file(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def percentile(sorted_vals, q: float) -> float:
    if not sorted_vals:
        return 0.0
    if q == 0.5 and len(sorted_vals) % 2 == 0:
        n = len(sorted_vals)
        return (sorted_vals[n // 2 - 1] + sorted_vals[n // 2]) / 2.0
    idx = min(len(sorted_vals) - 1, max(0, math.ceil(len(sorted_vals) * q) - 1))
    return sorted_vals[idx]


def summarize_ms(vals):
    s = sorted(vals)
    return {
        "n": len(s),
        "minMs": round(s[0], 3) if s else 0.0,
        "p50Ms": round(percentile(s, 0.5), 3),
        "p95Ms": round(percentile(s, 0.95), 3),
        "maxMs": round(s[-1], 3) if s else 0.0,
    }


def load_avg():
    try:
        return [round(x, 3) for x in os.getloadavg()]
    except OSError:
        return [0.0, 0.0, 0.0]


def sample_cpu_busy(window_s: float = 0.5, cpu_idx=None):
    if platform.system() == "Linux":
        def read_stat():
            target = f"cpu{cpu_idx} " if cpu_idx is not None else "cpu "
            for line in pathlib.Path("/proc/stat").read_text().splitlines():
                if line.startswith(target):
                    nums = [int(x) for x in line.split()[1:]]
                    idle = nums[3] + (nums[4] if len(nums) > 4 else 0)
                    return idle, sum(nums)
            return 0, 1
        i1, t1 = read_stat()
        time.sleep(window_s)
        i2, t2 = read_stat()
        if t2 <= t1:
            return None
        return round(1.0 - (i2 - i1) / (t2 - t1), 4)
    # macOS: parse top -l 2 -n 0 -s 1
    try:
        r = subprocess.run(["top", "-l", "2", "-n", "0", "-s", "1"], capture_output=True, text=True, timeout=10)
        lines = [ln for ln in r.stdout.splitlines() if "CPU usage:" in ln]
        if lines:
            m = re.search(r"([0-9.]+)% idle", lines[-1])
            if m:
                return round(1.0 - float(m.group(1)) / 100.0, 4)
    except Exception:
        pass
    return None


def cmd_output(cmd):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
        return r.stdout.strip()
    except Exception as e:
        return f"ERR: {e}"


def maybe_pin(cmd, pin_core):
    if pin_core is not None and platform.system() == "Linux":
        return ["taskset", "-c", str(pin_core)] + list(cmd)
    return list(cmd)


def run_cmd(cmd, cwd, env=None, timeout=120, pin_core=None):
    full = maybe_pin(cmd, pin_core)
    t0 = time.perf_counter_ns()
    r = subprocess.run(full, cwd=str(cwd), env=env, capture_output=True, text=True, timeout=timeout)
    ns = time.perf_counter_ns() - t0
    return ns, r.returncode, r.stdout, r.stderr


def rss_measure(cmd, cwd, env=None, pin_core=None):
    is_mac = platform.system() == "Darwin"
    time_cmd = ["/usr/bin/time", "-l"] if is_mac else ["/usr/bin/time", "-f", "MAXRSS_KB=%M"]
    full = time_cmd + maybe_pin(cmd, pin_core)
    t0 = time.perf_counter_ns()
    r = subprocess.run(full, cwd=str(cwd), env=env, capture_output=True, text=True, timeout=120)
    ms = (time.perf_counter_ns() - t0) / 1e6
    if r.returncode != 0:
        raise RuntimeError(f"rss probe failed ({r.returncode}): {full}\n{r.stderr}")
    max_rss = 0
    if is_mac:
        m = re.search(r"(\d+)\s+maximum resident set size", r.stderr)
        if m:
            max_rss = int(m.group(1))
    else:
        m = re.search(r"MAXRSS_KB=(\d+)", r.stderr)
        if m:
            max_rss = int(m.group(1)) * 1024
    return round(ms, 3), max_rss


def verify_bin(bin_path: pathlib.Path, expected: dict, variant: str):
    ns, rc, out, err = run_cmd([str(bin_path)], bin_path.parent, timeout=15)
    if rc != expected["exit"] or err != "" or out != expected["stdout"][variant]:
        raise AssertionError(
            f"binary mismatch {bin_path} ({variant}): rc={rc} err={err!r} out={out!r} want={expected['stdout'][variant]!r}"
        )
    return sha256_text(out)


def edit_key(lang: str) -> str:
    return {"amu": "kotoba", "c": "c", "rs": "rust"}[lang]


def apply_edit(wd: pathlib.Path, edit_spec: dict, lang: str):
    spec = edit_spec["replacements"][edit_key(lang)]
    fp = wd / spec["file"]
    txt = fp.read_text(encoding="utf-8")
    parts = txt.split(spec["find"])
    if len(parts) != 2:
        raise AssertionError(f"edit target in {spec['file']} matched {len(parts)-1} times")
    fp.write_text(parts[0] + spec["replace"] + parts[1], encoding="utf-8")


def parse_amu_stats(stdout: str):
    cm = CACHE_RE.search(stdout)
    tm = TC_RU_RE.search(stdout)
    return (
        cm.group(1) if cm else None,
        cm.group(2) if cm else None,
        int(tm.group(1)) if tm else None,
        int(tm.group(2)) if tm else None,
    )


def dir_size(d: pathlib.Path) -> int:
    if not d.exists():
        return 0
    return sum(p.stat().st_size for p in d.rglob("*") if p.is_file())


def make_clean_dir(p: pathlib.Path, mode=0o700):
    if p.exists():
        shutil.rmtree(p)
    p.mkdir(parents=True, mode=mode)
    os.chmod(p, mode)


def build_env_info(args, amu_path: pathlib.Path, rustc: pathlib.Path, cargo: pathlib.Path, clang: str):
    sys_name = platform.system()
    info = {
        "schema": "amu.kotoba-1064-bench-env.v1",
        "collectedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "commit": args.commit,
        "host": {
            "hostname": socket.gethostname(),
            "system": sys_name,
            "machine": platform.machine(),
            "release": platform.release(),
            "cpu": cmd_output(["sysctl", "-n", "machdep.cpu.brand_string"]) if sys_name == "Darwin"
                   else cmd_output(["bash", "-c", "lscpu | awk -F: '/Model name/{print $2; exit}' | sed 's/^ *//'"]),
            "osVersion": cmd_output(["sw_vers", "-productVersion"]) if sys_name == "Darwin"
                         else cmd_output(["bash", "-c", ". /etc/os-release && echo $PRETTY_NAME"]),
            "logicalCpus": os.cpu_count(),
            "loadAvgStart": load_avg(),
            "pinCore": args.pin_core,
            "python": platform.python_version(),
        },
        "amu": {
            "path": str(amu_path),
            "version": cmd_output([str(amu_path), "--version"]),
            "sha256": sha256_file(amu_path),
        },
        "clang": {
            "path": clang,
            "version": cmd_output([clang, "--version"]).splitlines()[0],
            "sha256": sha256_file(pathlib.Path(clang)),
        },
        "rust": {
            "rustcPath": str(rustc),
            "rustcVersion": cmd_output([str(rustc), "--version"]),
            "rustcSha256": sha256_file(rustc),
            "cargoPath": str(cargo),
            "cargoVersion": cmd_output([str(cargo), "--version"]),
        },
        "reps": args.reps,
        "permutations": ["".join(p) for p in PERMS],
        "harnessSha256": sha256_file(pathlib.Path(__file__).resolve()),
    }
    if sys_name == "Darwin":
        d = amu_path.parent
        for k, fn in (("fullRootSha256", "amu-full-root.macho"), ("packagerRootSha256", "kotoba-packager-root.macho")):
            fp = d / fn
            if fp.exists():
                info["amu"][k] = sha256_file(fp)
    return info


def split_c_build(clang, proj, wd: pathlib.Path, out_bin: pathlib.Path, opt: str, dirty, pin_core):
    obj_dir = wd / "c-obj"
    obj_dir.mkdir(exist_ok=True)
    t0 = time.perf_counter_ns()
    objs = []
    compiled = 0
    for src in proj["c_sources"]:
        obj = obj_dir / (pathlib.Path(src).stem + ".o")
        objs.append(str(obj))
        if dirty is None or not obj.exists() or src in dirty:
            _, rc, _, err = run_cmd([clang, "-std=c17", f"-O{opt}", "-c", src, "-o", str(obj)], wd, pin_core=pin_core)
            if rc != 0:
                return time.perf_counter_ns() - t0, rc, err, compiled, False
            compiled += 1
    linked = compiled > 0 or not out_bin.exists()
    if linked:
        _, rc, _, err = run_cmd([clang, f"-O{opt}"] + objs + ["-o", str(out_bin)], wd, pin_core=pin_core)
        if rc != 0:
            return time.perf_counter_ns() - t0, rc, err, compiled, False
    return time.perf_counter_ns() - t0, 0, "", compiled, linked


def summarize_layer(rows, rss_map, scenarios):
    out = {}
    for sc in scenarios:
        by_lang = {}
        for lang in ("amu", "c", "rs"):
            ok = [r for r in rows if r["sc"] == sc and r["lang"] == lang and r["ok"]]
            ms = [r["ms"] for r in ok]
            st = summarize_ms(ms)
            st["outputBytes"] = ok[-1]["bytes"] if ok else None
            st["maxRssBytes"] = rss_map.get((sc, lang))
            if lang == "amu":
                st["cacheStatuses"] = sorted({r.get("cache") for r in ok if r.get("cache")})
                tcs = sorted({r.get("tc") for r in ok if r.get("tc") is not None})
                rus = sorted({r.get("ru") for r in ok if r.get("ru") is not None})
                if tcs or rus:
                    st["tcValues"] = tcs
                    st["ruValues"] = rus
            by_lang[lang] = st
        c50 = by_lang["c"]["p50Ms"]
        c95 = by_lang["c"]["p95Ms"]
        for lang in ("amu", "c", "rs"):
            by_lang[lang]["ratioToCP50"] = round(by_lang[lang]["p50Ms"] / c50, 3) if c50 > 0 else None
            by_lang[lang]["ratioToCP95"] = round(by_lang[lang]["p95Ms"] / c95, 3) if c95 > 0 else None
        out[sc] = by_lang
    return out


def run_fresh_layer(proj, layer_name, opt, scenarios, args, amu, rustc, clang, r_env, work_root):
    proj_dir = pathlib.Path(args.projects) / proj["name"]
    expected = json.loads((proj_dir / "expected.json").read_text())
    leaf_edit = json.loads((proj_dir / "edits/leaf.json").read_text())
    caller_edit = json.loads((proj_dir / "edits/caller.json").read_text())
    pin = args.pin_core

    def compile_one(lang, wd, out_bin):
        if lang == "amu":
            return run_cmd([str(amu), "compile", proj["kotoba_entry"], "--source-path", "kotoba", "-o", str(out_bin), "--no-cache"], wd, pin_core=pin)
        if lang == "c":
            return run_cmd([clang, "-std=c17", f"-O{opt}"] + list(proj["c_sources"]) + ["-o", str(out_bin)], wd, pin_core=pin)
        return run_cmd([str(rustc), "--edition=2021", "-C", f"opt-level={opt}", proj["rust_main"], "-o", str(out_bin)], wd, env=r_env, pin_core=pin)

    # Warmup
    wd = work_root / f"warm-{proj['name']}-{layer_name}"
    make_clean_dir(wd)
    shutil.copytree(proj_dir, wd, dirs_exist_ok=True)
    for lang in ("amu", "c", "rs"):
        b = wd / f"w-{lang}"
        _, rc, _, err = compile_one(lang, wd, b)
        if rc != 0:
            raise RuntimeError(f"warmup {proj['name']} {layer_name} {lang} rc={rc}: {err}")
        verify_bin(b, expected, "base")

    # RSS probes (3 reps each)
    rss_map = {}
    for lang in ("amu", "c", "rs"):
        vals = []
        for k in range(3):
            b = wd / f"rss-{lang}-{k}"
            if lang == "amu":
                _, rss = rss_measure([str(amu), "compile", proj["kotoba_entry"], "--source-path", "kotoba", "-o", str(b), "--no-cache"], wd, pin_core=pin)
            elif lang == "c":
                _, rss = rss_measure([clang, "-std=c17", f"-O{opt}"] + list(proj["c_sources"]) + ["-o", str(b)], wd, pin_core=pin)
            else:
                _, rss = rss_measure([str(rustc), "--edition=2021", "-C", f"opt-level={opt}", proj["rust_main"], "-o", str(b)], wd, env=r_env, pin_core=pin)
            vals.append(rss)
        med = int(percentile(sorted(vals), 0.5))
        for sc in scenarios:
            rss_map[(sc, lang)] = med
    shutil.rmtree(wd)

    load_start = load_avg()
    cpu_start = sample_cpu_busy(0.6, pin)
    rows = []
    for rnd in range(args.reps):
        perm = PERMS[rnd % 6]
        for sc in scenarios:
            wd = work_root / f"{proj['name']}-{layer_name}-{sc}-r{rnd}"
            make_clean_dir(wd)
            shutil.copytree(proj_dir, wd, dirs_exist_ok=True)
            variant = sc if sc in ("leaf", "caller") else "base"
            if sc != "clean":
                for lang in perm:
                    pb = wd / f"p-{lang}"
                    _, rc, _, err = compile_one(lang, wd, pb)
                    if rc != 0:
                        raise RuntimeError(f"prep {proj['name']} {layer_name} {sc} {lang}: {err}")
                    pb.unlink()
                if sc == "leaf":
                    for lang in perm:
                        apply_edit(wd, leaf_edit, lang)
                elif sc == "caller":
                    for lang in perm:
                        apply_edit(wd, caller_edit, lang)
            for lang in perm:
                b = wd / f"o-{lang}"
                ns, rc, out, err = compile_one(lang, wd, b)
                if rc != 0:
                    rows.append({"sc": sc, "lang": lang, "ok": False, "ms": round(ns / 1e6, 3), "err": err[:200]})
                    continue
                verify_bin(b, expected, variant)
                rows.append({"sc": sc, "lang": lang, "ok": True, "ms": round(ns / 1e6, 3), "bytes": b.stat().st_size})
            shutil.rmtree(wd)
    load_end = load_avg()
    cpu_end = sample_cpu_busy(0.6, pin)
    summary = summarize_layer(rows, rss_map, scenarios)
    # Compact raw samples per (sc, lang) to stay well under 100 KB
    samples = {}
    for sc in scenarios:
        samples[sc] = {}
        for lang in ("amu", "c", "rs"):
            samples[sc][lang] = [r["ms"] for r in rows if r["sc"] == sc and r["lang"] == lang and r["ok"]]
    return {
        "layer": layer_name,
        "loadStart": load_start,
        "loadEnd": load_end,
        "cpuBusyStart": cpu_start,
        "cpuBusyEnd": cpu_end,
        "summary": summary,
        "samplesMs": samples,
    }


def run_incremental_layer(proj, args, amu, cargo, clang, r_env, work_root):
    proj_dir = pathlib.Path(args.projects) / proj["name"]
    expected = json.loads((proj_dir / "expected.json").read_text())
    leaf_edit = json.loads((proj_dir / "edits/leaf.json").read_text())
    caller_edit = json.loads((proj_dir / "edits/caller.json").read_text())
    scenarios = ("clean", "noop", "leaf", "caller")
    pin = args.pin_core

    # Warmup & check cache files
    wd = work_root / f"warm-inc-{proj['name']}"
    make_clean_dir(wd)
    shutil.copytree(proj_dir, wd, dirs_exist_ok=True)
    cache_dir = wd / "kpc-cache"
    make_clean_dir(cache_dir)
    _, rc, err, _, _ = split_c_build(clang, proj, wd, wd / "out-c", "0", None, pin)
    assert rc == 0, err
    _, rc, _, err = run_cmd([str(cargo), "build", "--offline"], wd / "rust", env=dict(r_env, CARGO_TARGET_DIR=str(wd / "rust" / "target")), pin_core=pin)
    assert rc == 0, err
    _, rc, out1, err1 = run_cmd([str(amu), "compile", proj["kotoba_entry"], "--source-path", "kotoba", "-o", str(wd / "out-a1"), "--cache-dir", str(cache_dir), "--cache-stats"], wd, pin_core=pin)
    assert rc == 0, err1
    cache_bytes = dir_size(cache_dir)
    kmod_count = len(list(cache_dir.rglob("*.kmod")))
    kpc_count = len(list(cache_dir.rglob("*.kpc")))
    _, rc, out2, err2 = run_cmd([str(amu), "compile", proj["kotoba_entry"], "--source-path", "kotoba", "-o", str(wd / "out-a2"), "--cache-dir", str(cache_dir), "--cache-stats"], wd, pin_core=pin)
    assert rc == 0, err2
    assert sha256_file(wd / "out-a1") == sha256_file(wd / "out-a2"), "warm hit binary differs from clean binary"

    # RSS probes
    rss_map = {}
    a_clean_rss, a_hit_rss, r_rss, c_rss = [], [], [], []
    for k in range(3):
        rwd = work_root / f"rss-inc-{proj['name']}-{k}"
        make_clean_dir(rwd)
        shutil.copytree(proj_dir, rwd, dirs_exist_ok=True)
        rcache = rwd / "kpc-cache"
        make_clean_dir(rcache)
        _, v1 = rss_measure([str(amu), "compile", proj["kotoba_entry"], "--source-path", "kotoba", "-o", str(rwd / "a1"), "--cache-dir", str(rcache), "--cache-stats"], rwd, pin_core=pin)
        _, v2 = rss_measure([str(amu), "compile", proj["kotoba_entry"], "--source-path", "kotoba", "-o", str(rwd / "a2"), "--cache-dir", str(rcache), "--cache-stats"], rwd, pin_core=pin)
        _, v3 = rss_measure([str(cargo), "build", "--offline"], rwd / "rust", env=dict(r_env, CARGO_TARGET_DIR=str(rwd / "rust" / "target")), pin_core=pin)
        _, v4 = rss_measure([clang, "-std=c17", "-O0", "-c", proj["c_leaf"], "-o", str(rwd / "leaf.o")], rwd, pin_core=pin)
        a_clean_rss.append(v1)
        a_hit_rss.append(v2)
        r_rss.append(v3)
        c_rss.append(v4)
        shutil.rmtree(rwd)
    for sc in scenarios:
        rss_map[(sc, "amu")] = int(percentile(sorted(a_hit_rss if sc == "noop" else a_clean_rss), 0.5))
        rss_map[(sc, "rs")] = int(percentile(sorted(r_rss), 0.5))
        rss_map[(sc, "c")] = int(percentile(sorted(c_rss), 0.5))
    shutil.rmtree(wd)

    load_start = load_avg()
    cpu_start = sample_cpu_busy(0.6, pin)
    rows = []
    for rnd in range(args.reps):
        perm = PERMS[rnd % 6]
        wd = work_root / f"{proj['name']}-inc-r{rnd}"
        make_clean_dir(wd)
        shutil.copytree(proj_dir, wd, dirs_exist_ok=True)
        cache_dir = wd / "kpc-cache"
        make_clean_dir(cache_dir)
        amu_bin = wd / "out-amu"
        c_bin = wd / "out-c"
        rs_dir = wd / "rust"
        rs_bin = rs_dir / "target" / "debug" / proj["rust_bin"]
        rs_env = dict(r_env, CARGO_TARGET_DIR=str(rs_dir / "target"))

        def step(sc, variant, lang, dirty_c):
            if lang == "amu":
                if sc != "clean" and amu_bin.exists():
                    amu_bin.unlink()
                ns, rc, out, err = run_cmd([str(amu), "compile", proj["kotoba_entry"], "--source-path", "kotoba", "-o", str(amu_bin), "--cache-dir", str(cache_dir), "--cache-stats"], wd, pin_core=pin)
                st, reason, tc, ru = parse_amu_stats(out)
                if rc != 0:
                    rows.append({"sc": sc, "lang": lang, "ok": False, "ms": round(ns / 1e6, 3), "err": err[:200]})
                    return
                verify_bin(amu_bin, expected, variant)
                rows.append({"sc": sc, "lang": lang, "ok": True, "ms": round(ns / 1e6, 3), "bytes": amu_bin.stat().st_size, "cache": st, "reason": reason, "tc": tc, "ru": ru})
            elif lang == "c":
                ns, rc, err, units, linked = split_c_build(clang, proj, wd, c_bin, "0", dirty_c, pin)
                if rc != 0:
                    rows.append({"sc": sc, "lang": lang, "ok": False, "ms": round(ns / 1e6, 3), "err": err[:200]})
                    return
                verify_bin(c_bin, expected, variant)
                rows.append({"sc": sc, "lang": lang, "ok": True, "ms": round(ns / 1e6, 3), "bytes": c_bin.stat().st_size, "units": units, "linked": linked})
            else:
                ns, rc, out, err = run_cmd([str(cargo), "build", "--offline"], rs_dir, env=rs_env, pin_core=pin)
                if rc != 0:
                    rows.append({"sc": sc, "lang": lang, "ok": False, "ms": round(ns / 1e6, 3), "err": err[:200]})
                    return
                verify_bin(rs_bin, expected, variant)
                rows.append({"sc": sc, "lang": lang, "ok": True, "ms": round(ns / 1e6, 3), "bytes": rs_bin.stat().st_size})

        for lang in perm:
            step("clean", "base", lang, None)
        for lang in perm:
            step("noop", "base", lang, set())
        backups = {}
        for lang in perm:
            fp = wd / leaf_edit["replacements"][edit_key(lang)]["file"]
            backups[lang] = (fp, fp.read_text(encoding="utf-8"))
            apply_edit(wd, leaf_edit, lang)
        for lang in perm:
            step("leaf", "leaf", lang, {proj["c_leaf"]})
        for fp, orig in backups.values():
            fp.write_text(orig, encoding="utf-8")
        _, rc, err, _, _ = split_c_build(clang, proj, wd, c_bin, "0", {proj["c_leaf"]}, pin)
        assert rc == 0, err
        _, rc, _, err = run_cmd([str(cargo), "build", "--offline"], rs_dir, env=rs_env, pin_core=pin)
        assert rc == 0, err
        for lang in perm:
            apply_edit(wd, caller_edit, lang)
        for lang in perm:
            step("caller", "caller", lang, {proj["c_caller"]})
        shutil.rmtree(wd)

    load_end = load_avg()
    cpu_end = sample_cpu_busy(0.6, pin)
    summary = summarize_layer(rows, rss_map, scenarios)
    samples = {}
    for sc in scenarios:
        samples[sc] = {}
        for lang in ("amu", "c", "rs"):
            samples[sc][lang] = [r["ms"] for r in rows if r["sc"] == sc and r["lang"] == lang and r["ok"]]
    return {
        "layer": "incremental",
        "cacheBytesClean": cache_bytes,
        "kmodCountClean": kmod_count,
        "kpcCountClean": kpc_count,
        "warmupCleanStats": out1.strip(),
        "warmupNoopStats": out2.strip(),
        "loadStart": load_start,
        "loadEnd": load_end,
        "cpuBusyStart": cpu_start,
        "cpuBusyEnd": cpu_end,
        "summary": summary,
        "samplesMs": samples,
    }


def run_runtime_layer(proj, args, amu, rustc, clang, r_env, work_root):
    proj_dir = pathlib.Path(args.projects) / proj["name"]
    expected = json.loads((proj_dir / "expected.json").read_text())
    pin = args.pin_core
    wd = work_root / f"rt-{proj['name']}"
    make_clean_dir(wd)
    shutil.copytree(proj_dir, wd, dirs_exist_ok=True)
    bins = {
        "amu": wd / "b-amu",
        "c": wd / "b-c-o2",
        "rs": wd / "b-rs-o2",
        "cO0": wd / "b-c-o0",
        "rsO0": wd / "b-rs-o0",
    }
    for key, cmd, env in (
        ("amu", [str(amu), "compile", proj["kotoba_entry"], "--source-path", "kotoba", "-o", str(bins["amu"]), "--no-cache"], None),
        ("c", [clang, "-std=c17", "-O2"] + list(proj["c_sources"]) + ["-o", str(bins["c"])], None),
        ("rs", [str(rustc), "--edition=2021", "-C", "opt-level=2", proj["rust_main"], "-o", str(bins["rs"])], r_env),
        ("cO0", [clang, "-std=c17", "-O0"] + list(proj["c_sources"]) + ["-o", str(bins["cO0"])], None),
        ("rsO0", [str(rustc), "--edition=2021", "-C", "opt-level=0", proj["rust_main"], "-o", str(bins["rsO0"])], r_env),
    ):
        _, rc, _, err = run_cmd(cmd, wd, env=env, pin_core=pin)
        if rc != 0:
            raise RuntimeError(f"rt build {proj['name']} {key} rc={rc}: {err}")

    sizes, hashes, rss = {}, {}, {}
    for k, b in bins.items():
        sizes[k] = b.stat().st_size
        hashes[k] = sha256_file(b)
        verify_bin(b, expected, "base")
        _, r = rss_measure([str(b)], wd, pin_core=pin)
        rss[k] = r

    load_start = load_avg()
    cpu_start = sample_cpu_busy(0.6, pin)
    times = {"amu": [], "c": [], "rs": [], "cO0": [], "rsO0": []}
    for rnd in range(args.reps):
        for lang in PERMS[rnd % 6]:
            ns, rc, out, err = run_cmd([str(bins[lang])], wd, timeout=30, pin_core=pin)
            if rc != 0 or out != expected["stdout"]["base"]:
                raise AssertionError(f"rt exec {proj['name']} {lang}: rc={rc} err={err}")
            times[lang].append(round(ns / 1e6, 3))
    for k in ("cO0", "rsO0"):
        for _ in range(12):
            ns, rc, out, err = run_cmd([str(bins[k])], wd, timeout=30, pin_core=pin)
            assert rc == 0 and out == expected["stdout"]["base"]
            times[k].append(round(ns / 1e6, 3))
    load_end = load_avg()
    cpu_end = sample_cpu_busy(0.6, pin)
    shutil.rmtree(wd)

    summary = {}
    for k in ("amu", "c", "rs", "cO0", "rsO0"):
        st = summarize_ms(times[k])
        st["outputBytes"] = sizes[k]
        st["maxRssBytes"] = rss[k]
        st["binarySha256"] = hashes[k]
        summary[k] = st
    c50 = summary["c"]["p50Ms"]
    c95 = summary["c"]["p95Ms"]
    for k in ("amu", "c", "rs", "cO0", "rsO0"):
        summary[k]["ratioToCP50"] = round(summary[k]["p50Ms"] / c50, 3) if c50 > 0 else None
        summary[k]["ratioToCP95"] = round(summary[k]["p95Ms"] / c95, 3) if c95 > 0 else None
    return {
        "loadStart": load_start,
        "loadEnd": load_end,
        "cpuBusyStart": cpu_start,
        "cpuBusyEnd": cpu_end,
        "summary": summary,
        "samplesMs": times,
    }


def run_incr_audit(args, amu, work_root):
    pin = args.pin_core
    results = {}

    # 1. 61-module chain (p61)
    wd = work_root / "audit-p61"
    make_clean_dir(wd)
    p = wd / "proj"
    c = wd / "cache"
    make_clean_dir(p)
    make_clean_dir(c)
    for i in range(60):
        if i == 0:
            body = "(ns m00 (:export [f00]))\n(defn f00 [x :i64] :i64 (+ x 1))\n"
        else:
            body = f"(ns m{i:02d} (:require [m{i-1:02d} :as p]) (:export [f{i:02d}]))\n(defn f{i:02d} [x :i64] :i64 (+ (p/f{i-1:02d} x) 1))\n"
        (p / f"m{i:02d}.kotoba").write_text(body)
    entry = p / "app.kotoba"
    entry.write_text("(ns app (:require [m59 :as p]) (:export [main]))\n(defn main [] :i64 (p/f59 0))\n")
    out_b = wd / "out"

    def step(label):
        if out_b.exists():
            out_b.unlink()
        ns, rc, out, err = run_cmd([str(amu), "compile", str(entry), "--source-path", str(p), "-o", str(out_b), "--cache-dir", str(c), "--cache-stats"], wd, pin_core=pin)
        st, reason, tc, ru = parse_amu_stats(out)
        val = None
        if rc == 0:
            _, rrc, rout, _ = run_cmd([str(out_b)], wd, pin_core=pin)
            val = rout.strip() if rrc == 0 else f"rc={rrc}"
        return {"label": label, "rc": rc, "ms": round(ns / 1e6, 3), "val": val, "cache": st, "reason": reason, "tc": tc, "ru": ru, "out": out.strip(), "err": err.strip()}

    p61 = [step("clean"), step("noop")]
    (p / "m00.kotoba").write_text("(ns m00 (:export [f00]))\n(defn f00 [x :i64] :i64 (+ x 2))\n")
    p61.append(step("leaf-body"))
    (p / "m00.kotoba").write_text("(ns m00 (:export [f00 f00b]))\n(defn f00 [x :i64] :i64 (+ x 2))\n(defn f00b [x :i64] :i64 (* x 3))\n")
    p61.append(step("leaf-sig-export-add"))
    # Verify byte parity against --no-cache
    fresh_b = wd / "fresh"
    _, frc, _, ferr = run_cmd([str(amu), "compile", str(entry), "--source-path", str(p), "-o", str(fresh_b), "--no-cache"], wd, pin_core=pin)
    p61_byte_eq = (frc == 0 and out_b.exists() and sha256_file(out_b) == sha256_file(fresh_b))
    results["p61"] = {"steps": p61, "byteIdenticalToFresh": p61_byte_eq}
    shutil.rmtree(wd)

    # 2. 5-module diamond with unrelated branch
    wd = work_root / "audit-diamond"
    make_clean_dir(wd)
    p = wd / "proj"
    c = wd / "cache"
    make_clean_dir(p)
    make_clean_dir(c)
    (p / "leaf_a.kotoba").write_text("(ns leaf-a (:export [fa]))\n(defn fa [x :i64] :i64 (+ x 1))\n")
    (p / "leaf_b.kotoba").write_text("(ns leaf-b (:export [fb]))\n(defn fb [x :i64] :i64 (+ x 10))\n")
    (p / "mid_a.kotoba").write_text("(ns mid-a (:require [leaf-a :as a]) (:export [ma]))\n(defn ma [x :i64] :i64 (+ (a/fa x) 1))\n")
    (p / "mid_b.kotoba").write_text("(ns mid-b (:require [leaf-b :as b]) (:export [mb]))\n(defn mb [x :i64] :i64 (+ (b/fb x) 1))\n")
    entry = p / "app.kotoba"
    entry.write_text("(ns app (:require [mid-a :as a] [mid-b :as b]) (:export [main]))\n(defn main [] :i64 (+ (a/ma 10) (b/mb 20)))\n")
    out_b = wd / "out"
    dm = [step("clean"), step("noop")]
    (p / "leaf_a.kotoba").write_text("(ns leaf-a (:export [fa]))\n(defn fa [x :i64] :i64 (+ x 2))\n")
    dm.append(step("leaf-a-body"))
    (p / "leaf_a.kotoba").write_text("(ns leaf-a (:export [fa]))\n(defn fa [x :i64 y :i64] :i64 (+ x y))\n")
    (p / "mid_a.kotoba").write_text("(ns mid-a (:require [leaf-a :as a]) (:export [ma]))\n(defn ma [x :i64] :i64 (+ (a/fa x 2) 1))\n")
    dm.append(step("leaf-a-sig+mid-a"))
    (p / "leaf_a.kotoba").write_text("(ns leaf-a (:export [fa fa2]))\n(defn fa [x :i64 y :i64] :i64 (+ x y))\n(defn fa2 [x :i64] :i64 (* x 3))\n")
    dm.append(step("leaf-a-add-export"))
    fresh_b = wd / "fresh"
    _, frc, _, _ = run_cmd([str(amu), "compile", str(entry), "--source-path", str(p), "-o", str(fresh_b), "--no-cache"], wd, pin_core=pin)
    dm_byte_eq = (frc == 0 and out_b.exists() and sha256_file(out_b) == sha256_file(fresh_b))
    results["diamondUnrelated"] = {"steps": dm, "byteIdenticalToFresh": dm_byte_eq}
    shutil.rmtree(wd)
    return results


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--amu", required=True)
    ap.add_argument("--rustc", required=True)
    ap.add_argument("--cargo", required=True)
    ap.add_argument("--clang", default="/usr/bin/clang")
    ap.add_argument("--projects", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--work", required=True)
    ap.add_argument("--commit", default="6f3701c79")
    ap.add_argument("--reps", type=int, default=24)
    ap.add_argument("--pin-core", type=int, default=None)
    args = ap.parse_args()

    assert args.reps >= 24 and args.reps % 6 == 0, "reps must be >=24 and divisible by 6"
    amu = pathlib.Path(os.path.abspath(args.amu))
    rustc = pathlib.Path(os.path.abspath(args.rustc))
    cargo = pathlib.Path(os.path.abspath(args.cargo))
    out_dir = pathlib.Path(args.out).resolve()
    work_root = pathlib.Path(args.work).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    make_clean_dir(work_root)

    r_env = dict(os.environ)
    r_env.pop("CARGO_TARGET_DIR", None)
    r_env["RUSTC_WRAPPER"] = ""
    r_env["RUSTC"] = str(rustc)
    r_env["PATH"] = f"{rustc.parent}:{r_env.get('PATH', '/usr/bin:/bin')}"

    result = {
        "env": build_env_info(args, amu, rustc, cargo, args.clang),
        "incrAudit": run_incr_audit(args, amu, work_root),
        "projects": {},
    }
    print("AUDIT done:", json.dumps({k: [(s["label"], s["cache"], s["tc"], s["ru"], s["ms"]) for s in v["steps"]] for k, v in result["incrAudit"].items()}))

    for proj in PROJECTS:
        name = proj["name"]
        print(f"=== {name} ===", flush=True)
        dev = run_fresh_layer(proj, "dev-fresh", "0", ("clean", "noop", "leaf", "caller"), args, amu, rustc, args.clang, r_env, work_root)
        print(f"  dev-fresh clean: amu={dev['summary']['clean']['amu']['p50Ms']} c={dev['summary']['clean']['c']['p50Ms']} rs={dev['summary']['clean']['rs']['p50Ms']}", flush=True)
        rel = run_fresh_layer(proj, "release-fresh", "2", ("clean", "leaf", "caller"), args, amu, rustc, args.clang, r_env, work_root)
        print(f"  release-fresh clean: amu={rel['summary']['clean']['amu']['p50Ms']} c={rel['summary']['clean']['c']['p50Ms']} rs={rel['summary']['clean']['rs']['p50Ms']}", flush=True)
        inc = run_incremental_layer(proj, args, amu, cargo, args.clang, r_env, work_root)
        print(f"  incremental leaf: amu={inc['summary']['leaf']['amu']['p50Ms']} c={inc['summary']['leaf']['c']['p50Ms']} rs={inc['summary']['leaf']['rs']['p50Ms']} kmod={inc['kmodCountClean']} kpc={inc['kpcCountClean']}", flush=True)
        rt = run_runtime_layer(proj, args, amu, rustc, args.clang, r_env, work_root)
        print(f"  runtime: amu={rt['summary']['amu']['p50Ms']}ms ({round(rt['summary']['amu']['maxRssBytes']/1048576, 2)}MB) c={rt['summary']['c']['p50Ms']}ms rs={rt['summary']['rs']['p50Ms']}ms", flush=True)
        result["projects"][name] = {
            "modules": proj["modules"],
            "topology": proj["topology"],
            "dev-fresh": dev,
            "release-fresh": rel,
            "incremental": inc,
            "runtime": rt,
        }

    shutil.rmtree(work_root)
    result["env"]["host"]["loadAvgEnd"] = load_avg()
    out_file = out_dir / "result.json"
    out_file.write_text(json.dumps(result, indent=2) + "\n")
    print(f"WROTE {out_file} ({out_file.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
