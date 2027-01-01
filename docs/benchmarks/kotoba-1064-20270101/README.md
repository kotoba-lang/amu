# KOTOBA-1064 33-condition, incremental-audit, and runtime rerun (`6f3701c79`) · 2027-01-01

Dated reproducible rerun for `KOTOBA-1064` (related: `KOTOBA-1066`, Bot Item `1560`, session `ito-kotoba-1066-20270101`) measuring `kotoba-lang/amu` commit `6f3701c79c0d9236f81c82b169b525576ed381bb` (includes `KSEEDO1` PR `#1989`, Linux `KPC1` PR `#2064`, and `KOTOBA-1071` PRs `#2066` and `#2073`; measured prior to PR `#2072` `2d0978c2e`).

This document reports measured values, quantiles, load averages, CPU busy endpoints, output sizes, peak RSS, and failures/gaps without superlatives. All raw samples are preserved unmodified in [`raw/21mbp-apple-m1-max.json`](raw/21mbp-apple-m1-max.json) and [`raw/gad-linux-x86_64.json`](raw/gad-linux-x86_64.json).

## Environment and pinned binaries

| Field | `21mbp.local` (macOS arm64) | `gad` (Linux x86-64, `taskset -c 10`) |
| --- | --- | --- |
| CPU | Apple M1 Max (10 logical CPUs) | AMD RYZEN AI MAX+ 395 w/ Radeon 8060S (32 logical CPUs) |
| OS / Kernel | macOS `26.4` (Darwin `25.4.0`) | Ubuntu `24.04.2 LTS` (`7.0.0-38-generic`) |
| Amu version | `amu v0.1.0-preview.5 aarch64-macos 61b471bb0bce` | `amu v0.1.0-preview.5 x86_64-linux 61b471bb0bce` |
| Amu SHA-256 | `7b64f889350ba1840faf7bb3eab91f05bd6240746aa6a5f6eadb13bf6ae08174` | `bb766878e603c3120fa1a3cba73d881f44a7a242939cb325e15b903a04893ff4` |
| Clang | `Apple clang version 21.0.0 (clang-2100.1.1.101)` | `Ubuntu clang version 18.1.3 (1ubuntu1)` |
| Rust / Cargo | `rustc 1.95.0` / `cargo 1.95.0` (`RUSTC_WRAPPER=""`) | `rustc 1.98.0` / `cargo 1.98.0` |
| Observer | Python `3.15.0`, [`bench_1064.py`](bench_1064.py) | Python `3.12.3`, [`bench_1064.py`](bench_1064.py) |
| Protocol | 24 rounds/cell, 6 balanced permutations, exact stdout parity | 24 rounds/cell, 6 balanced permutations, exact stdout parity |
| Load (start -> end) | `8.492 -> 5.847` (1m; per-layer `5.46 -> 20.19`) | `2.143 -> 30.531` (1m; per-layer `2.69 -> 35.55`) |

> **Hardware and quietness disclosures:**
> - `zebulun` (the Apple M4 host used in `real-projects-20261221`, `real-projects-post-20261221`, and `real-projects-incr-20261224`) was offline (last seen 23 days prior on Tailscale) and the other lab Mac minis were unreachable over Tailscale SSH during this run. macOS measurements therefore ran on `21mbp.local` (Apple M1 Max, not Apple M4).
> - Both hosts ran other background workloads during measurement. Endpoint CPU busy ranged `12.8%–93.4%` on `21mbp.local` and `6.6%–90.8%` on `gad`. In particular, `gad` experienced a shared-host CPU spike during `refactor-suite dev-fresh` rounds 8–23 (Amu rose from `113–178 ms` in rounds 0–7 to `391–2,286 ms` in rounds 8–23) and `ksl-manifest dev-fresh` rounds 0–5. All samples are retained unmodified.
> - An initial macOS attempt hit `loadavg ~299` and timed out inside `rustc`; it was discarded before this run.

