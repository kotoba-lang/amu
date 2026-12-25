# KOTOBA-1095 Review & Measurement Summary (2026-12-25)

Branch: `com-junkawasaki/kotoba-1095-inline-loop` merged onto `origin/kotoba-preview-4` (`af3288f2f`) at `e56f397f4`, with follow-up fixes and x86-64 tuning through `e7072cdbd` + `x9`.
Raw measurement data: [`embench-m1-20261225.json`](embench-m1-20261225.json) (M4) and [`embench-x86-20261225.json`](embench-x86-20261225.json) (x86-64, checksums in [`SHA256SUMS`](SHA256SUMS)).

## Scope

This branch keeps all changes inside code generation (`seed/41-a64gen.kotoba` for AArch64 macOS T2, `seed/70-x86_64-linux.kotoba` for Linux x86-64 profile 1) with no changes to `seed/30-lower.kotoba`, runtime ABIs, or pinned benchmark sources. It is kept out of `preview.4` and targets `preview.5`.

## Changes by Commit

| Commit | Target | Change | Applies when | Skipped when | Tests run |
|---|---|---|---|---|---|
| `c64bff8ee` | AArch64 T2 (`seed/41`) | Slice A: inline loop-free callees inside caller loops | Callee fits T2 inline budget with no loop/call | Callee has loops, unsupported ops, or exceeds depth/size budget | Exact outputs across 19 kernels, random checks |
| `5046bc591` | AArch64 T2 (`seed/41`) | Slice B: inline single-loop call-free callees inside loops | Single-loop callee with no calls and bounded size/slots | Nested loops, calls, or exceeds T2 budget | Exact outputs across 19 kernels, random checks |
| `ecf103592` | AArch64 T2 (`seed/41`) | Step 1: lower pure branchless `and`/`or` chains to `ccmp`/`csel`; turn dead `lref==0` `OP-LABEL` into `t2-op-nop` | Pure boolean triangle/chain of `t2-cmp`/`t2-sel` feeding a branch or value, single-use intermediates, depth `<= 8` | Side effects, traps, multi-use intermediates, depth `> 8` | 300/300 random + trap + edge tests; `x86_64-linux` & `wasm32-wasi` byte-identical |
| `1b536856b` | AArch64 T2 (`seed/41`) | Step 2: permit persistent `RT-VECTOR-ASSOC` (slot 184) in T2 via runtime call stub (`g = -184`) | T2 function containing persistent `vector-assoc` | Tail-call / hoff paths guarded to `g > 0` | 100/100 random `vector-assoc` tests; `huff-freq` inlines `find-min-idx` x2 |
| `ef0dfccdd` | AArch64 T2 (`seed/41`) | Step 3: lower bounded range tests `(and (>= x lo) (<= x hi))` to `sub` + unsigned `cmp`/`ccmp` `LS` | Same variable compared against two constants fitting range span; acts as leaf inside `ccmp` chains | Non-constant bounds, overflowing spans, or non-integer compares | 150/150 random range/overflow/ASCII tests |
| `9522538c0` | AArch64 T2 (`seed/41`) | Step 5: hoist bounded `bit-and` read-only `t2-vat` index bounds checks into `t2-e-precheck` | Read-only `t2-vat` whose index range satisfies `0 <= lo` and `hi <= 4095` | `t2-vset` writes (kept checked for `t2-e-cellguard` soundness) or unknown/wider ranges | 100/100 masked-index + 4/4 edge tests |
| `2d05773b0` | x86-64 (`seed/70`) | Step 1: lower pure short-circuit `and`/`or` chains (2..6 leaves, depth `<= 3`) using `setcc` + `r10b` accumulator (nested push/pop via `shl`/`shr 8`), plus `cmov` selects for `(if cond k1 k2)` and `(if cond k1 (if cmp k2 k3))` | Pure `CONST`/`LGET`/non-div `BIN` at `t` + `CMP` 1..5 (+ optional `UN NOT`), private exit labels (`xg-lrefs == branch count`) | Calls, fuel, division, memory reads, shared labels, depth `> 3` | 150/150 random fuzz ELFs (incl. 6 params / spilled slot & edge ints); `nsichneu-net` `jcc` `30->2` / `28->3`, CPU `24.78 -> 21.17 ms` (`0.8543x`) |
| `7d1dd75d7` | x86-64 (`seed/70`) | Step 2: recognize 2-term `AND` range tests `(and (>= s lo) (<= s hi))` (either order, `<`/`<=`/`>`/`>=`) and emit `lea`/`sub` + unsigned `cmp` + `setbe` (or `sete` when `lo == hi`) | Same local `s`, bounds in `[-2^31+1, 2^31-1]`, `0 <= hi - lo <= 2^31-1`, private inner label | Out-of-range constants, `NOT`, `BIN`, or >2 terms | 120/120 range fuzz ELFs; `is-digit?` 4 insns / 0 branches, `is-alpha?` 11 insns / 0 branches |
| `46c47fe6e` | Both (`seed/41`, `seed/70`, `seed/MEMORY-MAP`, `seed/00-ns-static.kotoba`) | Trim duplicate/single-use helpers (`-173` NODEs in `seed/41`, `-190` in `seed/70`), raise static `MM-NODE-CAP` `851968 -> 860160` (`+65,536` words, `MM-WORDS = 33,521,664 < 2^25`, `32,768` words free), harden `xg-bc-emit-leaf-m` (`S[193]=1` r10 pin + fail-closed `xg-err 7102`) and `xg-bc-leaf-end` (`IF-A` upper bound `< t+4` and `< 48`) | Static profile & x86 branchless chains | Always enforced; `scripts/seed/check-x86-bc-safety.cljc` has 4 negative controls | `host-entry` builds cleanly (`[1536, 1664)` NODEs free before `x6`); `PASS_X86_BC_SAFETY`; 8/8 edge ELFs |
| `7a1ab0956` | x86-64 (`seed/70`) | Step 4: accept loop-free callees (`<= 160` SIR ops, `ns <= 20`, `dp <= 16`) in `xg-il-fn`/`xg-il-ok?`, pool sequential inlined callee slots at `ns-f + 1` so `max-ns <= 64`, skip `OP-BR` before `OP-END`, skip `ret-slot`/`ret-lbl`/`OP-LGET` for single-exit `OP-RET 0` callees | Callers with `ns-f <= 48`, `lf <= 512`, `nc < 20` | `OP-RES2`, floats, `xg-fl-frame?`, `max-ns > 64` | 19/19 exact match (result + fuel); 1,600/1,600 x86-64 fuzz; `aes-block` 0 calls, `compress-block` 0 calls in loop, `step-state` `592 -> 322` insns / `75 -> 33` jcc / `234 -> 40` rbp |
| `e7072cdbd` | x86-64 (`seed/70`) | Extract `xg-rdia-cmov` and trigger `xg-rdia-len` on `xg-bc-emit` and general `OP-BRZ`/`OP-BRNZ` recur-diamonds | Scalar `bit-and` or branchless boolean chains feeding a single-label recur-diamond | Non-matching diamond shapes or shared labels | 19/19 exact match; 1,600/1,600 x86-64 fuzz; `huff-freq` branch misses `466.2k -> 24.7k` (`-94.7%`) |
| `x9` (this commit) | x86-64 (`seed/70`) | Drop `OP-RT 184`/`208` from `xg-il-fn` caller admission so callees that loop over vector reads keep `vcache` instead of losing it when inlined into a mutating caller | Callers with `OP-RT 184` or `208` (e.g., `huffman-cost` calling `find-min-idx`) | Pure/read-only callers unaffected (`aes-block`, `compress-block`, `step-state`) | 19/19 match `preview.3`; `host-entry` `8,258,744 B`; 1,600/1,600 x86-64 fuzz; `huff-freq` `9.85 -> 9.35 ms` (`brm 11.2k`, `insn/p3 1.028x`) |

