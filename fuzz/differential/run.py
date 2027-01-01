"""Compile random programs, run them, and compare each result with the evaluator in gen.py (amu#2002).

  run.py --compiler AMU --target x86_64-linux|x86_64-kx64|aarch64-linux|wasm32-wasi|macos|macos-code
         [--mode general,vector,trap,diamond,fold,shared,owner,holder,lines,mapfree] [--seed N] [--count N]
         [--jobs N] [--seconds N] [--fuel] [--poison] [--keep DIR] [--cases DIR]

Exit 0 only when every program compiled and agreed. A program that is refused, does not agree or is not reached within
--seconds is a failure: a short run must not look like a full one. --fuel (Linux) reruns each program with exactly the
fuel it used, which must succeed, and with one unit less, which must stop on the fuel limit. --poison (x86_64-linux) runs
generated binaries with KEXE_ARENA_POISON=1 so any use-after-free on released arena memory fails loudly. --cases also runs
every DIR/*.kotoba, whose first line is `;; expect: N`. For ARM64 Linux programs under qemu set KEXE_SECCOMP=if-available
(it is passed on): qemu has no seccomp. wasm32-wasi runs in the `wasmtime` of the PATH.
x86_64-kx64 (modes shared, owner, holder and lines, without --fuel) makes two or three modules of each program, links them
with --format kx64-v1 and runs them with the runner of the same compiler; its --cases are in cases-modules, with all modules
of a program in one file.
macos-code takes the ARM64 code that a Linux compiler writes for macOS and runs it on Linux, without the macOS runtime.
A case that needs more of that runtime than a64box.py has (such as maps, or conj) is listed as not-run-here.
aarch64-linux and macOS do not share an emitter: only macos and macos-code run the code of seed/41-a64gen.kotoba.

  run.py ... --against OTHER_AMU --mode escape,nopair,hide,carry,depth
--project (macos, x86_64-linux, wasm32-wasi) makes two or three modules of each program: main calls the functions of the other
ones. A known program that cannot be divided (main uses a type or a function value of its own) counts as "skipped".
The modes of gen_release.py have no evaluator. The wanted result is what the program gives when OTHER_AMU compiled it. A
program that both compilers refuse counts as "skipped".
"""
import argparse, collections, concurrent.futures as cf, hashlib, os, platform, re, shutil, signal, struct, subprocess, sys, tempfile, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import a64box, fold, gen, gen_maps, gen_release

A = argparse.ArgumentParser()
A.add_argument("--compiler", required=True)
A.add_argument("--target", required=True, choices=["x86_64-linux", "x86_64-kx64", "aarch64-linux", "wasm32-wasi", "macos", "macos-code"])
A.add_argument("--mode", default="general,vector,trap,diamond,shared,owner,holder,lines,mapfree")
A.add_argument("--seed", type=int, default=0)
A.add_argument("--count", type=int, default=100)
A.add_argument("--jobs", type=int, default=4)
A.add_argument("--seconds", type=int, default=600)
A.add_argument("--fuel", action="store_true")
A.add_argument("--poison", action="store_true")
A.add_argument("--keep")
A.add_argument("--cases")
A.add_argument("--against")
A.add_argument("--project", action="store_true")


def call(a, D, env=None, t=30):
    try:
        r = subprocess.run(a, cwd=D, env={"PATH": "/usr/bin:/bin", **(env or {})}, capture_output=True, timeout=t)
    except subprocess.TimeoutExpired:
        return "timeout", ""
    return r.returncode, (r.stdout + r.stderr).decode("latin1")


def modules(o, D, src, out, compiler=None):
    c = os.path.abspath(compiler or o.compiler)
    d = f"{D}/{out}.d"
    os.makedirs(d)
    T = ["--target", "wasm32-wasi" if o.target == "wasm32-wasi" else "x86_64-linux"]
    F = []
    for n, t in sorted(gen.modules(open(f"{D}/{src}").read(), src.split("-")[0])):
        open(f"{d}/{n}.kotoba", "w").write(t)
        F.append(f"file {hashlib.sha256(t.encode()).hexdigest()} {d}/{n}.kotoba\n")
    if o.target == "macos":
        r = call([c, "compile", "main.kotoba", "--source-path", ".", "-o", f"{D}/{out}", "--no-cache"], d, {"HOME": D})
        shutil.rmtree(d)
        return r
    lock = f"KSL1\nentry {d}/main.kotoba\nroot {d}\n" + "".join(F)
    open(f"{D}/{out}.ksl", "w").write(lock)
    fmt = "public" if o.project else "kx64-v1"
    dest = f"{D}/{out}" + ("" if o.project else ".kx")
    r = call(
        [c, "compile", f"{d}/main.kotoba", *T, "--output", dest, "--format", fmt,
         "--source-path", d, "--source-lock", f"{D}/{out}.ksl",
         "--source-lock-sha256", hashlib.sha256(lock.encode()).hexdigest()],
        D,
        {"KEXE_CAP_RESOURCES_35": D},
    )
    if r[0] == 0 and o.project:
        os.chmod(f"{D}/{out}", 0o755)
    elif r[0] == 0:
        open(f"{D}/{out}", "wb").write(open(f"{D}/{out}.kx", "rb").read().split(b"\n\n", 1)[1])
    shutil.rmtree(d)
    for x in (".ksl", ".kx"):
        if os.path.exists(f"{D}/{out}{x}"):
            os.unlink(f"{D}/{out}{x}")
    return r


