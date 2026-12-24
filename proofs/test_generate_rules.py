#!/usr/bin/env python3
"""Prove that the check of the generated rules works: break one thing at a time and expect a refusal.

  python3 proofs/test_generate_rules.py                 compiler code and specification changed without the other (seconds)
  python3 proofs/test_generate_rules.py --lean lean     also: a wrong rule written into both, which only Lean can refuse
  ... --record FILE                                     write what was changed and what refused it

Each change is made in a copy; the repository is not touched. Exit 0 only when every change was refused.
"""

from __future__ import annotations

import argparse
import concurrent.futures as cf
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import generate_rules as g

ROOT, SPEC, A64, X64, LOWER = g.ROOT, g.SPEC, g.A64, g.X64, g.LOWER

# One change in every generated block of the compiler: file, block, old text, new text
CODE = [
    (LOWER, "sir-i64-add-rule", "(= b (+ x y))", "(= b (- x y))"),
    (LOWER, "sir-i64-add-rule", "(= (lw-sir M (+ i 2) IF-B) t)", "(= (lw-sir M (+ i 2) IF-B) i)"),
    (A64, "tz", "(>= n 63)", "(>= n 62)"),
    (A64, "pow2", "(> k 1)", "(> k 0)"),
    (A64, "fold-arm64", "BOP-SUB (- x y)", "BOP-SUB (- y x)"),
    (A64, "fold-arm64", "(not= y 0)", "(not= x 0)"),
    (A64, "fold-arm64", "(u64-shift-right x (bit-and y 63))", "(i64-shift-right x (bit-and y 63))"),
    (A64, "immediate-kinds-1-2", "(< k 4096)", "(< k 8192)"),
    (A64, "immediate-kinds-4-6", "(> k 2)", "(> k 1)"),
    (A64, "immediate-arms-1-2", "(bit-and k 63)", "(bit-and k 31)"),
    (A64, "immediate-arms-4-6", "gn-e-lsl", "gn-e-lsr"),
    (A64, "compare-arm64", "(<= x y)", "(< x y)"),
    (A64, "unary-arm64", "(bit-xor x 1)", "(bit-or x 1)"),
    (A64, "identity-arm64", "(= bop BOP-SUB) ", ""),
    (A64, "scaled-multiply", "(gn-pow2 (t2-kval M a))", "(gn-pow2 (t2-kval M b))"),
    (A64, "scaled-shift-left", ") 0)) 2", ") -1)) 2"),
    (A64, "commutative", "(= bop BOP-ADD) ", "(= bop BOP-ADD) (= bop BOP-SUB) "),
    (A64, "scaled-shift", "(bit-and k 63)", "k"),
    (A64, "late-add-sub", "(enc-sub-i d rx ky)", "(enc-add-i d rx ky)"),
    (A64, "late-shift", "(gn-e-lsr d rx s)", "(gn-e-asr d rx s)"),
    (A64, "late-multiply", "(dec ky)", "(inc ky)"),
    (X64, "fold-x86-64", "3 (* lv rv)", "3 (+ lv rv)"),
    (X64, "fold-x86-64", " (not= op 4)", ""),
]

