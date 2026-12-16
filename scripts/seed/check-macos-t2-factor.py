#!/usr/bin/env python3
"""Observe the native Mac T2 factor experiment with a pinned compiler and packager."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import random
import re
import statistics
import struct
import subprocess
import time


ROOT = Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "seed/tests/t2-i64-factor.kotoba"
FLAG = "--t2-factor"
MAC = "aarch64-macos"


def pin(path):
    data = path.read_bytes()
    return {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}


def run(image, directory, args=(), *, timed=False):
    command = [str(image), *args]
    if timed:
        command = ["/usr/bin/time", "-lp", *command]
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        if fd != 3:
            raise RuntimeError(f"expected FD3 for guest root, got FD{fd}")
        started = time.perf_counter_ns()
        result = subprocess.run(command, cwd=directory, pass_fds=(fd,), capture_output=True,
                                env={"PATH": "/usr/bin:/bin", "LANG": "C", "TMPDIR": str(directory)})
        elapsed = time.perf_counter_ns() - started
        return {"exit": result.returncode, "stdout": result.stdout.decode(errors="replace"),
                "stderr": result.stderr.decode(errors="replace"), "wallNs": elapsed}
    finally:
        os.close(fd)


def require(result, status=0):
    if result["exit"] != status:
        raise RuntimeError(f"expected status {status}: {result}")
    return result


def stage(directory, source):
    directory.mkdir(parents=True)
    path = directory / "probe.kotoba"
    path.write_bytes(source)
    lock = directory / "probe.ksl"
    lock.write_text(f"KSL1\nentry /probe.kotoba\nfile {pin(path)['sha256']} /probe.kotoba\n")
    return ["--source-lock", lock.name, "--source-lock-sha256", pin(lock)["sha256"]]


def compile_probe(image, directory, lock, enabled=False, *, timed=False, target=MAC):
    return run(image, directory, ["compile", "/probe.kotoba", "--target", target,
                                 "--output", "probe.kseed", *lock, *([FLAG] if enabled else [])],
               timed=timed)


def extract(image, directory, symbol):
    raw = directory / f"{symbol}.raw"
    result = require(run(image, directory, ["extract-native", "probe.kseed", "--symbol", symbol,
                                            "--output", raw.name]))
    match = re.search(r":offset (\d+), :length (\d+), :arity (\d+)", result["stdout"])
    if not match:
        raise RuntimeError(f"no native entry: {result}")
    offset, length, arity = map(int, match.groups())
    if length != raw.stat().st_size or not 0 <= offset < length or offset % 4:
        raise RuntimeError(f"invalid native entry: {result}")
    return offset, arity, raw


def package(image, packager, directory):
    offset, arity, raw = extract(image, directory, "main")
    if arity != 0:
        raise RuntimeError("fixture entry must take no arguments")
    output = directory / "guest.macho"
    require(run(packager, directory, [output.name, raw.name, "fs2-cli-stdio-general", str(offset)]))
    output.chmod(0o755)
    subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", str(output)], check=True,
                   capture_output=True)
    return output


def kernel_words(image, directory):
    offset, _, raw = extract(image, directory, "kernel")
    data = raw.read_bytes()
    code = [item[0] for item in struct.iter_unpack("<I", data[:len(data) & ~3])]
    calls = []
    addresses = []
    for index, word in enumerate(code):
        if word & 0xFC000000 == 0x94000000:
            displacement = ((word & 0x03FFFFFF) ^ 0x02000000) - 0x02000000
            if 4 * (index + displacement) == offset:
                calls.append(4 * index)
        if word & 0xFFFFFFE0 == 0x10000000 and index + 2 < len(code):
            # FX-FADDR uses ADR #0 followed by two ADDs or two SUBs.
            register = word & 31
            operands = register | (register << 5)
            low, high = code[index + 1:index + 3]
            for op, sign in ((0x91000000, 1), (0xD1000000, -1)):
                if low & 0xFFC003FF == (op | operands) and high & 0xFFC003FF == (op | operands | 0x400000):
                    displacement = ((low >> 10) & 4095) + (((high >> 10) & 4095) << 12)
                    if 4 * index + sign * displacement == offset:
                        addresses.append(4 * index)
    words = []
    for word in code[offset // 4:offset // 4 + 64]:
        words.append(word)
        if word == 0xD65F03C0:
            break
    return {
        "words": [f"{word:08x}" for word in words],
        "complete": words[-1] == 0xD65F03C0,
        "directCallsites": calls,
        "functionAddressSites": addresses,
        "bytesThroughFirstReturn": 4 * len(words),
        "mul": sum(word & 0xFFE0FC00 == 0x9B007C00 for word in words),
        "madd": sum(word & 0xFFE08000 == 0x9B000000 and word & 0x7C00 != 0x7C00 for word in words),
        "addRegister": sum(word & 0xFFE0FC00 == 0x8B000000 for word in words),
        "loads": sum(word & 0xFFC00000 == 0xF9400000 for word in words),
        "stackLoads": sum(word & 0xFFC003E0 == 0xF94003E0 for word in words),
        "stackStores": sum(word & 0xFFC003E0 == 0xF90003E0 for word in words),
    }


def text_segment_bytes(image):
    commands = subprocess.check_output(["/usr/bin/otool", "-l", str(image)], text=True)
    match = re.search(r"segname __TEXT\s+vmaddr 0x[\da-f]+\s+vmsize 0x[\da-f]+\s+fileoff \d+\s+filesize (\d+)", commands)
    if not match:
        raise RuntimeError("could not identify Mach-O __TEXT segment size")
    return int(match.group(1))


def control_source(body, result, params="[a :i64 b :i64 c :i64]", ty=":i64", args="7 11 13"):
    return (f"(ns control (:export [main kernel]))\n(defn kernel {params} {ty} {body})\n"
            f"(defn main [] :i64 (if {result.format(call=f'(kernel {args})')} 0 1))\n").encode()


def controls():
    return {
        "shared-use": control_source("(let [p (* a b)] (bit-xor (+ p (* a c)) p))", "(= {call} 229)"),
        "no-common-factor": control_source("(+ (* a b) (* c c))", "(= {call} 246)"),
        "phi": control_source("(let [p (if (< a 0) (* a b) 0)] (+ p (* a c)))", "(= {call} 91)"),
        "quotient": control_source("(+ (* a (quot b c)) (* a c))", "(= {call} 91)"),
        "float": b"""(ns control (:export [main kernel]))
