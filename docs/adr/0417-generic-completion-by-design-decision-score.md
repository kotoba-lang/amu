# ADR-0417: generic completion, decided by DesignDecision score (KOTOBA-1045)

- Status: **accepted** (2026-12-18). Each item was decided by score under `design-decision-policy.mts`, and the
  highest total was implemented. No item tied, and `routeGate` returned no owner route.
- Date: 2026-12-18
- Tracking: KOTOBA-1045. It closes gap nodes `amu-frontend-heads` and `amu-generic-any-result` (kotoba-lang
  `docs/stack-maturity-osdk/gap-toc.mts`, decisions `kotoba-1045-amu-*`).
- Follows: amu#1951 (non-recursive :any results), amu#1959 (frontend heads, library generic export) and amu#1962
  (self-recursive :any results).

## Context

After amu#1962, six items stayed open on the two nodes:

1. A generic that no call specializes was never checked.
2. `:element-type-variable`: one definition over many element types, with the result tied to the element type.
3. A generic used as a value was refused (E2134).
4. In mutual recursion, a generic :any result was refused (E2126).
5. An entry module that exports a generic was refused (E2183).
6. `into` on a `[:set :keyword]` had no probe.

## Decisions

The weights are the canonical design-default weights. The deciding agent did not set them. Each item's gain is the
measured maturity gain of its node (Eng 6.59, Full 3.36). The scores and evidence are recorded in gap-toc.

| item | decided | total | second | total | left open |
|---|---|---|---|---|---|
| uncalled generic check | element-type set | 125 | fixed :i64 | 120 | 110 |
| :element-type-variable | element-settled :any | 125 | type variables | 115 | 110 |
| generic as a value | eta-expand at the expected fn type | 126 | message spelling only | 123 | 110 |
| mutual recursion | cycle-provisional | 126 | require concrete copies | 124 | 110 |
| entry-module export | refusal is intentional | 130 | fixed specializations | 122 | 110 |
| `into` on `[:set :keyword]` | probe | 130 | change the head | 126 | 110 |

## What changed in `seed/21-check.kotoba`

- **Uncalled generics.** After a successful check, `ck-gen-trials` visits each generic that has no specialization.
  It checks the generic in a scratch state at each element type in turn: `:i64`, `:symbol`, `:string` and
  `:keyword`. Each `:any` parameter is shaped as its collection over that element.
  - A trial snapshots FN-N, NODE-N, HEAP-TOP, the checker state, the scope and the refine and last words. Afterwards
    it restores them, so no specialization is kept or lowered.
  - The generic is admitted when one element type checks. Otherwise the `:i64` trial's own error is reported.
  - Inside a trial, `nth` over a keyword set is typed `:keyword` without the `__r6-kwsnth` library. That library is
    included only when the source names `[:set :keyword]`, and it costs about 16 KB of output.
- **Element-settled results.** A scalar :any result now has a provisional type. It takes the item type of the
  first `[:vector :any]`, `[:set :any]` or `[:list :any]` parameter. Before, it needed a parameter with the same
  poly code. `pick` over `[:vector :any]` therefore settles to `:i64` on `[7 8]`. Bare symbols in type positions
  stay reserved, so the grammar is unchanged.
- **Mutual recursion.** A call to a specialization that is still being checked (other than the current one) takes
  the same provisional type as a self call. Each body must then agree with the settled result: a branch of another
  type is refused with E2104.
- **Generic as a value.** `(fn-ref g)` in an argument whose parameter has a `[:fn [[P ..] R]]` type specializes `g`
  at `P`. A mismatched shape is refused with E2104. A mismatched arity is refused with E2134, and so is a
  `(fn-ref g)` with no expected fn type.
- **Entry export.** No change. An entry's caller is outside the program and needs one fixed interface. Libraries
  export generics (amu#1959). E2183 stays, and its reason is now recorded here.
- **`into` on `[:set :keyword]`.** No change. It already answered 3 for `(into #{:a} #{:b :c})` on amu 85fce332,
  and the case is now in the suite.

## Evidence

`scripts/seed/amu-wave7-engineering.test.mts` runs 7 positive cases and 6 refusal cases for these items, using
the public CLI. The former refusal `self_recursive_no_shape` is now the positive case `pick_recursive`.

## Measured cost

The measurements come from `check-token-headroom-native.cljc` on gad. "Before" is the amu#1963 compiler, "after" is
this tree.

| `kir-execution-compiler` x86_64-linux | before | after | floor |
|---|---|---|---|
| NODE headroom | 69540 | 68205 | 65536 |
| FN headroom | 1405 | 1390 | 256 |
| TOK headroom | 145446 | 143742 | 65536 |

- No capacity is raised.
- The 19 release-CLI Embench kernels compile to byte-identical wasm32-wasi modules before and after this change (19/19
  sha256 equal to `docs/qualification/kotoba1045-s2-wasm32-matrix-20261218.json`).

## Consequences

- Nothing changes for a program with no generic. The trials run only for generics with no specialization, and they
  leave no FN, SIR or output behind.
- `type-variables` (root ADR-2609113100 option A) is not adopted. Reopening it needs a new decision with new scores.
