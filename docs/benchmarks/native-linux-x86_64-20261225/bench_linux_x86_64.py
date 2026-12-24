#!/usr/bin/env python3
"""External stopwatch benchmark for clean builds on Linux x86_64 (KOTOBA-1064).

Measures single-file (chain-128, chain-1024, independent-1024, chain-4096;
byte-identical .kotoba inputs to docs/benchmarks/native-dev-20261221) and
multi-module (syntax-conv, refactor-suite, ksl-manifest from
docs/benchmarks/real-projects-20261221/projects) clean builds.

Compares:
  - amu compile (default; loaderless static ELF64; no -O0/-O2 flag on Linux)
  - clang (-std=c17; default, -O0, -O2; dynamic link + static reference group)
  - gcc (-std=c17; default, -O0, -O2; dynamic link + static reference group)
  - rustc (--edition=2021; default, -C opt-level=2; dynamic link)

Uses stdlib only. Never modifies any compiler or measured binary.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import pathlib
import platform
import random
import re
import shutil
import subprocess
import time
from datetime import datetime, timezone


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_loadavg() -> list[float]:
    parts = pathlib.Path("/proc/loadavg").read_text().split()
    return [round(float(parts[0]), 3), round(float(parts[1]), 3), round(float(parts[2]), 3)]


def read_mem_mib() -> dict[str, int]:
    out: dict[str, int] = {}
    for line in pathlib.Path("/proc/meminfo").read_text().splitlines():
        if line.startswith(("MemTotal:", "MemFree:", "MemAvailable:", "SwapFree:")):
            k, v = line.split(":", 1)
            out[k] = int(v.strip().split()[0]) // 1024
    return out


def cpu_stat_snapshot() -> dict[str, tuple[int, int]]:
    snap: dict[str, tuple[int, int]] = {}
    for line in pathlib.Path("/proc/stat").read_text().splitlines():
        if line.startswith("cpu") and len(line) > 3 and line[3].isdigit():
            parts = line.split()
            vals = list(map(int, parts[1:]))
            idle = vals[3] + (vals[4] if len(vals) > 4 else 0)
            snap[parts[0]] = (idle, sum(vals))
    return snap


def sample_cpu_busy(window_s: float = 1.0) -> dict[str, float]:
    a = cpu_stat_snapshot()
    time.sleep(window_s)
    b = cpu_stat_snapshot()
    out: dict[str, float] = {}
    for k in sorted(a, key=lambda x: int(x[3:])):
        dt = b[k][1] - a[k][1]
        out[k] = round(100.0 * (1.0 - (b[k][0] - a[k][0]) / dt), 2) if dt > 0 else 0.0
    return out


def pick_quiet_core(busy: dict[str, float]) -> int:
    # Prefer a physical core whose pair of SMT siblings has lowest combined busy%.
    siblings: dict[int, list[int]] = {}
    for cpu_name in busy:
        cid = int(cpu_name[3:])
        p = pathlib.Path(f"/sys/devices/system/cpu/cpu{cid}/topology/thread_siblings_list")
        if p.exists():
            txt = p.read_text().strip()
            sibs = []
            for part in txt.split(","):
                if "-" in part:
                    lo, hi = map(int, part.split("-"))
                    sibs.extend(range(lo, hi + 1))
                else:
                    sibs.append(int(part))
            key = min(sibs)
            siblings[key] = sorted(set(sibs))
        else:
            siblings[cid] = [cid]
    best = None
    best_score = (1e9, 1e9)
    for sibs in siblings.values():
        total = sum(busy.get(f"cpu{c}", 100.0) for c in sibs)
        mx = max(busy.get(f"cpu{c}", 100.0) for c in sibs)
        if (mx, total) < best_score:
            best_score = (mx, total)
            best = sibs[-1]
    assert best is not None
    return best


def wait_for_quiet_core(core: int, max_busy: float, max_tries: int = 12) -> list[dict]:
    samples = []
    p = pathlib.Path(f"/sys/devices/system/cpu/cpu{core}/topology/thread_siblings_list")
    sibs = [core]
    if p.exists():
        txt = p.read_text().strip()
        sibs = []
        for part in txt.split(","):
            if "-" in part:
                lo, hi = map(int, part.split("-"))
                sibs.extend(range(lo, hi + 1))
            else:
                sibs.append(int(part))
    for i in range(max_tries):
        b = sample_cpu_busy(1.0)
        core_busy = b.get(f"cpu{core}", 0.0)
        sib_busy = {f"cpu{c}": b.get(f"cpu{c}", 0.0) for c in sibs}
        samples.append({"try": i, "loadavg": read_loadavg(), "memMiB": read_mem_mib(), "siblingsBusyPct": sib_busy})
        if max(sib_busy.values()) <= max_busy:
            break
    return samples


def quantile_linear(sorted_vals: list[float], q: float) -> float:
    n = len(sorted_vals)
    if n == 0:
        return 0.0
    if n == 1:
        return sorted_vals[0]
    pos = (n - 1) * q
    lo = int(pos)
    hi = min(n - 1, lo + 1)
    frac = pos - lo
    return sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac


def summarize_ms(values_ns: list[int]) -> dict[str, float | int]:
    ms = sorted(v / 1e6 for v in values_ns)
    n = len(ms)
    # Match M4 native-dev convention: p50 averages middle two for even n; p95 is ceil(0.95*n)-1.
    if n % 2 == 0 and n > 0:
        p50 = (ms[n // 2 - 1] + ms[n // 2]) / 2.0
    else:
        p50 = ms[n // 2] if n else 0.0
    q1 = quantile_linear(ms, 0.25)
    q3 = quantile_linear(ms, 0.75)
    p95_idx = min(n - 1, max(0, (n * 95 + 99) // 100 - 1)) if n else 0
    return {
        "n": n,
        "minMs": round(ms[0], 3) if n else 0.0,
        "q1Ms": round(q1, 3),
        "p50Ms": round(p50, 3),
        "q3Ms": round(q3, 3),
        "iqrMs": round(q3 - q1, 3),
        "p95Ms": round(ms[p95_idx], 3) if n else 0.0,
        "maxMs": round(ms[-1], 3) if n else 0.0,
    }


def generate_single_file(n: int, fan: bool = False) -> dict[str, str]:
    k = ["(ns pipeline (:export [main]))"]
    c = ["#include <stdio.h>"]
    r: list[str] = []
    answer = 0 if fan else 13
    for i in range(n):
        prev = "x" if (fan or i == 0) else f"f{i - 1}(x)"
        sx = "x" if (fan or i == 0) else f"(f{i - 1} x)"
        salt = (i % 251) + 3
        if fan:
            answer += (13 * 3 + salt) % 65536
        else:
            answer = (answer * 3 + salt) % 65536
        k.append(f"(defn- f{i} [x :i64] :i64 (bit-and (+ (* {sx} 3) {salt}) 65535))")
        c.append(f"static long long f{i}(long long x) {{ return ({prev} * 3 + {salt}) & 65535; }}")
        r.append(f"fn f{i}(x: i64) -> i64 {{ ({prev} * 3 + {salt}) & 65535 }}")
    if fan:
        def expr(a: int, z: int, sexp: bool) -> str:
            if z - a == 1:
                return f"(f{a} 13)" if sexp else f"f{a}(13)"
            m = (a + z) >> 1
            if sexp:
                return f"(+ {expr(a, m, True)} {expr(m, z, True)})"
            return f"({expr(a, m, False)} + {expr(m, z, False)})"

        k.append(f"(defn main [] :i64 {expr(0, n, True)})")
        c.append(f'int main(void) {{ printf("%lld\\n", {expr(0, n, False)}); return 0; }}')
        r.append(f'fn main() {{ println!("{{}}", {expr(0, n, False)}); }}')
    else:
        k.append(f"(defn main [] :i64 (f{n - 1} 13))")
        c.append(f'int main(void) {{ printf("%lld\\n", f{n - 1}(13)); return 0; }}')
        r.append(f'fn main() {{ println!("{{}}", f{n - 1}(13)); }}')
    return {
        "expected": f"{answer}\n",
        "kotoba": "\n".join(k) + "\n",
        "c": "\n".join(c) + "\n",
        "rs": "\n".join(r) + "\n",
    }


def make_ksl2_lock(proj_kotoba_dir: pathlib.Path, entry_file: pathlib.Path) -> tuple[str, str]:
    files = sorted(f for f in proj_kotoba_dir.rglob("*.kotoba") if not f.name.startswith("._"))
    mods = []
    flines = []
    for f in files:
        txt = f.read_text(encoding="utf-8")
        m = re.search(r"\(ns\s+([^\s\)\[]+)", txt)
        ns = m.group(1) if m else f.stem
        abs_p = str(f.resolve())
        h = sha256_bytes(f.read_bytes())
        mods.append((ns, f"module {ns} {abs_p}"))
        flines.append((abs_p, f"file {h} {abs_p}"))
    lines = [f"entry {entry_file.resolve()}"] + [x[1] for x in sorted(mods)] + [x[1] for x in sorted(flines)]
    lock_txt = "KSL2\n" + "\n".join(lines) + "\n"
    return lock_txt, sha256_bytes(lock_txt.encode("utf-8"))


def run_pinned(core: int, cmd: list[str], cwd: pathlib.Path, env: dict[str, str] | None = None, timeout_s: int = 120) -> tuple[int, subprocess.CompletedProcess[str]]:
    full_cmd = ["taskset", "-c", str(core)] + cmd
    t0 = time.perf_counter_ns()
    p = subprocess.run(full_cmd, cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout_s)
    ns = time.perf_counter_ns() - t0
    return ns, p


def cmd_stdout(cmd: list[str]) -> str:
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
    return (p.stdout + p.stderr).strip()


def run_group(
    *,
    name: str,
    configs: list[dict],
    setup_fn,
    expected_stdout: str | None,
    core: int,
    warmup: int,
    reps: int,
    seed: int,
    work_root: pathlib.Path,
    out_file: pathlib.Path,
    max_sib_busy: float,
    env_base: dict[str, str],
) -> dict:
    rng = random.Random(seed)
    group_dir = work_root / name
    if group_dir.exists():
        shutil.rmtree(group_dir)
    group_dir.mkdir(parents=True)

    quiet_before = wait_for_quiet_core(core, max_sib_busy)
    load_before = read_loadavg()
    mem_before = read_mem_mib()
    started = datetime.now(timezone.utc).isoformat()

    warmup_rows = []
    rows = []

    total_rounds = warmup + reps
    for r in range(total_rounds):
        order = list(configs)
        rng.shuffle(order)
        is_warmup = r < warmup
        for cfg in order:
            cwd = group_dir / f"r{r}-{cfg['id']}"
            cwd.mkdir(parents=True)
            out_bin = cwd / "result"
            setup_fn(cwd, cfg)
            env = dict(env_base)
            if cfg.get("env"):
                env.update(cfg["env"])
            cmd = cfg["cmd"](cwd, out_bin)
            ns, p = run_pinned(core, cmd, cwd, env=env)
            if p.returncode != 0:
                raise RuntimeError(f"{name} r={r} cfg={cfg['id']} failed rc={p.returncode}: {p.stderr[:400]}")
            bin_bytes = 0
            bin_sha = ""
            out_sha = ""
            run_stdout = ""
            if out_bin.exists():
                bin_bytes = out_bin.stat().st_size
                bin_sha = sha256_file(out_bin)
                if cfg.get("run", True):
                    _, rp = run_pinned(core, [str(out_bin)], cwd, timeout_s=30)
                    if rp.returncode != 0:
                        raise RuntimeError(f"{name} r={r} cfg={cfg['id']} run failed rc={rp.returncode}: {rp.stderr[:200]}")
                    if expected_stdout is not None and rp.stdout != expected_stdout:
                        raise RuntimeError(
                            f"{name} r={r} cfg={cfg['id']} stdout mismatch: got {rp.stdout!r}, expected {expected_stdout!r}"
                        )
                    run_stdout = rp.stdout.strip()
                    out_sha = sha256_bytes(rp.stdout.encode("utf-8"))
            row = {
                "round": r - warmup if not is_warmup else r,
                "warmup": is_warmup,
                "order": [c["id"] for c in order],
                "id": cfg["id"],
                "ns": ns,
                "bytes": bin_bytes,
                "binarySha256": bin_sha,
                "stdoutSha256": out_sha,
                "stdout": run_stdout,
            }
            if is_warmup:
                warmup_rows.append(row)
            else:
                rows.append(row)
            # Keep disk tidy inside /tmp.
            shutil.rmtree(cwd)

    ended = datetime.now(timezone.utc).isoformat()
    load_after = read_loadavg()
    mem_after = read_mem_mib()
    quiet_after = wait_for_quiet_core(core, max_sib_busy, max_tries=1)

    summary = {}
    for cfg in configs:
        cid = cfg["id"]
        sub = [x for x in rows if x["id"] == cid]
        st = summarize_ms([x["ns"] for x in sub])
        st["bytes"] = sub[0]["bytes"] if sub else 0
        st["binarySha256SetSize"] = len({x["binarySha256"] for x in sub})
        st["stdoutSha256"] = sub[0]["stdoutSha256"] if sub else ""
        st["linkMode"] = cfg.get("linkMode", "unknown")
        st["note"] = cfg.get("note", "")
        summary[cid] = st

    record = {
        "group": name,
        "core": core,
        "seed": seed,
        "warmup": warmup,
        "reps": reps,
        "started": started,
        "ended": ended,
        "loadBefore": load_before,
        "loadAfter": load_after,
        "memBeforeMiB": mem_before,
        "memAfterMiB": mem_after,
        "quietBefore": quiet_before,
        "quietAfter": quiet_after,
        "expectedStdout": expected_stdout,
        "summary": summary,
        "warmupRows": warmup_rows,
        "rows": rows,
    }
    out_file.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    shutil.rmtree(group_dir)
    parts = [f"{cid}={summary[cid]['p50Ms']}ms(Q1={summary[cid]['q1Ms']},Q3={summary[cid]['q3Ms']})" for cid in summary]
    print(f"DONE {name}: load {load_before[0]}->{load_after[0]} | " + " | ".join(parts), flush=True)
    return record


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--amu", required=True)
    ap.add_argument("--amu-commit", required=True)
    ap.add_argument("--clang", default="/usr/bin/clang")
    ap.add_argument("--gcc", default="/usr/bin/gcc")
    ap.add_argument("--rustc", required=True)
    ap.add_argument("--projects", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--work", required=True)
    ap.add_argument("--core", type=int, default=-1)
    ap.add_argument("--warmup", type=int, default=2)
    ap.add_argument("--reps", type=int, default=24)
    ap.add_argument("--max-sib-busy", type=float, default=15.0)
    ap.add_argument("--seed", type=int, default=20261225)
    args = ap.parse_args()

    amu = pathlib.Path(args.amu).resolve()
    clang = pathlib.Path(args.clang).resolve()
    gcc = pathlib.Path(args.gcc).resolve()
    rustc = pathlib.Path(args.rustc).resolve()
    projects_dir = pathlib.Path(args.projects).resolve()
    out_dir = pathlib.Path(args.out).resolve()
    work_root = pathlib.Path(args.work).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    work_root.mkdir(parents=True, exist_ok=True)

    initial_busy = sample_cpu_busy(1.5)
    core = args.core if args.core >= 0 else pick_quiet_core(initial_busy)
    print(f"Selected CPU core={core} (initial cpu{core}={initial_busy.get(f'cpu{core}')}%)", flush=True)

    rust_sysroot = cmd_stdout([str(rustc), "--print", "sysroot"])
    driver_files = sorted(pathlib.Path(rust_sysroot, "lib").glob("librustc_driver-*.so"))
    driver_sha = sha256_file(driver_files[0]) if driver_files else ""

    env_meta = {
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "os": platform.platform(),
        "kernel": platform.release(),
        "arch": platform.machine(),
        "logicalCpus": os.cpu_count(),
        "cpuModel": next((l.split(":", 1)[1].strip() for l in pathlib.Path("/proc/cpuinfo").read_text().splitlines() if l.startswith("model name")), ""),
        "pinnedCore": core,
        "coreSiblings": pathlib.Path(f"/sys/devices/system/cpu/cpu{core}/topology/thread_siblings_list").read_text().strip(),
        "initialBusyPct": initial_busy,
        "initialLoadavg": read_loadavg(),
        "initialMemMiB": read_mem_mib(),
        "warmup": args.warmup,
        "reps": args.reps,
        "seed": args.seed,
        "amuCommit": args.amu_commit,
        "amuVersion": cmd_stdout([str(amu), "--version"]),
        "amuSha256": sha256_file(amu),
        "clangVersion": cmd_stdout([str(clang), "--version"]).splitlines()[0],
        "clangSha256": sha256_file(clang),
        "gccVersion": cmd_stdout([str(gcc), "--version"]).splitlines()[0],
        "gccSha256": sha256_file(gcc),
        "rustcVersion": cmd_stdout([str(rustc), "-Vv"]),
        "rustcSha256": sha256_file(rustc),
        "rustcDriverSha256": driver_sha,
        "pythonVersion": platform.python_version(),
        "scriptSha256": sha256_file(pathlib.Path(__file__).resolve()),
        "quantiles": "p50 averages middle two for even n; q1/q3 linear interpolation (n-1)*q; p95 ceil(0.95*n)-1 (matching native-dev-20261221)",
    }
    (out_dir / "environment.json").write_text(json.dumps(env_meta, indent=2) + "\n", encoding="utf-8")

    env_base = {
        "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "LC_ALL": "C",
    }

    # 1. Single-file workloads (identical .kotoba inputs to docs/benchmarks/native-dev-20261221)
    single_workloads = [
        ("chain-128", 128, False),
        ("chain-1024", 1024, False),
        ("independent-1024", 1024, True),
        ("chain-4096", 4096, False),
    ]
    source_hashes = {}
    for w_idx, (wname, n, fan) in enumerate(single_workloads):
        src = generate_single_file(n, fan=fan)
        source_hashes[wname] = {
            "expectedStdout": src["expected"],
            "kotobaSha256": sha256_bytes(src["kotoba"].encode("utf-8")),
            "cSha256": sha256_bytes(src["c"].encode("utf-8")),
            "rsSha256": sha256_bytes(src["rs"].encode("utf-8")),
            "kotobaBytes": len(src["kotoba"].encode("utf-8")),
            "cBytes": len(src["c"].encode("utf-8")),
            "rsBytes": len(src["rs"].encode("utf-8")),
        }

        def make_setup(s: dict[str, str]):
            def _setup(cwd: pathlib.Path, cfg: dict):
                lang = cfg["lang"]
                fn = {"amu": "input.kotoba", "c": "input.c", "rs": "input.rs"}[lang]
                (cwd / fn).write_text(s[lang if lang != "amu" else "kotoba"], encoding="utf-8")
            return _setup

        cfgs = [
            {"id": "amu-default", "lang": "amu", "linkMode": "static-loaderless", "note": "no -O0/-O2 flag on Linux", "cmd": lambda cwd, out: [str(amu), "compile", "input.kotoba", "-o", str(out)]},
            {"id": "clang-default", "lang": "c", "linkMode": "dynamic-glibc", "cmd": lambda cwd, out: [str(clang), "-std=c17", "input.c", "-o", str(out)]},
            {"id": "clang-O0", "lang": "c", "linkMode": "dynamic-glibc", "cmd": lambda cwd, out: [str(clang), "-std=c17", "-O0", "input.c", "-o", str(out)]},
            {"id": "clang-O2", "lang": "c", "linkMode": "dynamic-glibc", "cmd": lambda cwd, out: [str(clang), "-std=c17", "-O2", "input.c", "-o", str(out)]},
            {"id": "gcc-default", "lang": "c", "linkMode": "dynamic-glibc", "cmd": lambda cwd, out: [str(gcc), "-std=c17", "input.c", "-o", str(out)]},
            {"id": "gcc-O0", "lang": "c", "linkMode": "dynamic-glibc", "cmd": lambda cwd, out: [str(gcc), "-std=c17", "-O0", "input.c", "-o", str(out)]},
            {"id": "gcc-O2", "lang": "c", "linkMode": "dynamic-glibc", "cmd": lambda cwd, out: [str(gcc), "-std=c17", "-O2", "input.c", "-o", str(out)]},
            {"id": "rustc-default", "lang": "rs", "linkMode": "dynamic-glibc", "note": "default opt-level=0", "cmd": lambda cwd, out: [str(rustc), "--edition=2021", "input.rs", "-o", str(out)]},
            {"id": "rustc-O2", "lang": "rs", "linkMode": "dynamic-glibc", "cmd": lambda cwd, out: [str(rustc), "--edition=2021", "-C", "opt-level=2", "input.rs", "-o", str(out)]},
        ]
        run_group(
            name=wname,
            configs=cfgs,
            setup_fn=make_setup(src),
            expected_stdout=src["expected"],
            core=core,
            warmup=args.warmup,
            reps=args.reps,
            seed=args.seed + w_idx,
            work_root=work_root,
            out_file=out_dir / f"{wname}.json",
            max_sib_busy=args.max_sib_busy,
            env_base=env_base,
        )

    # 2. Static-link reference on chain-1024 (amu outputs static loaderless ELF64; compare clang/gcc -static)
    src_1024 = generate_single_file(1024, fan=False)
    def setup_1024(cwd: pathlib.Path, cfg: dict):
        fn = "input.kotoba" if cfg["lang"] == "amu" else "input.c"
        (cwd / fn).write_text(src_1024["kotoba" if cfg["lang"] == "amu" else "c"], encoding="utf-8")

    static_cfgs = [
        {"id": "amu-default", "lang": "amu", "linkMode": "static-loaderless", "cmd": lambda cwd, out: [str(amu), "compile", "input.kotoba", "-o", str(out)]},
        {"id": "clang-static-O0", "lang": "c", "linkMode": "static-glibc", "cmd": lambda cwd, out: [str(clang), "-std=c17", "-static", "-O0", "input.c", "-o", str(out)]},
        {"id": "clang-static-O2", "lang": "c", "linkMode": "static-glibc", "cmd": lambda cwd, out: [str(clang), "-std=c17", "-static", "-O2", "input.c", "-o", str(out)]},
        {"id": "gcc-static-O0", "lang": "c", "linkMode": "static-glibc", "cmd": lambda cwd, out: [str(gcc), "-std=c17", "-static", "-O0", "input.c", "-o", str(out)]},
        {"id": "gcc-static-O2", "lang": "c", "linkMode": "static-glibc", "cmd": lambda cwd, out: [str(gcc), "-std=c17", "-static", "-O2", "input.c", "-o", str(out)]},
    ]
    run_group(
        name="chain-1024-static-ref",
        configs=static_cfgs,
        setup_fn=setup_1024,
        expected_stdout=src_1024["expected"],
        core=core,
        warmup=args.warmup,
        reps=args.reps,
        seed=args.seed + 50,
        work_root=work_root,
        out_file=out_dir / "chain-1024-static-ref.json",
        max_sib_busy=args.max_sib_busy,
        env_base=env_base,
    )

    (out_dir / "single-file-sources.json").write_text(json.dumps(source_hashes, indent=2) + "\n", encoding="utf-8")

    # 3. Multi-module projects (real-projects-20261221/projects)
    proj_specs = [
        ("syntax-conv", "kotoba/kotoba/compiler/refactor/syntax_conv.kotoba", ["c/cst.c", "c/syntax_conv.c"], "rust/src/main.rs"),
        ("refactor-suite", "kotoba/refactor_suite/entry.kotoba", ["c/cst.c", "c/syntax_conv.c", "c/test_conv.c", "c/entry.c"], "rust/src/main.rs"),
        ("ksl-manifest", "kotoba/ksl_bench/entry.kotoba", ["c/sha256.c", "c/posix_path.c", "c/source_path.c", "c/ksl_lock.c", "c/entry.c"], "rust/src/main.rs"),
    ]
    amu_mm_status = {}
    for p_idx, (pname, kentry_rel, csrcs, rmain) in enumerate(proj_specs):
        pdir = projects_dir / pname
        expected_stdout = json.loads((pdir / "expected.json").read_text(encoding="utf-8"))["stdout"]["base"]
        kroot = pdir / "kotoba"
        kentry = pdir / kentry_rel
        lock_txt, lock_sha = make_ksl2_lock(kroot, kentry)
        lock_path = work_root / f"{pname}.ksl2"
        lock_path.write_text(lock_txt, encoding="utf-8")

        # Record exact Amu Linux x86_64 multi-module behavior (do NOT alter tool).
        probes = []
        for label, extra_env, cmd in [
            ("compile-source-path", {}, [str(amu), "compile", str(kentry), "--source-path", str(kroot), "-o", str(work_root / f"{pname}.sp")]),
            ("compile-source-lock-default", {"KEXE_CAP_RESOURCES_35": str(work_root.parent)}, [str(amu), "compile", str(kentry), "--source-lock", str(lock_path), "--source-lock-sha256", lock_sha, "-o", str(work_root / f"{pname}.ld")]),
            ("compile-source-lock-static", {"KEXE_CAP_RESOURCES_35": str(work_root.parent)}, [str(amu), "compile", str(kentry), "--target", "x86_64-linux", "--format", "static", "--source-lock", str(lock_path), "--source-lock-sha256", lock_sha, "--output", str(work_root / f"{pname}.elf")]),
            ("compile-source-lock-kx64-v1", {"KEXE_CAP_RESOURCES_35": str(work_root.parent)}, [str(amu), "compile", str(kentry), "--target", "x86_64-linux", "--format", "kx64-v1", "--source-lock", str(lock_path), "--source-lock-sha256", lock_sha, "--output", str(work_root / f"{pname}.kx64")]),
            ("check-source-lock", {"KEXE_CAP_RESOURCES_35": str(work_root.parent)}, [str(amu), "check", str(kentry), "--source-lock", str(lock_path), "--source-lock-sha256", lock_sha]),
        ]:
            out_cand = pathlib.Path(cmd[-1])
            if out_cand.name.startswith(pname + ".") and out_cand.exists():
                out_cand.unlink()
            env = dict(env_base)
            env.update(extra_env)
            ns, sp = run_pinned(core, cmd, work_root, env=env, timeout_s=60)
            sz = out_cand.stat().st_size if (out_cand.name.startswith(pname + ".") and out_cand.exists()) else 0
            if out_cand.name.startswith(pname + ".") and out_cand.exists():
                out_cand.unlink()
            probes.append({
                "probe": label,
                "envKeys": sorted(extra_env.keys()),
                "rc": sp.returncode,
                "ms": round(ns / 1e6, 3),
                "bytes": sz,
                "stdout": sp.stdout.strip(),
                "stderr": sp.stderr.strip(),
            })
        amu_mm_status[pname] = {"lockSha256": lock_sha, "probes": probes}

        def make_proj_setup(src_proj: pathlib.Path):
            def _setup(cwd: pathlib.Path, cfg: dict):
                shutil.copytree(src_proj / ("c" if cfg["lang"] == "c" else "rust"), cwd / ("c" if cfg["lang"] == "c" else "rust"))
            return _setup

        def make_c_cmd(c_bin: pathlib.Path, flags: list[str], srcs: list[str]):
            return lambda cwd, out: [str(c_bin), "-std=c17"] + flags + srcs + ["-o", str(out)]

        def make_r_cmd(flags: list[str], main_rs: str):
            return lambda cwd, out: [str(rustc), "--edition=2021"] + flags + [main_rs, "-o", str(out)]

        mm_cfgs = [
            {"id": "clang-default", "lang": "c", "linkMode": "dynamic-glibc", "cmd": make_c_cmd(clang, [], csrcs)},
            {"id": "clang-O0", "lang": "c", "linkMode": "dynamic-glibc", "cmd": make_c_cmd(clang, ["-O0"], csrcs)},
            {"id": "clang-O2", "lang": "c", "linkMode": "dynamic-glibc", "cmd": make_c_cmd(clang, ["-O2"], csrcs)},
            {"id": "gcc-default", "lang": "c", "linkMode": "dynamic-glibc", "cmd": make_c_cmd(gcc, [], csrcs)},
            {"id": "gcc-O0", "lang": "c", "linkMode": "dynamic-glibc", "cmd": make_c_cmd(gcc, ["-O0"], csrcs)},
            {"id": "gcc-O2", "lang": "c", "linkMode": "dynamic-glibc", "cmd": make_c_cmd(gcc, ["-O2"], csrcs)},
            {"id": "rustc-default", "lang": "rs", "linkMode": "dynamic-glibc", "note": "default opt-level=0", "cmd": make_r_cmd([], rmain)},
            {"id": "rustc-O2", "lang": "rs", "linkMode": "dynamic-glibc", "cmd": make_r_cmd(["-C", "opt-level=2"], rmain)},
        ]
        # Note: add non-executable kx64-v1 / check timing in separate ref group if probe succeeded
        run_group(
            name=f"multimod-{pname}",
            configs=mm_cfgs,
            setup_fn=make_proj_setup(pdir),
            expected_stdout=expected_stdout,
            core=core,
            warmup=args.warmup,
            reps=args.reps,
            seed=args.seed + 100 + p_idx,
            work_root=work_root,
            out_file=out_dir / f"multimod-{pname}.json",
            max_sib_busy=args.max_sib_busy,
            env_base=env_base,
        )

        # Optional reference timing for Amu non-executable kx64-v1 and check under KEXE_CAP_RESOURCES_35
        kx_ok = any(p["probe"] == "compile-source-lock-kx64-v1" and p["rc"] == 0 for p in probes)
        chk_ok = any(p["probe"] == "check-source-lock" and p["rc"] == 0 for p in probes)
        ref_cfgs = []
        if chk_ok:
            ref_cfgs.append({
                "id": "amu-check-ksl2",
                "lang": "amu",
                "run": False,
                "linkMode": "check-only",
                "note": "typecheck only with KEXE_CAP_RESOURCES_35 + KSL2",
                "env": {"KEXE_CAP_RESOURCES_35": str(work_root.parent)},
                "cmd": lambda cwd, out, e=str(kentry), l=str(lock_path), s=lock_sha: [str(amu), "check", e, "--source-lock", l, "--source-lock-sha256", s],
            })
        if kx_ok:
            ref_cfgs.append({
                "id": "amu-kx64-v1-ksl2",
                "lang": "amu",
                "run": False,
                "linkMode": "raw-kx64-v1-non-elf",
                "note": "non-executable KX64V1 payload (not ELF64) with KEXE_CAP_RESOURCES_35 + KSL2",
                "env": {"KEXE_CAP_RESOURCES_35": str(work_root.parent)},
                "cmd": lambda cwd, out, e=str(kentry), l=str(lock_path), s=lock_sha: [str(amu), "compile", e, "--target", "x86_64-linux", "--format", "kx64-v1", "--source-lock", l, "--source-lock-sha256", s, "--output", str(out)],
            })
        if ref_cfgs:
            run_group(
                name=f"multimod-{pname}-amu-ref",
                configs=ref_cfgs,
                setup_fn=lambda cwd, cfg: None,
                expected_stdout=None,
                core=core,
                warmup=args.warmup,
                reps=args.reps,
                seed=args.seed + 200 + p_idx,
                work_root=work_root,
                out_file=out_dir / f"multimod-{pname}-amu-ref.json",
                max_sib_busy=args.max_sib_busy,
                env_base=env_base,
            )

    (out_dir / "multimod-amu-status.json").write_text(json.dumps(amu_mm_status, indent=2) + "\n", encoding="utf-8")
    print("ALL_GROUPS_COMPLETE", flush=True)


if __name__ == "__main__":
    main()
