#!/usr/bin/env python3
"""Stage conformance vectors, tamper controls, and native-gate observations for receipt v3.

AWAI-3859: verifies `kototama.pure-i64-receipt/v3` (192-byte ISA-identical receipt):
  0..7     magic KTI64R3\\0 (0x003352343649544b LE)
  8..15    status (0 ok, 1 fuel-exhausted, 2 div-zero, 3 signed-div-overflow)
  16..23   value (i64 on status=0, 0 on failure)
  24..31   budget (0..9007199254740991)
  32..39   spent (canonical spent fuel, incl. exhausting charge)
  40..47   remaining (signed budget - spent; -1 on exhaustion)
  48..55   arena_bytes (0)
  56..63   metering_version (1)
  64..95   job_id (32 bytes)
  96..127  program_sha256 (32 bytes)
  128..159 input_sha256 (32 bytes)
  160..191 receipt_sha256 (FIPS 180-4 SHA-256 over bytes 0..159, computed in-guest)

No host evaluator. The Amu-built Kotoba ordered gate owns the process verdict.
"""
import argparse
import hashlib
import importlib.util
import json
import platform
import shutil
import struct
import subprocess
import sys
from pathlib import Path

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("receipt_v2", Path(__file__).with_name("check-kototama-receipt.py"))
v2 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(v2)

PROFILE = "kototama.pure-i64-receipt/v3"
PROFILE_V2 = "kototama.pure-i64-receipt/v2"
MAGIC = 0x003352343649544b
MAGIC_V2 = 0x003252343649544b
METERING_VERSION = 1
MAX_BUDGET = 9007199254740991
RECEIPT_BYTES = 192
EMPTY_INPUT_SHA256 = hashlib.sha256(b"").hexdigest()
JOB_A = hashlib.sha256(b"awai-3859:domain:demo:job:1").hexdigest()
JOB_B = hashlib.sha256(b"awai-3859:domain:demo:job:2").hexdigest()
INPUT_B = hashlib.sha256(b"awai-3859:input:alt").hexdigest()


def verify_receipt_v3(data, expected=None):
    """Fail-closed standalone verifier for 192-byte KTI64R3 receipts."""
    if not isinstance(data, (bytes, bytearray)) or len(data) != RECEIPT_BYTES:
        return False, f"bad-length:{len(data) if isinstance(data, (bytes, bytearray)) else -1}"
    raw = bytes(data)
    magic, status, value, budget, spent, remaining, arena, mver = struct.unpack("<8q", raw[:64])
    if magic != MAGIC:
        return False, "bad-magic"
    if mver != METERING_VERSION:
        return False, "bad-metering-version"
    if status not in (0, 1, 2, 3):
        return False, "bad-status"
    if status != 0 and value != 0:
        return False, "nonzero-value-on-failure"
    if budget < 0 or budget > MAX_BUDGET:
        return False, "bad-budget"
    if spent < 1:
        return False, "bad-spent"
    if remaining != budget - spent:
        return False, "bad-remaining"
    if status == 1 and remaining != -1:
        return False, "bad-exhaustion-remaining"
    if status != 1 and remaining < 0:
        return False, "negative-remaining-without-exhaustion"
    if arena != 0:
        return False, "bad-arena"
    want_digest = hashlib.sha256(raw[:160]).digest()
    if raw[160:192] != want_digest:
        return False, "bad-receipt-sha256"
    if expected is not None:
        checks = (
            ("status", status, expected["status"]),
            ("value", value, expected["value"]),
            ("budget", budget, expected["budget"]),
            ("spent", spent, expected["spent"]),
            ("remaining", remaining, expected["remaining"]),
            ("arena", arena, 0),
            ("metering_version", mver, METERING_VERSION),
            ("job_id", raw[64:96].hex(), expected["job_id"]),
            ("program_sha256", raw[96:128].hex(), expected["program_sha256"]),
            ("input_sha256", raw[128:160].hex(), expected["input_sha256"]),
        )
        for name, got, want in checks:
            if got != want:
                return False, f"mismatch-{name}"
    return True, "ok"