## 1. Per-module incremental reuse audit (0 typecheck / 0 codegen on untouched modules)

### macOS (`aarch64-macos`, `KSEEDO1` `.kmod` + `KPC1` `.kpc`)

| Suite | Step | Cache status | `tc` | `reused` | Byte-eq vs `--no-cache` | Audit wall (ms) |
| --- | --- | --- | ---: | ---: | :---: | ---: |
| `p61` (61m chain) | `clean` | `miss-store` | 61 | 0 | yes | 1,099.541 |
| `p61` (61m chain) | `noop` | `hit` | — | — | yes | 13.318 |
| `p61` (61m chain) | `leaf-body` | `miss-store` | **1** | **60** | yes | 130.376 |
| `p61` (61m chain) | `leaf-sig-export-add` | `miss-store` | **2** | **59** | yes | 149.724 |
| `diamondUnrelated` (5m) | `clean` | `miss-store` | 5 | 0 | yes | 136.142 |
| `diamondUnrelated` (5m) | `noop` | `hit` | — | — | yes | 7.944 |
| `diamondUnrelated` (5m) | `leaf-a-body` | `miss-store` | **1** | **4** | yes | 81.351 |
| `diamondUnrelated` (5m) | `leaf-a-sig+mid-a` | `miss-store` | **2** | **3** | yes | 62.684 |
| `diamondUnrelated` (5m) | `leaf-a-add-export` | `miss-store` | **2** | **3** | yes | 62.098 |
| `syntax-conv` (2m) | `clean` / `noop` / `leaf` / `caller` | `miss-store` / `hit` / `miss-store` / `miss-store` | 2 / — / **1** / **1** | 0 / — / **1** / **1** | yes (4/4) | — |
| `refactor-suite` (4m) | `clean` / `noop` / `leaf` / `caller` | `miss-store` / `hit` / `miss-store` / `miss-store` | 4 / — / **1** / **1** | 0 / — / **3** / **3** | yes (4/4) | — |
| `ksl-manifest` (5m) | `clean` / `noop` / `leaf` / `caller` | `miss-store` / `hit` / `miss-store` / `miss-store` | 5 / — / **1** / **1** | 0 / — / **4** / **4** | yes (4/4) | — |

On `aarch64-macos`, every untouched module had `0` typecheck and `0` codegen on single-file body edits (`tc=1`), signature/export changes (`tc=2`, direct dependent only), and `noop` hits. Separate 12-case verification confirmed `12/12` byte-equality against `--no-cache` and exact expected stdout (`syntax-conv` `133,152 B`, `refactor-suite` `182,400 B`, `ksl-manifest` `133,152 B`). Default cache without `--cache-dir` also works via `$HOME/Library/Caches/amu` (`miss-store tc=2 reused=0` -> `hit`).

### Linux x86-64 (`x86_64-linux`, `gad`, whole-program `KPC1` only)

| Suite | Step | Cache status | `tc` | `reused` | Byte-eq vs `--no-cache` | Audit wall (ms) |
| --- | --- | --- | ---: | ---: | :---: | ---: |
| `p61` (61m chain) | `clean` | `miss-store` | n/a | n/a | yes | 497.025 |
| `p61` (61m chain) | `noop` | `hit` | n/a | n/a | yes | 1.602 |
| `p61` (61m chain) | `leaf-body` | `miss-store` | n/a | n/a | yes | 440.159 |
| `p61` (61m chain) | `leaf-sig-export-add` | `miss-store` | n/a | n/a | yes | 429.234 |
| `diamondUnrelated` (5m) | `clean` | `miss-store` | n/a | n/a | yes | 81.199 |
| `diamondUnrelated` (5m) | `noop` | `hit` | n/a | n/a | yes | 1.455 |
| `diamondUnrelated` (5m) | `leaf-a-body` | `miss-store` | n/a | n/a | yes | 80.041 |
| `diamondUnrelated` (5m) | `leaf-a-sig+mid-a` | `miss-store` | n/a | n/a | yes | 79.696 |
| `diamondUnrelated` (5m) | `leaf-a-add-export` | `miss-store` | n/a | n/a | yes | 80.372 |

