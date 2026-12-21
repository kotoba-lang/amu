# Real multi-module project comparison (Amu vs Apple Clang 17 vs Rust 1.95.0) · 2026-12-21

**Pre-change ordinary Amu baseline** for [KOTOBA-1064](https://linear.app/kotobalabs/issue/KOTOBA-1064) (coordination run `amu-helium-20261221T1024Z`, base revision `e7de972b4778920f06ea9386e63af488c2c954fd`, including PR #1980 and #1981).

This suite answers whether the bottleneck observed in PR #1980's synthetic single-file `chain-1024` benchmark (**11,545.4 ms** ordinary `compile`, 97% T2 call expansion) moves on **real multi-module Kotoba compiler/build-tool projects**. It **does**:

- On all four real multi-module projects (2, 4, 5, and 8 modules, up to 3,560 LOC), ordinary `amu compile` finishes in **136.6–416.7 ms** at the median — not 11.5 seconds.
- Standalone `amu check` takes **115.5–384.2 ms** (`compile - check` is only **19.8–32.5 ms**), showing that **wrapper startup, KSL2 derivation, `amu-full-root` spawn, and multi-module parsing/checking** dominate ordinary multi-module builds rather than T2 specialization.
- **Only 3 of 33 build cells beat Apple Clang 17 (`Amu/C < 1.0` for both p50 and p95)**: `refactor-suite` in `release-fresh` (`clean` **0.83x/0.85x**, `leaf` **0.86x/0.82x**, `caller` **0.86x/0.85x**). The remaining **30 of 33 build cells have `Amu/C >= 1.0`**.
- **Runtime performance and RSS are substantially behind C `-O2` and Rust `opt-level=2`**: on `refactor-suite` (150 iterations), Amu ran in **82.08 ms** vs **3.87 ms** C (**21.23x slower**) with **996.5 MB** peak RSS vs **1.8 MB** C; on `ksl-manifest` (1,000 iterations), Amu ran in **38.60 ms** vs **4.92 ms** C (**7.85x slower**) with **53.3 MB** peak RSS vs **1.5 MB** C.
- A post-change paired rerun on the same machine (`zebulun-lan`) will follow after KOTOBA-1062 and KOTOBA-1063 merge.

## Environment and pinned binaries

Measured on a single isolated, quiet Mac mini (**`zebulun-lan`**):

| Field | Value |
| --- | --- |
| CPU / RAM | Apple M4, 10 physical / 10 logical cores, 16 GiB RAM |
| OS / SDK | macOS 26.7.2 (`25G332`), SDK 26.2 |
| Observer | Node `v26.4.0`, [`harness.mts`](harness.mts) SHA-256 `cf58a2dfd956312819a2e84fbcb5643a705dc8a6c353a9160eedcd674fea2a00` |
| Amu base revision | `e7de972b4778920f06ea9386e63af488c2c954fd` (`bin/amu` CLI SHA-256 `c66e53c7e20db535c9d279ff4d5d9da0cb4832ed8b3cc3136beecfd463a769a8`) |
| Amu helpers | `amu-full-root.macho` `f5bd27763e131bfe8bae988a2358b8dda3a5cc9813e7de2942ea08297504861b`, `kotoba-packager-root.macho` `1c95379508efade22b0504c63fec01e0a6212d1b64fc74497862c3b7e42231ea` |
| Apple Clang | `17.0.0 (clang-1700.6.4.2)`, `/usr/bin/clang` SHA-256 `61e77a2d557f8677a9da3b403c054c8b6e2d2ba5f6389bce100b55b65977df2e` |
| Rust toolchain | `rustc 1.95.0 (59807616e 2026-04-14)`, LLVM `22.1.2`, SHA-256 `b829b733131d4e1673eeebd1f34d06ae1e9ff4977b051313cf42e2a9e79ecf1c` (`librustc_driver` `d41766d9ed6e9c7959eeb7678b9a6bb301f70948664cd39a8a0d2d83ad23d54e`), `cargo 1.95.0 (f2d3ce0bd 2026-03-21)` |

Full metadata and every source file SHA-256 are recorded in [`raw/environment.json`](raw/environment.json). Rust 1.95.0 was staged temporarily in `/tmp/amu-1064-scratch/rust-1.95.0` on `zebulun-lan` (zero system state change) and removed after measurement.

## Pinned real multi-module projects

All three comparable projects have line-for-line faithful Kotoba, C17, and Rust 2021 implementations with exact stdout/exit equivalence verified across `base`, `leaf`, and `caller` edits (27/27 equivalence checks plus 3/3 offline Cargo builds):

| Project | Modules | Topology | Origin | Verified stdout (`base` / `leaf` / `caller`) |
| --- | ---: | --- | --- | --- |
| [`syntax-conv`](projects/syntax-conv/PROVENANCE.json) | 2 | chain (`syntax_conv -> cst`) | Verbatim `src/kotoba/compiler/refactor/{cst,syntax_conv}.kotoba` (590 LOC) | `0` / `3` / `1` |
| [`refactor-suite`](projects/refactor-suite/PROVENANCE.json) | 4 | diamond (`entry -> {syntax_conv, test_conv} -> cst`) | Verbatim logic from `cst`, `syntax_conv`, `test_conv` + 150-iter driver | `995581707` / `690938609` / `1114270411` |
| [`ksl-manifest`](projects/ksl-manifest/PROVENANCE.json) | 5 | fan-in (`entry -> {ksl_lock, posix_path, source_path}`, `ksl_lock -> sha256`, `source_path -> posix_path`) | Adapted from `seed/03-source-sha256.kotoba`, `seed/59-source-lock.kotoba`, `posix_path_core.kotoba`, `source_path_core.kotoba` + 1,000-iter driver | `941310477` / `498012557` / `1507894397` |
| [`native-project-cli`](projects/native-project-cli/PROVENANCE.json) | 8 | real compiler CLI | Verbatim `src/kotoba/compiler/native_project_cli.kotoba` closure (3,560 LOC) — **Amu-only scale/stage probe (no C/Rust ratio claimed)** | N/A |

- **Arena ceiling observation on `refactor-suite`**: running 200 iterations of `refactor-suite` in ordinary Amu traps with `SIGTRAP` (`rc=-5`) because string/vector allocations accumulate without reclamation inside the loop; 150 iterations completes cleanly and matches C/Rust identically.
- **No multi-module `compile-dev` / resident mode**: `amu compile-dev ... --source-path ...` exits `2` (`usage: amu compile-dev FILE.kotoba -o OUTPUT [--next FILE.kotoba -o OUTPUT]... (up to four builds)`). For previous-generation single-file resident context, see PR #1980 ([`docs/benchmarks/native-dev-20261221`](../native-dev-20261221/README.md)): 3 snapshots of `chain-1024` took **119.17 ms** resident vs **155.06 ms** separate.

## Methodology

- **24 trials per cell**, balanced across all **6 permutations** (`amu,c,rs`, `rs,c,amu`, `c,amu,rs`, `c,rs,amu`, `rs,amu,c`, `amu,rs,c`) four times each.
- **2,376 timed build trials** (`2,376/2,376` passed with verified exit 0, empty stderr, and exact stdout hash), **216 timed warm runtime trials**, and **192 Amu stage probes** (`check` + `compile`, plus 96 `codesign --verify --strict` probes).
- **Quiet-host gate**: 1.1 s aggregate CPU busy sample before and after every batch (threshold `<= 10%`), plus `loadavg` recorded before/after every batch and every trial. **0 batches excluded** (all 13 batch runs passed `quiet=true`).
- **Percentiles**: median averages the middle two of 24 ordered samples; p95 is the 23rd ordered sample (matching `native-dev-20261221`).
- **Peak RSS**: measured in a dedicated `/usr/bin/time -l` probe pass outside the wall-clock stopwatch so observer overhead never perturbs build timings.
- **Cold vs warm runtime**: macOS Gatekeeper/ad-hoc validation adds `130–381 ms` on the first run of a newly signed binary (`coldFirstExecMs`, recorded separately in raw JSON). Runtime tables report 24 alternating warm trials after one warmup execution.
- **Incremental build audit**: raw telemetry confirms split C compiled `[2, 4, 5]` TUs on `clean`, `[0]` (no link) on `noop`, `[1]` (+ link) on `leaf`, and `[1]` (+ link) on `caller`; Cargo reported `Compiling` = `true` on `clean`/`leaf`/`caller` and `false` on `noop`.

## Fresh-process builds: `dev-fresh` vs `release-fresh` (ms p50 / p95)

`dev-fresh` compares ordinary Amu `compile` (no `-O0` multi-module flag exists) against Apple Clang `-std=c17 -O0` (unity) and `rustc -C opt-level=0`. `release-fresh` compares ordinary Amu `compile` against matched `-O2` (`clang -O2`, `rustc -C opt-level=2`).

### `syntax-conv` (2 modules, chain)

| Layer | Scenario | Amu p50 / p95 | Amu/C p50 / p95 | Apple Clang 17 | rustc 1.95.0 | RSS MB (A/C/R) | Size KB (A/C/R) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `dev-fresh` | clean | 166.88 / 179.65 | 2.44x / 1.93x | 68.24 / 93.29 | 112.61 / 125.88 | 128.5 / 39.7 / 122.6 | 114.0 / 35.0 / 543.8 |
| `dev-fresh` | noop | 152.31 / 177.93 | 2.24x / 1.90x | 68.03 / 93.83 | 99.33 / 124.85 | 128.5 / 39.7 / 122.6 | 114.0 / 35.0 / 543.8 |
| `dev-fresh` | leaf | 148.54 / 180.43 | 2.25x / 2.01x | 66.02 / 89.78 | 103.01 / 123.61 | 128.5 / 39.7 / 122.6 | 114.0 / 35.0 / 543.8 |
| `dev-fresh` | caller | 152.26 / 177.61 | 2.40x / 1.91x | 63.31 / 93.12 | 104.36 / 124.50 | 128.5 / 39.7 / 122.6 | 114.0 / 35.0 / 543.8 |
| `release-fresh` | clean | 148.24 / 177.83 | 1.10x / 1.17x | 134.13 / 151.59 | 185.22 / 209.27 | 128.5 / 53.1 / 122.0 | 114.0 / 33.6 / 474.1 |
| `release-fresh` | leaf | 151.37 / 172.75 | 1.15x / 1.12x | 131.39 / 153.59 | 187.95 / 211.34 | 128.5 / 53.1 / 122.0 | 114.0 / 33.6 / 474.1 |
| `release-fresh` | caller | 148.26 / 179.38 | 1.12x / 1.16x | 132.20 / 154.31 | 186.35 / 209.24 | 128.5 / 53.1 / 122.0 | 114.0 / 33.6 / 474.1 |

### `refactor-suite` (4 modules, diamond DAG)

| Layer | Scenario | Amu p50 / p95 | Amu/C p50 / p95 | Apple Clang 17 | rustc 1.95.0 | RSS MB (A/C/R) | Size KB (A/C/R) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `dev-fresh` | clean | 177.67 / 188.86 | 2.08x / 2.08x | 85.32 / 90.72 | 100.59 / 111.92 | 134.4 / 39.6 / 136.0 | 162.1 / 51.8 / 569.9 |
| `dev-fresh` | noop | 170.03 / 181.66 | 2.17x / 1.98x | 78.21 / 91.72 | 92.91 / 113.39 | 134.4 / 39.6 / 136.0 | 162.1 / 51.8 / 569.9 |
| `dev-fresh` | leaf | 169.42 / 182.33 | 2.15x / 2.08x | 78.84 / 87.64 | 93.05 / 113.29 | 134.4 / 39.6 / 136.0 | 162.1 / 51.8 / 569.9 |
| `dev-fresh` | caller | 168.55 / 181.31 | 2.15x / 1.93x | 78.44 / 93.74 | 93.06 / 113.57 | 134.4 / 39.6 / 136.0 | 162.1 / 51.8 / 569.9 |
| `release-fresh` | clean | **176.39 / 193.97** | **0.83x / 0.85x** | 211.37 / 228.50 | 220.44 / 232.90 | 134.4 / 53.9 / 133.4 | 162.1 / 49.9 / 491.1 |
| `release-fresh` | leaf | **175.80 / 185.61** | **0.86x / 0.82x** | 203.91 / 225.51 | 211.67 / 243.68 | 134.4 / 53.9 / 133.4 | 162.1 / 49.9 / 491.1 |
| `release-fresh` | caller | **173.65 / 189.58** | **0.86x / 0.85x** | 202.88 / 222.13 | 216.03 / 241.80 | 134.4 / 53.9 / 133.4 | 162.1 / 49.9 / 491.1 |

### `ksl-manifest` (5 modules, fan-in DAG)

| Layer | Scenario | Amu p50 / p95 | Amu/C p50 / p95 | Apple Clang 17 | rustc 1.95.0 | RSS MB (A/C/R) | Size KB (A/C/R) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `dev-fresh` | clean | 151.63 / 160.42 | 1.88x / 1.96x | 80.64 / 81.70 | 80.69 / 92.81 | 127.8 / 38.6 / 122.5 | 114.0 / 34.7 / 526.2 |
| `dev-fresh` | noop | 148.89 / 160.71 | 1.84x / 1.71x | 81.09 / 93.93 | 80.23 / 92.48 | 127.8 / 38.6 / 122.5 | 114.0 / 34.7 / 526.2 |
| `dev-fresh` | leaf | 149.70 / 157.62 | 1.86x / 1.82x | 80.57 / 86.69 | 79.89 / 91.87 | 127.8 / 38.6 / 122.5 | 114.0 / 34.7 / 526.2 |
| `dev-fresh` | caller | 149.10 / 165.12 | 1.84x / 2.00x | 80.84 / 82.68 | 80.61 / 93.09 | 127.8 / 38.6 / 122.5 | 114.0 / 34.7 / 526.2 |
| `release-fresh` | clean | 158.69 / 179.24 | 1.08x / 1.15x | 147.31 / 155.83 | 152.22 / 168.64 | 127.9 / 50.0 / 126.5 | 114.0 / 34.1 / 474.7 |
| `release-fresh` | leaf | 155.35 / 178.40 | 1.13x / 1.15x | 137.58 / 154.66 | 143.63 / 169.38 | 127.9 / 50.0 / 126.5 | 114.0 / 34.1 / 474.7 |
| `release-fresh` | caller | 155.98 / 174.40 | 1.13x / 1.12x | 138.31 / 155.07 | 143.43 / 157.60 | 127.9 / 50.0 / 126.5 | 114.0 / 34.1 / 474.7 |

## Incremental / split builds (`incremental`, ms p50 / p95)

Compares Amu ordinary `compile` (no multi-module incremental cache — rebuilds fresh after deleting prior `-o`) against split C (`clang -std=c17 -O0 -c` per TU + link) and `cargo build --offline` (dev profile, `incremental = true`).

| Project | Scenario | Amu p50 / p95 | Amu/C p50 / p95 | Split C `-O0` | Cargo incremental |
| --- | --- | ---: | ---: | ---: | ---: |
| `syntax-conv` | clean | 174.62 / 180.28 | 2.04x / 1.61x | 85.79 / 112.05 | 157.67 / 181.38 |
| `syntax-conv` | noop | 171.72 / 176.31 | 4403.00x / 2890.26x | 0.04 / 0.06 | 13.60 / 28.51 |
| `syntax-conv` | leaf | 174.46 / 179.39 | 2.14x / 2.05x | 81.41 / 87.37 | 117.33 / 131.56 |
| `syntax-conv` | caller | 170.92 / 180.20 | 2.58x / 2.01x | 66.32 / 89.46 | 109.26 / 131.21 |
| `refactor-suite` | clean | 175.93 / 185.84 | 1.51x / 1.40x | 116.34 / 132.93 | 164.23 / 183.84 |
| `refactor-suite` | noop | 172.09 / 180.63 | 9560.39x / 6020.93x | 0.02 / 0.03 | 8.42 / 15.61 |
| `refactor-suite` | leaf | 172.62 / 182.25 | 3.50x / 2.96x | 49.36 / 61.53 | 98.88 / 117.64 |
| `refactor-suite` | caller | 172.27 / 180.35 | 3.43x / 2.81x | 50.24 / 64.28 | 100.12 / 119.19 |
| `ksl-manifest` | clean | 147.80 / 160.01 | 1.18x / 1.13x | 125.45 / 141.41 | 137.67 / 155.66 |
| `ksl-manifest` | noop | 144.29 / 156.13 | 7594.16x / 6788.17x | 0.02 / 0.02 | 8.55 / 12.99 |
| `ksl-manifest` | leaf | 147.09 / 159.31 | 3.29x / 3.12x | 44.70 / 51.05 | 94.14 / 104.80 |
| `ksl-manifest` | caller | 145.92 / 160.87 | 3.03x / 3.22x | 48.17 / 49.89 | 96.66 / 104.80 |

## Runtime performance (warm executables, ms p50 / p95)

| Project | Amu p50 / p95 | Amu/C `-O2` | C `-O2` | Rust `-C opt-level=2` | C `-O0` ref | Rust `opt-level=0` ref | RSS MB (A/C/R) | Size KB (A/C/R) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `syntax-conv` | 1.26 / 2.95 | 1.09x / 0.94x | 1.16 / 3.12 | 1.29 / 4.04 | 1.18 | 1.34 | 2.3 / 1.5 / 1.7 | 114.0 / 33.6 / 474.1 |
| `refactor-suite` | **82.08 / 83.37** | **21.23x / 20.40x** | 3.87 / 4.09 | 4.48 / 4.76 | 8.80 | 11.61 | **996.5 / 1.8 / 2.2** | 162.1 / 49.9 / 491.1 |
| `ksl-manifest` | **38.60 / 42.44** | **7.85x / 7.18x** | 4.92 / 5.91 | 5.54 / 6.61 | 15.03 | 35.29 | **53.3 / 1.5 / 1.9** | 114.0 / 34.1 / 474.7 |

`coldFirstExecMs` (first execution immediately after signing):
- `syntax-conv`: Amu `129.98`, C `-O2` `291.29`, Rust `-O2` `307.73`
- `refactor-suite`: Amu `265.08`, C `-O2` `321.21`, Rust `-O2` `325.86`
- `ksl-manifest`: Amu `181.98`, C `-O2` `318.34`, Rust `-O2` `320.46`

## Amu stage breakdown & 8-module scale probe (`raw/stage-breakdown.json`)

| Project | Modules | Amu-only? | `check` p50 / p95 (ms) | `compile` p50 / p95 (ms) | `compile - check` (ms) | `codesign --verify` (ms) | Binary (KB) | RSS check / compile (MB) | `compile-dev --source-path` |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `syntax-conv` | 2 | No | 115.48 / 125.20 | 136.56 / 147.81 | 21.08 | 2.95 | 114.0 | 113.2 / 128.5 | exit 2 (refused) |
| `refactor-suite` | 4 | No | 140.60 / 153.98 | 161.11 / 163.65 | 20.50 | 3.00 | 162.1 | 115.4 / 134.4 | exit 2 (refused) |
| `ksl-manifest` | 5 | No | 125.40 / 138.66 | 145.14 / 153.28 | 19.75 | 2.97 | 114.0 | 113.1 / 127.8 | exit 2 (refused) |
| `native-project-cli` | 8 | **Yes** | 384.17 / 410.62 | 416.71 / 439.38 | 32.54 | 3.31 | 514.8 | 127.0 / 174.2 | exit 2 (refused) |

Note: standalone `amu check` is a separate invocation including `amu-cli` startup, KSL2 derivation, and spawning `amu-full-root`, not a phase added on top of `compile`.

## Honest gaps mapped to KOTOBA-1062 and KOTOBA-1063

1. **Multi-module wrapper + `check` floor (30/33 build cells >= 1.0x vs C)** → **KOTOBA-1063**: even tiny 2–5 module projects spend `115–141 ms` in standalone `check` (`384 ms` for 8-module `native-project-cli`), with `compile - check` only `20–33 ms`. KOTOBA-1062 (T2 expansion budget) targets the 11.5 s `chain-1024` outlier and will not remove this fixed floor alone.
2. **No multi-module incremental cache or resident `compile-dev`** → **KOTOBA-1063**: `noop` is **4,403x–9,560x** slower than split C and **12.6x–20.4x** slower than Cargo; 1-TU `leaf`/`caller` edits are **2.14x–3.50x** slower than split C and **1.49x–1.75x** slower than Cargo.
3. **No `-O0` multi-module development build profile** → **KOTOBA-1063**: `dev-fresh` lags Clang `-O0` by **1.84x–2.44x** (p50).
4. **Runtime codegen & allocation/arena growth (separate from compile time)** → track as runtime follow-up: `refactor-suite` runs **21.23x** slower than C `-O2` with **996.5 MB** RSS (and traps at 200 iters); `ksl-manifest` runs **7.85x** slower than C `-O2` with **53.3 MB** RSS.
5. **T2 expansion on deep call chains** → **KOTOBA-1062**: confirmed **not** to trigger on these 4 real multi-module projects (normal call depths), remaining isolated to deep synthetic/generated chains like PR #1980's `chain-1024`.

## Reproduction

Verify checksums first, then run [`harness.mts`](harness.mts) on a quiet Apple Silicon Mac with `bin/amu`, Apple Clang 17, Rust 1.95.0 (`rustc` + `cargo`), and Node 26 (no `.sh` or `.mjs` scripts):

```console
B="docs/benchmarks/real-projects-20261221"
(cd "$B" && shasum -a 256 -c SHA256SUMS)
OUT="/Volumes/Extreme SSD/261201-development/tmp/amu-1064-repro"
node "$B/harness.mts" \
  --amu bin/amu \
  --rustc /path/to/rustc \
  --cargo /path/to/cargo \
  --clang /usr/bin/clang \
  --projects "$B/projects" \
  --repo-src src \
  --out "$OUT/out" \
  --work "$OUT/work" \
  --revision e7de972b4778920f06ea9386e63af488c2c954fd \
  --reps 24
```
