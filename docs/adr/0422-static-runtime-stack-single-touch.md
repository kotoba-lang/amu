# ADR-0422: One touch grows the static runtime stack (KOTOBA-1045 s4, first lever)

- Status: **accepted** (2026-12-18). The lever was chosen by score under `design-decision-policy.mts`; the highest total
  was implemented. No choice tied, and `routeGate` returned no owner route.
- Date: 2026-12-18
- Tracking: KOTOBA-1045, gap node `amu-s4-opt-regalloc-release-cli-qual` (kotoba-lang
  `docs/stack-maturity-osdk/gap-toc.mts`). The node stays open: this is its first lever.

## Context

The node asks for the gad Embench geomean against `clang -O2` to fall, one measured lever at a time. Before choosing a
lever, each named candidate was measured on gad (x86_64 static, the 19-workload corpus):

- **In-place updates of provably dead vectors.** An upper bound was taken by rewriting the four hot `vector-assoc`
  sites (shellsort, huff-freq, sglib-hash, qrduino-gf) to `vector-assoc!` by hand. Geomean 1.7617 → 1.7979: no gain
  within the noise (identical binaries vary by about ±10 % per workload on the shared host).
- **SIMD vectorization and inlining past the 48-temp limit.** `perf stat` shows amu running 1.32× to 14.65× the
  instructions of clang but only 1.01× to 3.21× the cycles. Both levers cut instructions in hot loops. Each is a large
  backend change, and their gain could not be bounded by a hand rewrite.
- **Startup.** An empty amu program takes 0.405 ms against 0.199 ms for an empty C program, with 246 page faults
  against 49. 97.6 % of the faults come from one loop in `kxrt-limits`, which pre-touches every 4 KiB page of the
  stack budget. The Embench workloads run for a few milliseconds each, so the fixed 0.2 ms is a visible share of
  every ratio. Removing it was estimated to bring the geomean from 1.76 to about 1.69.

## Decision

| lever | total |
|---|---|
| startup: one stack touch in place of one per page | **119** |
| inlining past the 48-temp limit | 108 |
| SIMD vectorization | 103 |
| in-place updates of dead vectors | 100 |
| leave open | 110 |

The weights are the canonical design-default weights. The scores and their evidence are recorded in gap-toc
(`kotoba-1045-amu-s4-first-lever`).

## What changed

`seed/76-x86_64-static-rt.kotoba`, `kxrt-limits`: the runtime still sets `RLIMIT_STACK` to the budget first and
`RLIMIT_AS` to 64 MiB after. Between the two it now loads one byte at the lowest page of the budget
(`sp - floor((stack - 64 KiB) / 4 KiB) * 4 KiB`) instead of one byte from every page down to it.

- The kernel extends the stack mapping down to the faulting address in that one fault. The pages in between are then
  inside the mapping, and a first use of one is an ordinary fault, which `RLIMIT_AS` does not refuse.
- The budget contract is unchanged: the same `KEXE_STACK_BYTES` parse, the same limits, the same refusal of a stack
  that outgrows the budget.
- `seed/77-aarch64-static-rt.kotoba` keeps its per-page loop. Its route is not part of the gad x86 measurement and
  was not qualified here.

## Measurements (gad, x86_64)

| program | before | after |
|---|---|---|
| empty `main`, page faults | 246 | 8 |
| recursion depth 3000, default budget | exit 184 | exit 184 |
| recursion depth 6000, default budget | trap | trap |
| recursion depth 6000, `KEXE_STACK_BYTES=4194304` | exit 112 | exit 112 |

Embench, 19 workloads, interleaved A/B against `clang -O2` (11 rounds, pinned to one core, started when the one-minute
load was 2.79; times in ms, median per workload):

- **Geomean of amu / clang time over the 19 workloads: 1.819 before, 1.789 after** (−1.7 %).
- 18 of the 19 workloads are equal or faster; primecount is 1.001 (B/A ranges from 0.923 to 1.001). The largest
  gains are aha-mont64 (0.923) and shellsort (0.938).
- The estimate of 1.69 made from the empty-program time did not hold. The workloads' own page faults and
  cache warm-up are not removed by this change, only the stack pre-touch.
- The earlier baseline of 1.7617 was taken in a different window of the same shared host. Only the before and after
  of one interleaved run are compared here.

## Boundary

- This is a measurement on one shared host with the method above. It is not an official Embench score and not a
  ranking.
- Only the x86_64 static runtime changed.

## Safety bar (2026-12-18)

- Repin: merge of origin/main c8da87e3 (amu#1970), PASS_ALL_PINS_FIXED_POINT after 3 rounds, then
  PASS_ALL_PINS_CURRENT. No capacity changed, so rule 32 was not invoked.
- The six Mac safety checks pass.
- Test suites pass: wave1, wave6 x86 frontend, wave7 (18), wasm32-float, wasm32-matrix and wasm32-wasi.
- F1=F2=F3:
  - Mac root d608f330, container 140b8501;
  - gad x86_64 0af3171a, three equal generations.
- Table headroom on gad, kir-execution-compiler: TOK 138553, NODE 129625, FN 1344.
- The amu-s3 and amu-s5 live receipts were resealed on gad against 0af3171a.
- Receipt: `docs/qualification/kotoba1045-s4-startup-f1-f2-f3-fixedpoint-20261218.json`.
