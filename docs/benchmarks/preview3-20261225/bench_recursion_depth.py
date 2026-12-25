#!/usr/bin/env python3
"""Measure max non-tail recursion depth for `amu run` on macOS or Linux x86-64.

Program:
  (ns depth (:export [main]))
  (defn- down [n :i64] :i64 (if (= n 0) 0 (+ 1 (down (- n 1)))))
  (defn main [] :i64 (down N))

Uses exponential bracket + binary search to find the exact largest N that
exits 0 and prints N, then records N + 1 output/exit code.
"""
import json
import os
import pathlib
import platform
import subprocess
import sys
import tempfile
from datetime import datetime, timezone


def probe(amu: str, tmp: pathlib.Path, home: pathlib.Path, n: int, nice19: bool) -> dict:
    src = f"(ns depth (:export [main]))\n(defn- down [n :i64] :i64 (if (= n 0) 0 (+ 1 (down (- n 1)))))\n(defn main [] :i64 (down {n}))\n"
    fp = tmp / "depth.kotoba"
    fp.write_text(src, encoding="utf-8")
    env = {"HOME": str(home), "PATH": "/usr/bin:/bin", "TMPDIR": str(tmp)}
    cmd = (["nice", "-n", "19"] if nice19 else []) + [amu, "run", str(fp)]
    try:
        p = subprocess.run(cmd, cwd=str(tmp), env=env, capture_output=True, text=True, timeout=30)
        ok = (p.returncode == 0 and p.stdout.strip() == str(n))
        return {"n": n, "ok": ok, "rc": p.returncode, "stdout": p.stdout, "stderr": p.stderr}
    except subprocess.TimeoutExpired:
        return {"n": n, "ok": False, "rc": "timeout", "stdout": "", "stderr": ""}


def main() -> None:
    amu = os.path.abspath(sys.argv[1])
    out_json = pathlib.Path(sys.argv[2])
    nice19 = ("--nice19" in sys.argv[3:])
    hi_cap = 16_000_000

    with tempfile.TemporaryDirectory(prefix="amu-depth-") as td:
        tmp = pathlib.Path(td)
        home = tmp / "home"
        home.mkdir(mode=0o700)
        ver = subprocess.check_output([amu, "--version"], text=True).strip()
        history = []

        lo = 1
        hi = 1000
        while hi <= hi_cap:
            r = probe(amu, tmp, home, hi, nice19)
            history.append(r)
            print(f"bracket n={hi}: ok={r['ok']} rc={r['rc']} out={r['stdout'].strip()!r} err={r['stderr'].strip()!r}", flush=True)
            if not r["ok"]:
                break
            lo = hi
            hi *= 2

        if hi > hi_cap:
            raise RuntimeError(f"Did not fail up to {hi_cap}")

        fail_res = history[-1]
        while lo + 1 < hi:
            mid = (lo + hi) // 2
            r = probe(amu, tmp, home, mid, nice19)
            history.append(r)
            print(f"search  n={mid}: ok={r['ok']} rc={r['rc']}", flush=True)
            if r["ok"]:
                lo = mid
            else:
                hi = mid
                fail_res = r

        step_plus_1 = probe(amu, tmp, home, lo + 1, nice19)
        history.append(step_plus_1)
        result = {
            "schema": "amu.preview3-recursion-depth.v1",
            "measured_at_utc": datetime.now(timezone.utc).isoformat(),
            "amu_version": ver,
            "platform": platform.platform(),
            "machine": platform.machine(),
            "nice_19": nice19,
            "max_ok_n": lo,
            "rounded_down_1000": (lo // 1000) * 1000,
            "fail_at_n": lo + 1,
            "fail_rc": step_plus_1["rc"],
            "fail_stdout": step_plus_1["stdout"],
            "fail_stderr": step_plus_1["stderr"],
            "probes": history,
        }
        out_json.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
        print(json.dumps({k: v for k, v in result.items() if k != "probes"}, indent=2))


if __name__ == "__main__":
    main()
