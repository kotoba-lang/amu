# KOTOBA-964 · Lean 4 proof of SIR 64-bit masked shifts and bitwise identities

- **Proves:** Shift counts use only their low 6 bits, and the usual laws of and, or, xor and not hold.
- **Compiler code:** No compiler rewrite is modelled. [`gn-fold`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L2339) and [`gn-bin-imm`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L2390) rely on the shift rule.
- **CI checks that they match:** No. The rewrite checkers and the `admitsShiftHead` table in the Lean file are not compared with the compiler.

## Scope

[`ShiftBitwise.lean`](ShiftBitwise.lean) formalizes 64-bit masked shifts (`BOP-SHL = 8`, `BOP-USHR = 9`, `BOP-SSHR = 10`) and bitwise operations (`BOP-AND = 5`, `BOP-OR = 6`, `BOP-XOR = 7`) over `BitVec 64` matching `seed/00-ns.kotoba` and ADR-0412 (`amu#1929` shift audit: x86_64 `shl`/`shr`/`sar rax, cl` and AArch64 `lslv`/`lsrv`/`asrv`), in Lean 4 (`v4.21.0`), with zero `sorry` and zero custom axioms:

- **Masked shift semantics**: `toNat_and_63`, `sirShl_mask`, `sirUshr_mask`, `sirSshr_mask`, zero/64 identity theorems (`sirShl_zero`, `sirShl_64`, `sirUshr_zero`, `sirUshr_64`, `sirSshr_zero`, `sirSshr_64`), zero-LHS and all-ones arithmetic shift preservation (`sirSshr_allOnes`), and bounded shift composition (`sirShl_compose`, `sirUshr_compose`).
- **Bitwise algebra & De Morgan laws**: commutativity, associativity, idempotence, identity, absorption, involution (`not_not`), complements (`and_not_self`, `or_not_self`, `xor_cancel_right`), De Morgan laws (`demorgan_not_and`, `demorgan_not_or`), and distributivity (`and_or_distrib_left`, `or_and_distrib_left`, `and_xor_distrib_left`).
- **Fail-closed unmasked shift rejection**: `unmasked_shl_diverges`, `unmasked_ushr_diverges`, `unmasked_sshr_diverges` prove unmasked shifts diverge at `k = 64`; `admitsShiftHead` encodes the ADR-0412 surface admission table (refusing legacy Clojure aliases and non-literal or `>= 32` `i32` shift counts).
- **SIR evaluation & raw-record correspondence**: `acceptsFold_sound`, `continuationFold_sound`, `acceptsShiftMaskNormalize_sound`, `rawAcceptsShiftBitwise_implies_acceptsFold`, `rawAcceptsShiftBitwise_sound`, and `rawAcceptsShiftBitwise_continuation_sound`.

## Reproduce

```sh
cd proofs/sir-shift-bitwise
lake build
lean -DwarningAsError=true ShiftBitwise.lean
```
