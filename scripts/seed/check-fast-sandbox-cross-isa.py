#!/usr/bin/env python3
"""Gate G1 (gad x86_64-linux resident parity) & Gate G2 (bidirectional cross-ISA resume).

Compiles the unified pure Kotoba fast-sandbox guest with Amu's pinned native compilers
for both aarch64-macos (21mbp) and x86_64-linux (gad /dev/shm), verifies Linux resident
peer identity (SO_PEERCRED, /proc/<pid>/exe SHA-256, FD 0..4 audit, PR_SET_NO_NEW_PRIVS +
seccomp-bpf, FS35/KRR1 durable journal) and executes real bidirectional KRS1 Pause/Resume
between gad x86_64-linux and 21mbp aarch64-darwin with positive & negative controls.

All remote Linux execution stages strictly under /dev/shm/amu-fs-<pid>/ and removes it
in a finally block so zero bytes leak onto gad /.
"""

import argparse
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import shutil
import struct
import subprocess
import sys
import tempfile
import time


REPO = Path(__file__).resolve().parents[2]
WIRE_SRC = REPO / "seed/runtime/fast-sandbox-wire.kotoba"
RESIDENT_SRC = REPO / "seed/tests/fast-sandbox-resident.kotoba"
MAC_CLI = REPO / "seed/bootstrap/aarch64-macos/amu-cli.macho"
LINUX_COMPILER = REPO / "bin/amu-linux-x86_64"


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    return sha256_bytes(path.read_bytes())


def git_rev() -> str:
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()


def percentile(samples: list[float], pct: float) -> float:
    assert samples, "empty sample list"
    ordered = sorted(samples)
    if len(ordered) == 1:
        return round(ordered[0], 3)
    k = (len(ordered) - 1) * (pct / 100.0)
    f = math.floor(k)
    c = math.ceil(k)
    if f == c:
        return round(ordered[int(k)], 3)
    val = ordered[f] * (c - k) + ordered[c] * (k - f)
    return round(val, 3)


def summarize_ms(samples: list[float]) -> dict:
    return {
        "n": len(samples),
        "min_ms": round(min(samples), 3),
        "p50_ms": percentile(samples, 50.0),
        "p95_ms": percentile(samples, 95.0),
        "max_ms": round(max(samples), 3),
        "samples_ms": [round(s, 3) for s in samples],
    }


def parse_kv(line: str) -> tuple[str, dict[str, str]]:
    parts = line.strip().split("|")
    head = parts[0]
    kv: dict[str, str] = {}
    for item in parts[1:]:
        if "=" in item:
            k, v = item.split("=", 1)
            kv[k] = v
    return head, kv


def build_krr1_unknown_hex(turn_seq: int, turn_digest: str) -> str:
    # Exact layout: 0=magic, 4=ver, 8=status(2=unknown), 12=turn_seq, 16=fuel_charged(u64), 24=klr1_len(0), 28=total_payload(64)
    header = bytearray(64)
    struct.pack_into("<4sIII", header, 0, b"KRR1", 1, 2, turn_seq)
    struct.pack_into("<Q", header, 16, 0)
    struct.pack_into("<II", header, 24, 0, 64)
    raw = bytes(header) + turn_digest.encode("ascii")
    assert len(raw) == 128
    return raw.hex()


def make_tampered_krs1_cases(valid_hex: str) -> dict[str, tuple[str, str]]:
    """Return {case_name: (mutated_hex, expected_refusal_prefix)}."""
    raw = bytearray(bytes.fromhex(valid_hex))
    assert raw[:4] == b"KRS1" and len(raw) == 256 + len(b"safepoint-ok")

    def clone_and_patch(fn):
        buf = bytearray(raw)
        fn(buf)
        return bytes(buf).hex()

    cases: dict[str, tuple[str, str]] = {}

    # 1. Inflated remaining_fuel > max_budget (1000)
    def inflate_fuel(b: bytearray):
        struct.pack_into("<Q", b, 16, 1001)
    cases["budget_inflation"] = (clone_and_patch(inflate_fuel), "refuse:budget-inflation")

    # 2. Raw-handle header flag bit 0
    def set_raw_handle_flag(b: bytearray):
        struct.pack_into("<I", b, 28, 1)
    cases["raw_handle_flag"] = (clone_and_patch(set_raw_handle_flag), "refuse:raw-handle")

    # 3. Secret-leak header flag bit 1
    def set_secret_flag(b: bytearray):
        struct.pack_into("<I", b, 28, 2)
    cases["secret_leak_flag"] = (clone_and_patch(set_secret_flag), "refuse:secret-leak")

    # 4. Secret marker injected into extra UTF-8 payload (same 12-byte length)
    def inject_secret_payload(b: bytearray):
        b[256:268] = b"sk-leak12345"
    cases["secret_leak_payload"] = (clone_and_patch(inject_secret_payload), "refuse:secret-leak")

    # 5. Raw handle marker injected into extra UTF-8 payload (same 12-byte length)
    def inject_raw_handle_payload(b: bytearray):
        b[256:268] = b"ptr:0xdead01"
    cases["raw_handle_payload"] = (clone_and_patch(inject_raw_handle_payload), "refuse:raw-handle")

    # 6. Program digest tampered
    def mutate_prog_digest(b: bytearray):
        b[64] = ord("f") if b[64] != ord("f") else ord("0")
    cases["bad_program_digest"] = (clone_and_patch(mutate_prog_digest), "refuse:program-mismatch")

    # 7. Truncated checkpoint
    cases["truncated_checkpoint"] = (bytes(raw[:-1]).hex(), "refuse:bad-length")

    return cases