# A wrong rule: name, old text, new text in rules.json (the text must occur once)
RULES = [
    ("operator: subtract the other way round", '"value": "(sub x y)"', '"value": "(sub y x)"'),
    ("operator: logical shift where the arithmetic one is meant", '"value": "(sshr x (and y 63))"', '"value": "(ushr x (and y 63))"'),
    ("constant: shift count by its low 5 bits", '"value": "(shl x (and y 63))"', '"value": "(shl x (and y 31))"'),
    ("side condition: quot by zero is folded", "(all (ne y 0) (no (all (eq y -1) (eq x -9223372036854775808))))", "(no (all (eq y -1) (eq x -9223372036854775808)))"),
    ("side condition: the overflow of quot is folded", "(all (ne y 0) (no (all (eq y -1) (eq x -9223372036854775808))))", "(ne y 0)"),
    ("operator: add in the sir-i64-add rule and both tables", '"value": "(add x y)"', '"value": "(or x y)"'),
    ("operator: less-or-equal becomes less", '"when": "(le x y)"', '"when": "(lt x y)"'),
    ("operator: not sets the lowest bit", '"value": "(xor x 1)"', '"value": "(or x 1)"'),
    ("side condition: subtraction commutes", '"commutative": ["BOP-ADD", ', '"commutative": ["BOP-ADD", "BOP-SUB", '),
    ("side condition: 0 - x is x", '"constant": "left",  "when": "(eq k 0)",          "ops": ["BOP-ADD", ', '"constant": "left",  "when": "(eq k 0)",          "ops": ["BOP-ADD", "BOP-SUB", '),
    ("constant: x & 1 is x", '"identity-right-all-ones", "constant": "right", "when": "(eq k -1)"', '"identity-right-all-ones", "constant": "right", "when": "(eq k 1)"'),
    ("side condition: a shift by any even count changes nothing", '"(eq (and k 63) 0)"', '"(eq (and k 1) 0)"'),
    ("side condition: every number above 1 is a power of two", "(all (gt k 1) (eq (and k (sub k 1)) 0))", "(gt k 1)"),
    ("constant: trailing zeros stop at 40", "(ge n 63)", "(ge n 40)"),
    ("constant: 13 bits in a 12-bit field", '"(lt k 4096)"],\n     "let": [["add"', '"(lt k 8192)"],\n     "let": [["add"'),
    ("operator: the sign of a small constant", "(if (op BOP-ADD) (ge k 0) (lt k 0))", "(if (op BOP-ADD) (lt k 0) (ge k 0))"),
    ("operator: x * 2^p + x computed as x * 2^p", "(emit (add-lsl (pow2 (dec k))))", "(emit (lsl (pow2 (dec k))))"),
    ("constant: late subtraction of a negative constant", "(if (op BOP-ADD) (sub-imm (sub 0 k)) (add-imm (sub 0 k)))", "(if (op BOP-ADD) (sub-imm k) (add-imm k))"),
    ("side condition: a late constant may be negative", '"when": ["(ge k 0)", "(lt k 4096)"], "let": []', '"when": ["(lt k 4096)"], "let": []'),
    ("constant: a scaled operand is shifted by all of k", '"shift": "(if (op BOP-SHL) (and k 63) (pow2 k))"', '"shift": "(if (op BOP-SHL) k (pow2 k))"'),
]

FILES = [SPEC, g.LEAN, g.LEAN_ADD, g.COVERAGE, LOWER, A64, X64, *g.CONSTANT_FILES, "proofs/generate_rules.py"]


def copy(to: Path) -> None:
    tests = {t for c in g.json.loads((ROOT / SPEC).read_text(encoding="utf-8"))["coverage"] for t in c["tests"]}
    for f in [*FILES, *tests]:
        (to / f).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / f, to / f)


def generate(at: Path, *args: str) -> tuple[int, str]:
    r = subprocess.run([sys.executable, "-B", str(at / "proofs/generate_rules.py"), *args], capture_output=True, text=True)
    return r.returncode, (r.stdout + r.stderr).strip()


def edit(path: Path, change) -> None:
    text = path.read_text(encoding="utf-8")
    new = change(text)
    if new == text:
        raise SystemExit(f"the test changes nothing in {path.name}")
    path.write_text(new, encoding="utf-8")


def once(old: str, new: str):
    def change(text: str) -> str:
        if text.count(old) != 1:
            raise SystemExit(f"the test expects {old!r} once, found {text.count(old)}")
        return text.replace(old, new)
    return change


def in_block(name: str, old: str, new: str):
    def change(text: str) -> str:
        i, j = text.index(f";; BEGIN GENERATED {name}\n"), text.index(f";; END GENERATED {name}\n")
        if old not in text[i:j]:
            raise SystemExit(f"the test expects {old!r} in the block {name}")
        return text[:i] + text[i:j].replace(old, new, 1) + text[j:]
    return change


def only_check(case) -> tuple[str, bool, str]:
    """Change one file and run what CI runs."""
    title, path, change, expected = case
    with tempfile.TemporaryDirectory(prefix="amu-rules-") as d:
        at = Path(d)
        copy(at)
        edit(at / path, change)
        code, out = generate(at, "--check")
        return title, code == 1 and expected in out, out


def lean_errors(lean: str, at: Path) -> list[str]:
    out = []
    for f in (g.LEAN, g.LEAN_ADD):
        r = subprocess.run([lean, Path(f).name], cwd=(at / f).parent, capture_output=True, text=True)
        if r.returncode:
            out += re.findall(r"^\S+: error: .*", r.stdout + r.stderr, re.M)[:1] or [f"lean stopped with {r.returncode}"]
    return out


