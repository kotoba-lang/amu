#!/usr/bin/env python3
"""KOTOBA-1063 pre-1062 scratch benchmark harness (24 trials, paired phases).

NOTE: Pre-1062 scratch measurement harness. Re-run after KOTOBA-1062 merges
and seed/bootstrap/aarch64-macos/{amu-cli.macho,cli.json,root.json} are repinned
to produce the final qualified KOTOBA-1063 / KOTOBA-988 benchmark record.

Zero .sh/.mjs dependencies. Works on Python 3.9+ (stock macOS /usr/bin/python3).
"""
import argparse
import hashlib
import json
import os
import pathlib
import platform
import re
import shutil
import statistics
import subprocess
import time

TRIALS = 24
WARMUP = 2
BUNDLE_MAGIC = "AMU-PROJECT-SOURCE-V1\n"


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def sha256_file(p: pathlib.Path) -> str:
    return sha256_bytes(p.read_bytes())


def percentile(values, q):
    s = sorted(values)
    if not s:
        return None
    pos = (len(s) - 1) * q
    lo = int(pos)
    hi = min(lo + 1, len(s) - 1)
    frac = pos - lo
    return s[lo] + (s[hi] - s[lo]) * frac


def summarize(samples):
    ms = [r["ms"] for r in samples]
    return {
        "n": len(ms),
        "min_ms": round(min(ms), 3),
        "p50_ms": round(percentile(ms, 0.50), 3),
        "mean_ms": round(statistics.mean(ms), 3),
        "p95_ms": round(percentile(ms, 0.95), 3),
        "max_ms": round(max(ms), 3),
        "lt_50ms": sum(1 for x in ms if x < 50.0),
        "statuses": sorted({r.get("cache") for r in samples if r.get("cache")}),
    }


def run_cmd(args, cwd=None, fd3_dir=None, expect_rc=0, env=None):
    if env is None:
        env = {"PATH": "/nonexistent"}
    if fd3_dir is not None:
        dfd = os.open(str(fd3_dir), os.O_RDONLY | os.O_DIRECTORY)
        saved3 = None
        if dfd != 3:
            try:
                saved3 = os.dup(3)
            except OSError:
                saved3 = None
            os.dup2(dfd, 3)
            os.close(dfd)
        os.set_inheritable(3, True)
        try:
            t0 = time.perf_counter_ns()
            p = subprocess.run(
                [str(a) for a in args],
                cwd=str(cwd) if cwd else None,
                env=env,
                pass_fds=(3,),
                capture_output=True,
                timeout=120,
            )
            dt = (time.perf_counter_ns() - t0) / 1e6
        finally:
            os.close(3)
            if saved3 is not None:
                os.dup2(saved3, 3)
                os.close(saved3)
    else:
        t0 = time.perf_counter_ns()
        p = subprocess.run(
            [str(a) for a in args],
            cwd=str(cwd) if cwd else None,
            env=env,
            capture_output=True,
            timeout=120,
        )
        dt = (time.perf_counter_ns() - t0) / 1e6
    out = p.stdout.decode("utf-8", "replace")
    err = p.stderr.decode("utf-8", "replace")
    if expect_rc is not None and p.returncode != expect_rc:
        raise RuntimeError(
            f"rc={p.returncode} expected={expect_rc} args={args}\nout={out}\nerr={err}"
        )
    m = re.search(r"cache=([a-z-]+)", out)
    return {"rc": p.returncode, "ms": round(dt, 3), "cache": m.group(1) if m else None, "out": out, "err": err}


def get_host_info():
    def cmd_out(argv):
        try:
            return subprocess.check_output(argv, text=True).strip()
        except Exception:
            return ""
    return {
        "hostname": platform.node(),
        "uname": cmd_out(["uname", "-a"]),
        "cpu": cmd_out(["sysctl", "-n", "machdep.cpu.brand_string"]),
        "mem_bytes": int(cmd_out(["sysctl", "-n", "hw.memsize"]) or 0),
        "uptime": cmd_out(["uptime"]),
        "loadavg": [round(x, 3) for x in os.getloadavg()],
    }


