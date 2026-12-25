# run.py AMU [ROUNDS]: build the three tools, compare all answers, then time them in turn. Works in an empty folder.
import atexit, os, pathlib, platform, re, shutil, signal, statistics, subprocess, sys, tempfile
here = pathlib.Path(__file__).resolve().parent; amu = str(pathlib.Path(sys.argv[1]).resolve())
rounds = int(sys.argv[2]) if len(sys.argv) > 2 else 24
work = pathlib.Path(tempfile.mkdtemp()); os.chdir(work)
atexit.register(shutil.rmtree, work, True); signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
subprocess.run([sys.executable, here / "data.py", "10000000"], check=True)
CASES = {"tally": ([], "text.txt"), "csvsum": (["amount"], "sales.csv"), "top": (["10"], "text.txt")}
def run(argv, file):
    with open(file, "rb") as f:
        p = subprocess.Popen(argv, stdin=f, stdout=subprocess.PIPE); out = p.stdout.read(); _, st, ru = os.wait4(p.pid, 0); p.returncode = st
    if st: sys.exit(f"{argv} -> {st}")
    return out, (ru.ru_utime + ru.ru_stime) * 1000
# the peak memory by /usr/bin/time: a child of this process would start with the memory of Python as its peak
def memory(argv, file):
    mac = sys.platform == "darwin"
    with open(file, "rb") as f: r = subprocess.run(["/usr/bin/time", *(["-l"] if mac else ["-f", "%M"]), *argv], stdin=f, capture_output=True, text=True)
    return int(re.search(r"(\d+)\s+maximum resident", r.stderr).group(1)) / 1048576 if mac else int(r.stderr.split()[-1]) / 1024
print(platform.platform(), platform.machine(), "python", platform.python_version(), "load", [round(x, 1) for x in os.getloadavg()])
print("compiler", subprocess.run([amu, "--version"], capture_output=True, text=True).stdout.strip(), "rounds", rounds)
for tool, (args, file) in CASES.items():
    subprocess.run([amu, "compile", here.parents[2] / f"examples/tools/{tool}.kotoba", "-o", tool], check=True, stdout=subprocess.DEVNULL)
    subprocess.run(["cc", "-O2", "-o", tool + "-c", here / f"{tool}.c"], check=True)
    P = {"Kotoba": ["./" + tool, *([] if not args else ["--"]), *args], "C": ["./" + tool + "-c", *args], "Python": [sys.executable, str(here / f"{tool}.py"), *args]}
    with open(file, "rb") as f: r = subprocess.run(P["Kotoba"], stdin=f, capture_output=True, text=True)
    if r.returncode: print(f"{tool:7} Kotoba  exit code {r.returncode}: {r.stderr.strip().splitlines()[-1]}", flush=True); del P["Kotoba"]
    if len({run(a, file)[0] for a in P.values()}) != 1: sys.exit(tool + ": the answers differ")
    R = {k: [] for k in P}
    for i in range(rounds):
        for k in (list(P) if i % 2 else list(P)[::-1]): R[k].append(run(P[k], file)[1])
    for k, r in R.items():
        print(f"{tool:7} {k:7} median {statistics.median(r):8.1f} ms  fastest {min(r):8.1f} ms  memory {memory(P[k], file):7.1f} MB", flush=True)
print("load at the end", [round(x, 1) for x in os.getloadavg()])
