# ADR-0425: a concrete export beside an uncalled generic export (KOTOBA-1045)

- Status: **accepted** (2026-12-19). Each open design choice was decided by score under `design-decision-policy.mts`,
  and the highest total was implemented. No choice tied, and `routeGate` returned no owner route.
- Date: 2026-12-19
- Tracking: KOTOBA-1045. It closes gap node `amu-exported-any-fn-param-generic-miscompile` (kotoba-lang
  `docs/stack-maturity-osdk/gap-toc.mts`). The owner ordered this fix before more amu-s4 work (item 1172, 2026-12-19).
- Follows: ADR 0417 (an uncalled generic is checked at an element-type set) and the project trailer of `seed/60-proj`.

## Context

The repro is in kotoba-lang `docs/evidence/kotoba-1045-k987-relations-20261218`, variant `sel-exported`. A library
exports the generic `sel` (a `[:fn [[:any] :bool]]` parameter) beside the concrete `ui`. On amu 3f4ab7b1 an importer
that calls only `(s/ui ..)` compiled and then never returned. With `sel` private, or public but not exported, it
printed 2.

Smaller libraries show two defects on main d2048c13. Each library exports `k [a :i64]` and a generic `g [x :any]`, and
the importer calls `(s/k 41)`:

| export order | main d2048c13 |
|---|---|
| `[k g]` | compiles; the program never returns |
| `[g k]` | refused `E2105 unsupported type ''` |

## Causes

1. **Stub order** (`seed/60-proj`). The importer's trailer appends one stub per import. A generic import has no
   clause; its stub is a source defn with its own FN record. `pj-c3` takes the first clause stub at
   `FN-N - nstub`, which holds only when the clause stubs are the last FN records. With `[k g]`, `g`'s stub came after
   `k`'s, so every clause stub was patched one FN late. `k`'s stub kept its placeholder body, a self call, and the
   importer's call looped.
2. **Words left past a rollback** (`seed/21-check`). The ADR 0417 trial of an uncalled generic clones and checks it,
   then rolls back the FN, node and heap marks. It did not zero what it wrote past them.
   - A module reset (`pj-reset`) zeroes only up to the marks.
   - A reader node (`rd-new`) sets only kind, token, aux, first and next.
   - So the library's trial left a clone's type in the node slot that the importer's parse gave `s/k`'s parameter
     vector. That vector read `NF-TYPE 1`, the variadic mark, and the call went to the variadic path: E2105.

## Decisions

The weights are the canonical design-default weights; the deciding agent did not set them. The scores and their
evidence are recorded in gap-toc. Leaving the defect open is not an option in these items: the owner chose to fix it
before more amu-s4 work (item 1172). This node carries no route points, so leaving it open would have scored 110.

| choice | decided | total | others | left open |
|---|---|---|---|---|
| fix or refuse | fix both causes in the compiler | 106 | a compile-time refusal of an importer of a generic export 100 | — |
| where the stale words are cleared | the trial zeroes what it wrote past its marks | 106 | every reader node clears all eight fields 103 | — |

## What changed

- `seed/60-proj.kotoba`: `pj-trailer` emits every generic stub (`pj-gen-pick?`, no clauses) before any clause stub, so
  the clause stubs are the last FN records again.
- `seed/21-check.kotoba`: `ck-gen-trial` zeroes the node words, FN records and heap words between the restored marks and
  the trial's own high-water marks (`ck-gen-zero`). This restores the invariant `nm-dp-new` states: no node past
  `MM-NODE-N` was written.

## Measurements (Mac arm64 public CLI of this branch)

| case | main d2048c13 | this change |
|---|---|---|
| receipt `sel-exported` | runs past 10 s (amu 3f4ab7b1) | prints 2 |
| `[k g]`, `g [x :any] :any` | runs past 5 s | prints 42 |
| `[g k]`, `g [x :any] :any` | E2105 | prints 42 |
| `[k g]`, `g [x :any] :i64` | runs past 5 s | prints 42 |
| `[k g]`, `g [x [:set :any]] [:set :any]` | runs past 5 s | prints 42 |
| `[k]` only | prints 42 | prints 42 |

- **Tests.** The wave7 suite (`links a concrete export beside an uncalled generic export …`) runs all six cases, each
  program under a 10 s limit.
- **Mutants.** Each was built as a full compiler and run against the new test, and each was killed:
  - the stub order reverted, with the trial zeroing kept: `[k g]` runs past the 10 s limit;
  - the trial zeroing dropped, with the stub order kept: `[k g]` is refused E2105.

## Boundary

- No language change. A generic export is still specialized in each importer at its own element type; an explicitly
  exported generic called across modules keeps its existing behavior.
- Not an amu-s4 measurement; no capacity changed.

## Safety bar (2026-12-19)

- Repin: on main 9d1d20f7 (amu#1973), PASS_ALL_PINS_FIXED_POINT after 1 round, then PASS_ALL_PINS_CURRENT. No capacity changed,
  so rule 32 was not invoked.
- The six Mac safety checks pass: boundaries, cross-module, determinism, omitted, vector-bounds and
  vector-write-bounds. The wave1, wave6, wave7 (21/21) and wasm32 suites pass.
- F1=F2=F3:
  - Mac: container 1a5c9a60, root 4f16ac2a;
  - gad x86_64: three equal generations cfb46485.
- Table headroom on gad: TOK 137536, NODE 128830, FN 1333 (the lower of the two largest builds).
- The amu-s3 (Android 17 VM dlopen) and amu-s5 (DWARF / DefCID cache produce and consume) live receipts were resealed
  on gad cfb46485.
- Receipt: `docs/qualification/kotoba1045-generic-export-link-f1-f2-f3-fixedpoint-20261219.json`.