def with_lean(case) -> tuple[str, bool, str]:
    """Write a wrong rule into the specification, let the generator write code and Lean, and ask Lean."""
    title, old, new, lean = case
    with tempfile.TemporaryDirectory(prefix="amu-rules-") as d:
        at = Path(d)
        copy(at)
        if old:
            edit(at / SPEC, once(old, new))
            code, out = generate(at, "--check")
            if code != 1:
                return title, False, "the check did not see the changed specification"
            code, out = generate(at)
            if code:
                return title, False, f"the generator refused: {out}"
        code, out = generate(at, "--check")
        if code:
            return title, False, f"not in step after writing: {out}"
        errors = lean_errors(lean, at)
        return title, not errors if not old else any("Folding.lean" in e or "Fold.lean" in e for e in errors), "\n".join(errors) or "no error"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--lean", help="the Lean program; without it wrong rules are not tried")
    ap.add_argument("--jobs", type=int, default=min(4, os.cpu_count() or 1))
    ap.add_argument("--record")
    args = ap.parse_args()
    blocks = {(f, n) for f, n, _ in g.BLOCKS if not f.endswith(".lean")}
    if blocks != {(f, n) for f, n, _, _ in CODE}:
        raise SystemExit(f"no change is tried for {sorted(blocks - {(f, n) for f, n, _, _ in CODE})}")
    if generate(ROOT, "--check")[0]:
        raise SystemExit("the repository itself is not in step: run proofs/generate_rules.py")
    cases = [(f"compiler {f} [{n}]: {old.strip()} -> {new.strip() or 'nothing'}", f, in_block(n, old, new), f"RULES_DIFFER {f}") for f, n, old, new in CODE]
    cases += [(f"specification only: {t}", SPEC, once(old, new), "RULES_DIFFER seed/") for t, old, new in RULES]
    cases += [
        ("specification: BOP-SUB is 3", SPEC, once('"BOP-SUB": 2', '"BOP-SUB": 3'), "BOP-SUB is not 3"),
        ("compiler: BOP-SHL is 9 in seed/00-ns", g.CONSTANT_FILES[0], once("(def BOP-SHL 8)", "(def BOP-SHL 9)"), "BOP-SHL is not 8"),
        ("compiler: a mark is removed", A64, once(";; END GENERATED pow2\n", ""), "marks are not exactly"),
        ("compiler: a block is there twice", X64, lambda t: t + ";; BEGIN GENERATED fold-x86-64\n;; END GENERATED fold-x86-64\n", "marks are not exactly"),
        ("Lean: a definition is changed by hand", g.LEAN, once("then (x - y)\n  else if op == BOP_MUL then (x * y)\n  else if op == BOP_QUOT", "then (y - x)\n  else if op == BOP_MUL then (x * y)\n  else if op == BOP_QUOT"), f"RULES_DIFFER {g.LEAN}"),
        ("Lean: a theorem is renamed", g.LEAN, once("theorem identity_sound", "theorem identity_ok"), "no theorem identity_sound"),
        ("coverage.edn: changed by hand", g.COVERAGE, lambda t: t.replace("fold_sound", "fold_proved", 1), f"RULES_DIFFER {g.COVERAGE}"),
    ]
    results = []
    with cf.ThreadPoolExecutor(args.jobs) as pool:
        for title, ok, out in pool.map(only_check, cases):
            results.append((title, ok, out.split("\n")[0]))
        if args.lean:
            lean = os.path.abspath(args.lean) if os.sep in args.lean else args.lean
            wrong = [("nothing changed: Lean accepts both files", "", "", lean)] + [(f"written into both, for Lean: {t}", old, new, lean) for t, old, new in RULES]
            for title, ok, out in pool.map(with_lean, wrong):
                results.append((title, ok, out.split("\n")[0]))
    lines = [f"{'as expected' if ok else 'NOT REFUSED'} | {title} | {out}" for title, ok, out in results]
    bad = sum(not ok for _, ok, _ in results)
    lines.append(f"{'PASS' if not bad else 'FAIL'}: {len(results) - bad} of {len(results)} as expected" + ("" if args.lean else " (without Lean)"))
    print("\n".join(lines))
    if args.record:
        Path(args.record).write_text("\n".join(lines) + "\n", encoding="utf-8")
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main())
