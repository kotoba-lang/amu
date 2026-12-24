# ADR-0433: memory is released automatically, with marks in the frame (KOTOBA-1071)

- Status: proposed (amu#1991)
- Date: 2026-12-25
- Score: `docs/benchmarks/automatic-release-20261225/design-decision.json` (`design-default@2026-12-18.2`): marks in the
  frame 143, levels in the arena-scope table 111, the same table in line 110, reference counts 58
- Replaces the first version of amu#1991, which put calls of the arena-scope routines around functions and loops

## Context

A compiled program never gives memory back, except in a written `arena-scope`. The arena has five fill counters: pairs,
string bytes, vector records, vector items and regions. Setting a counter back releases everything that was made since.

The first version called the arena-scope routines. Each open scope uses one of 256 levels. A program that allocates
nothing on the usual path paid for the calls (up to 4.5 times the instructions), a scope could not stay open over a
recursive call, and an independent review found wrong results.

## Decision

`lw-ar-run` (end of `seed/30-lower.kotoba`) runs after lowering. It finds ranges `[p, q)` of a function whose memory nobody
needs after `q`. The back end copies the counters that the range can advance into slots of the frame at `p` and writes
them back at `q`. That is one load and one store per counter, without a call and without a level. `p` is the first
allocation, so a path that allocates nothing does nothing.

`q` is the end of an arm, a jump back to the head of a loop, a return, or the place just before a tail call. `p` must satisfy:

1. every way to `q` passes `p`;
2. nothing that is still read after `q` can reach memory made since `p`;
3. nothing older than `p` was given memory made since `p`.

A handle can also be hidden in a number, because a pair is an `:i64`. If a number is made from a pair, the pair stays.

Rule 3 covers `vector-assoc!` on a vector that shares its items. The first change copies the items into new memory
behind the same handle (`RT-VECTOR-OWN`, slot 248, ADR 0432). For the analysis this is a store of new memory into the
vector. If the vector can be older than `p`, there is no release over that place. ADR 0432 also writes notes into the high
bits of a vector's handle, with an addition. That addition does not make a number: the handle stays a handle.

The library of large maps (ADR 0431) refers to the nodes of a map with numbers (`vector * 65536 + place`). In library functions
(`__` at the start of the name) a number made from a handle still counts as the handle, so little is released inside them. For
calls from outside, `lw-ar-sm` says what they do: they write only into vectors they have just made, and the answer can be or
hold the map, the key and the value. The place that `__mt-find` answers stays marked until the two operations after the call cut
it into handle and offset.

Each function gets a summary of three words: what its answer can reach, what it stores where, and which handles it uses
as numbers. Functions are taken callee first, and a group that calls itself is repeated until nothing changes. In a project
the summaries go from module to module. An object of the compile cache keeps them in its `Y` line, and they are part of the
interface hash: when a library changes what it does with memory, its callers are compiled again. A build with the cache and
a build without it give the same bytes. Everything unknown (function values, capabilities, functions without a summary) counts as "may keep everything".

## Limits

- What is read out of a pair can be a handle. A function that reads a pair out of a pair keeps that pair until its caller ends.
- Runtime functions without an entry in `lw-ar-rt` are unknown, so nothing is released over them. That is safe.
- Not released automatically: `x86_64-linux --format kx64-v1`, object files, Kototama and AIUEOS images, and JavaScript.
- The number a program sees when it prints a handle can change. It was never defined.

- The pass adds 17,900 tokens to the compiler. The static profile got 16,384 more tokens and nodes (`seed/MEMORY-MAP`); 49,152 words
  are left below the bound of 2^25, so the next growth needs a smaller table somewhere.

## Tests

`fuzz/differential/cases/release-*.kotoba` holds small programs for the rules. For each rule, a compiler was built
without it and the programs were run. The rules that no program notices are listed in the measurement note with the reason.
`fuzz/differential/run.py --against` compares random programs with a compiler without this change; its mode `mapfree` makes
random programs with maps and sets, and a model in Python answers what they must give.
