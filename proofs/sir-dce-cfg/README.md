# KOTOBA-964 · Lean 4 proof of SIR CFG dead-code elimination and unreachable-branch pruning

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