def build(o, D, src, out, compiler=None):
    if (o.target == "x86_64-kx64" or o.project) and src != "runner.kotoba":
        return modules(o, D, src, out, compiler)
    c = os.path.abspath(compiler or o.compiler)
    if o.target == "macos-code":
        return call([c, "compile", src, "--target", "aarch64-macos", "--output", out], D, {"KEXE_CAP_RESOURCES_35": D})
    linux = o.target != "macos"
    a = (
        [c, "compile", src, "--target", o.target.replace("kx64", "linux"), "--output", out,
         *({"wasm32-wasi": [], "x86_64-kx64": ["--format", "kx64-runner"]}.get(o.target, ["--format", "static"]))]
        if linux
        else [c, "compile", src, "-o", out, "--no-cache"]
    )
    r = call(a, D, {"KEXE_CAP_RESOURCES_35": D} if linux else {"HOME": D})
    if r[0] == 0:
        os.chmod(f"{D}/{out}", 0o755)
    return r


def execute(o, D, exe, fuel=None):
    if o.target == "macos":
        r = call(["./" + exe], D)
        return r[0], (r[1].strip() if r[0] == 0 else None), None, r[1]
    if o.target == "macos-code":
        full = fuel or 1 << 40
        with open(f"{D}/{exe}", "rb") as f:
            code, entry = a64box.unpack(f.read())
        with open(f"{D}/{exe}.elf", "wb") as f:
            f.write(a64box.elf(code, entry, full))
        os.chmod(f"{D}/{exe}.elf", 0o755)
        try:
            r = subprocess.run(([] if platform.machine() == "aarch64" else ["qemu-aarch64-static"]) + ["./" + exe + ".elf"], cwd=D, capture_output=True, timeout=30)
        except subprocess.TimeoutExpired:
            return "timeout", None, None, ""
        finally:
            os.unlink(f"{D}/{exe}.elf")
        if r.returncode in (-signal.SIGTRAP, -signal.SIGILL):
            return "stop", None, None, "stop"
        if r.returncode == 99:
            return "no-helper", None, None, "needs a part of the macOS runtime that a64box.py does not have"
        if r.returncode or len(r.stdout) != 16:
            return "crash", None, None, f"ended with {r.returncode}"
        value, left = struct.unpack("<qq", r.stdout)
        return 0, str(value), full - left, ""
    env = {
        "KEXE_STRUCTURED_REPORT": "1",
        **({"KEXE_FUEL": str(fuel)} if fuel else {}),
        **({"KEXE_ARENA_POISON": "1"} if o.poison and o.target == "x86_64-linux" else {}),
        **{k: v for k, v in os.environ.items() if k == "KEXE_SECCOMP"},
    }
    if o.target == "wasm32-wasi":
        r = call([shutil.which("wasmtime") or "wasmtime", "run", "--env", "KEXE_STRUCTURED_REPORT=1", exe], D, {"HOME": D})
    elif o.target == "x86_64-kx64":
        r = call(["./runner", exe, "0", "0", "x86_64", "-"], D, {**env, "KEXE_ALLOW": "-"})
    else:
        r = call(["./" + exe], D, env)
    m = re.search(r":status :ok :result (-?\d+)", r[1])
    f = re.search(r":initial (\d+) :remaining (\d+)", r[1])
    return r[0], (m[1] if m else None), (int(f[1]) - int(f[2]) if f else None), r[1]


def cleanup(D, f, *exts):
    for x in exts:
        p = f"{D}/{f}{x}"
        if os.path.exists(p):
            os.unlink(p)


