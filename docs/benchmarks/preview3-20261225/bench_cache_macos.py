#!/usr/bin/env python3
"""Measure macOS compile/check cache latency for Amu preview.3 (KOTOBA-1070 / preview.3).

Measures 24 runs each (median, Q1, Q3, min, max) for:
  - refactor-suite (4 modules, kotoba/refactor_suite/entry.kotoba --source-path kotoba)
  - hello.kotoba (1 small file)
Across 4 scenarios for both `amu compile` and `amu check`:
  - no_cache:    --no-cache
  - empty_cache: fresh empty $HOME/Library/Caches/amu before each run
  - leaf_edit:   warm cache, toggle one constant in the leaf file before each run
  - unchanged:   warm cache, nothing changed
Uses a dedicated 0700 HOME directory (never touches the user's real ~/Library/Caches).
"""
from __future__ import annotations

import hashlib
import json
import os
import pathlib
import platform
import shutil
import statistics
import subprocess
import sys
import time
from datetime import datetime, timezone

TRIALS = 24

LEAF_REL = "kotoba/kotoba/compiler/refactor/cst.kotoba"
LEAF_A = "(= c 95) (recur (+ i 2) (push-tok toks 9 0 i (+ i 2)) (fix-push st 1))"
LEAF_B = "(= c 95) (recur (+ i 2) (push-tok toks 8 0 i (+ i 2)) (fix-push st 1))"

HELLO_A = "(ns hello (:export [main]))\n(defn main [] :i64 42)\n"
HELLO_B = "(ns hello (:export [main]))\n(defn main [] :i64 43)\n"


def stats(samples_ms: list[float]) -> dict:
    s = sorted(samples_ms)
    n = len(s)
    med = statistics.median(s)
    # Inclusive/exclusive quartiles via statistics.quantiles (method='inclusive')
    q1, q2, q3 = statistics.quantiles(s, n=4, method="inclusive")
    return {
        "n": n,
        "median_ms": round(med, 3),
        "q1_ms": round(q1, 3),
        "q3_ms": round(q3, 3),
        "min_ms": round(s[0], 3),
        "max_ms": round(s[-1], 3),
        "samples_ms": [round(x, 3) for x in samples_ms],
    }


def run_once(cmd: list[str], cwd: pathlib.Path, env: dict[str, str]) -> tuple[float, int, str, str]:
    t0 = time.perf_counter()
    p = subprocess.run(cmd, cwd=str(cwd), env=env, capture_output=True, text=True)
    dt_ms = (time.perf_counter() - t0) * 1000.0
    return dt_ms, p.returncode, p.stdout, p.stderr


def make_clean_home(home: pathlib.Path) -> None:
    if home.exists():
        shutil.rmtree(home)
    # Match a real macOS account where ~/Library/Caches already exists (kpc-ensure-dir creates `amu`).
    caches = home / "Library" / "Caches"
    caches.mkdir(parents=True, mode=0o700)
    os.chmod(home, 0o700)
    os.chmod(home / "Library", 0o755)
    os.chmod(caches, 0o700)


def measure_project(
    amu: str,
    label: str,
    work_dir: pathlib.Path,
    home: pathlib.Path,
    mode: str,
    entry_args: list[str],
    out_bin: pathlib.Path | None,
    toggle_fn,
    trials: int,
) -> dict:
    env = {"HOME": str(home), "PATH": "/usr/bin:/bin", "TMPDIR": str(work_dir)}
    out: dict = {}

    def cmd_for(extra: list[str]) -> list[str]:
        if mode == "compile":
            return [amu, "compile", *entry_args, "-o", str(out_bin)] + extra
        return [amu, "check", *entry_args] + extra

    # 1. --no-cache
    make_clean_home(home)
    toggle_fn(False)
    samples = []
    sample_stderr = ""
    for _ in range(trials):
        if out_bin and out_bin.exists():
            out_bin.unlink()
        dt, rc, so, se = run_once(cmd_for(["--no-cache"]), work_dir, env)
        if rc != 0:
            raise RuntimeError(f"{label}/{mode}/no_cache failed rc={rc}: {so} {se}")
        samples.append(dt)
        sample_stderr = se
    out["no_cache"] = stats(samples)

    # 2. empty_cache (clean cache before every trial)
    samples = []
    cache_dir_name = None
    last_stats_line = ""
    for i in range(trials):
        make_clean_home(home)
        if out_bin and out_bin.exists():
            out_bin.unlink()
        extra = ["--cache-stats"] if i == 0 else []
        dt, rc, so, se = run_once(cmd_for(extra), work_dir, env)
        if rc != 0:
            raise RuntimeError(f"{label}/{mode}/empty_cache failed rc={rc}: {so} {se}")
        samples.append(dt)
        if i == 0:
            last_stats_line = (so + se).strip()
            if "cache=insecure" in last_stats_line or "unavailable" in last_stats_line:
                raise RuntimeError(f"{label}/{mode}/empty_cache got insecure/unavailable cache (use a 0700 HOME outside /tmp): {last_stats_line}")
            caches = home / "Library" / "Caches"
            if caches.exists():
                entries = [p.name for p in caches.iterdir()]
                cache_dir_name = entries
    out["empty_cache"] = {**stats(samples), "first_cache_stats": last_stats_line, "cache_subdirs": cache_dir_name}

    # 3. unchanged (populate cache once, then measure trials)
    make_clean_home(home)
    toggle_fn(False)
    if out_bin and out_bin.exists():
        out_bin.unlink()
    dt0, rc, so, se = run_once(cmd_for(["--cache-stats"]), work_dir, env)
    if rc != 0:
        raise RuntimeError(f"{label}/{mode}/unchanged warmup failed rc={rc}: {so} {se}")
    samples = []
    warm_stats_line = ""
    for i in range(trials):
        if out_bin and out_bin.exists():
            out_bin.unlink()
        extra = ["--cache-stats"] if i == 0 else []
        dt, rc, so, se = run_once(cmd_for(extra), work_dir, env)
        if rc != 0:
            raise RuntimeError(f"{label}/{mode}/unchanged failed rc={rc}: {so} {se}")
        samples.append(dt)
        if i == 0:
            warm_stats_line = (so + se).strip()
    out["unchanged"] = {**stats(samples), "first_cache_stats": warm_stats_line}

    # 4. leaf_edit (copy warm baseline A cache before EVERY trial so B is always a true miss on the edited leaf)
    warm_snapshot = home.parent / f"warm-snap-{label}-{mode}"
    if warm_snapshot.exists():
        shutil.rmtree(warm_snapshot)
    make_clean_home(home)
    toggle_fn(False)
    if out_bin and out_bin.exists():
        out_bin.unlink()
    dt0, rc, so, se = run_once(cmd_for(["--cache-stats"]), work_dir, env)
    if rc != 0:
        raise RuntimeError(f"{label}/{mode}/leaf_edit baseline failed rc={rc}: {so} {se}")
    shutil.copytree(home / "Library" / "Caches" / "amu", warm_snapshot)

    samples = []
    edit_stats_line = ""
    for i in range(trials):
        make_clean_home(home)
        dst_amu = home / "Library" / "Caches" / "amu"
        shutil.copytree(warm_snapshot, dst_amu)
        os.chmod(dst_amu, 0o700)
        toggle_fn(True)
        if out_bin and out_bin.exists():
            out_bin.unlink()
        extra = ["--cache-stats"] if i == 0 else []
        dt, rc, so, se = run_once(cmd_for(extra), work_dir, env)
        if rc != 0:
            raise RuntimeError(f"{label}/{mode}/leaf_edit failed rc={rc}: {so} {se}")
        samples.append(dt)
        if i == 0:
            edit_stats_line = (so + se).strip()
    toggle_fn(False)
    shutil.rmtree(warm_snapshot)
    out["leaf_edit"] = {**stats(samples), "first_cache_stats": edit_stats_line}
    return out


