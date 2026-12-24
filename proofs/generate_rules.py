#!/usr/bin/env python3
"""Write the compiler code of the proved rules from one file, and the Lean definitions from that compiler code.

Source:  proofs/constant-folding/rules.json
Targets: the blocks between ";; BEGIN GENERATED <name>" and ";; END GENERATED <name>" in seed/30, 41 and 70,
         the blocks between "-- BEGIN GENERATED <name>" and "-- END GENERATED <name>" in the two Lean files,
         and proofs/constant-folding/coverage.edn.

  python3 proofs/generate_rules.py            write all targets
  python3 proofs/generate_rules.py --check    write nothing; exit 1 when a target differs
  python3 proofs/generate_rules.py --print-tag   the tag of the sir-i64-add rule

  rules.json --(k_* functions)--> Kotoba text in the compiler --(class Lean)--> Lean definitions --> theorems

The shape of a rule is written once, in the k_* functions. The Lean definitions are a translation of the finished Kotoba
text, operator by operator, so a wrong operand, order or missing test reaches the theorems. What the proofs assume is the
table OPERATORS (that `bit-and` in Kotoba is `&&&` in Lean, and so on) and the frames in l_rules (what stands around a
block that is only a part of a function; --check compares the lines next to it).
"""

from __future__ import annotations

import argparse
import hashlib
import itertools
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = "proofs/constant-folding/rules.json"
LEAN = "proofs/constant-folding/ConstantFolding.lean"
LEAN_ADD = "proofs/sir-i64-add/Fold.lean"
COVERAGE = "proofs/constant-folding/coverage.edn"
LOWER, A64, X64 = "seed/30-lower.kotoba", "seed/41-a64gen.kotoba", "seed/70-x86_64-linux.kotoba"
CONSTANT_FILES = ["seed/00-ns.kotoba", "seed/00-ns-static.kotoba"]


class SpecError(Exception):
    pass


# ---- expressions ------------------------------------------------------------------------------------------------------
def parse(text: str):
    tokens = re.findall(r"[()]|[^\s()]+", text)
    pos = 0

    def one():
        nonlocal pos
        if pos >= len(tokens):
            raise SpecError(f"unfinished expression: {text}")
        tok = tokens[pos]
        pos += 1
        if tok == ")":
            raise SpecError(f"unexpected ')': {text}")
        if tok != "(":
            return tok
        items = []
        while pos < len(tokens) and tokens[pos] != ")":
            items.append(one())
        if pos >= len(tokens) or not items:
            raise SpecError(f"unfinished expression: {text}")
        pos += 1
        return items

    tree = one()
    if pos != len(tokens):
        raise SpecError(f"text after the expression: {text}")
    return tree


def is_int(tok) -> bool:
    return isinstance(tok, str) and re.fullmatch(r"-?\d+|0x[0-9a-f]+", tok) is not None


KOTOBA = {  # operator in rules.json: (number of operands, text)
    "add": (2, "(+ {0} {1})"), "sub": (2, "(- {0} {1})"), "mul": (2, "(* {0} {1})"), "quot": (2, "(quot {0} {1})"),
    "and": (2, "(bit-and {0} {1})"), "or": (2, "(bit-or {0} {1})"), "xor": (2, "(bit-xor {0} {1})"),
    "shl": (2, "(i64-shift-left {0} {1})"), "ushr": (2, "(u64-shift-right {0} {1})"),
    "sshr": (2, "(i64-shift-right {0} {1})"), "bitnot": (1, "(bit-not {0})"),
    "inc": (1, "(inc {0})"), "dec": (1, "(dec {0})"),
    "eq": (2, "(= {0} {1})"), "ne": (2, "(not= {0} {1})"), "lt": (2, "(< {0} {1})"), "gt": (2, "(> {0} {1})"),
    "le": (2, "(<= {0} {1})"), "ge": (2, "(>= {0} {1})"), "no": (1, "(not {0})"),
    "tz": (2, "(gn-tz {0} {1})"), "pow2": (1, "(gn-pow2 {0})"),
}
# ARM64 instruction words; {d} result register, {r} operand register
INSTRUCTIONS = {
    "add-imm": "(enc-add-i {d} {r} {0})", "sub-imm": "(enc-sub-i {d} {r} {0})", "lsl": "(gn-e-lsl {d} {r} {0})",
    "lsr": "(gn-e-lsr {d} {r} {0})", "asr": "(gn-e-asr {d} {r} {0})", "add-lsl": "(gn-e-addsl {d} {r} {r} {0})",
}


def arity(head: str, args: list, n: int) -> None:
    if len(args) != n:
        raise SpecError(f"{head} takes {n} operands, not {len(args)}")


def branches(args: list) -> tuple[list, object]:
    if len(args) < 4 or len(args) % 2 or args[-2] != "else":
        raise SpecError("cond needs pairs and a final else")
    return [(args[i], args[i + 1]) for i in range(0, len(args) - 2, 2)], args[-1]


class Kotoba:
    """Compiler code. names: spec variable -> source text; op: text of the operation code; ops: its spelling."""

    def __init__(self, names: dict, op: str = "bop", ops=lambda o: o, state: str = "M", d: str = "d", r: str = "x"):
        self.names, self.op, self.ops, self.state, self.d, self.r = names, op, ops, state, d, r

    def __call__(self, e) -> str:
        if isinstance(e, str) and not is_int(e):
            if e not in self.names:
                raise SpecError(f"unknown name {e}")
            return self.names[e]
        if is_int(e):
            return e
        head, args = e[0], e[1:]
        if head in ("all", "any"):
            return f"({'and' if head == 'all' else 'or'} {' '.join(map(self, args))})"
        if head == "op":
            return f"(= {self.op} {self.ops(args[0])})"
        if head == "if":
            arity(head, args, 3)
            return f"(if {' '.join(map(self, args))})"
        if head == "cond":
            pairs, last = branches(args)
            return "(cond " + " ".join(f"{self(c)} {self(v)}" for c, v in pairs) + f" :else {self(last)})"
        if head == "copy":
            return f"(gn-mov {self.state} {self.d} {self.r})"
        if head == "emit":
            return f"(gn-emit {self.state} {self(args[0])})"
        if head in INSTRUCTIONS:
            arity(head, args, 1)
            return INSTRUCTIONS[head].format(self(args[0]), d=self.d, r=self.r)
        if head not in KOTOBA:
            raise SpecError(f"unknown operator {head}")
        n, text = KOTOBA[head]
        arity(head, args, n)
        return text.format(*map(self, args))

    def any_op(self, ops: list) -> str:
        tests = [f"(= {self.op} {self.ops(o)})" for o in ops]
        return tests[0] if len(tests) == 1 else f"(or {' '.join(tests)})"