Multi-module `amu compile --source-path` now produces runnable static ELF64 binaries on Linux x86-64 (unlike `f220754bf` on 2026-12-25). However, `seed/76-x86_64-static-cache.kotoba` implements whole-program `KPC1` only (`kmodCountClean=0`, `kpcCountClean=1`): single-file edits miss the whole-project cache and recompile all modules. Without `--cache-dir`, Linux prints `cache=off reason=disabled`.

## 2. 33 build conditions — `21mbp.local` (Apple M1 Max, ms `p50 / p95`)

Cells where `Amu/C < 1.0` for **both** `p50` and `p95`: **`15 / 33`**.

| Project | Layer | Scenario | Amu (p50 / p95) | Clang (p50 / p95) | Rust (p50 / p95) | `Amu/C` (p50 / p95) | `tc/ru` | vs Clang |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | :---: |
| `syntax-conv` | `dev-fresh` | `clean` | 104.69 / 187.28 | 101.59 / 144.36 | 143.27 / 264.87 | 1.030 / 1.297 | — | GAP |
| `syntax-conv` | `dev-fresh` | `noop` | 104.98 / 178.20 | 100.10 / 178.04 | 146.54 / 339.37 | 1.049 / 1.001 | — | GAP |
| `syntax-conv` | `dev-fresh` | `leaf` | 105.22 / 150.02 | 102.48 / 132.99 | 150.37 / 220.35 | 1.027 / 1.128 | — | GAP |
| `syntax-conv` | `dev-fresh` | `caller` | 106.56 / 159.47 | 104.72 / 154.64 | 149.05 / 257.20 | 1.018 / 1.031 | — | GAP |
| `syntax-conv` | `release-fresh` | `clean` | 116.78 / 173.40 | 209.68 / 573.04 | 333.39 / 566.79 | 0.557 / 0.303 | — | WIN |
| `syntax-conv` | `release-fresh` | `leaf` | 114.07 / 166.63 | 212.09 / 267.55 | 306.12 / 497.41 | 0.538 / 0.623 | — | WIN |
| `syntax-conv` | `release-fresh` | `caller` | 116.05 / 156.85 | 222.89 / 361.16 | 319.56 / 438.57 | 0.521 / 0.434 | — | WIN |
| `syntax-conv` | `incremental` | `clean` | 128.54 / 149.87 | 135.80 / 158.44 | 247.63 / 334.99 | 0.947 / 0.946 | 2/0 | WIN |
| `syntax-conv` | `incremental` | `noop` | 9.22 / 24.38 | 0.04 / 0.18 | 52.16 / 79.22 | 236.359 / 133.219 | hit | GAP |
| `syntax-conv` | `incremental` | `leaf` | 86.96 / 117.91 | 89.86 / 113.52 | 194.88 / 261.50 | 0.968 / 1.039 | 1/1 | GAP (p95) |
| `syntax-conv` | `incremental` | `caller` | 92.92 / 120.18 | 92.52 / 120.93 | 199.78 / 227.13 | 1.004 / 0.994 | 1/1 | GAP (p50) |
| `refactor-suite` | `dev-fresh` | `clean` | 158.59 / 172.90 | 149.05 / 170.58 | 158.38 / 174.85 | 1.064 / 1.014 | — | GAP |
| `refactor-suite` | `dev-fresh` | `noop` | 156.99 / 177.00 | 149.94 / 175.62 | 156.73 / 172.84 | 1.047 / 1.008 | — | GAP |
| `refactor-suite` | `dev-fresh` | `leaf` | 154.42 / 184.89 | 149.43 / 196.12 | 156.75 / 191.28 | 1.033 / 0.943 | — | GAP (p50) |
| `refactor-suite` | `dev-fresh` | `caller` | 158.22 / 255.68 | 150.03 / 174.57 | 158.86 / 180.07 | 1.055 / 1.465 | — | GAP |
| `refactor-suite` | `release-fresh` | `clean` | 156.01 / 177.93 | 357.83 / 441.58 | 341.28 / 408.97 | 0.436 / 0.403 | — | WIN |
| `refactor-suite` | `release-fresh` | `leaf` | 154.83 / 184.89 | 359.03 / 454.32 | 338.52 / 388.37 | 0.431 / 0.407 | — | WIN |
| `refactor-suite` | `release-fresh` | `caller` | 157.58 / 171.98 | 354.67 / 408.48 | 334.86 / 387.30 | 0.444 / 0.421 | — | WIN |
| `refactor-suite` | `incremental` | `clean` | 199.08 / 325.05 | 243.47 / 313.49 | 305.36 / 618.06 | 0.818 / 1.037 | 4/0 | GAP (p95) |
| `refactor-suite` | `incremental` | `noop` | 11.60 / 17.35 | 0.06 / 0.09 | 51.24 / 74.58 | 196.576 / 199.448 | hit | GAP |
| `refactor-suite` | `incremental` | `leaf` | 97.08 / 143.19 | 93.95 / 156.45 | 221.73 / 340.38 | 1.033 / 0.915 | 1/3 | GAP (p50) |
| `refactor-suite` | `incremental` | `caller` | 106.36 / 158.11 | 102.47 / 127.52 | 222.56 / 313.77 | 1.038 / 1.240 | 1/3 | GAP |
| `ksl-manifest` | `dev-fresh` | `clean` | 135.06 / 162.80 | 156.15 / 201.63 | 138.10 / 187.31 | 0.865 / 0.807 | — | WIN |
| `ksl-manifest` | `dev-fresh` | `noop` | 134.83 / 171.56 | 151.43 / 166.54 | 134.96 / 179.75 | 0.890 / 1.030 | — | GAP (p95) |
| `ksl-manifest` | `dev-fresh` | `leaf` | 136.22 / 159.92 | 156.01 / 188.84 | 138.48 / 195.98 | 0.873 / 0.847 | — | WIN |
| `ksl-manifest` | `dev-fresh` | `caller` | 134.60 / 183.25 | 155.22 / 200.36 | 137.17 / 195.76 | 0.867 / 0.915 | — | WIN |
| `ksl-manifest` | `release-fresh` | `clean` | 134.95 / 145.79 | 246.71 / 259.16 | 227.25 / 242.01 | 0.547 / 0.563 | — | WIN |
| `ksl-manifest` | `release-fresh` | `leaf` | 133.29 / 148.13 | 242.97 / 268.93 | 228.88 / 240.53 | 0.549 / 0.551 | — | WIN |
| `ksl-manifest` | `release-fresh` | `caller` | 134.78 / 147.77 | 243.25 / 255.96 | 229.99 / 239.13 | 0.554 / 0.577 | — | WIN |
| `ksl-manifest` | `incremental` | `clean` | 162.58 / 169.35 | 242.83 / 264.89 | 228.44 / 271.30 | 0.670 / 0.639 | 5/0 | WIN |
| `ksl-manifest` | `incremental` | `noop` | 9.18 / 10.92 | 0.07 / 0.08 | 49.72 / 54.99 | 139.106 / 136.463 | hit | GAP |
| `ksl-manifest` | `incremental` | `leaf` | 76.85 / 88.51 | 80.59 / 87.75 | 191.75 / 215.45 | 0.954 / 1.009 | 1/4 | GAP (p95) |
| `ksl-manifest` | `incremental` | `caller` | 80.49 / 87.16 | 86.77 / 95.53 | 190.61 / 214.64 | 0.928 / 0.912 | 1/4 | WIN |

