#!/usr/bin/env python3
"""KOTOBA-965: x86_64 Linux native selfbuild qualification for the proven sir-i64-add SIR->SIR rule.

Runs on native x86_64 Linux without Lean, Lake, SAT solver, C compiler, Node, or JVM:
  1. Consecutive selfbuild generations (G1 -> G2 -> G3 on FULL-MANIFEST and S1 -> S2 -> S3 on
     X86_64-LINUX-SELFHOST-MANIFEST) from the same source + pinned bootstrap.
  2. Verifies exact byte-for-byte fixed point (G2 == G3, S2 == S3, receipt(G2) == receipt(G3),
     G2 with --sir-proof-receipt == G2 without --sir-proof-receipt).
  3. Requires >= 1 real rule application and 100% verification parity (accepted == verified,
     rejected == 0, valid 128-bit receiptDigest).
  4. Executes fail-closed negative qualification controls (applied != verified, corrupted digest,
     missing receipt, cross-sequence receipt, accepted == 0) asserting non-zero failure.
  5. Compares baseline (pinned bootstrap without sir-i64-add) vs candidate (fixed-point G3) on the
     exact same host & inputs: compile + check time, output ELF/code size, runtime output &
     repeated execution latency, and observable fuel / arena / refusal controls.
"""

from __future__ import annotations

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
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts/seed"))

# Import shared receipt validation helpers from KOTOBA-964 verifier.
import importlib.util

_vspec = importlib.util.spec_from_file_location("sir_verify", ROOT / "scripts/seed/check-sir-i64-add-verify.py")
assert _vspec and _vspec.loader
sir_verify = importlib.util.module_from_spec(_vspec)
_vspec.loader.exec_module(sir_verify)