def gate_source(expected_words):
    words = struct.pack(">" + "q" * len(expected_words), *expected_words).hex()
    return '''(ns kototama-receipt-v3-gate (:export [main]))
(defn- kg-read [path :string] :bytes
  (let [parts (typed-cap-call :fs/app-data :string [:list :bytes]
                (string-concat "\\u0000FS2\\u0000A" (string-concat path "\\u0000")))]
    (if (= (vector-count parts) 0) (bytes-empty)
      (let [first (typed-list-nth [:list :bytes] parts 0)]
        (if (or (< (bytes-count first) 5) (not= (bytes-at first 0) 0)
                (not= (bytes-at first 1) 70) (not= (bytes-at first 2) 83)
                (not= (bytes-at first 3) 50) (not= (bytes-at first 4) 0))
          (bytes-empty)
          (loop [i 0 out (bytes-empty)]
            (if (= i (vector-count parts)) out
              (let [part (typed-list-nth [:list :bytes] parts i)
                    start (if (= i 0) 5 0)]
                (recur (inc i) (bytes-concat out (bytes-slice part start (bytes-count part))))))))))))
(defn- kg-word [v :vector-i64 p :i64] :i64
  (loop [i 0 n 0] (if (= i 8) n (recur (inc i) (bit-or n (i64-shift-left (vector-at v (+ p i)) (* i 8)))))))
(defn- kg-expected [s :string p :i64] :i64
  (loop [i 0 n 0] (if (= i 16) n (let [c (string-code-point-at s (+ p i))]
    (recur (inc i) (bit-or (i64-shift-left n 4) (if (<= c 57) (- c 48) (- c 87))))))))
(defn main [] :i64
  (let [path (typed-cap-call :cli/args :string :string "0")
        data (vector-i64-from-bytes (kg-read path))
        expected "''' + words + '''"
        count (quot (string-length expected) 16)
        ok (and (= (vector-count data) (* 8 count))
             (loop [i 0] (if (= i count) true
               (and (= (kg-word data (* i 8)) (kg-expected expected (* i 16))) (recur (inc i))))))
        w (typed-cap-call :io/write :string :string (if ok "PASS_KOTOTAMA_RECEIPT_V3_NATIVE_ORDERED\\n" "FAIL_KOTOTAMA_RECEIPT_V3_NATIVE_ORDERED\\n"))]
    (if ok 0 1)))
'''


def pack_digest_words(raw32):
    return list(struct.unpack("<4q", raw32))


