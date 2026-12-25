# KOTOBA-964 · Lean 4 proof of SIR constant folding and dead-branch elimination

- **Proves:** A small constant folder, written for this proof, keeps results, fuel and traps.
- **Compiler code:** None. The compiler folds constants in other ways: [`gn-fold`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L2339), [`t2-foldk`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L21455).
- **CI checks that they match:** No. This is not the compiler's folder.

## Scope

[`ConstFold.lean`](ConstFold.lean) formalizes a structured SIR AST and operational semantics over `i64` (`BitVec 64`) unary, binary, signed comparison, branch, fuel, and trap instructions (`seed/SIR`), together with a constant-folding and dead-branch-elimination pass (`foldExpr` / `foldPass`), in Lean 4 (`v4.21.0`), fully kernel-checked with zero unproven obligations and zero custom axioms:

- **Expression folding (`foldExpr_sound`)**: evaluates constant unary/binary/comparison subexpressions, applies algebraic identities (`+ 0`, `- 0`, `* 0`, `* 1`, `& 0`, `| 0`, `^ 0`, shift by `0`), and eliminates constant-condition `ite` branches while preserving `evalExpr env (foldExpr e) = evalExpr env e`.
- **Program pass (`foldPass_sound`, `foldPass_env_sound`, `foldPass_iter_sound`)**: folds expressions across assignments and branches, performs dead-branch elimination on constant conditions (including unreachable traps), removes dead code after unconditional traps, collapses identical branches, and preserves `fuel` and live `trap` boundaries with full semantics preservation (`eval (foldPass prog) s = eval prog s`).
- **Positive and negative witnesses**: kernel-checked `decide` positive witnesses (wrapping i64 overflow, shift mod 64, signed comparisons, unreachable trap elimination, algebraic simplification) and negative counterexample theorems (`neg_wrong_branch_unsound`, `neg_drop_fuel_unsound`, `neg_unsigned_cmp_unsound`, `neg_live_var_const_unsound`).

## Reproduce

```sh
cd proofs/sir-const-fold
lake build
lean -DwarningAsError=true ConstFold.lean
```
