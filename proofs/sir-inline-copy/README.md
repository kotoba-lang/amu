# KOTOBA-964 / KOTOBA-1045 · Lean 4 proof of SIR loop inlining, demotion, `cmov`, direct `dlr` ALU, SSE2 copy, & linear `vector-assoc`

## Scope

[`SirInlineCopy.lean`](SirInlineCopy.lean) formalizes and verifies the Wave 7 `x86_64-linux` lowering and backend optimizations in pure Lean 4 Core (`v4.21.0`), with zero `sorry` and zero custom axioms:

- **SIR loop/call inlining disjointness & forwarding (`inl_slot_disjoint`, `inl_temp_disjoint`, `inl_c0_margin`, `immutable_param_forwarding_equiv`)**: proves remapped local slots (`ns_f + s_g`) and temps (`cb + gt`) are strictly disjoint from live caller state and stay strictly above `c0` (`dpEff ≥ 48`, limit `46`), and immutable param forwarding (`skip-lget?` / `Lmap`) preserves behavior.
- **`RAX`/`R10` demotion & single-use stack `OP-LSET + OP-LGET` elision (`demote_rax_r10_preserves`, `lset_lget_fuse_equiv`)**: proves spilling `%rax` into `%r10` preserves temp state, and eliding dead single-use `let` stack stores (`wcnt = 1 ∧ rcnt = 1`) preserves observable return values.
- **Diamond A branchless `cmov` (`diamond_a_cmov_equiv`)**: proves branchless conditional move selection equals conditional branch evaluation for all `Int` operands.
- **Direct-to-`dlr` `OP-BIN + OP-LSET` fusion (`bin_lset_direct_reg_equiv`)**: proves in-place register accumulation into callee-saved `dlr` equals temporary evaluation plus assignment.
- **SSE2 32B/8B copy & linear `vector-assoc -> vector-assoc!` (`sse2_copy_loop_equiv`, `linear_vector_assoc_equiv`)**: proves 4-word SSE2 `movdqu` loop + 1-word `movq` tail copies `dst[0..n-1] == src[0..n-1]`, and mutating a unique-owner freshly allocated handle in-place (`slot 208`) is observationally equivalent to cloning (`slot 184`).

## Reproduce

```sh
cd proofs/sir-inline-copy
lake build
lean -DwarningAsError=true SirInlineCopy.lean
```
