# Automatic release of memory (KOTOBA-1071, amu#1991) · 2026-12-25

What the release of ADR 0433 costs and what it gives back. **Before** is amu#2018 at `2067c278a` (the branch this change stands
on). **After** is the same source with this change. **First version** is the earlier head of amu#1991, `9de15dd84`, which called
the arena-scope routines. It was measured against its own base, so only its ratios can be compared.

Both compilers were built by their own source and reproduce themselves (Linux ELF; macOS compiler and packager images).
Descriptors and pinned images are not part of this measurement.

## The compiler compiles itself

| | Before | After | Ratio | First version |
|---|---|---|---|---|
| Linux x86-64, instructions | 60,599 M | 61,865 M | +2.1 % | +11.6 % |
| macOS ARM64, instructions | 327,235 M | 328,845 M | +0.5 % | |
| macOS ARM64, user time | 14.5 s | 13.9 s | | |
| macOS ARM64, largest memory | 530 MB | 303 MB | | |

The limit set for this work was 3 %.

## Programs that allocate nothing, or almost never

Instructions after / before. The limit was 3 %.

| Program | Linux | macOS | First version, macOS |
|---|---|---|---|
| `noalloc`: a loop without memory | 1.000 | 1.000 | |
| `arm_loop`: an arm that is never taken allocates | 1.000 | 1.000 | 4.50 |
| `rare_fn`: a function that allocates on a rare path | 1.000 | 1.000 | 3.74 |
| `rare_loop`: the same in a loop | 1.000 | 1.000 | 3.56 |
| 19 Embench ports | 0.990 – 1.007 | 0.965 – 1.006 | |

The largest are `md5-mix` (1.007 Linux, 1.004 macOS) and `sha256-mix` (1.006 on both). `slre-match` (0.990 and 0.965) and
`huff-freq` (0.997 and 0.973) need fewer instructions than before.

## Programs that allocate on every call

| Program | Linux, instructions | macOS, instructions | macOS, cycles | Memory before → after (macOS) | First version, macOS instructions |
|---|---|---|---|---|---|
| `small_pair_fn` | 1.022 | 0.999 | 0.92 | 131 → 1 MiB | 1.42 |
| `small_str_fn` | 1.005 | 0.951 | 0.83 | 162 → 1 MiB | 1.27 |
| `small_vec_fn` | 1.040 | 1.095 | 0.86 | 93 → 1 MiB | 1.85 |
| `small_alloc_fn` | stopped before | stopped before | | 129 → 1 MiB | |
| 3,000 maps of 100 entries (Linux) | 1.053 | | | 186 MB → 0 of the arena in use at the end | |

`small_alloc_fn` ran out of vector records before and gives its result now. One scope costs one load and one store for each
counter at each end. The cycles of short macOS programs changed by up to 25 % between two runs of the same image; the instruction
counts did not.

| Project (macOS) | Instructions | Largest memory |
|---|---|---|
| `refactor-suite` | 266 M → 258 M | 48 → 1 MiB |
| `ksl-manifest` | 871 M → 859 M | 48 → 1 MiB |

## Compile time

Seconds of user and system time, median of 5, the two compilers in turn, Linux. The machine was busy (load 86 to 91 on a shared
machine), so differences of a few hundredths of a second say nothing.

| Program | Before | After | First version (before → after) |
|---|---|---|---|
| 1,024 functions, callers first | 0.148 | 0.157 | |
| 4,096 functions, callers first | 0.321 | 0.332 | 0.170 → 0.729 |
| 4,096 functions, callees first | 0.405 | 0.411 | |
| one loop with 1,000 `recur` arms | 0.175 | 0.164 | 0.091 → 0.364 |
| 2,000 arms | 0.229 | 0.237 | |
| 4,000 arms | 0.369 | 0.329 | 0.242 → 3.484 |
| 2,000 functions that allocate | 0.604 | 0.624 | |

## Are the results right

@@CHECKS@@

## What each rule is for

For every rule of `lw-ar-run`, a compiler without that rule was built, and the fixed programs were run with it. 32 of the changed
compilers gave a wrong result. The others, with the reason:

| Rule taken out | Why no program notices |
|---|---|
| `answer-bool` | without it the pass is only more careful |
| `arm-starts-after-branch`, `round-starts-after-head`, `leaves` | they only keep the count of advanced counters exact; without them memory stays |
| `conj-lo`, `part-lo` | since ADR 0432 the first change copies shared items, so a write through the new vector cannot reach the old one; kept in case that changes |
| `part-hold` | on Linux `vector-drop` is a call of the library |
| `unknown-answers` | the limit for unknown stores already forbids the release |
| `label-class` | any choice is right as long as it is the same for all ways to the label |
| `loop-limit` | the jump back writes the same value |
| `written-scope-open` | a guard; the limit of the inner instructions says the same |
| `library-arithmetic` | since the fixed summaries below, no fixed program depends on it |
| `import-unknown` | only object files have such calls, and they do not run the pass |
| `map-*` (the fixed summaries of `lw-ar-sm`) | the code for a small map always stands next to the call and already says that the result holds the map, the key and the value |

## Limits

- A function that reads a pair out of a pair keeps that pair's memory until its caller ends.
- A vector that a function of another module changes through a parameter can stay until the caller ends.
- No release in `kx64-v1`, object files, Kototama and AIUEOS images, and JavaScript.