# ---- compiler code ----------------------------------------------------------------------------------------------------
def numbered(spec: dict):
    return lambda name: str(spec["constants"][name])


def k_fold_arm64(spec):
    k = Kotoba({"x": "x", "y": "y"})
    out = ["(defn- gn-foldable [bop :i64 x :i64 y :i64] :bool",
           "  (cond (gn-fl-bop? bop) false   ; FLOAT: never folded"]
    out += [f"        (= bop {r['op']}) {k(parse(r['when']))}" for r in spec["fold"] if "when" in r]
    out += ["        :else true))", "(defn- gn-fold [bop :i64 x :i64 y :i64] :i64", "  (case bop"]
    out += [f"    {r['op']} {k(parse(r['value']))}" for r in spec["fold"]]
    return out + ["    0))"]


def x64_rules(spec) -> list:
    """The x86-64 stage folds every operation that cannot stop the program."""
    return [r for r in spec["fold"] if "when" not in r]


def k_fold_x64(spec):
    num = numbered(spec)
    k = Kotoba({"x": "lv", "y": "rv"}, op="op", ops=num)
    never = " ".join(f"(not= op {num(r['op'])})" for r in spec["fold"] if "when" in r)
    rules = x64_rules(spec)
    out = [f"    (if (and (= lk 1) (= rk 1) {never})", "      (let [v (case op"]
    out += [f"                {num(r['op'])} {k(parse(r['value']))}" for r in rules[:-1]]
    return out + [f"                {k(parse(rules[-1]['value']))})"]


def k_compare(spec):
    k = Kotoba({"x": "x", "y": "y"})
    rules = spec["compare"]
    out = [f"                            (= a {r['cc']}) {k(parse(r['when']))}" for r in rules[:-1]]
    return out + [f"                            :else {k(parse(rules[-1]['when']))}) 1 0)"]


def k_compare_old(spec):
    k = Kotoba({"x": "x", "y": "y"})
    rows = [f"    {r['cc']} (if {k(parse(r['when']))} 1 0)" for r in spec["compare"] if r["cc"].startswith("CC-")]
    return ["(defn- gn-cmp-fold [cc :i64 x :i64 y :i64] :i64", "  (case cc", *rows, "    0))"]


def k_unary_old(spec):
    k = Kotoba({"x": "v"}, op="uop")
    first, last = spec["unary"]
    return [f"            (if {k.any_op([first['op']])} {k(parse(first['value']))} {k(parse(last['value']))}))"]


def k_unary(spec):
    k = Kotoba({"x": "x"})
    first, last = spec["unary"]
    return [f"          (= a {first['op']}) {k(parse(first['value']))}", f"          :else {k(parse(last['value']))})))"]


def k_commutative(spec):
    return [f"(defn- t2-comm? [bop :i64] :bool {Kotoba({}).any_op(spec['commutative'])})"]


def k_identity(spec):
    out = []
    for r in spec["identity"]:
        known, value, result = ("yc", "ky", "x") if r["constant"] == "right" else ("xc", "kx", "y")
        k = Kotoba({"k": value})
        out.append(f"            (and {known} {k(parse(r['when']))} {k.any_op(r['ops'])}) {result}")
    return out


def k_tz(spec):
    k, tz = Kotoba({"k": "k", "n": "n"}), spec["power-of-two"]["tz"]
    return [f"(defn- gn-tz [k :i64 n :i64] :i64 (if {k(parse(tz['stop']))} n (gn-tz {k(parse(tz['k']))} {k(parse(tz['n']))})))"]


def k_pow2(spec):
    return ["(defn- gn-pow2 [k :i64] :i64", f"  {Kotoba({'k': 'k'})(parse(spec['power-of-two']['pow2']))})"]


def conj(tests: list) -> str:
    return tests[0] if len(tests) == 1 else f"(and {' '.join(tests)})"


def bindings(k: Kotoba, rule: dict) -> tuple[Kotoba, str]:
    names, text = dict(k.names), []
    for name, value in rule["let"]:
        inner = Kotoba(names, k.op, k.ops, k.state, k.d, k.r)
        text.append(f"{name} {inner(parse(value))}")
        names[name] = name
    return Kotoba(names, k.op, k.ops, k.state, k.d, k.r), " ".join(text)


def k_kinds(kinds):
    def render(spec):
        k = Kotoba({"k": "k"})
        return [f"        {conj([k.any_op(r['ops'])] + [k(parse(w)) for w in r['when']])} {r['kind']}"
                for r in spec["immediate"] if r["kind"] in kinds]
    return render


def k_arms(kinds):
    def render(spec):
        out = []
        for r in spec["immediate"]:
            if r["kind"] in kinds:
                k, lets = bindings(Kotoba({"k": "k"}), r)
                code = k(parse(r["code"]))
                out.append(f"    {r['kind']} " + (f"(let [{lets}] {code})" if lets else code))
        return out
    return render


def k_late(*ids):
    def render(spec):
        return [line for r in spec["late-immediate"] if r["id"] in ids for line in late_arm(r)]
    return render


OPERAND_REGISTER = "base (vector-at M t2-cell) rreg (vector-at M (+ base t2-a-v (* x t2-vw) t2-f-reg))"   # -1: in memory


