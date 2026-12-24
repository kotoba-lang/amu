# KOTOBA-964 / KOTOBA-1045 · Lean 4 proofs about inlined variables, register demotion and vector copy

- **Proves:** Renumbered variables of an inlined function do not collide with the caller's, moving a value from `rax` to `r10` keeps it, and copying four words at a time equals copying one at a time.
- **Compiler code:** Limits used by [`xg-ra-init`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L558) and [`xg-code-run`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L1642). In-place vector update, conditional moves and direct register updates are not covered.
- **CI checks that they match:** No. Whether the model matches the code is checked by reading only.

## Theorems

All in [`SirInlineCopy.lean`](SirInlineCopy.lean), Lean 4.21.0, no `sorry` and no custom axioms.

- `inl_slot_disjoint`, `inl_temp_disjoint`: the new numbers of an inlined function's variables and temps differ from every live number of the caller.
- `inl_temp_margin_of_budget`, `inl_c0_margin`: with the compiler's limit of 46, those temps stay above the cache position `c0`.
- `demote_rax_r10_preserves`: moving the value in `rax` to `r10`, or to its stack slot when `r10` is taken, keeps every temp's value.
- `lset_lget_fuse_equiv`: a store followed by a load of the same slot can be dropped when nothing later depends on the slot. That condition is an assumption of the theorem. Whether the compiler checks it correctly is not proved.
- `sse2_copy_split_equiv`, `sse2_tail_step`: copying four words and then the rest equals copying all words. Registers, overlapping memory and the `rep movsq` route are not modelled.

Theorems about argument forwarding, conditional moves, direct register updates and in-place `vector-assoc` were removed: they compared two equal expressions and said nothing about the compiler.

## Reproduce

```sh
cd proofs/sir-inline-copy
lake build
lean -DwarningAsError=true SirInlineCopy.lean
```