Note on `seed/41` Step 4 (descriptor reload investigation): in `sglib-hash`, T2 `main` already loaded the descriptor once and passed it to `hash-find` in `(x3, x4)`; the remaining inner-loop cost was masked-index bounds checks, addressed by Step 5 (`9522538c0`).

## M4 Measurement at `e56f397f4` (Merged onto `af3288f2f`)

- Compiler build: `M1 == M2`, `4,803,912 B` raw (`438,968 B` under the `5,242,880 B` packager limit).
- Host: Apple M4, load `1.45 -> 1.77`, `Apple clang version 21.0.0 (clang-2100.0.123.102) -O2`.
- Method: 24 alternating rounds after 1 warmup per binary; all 19 outputs match C exactly.
- Comparison to earlier snapshots:
  - `preview.3` (24 rounds, quiet M4): geomean `1.5033x`
  - `9522538c0` (before merging `af3288f2f`): geomean `1.3931x` (`slre-match` `5.9888x` / `27.201 ms`)
  - **`e56f397f4` (merged onto `af3288f2f`)**: **`GEO19_MED: 1.2850x`**, **`GEO19_MIN: 1.2886x`**

| Kernel | Kotoba med (ms) | Clang -O2 med (ms) | Ratio med | Kotoba min (ms) | Clang -O2 min (ms) | Ratio min | Output |
|---|---:|---:|---:|---:|---:|---:|---:|
| `huff-freq` | 9.497 | 5.205 | 1.8246 | 9.346 | 5.057 | 1.8481 | `-4950757409981594855` |
| `slre-match` | 6.607 | 4.521 | 1.4614 | 6.484 | 4.455 | 1.4552 | `-1836018825317021975` |
| `picojpeg-dct` | 2.762 | 1.938 | 1.4253 | 2.612 | 1.762 | 1.4822 | `-1148764216358991982` |
| `bitcount` | 16.341 | 11.602 | 1.4085 | 16.204 | 11.529 | 1.4055 | `2501526346050333662` |
| `edn-fir` | 3.548 | 2.528 | 1.4034 | 3.461 | 2.441 | 1.4181 | `-6862978348930222335` |
| `sglib-hash` | 8.519 | 6.077 | 1.4018 | 8.295 | 6.013 | 1.3795 | `3631527364111599415` |
| `shellsort` | 2.270 | 1.638 | 1.3855 | 1.957 | 1.377 | 1.4215 | `-4781723057610312268` |
| `aes-mix` | 6.650 | 4.809 | 1.3828 | 6.585 | 4.728 | 1.3928 | `3720516260034246041` |
| `matmult-int` | 9.601 | 7.198 | 1.3338 | 9.459 | 7.109 | 1.3306 | `235033441035000` |
| `sha256-mix` | 4.193 | 3.219 | 1.3026 | 4.053 | 3.116 | 1.3006 | `-5234748818442461468` |
| `statemate-fsm` | 7.043 | 5.479 | 1.2854 | 6.921 | 5.422 | 1.2765 | `77745824988282821` |
| `nsichneu-net` | 8.877 | 6.993 | 1.2694 | 8.828 | 6.928 | 1.2741 | `-8267911304292328097` |
| `qrduino-gf` | 5.348 | 4.244 | 1.2600 | 5.220 | 4.197 | 1.2436 | `6520867070145406578` |
| `aha-mont64` | 5.176 | 4.413 | 1.1729 | 5.067 | 4.301 | 1.1781 | `-7170683447360825387` |
| `md5-mix` | 5.780 | 5.041 | 1.1464 | 5.737 | 4.901 | 1.1706 | `-6938162796695367714` |
| `primecount` | 6.050 | 5.600 | 1.0805 | 5.888 | 5.539 | 1.0631 | `26000544901081` |
| `ud-modinv` | 8.484 | 7.907 | 1.0729 | 8.404 | 7.801 | 1.0774 | `-1040999934751622425` |
| `tar-cksum` | 4.867 | 4.741 | 1.0267 | 4.777 | 4.675 | 1.0219 | `-407435366547407893` |
| `crc32` | 4.884 | 4.807 | 1.0161 | 4.722 | 4.683 | 1.0085 | `-53766558331755655` |

