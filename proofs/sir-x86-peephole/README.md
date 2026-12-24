# KOTOBA-964 · Lean 4 proof of Amu `x86_64` peephole optimizations

- **Proves:** On x86-64, the shorter bounds checks, the direct compare-and-branch and the shorter constant loads give the same answer as the long forms.
- **Compiler code:** [`xg-mov-imm`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L437), [`xg-rt-vec-bounds`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L887), [`xg-emit-cmp-br`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L1506). Swapped operands, `not` before a branch and jump threading are not covered.
- **CI checks that they match:** No. Whether the model matches the code is checked by reading only.

## Scope

[`SirX86Peephole.lean`](SirX86Peephole.lean) formalizes three `x86_64` peephole optimizations over 64-bit two's-complement machine words (`BitVec 64`) in Lean 4 (`v4.21.0`), with zero custom axioms:

- **Unsigned single-compare bounds check equivalence**:
  - `handleBoundsCheckEquiv` / `handleBoundsTrapEquiv`: `(h - 1#64).ult used ↔ (0 < h.toInt ∧ h.toInt ≤ used.toInt)` for non-negative `used` (`used.msb = false`), proving a single `dec rax; cmp rax, used; jae ud2` catches `0`, negative handles (including `INT64_MIN`), and out-of-range handles `> used`.
  - `indexBoundsCheckEquiv` / `indexBoundsTrapEquiv`: `idx.ult len ↔ (0 ≤ idx.toInt ∧ idx.toInt < len.toInt)` for `len.msb = false`.
- **`OP-CMP` + `OP-BRZ` / `OP-BRNZ` fusion**:
  - `x86Flags_evalJcc_eq_evalCmpPred`, `x86Flags_evalJccNot_eq_not_evalCmpPred`, `cmpBrnzFusionEquiv`, `cmpBrzFusionEquiv`, and `evalFusedBranch_eq_unfused` prove across all 5 SIR integer comparisons (`eq`, `lt`, `gt`, `le`, `ge`) that branching directly on `cmp` RFLAGS (`ZF`, `SF`, `OF`) matches materializing a boolean via `setcc; movzx` followed by `test rax, rax; jz/jnz`.
- **Compact `OP-CONST` immediate selection**:
  - `signExtend32_toInt`, `compactMovImm32_equiv`, `compactMovUImm32_equiv`, `xorEaxEax_zero`, and `emitCompactConst_sound` prove exact `BitVec 64` preservation across `xor eax, eax`, 32-bit zero-extended `mov eax, imm32`, 32-bit sign-extended `mov rax, imm32`, and full 64-bit `movabs`.

## Reproduce

```sh
cd proofs/sir-x86-peephole
lake build
lean -DwarningAsError=true SirX86Peephole.lean
```
