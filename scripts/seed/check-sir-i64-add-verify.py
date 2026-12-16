#!/usr/bin/env python3
"""KOTOBA-964: Native x86_64 Linux verification harness for the proven sir-i64-add SIR->SIR rule.

Runs without Lean, Lake, or any SAT solver. Verifies:
  1. Shared rule-spec sync (proofs/sir-i64-add/generate_rule.py --check).
  2. Native Kotoba verification binary (seed/tests/sir-i64-add-verify.kotoba) testing positive wraps,
     rhsLive=1 preservation, not-applicable/fuel/trap preservation, mutated output instruction/opcode
     rejection, cross-sequence receipt mismatch, missing verification, and native check latency (ns).
  3. End-to-end receipt verification on compiled witnesses and independent 128-bit digest verification.
  4. Mutant compiler control (sum + 1 bug injected into lw-sfa-fold-sum): native compiler MUST refuse
     fail-closed and emit no output binary.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parents[2]
MASK64 = 0xFFFFFFFFFFFFFFFF
SEED1 = 0x6C62272E07BB0142
SEED2 = 0x243F6A8885A308D3


def mix1(h: int, x: int) -> int:
    u = ((h ^ (x & MASK64)) * 1099511628211) & MASK64
    return (u ^ (u >> 31)) & MASK64


def mix2(h: int, x: int) -> int:
    u = ((h ^ (((x & MASK64) + 0x517CC1B727220A95) & MASK64)) * 6364136223846793005) & MASK64
    return (u ^ (u >> 29)) & MASK64


def recompute_receipt_digest(r: dict) -> str:
    inh1 = int(r["inputSirId"][:16], 16)
    inh2 = int(r["inputSirId"][16:], 16)
    outh1 = int(r["outputSirId"][:16], 16)
    outh2 = int(r["outputSirId"][16:], 16)
    spec_tag = int(r["specTag"], 16)
    fields = [
        int(r["ruleVersion"]),
        spec_tag,
        inh1,
        inh2,
        outh1,
        outh2,
        int(r["inputInsnCount"]),
        int(r["outputInsnCount"]),
        int(r["accepted"]),
        int(r["verified"]),
        int(r["rejected"]),
        int(r["notApplicable"]),
        int(r["rhsLivePreserved"]),
        int(r["rhsDeadFolded"]),
        1 if r["passVerified"] else 0,
    ]
    d1, d2 = SEED1, SEED2
    for v in fields:
        d1 = mix1(d1, v)
        d2 = mix2(d2, v)
    return f"{d1:016x}{d2:016x}"


def validate_receipt(
    r: dict,
    *,
    expected_spec_tag: str,
    require_min_accepted: int = 0,
    expected_input_sir_id: str | None = None,
) -> tuple[bool, str]:
    required = [
        "schema",
        "ruleId",
        "ruleVersion",
        "specTag",
        "inputSirId",
        "outputSirId",
        "inputInsnCount",
        "outputInsnCount",
        "accepted",
        "verified",
        "rejected",
        "notApplicable",
        "rhsLivePreserved",
        "rhsDeadFolded",
        "passVerified",
        "receiptDigest",
    ]
    for k in required:
        if k not in r:
            return False, f"missing field {k}"
    if r["schema"] != "amu.sir-i64-add-receipt.v1":
        return False, f"bad schema {r['schema']}"
    if r["ruleId"] != "sir-i64-add" or r["ruleVersion"] != 1:
        return False, f"bad rule identity {r['ruleId']} v{r['ruleVersion']}"
    if r["specTag"] != expected_spec_tag:
        return False, f"specTag mismatch {r['specTag']} != {expected_spec_tag}"
    if len(r["inputSirId"]) != 32 or len(r["outputSirId"]) != 32 or len(r["receiptDigest"]) != 32:
        return False, "malformed 128-bit hex field"
    if expected_input_sir_id is not None and r["inputSirId"] != expected_input_sir_id:
        return False, f"inputSirId mismatch {r['inputSirId']} != {expected_input_sir_id}"
    if not r["passVerified"]:
        return False, "passVerified is false"
    if r["rejected"] != 0:
        return False, f"rejected={r['rejected']} != 0"
    if r["accepted"] != r["verified"]:
        return False, f"accepted ({r['accepted']}) != verified ({r['verified']})"
    if r["accepted"] < require_min_accepted:
        return False, f"accepted ({r['accepted']}) < required ({require_min_accepted})"
    if r["accepted"] != r["rhsLivePreserved"] + r["rhsDeadFolded"]:
        return False, "accepted != rhsLivePreserved + rhsDeadFolded"
    expected_delta = 2 * r["rhsDeadFolded"] + r["rhsLivePreserved"]
    if r["inputInsnCount"] - r["outputInsnCount"] != expected_delta:
        return False, "instruction count delta mismatch"
    expected_digest = recompute_receipt_digest(r)
    if r["receiptDigest"] != expected_digest:
        return False, f"receiptDigest mismatch {r['receiptDigest']} != {expected_digest}"
    return True, "ok"


def manifest_paths(rel: str) -> list[str]:
    return [
        line.strip()
        for line in (ROOT / rel).read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.startswith("#")
    ]


def unity_bytes(paths: list[str], overrides: dict[str, bytes] | None = None) -> bytes:
    overrides = overrides or {}
    parts = []
    for p in paths:
        data = overrides[p] if p in overrides else (ROOT / p).read_bytes()
        parts.append(data + b"\n")
    return b"".join(parts)


def run_cmd(argv: list[str], env: dict[str, str], timeout: int = 300) -> tuple[subprocess.CompletedProcess[str], float]:
    t0 = time.perf_counter()
    proc = subprocess.run(argv, env=env, capture_output=True, text=True, timeout=timeout)
    dt = time.perf_counter() - t0
    return proc, dt


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--compiler", required=True, help="Candidate x86_64 static Amu compiler with sir-i64-add pass")
    ap.add_argument("--bootstrap", default=str(ROOT / "bin/amu-linux-x86_64"), help="Pinned bootstrap compiler")
    ap.add_argument("--output", required=True, help="Fresh output directory")
    args = ap.parse_args()

    out = pathlib.Path(args.output).resolve()
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    compiler = pathlib.Path(args.compiler).resolve()
    bootstrap = pathlib.Path(args.bootstrap).resolve()

    # 1. Shared spec sync check (no Lean invoked)
    sync_proc, sync_s = run_cmd([sys.executable, str(ROOT / "proofs/sir-i64-add/generate_rule.py"), "--check"], dict(os.environ))
    if sync_proc.returncode != 0:
        print(sync_proc.stdout, sync_proc.stderr, file=sys.stderr)
        return 1
    tag_proc, _ = run_cmd([sys.executable, str(ROOT / "proofs/sir-i64-add/generate_rule.py"), "--print-tag"], dict(os.environ))
    spec_tag = tag_proc.stdout.strip()

    comp_env = {"PATH": "/nonexistent", "KEXE_CAP_RESOURCES_35": str(out), "KEXE_STACK_BYTES": "8388608"}

    # 2. Assemble and compile native Kotoba verification binary (seed/tests/sir-i64-add-verify.kotoba)
    verify_mods = [
        "seed/00-ns.kotoba",
        "seed/01-mem.kotoba",
        "seed/02-io.kotoba",
        "seed/10-lex.kotoba",
        "seed/11-read.kotoba",
        "seed/19-decimal.kotoba",
        "seed/20-names.kotoba",
        "seed/21-check.kotoba",
        "seed/30-lower.kotoba",
        "seed/tests/sir-i64-add-verify.kotoba",
    ]
    verify_src = out / "sir-i64-add-verify-unity.kotoba"
    verify_src.write_bytes(unity_bytes(verify_mods))
    verify_elf = out / "sir-i64-add-verify.elf"
    verify_rcpt_path = out / "sir-i64-add-verify.receipt.json"
    p_comp, comp_s = run_cmd(
        [
            str(compiler),
            "compile",
            str(verify_src),
            "--target",
            "x86_64-linux",
            "--output",
            str(verify_elf),
            "--format",
            "static",
            "--sir-proof-receipt",
            str(verify_rcpt_path),
        ],
        comp_env,
    )
    assert p_comp.returncode == 0 and p_comp.stderr == "", f"compile verify binary failed: {p_comp.stderr}"
    verify_elf.chmod(0o755)

    p_run, run_s = run_cmd(
        [str(verify_elf)],
        {"PATH": "/nonexistent", "KEXE_ALLOW": "7,37,38,39", "KEXE_STACK_BYTES": "8388608"},
    )
    assert p_run.returncode == 0 and p_run.stderr == "", f"verify binary failed rc={p_run.returncode} stderr={p_run.stderr}"
    native_suite = json.loads(p_run.stdout.strip())
    assert native_suite["status"] == "PASS_SIR_I64_ADD_NATIVE_VERIFY"
    assert native_suite["testsPassed"] == native_suite["testsTotal"] == 8
    assert native_suite["specTag"] == spec_tag
    assert native_suite["leanOrSatDependency"] is False

    # 3. Compile witness.kotoba + second distinct witness to test receipt validation and negative controls
    w1_src = out / "witness.kotoba"
    shutil.copy2(ROOT / "proofs/sir-i64-add/witness.kotoba", w1_src)
    w1_elf = out / "witness.elf"
    w1_rcpt_path = out / "witness.receipt.json"
    p_w1, w1_comp_s = run_cmd(
        [
            str(compiler),
            "compile",
            str(w1_src),
            "--target",
            "x86_64-linux",
            "--output",
            str(w1_elf),
            "--format",
            "static",
            "--sir-proof-receipt",
            str(w1_rcpt_path),
        ],
        comp_env,
    )
    assert p_w1.returncode == 0 and p_w1.stderr == "", p_w1.stderr
    w1_elf.chmod(0o755)
    p_w1_run, _ = run_cmd(
        [str(w1_elf)],
        {"PATH": "/nonexistent", "KEXE_STRUCTURED_REPORT": "1", "KEXE_FUEL": "1000000", "KEXE_ALLOW": "-"},
    )
    assert p_w1_run.returncode == 0 and ":result 42" in p_w1_run.stdout, p_w1_run.stdout
    w1_rcpt = json.loads(w1_rcpt_path.read_text(encoding="utf-8"))
    ok_w1, msg_w1 = validate_receipt(w1_rcpt, expected_spec_tag=spec_tag, require_min_accepted=2)
    assert ok_w1, f"witness receipt invalid: {msg_w1}"

    # Second distinct sequence (same return 42, different constants)
    w2_src = out / "witness-other.kotoba"
    w2_src.write_text("(ns other (:export [main]))\n(defn main [] :i64 (+ 41 1))\n", encoding="utf-8")
    w2_elf = out / "witness-other.elf"
    w2_rcpt_path = out / "witness-other.receipt.json"
    p_w2, _ = run_cmd(
        [
            str(compiler),
            "compile",
            str(w2_src),
            "--target",
            "x86_64-linux",
            "--output",
            str(w2_elf),
            "--format",
            "static",
            "--sir-proof-receipt",
            str(w2_rcpt_path),
        ],
        comp_env,
    )
    assert p_w2.returncode == 0 and p_w2.stderr == "", p_w2.stderr
    w2_rcpt = json.loads(w2_rcpt_path.read_text(encoding="utf-8"))
    assert w2_rcpt["inputSirId"] != w1_rcpt["inputSirId"]

    # Negative receipt controls
    neg_controls: dict[str, dict] = {}
    # (a) Receipt from another instruction sequence
    ok_other, reason_other = validate_receipt(
        w2_rcpt, expected_spec_tag=spec_tag, require_min_accepted=1, expected_input_sir_id=w1_rcpt["inputSirId"]
    )
    assert not ok_other
    neg_controls["otherSequenceReceipt"] = {"rejected": True, "reason": reason_other}

    # (b) Mismatched verified != accepted
    bad_ver = dict(w1_rcpt, verified=w1_rcpt["accepted"] - 1)
    ok_ver, reason_ver = validate_receipt(bad_ver, expected_spec_tag=spec_tag, require_min_accepted=1)
    assert not ok_ver
    neg_controls["verifiedMismatch"] = {"rejected": True, "reason": reason_ver}

    # (c) Corrupted digest
    bad_dig = dict(w1_rcpt, receiptDigest=("0" if w1_rcpt["receiptDigest"][0] != "0" else "1") + w1_rcpt["receiptDigest"][1:])
    ok_dig, reason_dig = validate_receipt(bad_dig, expected_spec_tag=spec_tag, require_min_accepted=1)
    assert not ok_dig
    neg_controls["corruptedDigest"] = {"rejected": True, "reason": reason_dig}

    # (d) Missing verification (passVerified=false)
    bad_pass = dict(w1_rcpt, passVerified=False)
    ok_pass, reason_pass = validate_receipt(bad_pass, expected_spec_tag=spec_tag, require_min_accepted=1)
    assert not ok_pass
    neg_controls["missingVerification"] = {"rejected": True, "reason": reason_pass}

    # (e) Existing receipt path refused fail-closed
    p_dup, _ = run_cmd(
        [
            str(compiler),
            "compile",
            str(w1_src),
            "--target",
            "x86_64-linux",
            "--output",
            str(out / "dup.elf"),
            "--format",
            "static",
            "--sir-proof-receipt",
            str(w1_rcpt_path),
        ],
        comp_env,
    )
    assert p_dup.returncode != 0 and not (out / "dup.elf").exists()
    neg_controls["existingReceiptPathRefused"] = {"rejected": True, "exit": p_dup.returncode}

    # 4. Mutant compiler control: inject +1 bug into lw-sfa-fold-sum on X86_64-LINUX-SELFHOST-MANIFEST
    orig_lower = (ROOT / "seed/30-lower.kotoba").read_text(encoding="utf-8")
    needle = "(defn- lw-sfa-fold-sum [x :i64 y :i64 delta :i64] :i64 (+ (+ x y) delta))"
    mutant = "(defn- lw-sfa-fold-sum [x :i64 y :i64 delta :i64] :i64 (+ (+ x y) (+ delta 1)))"
    assert needle in orig_lower
    mutant_lower = orig_lower.replace(needle, mutant, 1).encode("utf-8")
    selfhost_mods = manifest_paths("seed/X86_64-LINUX-SELFHOST-MANIFEST")
    mut_src = out / "mutant-compiler.kotoba"
    mut_src.write_bytes(unity_bytes(selfhost_mods, {"seed/30-lower.kotoba": mutant_lower}))
    mut_elf = out / "mutant-compiler.elf"
    p_mut_build, mut_build_s = run_cmd(
        [str(bootstrap), "compile", str(mut_src), "--target", "x86_64-linux", "--output", str(mut_elf), "--format", "static"],
        comp_env,
    )
    assert p_mut_build.returncode == 0 and p_mut_build.stderr == "", p_mut_build.stderr
    mut_elf.chmod(0o755)
    mut_out = out / "mutant-witness.elf"
    p_mut_run, _ = run_cmd(
        [str(mut_elf), "compile", str(w1_src), "--target", "x86_64-linux", "--output", str(mut_out), "--format", "static"],
        comp_env,
    )
    assert p_mut_run.returncode != 0 and not mut_out.exists(), "mutant compiler must fail closed!"
    neg_controls["mutantCompilerRefused"] = {
        "rejected": True,
        "exit": p_mut_run.returncode,
        "stderr": p_mut_run.stderr.strip(),
        "outputCreated": mut_out.exists(),
    }

    report = {
        "status": "PASS_KOTOBA_964_SIR_I64_ADD_VERIFY",
        "ruleId": "sir-i64-add",
        "ruleVersion": 1,
        "specTag": spec_tag,
        "leanOrSatDependency": False,
        "compiler": {"path": str(compiler), "sha256": hashlib.sha256(compiler.read_bytes()).hexdigest()},
        "nativeSuite": native_suite,
        "witnessReceipt": w1_rcpt,
        "verifyBinaryCompileSeconds": round(comp_s, 3),
        "verifyBinaryRunSeconds": round(run_s, 3),
        "witnessCompileSeconds": round(w1_comp_s, 3),
        "mutantCompilerBuildSeconds": round(mut_build_s, 3),
        "negativeControls": neg_controls,
    }
    (out / "kotoba-964-verify.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
