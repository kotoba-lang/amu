# KOTOBA-964 / KOTOBA-1045 · Lean 4 proof of SIR coalesced fuel, `%r11` register fuel, `vcache`, & `c0`/`xr-scratch` stack disjointness

## Scope

[`SirFuelVcache.lean`](SirFuelVcache.lean) formalizes and verifies the Wave 7 `x86_64-linux` runtime/codegen invariants in pure Lean 4 Core (`v4.21.0`), with zero `sorry` and zero custom axioms:

- **Coalesced fuel (`S[185]`) equivalence (`coalesced_fuel_equiv`, `coalesced_fuel_compose`)**: proves that batching `n` `OP-FUEL` checks into a single `sub $n, fuel; jge ok; ud2` yields exact identical trap behavior and remaining fuel to `n` sequential `sub $1` checks.
- **Leaf `%r11` register fuel (`S[184]`) equivalence (`leaf_r11_fuel_sim`, `leaf_r11_fuel_full_equiv`)**: proves that hoisting `ctx[fuel]` into `%r11` across leaf bodies and storing `%r11` back on exit preserves final result and `ctx[fuel]` identically to memory `[r9 + 8]` decrements. Includes negative witness `neg_nonleaf_r11_call_clobbers`.
- **`xr-scratch` / `c0` / `vc-save?` stack-frame disjointness (`c0_below_all_temps`, `c0_disjoint_from_xrScratch`, `c0_frame_bounds`)**: proves that setting `c0 = -8 * (4 + ns + dpEff)` in `seed/70-x86_64-linux.kotoba` keeps all `vcache` and callee-saved spill slots strictly disjoint from declared temps `0..dp` and both `xr-scratch` private slots in `seed/71-x86_64-runtime.kotoba`. Includes negative witness `neg_old_c0_collides_with_temp_dp`.
- **Hoisted & entry single-def (`Vmod == 2`) `vcache` equivalence (`vcache_hoist_bounds_equiv`, `vcache_lazy_singleDef_equiv`)**: proves cached `(len, items_ptr)` validation and bounds checks match uncached descriptor lookups when immutable across loops.
- **Call-disjoint caller-saved allocation (`exit_nl_safe`, `pre_nl_safe`)**: proves caller-saved GPR reuse is non-interfering in `exit-nl?` and `pre-nl?` (`Fref s > lastNl`) functions.

## Reproduce

```sh
cd proofs/sir-fuel-vcache
lake build
lean -DwarningAsError=true SirFuelVcache.lean
```
