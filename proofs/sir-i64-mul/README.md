# KOTOBA-964 · Lean 4 proof of SIR i64 multiplication and strength reduction

- **Proves:** Laws of i64 multiplication, including `x * 2^k = x << k` for k below 64.
- **Compiler code:** No compiler rewrite is modelled. [`gn-pow2`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L218) and [`gn-imm-kind`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L2380) rely on the shift law.
- **CI checks that they match:** No. The rewrite checkers in the Lean file have no counterpart in the compiler.

## Scope

[`Mul.lean`](Mul.lean) formalizes 64-bit two's-complement wrapping multiplication (`BitVec 64`, matching `seed/SIR` `OP-BIN` `BOP-MUL = 3` and `BOP-SHL = 8`) in Lean 4 (`v4.21.0`), fully kernel-checked with zero unproven obligations and zero custom axioms:

- **Modular semantics & algebraic laws**: `mul_mod`, `mul_comm`, `mul_assoc`, `mul_one`, `one_mul`, `mul_zero`, `zero_mul`, `mul_add_left`, `mul_add_right`, `mul_neg_one`.
- **Strength reduction**: `mul_pow2_eq_shl`, `mul_one_shl_eq_shl`, and `mul_pow2_eq_sirShl` prove `x * 2^k = x <<< k` for `k < 64` (including SIR's masked shift-count `k mod 64`).
- **SIR evaluation correspondence**:
  - `acceptsFold_sound` / `continuationFold_sound`: constant-multiplication folding preserves live-out SSA values, fuel, opaque context, and trap observations.
  - `acceptsStrengthReduce_sound` / `continuationStrengthReduce_sound`: rewriting `x * (1 <<< k)` to `sirShl x k` (restoring `rhs` when live out) preserves exact SIR observations.
  - `rawAcceptsMul_implies_acceptsFold` / `rawAcceptsMul_sound` / `rawAcceptsMul_continuation_sound`: lifts a raw 4-word SIR record checker (`OP-CONST = 3`, `OP-BIN = 6`, `BOP-MUL = 3`, `OP-FUEL = 18`, `OP-TRAP = 20`) to the semantic soundness theorems.

## Reproduce

```sh
cd proofs/sir-i64-mul
lake build
lean -DwarningAsError=true Mul.lean
```
