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
   the function actually emits marks. With this fix, 19-kernel Embench returns to parity (`0.9937×` geomean on M4,
   `0.99776×..1.00087×` executed instructions on Linux x86-64).

3. **Single-owner mutable map summary (`KOTOBA-1086`).**
   In the large-map library summary (`lw-ar-sm`), `__mt-mput` mutates `m` in place when called on a single-owner map,
   so `w1` for `lw-mt-put` sets `lw-ar-own + 12` alongside the existing counter bits (`31 << 50`), preventing a caller
   from releasing keys, values, or newly allocated nodes stored into an older map.

4. **Backend support across targets.**
   - `aarch64-macos` (`seed/41-a64gen.kotoba`, `seed/90-drv.kotoba`): inline `gn-rt-arena` clearing vector items and the
     region map above restored counters (required by the Mac runtime invariant); preserves `gn-dot-at?` and `mr-reader`
     guards. In `drv-c4` (`seed/90-drv.kotoba`), `lw-ar-run` is gated on `(kb-sha-hw)` so `--no-crypto-hw`
     `host-arm.kotoba` Embench payloads remain byte-identical to `seed/bench/registry-arm.kotoba` (`19/19`).
   - `x86_64-linux` (`seed/70-x86_64-linux.kotoba`, `seed/71-x86_64-runtime.kotoba`, `seed/75-x86_64-static.kotoba`,
     `seed/76-x86_64-static-rt.kotoba`): `xr-arena` emits a single predicted-not-taken branch
     (`cmpb $0, 0x758(%r9); je +0x3a`) over a 16-byte-aligned slow path calling `kxrt-slot-256` when poison mode is
     active. `seed/98-x86_64-project.kotoba` calls `lw-ar-run-m`, enables `S[197]` (`xs-on?`, keeping `xs-rt? = 0`),
     and runs `xg-sir-inline-loops-rng` excluding the stub range `[st0, st1)`.
   - `aarch64-linux` (`seed/80-aarch64-linux.kotoba`) and `wasm32-wasi` (`seed/81-wasm32.kotoba`): corresponding
     `lw-ar-op?` emitters and `lw-ar-run` hooks. On `aarch64-linux`, non-fixup constants in `[-65536, 65535]` use
     1-word `xa-movc` (`MOVZ`/`MOVN`), keeping `kir-execution-compiler + 64` at `9,902,296 B` (`1,632,040 B` below
     `MM-OUT-CAP = 11,534,336 B`).

5. **Poison / clobber verification mode (`KEXE_ARENA_POISON=1`).**
   In the static x86-64 runtime (`seed/76-x86_64-static-rt.kotoba`), setting `KEXE_ARENA_POISON=1` flips `G+856`
   (`ctx+1880 = 0x758(%r9)`, relocated from `G+832` after PR `#2064` claimed `G+832` for `kxrt-sha-mode`) so
   every arena write-back (`kxrt-slot-256`) and explicit `arena-scope` exit (`kxrt-slot-232`) poisons all five released
   ranges (pairs, string bytes, vector records, vector items with high-water `G+760`, and regions). Any use-after-free
   on a released handle immediately traps with `SIGILL` (`rc=120`) instead of silently reading stale memory.

6. **Static profile rebalance (`Rule 32` `MM-TOK-CAP 1,097,728 -> 1,130,496` & `MM-OUT-CAP 11,796,480 -> 11,534,336`).**
   `origin/main` `1ebb9af93` (PRs `#2063`, `#2062`, `#2064`, and `#2067`) set `MM-TOK-CAP = 1,097,728`,
   `MM-NODE-CAP = 917,504`, `MM-SIR-CAP = 720,896`, and `MM-OUT-CAP = 11,796,480` (`MM-WORDS = 33,521,664`).
   Combining `1ebb9af93` with `KOTOBA-1071` kept `MM-SIR-CAP 720,896` sufficient for both `x86_64-linux` static and
   `host-entry`, and `xa-movc` kept `aarch64-linux` `kir-execution-compiler + 64` at `9,902,296 B`, allowing
   `MM-OUT-CAP` to return to `11,534,336` (`-262,144` words). Raising `MM-TOK-CAP` by `32,768` entries (`+131,072`
   words, `1,097,728 -> 1,130,496`) yields `MM-WORDS = 33,390,592 < 2^25` (`163,840` words free) and restores
   `kir-execution-compiler` headroom from `~54,750` to `TOK [86,835, 86,893)`, `NODE [85,956, 86,015)`, and
   `FN [1,504, 1,520)` (well above the `65,536` / `65,536` / `256` floors). Core `seed/00-ns.kotoba`, heap size
   (`1,765,120`), all 19 workloads, and all 24 runtime fixtures are unchanged. Evaluated under
   `owner-gates-policy.mts` Rule 32 (`compiler-static-capacity-raise`, `version: "2026-12-18.4"`, `prNumber: 2066`,
   `openCapacityRaisePrNumbers: [2066]`): `decision: "agent-autonomous-execute"`, `requiresOwner: false`,
   `digest: "d6262384e0a986154f10262c14b742a4f0b9d9f7def39fcb5da774e21da73c94"`
   (`evaluatedAt: "2027-01-01T01:39:39.440Z"`).