def run_tamper_controls(sample_v3, expected_v3, sample_v2):
    ok, reason = verify_receipt_v3(sample_v3, expected_v3)
    assert ok, f"baseline v3 failed: {reason}"
    # Standalone (no expected dict) must also accept valid v3.
    ok_sa, reason_sa = verify_receipt_v3(sample_v3, None)
    assert ok_sa, f"standalone v3 failed: {reason_sa}"

    # 1. Flip a single bit in EVERY single byte 0..191.
    byte_failures = 0
    for i in range(RECEIPT_BYTES):
        mut = bytearray(sample_v3)
        mut[i] ^= 0x01
        ok_m, _ = verify_receipt_v3(mut, None)
        ok_me, _ = verify_receipt_v3(mut, expected_v3)
        assert not ok_m and not ok_me, f"byte tamper at offset {i} was NOT refused"
        byte_failures += 1

    # 2. Named field tamper WITH recomputed SHA-256 (defeats naive self-hash check without binding).
    field_cases = [
        ("magic", 0, struct.pack("<q", MAGIC_V2)),
        ("status", 8, struct.pack("<q", 1)),
        ("value", 16, struct.pack("<q", expected_v3["value"] ^ 1)),
        ("budget", 24, struct.pack("<q", expected_v3["budget"] + 1)),
        ("spent", 32, struct.pack("<q", expected_v3["spent"] + 1)),
        ("remaining", 40, struct.pack("<q", expected_v3["remaining"] + 1)),
        ("arena", 48, struct.pack("<q", 8)),
        ("metering_version", 56, struct.pack("<q", 2)),
        ("job_id", 64, bytes([sample_v3[64] ^ 1]) + sample_v3[65:96]),
        ("program_sha256", 96, bytes([sample_v3[96] ^ 1]) + sample_v3[97:128]),
        ("input_sha256", 128, bytes([sample_v3[128] ^ 1]) + sample_v3[129:160]),
    ]
    for name, off, repl in field_cases:
        forged = bytearray(sample_v3)
        forged[off:off + len(repl)] = repl
        forged[160:192] = hashlib.sha256(forged[:160]).digest()
        ok_f, _ = verify_receipt_v3(forged, expected_v3)
        assert not ok_f, f"rehashed field tamper {name} was NOT refused"

    # 3. v2 masquerading as v3 (raw 64B, zero-padded 192B, zero-padded+rehashed, v3-with-v2-magic+rehashed).
    assert len(sample_v2) == 64 and struct.unpack("<q", sample_v2[:8])[0] == MAGIC_V2
    masquerades = [
        ("v2-raw-64", sample_v2),
        ("v2-padded-192", sample_v2 + bytes(128)),
        ("v2-padded-rehashed", sample_v2 + bytes(96) + hashlib.sha256(sample_v2 + bytes(96)).digest()),
        ("v3-magic-v2-rehashed", struct.pack("<q", MAGIC_V2) + sample_v3[8:160] + hashlib.sha256(struct.pack("<q", MAGIC_V2) + sample_v3[8:160]).digest()),
    ]
    for name, payload in masquerades:
        ok_q, _ = verify_receipt_v3(payload, None)
        ok_qe, _ = verify_receipt_v3(payload, expected_v3)
        assert not ok_q and not ok_qe, f"v2 masquerade {name} was NOT refused"

    # 4. Truncated & extended receipts.
    assert not verify_receipt_v3(sample_v3[:-1], None)[0]
    assert not verify_receipt_v3(sample_v3 + b"\x00", None)[0]
    return dict(byteFlipRefusals=byte_failures, rehashedFieldRefusals=len(field_cases),
                v2MasqueradeRefusals=len(masquerades), truncationRefusals=2)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--compiler", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    p.add_argument("--emit-receipts", type=Path, default=None)
    a = p.parse_args()
    assert platform.system() == "Linux" and platform.machine() in ("aarch64", "arm64", "x86_64"), "native kernel required"
    target = "x86_64-linux" if platform.machine() == "x86_64" else "aarch64-linux"
    out = a.output.resolve()
    out.mkdir(parents=True, exist_ok=False)
    compiler = out / "compiler.elf"
    shutil.copy2(a.compiler, compiler)
    compiler.chmod(0o755)
    env = {"PATH": "/nonexistent", "KEXE_CAP_RESOURCES_35": str(out), "KEXE_STACK_BYTES": "8388608"}

    cases = list(v2.vectors())
    # Add distinct binding tests (different job_id / input_sha256).
    const_wire = v2.v.encode(v2.v.program(v2.v.const(42)))
    cases.append(dict(name="const-alt-job-id", wire=const_wire, fuel=1, status=0, spent=1, result=42, job_id=JOB_B))
    cases.append(dict(name="const-alt-input-sha256", wire=const_wire, fuel=1, status=0, spent=1, result=42, input_sha256=INPUT_B))
    cases.append(dict(name="const-alt-both", wire=const_wire, fuel=1, status=0, spent=1, result=42, job_id=JOB_B, input_sha256=INPUT_B))
    # Invalid v3 CLI binding arguments.
    cases.append(dict(name="bad-job-id-short", wire=const_wire, fuel=1, status=0, spent=0, refuse=True, job_id="abcd"))
    cases.append(dict(name="bad-job-id-upper", wire=const_wire, fuel=1, status=0, spent=0, refuse=True, job_id=JOB_A.upper()))
    cases.append(dict(name="bad-input-sha-short", wire=const_wire, fuel=1, status=0, spent=0, refuse=True, input_sha256="1234"))
    cases.append(dict(name="missing-bindings", wire=const_wire, fuel=1, status=0, spent=0, refuse=True, omit_bindings=True))

    observations, expected, records = [], [], []
    receipt_digests = {}
    zero_case = None
    const_case = None
    # Each case emits 29 i64 words:
    # [i, rc, guest_rc, len(data), 8 hdr words, 12 digest words (job,prog,inp), 4 receipt_sha words, len(err)]
    # = 1 + 1 + 1 + 1 + 8 + 12 + 4 + 1 = 29 words
    for i, c in enumerate(cases):
        src, dst = out / f"{i:03d}.cbor", out / f"{i:03d}.elf"
        src.write_bytes(c["wire"])
        if c.get("existing"):
            dst.write_bytes(struct.pack("<q", 42))
        job_id = c.get("job_id", JOB_A)
        inp_sha = c.get("input_sha256", EMPTY_INPUT_SHA256)
        prog_sha = hashlib.sha256(c["wire"]).hexdigest()
        args = [str(compiler), "compile-kototama", str(src), "--target", c.get("target", target),
                "--output", str(dst), "--fuel", str(c["fuel"]), "--profile", c.get("profile", PROFILE)]
        if not c.get("omit_bindings"):
            args.extend(["--job-id", job_id, "--input-sha256", inp_sha])
        args.extend(c.get("extra", []))
        r = subprocess.run(args, env=env, capture_output=True, timeout=120)
        (out / f"{i:03d}-compile.stdout").write_bytes(r.stdout)
        (out / f"{i:03d}-compile.stderr").write_bytes(r.stderr)
        code, data, err = -999, b"", b""
        if r.returncode == 0 and dst.exists():
            dst.chmod(0o755)
            guest = subprocess.run([str(dst)], env={"PATH": "/nonexistent", **c.get("guestEnv", {})}, capture_output=True, timeout=10)
            code, data, err = guest.returncode, guest.stdout, guest.stderr
        (out / f"{i:03d}-guest.stdout").write_bytes(data)
        (out / f"{i:03d}-guest.stderr").write_bytes(err)

        refuse = c.get("refuse", False)
        if len(data) == RECEIPT_BYTES:
            hdr = list(struct.unpack("<8q", data[:64]))
            ids_words = list(struct.unpack("<12q", data[64:160]))
            sha_words = list(struct.unpack("<4q", data[160:192]))
        else:
            hdr = [0] * 8
            ids_words = [0] * 12
            sha_words = [0] * 4
        observations.extend([i, r.returncode, code, len(data), *hdr, *ids_words, *sha_words, len(err)])

        if refuse:
            plan_hdr = [0] * 8
            plan_ids = [0] * 12
            plan_sha = [0] * 4
            expected.extend([i, 1, -999, 0, *plan_hdr, *plan_ids, *plan_sha, 0])
        else:
            status = c.get("status", 0)
            budget = int(c["fuel"])
            spent = c["spent"]
            value = c.get("result", 0)
            rem = budget - spent
            plan_hdr = [MAGIC, status, value, budget, spent, rem, 0, METERING_VERSION]
            plan_body = struct.pack("<8q", *plan_hdr) + bytes.fromhex(job_id) + bytes.fromhex(prog_sha) + bytes.fromhex(inp_sha)
            plan_digest = hashlib.sha256(plan_body).digest()
            plan_ids = list(struct.unpack("<12q", plan_body[64:160]))
            plan_sha = list(struct.unpack("<4q", plan_digest))
            expected.extend([i, 0, 70 if status else 0, RECEIPT_BYTES, *plan_hdr, *plan_ids, *plan_sha, 0])
            exp_dict = dict(status=status, value=value, budget=budget, spent=spent, remaining=rem,
                            job_id=job_id, program_sha256=prog_sha, input_sha256=inp_sha)
            ok, reason = verify_receipt_v3(data, exp_dict)
            if not ok:
                raise SystemExit(f"case {i} {c['name']} failed verifier: {reason}")
            receipt_digests[c["name"]] = hashlib.sha256(data).hexdigest()
            if c["name"] == "const":
                const_case = (data, exp_dict)
            if c["name"] == "const-budget-zero":
                zero_case = (i, dst, data, exp_dict)

        records.append(dict(index=i, name=c["name"], programSHA256=prog_sha, jobID=job_id, inputSHA256=inp_sha,
                            budget=c["fuel"], compileExit=r.returncode, guestExit=code, outputBytes=len(data),
                            receiptSHA256=hashlib.sha256(data).hexdigest() if len(data) == RECEIPT_BYTES else None))

    # Ensure distinct job_id / input_sha256 actually change receipt bytes.
    assert receipt_digests["const"] != receipt_digests["const-alt-job-id"], "job_id did not bind into receipt"
    assert receipt_digests["const"] != receipt_digests["const-alt-input-sha256"], "input_sha256 did not bind into receipt"
    assert receipt_digests["const-alt-job-id"] != receipt_digests["const-alt-both"], "input_sha256 did not bind with alt job"

    # Build one real v2 receipt to test v2-masquerading-as-v3 refusal.
    v2_src = out / "v2-sample.cbor"
    v2_elf = out / "v2-sample.elf"
    v2_src.write_bytes(const_wire)
    rc_v2 = subprocess.run([str(compiler), "compile-kototama", str(v2_src), "--target", target,
                            "--output", str(v2_elf), "--fuel", "1", "--profile", PROFILE_V2],
                           env=env, capture_output=True, timeout=120)
    assert rc_v2.returncode == 0, rc_v2.stderr
    v2_elf.chmod(0o755)
    run_v2 = subprocess.run([str(v2_elf)], env={"PATH": "/nonexistent"}, capture_output=True, timeout=10)
    assert run_v2.returncode == 0 and len(run_v2.stdout) == 64
    tamper = run_tamper_controls(const_case[0], const_case[1], run_v2.stdout)

    # Transport I/O failure (/dev/full -> exit 74).
    with open("/dev/full", "wb") as full:
        io = subprocess.run([str(zero_case[1])], env={"PATH": "/nonexistent"}, stdout=full, stderr=subprocess.PIPE, timeout=10)
    observations.extend([len(records), 0, io.returncode, *([0] * 26)])
    expected.extend([len(records), 0, 74, *([0] * 26)])

    raw = struct.pack("<" + "q" * len(observations), *observations)
    (out / "observations.bin").write_bytes(raw)
    (out / "gate.kotoba").write_text(gate_source(expected))
    gate = out / "gate.elf"
    r = subprocess.run([str(compiler), "compile", str(out / "gate.kotoba"), "--target", target,
                        "--output", str(gate), "--format", "static"], env=env, capture_output=True, timeout=180)
    assert r.returncode == 0, r.stderr[-2000:]
    gate.chmod(0o755)

    def verdict(name, data):
        path = out / (name + ".bin")
        path.write_bytes(data)
        res = subprocess.run([str(gate), str(path)], env=env, capture_output=True, timeout=30)
        (out / (name + ".stdout")).write_bytes(res.stdout)
        (out / (name + ".stderr")).write_bytes(res.stderr)
        return res.returncode

    positive = verdict("gate", raw)
    corrupt = bytearray(raw)
    corrupt[0] ^= 1
    corrupt_code = verdict("corrupt-control", corrupt)

    # Metering-removal negative control (patch OP-FUEL charge instruction in guest ELF).
    index, image, _, _ = zero_case
    mutated = bytearray(image.read_bytes())
    needle = bytes.fromhex("498b410848ffc849894108") if target == "x86_64-linux" else struct.pack("<III", 0xF94004F0, 0xF1000610, 0xF90004F0)
    matches = 0
    at = mutated.find(needle)
    while at >= 0:
        if target == "x86_64-linux":
            mutated[at + 4:at + 7] = b"\x90\x90\x90"
        else:
            struct.pack_into("<I", mutated, at + 4, 0xF1000210)
        matches += 1
        at = mutated.find(needle, at + len(needle))
    assert matches > 0
    mutant = out / "metering-removed.elf"
    mutant.write_bytes(mutated)
    mutant.chmod(0o755)
    mr = subprocess.run([str(mutant)], env={"PATH": "/nonexistent"}, capture_output=True, timeout=10)
    changed = observations.copy()
    pos = index * 29
    m_hdr = list(struct.unpack("<8q", mr.stdout[:64])) if len(mr.stdout) == RECEIPT_BYTES else [0] * 8
    m_ids = list(struct.unpack("<12q", mr.stdout[64:160])) if len(mr.stdout) == RECEIPT_BYTES else [0] * 12
    m_sha = list(struct.unpack("<4q", mr.stdout[160:192])) if len(mr.stdout) == RECEIPT_BYTES else [0] * 4
    changed[pos + 2:pos + 28] = [mr.returncode, len(mr.stdout), *m_hdr, *m_ids, *m_sha]
    meter_code = verdict("metering-removal-control", struct.pack("<" + "q" * len(changed), *changed))

    if a.emit_receipts is not None:
        a.emit_receipts.write_text(json.dumps(receipt_digests, indent=2, sort_keys=True) + "\n")

    report = dict(
        schema="amu.kototama-receipt-native-gate.v3",
        profile=PROFILE,
        target=target,
        receiptBytes=RECEIPT_BYTES,
        meteringVersion=METERING_VERSION,
        compilerSHA256=hashlib.sha256(compiler.read_bytes()).hexdigest(),
        gateSHA256=hashlib.sha256(gate.read_bytes()).hexdigest(),
        caseCount=len(records),
        tamperControls=tamper,
        verdictExit=positive,
        corruptControlExit=corrupt_code,
        meteringRemovalControlExit=meter_code,
        mutatedChargeSites=matches,
        transportFailureExit=io.returncode,
        sampleReceiptSHA256=receipt_digests["const"],
        status="PASS" if (positive, corrupt_code, meter_code) == (0, 1, 1) and io.returncode == 74 else "FAIL",
    )
    (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(report["status"], len(records), "tamper:", tamper, "exits:", positive, corrupt_code, meter_code, "io:", io.returncode, flush=True)
    raise SystemExit(0 if report["status"] == "PASS" else 1)


if __name__ == "__main__":
    main()
