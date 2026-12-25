# KOTOBA-1095 Review & Measurement Summary (2026-12-25)

Branch: `com-junkawasaki/kotoba-1095-inline-loop` merged onto `origin/kotoba-preview-4` (`af3288f2f`) at `e56f397f4`.
Raw measurement data: [`embench-m1-20261225.json`](embench-m1-20261225.json) (checksums in [`SHA256SUMS`](SHA256SUMS)).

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

## Verification Summary on `e56f397f4`

- `300/300` random (`and`/`or`, range tests, nested `if`) passed on M4.
- `100/100` `vector-assoc` persistence tests passed on M4.
- `100/100` masked-index tests passed on M4.
- `19/19` Embench kernels compiled cleanly on `aarch64-macos`, `x86_64-linux` (`--format static`), `wasm32-wasi`, and `aarch64-linux` (`--format static`).
- Long random differential runs (20,000+ programs on M4 and 20,000+ on Linux x86-64) and remaining x86-64 steps are tracked separately.
