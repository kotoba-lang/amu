#!/usr/bin/env python3
"""The host calls of amu on macOS: every number and every label is defined once, and every call has a definition.

Branches take new numbers at the same time, and git joins two definitions of one number without a conflict. This reads
source text only; it builds and runs nothing.

  python3 scripts/seed/check-host-call-numbers.py              check the files
  python3 scripts/seed/check-host-call-numbers.py --self-test  also check that each kind of mistake is found
"""
import collections, pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
HOST = "seed/macos-fs2-runtime-packager.kotoba"
NOTE = re.compile(r";; The next free host call number is (\d+)\.")
SPAWN = 9            # goes to its own code before the table
LABELS = 503         # mh-label and mh-b refuse a higher one
TOKEN = re.compile(r'\s+|;[^\n]*|"(?:\\.|[^"\\])*"|[()\[\]{}]|[^\s()\[\]{};"]+')


def read(text):
    """The forms of a source file as nested lists; a word is a string."""
    top = []
    stack = [top]
    for m in TOKEN.finditer(text):
        t = m.group()
        if t in "([{":
            stack.append([])
        elif t in ")]}":
            form = stack.pop()
            stack[-1].append(form)
        elif not (t[0] == ";" or t.isspace()):
            stack[-1].append(t)
    if len(stack) != 1:
        raise SystemExit("FAIL brackets do not match")
    return top


def number(form, env):
    if isinstance(form, str):
        return env[form] if form in env else int(form, 0) if re.fullmatch(r"-?(0x[0-9a-fA-F]+|\d+)", form) else None
    if len(form) == 3 and form[0] == "+":
        a, b = number(form[1], env), number(form[2], env)
        return None if a is None or b is None else a + b
    return None


def walk(form, env, defs, out):
    """Collect the labels and branches that one builder gets, also those of the functions it is given to."""
    if not isinstance(form, list):
        return
    head = form[0] if form and isinstance(form[0], str) else ""
    if head == "mh-label":
        out["label"].append(number(form[-1], env))
    elif head == "mh-b":
        out["branch"].append(number(form[-1], env))
    elif head in defs and head != "mh-new":
        params, body = defs[head]
        if params[:1] == ["s"]:
            args = form[len(form) - len(params) + 1:] if len(params) > 1 else []
            inner = {p: n for p, n in zip(params[1:], (number(a, env) for a in args)) if n is not None}
            for f in body:
                walk(f, inner, defs, out)
    for f in form:
        walk(f, env, defs, out)


def check(files):
    """files: name -> text. Returns the problems and a line about what is free."""
    host = files[HOST]
    defs = {}
    for f in read(host):
        if f and f[0] in ("defn", "defn-"):
            at = next(i for i, x in enumerate(f) if i > 1 and isinstance(x, list))
            defs[f[1]] = ([x for x in f[at] if not x.startswith(":")], f[at + 1:])
    helpers = {k: v for k, v in defs.items() if k not in ("mh-label", "mh-b")}
    problems = []
    free = []
    builders = 0
    for name, (_, body) in helpers.items():
        if "mh-new" not in re.findall(r"[\w-]+", str(body)):
            continue
        builders += 1
        out = {"label": [], "branch": []}
        for f in body:
            walk(f, {}, helpers, out)
        if None in out["label"] + out["branch"]:
            problems.append(f"{name}: a label is not a plain number, so it cannot be checked")
        labels = collections.Counter(n for n in out["label"] if n is not None)
        problems += [f"{name}: label {n} is defined {k} times" for n, k in sorted(labels.items()) if k > 1]
        problems += [f"{name}: label {n} is used and not defined" for n in sorted({b for b in out["branch"] if b is not None} - set(labels))]
        problems += [f"{name}: label {n} is outside 1 to {LABELS}" for n in sorted(labels) if not 1 <= n <= LABELS]
        if name == "mh-service-words":
            free = [n for n in range(1, LABELS + 1) if n not in labels]
    start = host.find("(mh-label 7) (mh-cmpi 8 9)")
    end = host.find("(mh-b 0x14000000 90)", start)
    if start < 0 or end < 0 or "mh-service-words" not in defs:
        return problems + ["the table of host calls was not found"], ""
    table = [int(n) for n in re.findall(r"\(mh-cmpi 8 (\d+)\) \(mh-b 0x54000000 \d+\)", host[start:end])]
    numbers = collections.Counter(n for n in table if n != SPAWN)
    problems += [f"host call {n} is defined {k} times" for n, k in sorted(numbers.items()) if k > 1]
    used = collections.defaultdict(set)
    for name, text in files.items():
        if name == HOST:
            continue
        stack = read(text)
        while stack:
            f = stack.pop()
            if not isinstance(f, list):
                continue
            stack += f
            if len(f) > 1 and f[0] in ("hc-call", "hc-path-call", "hc-frame"):
                op = f[1]
                branches = op[2:] if isinstance(op, list) and op[:1] == ["if"] else [op]
                for b in branches:
                    n = number(b, {})
                    if n is not None:
                        used[n].add(name)
                    elif b != "op":
                        problems.append(f"{name}: the number of a host call cannot be read: {b}")
    problems += [f"host call {n} is used in {', '.join(sorted(used[n]))} and not defined" for n in sorted(set(used) - set(numbers) - {SPAWN})]
    following = max([*numbers, SPAWN]) + 1
    note = NOTE.findall(host)
    if note != [str(following)]:
        problems.append(f"the comment above the table must say once: The next free host call number is {following}.")
    if not used or builders < 2:
        problems.append("no host calls or no builders were read")
    return problems, f"{len(numbers)} host calls, next free number {following}, free labels {', '.join(map(str, free[-12:])) or 'none'}"


def self_test(files):
    host = files[HOST]
    line = "    (mh-cmpi 8 70) (mh-b 0x54000000 410)\n"
    label = "    (mh-label 410) "
    cases = {
        "a number twice": (host.replace(line, line + "    (mh-cmpi 8 62) (mh-b 0x54000000 410)\n"), "host call 62 is defined 2 times"),
        "a label twice": (host.replace(label, label + "(mh-label 411) "), "label 411 is defined 2 times"),
        "a label without a definition": (host.replace(label, "    "), "label 410 is used and not defined"),
        "a call without a definition": (host.replace(line, ""), "host call 70 is used in seed/macos-cli.kotoba and not defined"),
        "an old comment": (NOTE.sub(";; The next free host call number is 5.", host), "the comment above the table"),
    }
    bad = []
    for name, (text, want) in cases.items():
        problems, _ = check({**files, HOST: text})
        if text == host or not any(want in p for p in problems):
            bad.append(f"self-test: {name} was not found")
    return bad, f"{len(cases)} kinds of mistakes are found"


def main():
    files = {HOST: (ROOT / HOST).read_text()}
    files |= {str(p.relative_to(ROOT)): p.read_text() for p in sorted((ROOT / "seed").glob("macos-cli*.kotoba"))}
    results = [check(files)] + ([self_test(files)] if "--self-test" in sys.argv[1:] else [])
    problems = [p for found, _ in results for p in found]
    for p in problems:
        print("FAIL", p)
    for _, said in results:
        print(said)
    if not problems:
        print("PASS_HOST_CALL_NUMBERS")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