def write_project61(proj_dir: pathlib.Path, leaf_add: int = 1):
    proj_dir.mkdir(parents=True, exist_ok=True)
    files = []
    for i in range(60):
        name = f"m{i:02d}"
        if i == 0:
            body = f"(ns {name} (:export [f00]))\n(defn f00 [x :i64] :i64 (+ x {leaf_add}))\n"
        else:
            prev = f"m{i-1:02d}"
            body = (
                f"(ns {name} (:require [{prev} :as p]) (:export [f{i:02d}]))\n"
                f"(defn f{i:02d} [x :i64] :i64 (+ (p/f{i-1:02d} x) 1))\n"
            )
        p = proj_dir / f"{name}.kotoba"
        p.write_text(body)
        files.append((name, p.resolve()))
    entry = proj_dir / "app.kotoba"
    entry.write_text(
        "(ns app (:require [m59 :as p]) (:export [main]))\n"
        "(defn main [] :i64 (p/f59 0))\n"
    )
    files.append(("app", entry.resolve()))
    return entry.resolve(), files


def write_ksl2_abs(entry: pathlib.Path, files, ksl_path: pathlib.Path):
    # Sorted by module name and by file path (canonical KSL2)
    mods = sorted(files, key=lambda x: x[0])
    frows = sorted(files, key=lambda x: str(x[1]))
    lines = ["KSL2", f"entry {entry}"]
    for name, p in mods:
        lines.append(f"module {name} {p}")
    for _, p in frows:
        lines.append(f"file {sha256_file(p)} {p}")
    ksl_path.write_text("\n".join(lines) + "\n")


