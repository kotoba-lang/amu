# KOTOBA-1045: `nth`, `first` and `into` on typed sets (2026-12-18)

kotoba-lang/kotoba-lang#986 (merged `d0a5b1fe`) found that the seed checker refused `nth`, `first` and
`into` on a `[:set :keyword]`. kotoba-lang had to work around it with `typed-set-nth`. This change fixes
the cause in `seed/21-check.kotoba`. Tests: `scripts/seed/amu-wave7-engineering.test.mts`, Deliverable 1,
"accepts nth / first / into on typed sets".

## Root cause

- **`nth`.** `ck-g-res` typed `(nth s i)` on `[:set :i64]` and `[:set :string]`, but not on a keyword set.
  A keyword set stores its items in hash order. The reference orders keyword items by printed text, so
  the hash-order read was refused rather than returning a different item. The text-order reader already
  existed (`__r6-kwsnth`, library group kwo), but only `typed-set-nth [:set :keyword]` reached it.
- **`first`.** The only `first` was the library defn for `:document`, so any set was refused with
  `expected :document`.
- **`into`.** The only `into` was the library defn for `:vector-i64`, so any set was refused with
  `expected :vector-i64`.

## Fix

- `(nth s i)` with `s` a `[:set :keyword]` is checked as `(__r6-kwsnth s i)`. That is the item of text rank
  `i`, the same item the reference returns, and it traps past the end, like any `nth` past the end.
- `(first s)` with `s` a typed set is checked as the library generic `__r6-sfirst`, which is `(nth s 0)`.
  It returns the rank-0 item and traps when the set is empty.
- `(into a b)` with `a` and `b` typed sets of the same type is checked as the library generic
  `__r6-sinto`: `a` with every item of `b` added. The result has `a`'s type.
- The library pre-scan (`ck-r6b-scan`) appends these generics when the module's code spells an `nth`,
  `first` or `into` head together with a set: a `#{` literal or the keyword `:set`. With a keyword set
  (a `#{` whose first item is a keyword, or the keyword `:keyword`), it also appends the kwo group. The
  scan skips strings and comments. An earlier draft searched the whole text, and that pulled the groups
  into the compiler's own build through its string literals.
- Other arguments take the existing path. `(first d)` on a `:document`, `(into v w)` on `:vector-i64`
  and `typed-set-nth` are unchanged.

## Still refused

- E2104 when `into` gets sets of different element types, or a set and a vector.
- E2103 for `first` with the wrong arity.
- E2104 for `(nth s i d)` with a default on a set, or for a non-`:i64` index.
- E2104 when a caller uses the settled element type wrongly, for example `(+ 1 (first ks))`.
- E2104 for a keyword set whose type the module never spells: it is reached only through a type alias or
  through an imported signature. The pre-scan does not see such a set, so it stays refused as before.

## Evidence

- `repin-all-pins.cljc`: PASS_ALL_PINS_FIXED_POINT after 2 rounds, then `--check`: PASS_ALL_PINS_CURRENT.
  Core adoption was regenerated, because `21-check` is a core module.
- The six check-safety-*-macos checks pass, and so does PASS_NATIVE_TABLE_HEADROOM.
- `amu-wave7-engineering.test.mts` 8/8 and `run-release-cli-embench.test.mts` 16/16.
- F1=F2=F3 is recorded in `kotoba1045-setseq-f1-f2-f3-fixedpoint-20261218.json`:
  - Mac container: `1925cc8b380d93ec7d4b4330e69c1a564e14211356aafb3389b51b6f1b141a6b`
  - gad `bin/amu-linux-x86_64`: `d5aaac113127ed96c0eab23d323d73d693f12ea7931404c527725b93935840f9`

Not fixed here: `(first 5)` passes `check` and traps at run time. The pinned CLI before this change does
the same, so it is not a regression.
