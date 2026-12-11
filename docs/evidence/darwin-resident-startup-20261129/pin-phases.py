#!/usr/bin/env python3
"""Build a signed trace-only launcher and measure its pin-check phases on Darwin."""

import argparse
import json
import os
from pathlib import Path
import runpy
import shutil
import signal
import struct
import subprocess
import threading
import time

ROOT = Path(__file__).resolve().parents[3]
GATE = runpy.run_path(str(ROOT / "scripts/seed/check-macos-resident.py"))
TRACE = b"AMUPHASE"
NAMES = {
    1: "read.begin", 2: "read.end", 3: "native-vector.begin", 4: "native-vector.end",
    5: "vector-conversion.begin", 6: "vector-conversion.end", 7: "slice.begin", 8: "slice.end",
    10: "compiler-pin.begin", 11: "compiler-pin.end", 12: "packager-pin.begin", 13: "packager-pin.end",
    14: "frontend.begin", 15: "frontend.end", 16: "rebuild.begin", 17: "rebuild.end",
    20: "compile.begin", 21: "compile.end", 22: "extract.begin", 23: "extract.end",
    24: "package.begin", 25: "package.end", 26: "sign.begin", 27: "sign.end",
    28: "guest.begin", 29: "guest.end",
}


def replace(source, before, after):
    assert source.count(before) == 1, before
    return source.replace(before, after)


def insert(source, anchor, addition):
    return replace(source, anchor, anchor + "\n    " + addition)


def native_trace(mark_snapshots):
    # Private signed diagnostic. Each observation is 40 bytes, written to
    # stderr from a scratch stack frame. SYS_proc_info fills proc_taskinfo.
    # All marker call sites have already saved the main service's return LR.
    snapshot = """
    (mh-ldr 17 31 104)
    (mh-imm 8 25600) (mh-ar 8 19 8 0)
    (mh-cmpi 17 10) (mh-b 0x54000000 451)
    (mh-cmpi 17 12) (mh-b 0x54000000 451)
    (mh-cmpi 17 13) (mh-b 0x54000000 455)
    (mh-cmpi 17 11) (mh-b 0x54000000 455)
    (mh-cmpi 17 8) (mh-b 0x54000008 452)
    (mh-ldr 9 8 8) (mh-b 0xb4000009 454)
    (mh-imm 9 1) (mh-and 9 17 9) (mh-b 0xb5000009 454)
    (mh-ar 9 8 17 0) (mh-lb 8 9 16) (mh-b 0xb5000008 454)
    (mh-imm 8 1) (mh-sb 8 9 16) (mh-b 0x14000000 453)
    (mh-label 451) (mh-str 31 8 16) (mh-str 31 8 24)
    (mh-imm 9 1) (mh-str 9 8 8) (mh-b 0x14000000 453)
    (mh-label 455) (mh-str 31 8 8) (mh-b 0x14000000 453)
    (mh-label 452)
    (mh-cmpi 17 15) (mh-b 0x54000000 453)
    (mh-cmpi 17 17) (mh-b 0x54000000 453)
    (mh-cmpi 17 29) (mh-b 0x54000001 454)
    (mh-label 453) (mh-add 17 17 128) (mh-str 17 31 104)
    (mh-label 454)
""" if mark_snapshots else ""
    pause = """
    (mh-ldr 17 31 104) (mh-cmpi 17 128) (mh-b 0x54000003 456)
    (mh-sys 20) (mh-imm 1 17) (mh-sys 37)
    (mh-label 456)
""" if mark_snapshots else ""
    return """
    (mh-label 449) (mh-cmpi 20 8) (mh-b 0x54000001 90)
    (mh-lb 17 21 7) (mh-b 0x94000000 450) (mh-b 0x14000000 56)
    (mh-label 450) (mh-sub 31 31 256)
    (mh-i 0xa90007e0) (mh-i 0xa9010fe2) (mh-i 0xa90217e4) (mh-i 0xa90327e8)
    (mh-str 16 31 64) (mh-str 30 31 72) (mh-str 17 31 104)
    (mh-imm 8 0x4553414850554d41) (mh-str 8 31 96)
    (mh-str 31 31 112) (mh-str 31 31 120) (mh-str 31 31 152)
    (mh-add 0 31 112) (mh-mov 1 31) (mh-mov 2 31) (mh-sys 116)
    (mh-sys 20) (mh-mov 1 0) (mh-imm 0 2) (mh-imm 2 4)
    (mh-mov 3 31) (mh-add 4 31 144) (mh-imm 5 96) (mh-sys 336)
    (mh-ldr 8 31 152) (mh-str 8 31 128)
""" + snapshot + """
    (mh-imm 0 2) (mh-add 1 31 96) (mh-imm 2 40) (mh-sys 4)
""" + pause + """
    (mh-i 0xa94007e0) (mh-i 0xa9410fe2) (mh-i 0xa94217e4) (mh-i 0xa94327e8)
    (mh-ldr 16 31 64) (mh-ldr 30 31 72) (mh-add 31 31 256) (mh-i 0xd65f03c0)
"""