(defn- calculate [a :f64 b :f64 c :f64] :f64 (f64-add (f64-mul a b) (f64-mul a c)))
(defn kernel [a :i64 b :i64 c :i64] :i64
  (f64-to-bits (calculate (f64-from-bits a) (f64-from-bits b) (f64-from-bits c))))
(defn main [] :i64
  (if (= (kernel (f64-to-bits 7.0) (f64-to-bits 11.0) (f64-to-bits 13.0)) (f64-to-bits 168.0)) 0 1))
""",
        "write-barrier": control_source("(let [p (* a b) w (vector-assoc! v 0 c)] (+ p (* a (vector-at w 0))))",
                                        "(= {call} 168)", "[a :i64 b :i64 c :i64 v :vector-i64]", args="7 11 13 [0]"),
        "quotient-trap": control_source("(+ (* a (quot b c)) (* a c))", "(= {call} 0)", args="7 11 0"),
        "wrong-b-minus-c": FIXTURE.read_bytes().replace(b"(+ (* a b) (* a c))", b"(* a (- b c))", 1),
    }


def embench_sources():
    for workload, test in (("crc32", "test-crc32"), ("matmult-int", "test-matmult")):
        source = (ROOT / f"bench/embench/ports/{workload}.kotoba").read_bytes()
        body = f"(defn main [] :i64 (if (= ({test}) 1) 0 1))\n".encode()
        yield f"embench/{workload}", source.replace(b"(:export [", b"(:export [main ", 1) + b"\n" + body


def process_gate():
    table = subprocess.check_output(["/bin/ps", "-axo", "pid=,pcpu=,args="], text=True)
    competing = []
    for line in table.splitlines():
        pid, cpu, command = line.split(maxsplit=2)
        if re.search(r"gradle-wrapper\.jar|\bGradleWrapperMain\b|(?:^|[/\s])(?:cargo|rustc)(?:\s|$)", command):
            competing.append({"pid": int(pid), "cpuPercent": float(cpu), "kind": "build process"})
        elif "GradleDaemon" in command and float(cpu) >= 5:
            competing.append({"pid": int(pid), "cpuPercent": float(cpu), "kind": "active Gradle daemon"})
    cpu = subprocess.check_output(["/usr/bin/top", "-l", "2", "-s", "1", "-n", "0"], text=True)
    cpu_line = [line for line in cpu.splitlines() if line.startswith("CPU usage:")][-1]
    idle = float(re.search(r"([\d.]+)% idle", cpu_line).group(1))
    thermal = subprocess.check_output(["/usr/bin/pmset", "-g", "therm"], text=True)
    if competing or idle < 65 or re.search(r"CPU_(?:Speed_Limit|Scheduler_Limit)\s*=\s*(?:[0-9]{1,2})\b", thermal):
        raise RuntimeError(f"quiet-host gate held: {cpu_line}\n{thermal}\n{competing}")
    return {"cpu": cpu_line, "loadAverages": os.getloadavg(), "thermal": thermal,
            "heavyBuildProcesses": competing, "unixNs": time.time_ns()}


def summarize(rows):
    pairs = {}
    for row in rows:
        pairs.setdefault(row["pair"], {})[row["arm"]] = row
    metrics = {"compileNs": lambda row: row["compile"]["wallNs"], "rssBytes": lambda row: row["rssBytes"],
               "runtimeNs": lambda row: row["runtime"]["wallNs"]}
    randomizer = random.Random(0x4B4F544F4241)
    result = {}
    for name, metric in metrics.items():
        ratios = [metric(pair["on"]) / metric(pair["off"]) for pair in pairs.values()]
        boot = sorted(statistics.median(randomizer.choices(ratios, k=len(ratios))) for _ in range(10000))
        by_arm = {arm: sorted(metric(row) for row in rows if row["arm"] == arm) for arm in ("off", "on")}
        result[name] = {"medianRatio": statistics.median(ratios), "bootstrap95": [boot[249], boot[9749]],
                        "p50": {arm: statistics.median(values) for arm, values in by_arm.items()},
                        "p95": {arm: values[(95 * len(values) + 99) // 100 - 1] for arm, values in by_arm.items()}}
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("baseline", "candidate", "packager", "output"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    parser.add_argument("--pairs", type=int, choices=(0, 20), default=0)
    parser.add_argument("--mutant", type=Path, help="native compiler with the factor pass changed to b-c")
    args = parser.parse_args()
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        parser.error("requires native Apple Silicon macOS")
    base, candidate, packager = (path.resolve(strict=True) for path in (args.baseline, args.candidate, args.packager))
    output = args.output.resolve()
    output.mkdir(parents=True)
    receipt = {"images": {name: pin(path) for name, path in zip(("baseline", "candidate", "packager"),
                                                                  (base, candidate, packager))},
               "host": platform.node(), "logicalCpuCount": os.cpu_count(), "os": platform.platform(),
               "target": MAC, "seedHex": "4b4f544f4241", "cases": {}, "runs": []}

    def save():
        (output / "observations.json").write_text(json.dumps(receipt, indent=2) + "\n")

    def case(name, source, status=0, *, changes=False, kernel=True):
        rows = receipt["cases"][name] = {}
        for arm, image, enabled in (("pinned", base, False), ("off", candidate, False), ("on", candidate, True)):
            directory = output / name / arm
            lock = stage(directory, source)
            result = require(compile_probe(image, directory, lock, enabled))
            guest = package(image, packager, directory)
            execution = run(guest, directory)
            if status is None:
                if execution["exit"] >= 0:
                    raise RuntimeError(f"expected a native trap: {execution}")
            else:
                require(execution, status)
            rows[arm] = {"compiler": result, "guest": execution,
                         "source": pin(directory / "probe.kotoba"), "lock": pin(directory / "probe.ksl"),
                         "container": pin(directory / "probe.kseed"), "rawCodeAndPool": pin(directory / "main.raw"),
                         "macho": pin(guest), "textSegmentBytes": text_segment_bytes(guest),
                         "kernel": kernel_words(image, directory) if kernel else None}
            save()
        if rows["pinned"]["container"] != rows["off"]["container"]:
            raise RuntimeError(f"default output changed: {name}")
        if (rows["off"]["container"] != rows["on"]["container"]) != changes:
            raise RuntimeError(f"unexpected output selection: {name}")
        for arm in ("pinned", "on"):
            for stream in ("exit", "stdout", "stderr"):
                if rows[arm]["guest"][stream] != rows["off"]["guest"][stream]:
                    raise RuntimeError(f"guest transcript changed: {name} {arm} {stream}")

    case("factor", FIXTURE.read_bytes(), changes=True)
    rows = receipt["cases"]["factor"]
    if not (rows["off"]["kernel"]["madd"] and rows["on"]["kernel"]["addRegister"]
            and rows["on"]["kernel"]["mul"] and not rows["on"]["kernel"]["madd"]
            and all(rows[arm]["kernel"]["functionAddressSites"] for arm in ("pinned", "off", "on"))):
        raise RuntimeError("factor fixture did not select the expected T2 instructions")
    for name, source in controls().items():
        status = None if name == "quotient-trap" else (1 if name == "wrong-b-minus-c" else 0)
        case(name, source, status)
    corpus = dict(embench_sources())
    for name, source in corpus.items():
        case(name, source, kernel=False)

    if args.mutant:
        mutant = args.mutant.resolve(strict=True)
        directory = output / "mutated-compiler"
        lock = stage(directory, FIXTURE.read_bytes())
        result = require(compile_probe(mutant, directory, lock, True))
        guest = package(mutant, packager, directory)
        receipt["mutatedCompiler"] = {"image": pin(mutant), "compiler": result,
                                       "guest": require(run(guest, directory), 1),
                                       "kernel": kernel_words(mutant, directory)}
        save()

    for name, target, stale in (("linux", "aarch64-linux", False), ("x86", "x86_64-linux", False),
                                ("wasm", "wasm32-browser", False), ("stale-lock", MAC, True)):
        directory = output / "refusals" / name
        lock = stage(directory, FIXTURE.read_bytes())
        if stale:
            lock[-1] = "0" * 64
        result = require(compile_probe(candidate, directory, lock, True, target=target), 1 if stale else 2)
        if (directory / "probe.kseed").exists() or (stale and "E6015" not in result["stderr"]):
            raise RuntimeError(f"unexpected refusal: {result}")
        receipt.setdefault("refusals", {})[name] = result
        save()

    if args.pairs:
        receipt["timingState"] = "partial"
        receipt["quietHost"] = []
        save()
        receipt["summary"] = {}
        for name, source in {"factor": FIXTURE.read_bytes(), **corpus}.items():
            rows = receipt["cases"][name]
            records = []
            receipt["quietHost"].append({"case": name, "afterBlock": None, **process_gate()})
            for index in range(args.pairs // 2):
                order = ("off", "on", "on", "off") if index % 2 == 0 else ("on", "off", "off", "on")
                for arm in order:
                    number = len(records)
                    directory = output / "paired" / name / str(number)
                    lock = stage(directory, source)
                    result = require(compile_probe(candidate, directory, lock, arm == "on", timed=True))
                    rss = int(re.search(r"^\s*(\d+)\s+maximum resident set size", result["stderr"], re.M).group(1))
                    container = pin(directory / "probe.kseed")
                    if container != rows[arm]["container"]:
                        raise RuntimeError(f"nondeterministic container in {name} {arm}")
                    warm = output / name / arm
                    runtime = require(run(warm / "guest.macho", warm))
                    inputs = 1000729 if name == "factor" else 1
                    record = {"case": name, "arm": arm, "pair": number // 2, "compile": result, "rssBytes": rss,
                              "container": container, "lockSha256": lock[-1], "runtime": runtime,
                              "runtimeNsPerInput": runtime["wallNs"] / inputs}
                    records.append(record)
                    receipt["runs"].append(record)
                    save()
                receipt["quietHost"].append({"case": name, "afterBlock": index, **process_gate()})
                save()
            receipt["summary"][name] = summarize(records)
        receipt["timingCoverage"] = {"cases": ["factor", *corpus], "pairsPerCase": args.pairs,
                                     "compilation": "fresh output, warmed filesystem",
                                     "runtime": "existing signed image, one process per observation",
                                     "skipped": ["OS cold cache", "incremental build cache unavailable on unity route"]}
        receipt["timingState"] = "complete"
    save()
    print(output / "observations.json")


if __name__ == "__main__":
    main()