## Verification

Full raw numbers, Linux `perf record` breakdown of the remaining `refactor-suite` runtime gap, and 19-kernel Embench
tables live in `docs/benchmarks/automatic-release-20270101/`.
- `refactor-suite`: M4 `48.23 -> 1.72 MB` (`2.106×` C, below C's `1.83 MB`); Linux `48.02 -> 4.31 MB` (`1.969×` faster).
- `ksl-manifest`: M4 `48.31 -> 1.47 MB` (`3.693×` C, matches C); Linux `49.67 -> 4.05 MB` (`3.481×` faster).
- Linux `FULL-MANIFEST` (64 modules) self-compile peak RSS (`1ebb9af93`-merged vs `963366c7c`'s `695,120 KB / 678.83 MB`):
  `413,200 KB / 403.52 MB` F1 (`-40.6%`), `414,720 KB / 405.00 MB` F2 (`-40.3%`), `414,728 KB / 405.01 MB` F3 (`-40.3%`),
  `amu-new == F1 == F2 == F3` (`a00c109db86d77c9c9520afe9a5ca0bc0e50b9b2efadc2157e36227861a15b3d`, `8,915,320 B`).
- `gen-static-ns.kotoba` output byte-identical to `seed/00-ns-static.kotoba`; `zero-sir`, `missing-sir`, and
  `missing-override` exit `1` with no output.
- Embench `--no-crypto-hw` (`--target aarch64-macos`): `19/19` extracted payloads exact match vs `seed/bench/registry-arm.kotoba`.
- `aarch64-linux` FN headroom (`kir-execution-compiler + 64`, `xa-movc`): `9,902,296 B` (`1,632,040 B` below `MM-OUT-CAP`).
- `definition-cids seed/tests/native-profile-region-bound.kotoba`: `SCANNED 3/3` (`check`, `main`, `__kotoba_loop_1`);
  `large-vectors-v1` exact `KEXE_ARENA_USE`: `regions=4194304`, `reserved-words=16777216`, `vectors=12582916`,
  `vector-items=33554437`.
- Linux 19-kernel Embench `perf stat -e instructions` vs `963366c7c`: `0.99776× .. 1.00087×`; Apple M4 wall geomean: `0.9937×`.
- `KOTOBA-1078` `fuzz/differential/last_check.py`: `PASS 71 of 71, 10 compilers broken on purpose`.
- `G+856` poison & trap proofs: `xr_all5` (`rc=48`, 5-rep median `14.284 ms` normal vs `16.875 ms` poison on `gad@gad`;
  earlier root `perf stat` on `c65bee190`-merged `G+832`: `220,765,239 -> 293,868,074` insns) and all 4 negative/budget
  traps (`uaf_neg_pair`, `uaf_neg_pair_raw`, `native-static-unscoped-budget`, `native-profile-region-bound`) exit `rc=120`.
- `macos-code` differential fuzzing (`qemu-aarch64-static`, `1ebb9af93`-merged): `PASS 193 agreed, 0 did not` (9 s).
- Differential fuzzing with `KEXE_ARENA_POISON=1` on Linux: `1,085 / 1,085` agreed (`cases` single `154/154`, `cases`
  project `131/131` with `23` skipped, `general,vector,shared,mapfree` × 200 `800/800`; `0` wrong, `0` UAF) on the final
  `1ebb9af93`-merged tree, alongside `6,485 / 6,485` on the pre-`#2064` `c65bee190`-merged tree and `8,977 / 8,977`
  (with `--against 963366c7c`) on the pre-`#2062` merged tree, plus macOS ARM64 fuzzing (`3,308 / 3,308` unique agreed,
  `0` wrong on pre-merge `b7f92b071` tree).
- Six Rule 32 macOS safety checks (`boundaries`, `cross-module`, `determinism`, `omitted`, `vector-bounds`,
  `vector-write-bounds`), `PASS_X86_BC_SAFETY`, `PASS_MACOS_IMPORT_STUB_FACTS`, `PASS_MAC_ARENA_SCOPE`, and
  `PASS_ALL_PINS_FIXED_POINT` / `PASS_ALL_PINS_CURRENT` all passed.
