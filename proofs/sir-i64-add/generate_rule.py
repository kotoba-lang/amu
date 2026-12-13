#!/usr/bin/env python3
"""Generate and verify shared sir-i64-add rule definitions for Lean 4 and native Kotoba.

Single source of truth: proofs/sir-i64-add/rule-spec.json
Targets:
  1. proofs/sir-i64-add/Fold.lean  (between -- BEGIN/END GENERATED sir-i64-add-rule)
  2. seed/30-lower.kotoba          (between ;; BEGIN/END GENERATED sir-i64-add-rule)

Usage:
  python3 proofs/sir-i64-add/generate_rule.py          # regenerate both targets
  python3 proofs/sir-i64-add/generate_rule.py --check  # fail non-zero on any drift
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SPEC_PATH = ROOT / "proofs/sir-i64-add/rule-spec.json"
LEAN_PATH = ROOT / "proofs/sir-i64-add/Fold.lean"
KOTOBA_PATH = ROOT / "seed/30-lower.kotoba"

LEAN_BEGIN = "-- BEGIN GENERATED sir-i64-add-rule (proofs/sir-i64-add/generate_rule.py)"
LEAN_END = "-- END GENERATED sir-i64-add-rule"

KOTOBA_BEGIN = ";; BEGIN GENERATED sir-i64-add-rule (proofs/sir-i64-add/generate_rule.py)"
KOTOBA_END = ";; END GENERATED sir-i64-add-rule"


def load_spec() -> tuple[dict, int, str]:
    spec = json.loads(SPEC_PATH.read_text(encoding="utf-8"))
    assert spec["schema"] == "amu.sir-rule-spec.v1"
    normative = {
        "schema": spec["schema"],
        "ruleId": spec["ruleId"],
        "ruleVersion": spec["ruleVersion"],
        "receiptSchema": spec["receiptSchema"],
        "wordBits": spec["wordBits"],
        "maxTemp": spec["maxTemp"],
        "sliceLength": spec["sliceLength"],
        "opcodes": spec["opcodes"],
        "ssaIds": spec["ssaIds"],
        "rawFields": spec["rawFields"],
    }
    canonical = json.dumps(normative, sort_keys=True, separators=(",", ":")).encode("utf-8")
    digest = hashlib.sha256(canonical).digest()
    # Mask to 63 bits so the tag is identically represented as signed i64 in Kotoba and BitVec 64 in Lean.
    tag_int = int.from_bytes(digest[:8], "big") & 0x7FFFFFFFFFFFFFFF
    tag_hex = f"{tag_int:016x}"
    return spec, tag_int, tag_hex


def render_lean_block(spec: dict, tag_int: int, tag_hex: str) -> str:
    op = spec["opcodes"]
    ssa = spec["ssaIds"]
    return "\n".join(
        [
            LEAN_BEGIN,
            f"def rawRuleVersion : Nat := {spec['ruleVersion']}",
            f"def rawSpecTag : Word := 0x{tag_hex}",
            f"def rawMaxTemp : Nat := {spec['maxTemp']}",
            f"def rawOpConst : Word := {op['OP_CONST']}",
            f"def rawOpBin : Word := {op['OP_BIN']}",
            f"def rawBopAdd : Word := {op['BOP_ADD']}",
            f"def rawOpFuel : Word := {op['OP_FUEL']}",
            f"def rawOpTrap : Word := {op['OP_TRAP']}",
            f"def rawSsaLhs : ValueId := {ssa['lhs']}",
            f"def rawSsaRhs : ValueId := {ssa['rhs']}",
            f"def rawSsaDst : ValueId := {ssa['dst']}",
            "",
            "structure RawInstr where",
            "  op : Word",
            "  a : Word",
            "  b : Word",
            "  c : Word",
            "  deriving DecidableEq",
            "",
            "def liveOfFlag (rhsLive : Bool) : List ValueId :=",
            "  if rhsLive then [rawSsaRhs, rawSsaDst] else [rawSsaDst]",
            "",
            "def rawBeforeOk (b0 b1 b2 : RawInstr) : Bool :=",
            "  let t := b0.a",
            "  b0.op == rawOpConst &&",
            "  b0.c == 0 &&",
            "  decide (t.toNat < rawMaxTemp) &&",
            "  b1.op == rawOpConst &&",
            "  b1.a == t + 1 &&",
            "  b1.c == 0 &&",
            "  b2.op == rawOpBin &&",
            "  b2.a == rawBopAdd &&",
            "  b2.b == t &&",
            "  b2.c == 0",
            "",
            "def rawAfterOk (rhsLive : Bool) (t x y : Word) (after : List RawInstr) : Bool :=",
            "  let sum := foldWord x y",
            "  if rhsLive then",
            "    match after with",
            "    | [a0, a1] =>",
            "        a0.op == rawOpConst && a0.a == t + 1 && a0.b == y && a0.c == 0 &&",
            "        a1.op == rawOpConst && a1.a == t && a1.b == sum && a1.c == 0",
            "    | _ => false",
            "  else",
            "    match after with",
            "    | [a0] =>",
            "        a0.op == rawOpConst && a0.a == t && a0.b == sum && a0.c == 0",
            "    | _ => false",
            "",
            "def rawAccepts (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr) : Bool :=",
            "  rawBeforeOk b0 b1 b2 && rawAfterOk rhsLive b0.a b0.b b1.b after",
            LEAN_END,
        ]
    )


def render_kotoba_block(spec: dict, tag_int: int, tag_hex: str) -> str:
    op = spec["opcodes"]
    return "\n".join(
        [
            KOTOBA_BEGIN,
            f"(def lw-sfa-rule-ver {spec['ruleVersion']})",
            f"(def lw-sfa-spec-tag 0x{tag_hex})",
            f"(def lw-sfa-max-temp {spec['maxTemp']})",
            f"(def lw-sfa-op-const {op['OP_CONST']})",
            f"(def lw-sfa-op-bin {op['OP_BIN']})",
            f"(def lw-sfa-bop-add {op['BOP_ADD']})",
            f"(def lw-sfa-op-fuel {op['OP_FUEL']})",
            f"(def lw-sfa-op-trap {op['OP_TRAP']})",
            ";; Exact native counterpart of SirI64Add.rawBeforeOk over SIR[i..i+2] in M.",
            "(defn- lw-sfa-before-ok? [M :vector-i64 i :i64 lim :i64] :bool",
            "  (if (> (+ i 3) lim) false",
            "    (let [t (lw-sir M i IF-A)]",
            "      (and (= (lw-sir M i IF-OP) lw-sfa-op-const)",
            "           (= (lw-sir M i IF-C) 0)",
            "           (>= t 0) (< t lw-sfa-max-temp)",
            "           (= (lw-sir M (+ i 1) IF-OP) lw-sfa-op-const)",
            "           (= (lw-sir M (+ i 1) IF-A) (+ t 1))",
            "           (= (lw-sir M (+ i 1) IF-C) 0)",
            "           (= (lw-sir M (+ i 2) IF-OP) lw-sfa-op-bin)",
            "           (= (lw-sir M (+ i 2) IF-A) lw-sfa-bop-add)",
            "           (= (lw-sir M (+ i 2) IF-B) t)",
            "           (= (lw-sir M (+ i 2) IF-C) 0)))))",
            ";; Exact native counterpart of SirI64Add.rawAfterOk on proposed values before writing to M.",
            "(defn- lw-sfa-after-dead-ok? [t :i64 x :i64 y :i64 alen :i64 op :i64 a :i64 b :i64 c :i64] :bool",
            "  (and (= alen 1) (= op lw-sfa-op-const) (= a t) (= b (+ x y)) (= c 0)))",
            "(defn- lw-sfa-after-live0-ok? [t :i64 y :i64 alen :i64 op :i64 a :i64 b :i64 c :i64] :bool",
            "  (and (= alen 2) (= op lw-sfa-op-const) (= a (+ t 1)) (= b y) (= c 0)))",
            "(defn- lw-sfa-after-live1-ok? [t :i64 x :i64 y :i64 op :i64 a :i64 b :i64 c :i64] :bool",
            "  (and (= op lw-sfa-op-const) (= a t) (= b (+ x y)) (= c 0)))",
            ";; Exact native counterpart of SirI64Add.rawAfterOk over M[j..j+alen-1].",
            "(defn- lw-sfa-after-ok-at? [M :vector-i64 j :i64 rhs-live :i64 t :i64 x :i64 y :i64 alen :i64] :bool",
            "  (if (= rhs-live 1)",
            "    (and (lw-sfa-after-live0-ok? t y alen",
            "           (lw-sir M j IF-OP) (lw-sir M j IF-A) (lw-sir M j IF-B) (lw-sir M j IF-C))",
            "         (lw-sfa-after-live1-ok? t x y",
            "           (lw-sir M (+ j 1) IF-OP) (lw-sir M (+ j 1) IF-A) (lw-sir M (+ j 1) IF-B) (lw-sir M (+ j 1) IF-C)))",
            "    (and (= rhs-live 0)",
            "         (lw-sfa-after-dead-ok? t x y alen",
            "           (lw-sir M j IF-OP) (lw-sir M j IF-A) (lw-sir M j IF-B) (lw-sir M j IF-C)))))",
            ";; Exact native counterpart of SirI64Add.rawAccepts when before is at bi and after is at aj.",
            "(defn- lw-sfa-accepts-at? [M :vector-i64 bi :i64 lim :i64 aj :i64 rhs-live :i64 alen :i64] :bool",
            "  (and (lw-sfa-before-ok? M bi lim)",
            "       (lw-sfa-after-ok-at? M aj rhs-live (lw-sir M bi IF-A) (lw-sir M bi IF-B) (lw-sir M (+ bi 1) IF-B) alen)))",
            KOTOBA_END,
        ]
    )


def replace_block(path: Path, begin: str, end: str, new_block: str, check: bool) -> bool:
    text = path.read_text(encoding="utf-8")
    i = text.find(begin)
    j = text.find(end)
    if i < 0 or j < 0 or j < i:
        raise RuntimeError(f"Missing generated markers ({begin} .. {end}) in {path}")
    updated = text[:i] + new_block + text[j + len(end) :]
    if text == updated:
        return True
    if check:
        return False
    path.write_text(updated, encoding="utf-8")
    return True


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="Verify generated blocks match rule-spec.json")
    ap.add_argument("--print-tag", action="store_true", help="Print canonical specTag hex and exit")
    args = ap.parse_args()

    spec, tag_int, tag_hex = load_spec()
    if args.print_tag:
        print(tag_hex)
        return 0

    lean_block = render_lean_block(spec, tag_int, tag_hex)
    kotoba_block = render_kotoba_block(spec, tag_int, tag_hex)

    ok_lean = replace_block(LEAN_PATH, LEAN_BEGIN, LEAN_END, lean_block, check=args.check)
    ok_kotoba = replace_block(KOTOBA_PATH, KOTOBA_BEGIN, KOTOBA_END, kotoba_block, check=args.check)

    if args.check:
        if not (ok_lean and ok_kotoba):
            if not ok_lean:
                print(f"DRIFT: {LEAN_PATH}", file=sys.stderr)
            if not ok_kotoba:
                print(f"DRIFT: {KOTOBA_PATH}", file=sys.stderr)
            return 1
        print(f"PASS_RULE_SPEC_SYNC rule={spec['ruleId']} v{spec['ruleVersion']} specTag=0x{tag_hex}")
        return 0

    print(f"GENERATED rule={spec['ruleId']} v{spec['ruleVersion']} specTag=0x{tag_hex}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
