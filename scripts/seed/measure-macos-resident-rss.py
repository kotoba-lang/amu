#!/usr/bin/env python3
"""Sample the signed Darwin resident and its startup process tree."""

import argparse
import collections
import ctypes
import errno
import json
import os
from pathlib import Path
import platform
import runpy
import statistics
import struct
import subprocess
import threading
import time

root = Path(__file__).resolve().parents[2]
h = runpy.run_path(str(root / "scripts/seed/check-macos-resident.py"))
parser = argparse.ArgumentParser()
parser.add_argument("bundle", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument("--trials", type=int, default=3)
parser.add_argument("--libproc", action="store_true",
                    help="use Darwin's process tree census at a 2 ms startup interval")
args = parser.parse_args()
if (platform.system(), platform.machine()) != ("Darwin", "arm64") or args.trials < 1:
    parser.error("native Darwin arm64 and at least one trial are required")
bundle, out = args.bundle.resolve(), args.output.resolve()
out.mkdir(mode=0o700)
cli = bundle / "amu-cli.macho"
image = bundle / "resident.macho"
artifacts = [cli, image, bundle / "amu-full-root.macho", bundle / "kotoba-packager-root.macho"]
for artifact in artifacts:
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", artifact], check=True, timeout=10)
assert h["code_directory_page_size"](image) == 4096

STARTUP_CADENCE_MS = 2 if args.libproc else 15
IDLE_CADENCE_MS = 100
IDLE_SECONDS = 1.5
IDLE_PHASES = ("ready-idle", "post-turn-idle", "restart-idle")
HELPERS = {"amu-full-root.ma": "compiler/extractor", "amu-bootstrap": "compiler/extractor",
           "kotoba-packager-": "packager", "amu-packager": "packager", "codesign": "signer"}
rows, events = [], []
lock = threading.Lock()
stop = threading.Event()
sample_errors = []
state = dict(trial=0, phase="pre-start", pid=None, guest=None)
origin = time.monotonic_ns()


def libproc_census():
    """Walk the live process tree and track observed children by birth time."""
    lib = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
    lib.proc_listchildpids.argtypes = ctypes.c_int, ctypes.c_void_p, ctypes.c_int
    lib.proc_pidinfo.argtypes = ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int
    lib.proc_pid_rusage.argtypes = ctypes.c_int, ctypes.c_int, ctypes.c_void_p
    children = (ctypes.c_int * 512)()
    # Darwin arm64 struct proc_taskallinfo from <sys/proc_info.h>.
    info = ctypes.create_string_buffer(232)
    # Darwin struct rusage_info_v0 from <sys/resource.h>.
    usage = ctypes.create_string_buffer(96)
    observed = {}

    def capture(root_pid):
        frontier = (set(observed) | {root_pid}) if root_pid else set(observed)
        visited, current = set(), {}
        entries = []
        while frontier:
            pid = frontier.pop()
            if pid in visited:
                continue
            visited.add(pid)
            ctypes.set_errno(0)
            count = lib.proc_pidinfo(pid, 2, 0, info, len(info))
            if count == 0 and ctypes.get_errno() in (errno.ESRCH, errno.ENOENT):
                continue
            if count != len(info):
                raise OSError(ctypes.get_errno(), f"proc_pidinfo({pid}) returned {count}")
            data = info.raw
            parent, = struct.unpack_from("<I", data, 16)
            birth = struct.unpack_from("<QQ", data, 120)
            if pid in observed and observed[pid] != birth and parent not in current:
                continue
            rss, = struct.unpack_from("<Q", data, 144)
            command = data[64:96].split(b"\0", 1)[0] or data[48:64].split(b"\0", 1)[0]
            footprint = None
            if lib.proc_pid_rusage(pid, 0, usage) == 0:
                footprint, = struct.unpack_from("<Q", usage.raw, 72)
            entries.append((pid, parent, rss, command.decode(errors="replace"), footprint))
            current[pid] = birth
            count = lib.proc_listchildpids(pid, children, ctypes.sizeof(children))
            if not 0 <= count < len(children):
                raise OSError(ctypes.get_errno(), f"proc_listchildpids({pid}) returned {count}")
            frontier.update(children[:count])
        observed.clear()
        observed.update(current)
        return entries

    return capture


def stamp():
    return round((time.monotonic_ns() - origin) / 1e6, 3)


def event(**fields):
    with lock:
        state.update(fields)
        events.append(dict(tMs=stamp(), **state))


def census():
    observed = set()
    capture = libproc_census() if args.libproc else None
    while not stop.is_set():
        before = stamp()
        with lock:
            snapshot = state.copy()
        if capture is None:
            data = subprocess.check_output(["/bin/ps", "-axww", "-o", "pid=,ppid=,rss=,comm="], text=True)
            entries = []
            for line in data.splitlines():
                pid, parent, rss, command = line.split(None, 3)
                entries.append((int(pid), int(parent), int(rss) * 1024, Path(command).name.strip("()"), None))
        else:
            entries = capture(snapshot["pid"])
        with lock:
            after = stamp()
            transition = snapshot != state
        # Keep following observed descendants if they change parents. Drop
        # them on the first complete census in which their PID is absent.
        descendants = observed.intersection(pid for pid, _, _, _, _ in entries)
        if snapshot["pid"] is not None:
            descendants.add(snapshot["pid"])
        while True:
            parents = descendants | {pid for pid, parent, _, _, _ in entries if parent in descendants}
            if parents == descendants:
                break
            descendants = parents
        processes = []
        for pid, parent, rss, command, footprint in entries:
            if pid not in descendants:
                continue
            if pid == snapshot["pid"]:
                role = "launcher/broker"
            elif pid == snapshot["guest"] or command in ("program.macho", "amu-program-resident-v1"):
                role = "resident"
            else:
                role = next((role for prefix, role in HELPERS.items() if command.startswith(prefix)),
                            "other descendant")
            row = dict(pid=pid, ppid=parent, rssBytes=rss, role=role, command=command)
            if capture is not None:
                row["footprintBytes"] = footprint
            processes.append(row)
        observed = {process["pid"] for process in processes}
        row = dict(tMs=round((before + after) / 2, 3), psFromMs=before, psToMs=after,
                   **snapshot, transition=transition, processes=processes,
                   sumBytes=sum(p["rssBytes"] for p in processes))
        if capture is not None:
            footprints = [p["footprintBytes"] for p in processes]
            row["sumFootprintBytes"] = None if None in footprints else sum(footprints)
        rows.append(row)
        period = IDLE_CADENCE_MS if snapshot["phase"] in IDLE_PHASES else STARTUP_CADENCE_MS
        stop.wait(max(0, (period - (after - before)) / 1000))


def sample():
    try:
        census()
    except Exception as error:
        sample_errors.append(error)


def diagnostics(current, directory, phase):
    for role, pid in (("launcher", current.process.pid), ("resident", current.pid)):
        for command, options in (("vmmap", ["-summary"]), ("footprint", ["-f", "bytes"])):
            with (directory / f"{phase}-{role}-{command}.txt").open("wb") as f:
                subprocess.run([f"/usr/bin/{command}", *options, str(pid)], stdout=f, stderr=subprocess.STDOUT,
                               timeout=10, check=True)


sampler = threading.Thread(target=sample)
sampler.start()
try:
    for trial in range(1, args.trials + 1):
        directory = out / f"trial-{trial}"
        directory.mkdir(mode=0o700)
        stage = directory / "stage"
        stage.mkdir(mode=0o700)
        persistent = directory / "state"
        state_id = h["initialize"](cli, persistent)
        event(trial=trial, phase="pre-start", pid=None, guest=None)
        time.sleep(0.2)
        event(phase="launch")
        with h["Resident"](cli, image, persistent, state_id, directory / "first.stderr", staging=stage) as current:
            event(phase="startup", pid=current.process.pid)
            guest, generation = current.start()
            event(phase="ready-idle", guest=guest)
            assert not list(stage.iterdir())
            current.calls(0)
            time.sleep(IDLE_SECONDS)
            event(phase="ready-diagnostics")
            diagnostics(current, directory, "ready")
            event(phase="turns")
            first, second = h["ids"](26, 1), h["ids"](27, 2)
            grants, results = [], []
            for pair, mode, tag in ((first, "ok", 1), (second, "error", 2)):
                grants.append(current.arm(pair, mode))
                current.input(pair, mode)
                results.append(h["result_payload"](current.expect(4, pair), tag))
                current.expect(9, pair, b"")
                current.expect(2, pair, b"")
                assert current.pid == guest
                os.kill(guest, 0)
            current.calls(2)
            assert "app:committed:ok:" in current.log() and "app:committed:error:" in current.log()
            event(phase="post-turn-idle")
            time.sleep(IDLE_SECONDS)
            event(phase="post-turn-diagnostics")
            diagnostics(current, directory, "post-turn")
            event(phase="eof")
            current.finish(0, eof=True)
        event(phase="restart-launch", pid=None, guest=None)
        with h["Resident"](cli, image, persistent, state_id, directory / "restart.stderr", staging=stage) as current:
            event(phase="restart-startup", pid=current.process.pid)
            restarted, new_generation = current.start()
            event(phase="restart-idle", guest=restarted)
            assert restarted != guest and new_generation != generation
            current.calls(0)
            time.sleep(IDLE_SECONDS)
            event(phase="restart-diagnostics")
            diagnostics(current, directory, "restart")
            event(phase="restart-recovery")
            current.lookup(first, 10, results[0])
            current.lookup(second, 10, results[1])
            current.write(grants[1])
            current.expect(5, second, h["u32"](1))
            for pair, mode in ((h["ids"](26, 3), "ok"), (h["ids"](27, 4), "error")):
                h["normal_input"](current, pair, "read")
                assert f"app:restored:{mode}:" in current.log()
            current.finish(0, eof=True)
            current.calls(0)
        assert not list(stage.iterdir())
        event(phase="complete", pid=None, guest=None)
finally:
    stop.set()
    sampler.join()
    (out / "samples.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows))
    (out / "events.json").write_text(json.dumps(events, indent=2) + "\n")

if sample_errors:
    raise sample_errors[0]
summary = dict(platform=platform.platform(),
               osBuild=subprocess.check_output(["/usr/bin/sw_vers", "-buildVersion"], text=True).strip(),
               census="Darwin libproc process tree" if args.libproc else "ps process table",
               startupCadenceMs=STARTUP_CADENCE_MS, idleCadenceMs=IDLE_CADENCE_MS, idleSeconds=IDLE_SECONDS,
               fixtureSourceSha256=h["digest"](h["FIXTURE"]), codeDirectoryPageBytes=4096,
               artifacts={p.name: h["digest"](p) for p in artifacts},
               trials=[])
phases = ("pre-start", "startup", "ready-idle", "post-turn-idle", "restart-startup", "restart-idle")
for trial in range(1, args.trials + 1):
    steps = {row["phase"]: row for row in events if row["trial"] == trial}
    observations = dict(trial=trial,
                        startupMs=round(steps["ready-idle"]["tMs"] - steps["launch"]["tMs"], 3),
                        restartStartupMs=round(steps["restart-idle"]["tMs"] - steps["restart-launch"]["tMs"], 3))
    for phase in phases:
        samples = [row for row in rows if row["trial"] == trial and row["phase"] == phase and not row["transition"]]
        peak = max(samples, key=lambda row: row["sumBytes"])
        by_role = collections.defaultdict(list)
        for row in samples:
            for process in row["processes"]:
                by_role[process["role"]].append(process["rssBytes"])
        observations[phase] = dict(n=len(samples), peak=peak,
                                   medianBytes=statistics.median(row["sumBytes"] for row in samples),
                                   maxHelpers=max(sum(p["role"] not in {"launcher/broker", "resident"}
                                                      for p in row["processes"]) for row in samples),
                                   maxCaptureMs=round(max(row["psToMs"] - row["psFromMs"] for row in samples), 3),
                                   medianRoleBytes={role: statistics.median(values) for role, values in by_role.items()})
        if phase in IDLE_PHASES:
            assert all({p["role"] for p in row["processes"]} == {"launcher/broker", "resident"} and
                       len(row["processes"]) == 2 for row in samples), (phase, samples)
        if phase == "pre-start":
            assert all(not row["processes"] for row in samples), samples
    summary["trials"].append(observations)
(out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
print(json.dumps(summary, indent=2))