def instrument_packager(source, snapshots):
    bounded = "(mh-label 402)" in source
    dispatch = "(mh-cmpi 8 51) (mh-b 0x54000000 409)" if bounded else "(mh-cmpi 8 47) (mh-b 0x54000000 346)"
    source = insert(source, dispatch, "(mh-cmpi 8 52) (mh-b 0x54000000 449)")
    if bounded:
        source = insert(source, "(mh-sub 24 24 1) (mh-imm 25 0) (mh-imm 26 16384)",
                        "(mh-imm 17 1) (mh-b 0x94000000 450)")
        source = insert(source, "(mh-label 405)", "(mh-imm 17 2) (mh-b 0x94000000 450)")
    else:
        source = insert(source, "(mh-label 30) (mh-b 0x94000000 20)", "(mh-imm 17 1) (mh-b 0x94000000 450)")
        source = insert(source, "(mh-label 34) (mh-b (bit-or 0xb5000000 0) 94)",
                        "(mh-imm 17 2) (mh-b 0x94000000 450)")
    for label, event, skip in ((95, 3, 457), (97, 4, 458)):
        # Wire 20 has a string reply. Skip before checking the wire35 opcode.
        op = 49 if bounded else 1
        source = insert(source, f"(mh-label {label})", f"""(mh-cmpi 28 20) (mh-b 0x54000000 {skip})
    (mh-lb 8 21 6) (mh-cmpi 8 {op}) (mh-b 0x54000001 {skip})
    (mh-imm 17 {event}) (mh-b 0x94000000 450) (mh-label {skip})""")
    return replace(source, '(mh-label 110) (mh-text ".")', native_trace(snapshots) + '(mh-label 110) (mh-text ".")')


