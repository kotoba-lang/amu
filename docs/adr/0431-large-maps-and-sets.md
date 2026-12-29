# ADR-0431: maps above 31 entries and sets above 32 items (KOTOBA-1086)

- Status: **accepted** (2026-12-25). Decided by score under `design-default@2026-12-18.2`; no choice tied and none
  needed the owner. The coordinating agent confirmed the three decisions.
- Date: 2026-12-25
- Tracking: KOTOBA-1086, parent KOTOBA-1066, amu#2012. Replaces the "maps stay bounded" part of decision D8 (KOTOBA-330).

## Context

A map was a sorted vector of at most 31 entries, a set one of at most 32 items. One more stopped the program. The limit
was invisible until the program ran, and words in a text or lines in a file pass it at once.

## Decisions

| Choice | Decided | Score | Others |
|---|---|--:|---|
| Storage above the limit | B+tree in key order, at most 8 per node, the whole changed path in one vector per version | 140 | one sorted array 116, one vector per node 113, hash trie 112 |
| Where the code lives | Kotoba text added to programs that use a map or set | 147 | machine code inline 103, functions in each runtime 82 |
| What stays limited | only a map or set written out in the source | 142 | no limit 100, a new fixed limit 94 |

Measured for the rejected storages: a hash trie needed 426 to 916 MB for 1,000,000 random keys, and it does not have the
key order that `keys`, `vals` and `nth` promise. A sorted array needed 766 MB for 10,000 random `assoc` and ran out of
memory at 20,000. One vector per node uses several of the 4,194,304 vectors of a run for each `assoc`. The chosen form
writes 67 words per `assoc` with ascending keys, 104 with descending and 100 with random ones.

## The rule: small or large

The number of items alone decides (`seed/SIR` `:r3-large`):

- **Small**: a set of 0 to 32 items, a map of 0 to 31 entries. The sorted vector as before.
- **Large**: everything above. The vector has at least 65 words; a small one never has more than 62, so the length tells
  them apart.
- A large map or set that shrinks **returns to the small form** at 31 entries or 32 items. So a small value has one
  form, however it was made.
- Two equal large values can have different trees. Equality and order compare the items, and skip parts that both share.

Large and small are never visible in a program, except in time and memory.

## When a program gets the code

The library is lowered only for functions that are called, and only in a module where a set or map can grow: it has
`assoc`, `conj` or `merge-with` on one, or it belongs to a project, where another module can pass it a large one, or it
exports a function that can receive one. Every other program is byte for byte what it was.

`definition-cids` and the other identity commands leave the library out. Identities of definitions do not change.

## Limits that stay

- Written out in the source: 31 entries (E2187) and 32 items (E2188). The message gives the number found and says to use
  `assoc` or `conj`.
- **What one run can create.** Each changed map or set is one new vector, small or large. (Up to preview.3 this was only
  true for large ones: a new key in a small map used one vector for each word of the copy, 62 for a map of 30 entries.)
  A map or set written out in the source is one vector, too; a set with a repeated item is two. A run has a fixed number
  of vectors and of words in all vectors together, and stops when either is used up:

  | | Vectors | Words | map of 40 entries, changed | one map grows: ascending | random | descending keys |
  |---|--:|--:|--:|--:|--:|--:|
  | Linux | 4,194,304 | 268,435,456 | 4.1 million | 3.7 million | 2.6 million | 2.3 million |
  | macOS | 4,194,304 | 134,217,728 | 2.0 million | 1.9 million | 1.3 million | 1.2 million |
  | wasm32-wasi | 524,288 | 33,554,432 | 0.5 million | 0.4 million | 0.3 million | 0.3 million |
  | wasm32-browser, js-browser | 524,288 | 16,777,216 | 0.25 million | 0.2 million | 0.15 million | 0.15 million |

  The last four columns count `assoc` with integer keys and values until the program stops. Linux and macOS and the
  first number of js-browser are measured; the other Wasm numbers follow from the words. Strings and other vectors use
  the same store. A changed small map of n entries is one vector of 2 n words, so for up to 31 entries the number of
  vectors decides on Linux, for up to 16 entries on macOS, and for up to 31 (browser: 16) on Wasm.
- Old versions are not given back during a run. 1,000,000 keys need 543 to 856 MB.
- `:document` values keep their own limits.

## Consequences

- Time, memory and size: `docs/benchmarks/kotoba-1086-large-maps-20261225`. Kotoba is 3 to 8 times slower than C++
  `std::map` and Rust `BTreeMap` there and uses 11 to 27 times the memory.
- `count` of a map or set costs about 0.2 ns more per call, and `nth` of a set about 1 ns.
- A reference to a node is an integer that contains a vector handle. A pass that releases memory must treat it as an
  escape, or know the library functions (bit 9 of `FN2-FLAGS`). Until amu#1991 knows them, the memory of functions that
  change a map is kept.
- A node that a version can reach is never written again, so updates in place (KOTOBA-1085) may only change the small
  form or a vector that nothing else holds.

## Walking the entries: proposal

`keys` and `vals` give lists of any length, so a loop over both works and takes about n steps. It builds two lists. A
direct form would be `(reduce-kv (fn [acc k v] ..) init m)`, as in Clojure: no lists, and one step per entry. It is a
language change and not part of this decision.

## Tests

`fuzz/maps` (random operations against Python's `dict` and `set`), `fuzz/maps/projects.py` (values that
cross module borders), `fuzz/maps/faults.py` (one wrong change in each part
must be noticed) and `fuzz/differential/cases/large-map-*`.