## `huff-freq` Finding (Only Kernel Above `1.50x` on M4)

In `bench/embench/release-cli-suite/huff-freq.kotoba`, neither `build-freq` nor `huffman-cost` ever reads the previous vector after updating it:
- `build-freq`: `(recur (+ i 1) ns (vector-assoc v i skew))`
- `huffman-cost`: `(let [v1 (vector-assoc v i1 merged) v2 (vector-assoc v1 i2 0)] (recur (+ step 1) v2 (+ total merged)))`

The C reference (`huff-freq.c`) mutates `int64_t freq[32]` in place. Using a scratch copy where only those three single-user calls are changed from `vector-assoc` to `vector-assoc!` (same compiler `e56f397f4`, Apple M4, load `1.64 -> 1.64`, 24 alternating 3-way rounds, exact same output `-4950757409981594855`):

| Variant | Med (ms) | Min (ms) | Ratio vs Clang -O2 |
|---|---:|---:|---:|
| Pinned `huff-freq.kotoba` (`vector-assoc`) | 9.386 | 9.256 | 1.8217x |
| Scratch copy (`vector-assoc!`) | 5.528 | 5.355 | 1.0730x |
| Clang -O2 | 5.152 | 5.076 | 1.0000x |

The copy accounts for `3.857 ms` (`41.1%`). Changing those three calls in the source would move `GEO19_MED` from `1.2850x` to approximately `1.249x`. The pinned benchmark file was not modified; the decision is left to the coordinator.