def run_mac_guest(binary: Path, state_dir: Path, args: list[str], timeout: float = 30.0) -> tuple[int, str, str, float]:
    """Execute aarch64-macos amu-command-fs35 binary with state_dir bound strictly to FD 3."""
    (state_dir / "data").mkdir(parents=True, exist_ok=True)
    dir_fd = os.open(str(state_dir), os.O_RDONLY | os.O_DIRECTORY)
    saved_fd3 = None
    try:
        if dir_fd != 3:
            try:
                saved_fd3 = os.dup(3)
            except OSError:
                pass
            os.dup2(dir_fd, 3)
        pass_fds = (3,) if saved_fd3 is None else (3, saved_fd3)
        t0 = time.perf_counter()
        proc = subprocess.run(
            [str(binary), *args],
            pass_fds=pass_fds,
            close_fds=True,
            env={"PATH": "/usr/bin:/bin", "LANG": "C"},
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return proc.returncode, proc.stdout, proc.stderr, elapsed_ms
    finally:
        if saved_fd3 is not None:
            os.dup2(saved_fd3, 3)
            os.close(saved_fd3)
        os.close(dir_fd)


def ssh_df_snapshot(host: str) -> dict:
    cmd = (
        "python3 -c 'import json, os, shutil, subprocess; "
        "st = os.statvfs(\"/\"); "
        "shm = os.statvfs(\"/dev/shm\"); "
        "df_h = subprocess.check_output([\"df\", \"-h\", \"/\", \"/dev/shm\"], text=True); "
        "print(json.dumps({"
        "\"root_free_bytes\": st.f_bavail * st.f_frsize, "
        "\"root_used_bytes\": (st.f_blocks - st.f_bfree) * st.f_frsize, "
        "\"root_total_bytes\": st.f_blocks * st.f_frsize, "
        "\"shm_free_bytes\": shm.f_bavail * shm.f_frsize, "
        "\"df_h\": df_h, "
        "\"leftover_amu_fs_dirs\": [n for n in os.listdir(\"/dev/shm\") if n.startswith(\"amu-fs-\")]"
        "}))'"
    )
    out = subprocess.check_output(["ssh", "-o", "BatchMode=yes", host, cmd], text=True, timeout=30)
    return json.loads(out)


REMOTE_WORKER_PY = r'''
import base64
import ctypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import struct
import subprocess
import sys
import time

SO_PEERCRED = 17
PR_SET_NO_NEW_PRIVS = 38
SYS_SECCOMP = 317
SECCOMP_SET_MODE_FILTER = 1

# BPF constants for x86_64 seccomp-bpf
BPF_LD = 0x00
BPF_W = 0x00
BPF_ABS = 0x20
BPF_JMP = 0x05
BPF_JEQ = 0x10
BPF_K = 0x00
BPF_RET = 0x06
SECCOMP_RET_KILL_PROCESS = 0x80000000
SECCOMP_RET_TRAP = 0x00030000
SECCOMP_RET_ALLOW = 0x7FFF0000
AUDIT_ARCH_X86_64 = 0xC000003E


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def sha256_file(p: Path) -> str:
    return sha256_bytes(p.read_bytes())


def read_proc_status_fields(pid: int) -> dict:
    fields = {}
    for line in Path(f"/proc/{pid}/status").read_text().splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            if k in ("NoNewPrivs", "Seccomp", "Seccomp_filters", "Uid", "Gid"):
                fields[k] = v.strip()
    return fields


def audit_proc_fds(pid: int) -> list[int]:
    return sorted(int(name) for name in os.listdir(f"/proc/{pid}/fd"))


def get_peercred(sock: socket.socket) -> tuple[int, int, int]:
    raw = sock.getsockopt(socket.SOL_SOCKET, SO_PEERCRED, 12)
    return struct.unpack("3i", raw)


def send_frame(sock: socket.socket, text: str) -> None:
    payload = text.encode("utf-8")
    sock.sendall(f"{len(payload):08d}".encode("ascii") + payload)


def recv_exact(sock: socket.socket, n: int) -> bytes:
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise EOFError("unexpected EOF from resident")
        buf.extend(chunk)
    return bytes(buf)


def recv_frame(sock: socket.socket) -> str:
    hdr = recv_exact(sock, 8)
    n = int(hdr.decode("ascii"))
    return recv_exact(sock, n).decode("utf-8")


def preexec_no_new_privs():
    libc = ctypes.CDLL("libc.so.6", use_errno=True)
    if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "prctl(PR_SET_NO_NEW_PRIVS) failed")


def spawn_resident_and_verify(elf: Path, expected_sha: str, state_dir: Path, *, extra_fd: bool = False):
    """Spawn x86_64-linux resident connecting over private AF_UNIX SOCK_STREAM and verify peer identity."""
    (state_dir / "data").mkdir(parents=True, exist_ok=True)
    sock_path = state_dir / f"broker-{os.getpid()}-{time.time_ns()}.sock"
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(str(sock_path))
    os.chmod(sock_path, 0o600)
    server.listen(1)
    server.settimeout(5.0)
    leaked_fd = None
    proc = None
    conn = None
    try:
        pass_fds = []
        if extra_fd:
            r_fd, w_fd = os.pipe()
            os.close(w_fd)
            leaked_fd = os.dup2(r_fd, 7) if r_fd != 7 else r_fd
            if r_fd != 7:
                os.close(r_fd)
            os.set_inheritable(leaked_fd, True)
            pass_fds = [leaked_fd]

        sock_path_str = str(sock_path)

        def child_preexec():
            # Connect from the child process so Linux SO_PEERCRED binds to child PID
            cs = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            cs.connect(sock_path_str)
            cfd = cs.fileno()
            os.dup2(cfd, 0)
            os.dup2(cfd, 1)
            if cfd > 1:
                cs.close()
            preexec_no_new_privs()

        env = {
            "KEXE_ALLOW": "35,37,38,39,41",
            "KEXE_CAP_RESOURCES_35": str(state_dir),
            "KEXE_SECCOMP": "strict",
        }
        proc = subprocess.Popen(
            [str(elf), "resident-loop", str(state_dir), "1"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            close_fds=True,
            pass_fds=pass_fds,
            env=env,
            preexec_fn=child_preexec,
        )
        if leaked_fd is not None:
            os.close(leaked_fd)
            leaked_fd = None

        conn, _ = server.accept()
        conn.settimeout(10.0)
        server.close()
        try:
            sock_path.unlink()
        except FileNotFoundError:
            pass

        # Wait until execve finishes and resident installs seccomp-bpf (Seccomp == 2)
        deadline = time.monotonic() + 3.0
        status_fields = {}
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                break
            try:
                status_fields = read_proc_status_fields(proc.pid)
                if status_fields.get("Seccomp") == "2":
                    break
            except FileNotFoundError:
                break
            time.sleep(0.005)

        peer_pid, peer_uid, peer_gid = get_peercred(conn)
        peercred_ok = (peer_pid == proc.pid and peer_uid == os.getuid() and peer_gid == os.getgid())
        exe_sha = sha256_bytes(Path(f"/proc/{peer_pid}/exe").read_bytes())
        exe_ok = (exe_sha == expected_sha)
        fds = audit_proc_fds(peer_pid)
        fd_ok = all(0 <= fd <= 4 for fd in fds)
        seccomp_ok = (status_fields.get("NoNewPrivs") == "1" and status_fields.get("Seccomp") == "2")

        audit = {
            "peer_pid": peer_pid,
            "peer_uid": peer_uid,
            "peer_gid": peer_gid,
            "peercred_ok": peercred_ok,
            "exe_sha256": exe_sha,
            "expected_sha256": expected_sha,
            "exe_sha256_match": exe_ok,
            "open_fds": fds,
            "fds_0_to_4_only": fd_ok,
            "proc_status": status_fields,
            "seccomp_active": seccomp_ok,
        }
        if not (peercred_ok and exe_ok and fd_ok and seccomp_ok):
            proc.kill()
            proc.wait(timeout=5)
            conn.close()
            return None, None, audit
        return proc, conn, audit
    except Exception:
        if proc is not None and proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)
        if conn is not None:
            conn.close()
        try:
            server.close()
        except OSError:
            pass
        try:
            sock_path.unlink()
        except FileNotFoundError:
            pass
        if leaked_fd is not None:
            try:
                os.close(leaked_fd)
            except OSError:
                pass
        raise


def run_seccomp_socket_neg_test() -> dict:
    """Apply real prctl(NO_NEW_PRIVS) + seccomp-bpf blocking SYS_socket(41)/SYS_connect(42) and probe."""
    code = "\n".join([
        "import ctypes, socket, sys",
        "class SockFilter(ctypes.Structure):",
        "    _fields_ = [('code', ctypes.c_uint16), ('jt', ctypes.c_uint8), ('jf', ctypes.c_uint8), ('k', ctypes.c_uint32)]",
        "class SockFprog(ctypes.Structure):",
        "    _fields_ = [('len', ctypes.c_uint16), ('filter', ctypes.POINTER(SockFilter))]",
        "insns = [",
        "    SockFilter(0x20, 0, 0, 4),",
        "    SockFilter(0x15, 1, 0, 0xC000003E),",
        "    SockFilter(0x06, 0, 0, 0x80000000),",
        "    SockFilter(0x20, 0, 0, 0),",
        "    SockFilter(0x15, 1, 0, 41),",
        "    SockFilter(0x15, 0, 1, 42),",
        "    SockFilter(0x06, 0, 0, 0x00030000),",
        "    SockFilter(0x06, 0, 0, 0x7FFF0000),",
        "]",
        "arr = (SockFilter * len(insns))(*insns)",
        "prog = SockFprog(len(insns), arr)",
        "libc = ctypes.CDLL('libc.so.6', use_errno=True)",
        "assert libc.prctl(38, 1, 0, 0, 0) == 0",
        "assert libc.syscall(317, 1, 0, ctypes.byref(prog)) == 0",
        "s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)",
        "s.close()",
        "sys.exit(0)",
    ])
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=10)
    return {
        "returncode": r.returncode,
        "killed_by_sigsys": r.returncode == -signal.SIGSYS,
    }


def main():
    tmp = Path(f"/dev/shm/amu-fs-{os.getpid()}")
    tmp.mkdir(parents=True, mode=0o700, exist_ok=True)
    elf_path = tmp / "resident.elf"
    comp_path = tmp / "amu-linux-x86_64"
    src_path = tmp / "combined.kotoba"
    elf_sha = ""
    try:
        # Signal ready with tmp dir path
        print(json.dumps({"event": "ready", "tmp_dir": str(tmp), "pid": os.getpid()}), flush=True)
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            req = json.loads(line)
            op = req["op"]
            if op == "shutdown":
                print(json.dumps({"ok": True, "op": "shutdown"}), flush=True)
                break
            elif op == "stage_and_compile":
                comp_bytes = base64.b64decode(req["compiler_b64"])
                src_bytes = base64.b64decode(req["source_b64"])
                comp_path.write_bytes(comp_bytes)
                comp_path.chmod(0o755)
                src_path.write_bytes(src_bytes)
                env = {
                    "KEXE_CAP_RESOURCES_35": str(tmp),
                    "KEXE_ALLOW": "35,37,38,39",
                }
                t0 = time.perf_counter()
                r = subprocess.run(
                    [str(comp_path), "compile", str(src_path), "--target", "x86_64-linux", "--output", str(elf_path), "--format", "static"],
                    env=env, capture_output=True, text=True, timeout=120,
                )
                compile_ms = (time.perf_counter() - t0) * 1000.0
                if r.returncode == 0:
                    elf_path.chmod(0o755)
                    elf_sha = sha256_file(elf_path)
                    elf_size = elf_path.stat().st_size
                else:
                    elf_size = 0
                print(json.dumps({
                    "ok": r.returncode == 0,
                    "returncode": r.returncode,
                    "stdout": r.stdout.strip(),
                    "stderr": r.stderr.strip(),
                    "compile_ms": round(compile_ms, 3),
                    "elf_sha256": elf_sha,
                    "elf_bytes": elf_size,
                    "compiler_sha256": sha256_bytes(comp_bytes),
                }), flush=True)
            elif op == "cold_selftest":
                iters = req.get("iterations", 5)
                samples = []
                last_out = ""
                for _ in range(iters):
                    t0 = time.perf_counter()
                    r = subprocess.run(
                        [str(elf_path), "self-test"],
                        env={"KEXE_ALLOW": "35,37,38,39,41", "KEXE_CAP_RESOURCES_35": str(tmp), "KEXE_SECCOMP": "strict"},
                        capture_output=True, text=True, timeout=30,
                    )
                    samples.append((time.perf_counter() - t0) * 1000.0)
                    assert r.returncode == 0 and r.stdout.strip() == "selftest:ok", (r.returncode, r.stdout, r.stderr)
                    last_out = r.stdout.strip()
                print(json.dumps({"ok": True, "stdout": last_out, "samples_ms": samples}), flush=True)
            elif op == "run_g1":
                prog = req["program_digest"]
                grant = req["grant_digest"]
                unk_krr1 = req["unknown_krr1_hex"]
                g1_res = {}

                # Positive: verified resident multi-turn session
                st_pos = tmp / "g1_pos"
                (st_pos / "data").mkdir(parents=True, exist_ok=True)
                (st_pos / "data/grant_state").write_text(f"active:{grant}")
                proc, sock, audit = spawn_resident_and_verify(elf_path, elf_sha, st_pos, extra_fd=False)
                assert proc is not None and sock is not None, f"positive G1 audit failed: {audit}"
                warm_ms = []
                try:
                    send_frame(sock, "PING")
                    pong = recv_frame(sock)
                    assert pong == "PONG|isa=1", pong

                    send_frame(sock, "SELFTEST")
                    st_rep = recv_frame(sock)
                    assert st_rep == "selftest:ok", st_rep

                    send_frame(sock, "ESCAPE")
                    esc_rep = recv_frame(sock)
                    assert esc_rep == "escape:refused", esc_rep

                    send_frame(sock, f"FULL|{prog}|{grant}")
                    full_rep = recv_frame(sock)
                    assert full_rep.startswith("ok|mode=full|") and "provider_calls=1|" in full_rep, full_rep

                    # Warm turns on the same resident PID (10 iterations)
                    for _ in range(10):
                        t0 = time.perf_counter()
                        send_frame(sock, f"FULL|{prog}|{grant}")
                        rep = recv_frame(sock)
                        warm_ms.append((time.perf_counter() - t0) * 1000.0)
                        assert rep.startswith("ok|mode=full|") and "provider_calls=0|" in rep, rep

                    # Negative 4a: revoked grant over resident
                    (st_pos / "data/grant_state").write_text(f"revoked:{grant}")
                    send_frame(sock, f"FULL|{prog}|{grant}")
                    rev_rep = recv_frame(sock)
                    assert rev_rep == "refuse:grant-revoked", rev_rep

                    # Negative 4b: :unknown uncommitted turn over resident
                    (st_pos / "data/grant_state").write_text(f"active:{grant}")
                    (st_pos / "data/journal_t1").write_text(unk_krr1)
                    send_frame(sock, f"FULL|{prog}|{grant}")
                    unk_rep = recv_frame(sock)
                    assert unk_rep == "refuse:unknown-turn", unk_rep

                    send_frame(sock, "QUIT")
                    bye = recv_frame(sock)
                    assert bye == "BYE", bye
                finally:
                    sock.close()
                    rc = proc.wait(timeout=5)
                assert rc == 0, f"resident exit {rc}"
                g1_res["positive"] = {
                    "passed": True,
                    "audit": audit,
                    "pong": pong,
                    "selftest": st_rep,
                    "fs35_escape_refused": esc_rep,
                    "first_full_turn": full_rep,
                    "warm_turn_samples_ms": warm_ms,
                    "exit_code": rc,
                }
                g1_res["neg_revoked_grant_and_unknown_turn"] = {
                    "passed": True,
                    "revoked_reply": rev_rep,
                    "unknown_turn_reply": unk_rep,
                    "provider_calls": 0,
                }

                # Negative 1: tampered binary SHA-256 -> refused before dispatch
                tampered_elf = tmp / "resident_tampered.elf"
                tampered_elf.write_bytes(elf_path.read_bytes() + b"\x00")
                tampered_elf.chmod(0o755)
                st_neg1 = tmp / "g1_neg1"
                p1, s1, a1 = spawn_resident_and_verify(tampered_elf, elf_sha, st_neg1, extra_fd=False)
                assert p1 is None and s1 is None and (not a1["exe_sha256_match"]), a1
                g1_res["neg_tampered_binary_sha256"] = {
                    "passed": True,
                    "refused_before_dispatch": True,
                    "turns_dispatched": 0,
                    "observed_sha256": a1["exe_sha256"],
                    "expected_sha256": elf_sha,
                }

                # Negative 2: extra inherited FD (>4) -> refused before dispatch
                st_neg2 = tmp / "g1_neg2"
                p2, s2, a2 = spawn_resident_and_verify(elf_path, elf_sha, st_neg2, extra_fd=True)
                assert p2 is None and s2 is None and (not a2["fds_0_to_4_only"]), a2
                g1_res["neg_extra_inherited_fd"] = {
                    "passed": True,
                    "refused_before_dispatch": True,
                    "turns_dispatched": 0,
                    "observed_fds": a2["open_fds"],
                }

                # Negative 3: forbidden syscall under seccomp-bpf
                r_probe = subprocess.run(
                    [str(elf_path), "self-test"],
                    env={"KEXE_ALLOW": "35,37,38,39,41", "KEXE_CAP_RESOURCES_35": str(tmp), "KEXE_SECCOMP": "strict", "KEXE_SANDBOX_PROBE": "1"},
                    capture_output=True, text=True, timeout=15,
                )
                sock_neg = run_seccomp_socket_neg_test()
                assert r_probe.returncode == 120 and sock_neg["killed_by_sigsys"], (r_probe.returncode, r_probe.stderr, sock_neg)
                g1_res["neg_forbidden_syscall_seccomp"] = {
                    "passed": True,
                    "amu_sandbox_probe_exit": r_probe.returncode,
                    "amu_sandbox_probe_stderr": r_probe.stderr.strip(),
                    "bpf_socket_blocked_sigsys": sock_neg["killed_by_sigsys"],
                    "bpf_socket_returncode": sock_neg["returncode"],
                }

                print(json.dumps({"ok": True, "g1": g1_res}), flush=True)
            elif op == "exec_guest":
                name = req["state_name"]
                st = tmp / name
                if req.get("reset", True) and st.exists():
                    shutil.rmtree(st)
                (st / "data").mkdir(parents=True, exist_ok=True)
                for fname, content in req.get("files", {}).items():
                    (st / "data" / fname).write_text(content)
                args = [str(st) if a == "@STATE" else a for a in req["args"]]
                t0 = time.perf_counter()
                r = subprocess.run(
                    [str(elf_path), *args],
                    env={"KEXE_ALLOW": "35,37,38,39,41", "KEXE_CAP_RESOURCES_35": str(st), "KEXE_SECCOMP": "strict"},
                    capture_output=True, text=True, timeout=30,
                )
                exec_ms = (time.perf_counter() - t0) * 1000.0
                out_files = {}
                for fname in req.get("read_files", []):
                    p = st / "data" / fname
                    if p.exists():
                        out_files[fname] = p.read_text()
                print(json.dumps({
                    "ok": True,
                    "returncode": r.returncode,
                    "stdout": r.stdout.strip(),
                    "stderr": r.stderr.strip(),
                    "exec_ms": round(exec_ms, 3),
                    "files": out_files,
                }), flush=True)
            else:
                raise ValueError(f"unknown op: {op}")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
'''


class GadWorker:
    def __init__(self, host: str):
        self.host = host
        b64 = base64.b64encode(REMOTE_WORKER_PY.encode("utf-8")).decode("ascii")
        self.proc = subprocess.Popen(
            ["ssh", "-o", "BatchMode=yes", host, f"python3 -c \"import base64; exec(base64.b64decode('{b64}'))\""],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
        ready = json.loads(self._readline())
        assert ready.get("event") == "ready", ready
        self.tmp_dir = ready["tmp_dir"]
        self.pid = ready["pid"]

    def _readline(self) -> str:
        assert self.proc.stdout is not None
        line = self.proc.stdout.readline()
        if not line:
            err = self.proc.stderr.read() if self.proc.stderr else ""
            raise RuntimeError(f"gad worker EOF (rc={self.proc.poll()}): {err}")
        return line

    def call(self, payload: dict) -> dict:
        assert self.proc.stdin is not None
        t0 = time.perf_counter()
        self.proc.stdin.write(json.dumps(payload) + "\n")
        self.proc.stdin.flush()
        resp = json.loads(self._readline())
        resp["_rpc_ms"] = round((time.perf_counter() - t0) * 1000.0, 3)
        return resp

    def close(self) -> None:
        try:
            if self.proc.poll() is None:
                self.call({"op": "shutdown"})
        except Exception:
            pass
        if self.proc.stdin:
            self.proc.stdin.close()
        self.proc.wait(timeout=15)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path, help="Output directory for receipt.json and artifacts")
    parser.add_argument("--gad-host", default="gad", help="SSH host alias for bare-metal x86_64 Linux node")
    parser.add_argument("--iterations", type=int, default=5, help="Number of iterations for G2 p50/p95 timing (>=5)")
    args = parser.parse_args()

    if args.iterations < 5:
        raise ValueError("--iterations must be >= 5 for real p50/p95 measurements")

    args.output.mkdir(parents=True, exist_ok=True)
    wire_text = WIRE_SRC.read_text()
    resident_text = RESIDENT_SRC.read_text()
    combined_text = wire_text.replace("(:export [])", "(:export [main])", 1) + "\n" + resident_text
    combined_bytes = combined_text.encode("utf-8")
    combined_sha = sha256_bytes(combined_bytes)

    # Canonical synthetic program & grant digests bound to exact combined source
    program_digest = combined_sha
    grant_digest = sha256_bytes(f"KFS1-GRANT|{program_digest}|budget=1000".encode("utf-8"))
    unknown_turn_digest = sha256_bytes(f"turn1-unknown|{program_digest}".encode("utf-8"))
    unknown_krr1_hex = build_krr1_unknown_hex(1, unknown_turn_digest)

    # Capture gad / disk BEFORE any remote staging
    gad_df_before = ssh_df_snapshot(args.gad_host)

    with tempfile.TemporaryDirectory(prefix="amu-fast-sandbox-mac-") as mac_tmp_str:
        mac_tmp = Path(mac_tmp_str)
        combined_src_path = mac_tmp / "combined.kotoba"
        combined_src_path.write_bytes(combined_bytes)

        # 1. Check & compile on 21mbp (aarch64-macos)
        chk = subprocess.run([str(MAC_CLI), "check", str(WIRE_SRC)], capture_output=True, text=True, timeout=30)
        assert chk.returncode == 0 and chk.stdout.strip() == "ok", (chk.returncode, chk.stdout, chk.stderr)

        mac_bin = mac_tmp / "fast-sandbox-resident.macho"
        t0 = time.perf_counter()
        cmp_mac = subprocess.run(
            [str(MAC_CLI), "compile", str(combined_src_path), "--runtime-profile", "amu-command-fs35", "-o", str(mac_bin)],
            capture_output=True, text=True, timeout=120,
        )
        mac_compile_ms = round((time.perf_counter() - t0) * 1000.0, 3)
        assert cmp_mac.returncode == 0, (cmp_mac.returncode, cmp_mac.stdout, cmp_mac.stderr)
        subprocess.run(["/usr/bin/codesign", "--verify", "--strict", str(mac_bin)], check=True, capture_output=True, timeout=15)
        mac_bin_sha = sha256_file(mac_bin)
        mac_bin_bytes = mac_bin.stat().st_size

        # Measure macOS cold start (self-test, N iterations)
        mac_cold_samples = []
        for _ in range(args.iterations):
            rc, out, err, ms = run_mac_guest(mac_bin, mac_tmp / "st_cold", ["self-test"])
            assert rc == 0 and out.strip() == "selftest:ok", (rc, out, err)
            mac_cold_samples.append(ms)

        # Start gad ephemeral /dev/shm worker (guaranteed cleanup in finally!)
        gad = GadWorker(args.gad_host)
        try:
            # 2. Compile on gad x86_64-linux inside /dev/shm/amu-fs-<pid>/
            comp_bytes = LINUX_COMPILER.read_bytes()
            linux_cmp = gad.call({
                "op": "stage_and_compile",
                "compiler_b64": base64.b64encode(comp_bytes).decode("ascii"),
                "source_b64": base64.b64encode(combined_bytes).decode("ascii"),
            })
            assert linux_cmp["ok"], linux_cmp
            linux_bin_sha = linux_cmp["elf_sha256"]
            linux_bin_bytes = linux_cmp["elf_bytes"]
            linux_compile_ms = linux_cmp["compile_ms"]

            # Measure Linux cold start (self-test, N iterations)
            linux_cold = gad.call({"op": "cold_selftest", "iterations": args.iterations})
            assert linux_cold["ok"], linux_cold

            # 3. Gate G1: gad x86_64-linux Resident & Peer-Identity Parity on /dev/shm
            g1_resp = gad.call({
                "op": "run_g1",
                "program_digest": program_digest,
                "grant_digest": grant_digest,
                "unknown_krr1_hex": unknown_krr1_hex,
            })
            assert g1_resp["ok"], g1_resp
            g1 = g1_resp["g1"]

            # 4. Gate G2: Baseline single-ISA controls
            mac_base_dir = mac_tmp / "g2_baseline_mac"
            (mac_base_dir / "data").mkdir(parents=True, exist_ok=True)
            (mac_base_dir / "data/grant_state").write_text(f"active:{grant_digest}")
            rc, out, err, mac_full_ms = run_mac_guest(
                mac_bin, mac_base_dir, ["run-full", "@fd3", "2", program_digest, grant_digest]
            )
            assert rc == 0, (rc, out, err)
            head_m, base_mac = parse_kv(out)
            assert head_m == "ok" and base_mac["provider_calls"] == "1" and base_mac["remaining_fuel"] == "400", (head_m, base_mac)

            linux_base_resp = gad.call({
                "op": "exec_guest",
                "state_name": "g2_baseline_linux",
                "files": {"grant_state": f"active:{grant_digest}"},
                "args": ["run-full", "@STATE", "1", program_digest, grant_digest],
            })
            assert linux_base_resp["returncode"] == 0, linux_base_resp
            head_l, base_linux = parse_kv(linux_base_resp["stdout"])
            assert head_l == "ok" and base_linux["provider_calls"] == "1" and base_linux["remaining_fuel"] == "400", (head_l, base_linux)

            # Assert cross-ISA single-ISA baseline bit-for-bit parity
            assert base_mac["value_cid"] == base_linux["value_cid"], (base_mac, base_linux)
            assert base_mac["acc"] == base_linux["acc"], (base_mac, base_linux)
            assert base_mac["remaining_fuel"] == base_linux["remaining_fuel"] == "400"
            assert base_mac["journal_head"] == base_linux["journal_head"]

            baseline_value_cid = base_mac["value_cid"]
            baseline_acc = int(base_mac["acc"])
            baseline_fuel = int(base_mac["remaining_fuel"])
            baseline_jhead = base_mac["journal_head"]

            # 5. Gate G2 Direction A: gad x86_64-linux -> 21mbp aarch64-darwin (N iterations)
            dir_a_pause_ms = []
            dir_a_resume_exec_ms = []
            dir_a_resume_e2e_ms = []
            dir_a_sample_krs1_hex = ""
            dir_a_sample_krs1_sha = ""
            dir_a_sample_krs1_bytes = 0
            dir_a_sample_j1_hex = ""

            for idx in range(args.iterations):
                t_e2e = time.perf_counter()
                p_resp = gad.call({
                    "op": "exec_guest",
                    "state_name": f"g2_dir_a_pause_{idx}",
                    "files": {"grant_state": f"active:{grant_digest}"},
                    "args": ["pause", "@STATE", "1", program_digest, grant_digest, "5"],
                    "read_files": ["journal_t1", "checkpoint_krs1"],
                })
                assert p_resp["returncode"] == 0, p_resp
                p_head, p_kv = parse_kv(p_resp["stdout"])
                assert p_head == "paused" and p_kv["step"] == "5" and p_kv["provider_calls"] == "1", (p_head, p_kv)
                krs1_hex = p_kv["krs1_hex"]
                krs1_sha = p_kv["krs1_sha256"]
                krs1_raw = bytes.fromhex(krs1_hex)
                assert sha256_bytes(krs1_raw) == krs1_sha
                j1_hex = p_resp["files"]["journal_t1"]

                mac_res_dir = mac_tmp / f"g2_dir_a_resume_{idx}"
                (mac_res_dir / "data").mkdir(parents=True, exist_ok=True)
                (mac_res_dir / "data/grant_state").write_text(f"active:{grant_digest}")
                (mac_res_dir / "data/journal_t1").write_text(j1_hex)

                rc, out, err, res_ms = run_mac_guest(
                    mac_bin, mac_res_dir, ["resume", "@fd3", "2", program_digest, krs1_hex]
                )
                e2e_ms = (time.perf_counter() - t_e2e) * 1000.0
                assert rc == 0, (rc, out, err)
                r_head, r_kv = parse_kv(out)
                assert r_head == "ok" and r_kv["mode"] == "resume", (r_head, r_kv)
                assert r_kv["origin_isa"] == "1" and r_kv["isa"] == "2", r_kv
                assert r_kv["value_cid"] == baseline_value_cid, (r_kv, baseline_value_cid)
                assert int(r_kv["acc"]) == baseline_acc
                assert int(r_kv["remaining_fuel"]) == baseline_fuel
                assert int(r_kv["provider_calls"]) == 0
                assert r_kv["journal_head"] == baseline_jhead

                dir_a_pause_ms.append(p_resp["exec_ms"])
                dir_a_resume_exec_ms.append(res_ms)
                dir_a_resume_e2e_ms.append(e2e_ms)
                if idx == 0:
                    dir_a_sample_krs1_hex = krs1_hex
                    dir_a_sample_krs1_sha = krs1_sha
                    dir_a_sample_krs1_bytes = len(krs1_raw)
                    dir_a_sample_j1_hex = j1_hex

            # 6. Gate G2 Direction B: 21mbp aarch64-darwin -> gad x86_64-linux (N iterations)
            dir_b_pause_ms = []
            dir_b_resume_exec_ms = []
            dir_b_resume_e2e_ms = []
            dir_b_sample_krs1_hex = ""
            dir_b_sample_krs1_sha = ""
            dir_b_sample_krs1_bytes = 0
            dir_b_sample_j1_hex = ""

            for idx in range(args.iterations):
                t_e2e = time.perf_counter()
                mac_p_dir = mac_tmp / f"g2_dir_b_pause_{idx}"
                (mac_p_dir / "data").mkdir(parents=True, exist_ok=True)
                (mac_p_dir / "data/grant_state").write_text(f"active:{grant_digest}")
                rc, out, err, p_ms = run_mac_guest(
                    mac_bin, mac_p_dir, ["pause", "@fd3", "2", program_digest, grant_digest, "5"]
                )
                assert rc == 0, (rc, out, err)
                p_head, p_kv = parse_kv(out)
                assert p_head == "paused" and p_kv["step"] == "5" and p_kv["provider_calls"] == "1", (p_head, p_kv)
                krs1_hex = p_kv["krs1_hex"]
                krs1_sha = p_kv["krs1_sha256"]
                krs1_raw = bytes.fromhex(krs1_hex)
                assert sha256_bytes(krs1_raw) == krs1_sha
                j1_hex = (mac_p_dir / "data/journal_t1").read_text()

                r_resp = gad.call({
                    "op": "exec_guest",
                    "state_name": f"g2_dir_b_resume_{idx}",
                    "files": {"grant_state": f"active:{grant_digest}", "journal_t1": j1_hex},
                    "args": ["resume", "@STATE", "1", program_digest, krs1_hex],
                })
                e2e_ms = (time.perf_counter() - t_e2e) * 1000.0
                assert r_resp["returncode"] == 0, r_resp
                r_head, r_kv = parse_kv(r_resp["stdout"])
                assert r_head == "ok" and r_kv["mode"] == "resume", (r_head, r_kv)
                assert r_kv["origin_isa"] == "2" and r_kv["isa"] == "1", r_kv
                assert r_kv["value_cid"] == baseline_value_cid, (r_kv, baseline_value_cid)
                assert int(r_kv["acc"]) == baseline_acc
                assert int(r_kv["remaining_fuel"]) == baseline_fuel
                assert int(r_kv["provider_calls"]) == 0
                assert r_kv["journal_head"] == baseline_jhead

                dir_b_pause_ms.append(p_ms)
                dir_b_resume_exec_ms.append(r_resp["exec_ms"])
                dir_b_resume_e2e_ms.append(e2e_ms)
                if idx == 0:
                    dir_b_sample_krs1_hex = krs1_hex
                    dir_b_sample_krs1_sha = krs1_sha
                    dir_b_sample_krs1_bytes = len(krs1_raw)
                    dir_b_sample_j1_hex = j1_hex

            # 7. Gate G2 Negative Controls on BOTH ISAs!
            neg_results: dict[str, dict] = {}

            # 7a. RevokeGrant between Pause and Resume on BOTH ISAs
            mac_rev_dir = mac_tmp / "g2_neg_revoke_mac"
            (mac_rev_dir / "data").mkdir(parents=True, exist_ok=True)
            (mac_rev_dir / "data/grant_state").write_text(f"revoked:{grant_digest}")
            (mac_rev_dir / "data/journal_t1").write_text(dir_a_sample_j1_hex)
            rc_m, out_m, _, _ = run_mac_guest(
                mac_bin, mac_rev_dir, ["resume", "@fd3", "2", program_digest, dir_a_sample_krs1_hex]
            )
            r_l = gad.call({
                "op": "exec_guest",
                "state_name": "g2_neg_revoke_linux",
                "files": {"grant_state": f"revoked:{grant_digest}", "journal_t1": dir_b_sample_j1_hex},
                "args": ["resume", "@STATE", "1", program_digest, dir_b_sample_krs1_hex],
            })
            assert rc_m == 69 and out_m.strip() == "refuse:grant-revoked|provider_calls=0", (rc_m, out_m)
            assert r_l["returncode"] == 69 and r_l["stdout"] == "refuse:grant-revoked|provider_calls=0", r_l
            neg_results["revoke_grant_between_pause_and_resume"] = {
                "passed": True,
                "macos_reply": out_m.strip(),
                "linux_reply": r_l["stdout"],
                "provider_calls": 0,
            }

            # 7b. Tampered checkpoints on BOTH ISAs
            tampered_a = make_tampered_krs1_cases(dir_a_sample_krs1_hex)
            tampered_b = make_tampered_krs1_cases(dir_b_sample_krs1_hex)
            for case_name in tampered_a:
                bad_hex_mac, expected_prefix = tampered_a[case_name]
                bad_hex_linux, _ = tampered_b[case_name]
                st_m = mac_tmp / f"g2_neg_{case_name}_mac"
                (st_m / "data").mkdir(parents=True, exist_ok=True)
                (st_m / "data/grant_state").write_text(f"active:{grant_digest}")
                (st_m / "data/journal_t1").write_text(dir_a_sample_j1_hex)
                rc_m, out_m, _, _ = run_mac_guest(
                    mac_bin, st_m, ["resume", "@fd3", "2", program_digest, bad_hex_mac]
                )
                r_l = gad.call({
                    "op": "exec_guest",
                    "state_name": f"g2_neg_{case_name}_linux",
                    "files": {"grant_state": f"active:{grant_digest}", "journal_t1": dir_b_sample_j1_hex},
                    "args": ["resume", "@STATE", "1", program_digest, bad_hex_linux],
                })
                assert rc_m == 69 and out_m.strip() == f"{expected_prefix}|provider_calls=0", (case_name, rc_m, out_m)
                assert r_l["returncode"] == 69 and r_l["stdout"] == f"{expected_prefix}|provider_calls=0", (case_name, r_l)
                neg_results[f"tampered_{case_name}"] = {
                    "passed": True,
                    "macos_reply": out_m.strip(),
                    "linux_reply": r_l["stdout"],
                    "provider_calls": 0,
                }

            # 7c. :unknown uncommitted turn on resume on BOTH ISAs
            st_unk_m = mac_tmp / "g2_neg_unknown_turn_mac"
            (st_unk_m / "data").mkdir(parents=True, exist_ok=True)
            (st_unk_m / "data/grant_state").write_text(f"active:{grant_digest}")
            (st_unk_m / "data/journal_t1").write_text(unknown_krr1_hex)
            rc_m, out_m, _, _ = run_mac_guest(
                mac_bin, st_unk_m, ["resume", "@fd3", "2", program_digest, dir_a_sample_krs1_hex]
            )
            r_l = gad.call({
                "op": "exec_guest",
                "state_name": "g2_neg_unknown_turn_linux",
                "files": {"grant_state": f"active:{grant_digest}", "journal_t1": unknown_krr1_hex},
                "args": ["resume", "@STATE", "1", program_digest, dir_b_sample_krs1_hex],
            })
            assert rc_m == 69 and out_m.strip() == "refuse:unknown-turn|provider_calls=0", (rc_m, out_m)
            assert r_l["returncode"] == 69 and r_l["stdout"] == "refuse:unknown-turn|provider_calls=0", r_l
            neg_results["unknown_uncommitted_turn"] = {
                "passed": True,
                "macos_reply": out_m.strip(),
                "linux_reply": r_l["stdout"],
                "provider_calls": 0,
            }

            gad_tmp_dir = gad.tmp_dir
        finally:
            gad.close()

    # Capture gad / disk AFTER remote worker exited & cleaned /dev/shm/amu-fs-<pid>/
    gad_df_after = ssh_df_snapshot(args.gad_host)
    assert gad_tmp_dir.split("/")[-1] not in gad_df_after["leftover_amu_fs_dirs"], gad_df_after

    receipt = {
        "schema": "amu.fast-sandbox-cross-isa.v1",
        "ticket": "KOTOBA-1043",
        "parent_ticket": "KOTOBA-1041",
        "timestamp_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "git_head": git_rev(),
        "hosts": {
            "darwin": {
                "platform": platform.platform(),
                "machine": platform.machine(),
            },
            "linux": {
                "ssh_host": args.gad_host,
                "staging_tmpfs": gad_tmp_dir,
            },
        },
        "sources": {
            "wire_path": "seed/runtime/fast-sandbox-wire.kotoba",
            "wire_sha256": sha256_file(WIRE_SRC),
            "resident_path": "seed/tests/fast-sandbox-resident.kotoba",
            "resident_sha256": sha256_file(RESIDENT_SRC),
            "combined_sha256": combined_sha,
        },
        "compilers_and_binaries": {
            "aarch64_macos": {
                "compiler": "seed/bootstrap/aarch64-macos/amu-cli.macho",
                "compiler_sha256": sha256_file(MAC_CLI),
                "runtime_profile": "amu-command-fs35",
                "binary_sha256": mac_bin_sha,
                "binary_bytes": mac_bin_bytes,
                "codesign_strict_verified": True,
                "compile_ms": mac_compile_ms,
            },
            "x86_64_linux": {
                "compiler": "bin/amu-linux-x86_64",
                "compiler_sha256": sha256_file(LINUX_COMPILER),
                "target": "x86_64-linux",
                "format": "static",
                "binary_sha256": linux_bin_sha,
                "binary_bytes": linux_bin_bytes,
                "compile_ms": linux_compile_ms,
            },
        },
        "gate_g1_linux_resident_parity": {
            "passed": True,
            "positive": {
                "passed": g1["positive"]["passed"],
                "peer_identity_audit": g1["positive"]["audit"],
                "pong": g1["positive"]["pong"],
                "selftest": g1["positive"]["selftest"],
                "fs35_escape_refused": g1["positive"]["fs35_escape_refused"],
                "exit_code": g1["positive"]["exit_code"],
            },
            "negative_controls": {
                "tampered_binary_sha256": g1["neg_tampered_binary_sha256"],
                "extra_inherited_fd": g1["neg_extra_inherited_fd"],
                "forbidden_syscall_seccomp": g1["neg_forbidden_syscall_seccomp"],
                "revoked_grant_and_unknown_turn": g1["neg_revoked_grant_and_unknown_turn"],
            },
        },
        "gate_g2_cross_isa_resume": {
            "passed": True,
            "baseline_single_isa": {
                "program_digest": program_digest,
                "grant_digest": grant_digest,
                "value_cid": baseline_value_cid,
                "acc": baseline_acc,
                "remaining_fuel": baseline_fuel,
                "journal_head": baseline_jhead,
                "macos_equals_linux_bit_for_bit": True,
            },
            "direction_a_linux_to_macos": {
                "passed": True,
                "iterations": args.iterations,
                "origin_isa": "x86_64-linux",
                "target_isa": "aarch64-macos",
                "safepoint_id": 5,
                "checkpoint_bytes": dir_a_sample_krs1_bytes,
                "checkpoint_sha256": dir_a_sample_krs1_sha,
                "value_cid_matches_baseline": True,
                "remaining_fuel_exact_match": True,
                "provider_calls_on_resume": 0,
            },
            "direction_b_macos_to_linux": {
                "passed": True,
                "iterations": args.iterations,
                "origin_isa": "aarch64-macos",
                "target_isa": "x86_64-linux",
                "safepoint_id": 5,
                "checkpoint_bytes": dir_b_sample_krs1_bytes,
                "checkpoint_sha256": dir_b_sample_krs1_sha,
                "value_cid_matches_baseline": True,
                "remaining_fuel_exact_match": True,
                "provider_calls_on_resume": 0,
            },
            "negative_controls": neg_results,
        },
        "latencies_ms": {
            "compile_aarch64_macos_ms": mac_compile_ms,
            "compile_x86_64_linux_ms": linux_compile_ms,
            "cold_start_aarch64_macos": summarize_ms(mac_cold_samples),
            "cold_start_x86_64_linux": summarize_ms(linux_cold["samples_ms"]),
            "warm_turn_x86_64_linux_resident": summarize_ms(g1["positive"]["warm_turn_samples_ms"]),
            "krs1_pause_x86_64_linux": summarize_ms(dir_a_pause_ms),
            "krs1_pause_aarch64_macos": summarize_ms(dir_b_pause_ms),
            "cross_isa_resume_linux_to_macos_exec": summarize_ms(dir_a_resume_exec_ms),
            "cross_isa_resume_linux_to_macos_e2e_incl_ssh": summarize_ms(dir_a_resume_e2e_ms),
            "cross_isa_resume_macos_to_linux_exec": summarize_ms(dir_b_resume_exec_ms),
            "cross_isa_resume_macos_to_linux_e2e_incl_ssh": summarize_ms(dir_b_resume_e2e_ms),
            "checkpoint_payload_bytes": dir_a_sample_krs1_bytes,
        },
        "gad_disk_safety": {
            "staging_dir_removed": gad_tmp_dir.split("/")[-1] not in gad_df_after["leftover_amu_fs_dirs"],
            "leftover_amu_fs_dirs_after": gad_df_after["leftover_amu_fs_dirs"],
            "harness_writes_to_gad_root_bytes": 0,
            "root_used_bytes_before": gad_df_before["root_used_bytes"],
            "root_used_bytes_after": gad_df_after["root_used_bytes"],
            "root_delta_bytes_host_observed": gad_df_after["root_used_bytes"] - gad_df_before["root_used_bytes"],
            "df_h_before": gad_df_before["df_h"],
            "df_h_after": gad_df_after["df_h"],
        },
    }

    receipt_path = args.output / "receipt.json"
    receipt_path.write_text(json.dumps(receipt, indent=2, sort_keys=False) + "\n")
    print(json.dumps({
        "status": "PASS",
        "receipt": str(receipt_path),
        "g1_passed": receipt["gate_g1_linux_resident_parity"]["passed"],
        "g2_passed": receipt["gate_g2_cross_isa_resume"]["passed"],
        "baseline_value_cid": baseline_value_cid,
        "macos_binary_sha256": mac_bin_sha,
        "linux_binary_sha256": linux_bin_sha,
        "gad_staging_removed": receipt["gad_disk_safety"]["staging_dir_removed"],
        "gad_leftover_amu_fs_dirs": receipt["gad_disk_safety"]["leftover_amu_fs_dirs_after"],
        "gad_root_delta_bytes_host_observed": receipt["gad_disk_safety"]["root_delta_bytes_host_observed"],
        "latencies_summary": {
            "compile_mac_ms": mac_compile_ms,
            "compile_linux_ms": linux_compile_ms,
            "cold_mac_p50_p95": [receipt["latencies_ms"]["cold_start_aarch64_macos"]["p50_ms"], receipt["latencies_ms"]["cold_start_aarch64_macos"]["p95_ms"]],
            "cold_linux_p50_p95": [receipt["latencies_ms"]["cold_start_x86_64_linux"]["p50_ms"], receipt["latencies_ms"]["cold_start_x86_64_linux"]["p95_ms"]],
            "warm_linux_p50_p95": [receipt["latencies_ms"]["warm_turn_x86_64_linux_resident"]["p50_ms"], receipt["latencies_ms"]["warm_turn_x86_64_linux_resident"]["p95_ms"]],
            "pause_linux_p50_p95": [receipt["latencies_ms"]["krs1_pause_x86_64_linux"]["p50_ms"], receipt["latencies_ms"]["krs1_pause_x86_64_linux"]["p95_ms"]],
            "pause_mac_p50_p95": [receipt["latencies_ms"]["krs1_pause_aarch64_macos"]["p50_ms"], receipt["latencies_ms"]["krs1_pause_aarch64_macos"]["p95_ms"]],
            "resume_l2m_exec_p50_p95": [receipt["latencies_ms"]["cross_isa_resume_linux_to_macos_exec"]["p50_ms"], receipt["latencies_ms"]["cross_isa_resume_linux_to_macos_exec"]["p95_ms"]],
            "resume_l2m_e2e_p50_p95": [receipt["latencies_ms"]["cross_isa_resume_linux_to_macos_e2e_incl_ssh"]["p50_ms"], receipt["latencies_ms"]["cross_isa_resume_linux_to_macos_e2e_incl_ssh"]["p95_ms"]],
            "resume_m2l_exec_p50_p95": [receipt["latencies_ms"]["cross_isa_resume_macos_to_linux_exec"]["p50_ms"], receipt["latencies_ms"]["cross_isa_resume_macos_to_linux_exec"]["p95_ms"]],
            "resume_m2l_e2e_p50_p95": [receipt["latencies_ms"]["cross_isa_resume_macos_to_linux_e2e_incl_ssh"]["p50_ms"], receipt["latencies_ms"]["cross_isa_resume_macos_to_linux_e2e_incl_ssh"]["p95_ms"]],
            "checkpoint_bytes": dir_a_sample_krs1_bytes,
        },
    }, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
