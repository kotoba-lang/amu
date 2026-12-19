# ADR-0426: loop rotation on the x86_64 backend (KOTOBA-1045 amu-s4 lever 3)

- Status: **accepted** (2026-12-19). Each open design choice was decided by score under `design-decision-policy.mts`,
  and the highest total was implemented. No choice tied, and `routeGate` returned no owner route.
- Date: 2026-12-19
- Tracking: KOTOBA-1045, gap node `amu-s4-opt-regalloc-release-cli-qual` (lever 3). The node stays open.
- Follows: ADR 0422 (lever 1) and ADR 0423 (lever 2). The owner ordered the miscompile fix (ADR 0425) before this
  lever (item 1172).

## Context

A Kotoba loop is usually `(loop [..] (if TEST exit (recur ..)))`. On x86_64 the test sits at the loop head and the
`recur` jumps back to it. Each iteration therefore runs `jmp head`, then the test's `cmp` and a taken `jcc` into the
body. In edn-fir's inner loop (23 instructions) that is one extra taken branch per iteration.

The handoff named two parts for lever 3: the vector cache pointer and length in registers, and loop rotation. The
vector cache today lives in stack slots (`[rbp+cp]`, `[rbp+cp-8]`). In the hot loops measured, rbx and r12 to r15 are
all held by locals, so a register cache needs a change to the local allocator.

## Decisions

The weights are the canonical design-default weights; the deciding agent did not set them. The scores and their
evidence are recorded in gap-toc.

| choice | decided | total | others | left open |
|---|---|---|---|---|
| lever 3 scope | loop rotation now; the register vector cache as its own later lever | 122 | the register cache first 111; both in one change 110 | 110 |

## What changed

`seed/70-x86_64-linux.kotoba`, `xg-code-run`, `OP-BR`:

- A back edge is a jump to a label whose code is already emitted. If that label starts with a loop test (two `LGET` /
  `CONST`, an integer `CMP` of them and a `BRZ` / `BRNZ` on its result), the test is emitted again in place of the
  jump: `cmp; jcc body; jmp past-test` (`xg-rot-ci`, `xg-rotate`).
- The repeated bytes must equal the label's own bytes, with exactly one fixup of the same kind and target at the
  same offset (`xg-rot-same?`). If they differ, the bytes and the fixup are rolled back and the plain `jmp` is
  emitted. Equal bytes run the same instructions the jump would reach, so the rotation does not change behaviour.
- Forward jumps, and other backends, are unchanged.

## Measurements (gad, x86_64)

- All 19 Embench binaries change, and each one still returns its expected result.
- edn-fir's inner loop now ends `sub $1, r11; jl trap; cmp $0x10, r8; jne body; jmp exit`.

Embench, 19 workloads against `clang -O2` (`abelf2`, pinned to one core; the order of the two amu sets and C rotates
every round and reverses every other round; median wall time per workload). gad was busy: one-minute load 7 to 13.

| run | before (ADR 0425 tree) | loop rotation |
|---|---|---|
| 15 rounds | 1.7543 | 1.7248 |
| 41 rounds | 1.7488 | 1.7231 |
| 41 rounds | 1.7651 | 1.7340 |

- Down in every run: picojpeg-dct (about −20 %), sglib-hash (about −8 %), tar-cksum (about −5 %).
- Up by 1 % to 3 % in every run: aha-mont64, shellsort, sha256-mix and huff-freq. Their exit path runs the same
  instructions as before, so this is read as a code layout effect; it is not explained here.

## Tests

The wave7 suite compiles four loops (a test against a local, against a constant, a `<` test whose true arm recurs,
and nested loops) for x86_64.

- `c16`'s `cmpq $0x10` appears twice, and the repeated one branches backwards into the body.
- On gad the program returns 4950124005120.
- On the compiler without the rotation the test sees one `cmpq $0x10` and fails.

Mutants, each built as a Mac compiler and run against the test, both killed:

- the jump past the test lands one byte late: the program crashes on gad;
- the repeated `jcc` inverted: the byte check rolls it back, and the test sees one compare.

## Boundary

- This is a measurement on one shared, busy host. It is not an official Embench score and not a ranking.
- The register-resident vector cache is not part of this change.

## Safety bar (2026-12-19)

- Repin: on the ADR 0425 tree, PASS_ALL_PINS_FIXED_POINT after 3 rounds. After merging main 9ec84d66 (amu#1974),
  PASS_ALL_PINS_CURRENT. No capacity changed, so rule 32 was not invoked.
- The six Mac safety checks pass. The wave1, wave6, wave7 (22/22, with gad required) and wasm32 suites pass.
- F1=F2=F3:
  - Mac: container 40c422e6, root 2702fb54;
  - gad x86_64: three equal generations 35ea1466.
- The merged compiler builds the 19 Embench binaries byte for byte as the measured set.
- Table headroom on gad: TOK 136777, NODE 128236, FN 1329 (the lower of the two largest builds).
- The amu-s3 (Android 17 VM dlopen) and amu-s5 (DWARF / DefCID cache produce and consume) live receipts were resealed
  on gad 35ea1466.
- Receipt: `docs/qualification/kotoba1045-s4-rotation-f1-f2-f3-fixedpoint-20261219.json`.
