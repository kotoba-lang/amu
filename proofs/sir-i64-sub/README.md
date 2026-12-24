# KOTOBA-964 · Lean 4 proof of SIR i64 subtraction and borrow/underflow soundness

- **Proves:** Laws of i64 subtraction, including `x - 0 = x` and `x - y = x + (-y)`.
- **Compiler code:** No compiler rewrite is modelled. [`gn-bin-imm`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L2390) and [`t2-bin-identity`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L21491) rely on these two laws.
- **CI checks that they match:** No. The rewrite checkers in the Lean file have no counterpart in the compiler.

## Scope

[`Sub.lean`](Sub.lean) formalizes 64-bit two's-complement wrapping subtraction (`BitVec 64`, matching `seed/00-ns.kotoba` `OP-BIN = 6`, `BOP-SUB = 2`) in Lean 4 (`v4.21.0`), fully kernel-checked with zero unproven obligations and zero custom axioms:

- **Modular semantics & algebraic laws**: `sub_mod`, `sub_eq_add_neg`, `sub_self`, `sub_zero`, `zero_sub`, `sub_add_cancel`, `add_sub_cancel`, `sub_sub`, `neg_sub`, `sub_anticomm`.
- **Borrow / underflow preservation**: `sub_no_borrow_toNat` (exact `Nat` difference when `y.toNat ≤ x.toNat`), `sub_underflow_toNat` (two's-complement `2^64` wrap when `x.toNat < y.toNat`), and `sub_borrow_iff_ult`.
- **SIR evaluation correspondence**:
  - `acceptsFold_sound` / `continuationFold_sound`: constant-subtraction folding preserves live-out SSA values, fuel, opaque context, and trap observations.
  - `acceptsSubSelf_sound` / `acceptsSubZero_sound` / `acceptsSubAsAddNeg_sound`: self-subtraction (`x - x = 0`), identity subtraction (`x - 0 = x`), and two's-complement lowering (`x - y = x + (-y)`) preserve exact SIR observations.
  - `rawAcceptsSub_implies_acceptsFold` / `rawAcceptsSub_sound` / `rawAcceptsSub_continuation_sound`: lifts a raw 4-word SIR record checker (`OP-CONST = 3`, `OP-BIN = 6`, `BOP-SUB = 2`, `OP-FUEL = 18`, `OP-TRAP = 20`) to the semantic soundness theorems.

## Reproduce

```sh
cd proofs/sir-i64-sub
lake build
lean -DwarningAsError=true Sub.lean
```