## 3. 33 build conditions — `gad` (Linux x86-64, core 10, ms `p50 / p95`)

Cells where `Amu/C < 1.0` for **both** `p50` and `p95`: **`6 / 33`** (all 9/9 `release-fresh` beat Clang `-O2` on `p50`; shared-host spikes pushed 4 `release-fresh` `p95` values above Clang).

| Project | Layer | Scenario | Amu (p50 / p95) | Clang (p50 / p95) | Rust (p50 / p95) | `Amu/C` (p50 / p95) | vs Clang |
| --- | --- | --- | ---: | ---: | ---: | ---: | :---: |
| `syntax-conv` | `dev-fresh` | `clean` | 84.14 / 103.85 | 71.93 / 90.93 | 100.99 / 125.53 | 1.170 / 1.142 | GAP |
| `syntax-conv` | `dev-fresh` | `noop` | 84.18 / 98.84 | 69.20 / 98.00 | 97.89 / 117.57 | 1.217 / 1.009 | GAP |
| `syntax-conv` | `dev-fresh` | `leaf` | 83.24 / 97.49 | 71.88 / 95.76 | 100.13 / 137.09 | 1.158 / 1.018 | GAP |
| `syntax-conv` | `dev-fresh` | `caller` | 84.22 / 122.83 | 74.89 / 92.31 | 103.19 / 131.57 | 1.124 / 1.331 | GAP |
| `syntax-conv` | `release-fresh` | `clean` | 126.16 / 145.34 | 286.94 / 341.13 | 373.84 / 457.68 | 0.440 / 0.426 | WIN |
| `syntax-conv` | `release-fresh` | `leaf` | 111.00 / 150.32 | 266.58 / 325.62 | 364.37 / 454.44 | 0.416 / 0.462 | WIN |
| `syntax-conv` | `release-fresh` | `caller` | 106.79 / 151.55 | 278.07 / 426.33 | 373.92 / 442.66 | 0.384 / 0.355 | WIN |
| `syntax-conv` | `incremental` | `clean` | 117.22 / 142.37 | 112.99 / 133.88 | 333.27 / 398.06 | 1.037 / 1.063 | GAP |
| `syntax-conv` | `incremental` | `noop` | 1.99 / 5.23 | 0.05 / 0.06 | 18.47 / 22.27 | 43.304 / 95.164 | GAP |
| `syntax-conv` | `incremental` | `leaf` | 121.66 / 143.83 | 70.95 / 83.51 | 132.14 / 155.78 | 1.715 / 1.722 | GAP |
| `syntax-conv` | `incremental` | `caller` | 114.28 / 146.57 | 76.23 / 88.32 | 133.96 / 159.24 | 1.499 / 1.660 | GAP |
| `refactor-suite` | `dev-fresh` | `clean`\* | 924.81 / 1,761.36 | 190.73 / 218.75 | 202.64 / 236.95 | 4.849 / 8.052 | GAP |
| `refactor-suite` | `dev-fresh` | `noop`\* | 940.35 / 1,626.13 | 189.52 / 214.60 | 201.87 / 242.17 | 4.962 / 7.578 | GAP |
| `refactor-suite` | `dev-fresh` | `leaf`\* | 796.20 / 1,589.30 | 190.94 / 207.49 | 214.98 / 252.31 | 4.170 / 7.660 | GAP |
| `refactor-suite` | `dev-fresh` | `caller`\* | 796.41 / 1,525.12 | 186.62 / 214.67 | 203.25 / 250.49 | 4.268 / 7.105 | GAP |
| `refactor-suite` | `release-fresh` | `clean` | 139.72 / 1,449.31 | 423.64 / 614.18 | 500.50 / 741.68 | 0.330 / 2.360 | GAP (p95) |
| `refactor-suite` | `release-fresh` | `leaf` | 140.21 / 1,063.96 | 469.21 / 639.35 | 495.23 / 705.19 | 0.299 / 1.664 | GAP (p95) |
| `refactor-suite` | `release-fresh` | `caller` | 127.30 / 1,021.98 | 425.57 / 617.72 | 493.88 / 769.89 | 0.299 / 1.654 | GAP (p95) |
| `refactor-suite` | `incremental` | `clean` | 114.99 / 155.88 | 144.44 / 176.01 | 293.02 / 366.72 | 0.796 / 0.886 | WIN |
| `refactor-suite` | `incremental` | `noop` | 1.57 / 5.33 | 0.06 / 0.08 | 13.38 / 17.20 | 24.921 / 63.464 | GAP |
| `refactor-suite` | `incremental` | `leaf` | 114.12 / 183.45 | 55.34 / 67.50 | 106.61 / 134.07 | 2.062 / 2.718 | GAP |
| `refactor-suite` | `incremental` | `caller` | 126.28 / 165.50 | 58.63 / 77.42 | 113.05 / 136.99 | 2.154 / 2.138 | GAP |
| `ksl-manifest` | `dev-fresh` | `clean`\* | 154.57 / 1,420.61 | 169.61 / 214.81 | 139.62 / 166.84 | 0.911 / 6.613 | GAP (p95) |
| `ksl-manifest` | `dev-fresh` | `noop`\* | 152.12 / 1,350.15 | 183.13 / 219.40 | 127.65 / 154.96 | 0.831 / 6.154 | GAP (p95) |
| `ksl-manifest` | `dev-fresh` | `leaf`\* | 126.86 / 1,176.11 | 173.66 / 217.12 | 125.61 / 155.84 | 0.731 / 5.417 | GAP (p95) |
| `ksl-manifest` | `dev-fresh` | `caller`\* | 140.37 / 615.62 | 166.99 / 209.57 | 129.22 / 151.17 | 0.841 / 2.938 | GAP (p95) |
| `ksl-manifest` | `release-fresh` | `clean` | 128.48 / 237.33 | 332.51 / 408.85 | 343.95 / 408.96 | 0.386 / 0.580 | WIN |
| `ksl-manifest` | `release-fresh` | `leaf` | 131.93 / 619.68 | 328.40 / 431.48 | 364.85 / 438.41 | 0.402 / 1.436 | GAP (p95) |
| `ksl-manifest` | `release-fresh` | `caller` | 128.19 / 211.05 | 330.47 / 415.93 | 348.77 / 431.74 | 0.388 / 0.507 | WIN |
| `ksl-manifest` | `incremental` | `clean` | 154.09 / 508.92 | 235.35 / 253.16 | 375.11 / 450.66 | 0.655 / 2.010 | GAP (p95) |
| `ksl-manifest` | `incremental` | `noop` | 3.40 / 6.05 | 0.10 / 0.11 | 21.81 / 28.64 | 35.469 / 55.009 | GAP |
| `ksl-manifest` | `incremental` | `leaf` | 154.62 / 597.35 | 74.34 / 80.81 | 145.94 / 158.08 | 2.080 / 7.392 | GAP |
| `ksl-manifest` | `incremental` | `caller` | 156.99 / 385.71 | 79.90 / 90.62 | 142.93 / 158.50 | 1.965 / 4.256 | GAP |