def instrument_launcher(sources):
    api, resident, cli = (sources[name] for name in ("api", "resident", "cli"))
    api = replace(api, "(vector-i64-from-bytes\n    (typed-cap-call :fs/app-data-bytes :bytes :bytes (bytes-from-vector-i64 (hc-frame op tail))))",
        """(let [raw (typed-cap-call :fs/app-data-bytes :bytes :bytes (bytes-from-vector-i64 (hc-frame op tail)))
                 monitored (or (= op 1) (= op 49))
                 before (if monitored (dp-mark 5) 0)
                 value (vector-i64-from-bytes raw)
                 after (if monitored (dp-mark 6) 0)]
             value)""")
    api += """
(defn- dp-mark [event :i64] :i64
  (let [reply (typed-cap-call :fs/app-data-bytes :bytes :bytes
                (bytes-from-vector-i64 (hc-frame 52 [event])))] 0))
(defn- dp-spawn [event :i64 mode :i64 dir :string capture :string exe :string argc :i64 args :string] :vector-i64
  (let [before (dp-mark event) value (hc-spawn mode dir capture exe argc args)
        after (dp-mark (+ event 1))]
    value))
"""
    if "(defn- mr-tool-path " in resident:
        marker = "(defn- mr-rebuild"
        resident = replace(resident, marker, """
(defn- dp-pin [role :i64 path :string expected :string] :string
  (let [event (+ 10 (* role 2)) before (dp-mark event)
        value (mr-tool-path role path expected) after (dp-mark (+ event 1))]
    value))
""" + marker)
        for role in (0, 1):
            resident = replace(resident, f"(mr-tool-path {role} (mc-join", f"(dp-pin {role} (mc-join")
    else:
        marker = "(defn- mr-rebuild"
        resident = replace(resident, marker, """
(defn- dp-pin [role :i64 path :string expected :string] :bool
  (let [event (+ 10 (* role 2)) before (dp-mark event) reply (hc-read path)
        slicing (dp-mark 7) copied (mc-read-data reply) sliced (dp-mark 8)
        value (and (hc-ok? reply) (string=? (sh-bytes copied) expected))
        after (dp-mark (+ event 1))]
    value))
""" + marker)
        resident = replace(resident, "(mc-pinned? compiler ", "(dp-pin 0 compiler ")
        resident = replace(resident, "(mc-pinned? packager ", "(dp-pin 1 packager ")
    resident = replace(resident, "(defn- mr-prepare", """
(defn- dp-source [source :string] :bool
  (let [before (dp-mark 14) valid (mc-main-checked? source true) after (dp-mark 15)] valid))
""" + "(defn- mr-prepare")
    resident = replace(resident, "(mc-main-checked? (hc-text source) true)", "(dp-source (hc-text source))")
    resident = replace(resident, "let [built (mc-compile", "let [before (dp-mark 16) built (mc-compile")
    # Guest begin/end bracket the normal exec and first private ready record.
    resident = replace(resident, "(let [ready (hc-call 32 [1]) pid (mr-identity cdhash)",
                       "(let [ready (hc-call 32 [1]) pid (mr-identity cdhash) alive (dp-mark 29)")
    resident = replace(resident, "(if (= status 0)\n                 (mr-execute",
                       "(if (= status 0)\n                 (let [begin (dp-mark 28)] (mr-execute")
    resident = replace(resident, "(hc-text (hc-slice prepared 1 64)) (hc-text (hc-slice prepared 65 40)) info)",
                       "(hc-text (hc-slice prepared 1 64)) (hc-text (hc-slice prepared 65 40)) info))")
    resident = replace(resident, "(let [identity (hc-bytes (string-concat artifact cdhash))]",
                       "(let [after (dp-mark 17) identity (hc-bytes (string-concat artifact cdhash))]")
    cli = replace(cli, '(hc-spawn 2 dir (mc-join dir "sign.log")', '(dp-spawn 26 2 dir (mc-join dir "sign.log")')
    start = cli.index("(defn- mc-compile ")
    end = cli.index("(defn- mc-guest-args ", start)
    compile_tool = cli[start:end]
    for event, mode, destination in ((20, "compiler-mode", '(mc-join dir "compile.log") compiler 11'),
                                      (22, "compiler-mode", '(mc-join dir "extract.log") compiler 7'),
                                      (24, "packager-mode", '"" packager 6')):
        flat = f'(hc-spawn {mode} dir {destination}'
        if flat not in compile_tool:
            mode = "1"
            flat = f'(hc-spawn {mode} dir {destination}'
        compile_tool = replace(compile_tool, flat, f'(dp-spawn {event} {mode} dir {destination}')
    sources.update(api=api, resident=resident, cli=cli[:start] + compile_tool + cli[end:])


BUILDER = """
(ns pin-phases-build
  (:require [gate-util :as u] [macos-cli-build :as build] [macos-native-lib :as mac])
  (:import pathlib))
(let [[output] *command-line-args*
      out (pathlib/Path output)
      compiler (.joinpath out "amu-full-root.macho")
      normal (.joinpath out "kotoba-packager-root.macho")
      source (.joinpath out "source")
      diag (build/native-image compiler normal out "trace-packager" "fs2-cli-stdio-general"
              (.read_bytes (.joinpath source "seed/macos-fs2-runtime-packager.kotoba")))
      pins (build/cli-pins (u/geti (mac/pin compiler) "sha256") (u/geti (mac/pin normal) "sha256"))]
  (build/native-image compiler diag out "amu-cli" "amu-cli-host"
    (build/cli-unity-bytes source (build/cli-core-names) pins)))
"""


