#!/usr/bin/env python3
"""Drive the signed native resident with fixed controller bytes and observe its effects."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import select
import shutil
import signal
import socket
import struct
import subprocess
import tarfile
from threading import Barrier, Lock
import time


REPO = Path(__file__).resolve().parents[2]
FIXTURE = REPO / "seed/tests/llm-v1-darwin-resident.kotoba"
PEER_SOURCE = REPO / "seed/tests/macos-resident-provider-fixture.kotoba"
PROFILE = "amu-program-resident-v1"
SCHEMA = "768859620bef185169b794b3ca1dbabb0de8e96186c61e698e61418afd27a034"
DISPATCH = "amu: resident provider-dispatch\n"
ZERO = bytes(32)
PEER_FILE = "amu-resident-provider-fixture.macho"
PEER_MODEL = ":amu-resident-fixture-v1"
PEER_LOCATOR = "local:resident-unnamed-unix-v1"
PEER_PROVIDER = "synthetic-uds-v1"
ORIGIN_NODE = b"amu-fixture-node-v1"
ORIGIN_ID = b"fixture-response-7"
KRJ3_HEADER = 424
BASE_RESIDENT = "d3ec11ce0ea9b01fe0b3fa9ae3af4f0224bb404e"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def revision():
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()


def u32(value):
    return struct.pack("<I", value)


def integer(data, offset=0):
    return struct.unpack_from("<I", data, offset)[0]


def code_directory_page_size(image):
    data = image.read_bytes()
    assert struct.unpack_from("<2I", data) == (0xFEEDFACF, 0x0100000C)
    cursor = 32
    for _ in range(integer(data, 16)):
        command, size = struct.unpack_from("<2I", data, cursor)
        if command == 0x1D:
            offset, size = struct.unpack_from("<2I", data, cursor + 8)
            signature = data[offset:offset + size]
            magic, total, slots = struct.unpack_from(">3I", signature)
            assert magic == 0xFADE0CC0 and total <= len(signature)
            for slot in range(slots):
                kind, at = struct.unpack_from(">2I", signature, 12 + slot * 8)
                if kind == 0:
                    assert struct.unpack_from(">I", signature, at)[0] == 0xFADE0C02
                    assert signature[at + 36:at + 38] == b"\x20\x02"  # full SHA-256
                    pages = 1 << signature[at + 39]
                    code_slots, limit = struct.unpack_from(">2I", signature, at + 28)
                    assert limit == offset and code_slots == (limit + pages - 1) // pages
                    return pages
            break
        cursor += size
    raise AssertionError("missing primary arm64 CodeDirectory")


def cdhash(image):
    details = subprocess.run(["/usr/bin/codesign", "--display", "--verbose=4", image], check=True,
                             capture_output=True, text=True, timeout=10).stderr
    value, = (line.removeprefix("CDHash=") for line in details.splitlines() if line.startswith("CDHash="))
    assert len(bytes.fromhex(value)) == 20
    return value


def peer_tuple(peer, expected_cdhash=None):
    return (f"KPT1\ntransport=af-unix-stream\nendpoint={PEER_LOCATOR}\npath=/v1/chat/completions\n"
            f"provider={PEER_PROVIDER}\nmodel={PEER_MODEL}\nsha256={digest(peer)}\n"
            f"cdhash={expected_cdhash or cdhash(peer)}\n").encode()


def ids(session, turn):
    return session.to_bytes(16, "big") + turn.to_bytes(16, "big")


def framed(data):
    return u32(len(data)) + data


def controller_record(kind, pair, payload=b""):
    return framed(b"KRC1" + u32(kind) + pair + payload)


def request(prompt, model=":synthetic/model"):
    model, system, prompt = model.encode(), b"fixture system", prompt.encode()
    payload = model + system + prompt
    return struct.pack("<4s15I", b"KLM1", 1, 11, len(model), len(system), len(prompt), 42, 125,
                       len(payload), 65536, 0, 0, 0, 0, 0, 0) + payload


def command(mode, pair):
    return mode.encode() + b"|" + pair[16:].hex().encode()


class Resident:
    def __init__(self, cli, image, state, state_id, diagnostics, extra_fd=(), *, staging=None, cwd=None,
                 peer=None, peer_tuple_digest=None, env=None):
        self.diagnostics = diagnostics
        command = [cli, "run-resident", image, "--state", state, "--state-id", state_id]
        if staging is not None:
            command += ["--staging-root", staging]
        if peer is not None:
            command += ["--provider-fixture", peer]
        with diagnostics.open("wb") as log:
            self.process = subprocess.Popen(command, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log,
                                            bufsize=0, pass_fds=extra_fd, env=env)
        self.pid = None
        self.generation = None
        self.artifact = digest(image)
        self.peer_tuple_digest = peer_tuple_digest
        self.grants = {}

    def __enter__(self):
        return self

    def __exit__(self, *_):
        if self.process.poll() is None:
            self.process.kill()
            self.process.wait(timeout=10)
            if self.pid is not None:
                try:
                    os.kill(self.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        self.process.stdin.close()
        self.process.stdout.close()

    def read(self, timeout=15):
        fd = self.process.stdout.fileno()
        deadline = time.monotonic() + timeout

        def exact(size):
            result = bytearray()
            while len(result) < size:
                timeout = max(0, deadline - time.monotonic())
                if not select.select([fd], [], [], timeout)[0]:
                    raise AssertionError(f"controller reply timed out: {self.log()!r}")
                data = os.read(fd, size - len(result))
                if not data:
                    raise AssertionError(f"controller EOF, exit {self.process.poll()}: {self.log()!r}")
                result.extend(data)
            return bytes(result)

        length = integer(exact(4))
        assert 40 <= length <= 66156, f"unexpected reply frame size {length}, {self.log()!r}"
        frame = exact(length)
        assert frame[:4] == b"KRO1" and frame[5:8] == bytes(3), frame[:40]
        return frame[4], frame[8:40], frame[40:]

    def expect(self, kind, pair=ZERO, payload=None, timeout=15):
        actual, actual_pair, body = self.read(timeout)
        assert (actual, actual_pair) == (kind, pair), (kind, actual, actual_pair.hex(), body, self.log())
        if payload is not None:
            assert body == payload, (body, payload, self.log())
        return body

    def start(self):
        body = self.expect(1)
        assert len(body) == 20 and body[4:] != bytes(16)
        self.pid, self.generation = integer(body), body[4:].hex()
        assert self.pid > 0 and self.pid != self.process.pid
        os.kill(self.pid, 0)
        return self.pid, self.generation

    def approval(self, pair, prompt, *, model=":synthetic/model", expires=None, **edits):
        registered = self.peer_tuple_digest is not None
        if registered and model == ":synthetic/model":
            model = PEER_MODEL
        fields = dict(artifact=self.artifact, generation=self.generation, principal=self.pid, wire=11,
                      schema=SCHEMA, profile=PROFILE, session=pair[:16].hex(), turn=pair[16:].hex(),
                      request=hashlib.sha256(request(prompt, model)).hexdigest(),
                      provider=PEER_PROVIDER if registered else "synthetic-v1",
                      endpoint=PEER_LOCATOR if registered else "local:wire11-fixture",
                      model=PEER_MODEL if registered else ":synthetic/model")
        if registered:
            fields["tuple"] = self.peer_tuple_digest
        fields.update(expires=int(time.time()) + 30 if expires is None else expires, tokens=42)
        fields.update(edits)
        body = "".join(f"{key}={value}\n" for key, value in fields.items()).encode()
        return controller_record(2, pair, body)

    def write(self, data, *, fragments=()):
        fd = self.process.stdin.fileno()
        start = 0
        for end in (*fragments, len(data)):
            while start < end:
                start += os.write(fd, data[start:end])
            if end != len(data):
                time.sleep(0.005)

    def input(self, pair, mode):
        self.write(controller_record(1, pair, command(mode, pair)))

    def arm(self, pair, prompt, **edits):
        grant = self.approval(pair, prompt, **edits)
        self.write(grant)
        self.expect(3, pair, b"")
        self.grants[pair] = grant
        return grant

    def lookup(self, pair, kind, payload=None):
        self.write(controller_record(3, pair))
        return self.expect(kind, pair, payload)

    def lookup_origin(self, pair, run, kind, payload):
        self.write(controller_record(7, pair, run.encode() + u32(1)))
        return self.expect(kind, pair, payload)

    def finish(self, status, *, eof=False, timeout=15):
        if eof:
            self.process.stdin.close()
        self.expect(7, ZERO, u32(status), timeout=timeout)
        assert self.process.wait(timeout=10) == status, self.log()
        assert self.process.stdout.read() == b"", self.log()

    def log(self):
        return self.diagnostics.read_text(errors="replace")

    def calls(self, expected):
        assert self.log().count(DISPATCH) == expected, self.log()

    def wait_log(self, message):
        deadline = time.monotonic() + 5
        while message not in self.log():
            assert self.process.poll() is None and time.monotonic() < deadline, self.log()
            time.sleep(0.005)

    def kill(self):
        self.process.kill()
        try:
            os.kill(self.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        assert self.process.wait(timeout=10) == -signal.SIGKILL, self.log()

    def refused_start(self, diagnostic):
        assert self.process.wait(timeout=15) == 69, self.log()
        assert self.process.stdout.read() == b"" and diagnostic in self.log(), self.log()
        self.calls(0)


def tree_contents(root):
    contents = []
    for path in sorted(root.rglob("*")):
        rel = str(path.relative_to(root))
        if path.is_symlink():
            contents.append((rel, "link", os.readlink(path)))
        elif path.is_file():
            contents.append((rel, "file", path.stat().st_mode, digest(path)))
        else:
            contents.append((rel, "directory", path.stat().st_mode))
    return contents


def wait_for(current, probe):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline and current.process.poll() is None:
        result = probe()
        if result:
            return result
        time.sleep(0.01)
    raise AssertionError(f"staging observation unavailable: {current.log()!r}")


def result_payload(body, tag):
    frame = body[4:]
    assert integer(body) == len(frame) and frame[:4] == b"KLR1"
    assert struct.unpack_from("<3I", frame, 4) == (1, 11, tag)
    usage = struct.unpack_from("<QQ", frame, 32)
    if tag == 1:
        assert frame[64:] == b"fixture answer:synthetic/stop" and usage == (7, 1)
    else:
        assert frame[64:] == b":synthetic/failurefixture error" and usage == (0, 0)
        assert integer(frame, 48) == 1
    return body


def initialize(cli, path):
    output = subprocess.check_output([cli, "init-resident-state", path], text=True, timeout=10)
    prefix, identity = output.rstrip("\n").split(" ")
    assert prefix == "state-id" and len(bytes.fromhex(identity)) == 16
    return identity


def normal_input(current, pair, mode):
    current.input(pair, mode)
    current.expect(2, pair, b"")


def start_of_unix_second():
    while True:
        sampled = time.time()
        second = int(sampled)
        if sampled - second < 0.2:
            return second
        time.sleep(0.01)


def provider_counts(current, *, connect, submitted=(), committed=0, delivered=0):
    lines = current.log().splitlines()
    prefix = "amu: resident provider-submit "
    writes = [line[len(prefix):].split() for line in lines if line.startswith(prefix)]
    actual = [(phase, int(size)) for phase, size in writes]
    received_prefix = "amu: resident fixture-request-bytes "
    received = [int(line[len(received_prefix):]) for line in lines if line.startswith(received_prefix)]
    assert lines.count("amu: resident provider-connect") == connect, current.log()
    assert actual == list(submitted), current.log()
    assert lines.count("amu: resident provider-commit") == committed, current.log()
    assert lines.count("amu: resident provider-delivery") == delivered, current.log()
    calls = sum(phase == "started" for phase, _ in actual)
    current.calls(calls)
    return calls, dict(connectAttempts=connect, firstSubmitted=sum(size > 0 for _, size in actual),
                       writeStarts=calls, submittedBytes=sum(size for _, size in actual),
                       fixtureRequestBytes=received, commits=committed, deliveries=delivered)


def provider_request_body(prompt):
    return (b'{"model":"amu-resident-fixture-v1","stream":false,"max_tokens":42,"temperature":0.125,'
            b'"messages":[{"role":"system","content":"fixture system"},{"role":"user","content":'
            + json.dumps(prompt, ensure_ascii=False).encode() + b"}]}")


def provider_request_size(prompt):
    body = provider_request_body(prompt)
    return len(b"POST /v1/chat/completions HTTP/1.1\r\nHost: amu-resident-fixture\r\n"
               b"Content-Type: application/json\r\nAccept: application/json\r\nConnection: close\r\n"
               + f"Content-Length: {len(body)}\r\n\r\n".encode() + body)


def fixture_child(current):
    rows = subprocess.check_output(["/bin/ps", "-ax", "-o", "pid=", "-o", "ppid="], text=True, timeout=5)
    for line in rows.splitlines():
        child, parent = map(int, line.split())
        if parent == current.process.pid and child != current.pid:
            return child
    return None


def hex_digest(value):
    return hashlib.sha256(value).hexdigest().encode()


def seal_krj3(header, frame, receipt):
    payload = struct.pack("<II", len(frame), len(receipt)) + frame + receipt
    return header + hex_digest(header + payload) + payload


def run_provider_gate(cli, image, output, controls, staging, row, legacy=None):
    peer = controls / PEER_FILE
    peer_identity = cdhash(peer)
    assert code_directory_page_size(peer) == 4096
    canonical = peer_tuple(peer)
    tuple_digest = hashlib.sha256(canonical).hexdigest()
    state = output / "state-provider"
    state_id = initialize(cli, state)
    journal = state / PROFILE / "journal"

    def launch(name, *, tool=cli, fixture=peer, tuple_pin=tuple_digest, env=None):
        return Resident(tool, image, state, state_id, output / f"{name}.stderr", staging=staging,
                        peer=fixture, peer_tuple_digest=tuple_pin, env=env)

    def controlled(name):
        return controls / name / "amu-cli.macho"

    def result(current, pair, prompt, terminal=False, eligible=True):
        body = current.expect(4, pair)
        frame = body[4:]
        assert integer(body) == len(frame) and frame[:12] == b"KLR1" + u32(1) + u32(11)
        if terminal:
            code, message = b":synthetic/fixture-rejected", b"fixture declined request"
            assert struct.unpack_from("<5IQQI", frame, 12) == (2, 0, 0, len(code), len(message), 0, 0, 0)
            assert frame[64:] == code + message
        else:
            assert struct.unpack_from("<5IQQI", frame, 12) == (1, 14, 5, 0, 0, 7, 1, 0)
            assert frame[64:] == b"fixture answer:stop"
        current.expect(9, pair, b"")
        current.expect(2, pair, b"")
        recovered, receipt = verify_journal(current, pair, prompt, frame, eligible=eligible and not terminal)
        current.lookup_origin(pair, current.generation, 12 if receipt else 14, recovered + receipt)
        return body

    def verify_journal(current, pair, prompt, frame=None, *, eligible=True):
        raw = (journal / pair[:16].hex() / pair[16:].hex()).read_bytes()
        grant = current.grants[pair]
        assert grant[:8] == u32(len(grant) - 4) + b"KRC1"
        grant_hash = hex_digest(grant[44:])
        body_hash = hex_digest(provider_request_body(prompt))
        klm = hex_digest(request(prompt, PEER_MODEL))
        header = (b"KRJ3" + pair + digest(image).encode() + klm + u32(42) + u32(65536)
                  + tuple_digest.encode() + PROFILE.encode() + b"\n" + current.generation.encode()
                  + u32(1) + grant_hash + body_hash)
        assert len(header) == KRJ3_HEADER and raw.startswith(header), raw[:len(header)]
        if frame is None:
            length = integer(raw, KRJ3_HEADER + 64)
            frame = raw[KRJ3_HEADER + 72:KRJ3_HEADER + 72 + length]
            assert frame.startswith(b"KLR1")
        receipt = (b"KOR1" + tuple_digest.encode() + grant_hash + pair + current.generation.encode() + u32(1)
                   + body_hash + klm + hex_digest(frame) + struct.pack("<IQQI", 1, 7, 1, 200)
                   + PEER_MODEL[1:].encode() + ORIGIN_NODE + ORIGIN_ID) if eligible else b""
        assert raw == seal_krj3(header, frame, receipt)
        return framed(frame), receipt

    ok, error = ids(101, 1), ids(102, 1)
    private_copy = output / "provider-positive.macho"
    shutil.copy2(peer, private_copy)
    positive = {}
    with launch("provider-positive", fixture=private_copy) as current:
        current.start()
        for pair, prompt in ((ok, "transport-ok"), (error, "transport-error")):
            current.arm(pair, prompt)
            current.input(pair, prompt)
            body = result(current, pair, prompt, terminal=pair == error)
            positive[pair] = verify_journal(current, pair, prompt, body[4:], eligible=pair == ok)
        current.finish(0, eof=True)
        sent = [provider_request_size(p) for p in ("transport-ok", "transport-error")]
        calls, counts = provider_counts(current, connect=2, submitted=[("started", n) for n in sent],
                                        committed=2, delivered=2)
        assert counts["fixtureRequestBytes"] == sent and not list(staging.iterdir())
    row("registered-signed-peer-two-approvals", calls, **counts, completionUsage=[7, 1],
        terminalError="synthetic/fixture-rejected")
    run = current.generation
    private_copy.unlink()
    with launch("provider-recover-both", fixture=None, tuple_pin=None) as current:
        current.start()
        for pair, (body, receipt) in positive.items():
            current.lookup_origin(pair, run, 12 if receipt else 14, body + receipt)
            current.lookup(pair, 10, body)
            current.write(controller_record(4, pair))
            current.expect(11, pair, b"")
            current.expect(2, pair, b"")
        current.finish(0, eof=True)
        calls, counts = provider_counts(current, connect=0)
    row("krj3-both-arms-krr1-without-approval-or-peer", calls, **counts, recoveryApprovals=0, recoveryDispatches=0)

    with launch("provider-origin-headers") as current:
        current.start()
        for turn, case in enumerate(("alias", "missing-model", "missing-node", "duplicate-model", "duplicate-node",
                                     "folded-model", "folded-node", "wrong-model", "wrong-node", "missing-id",
                                     "duplicate-id", "invalid-id"), 1):
            pair, prompt = ids(108, turn), f"transport-origin-{case}"
            sent = provider_request_size(prompt)
            current.arm(pair, prompt)
            current.input(pair, prompt)
            result(current, pair, prompt, eligible=case == "alias")
            row(f"origin-{case}", 1, approvals=1, connectAttempts=1, writeStarts=1, submittedBytes=sent,
                commits=1, deliveries=1, outcome="receipt" if case == "alias" else "ineligible")
        current.finish(0, eof=True)
        submitted = [provider_request_size(f"transport-origin-{case}") for case in (
            "alias", "missing-model", "missing-node", "duplicate-model", "duplicate-node", "folded-model", "folded-node",
            "wrong-model", "wrong-node", "missing-id", "duplicate-id", "invalid-id")]
        _, counts = provider_counts(current, connect=len(submitted), submitted=[("started", size) for size in submitted],
                                    committed=len(submitted), delivered=len(submitted))
        assert counts["fixtureRequestBytes"] == submitted

    with launch("provider-origin-selectors", fixture=None, tuple_pin=None) as current:
        current.start()
        current.lookup_origin(ok, current.generation, 6, b"")
        current.lookup_origin(ids(102, 2), run, 8, b"")
        current.lookup_origin(ok, run, 12, b"".join(positive[ok]))
        current.finish(0, eof=True)
        calls, counts = provider_counts(current, connect=0)
    row("origin-stale-run-and-unseen-pair", calls, **counts, recoveryApprovals=0, recoveryDispatches=0)

    for case, selector in (("attempt", run.encode() + u32(2)), ("zero-run", b"0" * 32 + u32(1)),
                           ("uppercase-run", b"A" * 32 + u32(1)), ("missing-attempt", run.encode()),
                           ("trailing-byte", run.encode() + u32(1) + b"\0")):
        with launch(f"provider-origin-selector-{case}", fixture=None, tuple_pin=None) as current:
            current.start()
            current.write(controller_record(7, ok, selector))
            current.finish(69)
            calls, counts = provider_counts(current, connect=0)
        row(f"origin-selector-refused-{case}", calls, **counts, exit=69)

    bound = journal / ok[:16].hex() / ok[16:].hex()
    original = bound.read_bytes()
    header, (body, origin) = original[:KRJ3_HEADER], positive[ok]
    frame = body[4:]

    def flip_at(data, offset):
        return data[:offset] + bytes([data[offset] ^ 1]) + data[offset + 1:]

    def reseal_lengths(lengths):
        payload = lengths + frame + origin
        return header + hex_digest(header + payload) + payload

    controls_to_refuse = {
        "seal": flip_at(original, KRJ3_HEADER),
        "receipt-with-stale-seal": flip_at(original, len(original) - 1),
        "format": seal_krj3(b"KRJ4" + header[4:], frame, origin),
        "pair": seal_krj3(flip_at(header, 35), frame, origin),
        "unsigned-artifact": seal_krj3(header[:36] + b"a" * 64 + header[100:], frame, origin),
        "tuple": seal_krj3(header[:172] + b"a" * 64 + header[236:], frame, origin[:4] + b"a" * 64 + origin[68:]),
        "body-order": seal_krj3(header, origin, frame),
        "klr-magic": seal_krj3(header, b"KLR2" + frame[4:], origin),
        "klr-digest": seal_krj3(header, flip_at(frame, 64), origin),
        "klr-length": reseal_lengths(struct.pack("<II", len(frame) + 1, len(origin) - 1)),
        "receipt-length": reseal_lengths(struct.pack("<II", len(frame), len(origin) + 1)),
        "receipt-format": seal_krj3(header, frame, b"KOR2" + origin[4:]),
        "receipt-id": seal_krj3(header, frame, origin[:-1] + b","),
    }
    for field, offset in (("grant", 68), ("pair", 163), ("run", 164), ("attempt", 196), ("body", 200), ("klm", 264),
                          ("klr", 328), ("finish", 392), ("usage", 396), ("status", 412), ("model", 416), ("node", 439)):
        controls_to_refuse[f"receipt-{field}"] = seal_krj3(header, frame, flip_at(origin, offset))
    try:
        with launch("provider-origin-journal-controls", fixture=None, tuple_pin=None) as current:
            current.start()
            for case, mutant in controls_to_refuse.items():
                bound.write_bytes(mutant)
                current.lookup_origin(ok, run, 6, b"")
                current.lookup(ok, 6, b"")
                current.write(controller_record(4, ok))
                current.expect(6, ok, b"")
                row(f"origin-journal-refused-{case}", 0, recoveryApprovals=0, recoveryDispatches=0,
                    control="injected journal bytes")
            current.finish(0, eof=True)
            provider_counts(current, connect=0)
    finally:
        bound.write_bytes(original)

    legacy_originals = {}
    try:
        for pair, (body, _) in positive.items():
            file = journal / pair[:16].hex() / pair[16:].hex()
            raw = file.read_bytes()
            legacy_originals[file] = raw
            old_header = b"KRJ2" + raw[4:260]
            file.write_bytes(old_header + hex_digest(old_header + body[4:]) + body)
        with launch("provider-legacy-krj2", fixture=None, tuple_pin=None) as current:
            current.start()
            for pair, (body, _) in positive.items():
                current.lookup_origin(pair, run, 13, body)
                current.lookup(pair, 10, body)
                current.write(controller_record(4, pair))
                current.expect(11, pair, b"")
                current.expect(2, pair, b"")
            current.finish(0, eof=True)
            calls, counts = provider_counts(current, connect=0)
        assert all(file.read_bytes().startswith(b"KRJ2") for file in legacy_originals)
        row("krj2-on-disk-both-arms-project-old-krr1-without-upgrade", calls, **counts,
            recoveryApprovals=0, recoveryDispatches=0, control="KRJ2 bytes seeded from live registered commits")
    finally:
        for file, raw in legacy_originals.items():
            file.write_bytes(raw)

    if legacy is not None:
        legacy_pins = json.loads(subprocess.check_output(
            ["git", "show", f"{BASE_RESIDENT}:seed/bootstrap/aarch64-macos/cli.json"], cwd=REPO))
        old_cli, old_peer, old_image = (legacy / name for name in ("amu-cli.macho", PEER_FILE, "resident.macho"))
        assert digest(old_cli) == legacy_pins["image"]["sha256"]
        assert digest(old_peer) == legacy_pins["residentProviderFixture"]["sha256"]
        assert digest(old_image) == digest(image), "KRR1 must use the unchanged resident guest"
        for binary in (old_cli, old_peer, old_image):
            subprocess.run(["/usr/bin/codesign", "--verify", "--strict", binary], check=True, timeout=10)
        old_tuple = hex_digest(peer_tuple(old_peer)).decode()
        old_pair = ids(110, 1)
        with launch("provider-fixed-old-binary", tool=old_cli, fixture=old_peer, tuple_pin=old_tuple) as old:
            old.start()
            for consumed in (ok, error):
                # The older executable cannot interpret KRJ3. It still sees the
                # durable ledger and refuses even if no new provider is usable.
                old.write(old.approval(consumed, "transport-ok"))
                old.expect(5, consumed, u32(6))
            old.arm(old_pair, "transport-ok")
            old.input(old_pair, "transport-ok")
            old_body = old.expect(4, old_pair, positive[ok][0])
            old.expect(9, old_pair, b"")
            old.expect(2, old_pair, b"")
            old.finish(0, eof=True)
            calls, counts = provider_counts(old, connect=1, submitted=[("started", provider_request_size("transport-ok"))],
                                            committed=1, delivered=1)
        old_record = journal / old_pair[:16].hex() / old_pair[16:].hex()
        old_bytes = old_record.read_bytes()
        assert old_bytes.startswith(b"KRJ2")
        with launch("provider-fixed-old-binary-recovery", fixture=None, tuple_pin=None) as current:
            current.start()
            current.lookup_origin(old_pair, old.generation, 13, old_body)
            current.lookup(old_pair, 10, old_body)
            current.write(controller_record(4, old_pair))
            current.expect(11, old_pair, b"")
            current.expect(2, old_pair, b"")
            current.finish(0, eof=True)
            _, recovery = provider_counts(current, connect=0)
        assert old_record.read_bytes() == old_bytes
        row("fixed-old-binary-ledger-refusal-and-real-krj2-recovery", calls, **counts, historicalSource=BASE_RESIDENT,
            recovery=recovery, recoveryApprovals=0, recoveryDispatches=0, oldRecordSha256=hex_digest(old_bytes).decode())

    for case, fixture in (("wrong-artifact", image), ("absent-artifact", output / "missing-provider.macho"),
                          ("plaintext-tcp-refused", "http://127.0.0.1:0/v1/chat/completions")):
        with launch(f"provider-{case}", fixture=fixture) as current:
            current.refused_start("EPROVIDER cannot pin the signed resident fixture")
            calls, counts = provider_counts(current, connect=0)
        row(f"provider-{case}", calls, **counts)

    denied = ids(103, 1)
    with launch("provider-approval-refusals") as current:
        current.start()
        good = current.approval(denied, "transport-ok")
        variants = [
            framed(good[4:].replace(f"tuple={tuple_digest}\n".encode(), b"")),
            current.approval(denied, "transport-ok", tuple="a" * 64),
            current.approval(denied, "transport-ok", endpoint="local:other"),
            current.approval(denied, "transport-ok", provider="synthetic-v1"),
        ]
        for rejected in variants:
            current.write(rejected)
            current.expect(5, denied, u32(1))
        current.write(current.approval(denied, "transport-ok", expires=int(time.time()) - 1))
        current.expect(5, denied, u32(2))
        current.input(denied, "transport-ok")
        current.expect(5, denied, u32(1))
        current.finish(69)
        calls, counts = provider_counts(current, connect=0)
    row("registered-missing-wrong-tuple-expired-and-no-approval", calls, **counts)

    for n, case in enumerate(("provider-wrong-pid", "provider-wrong-pidversion", "provider-wrong-fd-type",
                               "provider-peer-miswire", "provider-wrong-code", "provider-consume-failure",
                               "provider-before-audit-hold", "provider-zero-started-send", "provider-partial-send"), 1):
        wrong_code = case == "provider-wrong-code"
        consume_failure = case == "provider-consume-failure"
        before_audit = case == "provider-before-audit-hold"
        size = {"provider-zero-started-send": 0, "provider-partial-send": 8}.get(case)
        candidate = controls / case / PEER_FILE if wrong_code else peer
        pin = hashlib.sha256(peer_tuple(candidate, peer_identity)).hexdigest()
        tool = controls / case / "launcher" / "amu-cli.macho" if wrong_code else controlled(case)
        pair = ids(104, n)
        with launch(case, tool=tool, fixture=candidate, tuple_pin=pin) as current:
            current.start()
            current.arm(pair, "transport-ok")
            current.input(pair, "transport-ok")
            if before_audit:
                current.wait_log("amu: resident provider-connect")
                deadline = time.monotonic() + 1
                child = fixture_child(current)
                while child is None and time.monotonic() < deadline:
                    time.sleep(0.005)
                    child = fixture_child(current)
                assert child is not None, current.log()
                os.kill(child, signal.SIGKILL)
            if size is not None:
                current.expect(6, pair, b"")
            else:
                current.expect(5, pair, u32(1 if consume_failure else 3))
            current.finish(69)
            writes = [] if consume_failure else [("unsent", 0) if size is None else ("started", size)]
            calls, counts = provider_counts(current, connect=0 if consume_failure else 1, submitted=writes)
            if size is None:
                assert not any(counts["fixtureRequestBytes"])
        row(case, calls, **counts, outcome="unknown" if size is not None else "unsent")

    pair, prompt = ids(104, 11), "transport-ok"
    with launch("provider-commit-sync-failure", tool=controlled("provider-commit-sync-failure")) as current:
        current.start()
        current.arm(pair, prompt)
        current.input(pair, prompt)
        current.expect(6, pair, b"")
        current.finish(69)
        sent = provider_request_size(prompt)
        calls, counts = provider_counts(current, connect=1, submitted=[("started", sent)])
        assert counts["fixtureRequestBytes"] == [sent]
    file = journal / pair[:16].hex() / pair[16:].hex()
    assert file.stat().st_size == KRJ3_HEADER and file.with_suffix(f".{current.generation}").stat().st_size == 1055
    with launch("provider-commit-sync-failure-recovery", fixture=None, tuple_pin=None) as recovered:
        recovered.start()
        recovered.lookup_origin(pair, current.generation, 6, b"")
        recovered.lookup(pair, 6, b"")
        recovered.write(controller_record(4, pair))
        recovered.expect(6, pair, b"")
        recovered.finish(0, eof=True)
        provider_counts(recovered, connect=0)
    row("provider-commit-sync-failure-withholds-both-payloads", calls, **counts,
        recoveryApprovals=0, recoveryDispatches=0, control="forced pending-file fsync failure", outcome="unknown")

    with launch("provider-after-restart") as current:
        current.start()
        lost, fresh = ids(104, 7), ids(104, 10)
        current.lookup(lost, 6, b"")
        current.write(current.approval(lost, "transport-ok"))
        current.expect(5, lost, u32(6))
        current.arm(fresh, "transport-ok")
        current.input(fresh, "transport-ok")
        result(current, fresh, "transport-ok")
        current.finish(0, eof=True)
        calls, counts = provider_counts(current, connect=1, submitted=[("started", provider_request_size("transport-ok"))],
                                        committed=1, delivered=1)
    row("provider-peer-loss-restart-requires-fresh-approval", calls, **counts, recoveryDispatches=0)

    # Probe a real process loss after the peer independently counted its bytes.
    pair, prompt = ids(105, 1), "transport-delay-below"
    with launch("provider-lost-after-send") as current:
        current.start()
        current.arm(pair, prompt)
        current.input(pair, prompt)
        current.wait_log("amu: resident fixture-request-bytes")
        child = fixture_child(current)
        assert child is not None, current.log()
        os.kill(child, signal.SIGKILL)
        current.expect(6, pair, b"")
        current.finish(69)
        calls, counts = provider_counts(current, connect=1, submitted=[("started", provider_request_size(prompt))])
        assert counts["fixtureRequestBytes"] == [provider_request_size(prompt)]
    row("provider-lost-after-send", calls, **counts, outcome="unknown")

    pair = ids(109, 1)
    with launch("provider-host-killed-after-send") as current:
        current.start()
        current.arm(pair, prompt)
        current.input(pair, prompt)
        current.wait_log("amu: resident fixture-request-bytes")
        sent = provider_request_size(prompt)
        assert f"fixture-request-bytes {sent}\n" in current.log()
        child = fixture_child(current)
        assert child is not None, current.log()
        original_run = current.generation
        current.kill()
        try:
            os.kill(child, signal.SIGKILL)
        except ProcessLookupError:
            pass
        assert current.process.stdout.read() == b""
    with launch("provider-recover-killed-host", fixture=None, tuple_pin=None) as recovered:
        recovered.start()
        recovered.lookup_origin(pair, original_run, 6, b"")
        recovered.lookup(pair, 6, b"")
        recovered.write(controller_record(4, pair))
        recovered.expect(6, pair, b"")
        recovered.write(recovered.approval(pair, "ok"))
        recovered.expect(5, pair, u32(6))
        recovered.finish(0, eof=True)
        _, counts = provider_counts(recovered, connect=0)
    row("provider-real-host-kill-after-peer-counted-request", 1, connectAttempts=1, firstSubmitted=1, writeStarts=1,
        submittedBytes=sent, fixtureRequestBytes=[sent], commits=0, deliveries=0,
        recovery=counts, recoveryApprovals=0, recoveryDispatches=0, outcome="unknown")

    if legacy is not None:
        with launch("provider-fixed-old-binary-replay-unknown", tool=old_cli, fixture=old_peer, tuple_pin=old_tuple) as old:
            old.start()
            old.lookup(pair, 6, b"")
            old.write(old.approval(pair, prompt))
            old.expect(5, pair, u32(6))
            old.finish(0, eof=True)
            calls, counts = provider_counts(old, connect=0)
        row("fixed-old-binary-refuses-consumed-unknown-attempt", calls, **counts, historicalSource=BASE_RESIDENT)

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as proxy:
        proxy.bind(("127.0.0.1", 0))
        proxy.listen()
        proxy_address = f"http://127.0.0.1:{proxy.getsockname()[1]}"
        env = {**os.environ, "HTTP_PROXY": proxy_address, "http_proxy": proxy_address,
               "ALL_PROXY": proxy_address, "NO_PROXY": "", "no_proxy": ""}
        for n, case in enumerate(("model", "schema", "usage", "utf8-invalid", "partial",
                                   "framing", "oversize", "redirect"), 2):
            pair, prompt = ids(105, n), f"transport-{case}"
            with launch(f"provider-response-{case}", env=env) as current:
                current.start()
                current.arm(pair, prompt)
                current.input(pair, prompt)
                current.expect(6, pair, b"")
                current.finish(69)
                calls, counts = provider_counts(current, connect=1, submitted=[("started", provider_request_size(prompt))])
                assert counts["fixtureRequestBytes"] == [provider_request_size(prompt)]
            row(f"provider-response-{case}", calls, **counts, outcome="unknown", retries=0)
        assert not select.select([proxy], [], [], 0)[0]
    row("provider-ambient-http-proxy-unused", 0, observedProxyConnections=0)

    for n, (prompt, input_delay, expected) in enumerate((
            ("transport-delay-below", 0, 0), ("transport-delay-over", 0, 124),
            ("transport-delay-below", 2, 124)), 1):
        pair = ids(106, n)
        with launch(f"provider-deadline-{n}") as current:
            current.start()
            current.arm(pair, prompt)
            record = controller_record(1, pair, command(prompt, pair))
            since = time.monotonic()
            if input_delay:
                current.write(record[:1])
                time.sleep(input_delay)
                current.write(record[1:])
            else:
                current.write(record)
            if expected == 0:
                result(current, pair, prompt)
                elapsed = time.monotonic() - since
                current.finish(0, eof=True)
                assert 3.4 <= elapsed < 5, elapsed
            else:
                current.finish(124, timeout=7)
                elapsed = time.monotonic() - since
                assert 4.9 <= elapsed < 5.7, elapsed
            calls, counts = provider_counts(current, connect=1, submitted=[("started", provider_request_size(prompt))],
                                            committed=int(expected == 0), delivered=int(expected == 0))
        row(f"provider-deadline-{n}", calls, **counts, inputDelaySeconds=input_delay,
            elapsedSeconds=round(elapsed, 3), exit=expected)

    with launch("provider-approval-deadline") as current:
        current.start()
        pair = ids(106, 4)
        expires = start_of_unix_second() + 2
        current.arm(pair, "transport-ok", expires=expires)
        since = time.monotonic()
        current.write(controller_record(1, pair, command("transport-ok", pair))[:1])
        current.finish(124, timeout=4)
        elapsed = time.monotonic() - since
        assert 1.6 <= elapsed < 2.4, elapsed
        calls, counts = provider_counts(current, connect=0)
    row("registered-approved-expiry-bounds-controller-input", calls, **counts, elapsedSeconds=round(elapsed, 3))

    for n, prompt in enumerate(("transport-ok", "transport-delay-below"), 1):
        pair = ids(107, n)
        with launch(f"provider-durable-no-delivery-{n}", tool=controlled("provider-commit-hold")) as current:
            current.start()
            current.arm(pair, prompt)
            current.input(pair, prompt)
            current.wait_log("amu: resident provider-commit")
            body, origin = verify_journal(current, pair, prompt)
            original_run = current.generation
            if n == 1:
                current.kill()
                assert current.process.stdout.read() == b""
            else:
                current.finish(124, timeout=6)
            calls, counts = provider_counts(current, connect=1, submitted=[("started", provider_request_size(prompt))],
                                            committed=1, delivered=0)
        with launch(f"provider-durable-recover-{n}", fixture=None, tuple_pin=None) as recovered:
            recovered.start()
            recovered.lookup_origin(pair, original_run, 12, body + origin)
            recovered.lookup(pair, 10, body)
            recovered.write(controller_record(4, pair))
            recovered.expect(11, pair, b"")
            recovered.expect(2, pair, b"")
            recovered.lookup_origin(pair, original_run, 12, body + origin)
            recovered.finish(0, eof=True)
            provider_counts(recovered, connect=0)
        row(f"provider-durable-no-delivery-{n}", calls, **counts, recoveryApprovals=0, recoveryConnects=0,
            recoveryDispatches=0, recoveredKlrSha256=hex_digest(body[4:]).decode(),
            recoveredOriginReceiptSha256=hex_digest(origin).decode(), control="forced hold after durable sync")
    return dict(locator=PEER_LOCATOR, tupleSha256=tuple_digest, cdhash=peer_identity, codeDirectoryPageSize=4096)


def run_gate(cli, output, limits, legacy):
    source_revision, fixture_source, peer_source = revision(), digest(FIXTURE), digest(PEER_SOURCE)
    output.mkdir(mode=0o700)
    # Darwin's /var and /tmp aliases are symlinks. The native state-root
    # opener deliberately refuses aliases in every path component.
    output = output.resolve()
    image = output / "resident.macho"
    subprocess.run([cli, "compile", FIXTURE, "--runtime-profile", PROFILE, "-o", image], check=True, timeout=30)
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", image], check=True, timeout=10)
    pages = code_directory_page_size(image)
    assert pages == 4096, pages
    state = output / "state"
    state_id = initialize(cli, state)
    staging = output / "stage"
    staging.mkdir(mode=0o700)
    sibling = output / "sibling.txt"
    sibling.write_text("sibling sentinel\n")
    rows = []

    def row(case, calls, **other):
        rows.append(dict(case=case, providerCalls=calls, **other))
        print(f"PASS {case}: provider calls={calls}", flush=True)

    def launch(name, *, root=state, identity=state_id, extra_fd=(), stage=staging, cwd=None):
        return Resident(cli, image, root, identity, output / f"{name}.stderr", extra_fd, staging=stage, cwd=cwd)

    row("resident-code-directory-page-size", 0, pageBytes=pages)

    # Plain and explicitly rooted startup share the named entry. The latter
    # resolves the spelling relative to the physical caller directory.
    initial_state = tree_contents(state)
    with launch("staging-relative", stage="stage", cwd=output) as current:
        current.start()
        assert not list(staging.iterdir())
        current.finish(0, eof=True)
        current.calls(0)
    with launch("staging-omitted", stage=None) as current:
        current.start()
        current.finish(0, eof=True)
        current.calls(0)
    row("explicit-relative-stage-clean-eof", 0)
    row("omitted-stage-default-clean-eof", 0)

    alias = output / "stage-alias"
    alias.symlink_to(staging, target_is_directory=True)
    parent_alias = output / "parent-alias"
    parent_alias.symlink_to(output, target_is_directory=True)
    state_alias = output / "state-alias"
    state_alias.symlink_to(state, target_is_directory=True)
    nonprivate = output / "stage-mode"
    nonprivate.mkdir(mode=0o755)
    acl = output / "stage-acl"
    acl.mkdir(mode=0o700)
    subprocess.run(["/bin/chmod", "+a", "everyone allow list", acl], check=True, timeout=10)
    missing = output / "does-not-exist"
    for name, stage, persistent in (
        ("missing", missing, state), ("regular-file", sibling, state), ("permissions", nonprivate, state),
        ("system-owner-or-mode", Path("/private"), state),
        ("acl", acl, state), ("leaf-symlink", alias, state), ("ancestor-symlink", parent_alias / "stage", state),
        ("state-symlink", staging, state_alias), ("dot-component", f"{output}/./stage", state),
        ("dotdot-component", f"{staging}/../stage", state), ("empty-component", f"{output}//stage", state),
        ("trailing-separator", f"{staging}/", state), ("same-as-state", state, state),
        ("ancestor-of-state", output, state), ("inside-state-app", state / PROFILE / "app", state),
        ("inside-state-journal", state / PROFILE / "journal", state),
    ):
        with launch(f"staging-refusal-{name}", root=persistent, stage=stage) as current:
            current.refused_start("cannot exclusively open the requested staging directory")
        assert tree_contents(state) == initial_state and not list(staging.iterdir()) and not missing.exists()
        row(f"staging-refusal-{name}", 0)
    assert not list(acl.iterdir()) and not list(nonprivate.iterdir()) and sibling.read_text() == "sibling sentinel\n"

    with launch("staging-kill-after-ready") as current:
        current.start()
        assert not list(staging.iterdir())
        current.kill()
    assert not list(staging.iterdir()) and tree_contents(state) == initial_state
    row("sigkill-after-startup-left-no-staging-child", 0)

    first, second = ids(1, 1), ids(2, 2)
    with launch("two-sessions") as current:
        identity = current.start()
        one = current.arm(first, "ok")
        current.input(first, "ok")
        completion = result_payload(current.expect(4, first), 1)
        current.expect(9, first, b"")
        current.expect(2, first, b"")
        old_approval = current.arm(second, "error")
        current.input(second, "error")
        failure = result_payload(current.expect(4, second), 2)
        current.expect(9, second, b"")
        current.expect(2, second, b"")
        assert current.pid == identity[0]
        os.kill(current.pid, 0)
        current.write(one)
        current.expect(5, first, u32(6))
        current.calls(2)
        assert "app:completion:7:1" in current.log() and "app:typed-error:synthetic/failure" in current.log()
        assert "app:committed:ok:" in current.log() and "app:committed:error:" in current.log()
        row("two-sessions-two-grants-same-resident", 2, completionUsage=[7, 1], typedError="synthetic/failure")
        row("same-generation-replay", 0)
        current.kill()

    with launch("restart") as current:
        assert current.start() != identity and current.generation != identity[1]
        current.lookup(first, 10, completion)
        current.lookup(second, 10, failure)
        current.lookup_origin(first, identity[1], 13, completion)
        current.lookup_origin(second, identity[1], 13, failure)
        current.write(old_approval)
        current.expect(5, second, u32(1))
        for pair, expected in ((ids(1, 3), "ok"), (ids(2, 4), "error")):
            normal_input(current, pair, "read")
            assert f"app:restored:{expected}:" in current.log(), current.log()
        current.finish(0, eof=True)
        current.calls(0)
        row("sigkill-restart-committed-lookup-old-grant-and-app-heads", 0)
        row("native-krj1-lookup-projects-result-with-legacy-absent", 0, recoveryApprovals=0, recoveryDispatches=0)

    for tag, mode, pair in ((1, "max-completion", ids(3, 5)), (2, "max-error", ids(4, 6))):
        with launch(f"pending-{mode}") as current:
            current.start()
            current.arm(pair, mode)
            current.input(pair, mode)
            committed = current.expect(4, pair)
            frame = committed[4:]
            assert integer(committed) == len(frame) == 66112
            assert struct.unpack_from("<4s3I", frame) == (b"KLR1", 1, 11, tag)
            assert frame[64:] == ((b"x" * 65536 + b":" + b"x" * 511) if tag == 1
                                  else (b":" + b"x" * 511 + b"x" * 65536))
            assert struct.unpack_from("<QQ", frame, 32) == ((7, 1) if tag == 1 else (0, 0))
            current.expect(9, pair, b"")
            current.wait_log(f"app:pending-{mode}")
            current.calls(1)
            current.kill()
        with launch(f"recover-{mode}") as current:
            current.start()
            current.lookup(pair, 10, committed)
            for _ in range(2):
                current.write(controller_record(4, pair))
                current.expect(11, pair, b"")
                current.expect(2, pair, b"")
            current.finish(0, eof=True)
            current.calls(0)
            log = current.log()
            assert log.count(f"app:committed:{mode}:") == 1
            assert log.count(f"app:already-applied:{mode}:") == 1
        row(f"sigkill-after-{mode}-broker-commit-full-recovery", 1, recoveryDispatches=0, resultBytes=66112)

    with launch("refusal-continuation") as current:
        current.start()
        pair, other = ids(6, 11), ids(7, 11)
        request_pair = current.approval(pair, "ok")
        ready, writer_lock = Barrier(2), Lock()

        def race_arm():
            ready.wait(timeout=5)
            with writer_lock:
                current.write(request_pair)

        with ThreadPoolExecutor(max_workers=2) as pool:
            writers = [pool.submit(race_arm) for _ in range(2)]
            for writer in writers:
                writer.result()
        current.expect(3, pair, b"")
        current.expect(5, pair, u32(6))
        current.input(other, "ok")
        current.expect(5, other, u32(1))
        current.write(current.approval(other, "ok", expires=int(time.time()) - 1))
        current.expect(5, other, u32(2))
        armed_expiry = ids(7, 12)
        current.arm(armed_expiry, "ok", expires=int(time.time()) + 2)
        time.sleep(2.05)
        current.input(armed_expiry, "ok")
        current.expect(5, armed_expiry, u32(2))
        idle_grant = ids(7, 13)
        unused = current.arm(idle_grant, "ok")
        normal_input(current, idle_grant, "save-only")
        current.write(unused)
        current.expect(5, idle_grant, u32(6))
        current.write(controller_record(1, ids(6, 12)))
        current.expect(2, ids(6, 12), b"")
        assert "app:empty-input" in current.log()
        maximum = ids(6, 13)
        payload = b"max-input|" + b"x" * 65526
        current.write(controller_record(1, maximum, payload), fragments=(1, 4, 19, 99, 8192, 33000))
        current.expect(2, maximum, b"")
        assert "app:max-input" in current.log()
        for field, wrong in (("wire", 12), ("schema", "a" * 64), ("principal", 1),
                             ("artifact", "a" * 64), ("provider", "absent"), ("endpoint", "local:other")):
            current.write(current.approval(other, "ok", **{field: wrong}))
            current.expect(5, other, u32(1))
        current.finish(0, eof=True)
        current.calls(0)
        for case in ("concurrent-arm-replay", "cross-session", "expired-arm", "expired-before-input", "unused-arm-replay",
                     "empty-input",
                     "fragmented-max-input", "mismatched-approval-bindings"):
            row(case, 0)

    with launch("arm-expiry-interval") as current:
        current.start()
        for sequence, (offset, kind, reason) in enumerate(((0, 5, 2), (61, 5, 2), (60, 3, None), (1, 3, None)), 14):
            pair = ids(7, sequence)
            second = start_of_unix_second()
            current.write(current.approval(pair, "ok", expires=second + offset))
            current.expect(kind, pair, b"" if reason is None else u32(reason))
            assert time.time() < second + 1, "controller expiry probe crossed a Unix-second boundary"
            if kind == 3:
                current.write(controller_record(1, pair))
                current.expect(2, pair, b"")
            row(f"arm-expiry-floor-now-plus-{offset}-seconds", 0, decision="armed" if kind == 3 else "refused",
                expirySecondsAheadOfFloorNow=offset, refusalReason=reason)
        current.finish(0, eof=True)
        current.calls(0)

    for number, (case, prompt, grant_prompt, model, reason, count) in enumerate((
        ("missing-grant", "ok", None, ":synthetic/model", 1, 0),
        ("wrong-model", "wrong-model", "wrong-model", ":synthetic/other", 1, 0),
        ("wrong-canonical-request", "error", "ok", ":synthetic/model", 1, 0),
        ("provider-unavailable", "unavailable", "unavailable", ":synthetic/model", 3, 0),
        ("malformed-response-withheld", "malformed-response", "malformed-response", ":synthetic/model", 4, 1),
    ), 20):
        pair = ids(8, number)
        with launch(case) as current:
            current.start()
            if grant_prompt is not None:
                current.arm(pair, grant_prompt, model=model)
            current.input(pair, prompt)
            current.expect(6 if reason == 4 else 5, pair, b"" if reason == 4 else u32(reason))
            current.finish(69)
            current.calls(count)
            assert "app:" not in current.log(), current.log()
        row(case, count)

    for label, payload, eof in (
        ("truncated-controller-header", b"\x28\x00", True),
        ("truncated-controller-body", u32(40) + b"KRC1", True),
        ("oversized-controller-frame", u32(65577), False),
        ("nonzero-reserved-byte", framed(b"KRC1" + b"\x01\x01\x00\x00" + first), False),
        ("invalid-utf8-controller-input", controller_record(1, ids(11, 1), b"\xff"), False),
        ("substitute-recovery-result", controller_record(4, first, completion), False),
    ):
        with launch(label) as current:
            current.start()
            current.write(payload, fragments=(1,))
            current.finish(69, eof=eof)
            current.calls(0)
        row(label, 0)

    with launch("bounded-turn-timeout") as current:
        current.start()
        clock = time.monotonic()
        current.input(ids(12, 1), "stall")
        current.finish(124)
        assert 4.5 <= time.monotonic() - clock < 9
        current.calls(0)
    with launch("after-timeout") as current:
        current.start()
        normal_input(current, ids(12, 2), "save-only")
        assert "app:committed:save-only:" in current.log()
        current.finish(0, eof=True)
        current.calls(0)
    row("bounded-turn-timeout-and-fresh-generation", 0, limitSeconds=5)

    pair = ids(13, 1)
    with launch("before-dispatch") as current:
        current.start()
        unspent = current.arm(pair, "ok")
        current.calls(0)
        current.kill()
    with launch("after-before-dispatch-kill") as current:
        current.start()
        current.lookup(pair, 8, b"")
        current.write(unspent)
        current.expect(5, pair, u32(1))
        current.finish(0, eof=True)
        current.calls(0)
    row("sigkill-before-dispatch-and-unused-grant-refused", 0)

    pair = ids(13, 2)
    with launch("after-dispatch") as current:
        current.start()
        current.arm(pair, "interrupt-after-dispatch")
        current.input(pair, "interrupt-after-dispatch")
        current.wait_log(DISPATCH)
        current.calls(1)
        current.kill()
    with launch("unknown-recovery") as current:
        current.start()
        current.lookup(pair, 6, b"")
        current.write(controller_record(4, pair))
        current.expect(6, pair, b"")
        current.write(current.approval(pair, "interrupt-after-dispatch"))
        current.expect(5, pair, u32(6))
        current.finish(0, eof=True)
        current.calls(0)
    row("sigkill-after-provider-entry-unknown-stays-terminal", 1, recoveryDispatches=0)

    prior = ids(14, 1)
    with launch("app-baseline") as current:
        current.start()
        normal_input(current, prior, "save-only")
        current.finish(0, eof=True)
    for mode, marker, turn, restored in (("scratch", "app:scratch-synced", 2, prior),
                                         ("rename-only", "app:head-renamed", 3, ids(14, 3))):
        with launch(f"kill-{mode}") as current:
            current.start()
            current.input(ids(14, turn), mode)
            current.wait_log(marker)
            current.calls(0)
            current.kill()
        with launch(f"restart-{mode}") as current:
            current.start()
            normal_input(current, ids(14, turn + 8), "read")
            assert f"app:restored:{'save-only' if mode == 'scratch' else mode}:{restored[16:].hex()}" in current.log()
            current.finish(0, eof=True)
            current.calls(0)
        row(f"sigkill-app-{mode}-independent-head", 0)

    with launch("storage-scope") as current:
        current.start()
        scope = ids(15, 1)
        normal_input(current, scope, "save-only")
        data = state / PROFILE / "app" / scope[:16].hex() / "data"
        outside = output / "outside.txt"
        outside.write_text("sentinel\n")
        (data / "escape").symlink_to(outside)
        normal_input(current, ids(15, 2), "escape")
        assert "app:scope-refused" in current.log() and outside.read_text() == "sentinel\n"
        current.finish(0, eof=True)
        current.calls(0)
    row("storage-traversal-symlink-and-rename-escape", 0)

    pristine = output / "pristine"
    pristine.mkdir(mode=0o700)
    foreign = output / "foreign"
    initialize(cli, foreign)
    for case, root in (("pristine-state-refused", pristine), ("foreign-state-refused", foreign)):
        with launch(case, root=root) as current:
            current.refused_start("cannot exclusively open the owned state root")
        row(case, 0)

    tampered = output / "tampered.macho"
    tampered.write_bytes(image.read_bytes() + b"\x00")
    with Resident(cli, tampered, state, state_id, output / "tampered.stderr", staging=staging) as current:
        current.refused_start("differs from its signed resident rebuild")
    assert not list(staging.iterdir())
    row("tampered-signed-image-refused", 0)

    alternate = output / "alternate-page-signature.macho"
    alternate.write_bytes(image.read_bytes())
    alternate.chmod(0o700)
    subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", "--identifier", "org.kotoba.amu.program.v1",
                    "--timestamp=none", "--digest-algorithm=sha256", "--pagesize=16384", "--", alternate],
                   check=True, timeout=10)
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", alternate], check=True, timeout=10)
    assert code_directory_page_size(alternate) == 16384
    with Resident(cli, alternate, state, state_id, output / "alternate-page-size.stderr", staging=staging) as current:
        current.refused_start("differs from its signed resident rebuild")
    row("alternate-page-signature-refused", 0, pageBytes=16384)

    before_bad_pins = tree_contents(state)
    pinned_files = ("amu-cli.macho", "amu-full-root.macho", "kotoba-packager-root.macho")
    for role, name in zip(("compiler", "packager"), pinned_files[1:]):
        mismatch = output / f"wrong-{role}-pin"
        mismatch.mkdir(mode=0o700)
        for filename in pinned_files:
            shutil.copy2(cli.resolve().parent / filename, mismatch / filename)
        wrong = mismatch / name
        subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", "--identifier", "org.kotoba.amu.bad-pin.v1",
                        "--timestamp=none", "--", wrong], check=True, timeout=10, capture_output=True)
        subprocess.run(["/usr/bin/codesign", "--verify", "--strict", wrong], check=True, timeout=10)
        assert digest(wrong) != digest(cli.resolve().parent / name)
        with Resident(mismatch / "amu-cli.macho", image, state, state_id,
                      output / f"wrong-{role}-pin.stderr", staging=staging) as current:
            assert current.process.wait(timeout=15) == 70, current.log()
            assert current.process.stdout.read() == b"" and "compiler or packager digest mismatch" in current.log()
            current.calls(0)
        assert not list(staging.iterdir()) and tree_contents(state) == before_bad_pins
        row(f"wrong-signed-{role}-pin-refused", 0, exit=70)

    for role, name in zip(("compiler", "packager"), pinned_files[1:]):
        for fault in ("altered", "truncated"):
            mismatch = output / f"{fault}-{role}-pin"
            mismatch.mkdir(mode=0o700)
            for filename in pinned_files:
                shutil.copy2(cli.resolve().parent / filename, mismatch / filename)
            wrong = mismatch / name
            with wrong.open("r+b") as file:
                if fault == "altered":
                    file.seek(16384)
                    original = file.read(1)
                    file.seek(16384)
                    file.write(bytes([original[0] ^ 1]))
                else:
                    file.truncate(wrong.stat().st_size - 1)
            with Resident(mismatch / "amu-cli.macho", image, state, state_id,
                          output / f"{fault}-{role}-pin.stderr", staging=staging) as current:
                assert current.process.wait(timeout=15) == 70, current.log()
                assert current.process.stdout.read() == b"" and "compiler or packager digest mismatch" in current.log()
                current.calls(0)
            assert not list(staging.iterdir()) and tree_contents(state) == before_bad_pins
            row(f"{fault}-{role}-pin-refused", 0, exit=70)

    journal = state / PROFILE / "journal"
    ledger = journal / ".ledger"
    with launch("journal-continuity") as current:
        current.start()
        current.lookup(ids(90, 1), 8, b"")
        current.calls(0)
        with launch("same-root-writer") as second_writer:
            second_writer.refused_start("cannot exclusively open the owned state root")
        original = ledger.read_bytes()
        ledger.write_bytes(b"invalid ledger")
        try:
            current.lookup(ids(90, 1), 6, b"")
        finally:
            ledger.write_bytes(original)
        pair_file = journal / first[:16].hex() / first[16:].hex()
        renamed = pair_file.with_suffix(".quarantine")
        pair_file.rename(renamed)
        try:
            current.lookup(first, 6, b"")
        finally:
            renamed.rename(pair_file)
        current.finish(0, eof=True)
    row("established-absent-and-damaged-record-or-ledger-unknown", 0)
    row("same-root-concurrent-launcher-refused", 0)
    missing_journal = journal.with_name("journal-missing-fixture")
    journal.rename(missing_journal)
    try:
        with launch("missing-journal") as current:
            current.refused_start("cannot exclusively open the owned state root")
    finally:
        missing_journal.rename(journal)
    row("missing-journal-refused", 0)

    full_root = output / "full-ledger-state"
    full_id = initialize(cli, full_root)
    full_journal = full_root / PROFILE / "journal"
    prior_pair = ids(99, 1)
    with launch("full-ledger-prior-commit", root=full_root, identity=full_id) as current:
        current.start()
        current.arm(prior_pair, "max-completion")
        current.input(prior_pair, "max-completion")
        prior_result = current.expect(4, prior_pair)
        assert integer(prior_result) == len(prior_result) - 4 == 66112
        current.expect(9, prior_pair, b"")
        current.wait_log("app:pending-max-completion")
        current.calls(1)
        current.kill()
    row("full-ledger-prior-native-commit", 1, resultBytes=66112)
    namespace = (full_journal / ".resident-journal").read_bytes()
    prior_entry = (full_journal / ".ledger").read_bytes()[70:]
    assert prior_entry == prior_pair.hex().encode() + b"\n"
    entries = prior_entry + b"".join(ids(99, i).hex().encode() + b"\n" for i in range(2, 2049))
    full_digest = hashlib.sha256(namespace + entries).hexdigest().encode()
    (full_journal / ".ledger").write_bytes(b"KRL1\n" + full_digest + b"\n" + entries)
    with launch("full-ledger", root=full_root, identity=full_id) as current:
        current.start()
        current.lookup(prior_pair, 10, prior_result)
        current.lookup(ids(99, 2048), 6, b"")
        granted = ids(99, 2049)
        current.arm(granted, "ok")
        current.input(granted, "ok")
        current.expect(5, granted, u32(1))
        current.finish(69)
        current.calls(0)
    assert not (full_journal / granted[:16].hex() / granted[16:].hex()).exists()
    row("ledger-capacity-refused-before-consumption", 0, durablePairs=2048, stagedLedgerEntries=2047,
        refusalReason=1, exit=69)
    with launch("full-ledger-recovery", root=full_root, identity=full_id) as current:
        current.start()
        current.lookup(prior_pair, 10, prior_result)
        current.write(controller_record(4, prior_pair))
        current.expect(11, prior_pair, b"")
        current.expect(2, prior_pair, b"")
        assert f"app:committed:max-completion:{prior_pair[16:].hex()}" in current.log()
        current.finish(0, eof=True)
        current.calls(0)
    row("full-ledger-prior-commit-recovered-after-refusal", 0, durablePairs=2048, resultBytes=66112)

    with open(os.devnull, "rb") as harmless:
        extra = fcntl.fcntl(harmless, fcntl.F_DUPFD, 501)
        try:
            with launch("surplus-fd", extra_fd=(extra,)) as current:
                current.start()
                inherited = subprocess.run(["/usr/sbin/lsof", "-a", "-p", str(current.pid), "-d", str(extra), "-Ff"],
                                           capture_output=True, timeout=10, check=False)
                assert f"f{extra}\n".encode() not in inherited.stdout
                mapped = subprocess.check_output(["/usr/sbin/lsof", "-a", "-p", str(current.pid), "-d", "0-4", "-Ff"], timeout=10)
                assert set(mapped.splitlines()[1:]) == {b"f0", b"f1", b"f2", b"f3", b"f4"}, mapped
                current.finish(0, eof=True)
                current.calls(0)
        finally:
            os.close(extra)
    row("surplus-inherited-fd-closed", 0)

    with launch("record-limit") as current:
        current.start()
        for record in range(192):
            pair = ids(90, 10 + record)
            if record == 190:
                # A complete, well-framed refusal counts toward the limit.
                current.write(current.approval(pair, "ok", expires=int(time.time()) - 1))
                current.expect(5, pair, u32(2))
            elif record == 191:
                current.write(controller_record(3, pair) + controller_record(3, ids(90, 202)))
                current.expect(8, pair, b"")
            else:
                current.lookup(pair, 8, b"")
        current.finish(124)
        current.calls(0)
    row("record-limit-counts-refusals-and-stops-after-192", 0, recordLimit=192)

    controls = output / "controls"
    # This bounds the hosted build of the signed diagnostic images and
    # their toolchain inputs, independently of the native resident deadlines.
    subprocess.run(["basilisp", "run", "-p", "scripts/seed", "scripts/seed/build-macos-resident-controls.cljc",
                    "--", cli, controls], cwd=REPO, check=True, timeout=600)
    digest_cli = controls / "tool-digest" / "amu-cli.macho"
    sample = controls / "tool-digest" / "data"
    sizes = (0, 55, 56, 63, 64, 16383, 16384, 16385, 16439, 16440, 32768, 32775)
    for size in sizes:
        sample.write_bytes(bytes(range(256)) * (size // 256) + bytes(range(size % 256)))
        sha = digest(sample)
        wrong_sha = ("1" if sha.startswith("0") else "0") + sha[1:]
        for expected, status in ((sha, 0), (wrong_sha, 70)):
            result = subprocess.run([digest_cli, "test-tool-pin", sample, expected], capture_output=True, timeout=10)
            assert (result.returncode, result.stdout, result.stderr) == (status, b"", b""), (size, result)
    row("native-helper-digest-chunk-and-sha-padding-boundaries", 0, sizes=list(sizes))

    # A native diagnostic briefly holds the opened compiler before the first
    # read. The harness makes real file changes while that descriptor is live.
    held_pin = controls / "tool-open-hold"
    for fault in ("replacement", "in-place-truncate"):
        directory = output / f"tool-{fault}"
        directory.mkdir(mode=0o700)
        for filename in pinned_files:
            shutil.copy2(held_pin / filename, directory / filename)
        tool = directory / "amu-full-root.macho"
        with Resident(directory / "amu-cli.macho", image, state, state_id,
                      output / f"tool-{fault}.stderr", staging=staging) as current:
            def open_tool():
                files = subprocess.check_output(
                    ["/usr/sbin/lsof", "-a", "-p", str(current.process.pid), "-Fn"], timeout=5)
                return f"n{tool}".encode() in files.splitlines()

            wait_for(current, open_tool)
            if fault == "replacement":
                tool.rename(directory / "formerly-pinned.macho")
                shutil.copy2(held_pin / tool.name, tool)
            else:
                with tool.open("r+b") as file:
                    file.truncate(tool.stat().st_size - 1)
            assert current.process.wait(timeout=15) == 70, current.log()
            assert current.process.stdout.read() == b"" and "compiler or packager digest mismatch" in current.log()
            current.calls(0)
        assert not list(staging.iterdir()) and tree_contents(state) == before_bad_pins
        row(f"opened-tool-{fault}-refused", 0, exit=70, diagnosticHold=True)

    for case in ("fd-miswire", "malformed-wire", "journal-fsync-failure"):
        test_cli = controls / case / "amu-cli.macho"
        test_image = controls / case / "resident.macho"
        subprocess.run([test_cli, "compile", FIXTURE, "--runtime-profile", PROFILE, "-o", test_image],
                       check=True, timeout=30)
        with Resident(test_cli, test_image, state, state_id, output / f"{case}.stderr", staging=staging) as current:
            if case == "fd-miswire":
                assert current.read() == (7, ZERO, u32(69))
                assert current.process.wait(timeout=10) == 69
                assert current.process.stdout.read() == b"" and not list(staging.iterdir())
            else:
                pair = ids(91, 1 if case == "malformed-wire" else 2)
                current.start()
                current.arm(pair, "ok")
                current.input(pair, "ok")
                if case == "journal-fsync-failure":
                    current.expect(5, pair, u32(1))
                current.finish(69)
            current.calls(0)
            assert "app:" not in current.log(), current.log()
        row(case, 0)

    before_staging_faults = tree_contents(state)
    failed_build = controls / "staging-rebuild-failure" / "amu-cli.macho"
    with Resident(failed_build, image, state, state_id, output / "stage-build-failed.stderr", staging=staging) as current:
        assert current.process.wait(timeout=15) == 70, current.log()
        assert current.process.stdout.read() == b"" and not list(staging.iterdir())
        current.calls(0)
    assert tree_contents(state) == before_staging_faults
    row("explicit-staging-rebuild-failure-cleanup", 0, exit=70)

    # Inject EINTR in the native staging check after the launcher takes its
    # durable state lease, before it can spawn a guest or publish startup.
    def lease_held():
        fd = os.open(state, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
        finally:
            os.close(fd)
        return False

    interrupted = controls / "lease-startup-eintr" / "amu-cli.macho"
    with Resident(interrupted, image, state, state_id, output / "lease-startup-eintr.stderr", staging=staging) as current:
        wait_for(current, lease_held)
        with launch("second-launcher-during-startup-lease") as contender:
            contender.refused_start("cannot exclusively open the owned state root")
        current.refused_start("staging directory identity or scope changed")
    assert not lease_held() and not list(staging.iterdir()) and tree_contents(state) == before_staging_faults
    with launch("restart-after-lease-startup-eintr") as current:
        current.start()
        current.finish(0, eof=True)
        current.calls(0)
    row("lease-held-startup-eintr-cleanup-and-fresh-restart", 0, concurrentWriterRefused=True)

    held_cli = controls / "staging-identity-hold" / "amu-cli.macho"
    expected_files = {"source.kotoba", "source.ksl", "program.kseed", "program.raw",
                      "compile.log", "extract.log", "program.macho", "sign.log"}
    signed_sha = digest(image)

    def observe_rebuild(current, stage):
        def compiled():
            for child in stage.glob("amu-*"):
                try:
                    if {p.name for p in child.iterdir()} == expected_files and digest(child / "program.macho") == signed_sha:
                        return child
                except FileNotFoundError:
                    pass
            return None

        child = wait_for(current, compiled)
        assert len(child.name) == 36 and bytes.fromhex(child.name[4:])
        assert child.stat().st_mode & 0o777 == 0o700
        assert digest(child / "source.kotoba") == fixture_source
        assert not (Path("/private/tmp") / child.name).exists()
        return child

    def hold(name):
        stage = output / f"{name}-stage"
        stage.mkdir(mode=0o700)
        current = Resident(held_cli, image, state, state_id, output / f"{name}.stderr", staging=stage)
        return stage, current

    stage, observed = hold("root-replacement")
    with observed as current:
        observe_rebuild(current, stage)
        former = stage.with_suffix(".original")
        stage.rename(former)
        stage.mkdir(mode=0o700)
        (stage / "sentinel").write_text("replacement parent\n")
        current.refused_start("staging directory identity or scope changed")
    assert not list(former.iterdir()) and (stage / "sentinel").read_text() == "replacement parent\n"
    assert tree_contents(state) == before_staging_faults
    row("explicit-staging-pinned-helper-writes-and-parent-replacement", 0, stagedFiles=sorted(expected_files))

    stage, observed = hold("child-replacement")
    with observed as current:
        child = observe_rebuild(current, stage)
        moved = stage.with_suffix(".moved-child")
        child.rename(moved)
        child.mkdir(mode=0o700)
        (child / "sentinel").write_text("replacement child\n")
        current.refused_start("could not remove the verified staging child")
    assert (child / "sentinel").read_text() == "replacement child\n"
    assert {p.name for p in moved.iterdir()} == expected_files
    assert tree_contents(state) == before_staging_faults
    row("explicit-staging-preserved-same-name-replacement", 0)

    stage, observed = hold("kill-before-stage-cleanup")
    with observed as current:
        remnant = observe_rebuild(current, stage)
        current.process.kill()
        assert current.process.wait(timeout=10) == -signal.SIGKILL
        assert current.process.stdout.read() == b""
        current.calls(0)
    retained = tree_contents(remnant)
    with launch("restart-after-staging-kill", stage=stage) as current:
        current.start()
        current.finish(0, eof=True)
        current.calls(0)
    assert list(stage.iterdir()) == [remnant] and tree_contents(remnant) == retained
    assert tree_contents(state) == before_staging_faults
    row("sigkill-before-staging-cleanup-isolated-remnant-preserved", 0)

    stage, observed = hold("staging-cleanup-failure")
    with observed as current:
        child = observe_rebuild(current, stage)

        def live_guest():
            children = subprocess.run(["/usr/bin/pgrep", "-P", str(current.process.pid)], capture_output=True,
                                      text=True, timeout=5, check=False)
            for candidate in children.stdout.split():
                mapped = subprocess.run(["/usr/sbin/lsof", "-a", "-p", candidate, "-d", "txt", "-Fn"],
                                        capture_output=True, text=True, timeout=5, check=False).stdout
                if f"n{child / 'program.macho'}" in mapped.splitlines():
                    return int(candidate)
            return None

        pid = wait_for(current, live_guest)
        (child / "sentinel").write_text("leave unknown file\n")
        current.finish(69)
        current.calls(0)
        assert "staging identity or cleanup refused before startup" in current.log()
        assert subprocess.run(["/bin/ps", "-p", str(pid), "-o", "pid="], capture_output=True,
                              timeout=5, check=False).returncode == 1
    assert (child / "sentinel").read_text() == "leave unknown file\n" and list(child.iterdir()) == [child / "sentinel"]
    assert tree_contents(state) == before_staging_faults and sibling.read_text() == "sibling sentinel\n"
    row("explicit-staging-cleanup-failure-stops-unpublished-guest", 0, exit=69)

    provider = run_provider_gate(cli, image, output, controls, staging, row, legacy)

    if limits:
        def timed_generation(name, total):
            root = output / f"{name}-state"
            identity = initialize(cli, root)
            with launch(name, root=root, identity=identity) as current:
                current.start()
                since = time.monotonic()
                if total:
                    # Valid records reset the controller clock, while the
                    # total generation clock is already running independently.
                    for i in range(6):
                        time.sleep(max(0, since + 45 * (i + 1) - time.monotonic()))
                        current.lookup(ids(92, i + 1), 8, b"")
                    time.sleep(max(0, since + 297 - time.monotonic()))
                    current.input(ids(92, 7), "stall")
                    current.finish(124, timeout=10)
                    assert 299 <= time.monotonic() - since < 302
                else:
                    current.write(b"\x28")
                    time.sleep(max(0, since + 50 - time.monotonic()))
                    current.write(b"\x00")
                    current.finish(124, timeout=20)
                    assert 58 <= time.monotonic() - since < 65
                current.calls(0)

        with ThreadPoolExecutor(max_workers=2) as pool:
            generation = pool.submit(timed_generation, "generation-deadline", True)
            controller = pool.submit(timed_generation, "controller-deadline", False)
            controller.result()
            row("partial-record-cannot-reset-controller-deadline", 0, limitSeconds=60)
            generation.result()
            row("generation-deadline-precedes-active-turn", 0, limitSeconds=300)

    native_cli = cli.resolve()
    compiler, packager = (native_cli.parent / name for name in ("amu-full-root.macho", "kotoba-packager-root.macho"))
    signed = {"launcherAndBroker": native_cli, "resident": image, "compiler": compiler, "packager": packager,
              "providerFixture": controls / PEER_FILE}
    for role, binary in signed.items():
        subprocess.run(["/usr/bin/codesign", "--verify", "--strict", binary], check=True, timeout=10)
    assert (revision() == source_revision and digest(FIXTURE) == fixture_source
            and digest(PEER_SOURCE) == peer_source), "checkout changed during the gate"
    receipt = output / "receipt.json"
    receipt.write_text(json.dumps({
        "schema": "amu.darwin-resident.fixture.v1",
        "sourceRevision": source_revision,
        "host": dict(system=platform.system(), machine=platform.machine(), macos=platform.mac_ver()[0]),
        "artifacts": {role: dict(file=binary.name, bytes=binary.stat().st_size, sha256=digest(binary), cdhash=cdhash(binary))
                      for role, binary in signed.items()},
        "fixtureSourceSha256": fixture_source, "residentCodeDirectoryPageSize": pages,
        "providerFixtureSourceSha256": peer_source, "registeredProvider": provider,
        "provider": "synthetic-v1",
        "originReceipt": dict(baseRevision=BASE_RESIDENT, journal="KRJ3", receipt="KOR1", lookupKind=7,
                              extendedDeadlines=limits, historicalBundleExercised=legacy is not None),
        "cases": rows,
    }, indent=2) + "\n")
    with tarfile.open(output / "darwin-resident-arm64.tar.gz", "w:gz") as artifact:
        for binary in [*signed.values(), FIXTURE, PEER_SOURCE, receipt]:
            artifact.add(binary, arcname=binary.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--cli", type=Path, default=REPO / "bin/amu")
    parser.add_argument("--limits", action="store_true", help="also measure the full 60- and 300-second deadlines")
    parser.add_argument("--legacy-bundle", type=Path, help="also exercise the existing signed #1907 bundle")
    args = parser.parse_args()
    if (platform.system(), platform.machine()) != ("Darwin", "arm64"):
        parser.error("native Darwin arm64 is required")
    run_gate(args.cli.absolute(), args.output, args.limits, args.legacy_bundle.resolve() if args.legacy_bundle else None)


if __name__ == "__main__":
    main()