\* Shared-host CPU contention window on `gad` (load `15.8 -> 35.6`, `cpuBusy` up to `86.4%`).

## 4. Warm runtime parity (`p50 / p95` ms, peak RSS, binary size)

| Host | Project | Amu | Clang `-O2` | Rust `-O2` | `Amu/C` (p50 / p95) | Amu RSS | Amu size |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `21mbp.local` (M1 Max) | `syntax-conv` | 2.808 / 3.467 | 2.723 / 3.229 | 2.958 / 3.241 | 1.031 / 1.074 | 1.48 MB | 133,152 B |
| `21mbp.local` (M1 Max) | `refactor-suite` | 17.418 / 17.744 | 7.327 / 7.857 | 8.053 / 8.568 | 2.377 / 2.258 | 1.72 MB | 182,400 B |
| `21mbp.local` (M1 Max) | `ksl-manifest` | 37.451 / 39.827 | 10.125 / 10.831 | 11.127 / 11.746 | 3.699 / 3.677 | 1.47 MB | 133,152 B |
| `gad` (x86-64, core 10) | `syntax-conv` | 1.792 / 4.463 | 1.524 / 3.732 | 1.621 / 2.632 | 1.176 / 1.196 | 4.05 MB | 259,240 B |
| `gad` (x86-64, core 10) | `refactor-suite` | 21.737 / 25.323 | 4.739 / 5.962 | 5.515 / 6.852 | 4.587 / 4.247 | 4.30 MB | 300,200 B |
| `gad` (x86-64, core 10) | `ksl-manifest` | 91.270 / 103.756 | 8.636 / 10.406 | 10.027 / 12.630 | 10.569 / 9.971 | 4.05 MB | 251,048 B |

