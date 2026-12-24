#!/usr/bin/env python3
"""How a compiled program and the compiler itself start on Linux (amu#2025): with a large environment, with many arguments and
with a small or limited stack. The program must get every argument and give its result as the exit code, and a recursion that is too deep must end in one sentence.

  python3 scripts/seed/check-start-limits.py --compiler AMU --target x86_64-linux|aarch64-linux
"""
import argparse, hashlib, os, pathlib, resource, subprocess, sys, tempfile

A = argparse.ArgumentParser()
A.add_argument("--compiler", required=True)
A.add_argument("--target", required=True, choices=["x86_64-linux", "aarch64-linux"])
O = A.parse_args()
COMPILER = os.path.abspath(O.compiler)
PROGRAMS = {
    "plain": "(ns p (:export [main]))\n(defn main [] :i64 7)\n",
    "args": '(ns p (:export [main]))\n(defn- arg [i :string] :string (typed-cap-call :cli/args :string :string i))\n'
            '(defn main [] :i64 (let [w (typed-cap-call :io/write :string :string (string-concat (arg "") (string-concat " " (string-concat (arg "1") "\\n"))))] 7))\n',
    "deep": "(ns p (:export [main]))\n(defn- f [n :i64] :i64 (+ 1 (f (+ n 1))))\n(defn main [] :i64 (f 0))\n",
}
MANY = {f"V{i}": "x" * 90 for i in range(8000)}      # about 0.8 MB
ONE = {"B": "a" * 130000}
bad = []


def run(command, env, stack=None):
    def limit():
        if stack:
            resource.setrlimit(resource.RLIMIT_STACK, stack)
    r = subprocess.run([str(c) for c in command], env={"PATH": "/usr/bin", **env}, capture_output=True, text=True, timeout=120, preexec_fn=limit)
    return r.returncode, r.stdout, r.stderr


def want(name, got, ok):
    print("ok  " if ok else "FAIL", name, "" if ok else [str(x)[-300:] for x in got])
    if not ok:
        bad.append(name)


with tempfile.TemporaryDirectory(prefix="amu-start-") as D:
    D = pathlib.Path(D)

    def build(name, env, out):
        (D / f"{name}.kotoba").write_text(PROGRAMS[name])
        r = run([COMPILER, "compile", D / f"{name}.kotoba", "--target", O.target, "--output", D / out, "--format", "static"], {"KEXE_CAP_RESOURCES_35": str(D), **env})
        want(f"compile {out}", r, r[0] == 0)
        if r[0]:
            sys.exit(1)
        os.chmod(D / out, 0o755)
        return hashlib.sha256((D / out).read_bytes()).hexdigest()

    small = {n: build(n, {}, n) for n in PROGRAMS}
    for label, env in (("many variables", MANY), ("one large variable", ONE)):
        want(f"the compiler with {label} writes the same file", (), build("plain", env, "plain-" + label.split()[0]) == small["plain"])
    allow = {"KEXE_ALLOW": "37,38"}
    empty = run([D / "args", "a"], allow)
    want("arguments", empty, empty[0] == 7 and empty[1].startswith("1 "))
    for label, env in (("no variables", {}), ("many variables", MANY), ("one large variable", ONE)):
        for name, args, count in (("two arguments", ["a", "b"], 2), ("one long argument", ["a", "c" * 120000], 2), ("5,000 arguments", ["a", "b"] + ["z"] * 4998, 5000)):
            for stack in ({}, {"KEXE_STACK_BYTES": "65536"}):
                r = run([D / "args", *args], {**allow, **env, **stack})
                want(f"{label}, {name}{', small stack' if stack else ''}", r, r[0] == 7 and r[1].startswith(f"{count} {args[1][:100]}"))
        r = run([D / "deep"], env)
        want(f"{label}, recursion too deep", r, r[0] == 120 and r[2].endswith("program stopped: recursion too deep\n"))
    for size in (8 << 20, 64 << 20):
        r = run([D / "args", "a", "b"], {**allow, **MANY}, (size, size))
        want(f"many variables, the system allows a stack of {size >> 20} MB", r, r[0] == 7 and r[1].startswith("2 b"))
print("FAIL" if bad else "PASS_START_LIMITS", O.target)
sys.exit(1 if bad else 0)
