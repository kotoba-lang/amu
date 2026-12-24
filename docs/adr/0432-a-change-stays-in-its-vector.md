# ADR-0432: a change stays in its vector

- Status: **accepted** (2026-12-25)
- Tracking: KOTOBA-1085 (parent KOTOBA-1066); amu#2011, amu#2018
- Follows: ADR 0429 (one answer on every system), ADR 0431 (maps and sets with more than 31 entries)

## Context

`vector-conj` appends in place when there is room behind the items, so the old and the new vector use the same memory. A
`vector-assoc!` on one of them then changed the other one too:

```clojure
(let [a (vector-conj (vector-i64) 1)
      b (vector-conj a 5)
      c (vector-assoc! b 0 2)]
  (vector-at a 0))            ; was 2, is 1
```

Copying in every `vector-conj` or `vector-assoc!` would be right and far too slow: a heap or a stack that a program builds with
an append and a change in every round would copy all its items every time and run out of memory.

## Rule

`vector-assoc!` changes the vector itself. Every name of that vector sees the change. A different vector never changes, also when
it was made from this one with `vector-conj`, `vector-drop` or something else, or this one was made from it.

## Decisions

1. **A mark instead of a copy.** When an append makes two vectors use the same items, the runtime marks both (bit 32 of the
   word that each vector has in the table of regions). A `vector-assoc!` tests the mark in line and gives a marked vector items of
   its own first (slot 248, `RT-VECTOR-OWN`). That removes the mark, so a vector is copied at most once.
2. **No test and no mark where nobody can see the difference.** A pass over the SIR (`lw-ow-` in `seed/30-lower.kotoba`, for all
   targets) follows each vector through names, loops, functions, records, lists, options and function values. When nobody uses the
   old vector after an append, the change needs no test and no copy. This is the case for a stack, a heap or a queue whose
   functions take the vector and give it back. When the pass is not sure, the test stays.
3. **Between modules the vector carries a note**, because a module is compiled alone. The module that makes a call says that the
   vector is given (nobody there uses it again) or only borrowed. An append in the other module trusts that note. The notes are
   bits of the word of decision 1; they are written with `vector-conj` and `vector-drop` handles that have bits above 31, which a
   program cannot make. A runtime without this change stops at such a handle and does not give a wrong answer. A module that
   only reads a vector writes at most one note when the function starts, not one in every round of a loop.
4. **In an `arena-scope` an append to a vector from outside the scope copies it**, in every round of a loop with a scope: a mark
   would stay after the scope has ended. 300,000 rounds that append one item to a vector of 1,000 items take 0.30 s instead of
   0.02 s; the memory does not grow.
5. **The library of large maps needs no test.** It writes only to vectors it has just made with `vector-alloc`.
6. **Room behind a copy.** When an append has to copy, the new vector gets room for an eighth more items (at least 4). It gets room for
   as many items again only when it was the last user of a memory region that is full.

## Where a copy in every round can still happen

The answer is right in these cases, but a loop that appends to a large vector and changes it in each round copies it each time:

- the old vector is really used again after the append;
- the vector goes to another module inside a record in a record, a list or a map, in a record with more than eight vectors, as the
  sixth or a later parameter, or comes back from a function that can throw.

Inside one module records, lists, options and function values are followed.

## Cost

Compared with `kotoba-preview-4` before this change, in executed instructions on Linux x86-64: compiling the compiler +1.8 %, a file with
1,024 functions +1.3 %, a file with an append in each of 1,024 functions +4.4 %. A loop that only appends +5 % (the append looks its
vector up once now, which pays for most of the mark); programs with maps +1 to +5 %; a sieve on a vector from `vector-alloc` 0 %.

## Tests

`fuzz/differential`: the modes `shared`, `owner`, `holder` and `lines` write random programs that share vectors and change them; the expected answers
come from a model in Python. With `--target x86_64-kx64` each program becomes two or three modules. Before this
change `lines` finds a wrong answer in 168 of its first 300 programs. `cases/one-user-*` and
`cases-modules/heap-*`, `record-stack-*` are heaps, stacks and queues that would run out of memory if they copied in every round.