## x86-64 Measurement (`x9` vs `v0.1.0-preview.3` vs `clang -O2`)

- Host: Linux x86-64 (`AMD RYZEN AI MAX+ 395`), `clang 18.1.3 -O2`, pinned to physical core `cpu=15`, sibling `cpu=31`.
- Method: 24 alternating rounds after 1 warmup per binary, `os.wait4` `user+system` CPU time; sibling CPU idle verified `>= 95%` on every kernel (`96.9%`–`100.0%`, overall `99.84%`, load `1.62 -> 1.78`). All 19 outputs match `v0.1.0-preview.3` and C exactly.
- **`GEO19_MED`: `1.6013x` (`preview.3`) -> `1.5523x` (`x9`)** | **`GEO19_MIN`: `1.6306x` -> `1.5819x`**.
- Raw JSON: [`embench-x86-20261225.json`](embench-x86-20261225.json).

| Kernel | `preview.3` med (ms) | `x9` med (ms) | Clang -O2 med (ms) | `preview.3`/C | `x9`/C | `x9`/`p3` | `insn x9/p3` | `sib` idle |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `aes-mix` | 14.96 | 11.30 | 6.57 | 2.277x | 1.720x | 0.756x | 0.744x | 100.0% |
| `aha-mont64` | 5.84 | 5.18 | 3.75 | 1.555x | 1.379x | 0.887x | 0.828x | 100.0% |
| `bitcount` | 17.71 | 18.43 | 14.60 | 1.213x | 1.262x | 1.041x | 1.095x | 100.0% |
| `crc32` | 4.22 | 4.22 | 4.16 | 1.013x | 1.013x | 1.000x | 1.071x | 100.0% |
| `edn-fir` | 5.33 | 5.29 | 2.33 | 2.285x | 2.268x | 0.993x | 0.993x | 100.0% |
| `huff-freq` | 11.28 | 9.35 | 4.93 | 2.287x | 1.895x | 0.829x | 1.028x | 100.0% |
| `matmult-int` | 15.54 | 15.52 | 11.44 | 1.359x | 1.357x | 0.999x | 0.996x | 100.0% |
| `md5-mix` | 3.82 | 3.74 | 2.49 | 1.531x | 1.502x | 0.981x | 0.999x | 100.0% |
| `nsichneu-net` | 16.95 | 14.61 | 9.42 | 1.799x | 1.551x | 0.862x | 1.158x | 100.0% |
| `picojpeg-dct` | 2.58 | 2.64 | 1.31 | 1.968x | 2.013x | 1.023x | 1.003x | 100.0% |
| `primecount` | 11.34 | 11.47 | 9.46 | 1.199x | 1.213x | 1.011x | 1.000x | 100.0% |
| `qrduino-gf` | 7.39 | 7.44 | 4.69 | 1.577x | 1.587x | 1.007x | 0.998x | 100.0% |
| `sglib-hash` | 8.62 | 8.50 | 4.34 | 1.985x | 1.957x | 0.986x | 1.000x | 100.0% |
| `sha256-mix` | 4.27 | 4.45 | 2.35 | 1.818x | 1.896x | 1.043x | 1.046x | 100.0% |
| `shellsort` | 0.89 | 0.93 | 0.56 | 1.583x | 1.657x | 1.047x | 1.015x | 100.0% |
| `slre-match` | 12.97 | 13.04 | 5.06 | 2.564x | 2.578x | 1.005x | 1.017x | 100.0% |
| `statemate-fsm` | 8.03 | 7.95 | 6.27 | 1.281x | 1.268x | 0.990x | 1.000x | 100.0% |
| `tar-cksum` | 3.64 | 3.70 | 3.67 | 0.992x | 1.007x | 1.015x | 1.154x | 100.0% |
| `ud-modinv` | 9.27 | 9.37 | 7.11 | 1.303x | 1.316x | 1.010x | 1.000x | 100.0% |