def late_arm(r):
    k = Kotoba({"k": "ky"}, state="M1", r="rx")
    when = " ".join(["yc", k.any_op(r["ops"])] + [k(parse(w)) for w in r["when"]] + ["(not xc)"])
    inner, lets = bindings(k, r)
    code = f"(let [M1 (t2-src M x 16) rx (t2-last M1){' ' + lets if lets else ''}] {inner(parse(r['code']))})"
    if r.get("fast"):  # most operands are in a register already; then nothing is loaded (compile time)
        quick = Kotoba({"k": "ky"}, r="rreg")(parse(r["code"]))
        return [f"          (and {when})", f"          (let [{OPERAND_REGISTER}]", f"            (if (>= rreg 0) {quick}", f"              {code}))"]
    return [f"          (and {when})", f"          {code}"]


def multiplications(spec) -> list:
    return [r for r in spec["immediate"] if r["ops"] == ["BOP-MUL"]]


def k_late_mul(spec):
    k = Kotoba({"k": "ky"})
    forms = " ".join(conj([k(parse(w)) for w in r["when"]]) for r in multiplications(spec))
    return [f"               (or (and (= bop BOP-MUL) (or {forms}))"]


def k_scaled(op):
    def render(spec):
        when, out = spec["scaled-operand"]["when"][op], []
        for constant, other in (("b", "a"), ("a", "b")) if op in spec["commutative"] else (("b", "a"),):
            k = Kotoba({"k": f"(t2-kval M {constant})"})
            known = [f"(not (t2-isconst? M {v}))" if v == other else f"(t2-isconst? M {v})" for v in ("a", "b")]
            out.append(f"            (and (= bop {op}) {' '.join(known)} {k(parse(when))}) 2")
        return out
    return render


def k_scaled_shift(spec):
    return [f"            sh {Kotoba({'k': 'k'})(parse(spec['scaled-operand']['shift']))}"]


# ---- the sir-i64-add window (KOTOBA-964) ------------------------------------------------------------------------------
def window(spec: dict) -> tuple[dict, int, dict]:
    w = spec["windows"][0]
    fold = next(r for r in spec["fold"] if r["id"] == w["fold"])
    keys = ("schema", "ruleId", "ruleVersion", "receiptSchema", "wordBits", "maxTemp", "sliceLength", "opcodes", "ssaIds", "rawFields")
    canonical = json.dumps({key: w[key] for key in keys}, sort_keys=True, separators=(",", ":")).encode()
    # 63 bits, so that the tag reads the same as a signed i64 in Kotoba and as a BitVec 64 in Lean
    return w, int.from_bytes(hashlib.sha256(canonical).digest()[:8], "big") & 0x7FFFFFFFFFFFFFFF, fold


def k_window(spec):
    w, tag, fold = window(spec)
    op, total = w["opcodes"], Kotoba({"x": "x", "y": "y"})(parse(fold["value"]))
    return f""";; Source: {SPEC} "windows"; written by proofs/generate_rules.py.
(def lw-sfa-rule-ver {w['ruleVersion']})
(def lw-sfa-spec-tag 0x{tag:016x})
(def lw-sfa-max-temp {w['maxTemp']})
(def lw-sfa-op-const {op['OP_CONST']})
(def lw-sfa-op-bin {op['OP_BIN']})
(def lw-sfa-bop-add {op['BOP_ADD']})
(def lw-sfa-op-fuel {op['OP_FUEL']})
(def lw-sfa-op-trap {op['OP_TRAP']})
;; Exact native counterpart of SirI64Add.rawBeforeOk over SIR[i..i+2] in M.
(defn- lw-sfa-before-ok? [M :vector-i64 i :i64 lim :i64] :bool
  (if (> (+ i {w['sliceLength']}) lim) false
    (let [t (lw-sir M i IF-A)]
      (and (= (lw-sir M i IF-OP) lw-sfa-op-const)
           (= (lw-sir M i IF-C) 0)
           (>= t 0) (< t lw-sfa-max-temp)
           (= (lw-sir M (+ i 1) IF-OP) lw-sfa-op-const)
           (= (lw-sir M (+ i 1) IF-A) (+ t 1))
           (= (lw-sir M (+ i 1) IF-C) 0)
           (= (lw-sir M (+ i 2) IF-OP) lw-sfa-op-bin)
           (= (lw-sir M (+ i 2) IF-A) lw-sfa-bop-add)
           (= (lw-sir M (+ i 2) IF-B) t)
           (= (lw-sir M (+ i 2) IF-C) 0)))))
;; Exact native counterpart of SirI64Add.rawAfterOk on proposed values before writing to M.
(defn- lw-sfa-after-dead-ok? [t :i64 x :i64 y :i64 alen :i64 op :i64 a :i64 b :i64 c :i64] :bool
  (and (= alen 1) (= op lw-sfa-op-const) (= a t) (= b {total}) (= c 0)))
(defn- lw-sfa-after-live0-ok? [t :i64 y :i64 alen :i64 op :i64 a :i64 b :i64 c :i64] :bool
  (and (= alen 2) (= op lw-sfa-op-const) (= a (+ t 1)) (= b y) (= c 0)))
(defn- lw-sfa-after-live1-ok? [t :i64 x :i64 y :i64 op :i64 a :i64 b :i64 c :i64] :bool
  (and (= op lw-sfa-op-const) (= a t) (= b {total}) (= c 0)))
;; Exact native counterpart of SirI64Add.rawAfterOk over M[j..j+alen-1].
(defn- lw-sfa-after-ok-at? [M :vector-i64 j :i64 rhs-live :i64 t :i64 x :i64 y :i64 alen :i64] :bool
  (if (= rhs-live 1)
    (and (lw-sfa-after-live0-ok? t y alen
           (lw-sir M j IF-OP) (lw-sir M j IF-A) (lw-sir M j IF-B) (lw-sir M j IF-C))
         (lw-sfa-after-live1-ok? t x y
           (lw-sir M (+ j 1) IF-OP) (lw-sir M (+ j 1) IF-A) (lw-sir M (+ j 1) IF-B) (lw-sir M (+ j 1) IF-C)))
    (and (= rhs-live 0)
         (lw-sfa-after-dead-ok? t x y alen
           (lw-sir M j IF-OP) (lw-sir M j IF-A) (lw-sir M j IF-B) (lw-sir M j IF-C)))))
;; Exact native counterpart of SirI64Add.rawAccepts when before is at bi and after is at aj.
(defn- lw-sfa-accepts-at? [M :vector-i64 bi :i64 lim :i64 aj :i64 rhs-live :i64 alen :i64] :bool
  (and (lw-sfa-before-ok? M bi lim)
       (lw-sfa-after-ok-at? M aj rhs-live (lw-sir M bi IF-A) (lw-sir M bi IF-B) (lw-sir M (+ bi 1) IF-B) alen)))""".split("\n")


