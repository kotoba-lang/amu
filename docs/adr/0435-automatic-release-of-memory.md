# ADR-0435: automatic release of memory with frame marks

- Status: **accepted** (2027-01-01)
- Tracking: KOTOBA-1071 (parent KOTOBA-1066); supersedes draft amu#1991
- Follows: ADR 0429 (one answer on every system), ADR 0431 (maps and sets with more than 31 entries), ADR 0432 (a change stays in its vector)

## Context

In compiled Kotoba programs, every pair, string byte, vector record, vector item and `conj` region is bump-allocated in
one of five linear arenas. Before this change, only an explicit `arena-scope` form released memory at runtime. Real
multi-module programs (`refactor-suite`, `ksl-manifest`) and the compiler itself accumulated dead temporaries across
every loop iteration, hitting ~48–50 MB peak RSS on small inputs and ~642 MB peak RSS while self-compiling
`seed/FULL-MANIFEST` on Linux x86-64.

On Linux x86-64, `--format public` multi-module builds (`seed/98-x86_64-project.kotoba`) also left the inline fast-path
flag off (`S[197] = 0`) and skipped `xg-sir-inline-loops`, forcing extra trampoline calls on top of arena pressure.

## Rule

A compiled program releases temporary arena memory automatically whenever no live value after a scope boundary can
reach it, without changing outputs, traps, fuel charges, or diagnostics. When the static analysis cannot prove safety
for a value or call, it omits that write-back (costing memory, never correctness).

## Decisions

1. **Five-counter frame-mark pass (`lw-ar-*` in `seed/30-lower.kotoba`).**
   For every lowered function (walked callee-first by Tarjan SCC order, across modules via cross-module summary lines
   in `seed/60-proj.kotoba`), the pass tracks three abstract facts per slot/temp:
   - `lo`: oldest site reachable by a write through the value;
   - `hi`: largest site the value itself may come from;
   - `el`: largest site reachable from inside the value;
   - `pm`: parameter/pair relationship bits (including pair-as-`:i64` arithmetic taint and `__mt-find` packed refs).
   At scope entry `p` it copies only the arena counters advanced in `[p, q)` (0 pairs, 1 string bytes, 2 vector records,
   3 vector items, 4 regions) into frame slots; at exit `q` (arm end, loop back-edge, return, or before a tail call) it
   writes them back. Scopes are emitted as `OP-RT` instructions (`lw-ar-op + slot * 16 + counter (+ 8 at q)`).
   Written `arena-scope` forms continue to work and interact cleanly with inferred scopes.

2. **Non-mutating tail-return rewriting (`lw-ar-br-ret`).**
   When a tail call is followed by `OP-BR` to a join label that is also targeted from inside a loop or condition,
   turning that branch into `OP-RET` keeps the tail call from jumping into another arm's write-backs. The initial
   draft mutated `MM-SIR-BASE` in place during `lw-ar-walk`, even for functions with `nmark = 0`, aborted walks, or
   SCC re-walks. On Apple M4 ARM64 that broke exact SIR pattern matchers in `seed/41-a64gen.kotoba` (`shloop`, `md5k`,
   `art`, `rls`, `wml`, `wins`, `pjl`, `scfill`), regressing 19-kernel Embench by `+21.7%` geomean (`nettle-sha256`
   `2.65×`). `lw-ar-tail!` now records `lw-ar-br-ret` (`2097152`) in `ins[i]`; `lw-ar-colors` discards it when
   `nmark = 0` or `good = false`, and `lw-ar-insert` applies the replacement with zero added instructions only when
   the function actually emits marks. With this fix, 19-kernel Embench returns to parity (`0.9941×` geomean on M4,
   `0.9978×..1.0021×` executed instructions on Linux x86-64).

3. **Single-owner mutable map summary (`KOTOBA-1086`).**
   In the large-map library summary (`lw-ar-sm`), `__mt-mput` mutates `m` in place when called on a single-owner map,
   so `w1` for `lw-mt-put` sets `lw-ar-own + 12` alongside the existing counter bits (`31 << 50`), preventing a caller
   from releasing keys, values, or newly allocated nodes stored into an older map.

