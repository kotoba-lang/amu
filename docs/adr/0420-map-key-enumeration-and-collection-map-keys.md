# ADR-0420: map key enumeration and collection map keys (KOTOBA-1045)

- Status: **accepted** (2026-12-18). Each open design choice was decided by score under `design-decision-policy.mts`.
  The highest total was implemented. No choice tied, and `routeGate` returned no owner route.
- Date: 2026-12-18
- Tracking: KOTOBA-1045. It closes gap node `amu-map-key-enumeration-and-map-keys` (kotoba-lang
  `docs/stack-maturity-osdk/gap-toc.mts`, added by kotoba-lang#1003). That node is the last prerequisite of lang-s1.
- Follows: ADR 0419 (nested collection element types).

## Context

The Kotoba worker probed amu 4ebbe9a7 (kotoba-lang#1003). Two gaps blocked clojure.set's relational half:

- Keys of a keyword map could be listed only for the exact spelling `[:map :keyword :string]`.
  - `typed-map-keys` on `[:map :keyword :i64]` or `[:map :keyword :keyword]` was E2105.
  - `(keys m)` on any keyword map was E2104.
  - Without these, natural join, rename, rename-keys and join with a key map had no spelling.
- A map key could not be a collection. So `[:map [:map :keyword :string] [:set [:map :keyword :string]]]`, the shape
  `clojure.set/index` returns, was E2105.

## Decisions

The weights are the canonical design-default weights; the deciding agent did not set them. Each choice's gain is
the measured maturity gain of the node. The scores and their evidence are recorded in gap-toc.

| choice | decided | total | others | left open |
|---|---|---|---|---|
| order of keyword-map keys | the reference's printed order, through a library defn per value type | 126 | one generic defn over `[:map :keyword :any]` 120; the seed's hash order 114 | 110 |
| collection map keys | one level, compared word by word, as ADR 0419 set items | 126 | recursive structural compare 120 | 110 |
| enumerating collection keys | refused | 127 | allowed, in the seed's order 118 | 110 |

## What changed

### `seed/21-check.kotoba`

- **Keyword-map keys.** There is now one library defn per keyable value type:
  - `__r6-kwmkeys` for `:string`, unchanged;
  - `__r6-kwmkeys-i64`;
  - `__r6-kwmkeys-bool`;
  - `__r6-kwmkeys-keyword`;
  - `__r6-kwmkeys-symbol`.

  Each returns the keys as `[:list :keyword]`, in the reference's printed (UTF-16) order.
  - `(typed-map-keys [:map :keyword V] m)` desugars to the defn for V.
  - `(keys m)` on a `[:map :keyword V]` desugars to the same defn, chosen by m's checked type.
  - The library is included when the module names `typed-map-keys` on a keyword map, or names `keys` and spells
    `[:map :keyword ` somewhere.
- **Collection map keys.** A map key may be a collection whose words are keyable, under the same rule as an ADR 0419
  set item:
  - `:vector-i64`;
  - `[:list K]`;
  - `[:map K K]`.

  Only one level of nesting is allowed.
- **Enumerating collection keys** stays refused, because the reference defines no order for such keys. That
  covers `typed-map-keys` / `typed-map-vals` (E2105) and `keys` / `vals` (E2104). Lookups and updates work: `get`,
  `contains?`, `assoc`, `dissoc` and `count`.

### `seed/30-lower.kotoba`

- `lw-md` now gives a map's key the same composite bits it gives a set item (64, 128, 256). Key scan, insert,
  delete and equality therefore use the ADR 0419 compare loops.
- `lw-equal` decided whether a map's value was a string by testing `md > 7`. It now tests bit 8, because a key with
  composite bits also made `md > 7` true.

## Measurements (Mac candidate compiler, executables run on gad)

| probe | expected | result |
|---|---|---|
| `keys` / `typed-map-keys` of `{:zeta 1 :beta 2 :alpha 3 :mid 4}`: count, and order `:alpha :beta :mid :zeta` | 9111 | 9111 |
| keys of `[:map :keyword :keyword]`, `[:map :keyword :bool]` and `[:map :keyword :symbol]` | 111 | 111 |
| index shape: equal map keys built in another order, `assoc`, `contains?`, `get` | 223 | 223 |
| walk `[:map :keyword :i64]` by its keys with `get` | 3 | 3 |

- Refusals: `keys` on a map with map keys (E2104); `typed-map-keys` on a map with vector keys and a two-level
  collection key (E2105).
- Out of this node's scope and unchanged: `typed-map-vals` on keyword maps stays E2105. The wave7 suite runs every
  probe above through `bin/amu`.

## Safety bar (2026-12-18)

- Repin: merge of origin/main 4ebbe9a7, PASS_ALL_PINS_FIXED_POINT after 2 rounds, then PASS_ALL_PINS_CURRENT. No
  capacity changed, so rule 32 was not invoked.
- The six Mac safety checks pass.
- F1=F2=F3:
  - Mac root cf7c3f99, container 65d42851;
  - gad x86_64 ac312b0f, three equal generations.
- Table headroom on gad, kir-execution-compiler: TOK 139843, NODE 130635, FN 1360. Every one is above its floor.
- The amu-s3 and amu-s5 live receipts were resealed on gad against ac312b0f.
- Receipt: `docs/qualification/kotoba1045-map-keys-f1-f2-f3-fixedpoint-20261218.json`.