# ---- Lean definitions, translated from the compiler code --------------------------------------------------------------
OPERATORS = {  # Kotoba: (type of the operands, type of the result, Lean)
    "+": ("Word", "Word", "({0} + {1})"), "-": ("Word", "Word", "({0} - {1})"), "*": ("Word", "Word", "({0} * {1})"),
    "quot": ("Word", "Word", "(BitVec.sdiv {0} {1})"),   # without the stop; foldable_never_hides_a_stop is about that
    "bit-and": ("Word", "Word", "({0} &&& {1})"), "bit-or": ("Word", "Word", "({0} ||| {1})"),
    "bit-xor": ("Word", "Word", "({0} ^^^ {1})"), "bit-not": ("Word", "Word", "(~~~{0})"),
    "i64-shift-left": ("Word", "Word", "({0} <<< {1})"), "u64-shift-right": ("Word", "Word", "({0} >>> {1})"),
    "i64-shift-right": ("Word", "Word", "(BitVec.sshiftRight' {0} {1})"),
    "inc": ("Word", "Word", "({0} + 1#64)"), "dec": ("Word", "Word", "({0} - 1#64)"),
    "=": ("Word", "Bool", "({0} == {1})"), "not=": ("Word", "Bool", "({0} != {1})"),
    "<": ("Word", "Bool", "(BitVec.slt {0} {1})"), ">": ("Word", "Bool", "(BitVec.slt {1} {0})"),
    "<=": ("Word", "Bool", "(BitVec.sle {0} {1})"), ">=": ("Word", "Bool", "(BitVec.sle {1} {0})"),
    "not": ("Bool", "Bool", "(!{0})"),
}
# The operands an instruction must have, and its name in Lean. d: result register, r: operand register
MACHINE = {"enc-add-i": ("d r", "addImm"), "enc-sub-i": ("d r", "subImm"), "gn-e-lsl": ("d r", "lsl"), "gn-e-lsr": ("d r", "lsr"),
           "gn-e-asr": ("d r", "asr"), "gn-e-addsl": ("d r r", "addLsl")}
FIELDS = {"IF-OP": "op", "IF-A": "a", "IF-B": "b", "IF-C": "c"}


def read(code: str) -> list:
    """Compiler text to nested lists. Vectors become lists that begin with "["."""
    code = re.sub(r";[^\n]*", "", code).replace("[", " ( [ ").replace("]", " ) ")
    return parse(f"(top {code})")[1:]


def pairs_of(items: list) -> list:
    if len(items) % 2:
        raise SpecError(f"a pair is not complete: {items}")
    return list(zip(items[::2], items[1::2]))


class Lean:
    """One piece of compiler code in Lean. names: Kotoba name or call -> (Lean, type); d, r, state: the registers and the
    compiler state that instructions must use; leaf: what a result outside those names becomes."""

    def __init__(self, names: dict, known: dict | None = None, d: str = "d", r: str = "x", state: str = "M"):
        self.names, self.known = dict(names), known or {}
        self.d, self.r, self.state = d, r, state

    def typed(self, e, want: str) -> str:
        text, kind = self(e)
        if kind != want:
            raise SpecError(f"{e} is a {kind}, not a {want}")
        return text

    def __call__(self, e) -> tuple[str, str]:
        key = e if isinstance(e, str) else show(e)
        if key in self.names:
            return self.names[key]
        if key in ("true", "false"):
            return key, "Bool"
        if is_int(e):
            return (f"(BitVec.ofInt 64 ({e}))" if e.startswith("-") else f"{e}#64"), "Word"
        if isinstance(e, str):
            if re.fullmatch(r"(BOP|CC|UOP)-[A-Z]+|t2-cc-ne", e):
                return e.replace("-", "_"), "Word"
            raise SpecError(f"no meaning in Lean for the name {e}")
        head, args = e[0], e[1:]
        if head in ("and", "or"):
            return "(" + (" && " if head == "and" else " || ").join(self.typed(a, "Bool") for a in args) + ")", "Bool"
        if head == "if":
            arity(head, args, 3)
            if show(args[0]) == "(>= rreg 0)" and self.r == "rreg":
                quick, loaded = self.typed(args[1], "Instr"), Lean(self.names, self.known, self.d, None, self.state).typed(args[2], "Instr")
                return f"(if inRegister then {quick}\n    else {loaded})", "Instr"
            return self.choose([(self.typed(args[0], "Bool"), args[1])], args[2])
        if head == "cond":
            pairs, last = branches([a if a != ":else" else "else" for a in args])
            return self.choose([(self.typed(c, "Bool"), v) for c, v in pairs], last)
        if head == "case":
            on = self.typed(args[0], "Word")
            return self.choose([(f"{on} == {self.typed(c, 'Word')}", v) for c, v in pairs_of(args[1:-1])], args[-1])
        if head == "let":
            return self.let(args)
        if head == "gn-emit" and len(args) == 2 and args[0] == self.state:
            return self.typed(args[1], "Instr"), "Instr"
        if head == "gn-mov" and args == [self.state, self.d, self.r]:
            return "Instr.copy", "Instr"
        if head in MACHINE:
            registers, name = MACHINE[head]
            if args[:-1] != [{"d": self.d, "r": self.r}[x] for x in registers.split()]:
                raise SpecError(f"wrong registers: {key}")
            return f"(Instr.{name} {self.typed(args[-1], 'Word')})", "Instr"
        if head == "lw-sir" and args[0] == self.state and args[-1] in FIELDS and len(args) == 3:
            return f"(sir {self.typed(args[1], 'Word')}).{FIELDS[args[2]]}", "Word"
        if head in self.known:
            name, params, kind = self.known[head]
            arity(head, args, len(params))
            given = [("sir" if a == self.state else None) if p == "sir" else self.typed(a, p) for a, p in zip(args, params)]
            if None in given:
                raise SpecError(f"wrong state: {key}")
            return f"({' '.join([name, *given])})", kind
        if head in OPERATORS:
            want, kind, text = OPERATORS[head]
            arity(head, args, len(set(re.findall(r"\{\d\}", text))))
            return text.format(*(self.typed(a, want) for a in args)), kind
        raise SpecError(f"no meaning in Lean for {key}")

    def choose(self, rows: list, last) -> tuple[str, str]:
        done = [(c, *self(v)) for c, v in rows]
        end, kind = self(last)
        if {k for _, _, k in done} != {kind}:
            raise SpecError(f"the results are not of one type: {last}")
        return "(" + "\n    ".join(f"if {c} then {v} else" for c, v, _ in done) + f" {end})", kind

    def let(self, args: list) -> tuple[str, str]:
        arity("let", args, 2)
        if args[0][0] != "[":
            raise SpecError("let without a vector")
        inner, text = Lean(self.names, self.known, self.d, self.r, self.state), []
        if "rreg" in args[0]:  # the register of the operand x, if it has one. Not OPERAND_REGISTER: a mistake there must show here
            if show(args[0]) != "([ base (vector-at M t2-cell) rreg (vector-at M (+ base t2-a-v (* x t2-vw) t2-f-reg)))":
                raise SpecError(f"rreg is not the register of the operand x: {show(args[0])}")
            inner.r = "rreg"
            return inner(args[1])
        for name, value in pairs_of(args[0][1:]):
            if show([name, value]) == "(M1 (t2-src M x 16))":      # load the operand x, into register 16 if it is not in one
                inner.state = "M1"
            elif show([name, value]) == "(rx (t2-last M1))" and inner.state == "M1":
                inner.r = "rx"
            else:
                v, kind = inner(value)
                text.append(f"let {name} : {kind} := {v}; ")
                inner.names[name] = (name, kind)
        body, kind = inner(args[1])
        return (f"({''.join(text)}{body})" if text else body), kind