4. **Backend support across targets.**
   - `aarch64-macos` (`seed/41-a64gen.kotoba`): inline `gn-rt-arena` clearing vector items and the region map above
     restored counters (required by the Mac runtime invariant); preserves `gn-dot-at?` and `mr-reader` guards.
   - `x86_64-linux` (`seed/70-x86_64-linux.kotoba`, `seed/71-x86_64-runtime.kotoba`, `seed/75-x86_64-static.kotoba`,
     `seed/76-x86_64-static-rt.kotoba`): `xr-arena` emits a single predicted-not-taken branch
     (`cmpb $0, 0x740(%r9); je +0x3a`) over a 16-byte-aligned slow path calling `kxrt-slot-256` when poison mode is
     active. `seed/98-x86_64-project.kotoba` calls `lw-ar-run-m`, enables `S[197]` (`xs-on?`, keeping `xs-rt? = 0`),
     and runs `xg-sir-inline-loops-rng` excluding the stub range `[s0, s1)`.
   - `aarch64-linux` (`seed/80-aarch64-linux.kotoba`) and `wasm32-wasi` (`seed/81-wasm32.kotoba`): corresponding
     `lw-ar-op?` emitters and `lw-ar-run` hooks.

5. **Poison / clobber verification mode (`KEXE_ARENA_POISON=1`).**
   In the static x86-64 runtime (`seed/76-x86_64-static-rt.kotoba`), setting `KEXE_ARENA_POISON=1` flips `G+832` so
   every arena write-back (`kxrt-slot-256`) and explicit `arena-scope` exit (`kxrt-slot-232`) poisons all five released
   ranges (pairs, string bytes, vector records, vector items with high-water `G+760`, and regions). Any use-after-free
   on a released handle immediately traps with `SIGILL` (`rc=120`) instead of silently reading stale memory.

6. **Static profile capacities unchanged (reuses `origin/main` `963366c7c` / PR `#2063`).**
   PR `#2063` (`KOTOBA-1045` amu-s4 Lever 7) already raised static `MM-TOK-CAP` to `1,097,728` and `MM-NODE-CAP` to
   `917,504` (`MM-WORDS = 33,128,448 < 2^25`, `425,984` words free). This change requires **no** additional static
   capacity bump and leaves `seed/MEMORY-MAP`, `seed/00-ns-static.kotoba`, `scripts/seed/check-static-profile-native.cljc`,
   and `scripts/seed/selfhost-bootstrap.cljc` identical to `origin/main`. Heap size, core `seed/00-ns.kotoba`, all 19
   workloads, and all 24 runtime fixtures are unchanged.

## Verification

Full raw numbers, Linux `perf record` breakdown of the remaining `refactor-suite` runtime gap, and 19-kernel Embench
tables live in `docs/benchmarks/automatic-release-20270101/`.
- `refactor-suite`: M4 `48.23 -> 1.72 MB` (`2.106×` C, below C's `1.83 MB`); Linux `48.02 -> 4.31 MB` (`1.969×` faster).
- `ksl-manifest`: M4 `48.31 -> 1.47 MB` (`3.693×` C, matches C); Linux `49.67 -> 4.05 MB` (`3.481×` faster).
- Linux `FULL-MANIFEST` self-compile peak RSS vs `963366c7c`: `678.83 -> 396.38 MB` (`-41.6%`), `amu-new == F1 == F2`.
- Linux 19-kernel Embench `perf stat -e instructions` vs `963366c7c`: `0.99776× .. 1.00087×`; Apple M4 wall geomean: `0.9937×`.
- Differential fuzzing with `KEXE_ARENA_POISON=1` on Linux (`8,977 / 8,977` unique cases/seeds across single, project, and
  `--against` `963366c7c`; `0` wrong programs, `0` UAF) plus dedicated negative UAF traps and macOS ARM64 fuzzing
  (`3,308 / 3,308` unique agreed, `0` wrong on pre-merge tree).
