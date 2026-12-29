# KOTOBA-963 · Lean proof of folding the sum of two i64 constants

- **Proves:** Replacing the sum of two i64 constants with its value keeps the results that are still needed, the fuel and the traps.
- **Compiler code:** [`lw-sfa-*`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/30-lower.kotoba#L1895-L1930), which every compile runs through [`lw-sfa-run`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/30-lower.kotoba#L2103).
- **CI checks that they match:** Yes. The compiler code comes from [`rules.json`](../constant-folding/rules.json), the Lean rule is translated from the compiler code, and CI fails if they differ.

## Compiler path

`(+ x y)` for two i64 literals becomes three records in SIR, the compiler's internal form: `CONST t x`, `CONST (t+1) y`,
`BIN BOP-ADD t`. After lowering, [`lw-run`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/30-lower.kotoba#L810) calls [`lw-sfa-run`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/30-lower.kotoba#L2103) in every compile. It replaces
the three records with `CONST t (x+y)`, and keeps `CONST (t+1) y` when that value may still be used.

The later ARM64 stage T2 has its own fold for constant operands that only appear there
([`t2-gvn-vals`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L21429), [`t2-foldable?`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L21445), [`t2-foldk`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L21455)). The proofs in [`constant-folding`](../constant-folding/) cover it.
An earlier version of this page described the proof as covering T2. Since `lw-sfa-run` was added, a sum of two literals is
folded before T2, so the [native witness](witness.kotoba) no longer shows T2's fold.

## Model and boundary

[`Fold.lean`](Fold.lean) models the rule on values with unique names (SSA). `accepts` checks a contiguous slice of one block containing two
constant definitions and their add, with distinct SSA IDs for the two
operands and result. The candidate binds the same logical result ID to the
modular sum. The model includes a
definition in the proposed slice whenever its value is live out. Leaving
out an unobserved definition models that it needs no materialization for
these observations.

- `add_mod` states that the unsigned representation of the `BitVec 64`
  sum is `(x.toNat + y.toNat) % 2^64`. The candidate computes the bit
  pattern by converting the unbounded sum back to 64 bits.
- `accepts_sound` quantifies over every incoming SSA value map, fuel
  amount, and opaque context. Accepted slices leave equal live-out values,
  fuel and context. `continuation_sound` lifts that equality to every
  continuation whose observation depends only on those components or the
  trap observation.
- Region selection assumes checked SIR, valid SSA IDs and a single entry
  before the first definition. `live` must cover every outgoing SSA value
  used on any continuation path, including through local aliases and PHI
  inputs. Overwriting a SIR temporary ends that temporary's binding. Its
  previous SSA value may stay live through an alias. Branches, returns,
  and values that affect later traps or fuel charges are included. The
  checker consumes these facts as input. CFG, dominance and live-out
  extraction from compiler bytes are outside the model.
- A constant or `BOP-ADD` neither charges fuel nor traps. The checker
  rejects windows containing a fuel charge or trap and candidates that
  introduce either. Any fuel charges and traps outside the slice stay at
  their original boundaries. The model observes remaining fuel, whether
  execution reaches the exit, and exhaustion or explicit trap codes. On a
  trap it exposes fuel and opaque context without temporary values. Lean
  models fuel as a logical remaining budget. Native fuel publication,
  signal details, fault PCs, execution timing and physical registers are
  outside the observation.

The proof assumes that the real values, block boundary and live-out facts
are represented correctly. It covers the checked literal slice only. The
search for unused values ([`lw-sfa-rhs-live?`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/30-lower.kotoba#L2002)), the loop that rewrites the
records ([`lw-sfa-pass-opt`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/30-lower.kotoba#L2047)), T2, other optimizations and machine-code
emission are outside this proof.

## Reproduce

With Elan available, run the same kernel check as CI from this directory.
The `lean-toolchain` file selects Lean `4.21.0` (commit `6741444a63ee`).
The [independent workflow](../../.github/workflows/sir-i64-add-proof.yml)
also checks the SHA-256 of the Linux release archive. The proof imports
Lean's bundled `Init` library and uses kernel-checked `decide` examples.

```sh
cd proofs/sir-i64-add
lean --version
lean -DwarningAsError=true Fold.lean
```

This checks signed overflow (`0x7fffffffffffffff + 1`), full wrap
(`0xffffffffffffffff + 1`), keeping a live right operand, and rejection of
an incorrect sum, dropping a live operand, and crossing fuel or trap
instructions. `#guard_msgs` checks the output of `#print axioms`.
`add_mod` depends on `propext`. `accepts_sound` and `continuation_sound`
depend on `propext` and `Quot.sound`, both from Lean. Warnings are errors.

On Apple Silicon, from the repository root, `bin/amu run proofs/sir-i64-add/witness.kotoba` prints `42`.

## KOTOBA-964 · Shared specification and native SIR reconciliation

The entry `sir-i64-add` (`v1`) under `windows` in [`rules.json`](../constant-folding/rules.json) is the one source of this rule.
[`generate_rules.py`](../generate_rules.py) writes, and with `--check` compares:

1. The generated native Kotoba predicate (`lw-sfa-before-ok?`, `lw-sfa-after-dead-ok?`, `lw-sfa-after-live0-ok?`, `lw-sfa-after-live1-ok?`, `lw-sfa-after-ok-at?`, `lw-sfa-accepts-at?`) inside [`seed/30-lower.kotoba`](../../seed/30-lower.kotoba).
2. Its translation into Lean (`lw_sfa_before_ok` … `lw_sfa_accepts_at`) inside [`Fold.lean`](Fold.lean).

The predicates `rawBeforeOk`, `rawAfterOk` and `rawAccepts` say by hand what must be checked. `lw_sfa_accepts_at_raw` proves that the translated compiler code checks all of it, and that the window does not reach past the end. `lw_sfa_accepts_at_sound` joins this with the theorems below.

[`Fold.lean`](Fold.lean) proves the correspondence theorems `rawAccepts_implies_accepts`, `rawAccepts_sound`, and `rawAccepts_continuation_sound` (axioms strictly `[propext, Quot.sound]`, zero `sorry`/`admit`), lifting `rawAccepts` on raw 4-word SIR records directly to `SirI64Add.accepts_sound` and `SirI64Add.continuation_sound`.

In `seed/30-lower.kotoba`, `lw-sfa-run` runs inside `lw-run` on the actual SIR passed to downstream codegen:
- Only accepted rewrites are applied; non-applicable candidates (including non-constant operands, non-`BOP-ADD`, and windows crossing `OP-FUEL` or `OP-TRAP`) and rejected proposals preserve the original SIR verbatim.
- Conservative local forward liveness (`lw-sfa-rhs-live?`) determines whether `t+1` is provably dead (`folded [3]` → `[CONST t sum]`) or potentially live (`folded [2, 3]` → `[CONST (t+1) y, CONST t sum]`).
- Every applied site is independently re-read from `M` and verified; any mismatch (`verified != accepted` or `rejected != 0`) fails closed.
- Optional `--sir-proof-receipt <path>` on `--target x86_64-linux --format static` emits a deterministic JSON receipt (`amu.sir-i64-add-receipt.v1`) with rule version, `specTag`, 128-bit `inputSirId`/`outputSirId`, accepted/verified/rejected/notApplicable counts, and a 128-bit `receiptDigest`, without altering compiler output bytes.
- Normal native build, bootstrap, and runtime require **no Lean, Lake, or SAT solver**.

Native positive/negative verification (including mutated instructions/opcodes, mutant compiler refusal, cross-sequence receipts, missing verification, and native nanosecond check timing) runs via `scripts/seed/check-sir-i64-add-verify.py` and `seed/tests/sir-i64-add-verify.kotoba`.

## KOTOBA-965 · Native `x86_64-linux` selfbuild qualification

`scripts/seed/check-sir-i64-add-selfbuild.py` qualifies the rule on the existing `x86_64` Linux native selfhost path:
- Verifies consecutive selfbuild generations (`G1 → G2 → G3` on `seed/FULL-MANIFEST` and `S1 → S2 → S3` on `seed/X86_64-LINUX-SELFHOST-MANIFEST`) reach an exact byte-for-byte fixed point with `>= 1` real rule applications and `100%` check parity (`accepted == verified`, `rejected == 0`).
- Fails closed on applied/verified mismatch, corrupted receipt JSON/digest, missing receipt, cross-sequence receipt, or zero applications.
- Records same-host, same-input baseline vs candidate compile/check time, output size, runtime output and execution latency, and observable `fuel` / `arena` (`:vector-descriptors`) / `refusal` parity.
- **Explicit guarantee boundary**: SIR→SIR semantics preservation for `sir-i64-add` only. Graph reduction equivalence and SIR→machine-code semantics preservation remain separate future verification targets.