def show(e) -> str:
    return e if isinstance(e, str) else "(" + " ".join(map(show, e)) + ")"


def words(names: str) -> dict:
    return {n: (n, "Word") for n in names.split()}


def lean_name(name: str) -> str:
    return name.replace("?", "").replace("-", "_")


def l_defn(form: list, lean: Lean, name: str, extra: str = "", rename: dict | None = None) -> str:
    """(defn- f [a :i64 ..] :type body) as a Lean definition; it may use the ones that `lean` knows."""
    word, kotoba, params, result, *body = form
    if word not in ("defn-", "defn") or params[0] != "[" or len(body) != 1:
        raise SpecError(f"not a plain function: {show(form)[:60]}")
    kinds, inner, text = {":i64": "Word", ":bool": "Bool", ":vector-i64": "sir"}, Lean(lean.names, lean.known), []
    for p, t in pairs_of(params[1:]):
        if kinds[t] == "sir":
            if p != "M":
                raise SpecError(f"unknown vector {p}")
            text.append(("sir", "Word → RawInstr"))
        else:
            q = (rename or {}).get(p, lean_name(p))
            inner.names[p] = (q, kinds[t])
            text.append((q, kinds[t]))
    value = inner.typed(body[0], kinds[result])
    lean.known[kotoba] = (name, [kinds[t] for _, t in pairs_of(params[1:])], kinds[result])
    groups = "".join(f"({' '.join(n for n, _ in g)} : {kind}) " for kind, g in itertools.groupby(text, key=lambda p: p[1]))
    return f"def {name} {extra}{groups}: {kinds[result]} :=\n  {value}"


def block(texts: dict, name: str) -> str:
    path = next(f for f, n, _ in BLOCKS if n == name and not f.endswith(".lean"))
    begin, end = f";; BEGIN GENERATED {name}\n", f";; END GENERATED {name}\n"
    return texts[path][texts[path].index(begin) + len(begin):texts[path].index(end)]


def piece(texts: dict, before: str, names: str, after: str):
    """Blocks that are a part of a function, completed so that they can be read. FRAMES has the real neighbours."""
    forms = read(before + "\n".join(block(texts, n) for n in names.split()) + after)
    if len(forms) != 1:
        raise SpecError(f"{names} is not one expression")
    return forms[0]


# The compiler lines directly before and after each block that is a part of a function. l_rules completes the block in
# the same way, so a change here must be looked at.
FRAMES = {
    "immediate-kinds-1-2": ("(cond", "(and (>= (gn-logic-base bop) 0) (> (gn-run-len k) 0)) 3"),
    "immediate-kinds-4-6": (";; kind 6: k = 2^p + 1, 1 <= p <= 62.", "(and (= bop BOP-QUOT) (not= k 0) (not= k -1)) 5"),
    "immediate-arms-1-2": ("(case (gn-imm-kind bop k)", "3 (let [tz (gn-tz k 0)"),
    "immediate-arms-4-6": ("(gn-emit M (gn-e-bf (gn-logic-base bop) d x (bit-and (- 64 tz) 63) (dec n))))", ";; Positive power-of-two division truncates toward zero. Bias negative"),
    "compare-arm64": ("(= op t2-cmp) (if (cond", ";; BEGIN GENERATED unary-arm64"),
    "unary-arm64": (";; END GENERATED compare-arm64", ";; x + 0, x - 0, x | 0, x ^ 0, x << 0 (count mod 64), x * 1, x & -1, x / 1: the operand x (0 when no identity applies)"),
    "unary-old-arm64": ("(gn-isk M t gn-k-const) (gn-def M t gn-k-const", ":else (let [s (gn-co M i t)"),
    "identity-arm64": ("(cond", ":else 0))))"),
    "scaled-multiply": ("(cond (and (= bop BOP-MUL) (not (t2-isconst? M a)) (not (t2-isconst? M b))) 1", ";; A SUB of a product by a non-power-of-two constant can use MSub."),
    "scaled-shift-left": ("(> (t2-kval M a) 1) (= (gn-pow2 (t2-kval M a)) 0)) 3", ":else 0))))"),
    "scaled-shift": ("k (if (t2-isconst? M a) (t2-kval M a) (t2-kval M b))", "sr (t2-spilled? M r)"),
    "late-add-sub": (";; (the register operand x through t2-src into x16 when spilled; gn-bin-imm's own scratch is x17)", "(and yc (or (= bop BOP-AND) (= bop BOP-OR) (= bop BOP-XOR)) (not xc)"),
    "late-shift": ("(let [M1 (t2-src M x 16) rx (t2-last M1)] (gn-emit M1 (t2-limm bop d rx ky)))", ";; positive constant division consumes the reciprocal hoisted before the loop"),
    "late-multiply": ("(and yc (not xc)", "(and (= bop BOP-QUOT) (not= ky 0) (not= ky -1))))"),
    "fold-x86-64": ("(let [lk (xg-tkind S t) lv (xg-tval S t) rk (xg-tkind S (inc t)) rv (xg-tval S (inc t))]", "z0 (xg-clear-t S (inc t)) z1 (xg-set-t S t 1 v)] M)"),
}


