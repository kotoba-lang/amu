# KOTOBA-964 / KOTOBA-1045 · Lean 4 proofs about fuel checks, the vector cache and its stack position

- **Proves:** One fuel check of n equals n checks of 1, counting fuel in a register equals counting it in memory, and a cached vector read equals an uncached one.
- **Compiler code:** [`xg-emit-fuel`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L783), [`xg-fn-opt`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L835), [`xr-scratch`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/71-x86_64-runtime.kotoba#L22). The order of fuel updates and other effects is not covered.
- **CI checks that they match:** No. Whether the model matches the code is checked by reading only.

## Theorems

All in [`SirFuelVcache.lean`](SirFuelVcache.lean), Lean 4.21.0, no `sorry` and no custom axioms.

- `coalesced_fuel_equiv`, `coalesced_fuel_compose`: one check of `n` traps in the same cases, and leaves the same fuel, as `n` checks of 1.
- `leaf_r11_body_sim`, `leaf_r11_fuel_full_equiv`: in a function without calls, counting fuel in `r11` gives the same result and the same final fuel as counting it in memory. `neg_nonleaf_r11_call_clobbers` shows that this fails when there is a call.
- `c0_below_all_temps`, `c0_disjoint_from_xrScratch`: the cache position `c0 = -8 * (4 + ns + dpEff)` lies below every temp and both scratch words. The size of the whole frame is not covered. `neg_old_c0_collides_with_temp_dp` shows the collision in an earlier formula.
- `vcache_hoist_bounds_equiv`, `vcache_lazy_singleDef_equiv`: a read through the cached length and address equals the uncached read, as long as the vector's record and items do not change. That the compiler caches only in that case is not proved.

Theorems about `exit-nl?`, `pre-nl?` and `vc-save?` were removed: the compiler no longer contains them.

## Reproduce

```sh
cd proofs/sir-fuel-vcache
lake build
lean -DwarningAsError=true SirFuelVcache.lean
```