Key branch-miss reductions (`perf stat`, `x9` vs `preview.3`): `huff-freq` `448.3k -> 11.2k` (`-97.5%`), `nsichneu-net` `1,199.6k -> 66.2k` (`-94.5%`), `aes-mix` `71.4k -> 30.9k` (`-56.7%`), `tar-cksum` `22.7k -> 11.2k` (`-50.7%`), `slre-match` `710.3k -> 604.1k` (`-15.0%`).

## `edn-fir` / `aha-mont64` Regression Check (`preview.1`..`preview.3`)

- `v0.1.0-preview.1` and `v0.1.0-preview.2` emit identical user-code bytes on both kernels; `v0.1.0-preview.3` differs only in cold trap encoding (`ud2` -> `ud1 eax,ecx`).
- `perf stat` dynamic counts on x86-64:
  - `edn-fir`: `201,518,885` (`preview.1`), `201,518,905` (`preview.2`), `201,517,195` (`preview.3`); `23.86`–`23.91M` cycles clean (`IPC 8.4`) vs `44`–`47M` cycles under SMT contention (`IPC 4.3`).
  - `aha-mont64`: `133,707,549` (`preview.1`), `133,707,546` (`preview.2`), `133,705,801` (`preview.3`); `25.3`–`25.6M` cycles clean vs `43`–`44M` cycles under SMT contention.
- No codegen regression across releases; the earlier `6.26 -> 11.19 ms` jump matches the 2x IPC drop from sibling-thread contention.

## Verification Summary

- `300/300` random (`and`/`or`, range tests, nested `if`) passed on M4 (`e56f397f4`).
- `100/100` `vector-assoc` persistence tests passed on M4 (`e56f397f4`).
- `100/100` masked-index tests passed on M4 (`e56f397f4`).
- `19/19` Embench kernels compiled cleanly on `aarch64-macos`, `x86_64-linux` (`--format static`), `wasm32-wasi`, and `aarch64-linux` (`--format static`).
- `PASS_X86_BC_SAFETY` (`scripts/seed/check-x86-bc-safety.cljc`, 4 negative controls) and 8/8 edge-case ELFs (`46c47fe6e`).
- x86-64 differential fuzz: `20,700/20,700` across all 9 modes (`e56f397f4`), plus `1,600/1,600` (`general`/`vector`/`diamond`/`lines`) on each of `x6` (`7a1ab0956`), `x8` (`e7072cdbd`), and `x9`.
- M4 differential fuzz (`e56f397f4`, 3 lanes × 7,500 = 22,500 + 78 fixed cases + 5 small tools): `22,500/22,500` passed across all 9 modes (`general`, `vector`, `trap`, `diamond`, `fold`, `shared`, `owner`, `holder`, `lines` × 2,500 each, 0 failed), plus `78/78` fixed cases (`54` single-file, `24` module projects) and `5/5` small-tools smoke checks.