def check_frames(texts: dict) -> None:
    for path, name, _ in BLOCKS:
        if path.endswith(".lean"):
            continue
        whole = all(isinstance(f, list) and f[0] in ("def", "defn-") for f in try_read(block(texts, name)))
        if whole == (name in FRAMES):
            raise SpecError(f"{name}: a block that is a part of a function needs a frame, other blocks have none")
        if name in FRAMES:
            before, after = texts[path].split(f";; BEGIN GENERATED {name}\n")[0], texts[path].split(f";; END GENERATED {name}\n")[1]
            found = (before.rstrip("\n").split("\n")[-1].strip(), after.split("\n")[0].strip())
            for got, want in zip(found, FRAMES[name]):
                if got != want:
                    raise SpecError(f"{path}: the code next to the block {name} is now: {got}")


def try_read(code: str) -> list:
    try:
        return read(code)
    except SpecError:
        return [""]


def l_window(spec, texts):
    lean = Lean({})
    out = []
    for form in read(block(texts, "sir-i64-add-rule")):
        name = lean_name(form[1])
        if form[0] == "def":
            lean.names[form[1]] = (name, "Word")
            out.append(f"def {name} : Word := {lean.typed(form[2], 'Word') if is_int(form[2]) else form[2]}")
        else:
            out += ["", f"/-- `{form[1]}` -/", l_defn(form, lean, name)]
    return "\n".join(out).split("\n")


def l_rules(spec, texts):
    out = [f"abbrev {lean_name(n)} : Word := {v}#64" for n, v in spec["constants"].items() if not n.startswith("OP-")]

    def add(note: str, text: str) -> None:
        out.extend(["", f"/-- {note} -/", *text.split("\n")])

    lean, op = Lean({"(gn-fl-bop? bop)": ("isFloat", "Bool")}), {"bop": "op"}
    foldable, fold = read(block(texts, "fold-arm64"))
    add("`gn-foldable`, seed/41. `isFloat` is the answer of `gn-fl-bop?`.", l_defn(foldable, lean, "foldable", "(isFloat : Bool) ", op))
    add("`gn-fold`, seed/41.", l_defn(fold, lean, "fold", "", op))

    e = piece(texts, "", "fold-x86-64", "] v) none)")
    names = words("lk rk op lv rv")
    add("`xg-bin-opt`, seed/70: the value when both operands are constants (kind 1).",
        f"def x64Fold (lk rk op lv rv : Word) : Option Word :=\n  if {Lean(names).typed(e[1], 'Bool')} then some {Lean(names).typed(e[2], 'Word')} else {e[3]}")
    e = piece(texts, "((if (cond", "compare-arm64", ")")[0]
    add("The compare part of `t2-foldk`, seed/41.", f"def compareFold (cc x y : Word) : Word :=\n  {Lean({**words('x y'), 'a': ('cc', 'Word')}).typed(e, 'Word')}")
    add("`gn-cmp-fold`, seed/41.", l_defn(read(block(texts, "compare-old-arm64"))[0], lean, "compareFoldOld"))
    e = piece(texts, "(((cond", "unary-arm64", "")[0][0]
    add("The one-operand part of `t2-foldk`, seed/41.", f"def unaryFold (op x : Word) : Word :=\n  {Lean({**words('x'), 'a': ('op', 'Word')}).typed(e, 'Word')}")
    e = piece(texts, "(", "unary-old-arm64", "")[0]
    add("The constant part of `gn-op-un`, seed/41.", f"def unaryFoldOld (op x : Word) : Word :=\n  {Lean({'uop': ('op', 'Word'), 'v': ('x', 'Word')}).typed(e, 'Word')}")
    add("`t2-comm?`, seed/41.", l_defn(read(block(texts, "commutative"))[0], lean, "commutes", "", op))
    e = piece(texts, "(cond", "identity-arm64", ":else 0)")
    side = Lean({**words("kx ky"), "bop": ("op", "Word"), "xc": ("xc", "Bool"), "yc": ("yc", "Bool"), "x": ("some .x", "Side"), "y": ("some .y", "Side"), "none": ("none", "Side")})
    add("`t2-bin-identity`, seed/41: the operand that is the result. xc and yc say which operand is a known\n    constant, kx and ky are the constants.",
        f"def identity (op : Word) (xc yc : Bool) (kx ky : Word) : Option Side :=\n  {side.typed([*e[:-1], 'none'], 'Side')}")

    tz = read(block(texts, "tz"))[0]
    steps = Lean({}, {"gn-tz": ("tzSteps steps", ["Word", "Word"], "Word")})
    text = l_defn(tz, steps, "tzSteps")
    head, body = text.split(" :=\n  ", 1)
    if head != "def tzSteps (k n : Word) : Word":
        raise SpecError("gn-tz has other operands")
    add("`gn-tz`, seed/41, with a bound on the number of steps.", f"def tzSteps : Nat → Word → Word → Word\n  | 0, _, n => n\n  | steps + 1, k, n => {body}\ndef tz (k n : Word) : Word := tzSteps 64 k n")
    lean.known["gn-tz"] = ("tz", ["Word", "Word"], "Word")
    add("`gn-pow2`, seed/41.", l_defn(read(block(texts, "pow2"))[0], lean, "pow2"))

    names = {"bop": ("op", "Word"), **words("k ky")}
    e = piece(texts, "(cond", "immediate-kinds-1-2 immediate-kinds-4-6", ":else 0)")
    add("The rows of `gn-imm-kind` for kinds 1, 2, 4 and 6, seed/41.", f"def immediateKind (op k : Word) : Word :=\n  {Lean(names, lean.known).typed(e, 'Word')}")
    e = piece(texts, "(case kind", "immediate-arms-1-2 immediate-arms-4-6", " none)")
    add("The arms for these kinds in `gn-bin-imm`, seed/41.", "def immediateArm (kind op k : Word) : Option Instr :=\n  " + some_rows([(f"kind == {c}#64", v) for c, v in pairs_of(e[2:-1])], Lean(names, lean.known)))
    known = {**names, "yc": ("yc", "Bool"), "xc": ("xc", "Bool")}
    e, late = piece(texts, "(cond", "late-add-sub late-shift", ")"), Lean(known, lean.known)
    add("The first arms of `t2-e-bin`, seed/41. xc and yc say which operand is a known constant, ky is the constant y,\n    inRegister says that the operand x is not in memory.",
        "def lateImmediate (op : Word) (xc yc inRegister : Bool) (ky : Word) : Option Instr :=\n  " + some_rows([(late.typed(c, "Bool"), v) for c, v in pairs_of(e[1:])], late))
    e = piece(texts, "", "late-multiply", ")")
    add("When `t2-e-bin` hands a multiplication to `gn-bin-imm`.", f"def lateMultiply (op ky : Word) : Bool :=\n  {Lean(names, lean.known).typed(e, 'Bool')}")
    known = {**names, "(t2-isconst? M a)": ("ac", "Bool"), "(t2-isconst? M b)": ("bc", "Bool"), "(t2-kval M a)": ("ka", "Word"), "(t2-kval M b)": ("kb", "Word")}
    e = piece(texts, "(cond", "scaled-multiply scaled-shift-left", ":else 0)")
    add("The rows of `t2-prod-kind` that answer 2: the product a * b or a << b can be a shifted operand of an add or\n    subtract. ac and bc say which operand is a known constant, ka and kb are the constants.",
        f"def scaledKind (op : Word) (ac bc : Bool) (ka kb : Word) : Word :=\n  {Lean(known, lean.known).typed(e, 'Word')}")
    e = piece(texts, "(", "scaled-shift", ")")
    if len(e) != 2 or e[0] != "sh":
        raise SpecError("scaled-shift is not the binding of sh")
    add("The shift that `t2-e-fused` then uses.", f"def scaledShift (op k : Word) : Word :=\n  {Lean(names, lean.known).typed(e[1], 'Word')}")
    return out


