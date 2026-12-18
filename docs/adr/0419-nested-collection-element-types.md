# ADR-0419: nested collection element types and an :any predicate (KOTOBA-1045)

- Status: **accepted** (2026-12-18). Each open design choice was decided by score under `design-decision-policy.mts`.
  The highest total was implemented. No choice tied, and `routeGate` returned no owner route.
- Date: 2026-12-18
- Tracking: KOTOBA-1045. It closes gap node `amu-nested-collection-element-types` (kotoba-lang
  `docs/stack-maturity-osdk/gap-toc.mts`, added by kotoba-lang#998). That node is the last prerequisite of lang-s1.
- Follows: ADR 0417 (generic completion).

## Context

On amu 6c39b767, every nested collection element type and every fn type with an `:any` parameter was refused
with E2105 (kotoba-lang `docs/evidence/kotoba-1045-k987-nested-element-types-20261218/receipt.json`). The refused
types were:

- `[:set [:map :keyword :i64]]`
- `[:set [:vector :i64]]`
- `[:vector [:map ..]]`
- `[:fn [[:any] :bool]]`

As a result, clojure.set's relational half (sets of maps) had no spelling, and Q9 `kotoba.set` stayed `:blocked`.

## Decisions

The weights are the canonical design-default weights; the deciding agent did not set them. Each choice's gain is
the measured maturity gain of the node. The scores and their evidence are recorded in gap-toc.

| choice | decided | total | second | total | left open |
|---|---|---|---|---|---|
| `[:vector T]` for other T | the same type as `[:list T]` | 126 | a new `:vector` type constructor | 121 | 110 |
| `[:fn [[:any] :bool]]` | the defn becomes generic | 126 | erase `:any` to a machine word | 119 | 110 |
| collections as set items | one level, compared word by word | 125 | recursive structural compare | 120 | 110 |

The third choice had one more option, comparing items by reference. It scored 111: with it, two equal maps built
separately would both stay in the set.

## What changed

### `seed/21-check.kotoba`

- **`[:vector T]`.** Before this change, a two-element `[:vector X]` was always read as an R6D tuple. Now, when X
  is a keyword or a constructor form, it is an element type:
  - `[:vector :i64]` is `:vector-i64`;
  - `[:vector :f64]` is the f64 vector;
  - any other T is `[:list T]`, which has the same runtime vector of words.

  `[:vector [:i64 :i64]]` keeps its tuple meaning.
- **`:any` in a fn parameter type.** A `[:fn [[:any ..] R]]` parameter makes the defn generic, as an `[:set :any]`
  parameter does under ADR 0417.
  - At each call, the defn is specialized at the passed fn's parameter types, through `fn-ref` or a fn literal.
  - When no call specializes it, the defn is checked by the element-type trials. A poly fn type takes the trial's
    element type in place of `:any`.
- **Set items.** A set item may also be a collection whose words are keyable (i64, bool, keyword, string, symbol):
  - `:vector-i64`;
  - `[:list K]`;
  - `[:map K K]`.

  Only one level of nesting is allowed. Order-observing heads on such a set (`typed-set-nth`) are refused with
  E2105, as they are for keyword sets. Sets as set items and deeper nesting stay E2105.

### `seed/30-lower.kotoba`

- `lw-md` sets bit 64 when a set item is a collection. Bit 128 marks a collection whose even words are strings,
  and bit 256 one whose odd words are strings.
- `lw-eqm` and `lw-ltm` compare such items in inline loops, with no FUEL. Lowering uses them wherever it compared
  set items: scan, insert, delete and set equality.
  - Equality: same count, then every word equal. A string word is compared by bytes.
  - Order: by count, then by the first word that differs.
  - Maps are kept sorted by key, so two equal maps have equal words.
- The loops use three compare slots after the function's own slots. `lw-fn2` widens the FN record to cover them,
  and the interpreter frame size follows `FF-NSLOTS`.
- `lw-upd` now tests the disj bit (16) directly. Before, it tested `md < 16`, which is false once bit 64 is set.

## Measurements (Mac candidate compiler, executables run on gad)

| probe | expected | result |
|---|---|---|
| `[:set [:vector :i64]]`: 5 items, 1 duplicate, `contains?` | 411 | 411 |
| `[:set [:map :keyword :i64]]`: `{:a 1 :b 2}` = `{:b 2 :a 1}`, conj, disj | 1232 | 1232 |
| `[:set [:list :string]]` and `typed-set-equal` on vector items | 121 | 121 |
| `[:vector [:map :keyword :i64]]`: count of each map | 3 | 3 |
| `[:fn [[:any] :bool]]` with `(fn-ref big?)` on `#{1 2 3}` | 2 | 2 |
| `[:fn [[:any] :bool]]` with `(fn-ref long?)` on `#{"a" "bb" "ccc"}` | 2 | 2 |

- Refusals (E2105): `[:set [:set :i64]]`, `[:set [:vector [:vector :i64]]]`, `typed-set-nth` on
  `[:set [:vector :i64]]` and `[:set [:map :keyword :f64]]`.
- The wave7 suite runs every probe above through `bin/amu`.
