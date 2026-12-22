# ADR-0423: Fold a pure and / or test of a recur select (KOTOBA-1045 s4, second lever)

- Status: **accepted** (2026-12-19). The lever was chosen by score under `design-decision-policy.mts`; the highest total
  was implemented. No choice tied, and `routeGate` returned no owner route.
- Date: 2026-12-19
- Tracking: KOTOBA-1045, gap node `amu-s4-opt-regalloc-release-cli-qual`. The node stays open. Follows ADR 0422
  (lever 1, amu#1971).

## Context

After lever 1, hardware counters on gad (`perf stat`, amu against `clang -O2`) showed branch misses far above C on two
workloads:

| workload | cycles amu / C | branch misses amu / C |
|---|---|---|
| huff-freq | 3.27 | 98.6 (1.01 M against 11 k) |
| nsichneu-net | 1.95 | 238 (1.22 M against 5 k) |

At about 15 cycles per miss, the misses explain roughly 15 M of huff-freq's 39 M excess cycles. They sit in the test
`(and (not= i skip) (> val 0) (< val best-v))` of `find-min-idx`. The lowering emits one branch per operand of an
`and` / `or`, and the first two operands follow the data.

A first candidate lowered every `and` / `or` of 2 to 4 pure compares as a bitwise fold. It was measured on gad
against lever 1 (7 rounds): the geomean went from 1.777 to 1.776. huff-freq improved (0.876), but nsichneu-net
(1.077), tar-cksum (1.034) and shellsort (1.028) lost. Those chains had predictable branches, and the x86 backend's
own short-circuit threading and `cmov` diamonds were stronger for them.

## Decision

| lever | total |
|---|---|
| fold a pure and / or only as the test of an `if` whose arms are both `recur` | **122** |
| vector base and length of the vector cache in registers | 111 |
| leave open | 110 |
| inline calls past the 48-temp limit | 108 |
| fold every pure and / or | 107 |
| SIMD vectorization | 103 |

The weights are the canonical design-default weights. The scores and their evidence are recorded in gap-toc
(`kotoba-1045-amu-s4-second-lever`).

## What changed

`seed/30-lower.kotoba`:

- An operand is **pure** when it is an integer compare (`=`, `<`, `>`, `<=`, `>=`, one SIR `CMP`) of two atoms
  (a local, an integer literal or a constant), or `not` of a pure operand (`not=` reaches the lowering as
  `(not (= ..))`). A pure operand reads only locals, has no effect, cannot trap, charges no fuel and yields 0 or 1.
- `lw-if` lowers its test through `lw-test`. When the test is an `and` / `or` of 2 to 4 pure operands and both arms
  of the `if` are `recur`, the operands are evaluated in order and folded with `BIN AND` / `BIN OR`; the `if` then
  branches once on the folded value.
  - Each operand is 0 or 1, so the fold yields the value the short-circuit chain yields.
  - No operand can trap or charge fuel, so evaluating all of them is not observable.
- Every other `and` / `or` keeps the short-circuit lowering, so its code is unchanged.

The change is in the shared lowering, so every backend sees the folded SIR for this shape.

## Measurements (gad, x86_64)

- Of the 19 Embench binaries, only huff-freq changed; the other 18 are byte-identical to lever 1's.
- Every workload exits with the same value as before.
- huff-freq, `perf stat`, three interleaved pairs of 11 runs: 58.4 M → 49.7 M cycles (0.851×), branch misses
  1.01 M → 0.51 M.

Embench, 19 workloads against `clang -O2`, all three compilers in one run (`abelf2`, 15 rounds, pinned to one core,
started at one-minute load 2.44; the order of the three amu sets and C rotates every round and reverses every other
round; median wall time per workload):

| compiler | geomean amu / clang |
|---|---|
| before ADR 0422 | 1.7889 |
| ADR 0422 (lever 1, amu#1971) | 1.7650 |
| **ADR 0423 (this lever)** | **1.7488** |

- huff-freq: 2.935 → 2.547.
- The 18 unchanged binaries moved by −2.5 % to +2.4 % between the lever 1 and lever 2 columns, which is the noise of
  this host. An earlier A/B with a fixed run order (A, B, then C each round) gave 1.7709 → 1.7718 for the same pair,
  with identical binaries moving up to +4.5 %; that harness is replaced by the rotating one for this reason.
- The rotating run puts lever 1 at 1.7889 → 1.7650. ADR 0422's fixed-order run gave 1.819 → 1.789.

## Tests

The wave7 suite runs a program with an `and` of `not=` / `>` / `<`, an `or` of `<` / `>`, and an `and` of `not` /
`>`, each as the test of a recur select, and checks its value (3622).

## Boundary

- This is a measurement on one shared host. It is not an official Embench score and not a ranking.
- Only `if` tests whose arms are both `recur` change; other `and` / `or` chains keep their code.

## Safety bar (2026-12-19)

- Repin on main eac9068b (amu#1971): PASS_ALL_PINS_FIXED_POINT after 2 rounds, then PASS_ALL_PINS_CURRENT. No
  capacity changed, so rule 32 was not invoked.
- The six Mac safety checks pass.
- Test suites pass: wave1, wave6 x86 frontend, wave7 (19), wasm32-float, wasm32-matrix and wasm32-wasi.
- F1=F2=F3:
  - Mac root 67b19688, container 86d7e1b9;
  - gad x86_64 fadafd2f, three equal generations.
- Table headroom on gad, kir-execution-compiler: TOK 138025, NODE 129213, FN 1337.
- The amu-s3 and amu-s5 live receipts were resealed on gad against fadafd2f.
- Receipt: `docs/qualification/kotoba1045-s4-andor-f1-f2-f3-fixedpoint-20261219.json`.