def some_rows(rows: list, lean: Lean) -> str:
    return "".join(f"if {c} then some {lean.typed(v, 'Instr')}\n  else " for c, v in rows) + "none"


BLOCKS = [  # file, name, renderer; the Lean blocks come last, because they are made from the finished compiler code
    (LOWER, "sir-i64-add-rule", k_window),
    (A64, "tz", k_tz), (A64, "pow2", k_pow2), (A64, "fold-arm64", k_fold_arm64),
    (A64, "immediate-kinds-1-2", k_kinds((1, 2))), (A64, "immediate-kinds-4-6", k_kinds((4, 6))),
    (A64, "immediate-arms-1-2", k_arms((1, 2))), (A64, "immediate-arms-4-6", k_arms((4, 6))),
    (A64, "compare-old-arm64", k_compare_old), (A64, "unary-old-arm64", k_unary_old),
    (A64, "compare-arm64", k_compare), (A64, "unary-arm64", k_unary), (A64, "identity-arm64", k_identity),
    (A64, "scaled-multiply", k_scaled("BOP-MUL")), (A64, "scaled-shift-left", k_scaled("BOP-SHL")),
    (A64, "commutative", k_commutative), (A64, "scaled-shift", k_scaled_shift),
    (A64, "late-add-sub", k_late("late-add-sub", "late-add-sub-negative")), (A64, "late-shift", k_late("late-shift")), (A64, "late-multiply", k_late_mul),
    (X64, "fold-x86-64", k_fold_x64),
    (LEAN, "rules", l_rules), (LEAN_ADD, "sir-i64-add-rule", l_window),
]


# ---- checks on the specification and the table ------------------------------------------------------------------------
def check_constants(spec: dict) -> None:
    sources = {f: (ROOT / f).read_text(encoding="utf-8") for f in CONSTANT_FILES}
    a64 = (ROOT / A64).read_text(encoding="utf-8")
    for name, value in spec["constants"].items():
        for path, text in ({A64: a64} if name.startswith("t2-") else sources).items():
            if re.findall(rf"^\(def {re.escape(name)} (\S+)\)", text, re.M) != [str(value)]:
                raise SpecError(f"{name} is not {value} in {path}")
    for w in spec["windows"]:
        for name, value in w["opcodes"].items():
            if spec["constants"][name.replace("_", "-")] != value:
                raise SpecError(f"{name} differs in the window {w['ruleId']}")


def enclosing(text: str, name: str) -> str:
    """The function around a generated block, or the functions that the block defines."""
    begin, end = text.index(f";; BEGIN GENERATED {name}\n"), text.index(f";; END GENERATED {name}\n")
    inside = re.findall(r"^\(defn-? (\S+)", text[begin:end], re.M)
    return " ".join(inside) if inside else re.findall(r"^\(defn-? (\S+)", text[:begin], re.M)[-1]


def edn(value) -> str:
    return json.dumps(value, ensure_ascii=False)