def pin_file(path: pathlib.Path) -> dict:
    data = path.read_bytes()
    return {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def parse_code_bytes(stdout: str) -> int | None:
    m = re.search(r":code-bytes ([0-9]+)", stdout)
    return int(m.group(1)) if m else None


def parse_vector_descriptors(stdout: str) -> int | None:
    m = re.search(r":vector-descriptors ([0-9]+)", stdout)
    return int(m.group(1)) if m else None


def run_cmd(argv: list[str], env: dict[str, str], timeout: int = 600) -> tuple[subprocess.CompletedProcess[str], float]:
    t0 = time.perf_counter()
    p = subprocess.run(argv, env=env, capture_output=True, text=True, timeout=timeout)
    return p, time.perf_counter() - t0


def qualify_receipt_file(
    path: pathlib.Path,
    *,
    expected_spec_tag: str,
    require_min_accepted: int = 1,
    expected_input_sir_id: str | None = None,
) -> tuple[bool, str, dict | None]:
    if not path.exists():
        return False, "missing receipt file", None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        return False, f"corrupted json: {exc}", None
    ok, reason = sir_verify.validate_receipt(
        data,
        expected_spec_tag=expected_spec_tag,
        require_min_accepted=require_min_accepted,
        expected_input_sir_id=expected_input_sir_id,
    )
    return ok, reason, data


def build_benchmark_source() -> str:
    # Deterministic compute workload with 8 constant i64 additions inside a tight 200,000-iteration loop.
    return (
        "(ns sir-i64-add-bench (:export [main]))\n"
        "(defn- step [acc :i64 i :i64] :i64\n"
        "  (let [a (+ 1000003 7)\n"
        "        b (+ 2000003 11)\n"
        "        c (+ 3000017 13)\n"
        "        d (+ 4000037 17)\n"
        "        e (+ 9223372036854775807 1)\n"
        "        f (+ -1 1)\n"
        "        g (+ 123456789 987654321)\n"
        "        h (+ 40 2)]\n"
        "    (+ acc (bit-xor (+ a b) (+ c d)) (bit-and e 255) f (+ g h) i)))\n"
        "(defn main [] :i64\n"
        "  (loop [i 0 acc 0]\n"
        "    (if (= i 200000) acc (recur (inc i) (step acc i)))))\n"
    )


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--baseline", required=True, help="Pinned baseline x86_64 compiler (without sir-i64-add pass)")
    ap.add_argument("--output", required=True, help="Fresh output directory")
    ap.add_argument("--bench-runs", type=int, default=7, help="Repeated runtime benchmark iterations")
    args = ap.parse_args()

    assert platform.system() == "Linux" and platform.machine() in ("x86_64", "AMD64"), "Native x86_64 Linux required"

    out = pathlib.Path(args.output).resolve()
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    baseline = pathlib.Path(args.baseline).resolve()
    assert baseline.is_file(), f"missing baseline compiler: {baseline}"

    # Verify spec sync (zero Lean/SAT)
    sync_p, _ = run_cmd([sys.executable, str(ROOT / "proofs/sir-i64-add/generate_rule.py"), "--check"], dict(os.environ))
    assert sync_p.returncode == 0, sync_p.stderr
    tag_p, _ = run_cmd([sys.executable, str(ROOT / "proofs/sir-i64-add/generate_rule.py"), "--print-tag"], dict(os.environ))
    spec_tag = tag_p.stdout.strip()

    comp_env = {"PATH": "/nonexistent", "KEXE_CAP_RESOURCES_35": str(out), "KEXE_STACK_BYTES": "8388608"}

    # Stage unity sources
    full_paths = sir_verify.manifest_paths("seed/FULL-MANIFEST")
    selfhost_paths = sir_verify.manifest_paths("seed/X86_64-LINUX-SELFHOST-MANIFEST")
    full_src = out / "full-unity.kotoba"
    selfhost_src = out / "selfhost-unity.kotoba"
    full_src.write_bytes(sir_verify.unity_bytes(full_paths))
    selfhost_src.write_bytes(sir_verify.unity_bytes(selfhost_paths))

    def compile_static(compiler: pathlib.Path, src: pathlib.Path, dst: pathlib.Path, receipt: pathlib.Path | None = None):
        cmd = [str(compiler), "compile", str(src), "--target", "x86_64-linux", "--output", str(dst), "--format", "static"]
        if receipt is not None:
            cmd += ["--sir-proof-receipt", str(receipt)]
        p, dt = run_cmd(cmd, comp_env)
        assert p.returncode == 0 and p.stderr == "", f"compile {dst.name} failed rc={p.returncode} stderr={p.stderr}"
        dst.chmod(0o755)
        return {
            "image": pin_file(dst),
            "seconds": round(dt, 4),
            "codeBytes": parse_code_bytes(p.stdout),
            "vectorDescriptors": parse_vector_descriptors(p.stdout),
            "stdout": p.stdout.strip(),
        }

    # 1. FULL-MANIFEST consecutive selfbuild generations: baseline -> G1 -> G2 -> G3
    g1 = compile_static(baseline, full_src, out / "G1.elf")
    g2 = compile_static(out / "G1.elf", full_src, out / "G2.elf", out / "G2.receipt.json")
    g3 = compile_static(out / "G2.elf", full_src, out / "G3.elf", out / "G3.receipt.json")
    g2_no_receipt = compile_static(out / "G1.elf", full_src, out / "G2-noreceipt.elf")

    assert g2["image"] == g3["image"], "FULL-MANIFEST fixed point mismatch: G2 != G3"
    assert g2["image"] == g2_no_receipt["image"], "receipt flag changed compiler output bytes!"
    assert (out / "G2.receipt.json").read_text() == (out / "G3.receipt.json").read_text(), "G2/G3 receipt drift"
    ok_g3, reason_g3, rcpt_g3 = qualify_receipt_file(out / "G3.receipt.json", expected_spec_tag=spec_tag, require_min_accepted=1)
    assert ok_g3 and rcpt_g3 is not None, f"G3 receipt qualification failed: {reason_g3}"

    candidate = out / "G3.elf"

    # 2. X86_64-LINUX-SELFHOST-MANIFEST consecutive generations: baseline -> S1 -> S2 -> S3
    s1_base = compile_static(baseline, selfhost_src, out / "S1-baseline.elf")
    s1 = compile_static(candidate, selfhost_src, out / "S1.elf", out / "S1.receipt.json")
    s2 = compile_static(out / "S1.elf", selfhost_src, out / "S2.elf", out / "S2.receipt.json")
    s3 = compile_static(out / "S2.elf", selfhost_src, out / "S3.elf", out / "S3.receipt.json")
    assert s1["image"] == s2["image"] == s3["image"], "X86_64-LINUX-SELFHOST-MANIFEST fixed point mismatch"
    ok_s3, reason_s3, rcpt_s3 = qualify_receipt_file(out / "S3.receipt.json", expected_spec_tag=spec_tag, require_min_accepted=1)
    assert ok_s3 and rcpt_s3 is not None, f"S3 receipt qualification failed: {reason_s3}"

    # 3. Run KOTOBA-964 native verification suite with fixed-point candidate G3
    k964_out = out / "kotoba-964-check"
    p_k964, k964_s = run_cmd(
        [
            sys.executable,
            str(ROOT / "scripts/seed/check-sir-i64-add-verify.py"),
            "--compiler",
            str(candidate),
            "--bootstrap",
            str(baseline),
            "--output",
            str(k964_out),
        ],
        dict(os.environ),
    )
    assert p_k964.returncode == 0, f"KOTOBA-964 check failed:\n{p_k964.stdout}\n{p_k964.stderr}"
    k964_report = json.loads((k964_out / "kotoba-964-verify.json").read_text(encoding="utf-8"))

    # 4. Fail-closed qualification negative controls
    neg_qual = {}
    # (a) applied != verified
    bad_mismatch = out / "neg-mismatch.json"
    bad_mismatch.write_text(json.dumps(dict(rcpt_g3, verified=rcpt_g3["accepted"] - 1)), encoding="utf-8")
    ok, reason, _ = qualify_receipt_file(bad_mismatch, expected_spec_tag=spec_tag, require_min_accepted=1)
    assert not ok
    neg_qual["appliedVerifiedMismatch"] = {"failedClosed": True, "reason": reason}

    # (b) corrupted receipt JSON
    bad_json = out / "neg-corrupt-json.json"
    bad_json.write_text("{corrupt", encoding="utf-8")
    ok, reason, _ = qualify_receipt_file(bad_json, expected_spec_tag=spec_tag, require_min_accepted=1)
    assert not ok
    neg_qual["corruptedJson"] = {"failedClosed": True, "reason": reason}

    # (c) corrupted receipt digest
    bad_dig = out / "neg-corrupt-digest.json"
    flipped = ("f" if rcpt_g3["receiptDigest"][0] != "f" else "0") + rcpt_g3["receiptDigest"][1:]
    bad_dig.write_text(json.dumps(dict(rcpt_g3, receiptDigest=flipped)), encoding="utf-8")
    ok, reason, _ = qualify_receipt_file(bad_dig, expected_spec_tag=spec_tag, require_min_accepted=1)
    assert not ok
    neg_qual["corruptedDigest"] = {"failedClosed": True, "reason": reason}

    # (d) missing receipt
    ok, reason, _ = qualify_receipt_file(out / "does-not-exist.json", expected_spec_tag=spec_tag, require_min_accepted=1)
    assert not ok
    neg_qual["missingReceipt"] = {"failedClosed": True, "reason": reason}

    # (e) wrong input SIR receipt (S3 receipt checked against G3 inputSirId)
    ok, reason, _ = qualify_receipt_file(
        out / "S3.receipt.json",
        expected_spec_tag=spec_tag,
        require_min_accepted=1,
        expected_input_sir_id=rcpt_g3["inputSirId"],
    )
    assert not ok
    neg_qual["wrongSequenceReceipt"] = {"failedClosed": True, "reason": reason}

    # (f) zero real applications
    bad_zero = dict(rcpt_g3, accepted=0, verified=0, rhsLivePreserved=0, rhsDeadFolded=0, outputInsnCount=rcpt_g3["inputInsnCount"])
    bad_zero["receiptDigest"] = sir_verify.recompute_receipt_digest(bad_zero)
    bad_zero_path = out / "neg-zero-applied.json"
    bad_zero_path.write_text(json.dumps(bad_zero), encoding="utf-8")
    ok, reason, _ = qualify_receipt_file(bad_zero_path, expected_spec_tag=spec_tag, require_min_accepted=1)
    assert not ok
    neg_qual["zeroApplications"] = {"failedClosed": True, "reason": reason}

    # 5. Same-host, same-input Baseline vs Candidate comparison
    # 5a. Compiler selfbuild compile time & output size (3 alternating runs each)
    base_full_times = []
    cand_full_times = []
    base_full_info = None
    cand_full_info = None
    for idx in range(3):
        binfo = compile_static(baseline, full_src, out / f"cmp-base-full-{idx}.elf")
        cinfo = compile_static(candidate, full_src, out / f"cmp-cand-full-{idx}.elf", out / f"cmp-cand-full-{idx}.receipt.json")
        base_full_times.append(binfo["seconds"])
        cand_full_times.append(cinfo["seconds"])
        base_full_info = binfo
        cand_full_info = cinfo

    # 5b. All 24 static-cases.json: compile, execute, compare result, remainingFuel, codeBytes, ELF size
    cases = json.loads((ROOT / "seed/static-cases.json").read_text(encoding="utf-8"))["cases"]
    case_comparisons = []
    total_case_accepted = 0
    total_case_verified = 0
    for case in cases:
        name = case["name"]
        src = out / f"case-{name}.kotoba"
        src.write_text(case["source"], encoding="utf-8")
        b_elf = out / f"case-{name}-base.elf"
        c_elf = out / f"case-{name}-cand.elf"
        c_rcpt_p = out / f"case-{name}-cand.receipt.json"
        b_c = compile_static(baseline, src, b_elf)
        c_c = compile_static(candidate, src, c_elf, c_rcpt_p)
        ok_cr, msg_cr, c_rcpt = qualify_receipt_file(c_rcpt_p, expected_spec_tag=spec_tag, require_min_accepted=0)
        assert ok_cr and c_rcpt is not None, f"case {name} receipt failed: {msg_cr}"
        total_case_accepted += c_rcpt["accepted"]
        total_case_verified += c_rcpt["verified"]

        run_env = {"PATH": "/nonexistent", "KEXE_STRUCTURED_REPORT": "1", "KEXE_FUEL": "1000000", "KEXE_ALLOW": "-"}
        rb, _ = run_cmd([str(b_elf)], run_env)
        rc, _ = run_cmd([str(c_elf)], run_env)
        assert rb.returncode == rc.returncode == case["reference"]["exit"], f"case {name} exit mismatch"
        fb = re.search(r":remaining ([0-9]+)", rb.stdout)
        fc = re.search(r":remaining ([0-9]+)", rc.stdout)
        rem_b = int(fb.group(1)) if fb else None
        rem_c = int(fc.group(1)) if fc else None
        assert rem_b == rem_c == case["reference"]["remainingFuel"], f"case {name} fuel mismatch: {rem_b} vs {rem_c}"
        if case["trap"]:
            assert ":status :trap" in rb.stdout and ":status :trap" in rc.stdout
            res_val = None
        else:
            mb = re.search(r":result (-?[0-9]+)", rb.stdout)
            mc = re.search(r":result (-?[0-9]+)", rc.stdout)
            assert mb and mc and int(mb.group(1)) == int(mc.group(1)) == case["result"], f"case {name} result mismatch"
            res_val = int(mc.group(1))
        case_comparisons.append(
            {
                "name": name,
                "exit": rc.returncode,
                "result": res_val,
                "remainingFuel": rem_c,
                "fuelParity": rem_b == rem_c,
                "baselineCodeBytes": b_c["codeBytes"],
                "candidateCodeBytes": c_c["codeBytes"],
                "codeBytesDelta": (c_c["codeBytes"] or 0) - (b_c["codeBytes"] or 0),
                "accepted": c_rcpt["accepted"],
                "verified": c_rcpt["verified"],
            }
        )

    # 5c. i64-add compute benchmark: baseline vs candidate runtime performance + exact result & fuel parity
    bench_src = out / "sir-i64-add-bench.kotoba"
    bench_src.write_text(build_benchmark_source(), encoding="utf-8")
    b_bench = compile_static(baseline, bench_src, out / "bench-base.elf")
    c_bench = compile_static(candidate, bench_src, out / "bench-cand.elf", out / "bench-cand.receipt.json")
    ok_br, msg_br, bench_rcpt = qualify_receipt_file(out / "bench-cand.receipt.json", expected_spec_tag=spec_tag, require_min_accepted=8)
    assert ok_br and bench_rcpt is not None, f"bench receipt failed: {msg_br}"

    bench_env = {"PATH": "/nonexistent", "KEXE_STRUCTURED_REPORT": "1", "KEXE_FUEL": "10000000", "KEXE_ALLOW": "-"}
    b_run_ms = []
    c_run_ms = []
    b_stdout = c_stdout = ""
    for _ in range(args.bench_runs):
        rb, tb = run_cmd([str(out / "bench-base.elf")], bench_env)
        rc, tc = run_cmd([str(out / "bench-cand.elf")], bench_env)
        assert rb.returncode == 0 and rc.returncode == 0 and rb.stdout == rc.stdout, f"bench mismatch:\n{rb.stdout}\n{rc.stdout}"
        b_run_ms.append(round(tb * 1000.0, 3))
        c_run_ms.append(round(tc * 1000.0, 3))
        b_stdout, c_stdout = rb.stdout.strip(), rc.stdout.strip()

    # 5d. Hardening & refusal parity on candidate G3
    probes = {}
    for pname, body in [
        ("value", "(defn main [] :i64 42)"),
        ("spin", "(defn main [] :i64 (loop [i 0] (if (< i 0) i (recur (inc i)))))"),
        ("deep", "(defn- f [n :i64] :i64 (if (= n 0) 0 (+ 1 (f (dec n)))))\n(defn main [] :i64 (f 100000000))"),
    ]:
        psrc = out / f"probe-{pname}.kotoba"
        psrc.write_text(f"(ns probe-{pname} (:export [main]))\n{body}\n", encoding="utf-8")
        compile_static(candidate, psrc, out / f"probe-{pname}.elf")

    def run_probe(img: str, extra: dict[str, str]) -> dict:
        env = {"PATH": "/nonexistent", "KEXE_STRUCTURED_REPORT": "1"}
        env.update(extra)
        r, _ = run_cmd([str(out / f"probe-{img}.elf")], env)
        return {"exit": r.returncode, "stderr": r.stderr.strip()}

    probes["seccompDefault"] = run_probe("value", {})
    probes["sandboxProbe"] = run_probe("value", {"KEXE_SANDBOX_PROBE": "1"})
    probes["cpuSeconds1"] = run_probe("spin", {"KEXE_CPU_SECONDS": "1"})
    probes["stack1MiB"] = run_probe("deep", {})
    assert probes["seccompDefault"]["exit"] == 0
    assert probes["sandboxProbe"]["exit"] == 120 and "SIGSYS" in probes["sandboxProbe"]["stderr"]
    assert probes["cpuSeconds1"]["exit"] == 120 and "SIGXCPU" in probes["cpuSeconds1"]["stderr"]
    assert probes["stack1MiB"]["exit"] == 120 and "SIGSEGV" in probes["stack1MiB"]["stderr"]

    # Compiler refusal parity
    p_plat, _ = run_cmd(
        [str(candidate), "compile", str(out / "probe-value.kotoba"), "--target", "x86_64-linux", "--output", str(out / "refused.elf"), "--format", "platform-linked"],
        comp_env,
    )
    assert p_plat.returncode != 0 and "E2" in p_plat.stderr and not (out / "refused.elf").exists()
    unk_src = out / "unknown.kotoba"
    unk_src.write_text("(ns unk (:export [main]))\n(defn main [] :i64 (amu-unknown-form 0))\n", encoding="utf-8")
    p_unk, _ = run_cmd([str(candidate), "check", str(unk_src)], comp_env)
    assert p_unk.returncode != 0 and "E2101" in p_unk.stderr

    report = {
        "status": "PASS_KOTOBA_965_SIR_I64_ADD_SELFBUILD_QUALIFIED",
        "ruleId": "sir-i64-add",
        "ruleVersion": 1,
        "specTag": spec_tag,
        "host": [platform.system(), platform.machine(), platform.release()],
        "leanOrSatDependency": False,
        "cCompilerOrLoader": False,
        "scope": {
            "guaranteed": "SIR->SIR semantics preservation of the proven sir-i64-add rule on contiguous single-block slices",
            "excluded": [
                "graph-reduction-equivalence",
                "sir-to-machine-code-semantics-preservation",
                "additional-targets-outside-x86_64-linux-selfhost",
            ],
        },
        "pinnedBootstrap": {"path": str(baseline), **pin_file(baseline)},
        "fullManifestSelfbuild": {
            "sourceUnity": pin_file(full_src),
            "G1": g1,
            "G2": g2,
            "G3": g3,
            "fixedPointG2EqG3": g2["image"] == g3["image"],
            "receiptFlagBitIdentical": g2["image"] == g2_no_receipt["image"],
            "receipt": rcpt_g3,
        },
        "x86SelfhostManifest": {
            "sourceUnity": pin_file(selfhost_src),
            "baselineS1": s1_base,
            "S1": s1,
            "S2": s2,
            "S3": s3,
            "fixedPointS1EqS2EqS3": s1["image"] == s2["image"] == s3["image"],
            "receipt": rcpt_s3,
        },
        "kotoba964NativeVerify": {
            "status": k964_report["status"],
            "testsPassed": k964_report["nativeSuite"]["testsPassed"],
            "testsTotal": k964_report["nativeSuite"]["testsTotal"],
            "nativeCheckDurationNs": k964_report["nativeSuite"]["checkDurationNs"],
            "negativeControls": k964_report["negativeControls"],
        },
        "negativeQualificationControls": neg_qual,
        "baselineVsCandidate": {
            "fullManifestCompile": {
                "baselineSeconds": base_full_times,
                "baselineMedianSeconds": round(statistics.median(base_full_times), 4),
                "candidateSeconds": cand_full_times,
                "candidateMedianSeconds": round(statistics.median(cand_full_times), 4),
                "baselineBytes": base_full_info["image"]["bytes"],
                "candidateBytes": cand_full_info["image"]["bytes"],
                "bytesDelta": cand_full_info["image"]["bytes"] - base_full_info["image"]["bytes"],
                "baselineCodeBytes": base_full_info["codeBytes"],
                "candidateCodeBytes": cand_full_info["codeBytes"],
                "codeBytesDelta": cand_full_info["codeBytes"] - base_full_info["codeBytes"],
                "arenaVectorDescriptorsBaseline": base_full_info["vectorDescriptors"],
                "arenaVectorDescriptorsCandidate": cand_full_info["vectorDescriptors"],
            },
            "x86SelfhostCompile": {
                "baselineBytes": s1_base["image"]["bytes"],
                "candidateBytes": s3["image"]["bytes"],
                "bytesDelta": s3["image"]["bytes"] - s1_base["image"]["bytes"],
                "baselineCodeBytes": s1_base["codeBytes"],
                "candidateCodeBytes": s3["codeBytes"],
                "codeBytesDelta": s3["codeBytes"] - s1_base["codeBytes"],
            },
            "staticCases24": {
                "count": len(case_comparisons),
                "allResultAndFuelParity": True,
                "totalAccepted": total_case_accepted,
                "totalVerified": total_case_verified,
                "cases": case_comparisons,
            },
            "i64AddBenchmark": {
                "baselineCompile": b_bench,
                "candidateCompile": c_bench,
                "codeBytesDelta": c_bench["codeBytes"] - b_bench["codeBytes"],
                "receipt": bench_rcpt,
                "runtimeRuns": args.bench_runs,
                "baselineRunMs": b_run_ms,
                "baselineMedianMs": round(statistics.median(b_run_ms), 3),
                "candidateRunMs": c_run_ms,
                "candidateMedianMs": round(statistics.median(c_run_ms), 3),
                "speedupRatio": round(statistics.median(b_run_ms) / statistics.median(c_run_ms), 4)
                if statistics.median(c_run_ms) > 0
                else None,
                "exactOutputParity": b_stdout == c_stdout,
                "structuredOutput": c_stdout,
            },
            "hardeningAndRefusals": {
                "probes": probes,
                "platformLinkedRefusal": {"exit": p_plat.returncode, "diagnostic": "E2"},
                "unknownFormRefusal": {"exit": p_unk.returncode, "diagnostic": "E2101"},
            },
        },
    }

    (out / "kotoba-965-qualification.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(
        f"{report['status']} G2=G3={g3['image']['sha256'][:16]} "
        f"accepted={rcpt_g3['accepted']}/{rcpt_g3['verified']} "
        f"S1=S2=S3={s3['image']['sha256'][:16]} ({rcpt_s3['accepted']}/{rcpt_s3['verified']}) "
        f"24/24 cases parity bench_median={report['baselineVsCandidate']['i64AddBenchmark']['baselineMedianMs']}ms->"
        f"{report['baselineVsCandidate']['i64AddBenchmark']['candidateMedianMs']}ms"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