def build(revision, bundle, output, snapshots):
    def source(path):
        return subprocess.check_output(["git", "show", f"{revision}:{path}"], cwd=ROOT, text=True)

    names = {
        "api": "seed/macos-cli-api.kotoba", "resident": "seed/macos-cli-resident.kotoba",
        "cli": "seed/macos-cli.kotoba", "llm": "seed/macos-cli-llm.kotoba",
        "wire": "seed/runtime/llm-v1-wire.kotoba", "packager": "seed/macos-fs2-runtime-packager.kotoba",
    }
    sources = {name: source(path) for name, path in names.items()}
    instrument_launcher(sources)
    sources["packager"] = instrument_packager(sources["packager"], snapshots)
    # The normal core modules are the same at both revisions. Stage the
    # revision's bytes so the diagnostic still works after a core change.
    for path in source("seed/FULL-MANIFEST").splitlines():
        if path and not path.startswith("#"):
            names[path] = path
            sources[path] = source(path)
            if path == "seed/90-drv.kotoba":
                break
    for key, path in names.items():
        staged = output / "source" / path
        staged.parent.mkdir(parents=True, exist_ok=True)
        staged.write_text(sources[key])
    for name in ("amu-full-root.macho", "kotoba-packager-root.macho", "resident.macho"):
        shutil.copy2(bundle / name, output / name)
    builder = output / "build.cljc"
    builder.write_text(BUILDER)
    subprocess.run(["basilisp", "run", "-p", "scripts/seed", builder, "--", output], cwd=ROOT, check=True)
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", output / "amu-cli.macho"], check=True)


def trace_rows(data):
    while (index := data.find(TRACE)) >= 0 and len(data) >= index + 40:
        tag, sec, usec, rss = struct.unpack_from("<QQQQ", data, index + 8)
        event = tag & 127
        assert event in NAMES and sec and usec < 1_000_000 and rss, (tag, sec, usec, rss)
        yield dict(event=NAMES[event], us=sec * 1_000_000 + usec, residentBytes=rss, snapshot=bool(tag & 128))
        data = data[index + 40:]


def inspect(pid, output, phase):
    path = output / phase
    path.mkdir()
    for tool, flags in (("vmmap", ["-summary"]), ("footprint", ["-f", "bytes"])):
        result = subprocess.run([f"/usr/bin/{tool}", *flags, str(pid)], check=True, capture_output=True, timeout=10)
        (path / f"{tool}.txt").write_bytes(result.stdout)


def observe(output, snapshots):
    cli = output / "amu-cli.macho"
    state = output / "state"
    staging = output / "staging"
    staging.mkdir(mode=0o700)
    log = output / "startup.stderr"
    identity = GATE["initialize"](cli, state)
    stopped, failures = threading.Event(), []

    def snapshot_loop(process):
        seen = 0
        role = ""
        try:
            while not stopped.wait(0.005):
                rows = list(trace_rows(log.read_bytes()))
                for row in rows[seen:]:
                    event = row["event"]
                    if event in ("compiler-pin.begin", "packager-pin.begin"):
                        role = event.split(".")[0] + "-"
                    if row["snapshot"]:
                        try:
                            # The record is written just before SIGSTOP.
                            stamp = time.monotonic()
                            while not subprocess.check_output(
                                ["/bin/ps", "-p", str(process.pid), "-o", "state="], text=True).lstrip().startswith("T"):
                                assert time.monotonic() - stamp < 2, event
                            inspect(process.pid, output, role + event)
                        finally:
                            os.kill(process.pid, signal.SIGCONT)
                    if event in ("compiler-pin.end", "packager-pin.end"):
                        role = ""
                seen = len(rows)
        except Exception as error:
            failures.append(error)

    with GATE["Resident"](cli, output / "resident.macho", state, identity, log, staging=staging) as current:
        if snapshots:
            sampler = threading.Thread(target=snapshot_loop, args=(current.process,))
            sampler.start()
        try:
            guest, _ = current.start()
            assert not list(staging.iterdir())
            current.calls(0)
            if snapshots:
                inspect(guest, output, "ready-resident")
                inspect(current.process.pid, output, "ready-launcher")
            current.finish(0, eof=True)
        finally:
            stopped.set()
            if snapshots:
                sampler.join()
    if failures:
        raise failures[0]
    return list(trace_rows(log.read_bytes()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("revision")
    parser.add_argument("bundle", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--snapshots", action="store_true")
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(mode=0o700)
    build(args.revision, args.bundle.resolve(), output, args.snapshots)
    rows = observe(output, args.snapshots)
    assert rows and any(row["event"] == "guest.end" for row in rows)
    (output / "phase.json").write_text(json.dumps(rows, indent=2) + "\n")


if __name__ == "__main__":
    main()