def main() -> None:
    amu = os.path.abspath(sys.argv[1])
    refactor_src = pathlib.Path(sys.argv[2]).resolve()
    work_root = pathlib.Path(sys.argv[3]).resolve()
    out_json = pathlib.Path(sys.argv[4]).resolve()
    trials = int(sys.argv[5]) if len(sys.argv) > 5 else TRIALS

    work_root.mkdir(parents=True, exist_ok=True)
    os.chmod(work_root, 0o700)
    home = work_root / "home"
    proj_dir = work_root / "refactor-suite"
    if proj_dir.exists():
        shutil.rmtree(proj_dir)
    shutil.copytree(refactor_src, proj_dir)
    leaf_path = proj_dir / LEAF_REL
    leaf_orig = leaf_path.read_text(encoding="utf-8")
    assert LEAF_A in leaf_orig, f"Expected leaf snippet not found in {leaf_path}"

    def toggle_refactor(alt: bool) -> None:
        leaf_path.write_text(
            leaf_orig.replace(LEAF_A, LEAF_B, 1) if alt else leaf_orig,
            encoding="utf-8",
        )

    hello_dir = work_root / "small"
    hello_dir.mkdir(exist_ok=True)
    hello_path = hello_dir / "hello.kotoba"
    hello_path.write_text(HELLO_A, encoding="utf-8")

    def toggle_hello(alt: bool) -> None:
        hello_path.write_text(HELLO_B if alt else HELLO_A, encoding="utf-8")

    ver = subprocess.check_output([amu, "--version"], text=True).strip()
    cpu = subprocess.check_output(["sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip()
    os_ver = subprocess.check_output(["sw_vers", "-productVersion"], text=True).strip()

    result = {
        "schema": "amu.preview3-cache-bench.v1",
        "measured_at_utc": datetime.now(timezone.utc).isoformat(),
        "amu_version": ver,
        "host": {
            "platform": platform.platform(),
            "cpu": cpu,
            "macos_version": os_ver,
        },
        "trials": trials,
        "refactor_suite": {
            "compile": measure_project(
                amu, "refactor-suite", proj_dir, home, "compile",
                ["kotoba/refactor_suite/entry.kotoba", "--source-path", "kotoba"],
                work_root / "refactor-out", toggle_refactor, trials,
            ),
            "check": measure_project(
                amu, "refactor-suite", proj_dir, home, "check",
                ["kotoba/refactor_suite/entry.kotoba", "--source-path", "kotoba"],
                None, toggle_refactor, trials,
            ),
        },
        "small_file": {
            "compile": measure_project(
                amu, "hello", hello_dir, home, "compile",
                ["hello.kotoba"],
                work_root / "hello-out", toggle_hello, trials,
            ),
            "check": measure_project(
                amu, "hello", hello_dir, home, "check",
                ["hello.kotoba"],
                None, toggle_hello, trials,
            ),
        },
    }
    out_json.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(f"WROTE {out_json}")
    for proj in ("refactor_suite", "small_file"):
        for mode in ("compile", "check"):
            for scen, d in result[proj][mode].items():
                print(f"{proj:14s} {mode:7s} {scen:11s} med={d['median_ms']:7.2f}ms  q1={d['q1_ms']:7.2f}  q3={d['q3_ms']:7.2f}  min={d['min_ms']:7.2f}  max={d['max_ms']:7.2f}")


if __name__ == "__main__":
    main()
