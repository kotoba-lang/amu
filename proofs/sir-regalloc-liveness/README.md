# KOTOBA-964 · Lean 4 proof of Amu `x86_64` callee-saved regalloc & liveness

- **Proves:** Keeping local variables 0 to 4 in five fixed registers equals keeping them on the stack, and those registers are restored on return.
- **Compiler code:** None. The register allocator in use, [`xg-ra-init`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L558), chooses by loop weight and uses up to 10 registers.
- **CI checks that they match:** No. This is not the compiler's allocator.

## Scope

[`SirRegallocLiveness.lean`](SirRegallocLiveness.lean) formalizes callee-saved register allocation for local slots `s ∈ {0..4}` (`rbx`, `r12`, `r13`, `r14`, `r15`), System V ABI register preservation across both `ret` and tail-call `leave; jmp` exits, `r9` (`ctx`) non-interference, and dead-local liveness irrelevance in Lean 4 (`v4.21.0`), with zero custom axioms:

- **Stack-vs-register simulation (`prologue_sim`, `step_sim`, `lget_reg_eq_stack`, `lset_reg_eq_stack`, `execBody_sim`)**: proves exact lockstep correspondence between stack-slot `[rbp - 8*(s+1)]` execution and callee-saved register allocation for `k ≤ 5`.
- **Full-function equivalence (`execFn_ret_equiv`, `execFn_tailCall_equiv`)**: proves identical return (`rax`) and tail-call (`rdi`) results across arbitrary instruction sequences including SysV calls.
- **ABI callee-saved preservation (`calleeSaved_preserved_anyExit`, `calleeSaved_preserved_ret`, `calleeSaved_preserved_tailCall`)**: proves prologue-save + body + epilogue-restore preserves all callee-saved registers on both `ret` and tail-call `leave; jmp` exits.
- **Context register non-interference (`ctx_invariant_nonCall`, `ctx_invariant_callFree_body`, `ctx_reloaded_after_call`, `ctx_preserved_full_fn`)**: proves `r9` stays invariant across non-call instructions and is restored after calls and at function exit. In the compiler, a call between Kotoba functions reloads `r9` before the call and relies on the callee to keep it.
- **Liveness & negative witnesses (`deadSlot_init_irrelevant`, `neg_tailCall_missing_restore_breaks_abi`, `neg_call_missing_ctx_reload_breaks_r9`)**.

## Reproduce

```sh
cd proofs/sir-regalloc-liveness
lake build
lean -DwarningAsError=true SirRegallocLiveness.lean
```