def stage_fd3_project61(stage_dir: pathlib.Path, files):
    # Build canonical rewritten source.ksl + source.bundle identical to mc-ksl2-stage-and-bundle
    if stage_dir.exists():
        shutil.rmtree(stage_dir)
    pdir = stage_dir / "project"
    pdir.mkdir(parents=True, mode=0o700)
    mods = sorted(files, key=lambda x: x[0])
    rel_of = {}
    for idx, (name, src_p) in enumerate(mods):
        rel = f"project/s{idx:03d}.kotoba"
        rel_of[name] = rel
        data = src_p.read_bytes()
        (stage_dir / rel).write_bytes(data)
    entry_rel = "/" + rel_of["app"]
    m_lines = [f"module {name} /{rel_of[name]}" for name, _ in mods]
    f_lines = [
        f"file {sha256_file(stage_dir / rel_of[name])} /{rel_of[name]}"
        for name, _ in mods
    ]
    ksl = "KSL2\n" + f"entry {entry_rel}\n" + "\n".join(m_lines + f_lines) + "\n"
    ksl_bytes = ksl.encode("utf-8")
    (stage_dir / "source.ksl").write_bytes(ksl_bytes)
    parts = [BUNDLE_MAGIC.encode("utf-8"), f"{len(ksl_bytes)}\n".encode("utf-8"), ksl_bytes, f"{len(mods)}\n".encode("utf-8")]
    for name, _ in mods:
        data = (stage_dir / rel_of[name]).read_bytes()
        parts.append(f"{len(data)}\n".encode("utf-8"))
        parts.append(data)
    (stage_dir / "source.bundle").write_bytes(b"".join(parts))
    return entry_rel, sha256_bytes(ksl_bytes)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin-dir", required=True)
    ap.add_argument("--work-dir", required=True)
    ap.add_argument("--out-json", required=True)
    ap.add_argument("--trials", type=int, default=TRIALS)
    ap.add_argument("--warmup", type=int, default=WARMUP)
    args = ap.parse_args()

    bin_dir = pathlib.Path(args.bin_dir).resolve()
    cli = bin_dir / "amu-cli.macho"
    compiler = bin_dir / "amu-full-root.macho"
    packager = bin_dir / "kotoba-packager-root.macho"

    work = pathlib.Path(args.work_dir).resolve()
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True, mode=0o700)

    before = get_host_info()
    binaries = {
        "amu_cli": {"bytes": cli.stat().st_size, "sha256": sha256_file(cli)},
        "amu_full_root": {"bytes": compiler.stat().st_size, "sha256": sha256_file(compiler)},
        "kotoba_packager_root": {"bytes": packager.stat().st_size, "sha256": sha256_file(packager)},
    }

    # Prepare 1-mod fixture
    one_src = work / "one.kotoba"
    one_src.write_text("(ns one (:export [main]))\n(defn main [] :i64 42)\n")
    cache_one = work / "cache-one"

    # Prepare 61-mod fixture (leaf_add=1)
    proj61 = work / "proj61"
    entry61, files61 = write_project61(proj61, leaf_add=1)
    ksl61 = work / "proj61.ksl"
    write_ksl2_abs(entry61, files61, ksl61)
    cache_61 = work / "cache-61"

    # Prepare leaf-edit fixture directory
    proj_edit = work / "proj61-edit"
    entry_edit, files_edit = write_project61(proj_edit, leaf_add=100)
    cache_edit = work / "cache-edit"

    # Prime caches & verify correctness
    prime_one = work / "prime-one"
    r = run_cmd([cli, "compile", one_src, "--output", prime_one, "--cache-dir", cache_one, "--cache-stats"])
    assert r["cache"] == "miss-store", r
    assert run_cmd([prime_one])["out"].strip() == "42"

    prime_61 = work / "prime-61"
    r = run_cmd([cli, "compile", entry61, "--source-lock", ksl61, "--output", prime_61, "--cache-dir", cache_61, "--cache-stats"])
    assert r["cache"] == "miss-store", r
    run_cmd(["/usr/bin/codesign", "--verify", "--strict", prime_61])
    p61_out = run_cmd([prime_61])["out"].strip()
    assert p61_out == "60", p61_out

    # Confirm --source-path hits the exact same warm cache entry
    prime_61_sp = work / "prime-61-sp"
    r = run_cmd([cli, "compile", entry61, "--source-path", proj61, "--output", prime_61_sp, "--cache-dir", cache_61, "--cache-stats"])
    assert r["cache"] == "hit", r
    assert prime_61.read_bytes() == prime_61_sp.read_bytes()

    # Measure stored KPC1 entry sizes
    def kpc_sizes(cdir):
        user_dir = cdir / "user-v1"
        return sorted(p.stat().st_size for p in user_dir.glob("*.kpc"))

    kpc_info = {
        "one_mod_entry_bytes": kpc_sizes(cache_one),
        "proj61_entry_bytes": kpc_sizes(cache_61),
    }

    # Helper to run warmup + N trials
    raw = {}
    def bench(name, fn, n=args.trials, w=args.warmup):
        for i in range(w):
            fn(f"w{i}")
        samples = []
        for i in range(n):
            res = fn(f"t{i}")
            samples.append({"trial": i, "ms": res["ms"], "rc": res["rc"], "cache": res["cache"]})
        raw[name] = samples
        s = summarize(samples)
        print(f"{name:34s} n={s['n']:2d} min={s['min_ms']:7.2f} p50={s['p50_ms']:7.2f} p95={s['p95_ms']:7.2f} max={s['max_ms']:7.2f} lt50={s['lt_50ms']:2d}/{s['n']} statuses={s['statuses']}")
        return s

    out_tmp = work / "out-tmp"
    def fresh_out():
        if out_tmp.exists():
            out_tmp.unlink()
        return out_tmp

    # End-to-end workloads (24 trials each)
    bench("1-mod --help", lambda _: run_cmd([cli, "--help"]))
    bench("1-mod check", lambda _: run_cmd([cli, "check", one_src]))
    bench("1-mod compile warm-hit", lambda _: run_cmd([cli, "compile", one_src, "--output", fresh_out(), "--cache-dir", cache_one, "--cache-stats"]))
    bench("1-mod compile fresh", lambda _: run_cmd([cli, "compile", one_src, "--output", fresh_out(), "--no-cache", "--cache-stats"]))
    bench("compile-dev 1-mod", lambda _: run_cmd([cli, "compile-dev", one_src, "-o", fresh_out()]))
    bench("61-mod --source-lock warm-hit", lambda _: run_cmd([cli, "compile", entry61, "--source-lock", ksl61, "--output", fresh_out(), "--cache-dir", cache_61, "--cache-stats"]))
    bench("61-mod --source-path warm-hit", lambda _: run_cmd([cli, "compile", entry61, "--source-path", proj61, "--output", fresh_out(), "--cache-dir", cache_61, "--cache-stats"]))
    bench("61-mod --source-lock fresh", lambda _: run_cmd([cli, "compile", entry61, "--source-lock", ksl61, "--output", fresh_out(), "--no-cache", "--cache-stats"]))

    # Leaf-edit miss-store: mutate m00.kotoba to a unique value each trial so every trial misses & stores!
    edit_counter = [100]
    def leaf_edit_miss(_):
        edit_counter[0] += 1
        val = edit_counter[0]
        (proj_edit / "m00.kotoba").write_text(f"(ns m00 (:export [f00]))\n(defn f00 [x :i64] :i64 (+ x {val}))\n")
        ksl_e = work / "proj61-edit.ksl"
        write_ksl2_abs(entry_edit, files_edit, ksl_e)
        res = run_cmd([cli, "compile", entry_edit, "--source-lock", ksl_e, "--output", fresh_out(), "--cache-dir", cache_edit, "--cache-stats"])
        assert res["cache"] == "miss-store", res
        return res
    bench("61-mod leaf-edit miss-store", leaf_edit_miss)

    # Separated isolated FD3 phase measurements (24 trials each)
    stage = work / "fd3-stage"
    entry_rel, rw_sha = stage_fd3_project61(stage, files61)

    def fd3_check(_):
        return run_cmd([compiler, "check", entry_rel, "--source-lock", "source.ksl", "--source-lock-sha256", rw_sha], cwd=stage, fd3_dir=stage)
    bench("phase: root check 61-mod (FD3)", fd3_check)

    def fd3_compile(_):
        k = stage / "program.kseed"
        if k.exists():
            k.unlink()
        return run_cmd([compiler, "compile", entry_rel, "--target", "aarch64-macos", "--output", "program.kseed", "--source-lock", "source.ksl", "--source-lock-sha256", rw_sha], cwd=stage, fd3_dir=stage)
    bench("phase: root compile 61-mod (FD3)", fd3_compile)

    # Extract offset once
    def fd3_extract(_):
        raw_p = stage / "program.raw"
        if raw_p.exists():
            raw_p.unlink()
        return run_cmd([compiler, "extract-native", "program.kseed", "--symbol", "main", "--output", "program.raw"], cwd=stage, fd3_dir=stage)
    last_ext = fd3_extract("init")
    m = re.search(r":offset (\d+)", last_ext["out"])
    assert m, last_ext
    entry_offset = m.group(1)
    bench("phase: extract-native 61-mod", fd3_extract)

    def fd3_pack(_):
        mp = stage / "program.macho"
        if mp.exists():
            mp.unlink()
        return run_cmd([packager, "program.macho", "program.raw", "fs2-cli-stdio-general-command", entry_offset, "/source.bundle"], cwd=stage, fd3_dir=stage)
    bench("phase: packager 61-mod", fd3_pack)

    def fd3_sign(_):
        # Copy unsigned program.macho BEFORE timing so codesign is measured alone.
        sp = stage / "signed.macho"
        shutil.copyfile(stage / "program.macho", sp)
        os.chmod(sp, 0o700)
        return run_cmd(["/usr/bin/codesign", "--force", "--sign", "-", "--timestamp=none", sp], cwd=stage)
    bench("phase: codesign ad-hoc 61-mod", fd3_sign)

    after = get_host_info()

    summary = {k: summarize(v) for k, v in raw.items()}
    derived = {
        "note": "Derived deltas from p50 medians (not separately instrumented inside amu-cli)",
        "pin_check_plus_single_check_p50_ms": round(summary["1-mod check"]["p50_ms"] - summary["1-mod --help"]["p50_ms"], 3),
        "lock61_scan_hash_vs_1mod_p50_ms": round(summary["61-mod --source-lock warm-hit"]["p50_ms"] - summary["1-mod compile warm-hit"]["p50_ms"], 3),
        "sp61_vs_lock61_delta_p50_ms": round(summary["61-mod --source-path warm-hit"]["p50_ms"] - summary["61-mod --source-lock warm-hit"]["p50_ms"], 3),
        "root_pipeline_sum_p50_ms": round(
            summary["phase: root compile 61-mod (FD3)"]["p50_ms"]
            + summary["phase: extract-native 61-mod"]["p50_ms"]
            + summary["phase: packager 61-mod"]["p50_ms"]
            + summary["phase: codesign ad-hoc 61-mod"]["p50_ms"],
            3,
        ),
    }

    counts = {
        "warm_hit_61": {"typecheck_modules": 0, "codegen_regen_modules": 0, "relink_count": 0},
        "fresh_61": {"typecheck_modules": 61, "codegen_regen_modules": 61, "relink_count": 1},
        "leaf_edit_miss_store_61": {"typecheck_modules": 61, "codegen_regen_modules": 61, "relink_count": 1,
                                    "note": "KPC1 whole-artifact cache; per-module KSEEDO1 awaits Phase 2 drv-pj-emitmod io-write-bytes fix"},
    }

    report = {
        "schema": "kotoba-1063.pre1062-scratch-bench.v1",
        "status": "pre-1062-scratch-NOT-final-repin",
        "trials_per_workload": args.trials,
        "warmup_per_workload": args.warmup,
        "binaries": binaries,
        "kpc1_entry_bytes": kpc_info,
        "host_before": before,
        "host_after": after,
        "counts": counts,
        "summary": summary,
        "derived_deltas": derived,
        "raw_trials": raw,
    }

    out_path = pathlib.Path(args.out_json)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2) + "\n")
    print(f"WROTE {out_path}")
    print("DERIVED:", json.dumps(derived, indent=2))
    print("LOAD BEFORE:", before["loadavg"], "AFTER:", after["loadavg"])


if __name__ == "__main__":
    main()