Compared to `real-projects-post-20261221` (`5ed0dd12`) and `automatic-release-20270101` (`#2066`), no runtime regression was observed:
- `refactor-suite`: macOS RSS `996.5 MB -> 1.72 MB` (`20.50× -> 2.38× C`), Linux `48.02 MB -> 4.30 MB` (`7.95×` post-`#2066` `-> 4.59× C` post-`#2073`).
- `ksl-manifest`: macOS RSS `53.3 MB -> 1.47 MB` (`7.92× -> 3.70× C`), Linux `49.67 MB -> 4.05 MB` (`17.00×` post-`#2066` `-> 10.57× C`).

## 5. Honest gaps remaining (`KOTOBA-1064` stays `In Progress`)

1. **Linux x86-64 has no per-module `KSEEDO1` reuse**: `seed/76-x86_64-static-cache.kotoba` implements whole-program `KPC1` only (`kmodCountClean=0`), so single-file edits (`leaf`, `caller`, `p61 leaf-body`) recompile the full project (`114.12–156.99 ms` vs split C `-O0` `55.34–79.90 ms`).
2. **Linux x86-64 has no default cache**: omitting `--cache-dir` yields `cache=off reason=disabled`.
3. **Apple M4 (`zebulun`) same-machine rerun pending**: `zebulun` was offline (23d); `21mbp.local` (Apple M1 Max) ran instead.
4. **Shared-host load on `gad`**: CPU contention spiked during `refactor-suite dev-fresh` and `ksl-manifest dev-fresh`; a quiet-host Linux rerun is still needed for tail-latency verification.
5. **Remaining `< 1.0× C` cells**: `15/33` on `21mbp.local` and `6/33` on `gad`. Warm `noop` hits (`9.18–11.60 ms` M1 Max, `1.57–3.40 ms` x86-64) beat Cargo incremental (`49.72–52.16 ms`, `13.38–21.81 ms`) but remain slower than split C `-O0` (`0.04–0.10 ms`). Runtime remains slower than Clang `-O2` on all 6 rows (`1.031×–3.699×` M1 Max, `1.176×–10.569×` x86-64).

## Reproduction

```console
(cd docs/benchmarks/kotoba-1064-20270101 && shasum -a 256 -c SHA256SUMS)
python3 docs/benchmarks/kotoba-1064-20270101/bench_1064.py \
  --amu bin/amu \
  --rustc /path/to/rustc \
  --cargo /path/to/cargo \
  --clang /usr/bin/clang \
  --projects docs/benchmarks/real-projects-20261221/projects \
  --out /tmp/amu-1064-out \
  --work /tmp/amu-1064-work \
  --commit 6f3701c79 \
  --reps 24
```

On Linux x86-64 add `--pin-core <core>` and point `--amu` to `bin/x86_64-linux/amu`.
