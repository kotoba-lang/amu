# KOTOBA-964 · Lean 4 proof of SIR CFG dead-code elimination and unreachable-branch pruning

- **Proves:** A small dead-code remover, written for this proof and for programs without loops, keeps results, fuel and traps.
- **Compiler code:** None. The compiler removes dead code in another way: [`t2-dce`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L21718).
- **CI checks that they match:** No. This is not the compiler's dead-code removal.

## Scope

[`DceCfg.lean`](DceCfg.lean) formalizes a structured SIR control-flow graph (`Stmt`) with pure expressions (`Expr`), backward live-variable analysis (`dce`), dead pure-binding elimination, unreachable-branch pruning, identical-arm branch collapsing, and dead-code removal around unconditional traps in Lean 4 (`v4.21.0`), fully kernel-checked with zero `sorry` and zero custom axioms:

- **Bounded environment equivalence**: `EnvEqOn` and `OutcomeEqOn` equate execution states on the live-out variable set while demanding exact equality on fuel and trap outcomes.
- **Expression dependence (`evalExpr_eq_of_envEqOn`)**: pure SIR expressions depend strictly on `exprVars e`.
- **CFG DCE soundness (`dce_rel_sound`, `dcePass_sound`, `dcePass_env_sound`, `dcePass_iter_sound`)**: proves pre-pass semantics == post-pass semantics on `liveOut` across arbitrary initial environments and fuel counts while preserving every `.fuel` charge and reachable `.trap`.
- **Positive and negative witnesses**: kernel-checked `decide` tests for chained dead-binding elimination, unreachable-trap branch pruning, dead-branch collapse, trap-dominated dead code removal, and negative counterexample theorems (`neg_drop_live_assign_unsound`, `neg_drop_fuel_unsound`, `neg_drop_trap_unsound`, `neg_prune_live_branch_unsound`).

## Reproduce

```sh
cd proofs/sir-dce-cfg
lake build
lean -DwarningAsError=true DceCfg.lean
```
