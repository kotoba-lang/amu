#!/usr/bin/env python3
"""Write the compiler code and the Lean definitions of the proved rules from one file.

Source:  proofs/constant-folding/rules.json
Targets: the blocks between ";; BEGIN GENERATED <name>" and ";; END GENERATED <name>" in seed/30, 41 and 70,
         the blocks between "-- BEGIN GENERATED <name>" and "-- END GENERATED <name>" in the two Lean files,
         and proofs/constant-folding/coverage.edn.

  python3 proofs/generate_rules.py            write all targets
  python3 proofs/generate_rules.py --check    write nothing; exit 1 when a target differs
  python3 proofs/generate_rules.py --print-tag   the tag of the sir-i64-add rule

An expression in rules.json has exactly one rendering for each operator in each language (KOTOBA and LEAN below). That
the two renderings of an operator mean the same is an assumption of the proofs, not a theorem.
"""

from __future__ import annotations

import argparse
import hashlib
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
    return isinstance(tok, str) and re.fullmatch(r"-?\d+", tok) is not None


KOTOBA = {  # operator: (number of operands, text)
    "add": (2, "(+ {0} {1})"), "sub": (2, "(- {0} {1})"), "mul": (2, "(* {0} {1})"), "quot": (2, "(quot {0} {1})"),
    "and": (2, "(bit-and {0} {1})"), "or": (2, "(bit-or {0} {1})"), "xor": (2, "(bit-xor {0} {1})"),
    "shl": (2, "(i64-shift-left {0} {1})"), "ushr": (2, "(u64-shift-right {0} {1})"),
    "sshr": (2, "(i64-shift-right {0} {1})"), "bitnot": (1, "(bit-not {0})"),
    "inc": (1, "(inc {0})"), "dec": (1, "(dec {0})"),
    "eq": (2, "(= {0} {1})"), "ne": (2, "(not= {0} {1})"), "lt": (2, "(< {0} {1})"), "gt": (2, "(> {0} {1})"),
    "le": (2, "(<= {0} {1})"), "ge": (2, "(>= {0} {1})"), "no": (1, "(not {0})"),
    "tz": (2, "(gn-tz {0} {1})"), "pow2": (1, "(gn-pow2 {0})"),
}
LEAN_OPS = {
    "add": (2, "({0} + {1})"), "sub": (2, "({0} - {1})"), "mul": (2, "({0} * {1})"), "quot": (2, "(BitVec.sdiv {0} {1})"),
    "and": (2, "({0} &&& {1})"), "or": (2, "({0} ||| {1})"), "xor": (2, "({0} ^^^ {1})"),
    "shl": (2, "({0} <<< {1})"), "ushr": (2, "({0} >>> {1})"),
    "sshr": (2, "(BitVec.sshiftRight' {0} {1})"), "bitnot": (1, "(~~~{0})"),
    "inc": (1, "({0} + 1#64)"), "dec": (1, "({0} - 1#64)"),
    "eq": (2, "({0} == {1})"), "ne": (2, "({0} != {1})"), "lt": (2, "(BitVec.slt {0} {1})"), "gt": (2, "(BitVec.slt {1} {0})"),
    "le": (2, "(BitVec.sle {0} {1})"), "ge": (2, "(BitVec.sle {1} {0})"), "no": (1, "(!{0})"),
    "tz": (2, "(tz {0} {1})"), "pow2": (1, "(pow2 {0})"),
    "add-imm": (1, "(Instr.addImm {0})"), "sub-imm": (1, "(Instr.subImm {0})"), "lsl": (1, "(Instr.lsl {0})"),
    "lsr": (1, "(Instr.lsr {0})"), "asr": (1, "(Instr.asr {0})"), "add-lsl": (1, "(Instr.addLsl {0})"),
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


def lean_name(constant: str) -> str:
    return constant.replace("-", "_")


def lean(e) -> str:
    if is_int(e):
        return f"{e}#64" if not e.startswith("-") else f"(BitVec.ofInt 64 ({e}))"
    if isinstance(e, str):
        return e
    head, args = e[0], e[1:]
    if head in ("all", "any"):
        return "(" + (" && " if head == "all" else " || ").join(map(lean, args)) + ")"
    if head == "op":
        return f"(op == {lean_name(args[0])})"
    if head == "if":
        arity(head, args, 3)
        return f"(if {lean(args[0])} then {lean(args[1])} else {lean(args[2])})"
    if head == "cond":
        pairs, last = branches(args)
        return "(" + " ".join(f"if {lean(c)} then {lean(v)} else" for c, v in pairs) + f" {lean(last)})"
    if head == "copy":
        return "Instr.copy"
    if head == "emit":
        return lean(args[0])
    if head not in LEAN_OPS:
        raise SpecError(f"unknown operator {head}")
    n, text = LEAN_OPS[head]
    arity(head, args, n)
    return text.format(*map(lean, args))


def lean_any_op(ops: list) -> str:
    return "(" + " || ".join(f"op == {lean_name(o)}" for o in ops) + ")"


def lean_type(e) -> str:
    if isinstance(e, str):
        return "Word"
    if e[0] in ("if", "cond"):
        return lean_type(e[-1])
    if e[0] in ("eq", "ne", "lt", "gt", "le", "ge", "no", "all", "any", "op"):
        return "Bool"
    return "Word"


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


def late_arm(r):
    k = Kotoba({"k": "ky"}, state="M1", r="rx")
    when = " ".join(["yc", k.any_op(r["ops"])] + [k(parse(w)) for w in r["when"]] + ["(not (t2-isconst? M x))"])
    inner, lets = bindings(k, r)
    return [f"          (and {when})",
            f"          (let [M1 (t2-src M x 16) rx (t2-last M1){' ' + lets if lets else ''}] {inner(parse(r['code']))})"]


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


def l_window(spec):
    w, tag, fold = window(spec)
    op, ssa = w["opcodes"], w["ssaIds"]
    return f"""def rawRuleVersion : Nat := {w['ruleVersion']}
def rawSpecTag : Word := 0x{tag:016x}
def rawMaxTemp : Nat := {w['maxTemp']}
def rawOpConst : Word := {op['OP_CONST']}
def rawOpBin : Word := {op['OP_BIN']}
def rawBopAdd : Word := {op['BOP_ADD']}
def rawOpFuel : Word := {op['OP_FUEL']}
def rawOpTrap : Word := {op['OP_TRAP']}
def rawSsaLhs : ValueId := {ssa['lhs']}
def rawSsaRhs : ValueId := {ssa['rhs']}
def rawSsaDst : ValueId := {ssa['dst']}

structure RawInstr where
  op : Word
  a : Word
  b : Word
  c : Word
  deriving DecidableEq

def liveOfFlag (rhsLive : Bool) : List ValueId :=
  if rhsLive then [rawSsaRhs, rawSsaDst] else [rawSsaDst]

def rawBeforeOk (b0 b1 b2 : RawInstr) : Bool :=
  let t := b0.a
  b0.op == rawOpConst &&
  b0.c == 0 &&
  decide (t.toNat < rawMaxTemp) &&
  b1.op == rawOpConst &&
  b1.a == t + 1 &&
  b1.c == 0 &&
  b2.op == rawOpBin &&
  b2.a == rawBopAdd &&
  b2.b == t &&
  b2.c == 0

def rawAfterOk (rhsLive : Bool) (t x y : Word) (after : List RawInstr) : Bool :=
  let sum := {lean(parse(fold['value']))}
  if rhsLive then
    match after with
    | [a0, a1] =>
        a0.op == rawOpConst && a0.a == t + 1 && a0.b == y && a0.c == 0 &&
        a1.op == rawOpConst && a1.a == t && a1.b == sum && a1.c == 0
    | _ => false
  else
    match after with
    | [a0] =>
        a0.op == rawOpConst && a0.a == t && a0.b == sum && a0.c == 0
    | _ => false

def rawAccepts (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr) : Bool :=
  rawBeforeOk b0 b1 b2 && rawAfterOk rhsLive b0.a b0.b b1.b after""".split("\n")


# ---- Lean definitions -------------------------------------------------------------------------------------------------
def l_cases(cases: list, last: str) -> list:
    out = []
    for i, (test, value) in enumerate(cases):
        out.append(f"  {'else ' if i else ''}if {test} then {value}")
    return out + [f"  else {last}"]


def l_let(rule: dict) -> str:
    return "".join(f"let {n} : {lean_type(parse(v))} := {lean(parse(v))}; " for n, v in rule["let"])


def l_code_cases(rules: list) -> list:
    return [(" && ".join([lean_any_op(r["ops"])] + [lean(parse(w)) for w in r["when"]]),
             f"({l_let(r)}some {lean(parse(r['code']))})") for r in rules]


def l_rules(spec):
    fold, out = spec["fold"], []
    out += [f"abbrev {lean_name(n)} : Word := {v}#64" for n, v in spec["constants"].items() if not n.startswith("OP-")]
    out += ["", "/-- `gn-foldable`, seed/41. `isFloat` is the answer of `gn-fl-bop?`. -/",
            "def foldable (isFloat : Bool) (op x y : Word) : Bool :="]
    out += l_cases([("isFloat", "false")] + [(f"op == {lean_name(r['op'])}", lean(parse(r["when"]))) for r in fold if "when" in r], "true")
    out += ["", "/-- `gn-fold`, seed/41. -/", "def fold (op x y : Word) : Word :="]
    out += l_cases([(f"op == {lean_name(r['op'])}", lean(parse(r["value"]))) for r in fold], "0#64")
    x64 = x64_rules(spec)
    out += ["", "/-- The condition on the operation in `xg-bin-opt`, seed/70. -/", "def x64Folds (op : Word) : Bool :="]
    out += ["  " + " && ".join(f"(op != {lean_name(r['op'])})" for r in fold if "when" in r)]
    out += ["", "/-- The value folded in `xg-bin-opt`, seed/70. -/", "def x64Fold (op x y : Word) : Word :="]
    out += l_cases([(f"op == {lean_name(r['op'])}", lean(parse(r["value"]))) for r in x64[:-1]], lean(parse(x64[-1]["value"])))
    cmp = spec["compare"]
    out += ["", "/-- The compare part of `t2-foldk`, seed/41. -/", "def compareFold (cc x y : Word) : Word :=", "  if ("]
    out += ["    " + line.strip() for line in l_cases([(f"cc == {lean_name(r['cc'])}", lean(parse(r["when"]))) for r in cmp[:-1]], lean(parse(cmp[-1]["when"])))]
    out += ["  ) then 1#64 else 0#64"]
    first, last = spec["unary"]
    out += ["", "/-- The one-operand part of `t2-foldk`, seed/41. -/", "def unaryFold (op x : Word) : Word :="]
    out += l_cases([(f"op == {lean_name(first['op'])}", lean(parse(first["value"])))], lean(parse(last["value"])))
    out += ["", "/-- `t2-comm?`, seed/41. -/", f"def commutes (op : Word) : Bool := {lean_any_op(spec['commutative'])}"]
    out += ["", "/-- `t2-bin-identity`, seed/41: the operand that is the result. xc and yc say which operand is a known", "    constant, kx and ky are the constants. -/",
            "def identity (op : Word) (xc yc : Bool) (kx ky : Word) : Option Side :="]
    cases = []
    for r in spec["identity"]:
        known, value, result = ("yc", "ky", ".x") if r["constant"] == "right" else ("xc", "kx", ".y")
        test = re.sub(r"\bk\b", value, lean(parse(r["when"])))
        cases.append((f"{known} && {test} && {lean_any_op(r['ops'])}", f"some {result}"))
    out += l_cases(cases, "none")
    p = spec["power-of-two"]
    out += ["", "/-- `gn-tz`, seed/41, with a bound on the number of steps. -/", "def tzSteps : Nat → Word → Word → Word", "  | 0, _, n => n",
            f"  | steps + 1, k, n => if {lean(parse(p['tz']['stop']))} then n else tzSteps steps {lean(parse(p['tz']['k']))} {lean(parse(p['tz']['n']))}",
            "def tz (k n : Word) : Word := tzSteps 64 k n",
            "/-- `gn-pow2`, seed/41. -/", f"def pow2 (k : Word) : Word := {lean(parse(p['pow2']))}"]
    out += ["", "/-- The rows of `gn-imm-kind` for kinds 1, 2, 4 and 6 with their arms in `gn-bin-imm`, seed/41. -/", "def immediate (op k : Word) : Option Instr :="]
    out += l_cases(l_code_cases(spec["immediate"]), "none")
    out += ["", "/-- The first arms of `t2-e-bin`, seed/41. -/", "def lateImmediate (op k : Word) : Option Instr :="]
    out += l_cases(l_code_cases(spec["late-immediate"]), "none")
    muls = " || ".join("(" + " && ".join(lean(parse(w)) for w in r["when"]) + ")" for r in multiplications(spec))
    out += ["", "/-- When `t2-e-bin` hands a multiplication to `gn-bin-imm`. -/", f"def lateMultiply (k : Word) : Bool := {muls}"]
    s = spec["scaled-operand"]
    out += ["", "/-- When `t2-prod-kind` answers 2: the product can be a shifted operand of an add or subtract. -/", "def scaled (op k : Word) : Bool :="]
    out += ["  " + " || ".join(f"(op == {lean_name(o)} && {lean(parse(w))})" for o, w in s["when"].items())]
    out += ["/-- The shift that `t2-e-fused` then uses. -/", f"def scaledShift (op k : Word) : Word := {lean(parse(s['shift']))}"]
    return out


BLOCKS = [  # file, name, renderer
    (LOWER, "sir-i64-add-rule", k_window),
    (A64, "tz", k_tz), (A64, "pow2", k_pow2), (A64, "fold-arm64", k_fold_arm64),
    (A64, "immediate-kinds-1-2", k_kinds((1, 2))), (A64, "immediate-kinds-4-6", k_kinds((4, 6))),
    (A64, "immediate-arms-1-2", k_arms((1, 2))), (A64, "immediate-arms-4-6", k_arms((4, 6))),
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


def coverage(spec: dict, texts: dict) -> str:
    out = [f";; Generated by proofs/generate_rules.py from {SPEC}. Do not edit.",
           ";; For each written rule of the module: the code it became, the theorem about it and the tests that run it.",
           "{:schema \"amu.rule-coverage.v1\"", f" :module {edn(spec['module'])}", f" :spec {edn(SPEC)}",
           " :check \"python3 proofs/generate_rules.py --check\"", " :rules", " ["]
    seen = set()
    for c in spec["coverage"]:
        lean_text = texts[c["proof"]["file"]]
        for t in c["proof"]["theorems"]:
            if not re.search(rf"^theorem {re.escape(t)}\b", lean_text, re.M):
                raise SpecError(f"{c['proof']['file']} has no theorem {t}")
            if f"#print axioms {t}\n" not in lean_text:
                raise SpecError(f"{c['proof']['file']} does not print the axioms of {t}")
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
        new[path] = new[path][:i] + "\n".join(render(spec)) + "\n" + new[path][j:]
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