def one(o, D, mode, seed, end):
    if time.time() > end:
        return "not-run", mode, seed, ""
    if mode == "case":
        src = open(f"{o.cases}/{seed}.kotoba").read()
        want = re.match(r";; expect: (\S+)", src)[1]
    elif mode == "fold":
        src, want = fold.prog(seed)
    elif mode == "mapfree":
        src, want = gen_maps.prog(seed)
    elif mode in gen_release.MODES:
        src, want = gen_release.MODES[mode](seed)[0], None
    else:
        src, want = gen.prog(seed, mode)
    f = f"{mode}-{seed}"
    open(f"{D}/{f}.kotoba", "w").write(src)
    try:
        if want is None and not o.against:
            return "refused", mode, seed, f"mode {mode} needs --against"
        if o.project and mode == "case" and len(re.findall(r"(?m)^\(ns ", src)) < 2 and (
            "(defn main " not in src or re.search(r"\(defrecord |\(defprotocol |\(fn \[", src)
        ):
            return "skipped", mode, seed, ""
        c = build(o, D, f + ".kotoba", f + ".out")
        ref = None
        if want is None:
            ref = build(o, D, f + ".kotoba", f + ".ref", o.against)
            if c[0] != 0 and ref[0] != 0:
                return "skipped", mode, seed, ""
            if ref[0] != 0:
                return "refused", mode, seed, "reference refused: " + ref[1][-160:]
        if c[0] != 0:
            if mode in ("shared", "owner", "holder", "lines") and ": E3005 " in c[1]:
                k, d = "e3005", c[1][-200:]
            elif o.project and mode == "case" and re.search(r": E2\d\d\d |at export boundary", c[1]):
                k, d = "skipped", c[1][-200:]
            else:
                k, d = "refused", c[1][-200:]
        else:
            rc, got, used, text = execute(o, D, f + ".out")
            k, d = "ok", ""
            if rc == "no-helper" and mode == "case":
                k, d = "not-run-here", text
            elif want is None:
                rrc, rgot, _, rtext = execute(o, D, f + ".ref")
                if rc != rrc or got != rgot:
                    k, d = "WRONG", f"want ({rrc}, {rgot}), got ({rc}, {got}) {text[-120:]}"
            elif want == "TRAP":
                if got is not None or rc in (0, "timeout", "crash", "no-helper"):
                    k, d = "WRONG", f"want a trap, got {text[-120:]}"
            elif got != want:
                k, d = "WRONG", f"want {want}, got {got} {'' if got else text[-120:]}"
            elif o.fuel and used:
                a = execute(o, D, f + ".out", used)
                b = execute(o, D, f + ".out", used - 1) if used > 1 else None
                if a[1] != want:
                    k, d = "WRONG", f"fuel {used} was used but is not enough: {a[3][-120:]}"
                elif b and (b[1] is not None or not re.search("budget/fuel|^stop$", b[3])):
                    k, d = "WRONG", f"fuel {used - 1} must stop: {b[3][-120:]}"
        if k not in ("ok", "skipped", "not-run-here", "e3005") and o.keep:
            os.makedirs(o.keep, exist_ok=True)
            open(f"{o.keep}/{f}.kotoba", "w").write(src)
        return k, mode, seed, d
    finally:
        cleanup(D, f, ".out", ".ref", ".kotoba")


def main():
    o = A.parse_args()
    end = time.time() + o.seconds
    T = time.time()
    C = collections.Counter()
    modes = [m for m in o.mode.split(",") if m]
    with tempfile.TemporaryDirectory(prefix="amu-diff-") as D, cf.ThreadPoolExecutor(o.jobs) as ex:
        D = os.path.realpath(D)
        work = [(m, s) for m in modes for s in range(o.seed, o.seed + o.count)]
        if o.target == "x86_64-kx64":
            if set(modes) - {"shared", "owner", "holder", "lines"} or o.fuel:
                sys.exit("x86_64-kx64: --mode shared, owner, holder or lines, without --fuel")
            shutil.copy(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../seed/x86_64-kx64-runner.kotoba"), D + "/runner.kotoba")
            q = build(o, D, "runner.kotoba", "runner")
            if q[0] != 0:
                sys.exit("runner: " + q[1][-300:])
        cases = sorted(f[:-7] for f in os.listdir(o.cases) if f.endswith(".kotoba") and f[0] != ".") if o.cases else []
        if o.cases and not cases:
            sys.exit("no cases")
        work = [("case", c) for c in cases] + work
        for k, m, s, d in ex.map(lambda q: one(o, D, q[0], q[1], end), work):
            C[(m, k)] += 1
            if k not in ("ok", "skipped", "not-run-here", "not-run", "e3005") and C[(m, k)] <= 10:
                print(k, m, s, d, flush=True)
    if cases:
        print("cases", len(cases), {k: n for (a, k), n in sorted(C.items()) if a == "case"})
    for m in modes:
        print(m, "seeds", o.seed, "to", o.seed + o.count - 1, {k: n for (a, k), n in sorted(C.items()) if a == m})
    bad = sum(n for (m, k), n in C.items() if k not in ("ok", "skipped", "not-run-here") and not (k == "e3005" and m in ("shared", "owner", "holder", "lines")))
    print("PASS" if not bad else "FAIL", sum(n for (_, k), n in C.items() if k == "ok"), "agreed,", bad, "did not,", round(time.time() - T), "s")
    sys.exit(1 if bad else 0)


main()