def fixed_theorems(proof: dict, lean_text: str) -> None:
    """Each named theorem is there, and the end of the file fixes its full statement and its axioms."""
    for t in proof["theorems"]:
        if not re.search(rf"^theorem {re.escape(t)}\b", lean_text, re.M):
            raise SpecError(f"{proof['file']} has no theorem {t}")
        if f"#print axioms {t}\n" not in lean_text:
            raise SpecError(f"{proof['file']} does not print the axioms of {t}")
        if not re.search(rf"-/\n#guard_msgs in\n#check {re.escape(t)}\n", lean_text):
            raise SpecError(f"{proof['file']} does not fix the statement of {t}")


def coverage(spec: dict, texts: dict) -> str:
    out = [f";; Generated by proofs/generate_rules.py from {SPEC}. Do not edit.",
           ";; For each written rule of the module: the code it became, the theorem about it and the tests that run it.",
           "{:schema \"amu.rule-coverage.v1\"", f" :module {edn(spec['module'])}", f" :spec {edn(SPEC)}",
           " :check \"python3 proofs/generate_rules.py --check\"", " :rules", " ["]
    seen = set()
    fixed_theorems(spec["equations"], texts[spec["equations"]["file"]])
    for c in spec["coverage"]:
        lean_text = texts[c["proof"]["file"]]
        fixed_theorems(c["proof"], lean_text)
        for t in c["tests"]:
            if not (ROOT / t).is_file():
                raise SpecError(f"no test {t}")
        code = []
        for name in c["blocks"]:
            path = next(f for f, n, _ in BLOCKS if n == name and not f.endswith(".lean"))
            code.append(f"{{:file {edn(path)} :block {edn(name)} :functions [{' '.join(map(edn, enclosing(texts[path], name).split()))}]}}")
        section = spec[c["section"]]
        rules = section if isinstance(section, list) else [dict(section, id=c["section"])]
        if section and isinstance(section[0] if isinstance(section, list) else None, str):
            rules = [{"id": c["section"], "ops": section}]
        for r in rules:
            if "only" in c and r["id"] not in c["only"] or r.get("id", r.get("ruleId")) in c.get("except", []):
                continue
            rid = c.get("prefix", "") + r.get("id", r.get("ruleId"))
            if rid in seen:
                raise SpecError(f"rule {rid} is listed twice")
            seen.add(rid)
            out += [f"  {{:id {edn(rid)}", f"   :says {edn(says(r))}",
                    f"   :target {edn(c['target'])}", f"   :code [{' '.join(code)}]",
                    f"   :proof {{:file {edn(c['proof']['file'])} :theorems [{' '.join(map(edn, c['proof']['theorems']))}]}}",
                    f"   :tests [{' '.join(map(edn, c['tests']))}]", f"   :not-covered {edn(c['notCovered'])}}}"]
    named = {b for c in spec["coverage"] for b in c["blocks"]}
    missing = {n for f, n, _ in BLOCKS if not f.endswith(".lean")} - named
    if missing:
        raise SpecError(f"no coverage entry for {sorted(missing)}")
    return "\n".join(out) + "]}\n"


def says(r: dict) -> str:
    """The rule as written in the specification, on one line."""
    skip = ("id", "ruleId", "schema", "receiptSchema", "rawFields")
    return "; ".join(f"{key} {value if isinstance(value, (str, int)) else json.dumps(value)}" for key, value in r.items() if key not in skip)


# ---- main -------------------------------------------------------------------------------------------------------------
def render_all() -> tuple[dict, dict, dict]:
    spec = json.loads((ROOT / SPEC).read_text(encoding="utf-8"))
    if spec["schema"] != "amu.rule-spec.v2":
        raise SpecError(f"unknown schema {spec['schema']}")
    check_constants(spec)
    old = {f: (ROOT / f).read_text(encoding="utf-8") for f in dict.fromkeys(f for f, _, _ in BLOCKS)}
    new = dict(old)
    for path in old:
        mark = "--" if path.endswith(".lean") else ";;"
        found = re.findall(rf"^{mark} (BEGIN|END) GENERATED (\S+)$", old[path], re.M)
        expected = sorted(n for f, n, _ in BLOCKS if f == path)
        for word in ("BEGIN", "END"):
            if sorted(n for w, n in found if w == word) != expected:
                raise SpecError(f"{path}: the {word} GENERATED marks are not exactly {expected}")
    for path, name, render in BLOCKS:
        mark = "--" if path.endswith(".lean") else ";;"
        begin, end = f"{mark} BEGIN GENERATED {name}\n", f"{mark} END GENERATED {name}\n"
        i, j = new[path].index(begin) + len(begin), new[path].index(end)
        if j < i:
            raise SpecError(f"{path}: {name} ends before it begins")
        new[path] = new[path][:i] + "\n".join(render(spec, new) if path.endswith(".lean") else render(spec)) + "\n" + new[path][j:]
    check_frames(old)
    new[COVERAGE] = coverage(spec, new)
    old[COVERAGE] = (ROOT / COVERAGE).read_text(encoding="utf-8") if (ROOT / COVERAGE).exists() else ""
    return spec, old, new


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--print-tag", action="store_true")
    args = ap.parse_args()
    try:
        spec, old, new = render_all()
    except (SpecError, KeyError, ValueError) as e:
        print(f"RULES_REFUSED {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    if args.print_tag:
        print(f"{window(spec)[1]:016x}")
        return 0
    changed = [f for f in new if new[f] != old[f]]
    if args.check:
        for f in changed:
            a, b = old[f].split("\n"), new[f].split("\n")
            at = next((i for i, (x, y) in enumerate(zip(a, b)) if x != y), min(len(a), len(b)) - 1)
            print(f"RULES_DIFFER {f}:{at + 1}\n  in the file: {a[at].strip()}\n  from {SPEC}: {b[at].strip()}", file=sys.stderr)
        if not changed:
            print(f"RULES_IN_STEP {SPEC}: {len(BLOCKS)} blocks and {COVERAGE}")
        return 1 if changed else 0
    for f in changed:
        (ROOT / f).write_text(new[f], encoding="utf-8")
        print(f"WROTE {f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
