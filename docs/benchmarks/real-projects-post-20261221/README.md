# Real multi-module & `chain`/`fanout` post-change paired rerun (`5ed0dd12` vs `e7de972b` vs Clang 17 vs Rust 1.95.0) · 2026-12-22

**Post-change paired rerun** for [KOTOBA-1064](https://linear.app/kotobalabs/issue/KOTOBA-1064), [KOTOBA-1062](https://linear.app/kotobalabs/issue/KOTOBA-1062), and [KOTOBA-1063](https://linear.app/kotobalabs/issue/KOTOBA-1063) (run `amu-helium-20261221T1024Z`) on the **exact same isolated Mac mini (`zebulun-lan`)** as the [PR #1983 baseline](../real-projects-20261221/README.md).

Combined post-change `origin/main` **`5ed0dd128ff674501776a63166b36fb0d56b2517`** merges:
- PR #1983 (`KOTOBA-1064` baseline): `c5ac57b6019204fbe1bd5e3c23291b4f6d168a32`
- PR #1984 (`KOTOBA-1062` `opt2_d4` T2 budget + `of-run`/`cf-run` indexing): `91b022e2587b7444c25b455be515c0558016d70a`
- PR #1985 (`KOTOBA-1063` `KPC1` persistent cache + HW SHA-256 + `O(N log N)` KSL2 + `opt2_d4` binding): `5ed0dd128ff674501776a63166b36fb0d56b2517`

> The previous baseline directory [`docs/benchmarks/real-projects-20261221/`](../real-projects-20261221/README.md) is preserved untouched.

## Headline results

- **Build cells beating Apple Clang 17 (`Amu/C < 1.0` for BOTH p50 and p95):** jumped from **3 / 33 (9.1%)** in PR #1983 → **12 / 33 (36.4%)** at `5ed0dd12`.
  - **All 9 / 9 `release-fresh` (`-O2` matched) cells now beat BOTH Apple Clang 17 and `rustc 1.95.0`** (`0.52×–0.68×` Clang p50, `0.57×–0.78×` Clang p95 — **32%–48% faster than Clang `-O2`**).
  - **2 / 3 `incremental clean` cells** (`refactor-suite` **0.96×/0.90×**, `ksl-manifest` **0.67×/0.66×**) and **`ksl-manifest dev-fresh leaf`** (**0.99×/0.99×**) also beat Clang `-O0`.
- **Same-session paired multi-module speedup (`stage-paired.json`, 24 trials alternating pre/post):**
  - `syntax-conv` (2m chain): `136.54 ms` → **`71.12 ms` fresh (`1.92×`)** → **`21.84 ms` warm `KPC1` hit (`6.25×`)**
  - `refactor-suite` (4m diamond): `161.74 ms` → **`92.98 ms` fresh (`1.74×`)** → **`22.43 ms` warm `KPC1` hit (`7.21×`)**
  - `ksl-manifest` (5m fan-in): `148.20 ms` → **`82.06 ms` fresh (`1.81×`)** → **`24.83 ms` warm `KPC1` hit (`5.97×`)**
  - `native-project-cli` (8m, 3,560 LOC, Amu-only): `427.35 ms` → **`297.21 ms` fresh (`1.44×`)** → **`31.53 ms` warm `KPC1` hit (`13.55×`)**
- **Single-machine `chain` & `fanout` (`zebulun-lan`, Apple Clang 17 + `rustc 1.95.0`):**
  - `chain-1024`: `11,558.70 ms` → **`440.78 ms` (`26.22×`, `-83.6%` binary size)**; `chain-4096`: `EHOST` → **`1,798.86 ms`**
  - `fanout-1024`: `336.25 ms` → **`179.64 ms` (`1.87×`, beats `rustc 1.95.0` `189.56 ms`)**
  - `fanout-4096`: `1,099.69 ms` → **`501.88 ms` (`2.19×`, beats `rustc 1.95.0` `723.83 ms` by 30.7%)**
- **Warm runtime performance:** zero regression vs `e7de972b` (`syntax-conv` `1.08` vs `1.09 ms`, `refactor-suite` `82.31` vs `81.95 ms`, `ksl-manifest` `37.94` vs `38.20 ms`), and the large runtime/RSS gaps vs C `-O2` remain (`20.50×` / `996.5 MB` on `refactor-suite`, `7.92×` / `53.3 MB` on `ksl-manifest`).

## Environment and pinned binaries

Measured on **`zebulun-lan`** (exact same machine, OS, SDK, Clang, and Rust toolchain as PR #1983):

| Field | Value |
| --- | --- |
| CPU / RAM | Apple M4, 10 physical / 10 logical cores, 16 GiB RAM |
| OS / SDK | macOS 26.7.2 (`25G332`), SDK 26.2 |
| Observer | Node `v26.4.0`, [`harness-post.mts`](harness-post.mts) SHA-256 `0ecb154d4d1603856d61a304dca1384fd5402c430cd8d5543e581cd9341eb29c` |
| Amu pre (`e7de972b`) | `amu-cli.macho` `c66e53c7e20db535c9d279ff4d5d9da0cb4832ed8b3cc3136beecfd463a769a8` (`amu-full-root` `f5bd2776…`, `packager` `1c953795…`) |
| Amu post (`5ed0dd12`) | `amu-cli.macho` `617666e9b869c9bbb1a044cafd7f242bacf26f3665b1a58b1395224456c7cff1` (`amu-full-root` `5595cb71…`, `packager` `1c2490df…`) |
| Apple Clang | `17.0.0 (clang-1700.6.4.2)`, `/usr/bin/clang` SHA-256 `61e77a2d557f8677a9da3b403c054c8b6e2d2ba5f6389bce100b55b65977df2e` |
| Rust toolchain | `rustc 1.95.0 (59807616e 2026-04-14)`, LLVM `22.1.2`, SHA-256 `b829b733131d4e1673eeebd1f34d06ae1e9ff4977b051313cf42e2a9e79ecf1c`, `librustc_driver` `d41766d9ed6e9c7959eeb7678b9a6bb301f70948664cd39a8a0d2d83ad23d54e`, `cargo 1.95.0 (f2d3ce0bd 2026-03-21)` |

Full metadata and source SHA-256s: [`raw/environment.json`](raw/environment.json). All remote scratch files under `/private/tmp/amu-1064-scratch` were removed after measurement.

## Quietness & trial counts

- **Real multi-module campaign (`harness-post.mts`):** `2,376/2,376` build trials + `216/216` runtime trials + `384` paired stage probes (`check`/`compile`/`hit`/`leafMiss`). **All 13 batch runs passed `quiet = true`** (`cpuBusy <= 8.71%` at both endpoints; **0 excluded batches**). Every single trial verified exit `0`, empty stderr, and exact stdout hash across `base`, `leaf`, and `caller` (27/27 equivalence).
- **`KPC1` audit:** `incremental` used mode-`0700` `--cache-dir` under `/private/tmp` (`--cache-stats` recorded `miss-store` on `clean`/`leaf`/`caller` and `hit` on `noop` for 100% of trials; warm hit binary SHA-256 matched clean binary byte-for-byte). Fresh layers (`dev-fresh` / `release-fresh`) ran ordinary `compile --no-cache` (clearly separated from `KPC1` warm cache hits).
- **`bench-1062.mts` quietness note:** `fanout-post-24reps.json` passed `< 10%` at both endpoints (`9.30% -> 3.60%`). The other four runs slightly exceeded `10%` at one endpoint because `bench-1062.mts` samples CPU busy once without waiting: `chain-post-24reps.json` (`11.91% -> 3.88%`), `chain-pre-small-24reps.json` (`11.09% -> 11.63%`), `chain-pre-1024-5reps.json` (`11.44% -> 10.28%`), `fanout-pre-24reps.json` (`2.44% -> 11.98%`). All raw samples are preserved unmodified.

## 1. Fresh-process builds: `dev-fresh` vs `release-fresh` (ms p50 / p95)

`dev-fresh` compares post-change `amu compile --no-cache` (no `-O0` multi-module flag exists) against Apple Clang `-O0` (unity) and `rustc -C opt-level=0`. `release-fresh` compares against matched `-O2`.

### `syntax-conv` (2 modules, chain)

| Layer | Scenario | Pre Amu (`e7de972b`) | Post Amu (`5ed0dd12`) | Speedup | Post/C p50 / p95 | Clang 17 | rustc 1.95 | Status |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `dev-fresh` | clean | 166.88 / 179.65 | 109.98 / 120.08 | 1.52× | 1.68× / 1.29× | 65.30 / 92.78 | 97.90 / 126.13 | GAP |
| `dev-fresh` | noop | 152.31 / 177.93 | 92.09 / 118.16 | 1.65× | 1.48× / 1.26× | 62.33 / 93.39 | 95.37 / 127.74 | GAP |
| `dev-fresh` | leaf | 148.54 / 180.43 | 93.27 / 120.62 | 1.59× | 1.49× / 1.36× | 62.70 / 88.42 | 97.43 / 125.53 | GAP |
| `dev-fresh` | caller | 152.26 / 177.61 | 92.09 / 118.21 | 1.65× | 1.48× / 1.26× | 62.40 / 93.70 | 100.49 / 126.27 | GAP |
| `release-fresh` | clean | 148.24 / 177.83 | **86.97 / 114.62** | **1.70×** | **0.67× / 0.78×** | 130.73 / 147.35 | 179.78 / 209.61 | **WIN** |
| `release-fresh` | leaf | 151.37 / 172.75 | **87.70 / 111.08** | **1.73×** | **0.67× / 0.72×** | 131.23 / 154.17 | 186.64 / 201.46 | **WIN** |
| `release-fresh` | caller | 148.26 / 179.38 | **90.06 / 110.23** | **1.65×** | **0.68× / 0.71×** | 131.70 / 154.83 | 184.80 / 202.82 | **WIN** |

### `refactor-suite` (4 modules, diamond DAG)

| Layer | Scenario | Pre Amu (`e7de972b`) | Post Amu (`5ed0dd12`) | Speedup | Post/C p50 / p95 | Clang 17 | rustc 1.95 | Status |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `dev-fresh` | clean | 177.67 / 188.86 | 110.43 / 124.01 | 1.61× | 1.35× / 1.36× | 81.75 / 91.20 | 97.27 / 114.81 | GAP |
| `dev-fresh` | noop | 170.03 / 181.66 | 106.80 / 117.74 | 1.59× | 1.35× / 1.25× | 79.08 / 94.05 | 94.48 / 114.44 | GAP |
| `dev-fresh` | leaf | 169.42 / 182.33 | 105.25 / 116.53 | 1.61× | 1.33× / 1.28× | 79.26 / 91.15 | 94.36 / 114.75 | GAP |
| `dev-fresh` | caller | 168.55 / 181.31 | 101.36 / 118.24 | 1.66× | 1.24× / 1.23× | 81.93 / 95.91 | 94.61 / 114.64 | GAP |
| `release-fresh` | clean | 176.39 / 193.97 | **109.74 / 129.42** | **1.61×** | **0.52× / 0.57×** | 213.03 / 227.63 | 217.57 / 244.42 | **WIN** |
| `release-fresh` | leaf | 175.80 / 185.61 | **108.59 / 128.18** | **1.62×** | **0.53× / 0.57×** | 203.39 / 226.37 | 220.11 / 242.58 | **WIN** |
| `release-fresh` | caller | 173.65 / 189.58 | **108.62 / 129.45** | **1.60×** | **0.53× / 0.58×** | 203.71 / 221.43 | 213.76 / 243.04 | **WIN** |

### `ksl-manifest` (5 modules, fan-in DAG)

| Layer | Scenario | Pre Amu (`e7de972b`) | Post Amu (`5ed0dd12`) | Speedup | Post/C p50 / p95 | Clang 17 | rustc 1.95 | Status |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `dev-fresh` | clean | 151.63 / 160.42 | 88.68 / 98.35 | 1.71× | 1.08× / 0.97× | 81.72 / 101.72 | 81.75 / 93.33 | GAP (p50) |
| `dev-fresh` | noop | 148.89 / 160.71 | 80.62 / 93.12 | 1.85× | 0.99× / 1.02× | 81.14 / 91.66 | 81.58 / 93.43 | GAP (p95) |
| `dev-fresh` | leaf | 149.70 / 157.62 | **80.21 / 92.80** | **1.87×** | **0.99× / 0.99×** | 81.15 / 93.63 | 82.01 / 93.05 | **WIN** |
| `dev-fresh` | caller | 149.10 / 165.12 | 81.28 / 93.92 | 1.83× | 1.00× / 1.10× | 81.33 / 85.26 | 82.31 / 93.49 | GAP |
| `release-fresh` | clean | 158.69 / 179.24 | **91.46 / 106.19** | **1.74×** | **0.62× / 0.65×** | 147.84 / 164.61 | 150.30 / 166.66 | **WIN** |
| `release-fresh` | leaf | 155.35 / 178.40 | **91.29 / 106.90** | **1.70×** | **0.66× / 0.67×** | 137.85 / 160.25 | 144.39 / 172.59 | **WIN** |
| `release-fresh` | caller | 155.98 / 174.40 | **90.92 / 108.60** | **1.72×** | **0.66× / 0.67×** | 138.12 / 161.10 | 145.88 / 166.68 | **WIN** |

## 2. Incremental / split builds (`incremental`, `KPC1` persistent cache, ms p50 / p95)

| Project | Scenario | Pre Amu (no cache) | Post Amu (`KPC1`) | Speedup | Post/C p50 / p95 | Split C `-O0` | Cargo inc | `cache` | `KPC1` bytes | Status |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| `syntax-conv` | clean | 174.62 / 180.28 | 115.68 / 117.59 | 1.51× | 1.35× / 1.05× | 85.59 / 112.10 | 154.60 / 183.97 | `miss-store` | 117,551 | GAP |
| `syntax-conv` | noop | 171.72 / 176.31 | 52.31 / 57.99 | **3.28×** | 1,341× / 1,054× | 0.04 / 0.06 | 18.30 / 28.03 | `hit` | 117,551 | GAP |
| `syntax-conv` | leaf | 174.46 / 179.39 | 114.67 / 118.75 | 1.52× | 1.39× / 1.34× | 82.61 / 88.55 | 125.25 / 138.87 | `miss-store` | 117,551 | GAP |
| `syntax-conv` | caller | 170.92 / 180.20 | 114.69 / 117.73 | 1.49× | 1.61× / 1.30× | 71.01 / 90.21 | 107.88 / 133.72 | `miss-store` | 117,551 | GAP |
| `refactor-suite` | clean | 175.93 / 185.84 | **110.96 / 119.61** | **1.59×** | **0.96× / 0.90×** | 115.84 / 133.43 | 166.11 / 182.59 | `miss-store` | 166,799 | **WIN** |
| `refactor-suite` | noop | 172.09 / 180.63 | 32.49 / 39.54 | **5.30×** | 2,166× / 1,582× | 0.01 / 0.03 | 8.31 / 15.34 | `hit` | 166,799 | GAP |
| `refactor-suite` | leaf | 172.62 / 182.25 | 109.18 / 117.66 | 1.58× | 2.20× / 1.90× | 49.72 / 61.85 | 101.49 / 120.45 | `miss-store` | 166,799 | GAP |
| `refactor-suite` | caller | 172.27 / 180.35 | 109.66 / 116.75 | 1.57× | 2.16× / 1.80× | 50.72 / 65.02 | 101.92 / 119.68 | `miss-store` | 166,799 | GAP |
| `ksl-manifest` | clean | 147.80 / 160.01 | **84.12 / 96.21** | **1.76×** | **0.67× / 0.66×** | 125.97 / 145.07 | 143.71 / 160.14 | `miss-store` | 117,551 | **WIN** |
| `ksl-manifest` | noop | 144.29 / 156.13 | 22.27 / 32.03 | **6.48×** | 1,484× / 1,602× | 0.01 / 0.02 | 8.54 / 13.11 | `hit` | 117,551 | GAP |
| `ksl-manifest` | leaf | 147.09 / 159.31 | 80.78 / 94.42 | 1.82× | 1.81× / 1.92× | 44.53 / 49.30 | 94.86 / 106.75 | `miss-store` | 117,551 | GAP |
| `ksl-manifest` | caller | 145.92 / 160.87 | 81.34 / 98.18 | 1.79× | 1.67× / 1.82× | 48.64 / 53.94 | 95.36 / 111.43 | `miss-store` | 117,551 | GAP |

Note: on `ksl-manifest` (5 modules), post-change Amu `leaf`/`caller` (`80.78` / `81.34 ms`) already beats Cargo incremental (`94.86` / `95.36 ms`) even though `KPC1` is whole-project (`miss-store`). `syntax-conv` `noop` hit was `52.31 ms` inside the interleaved loop vs `21.84 ms` in standalone `stage-paired.json`.

## 3. Same-session paired stage breakdown & 8-module `native-project-cli` (`raw/stage-paired.json`)

| Project | Mod | Pre `check` | Post `check` | Pre `compile` | Post `compile --no-cache` | Post `KPC1 hit` | Leaf `miss-store` | RSS Pre→Post (`compile` / `hit`, MB) | `KPC1` B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `syntax-conv` | 2 | 117.95 | 57.47 (`2.05×`) | 136.54 / 151.72 | 71.12 / 72.18 (`1.92×`) | **21.84 / 24.47 (`6.25×`)** | 72.22 / 74.27 | 128.5 → 164.4 / 164.8 | 117,551 |
| `refactor-suite` | 4 | 142.08 | 78.04 (`1.82×`) | 161.74 / 167.88 | 92.98 / 104.59 (`1.74×`) | **22.43 / 25.10 (`7.21×`)** | 95.02 / 97.81 | 134.4 → 169.8 / 169.5 | 166,799 |
| `ksl-manifest` | 5 | 129.38 | 68.25 (`1.90×`) | 148.20 / 164.98 | 82.06 / 91.19 (`1.81×`) | **24.83 / 29.62 (`5.97×`)** | 83.50 / 93.46 | 127.8 → 163.7 / 164.5 | 117,551 |
| `native-project-cli` | 8 | 389.40 | 273.12 (`1.43×`) | 427.35 / 461.62 | 297.21 / 302.28 (`1.44×`) | **31.53 / 34.88 (`13.55×`)** | 303.78 / 321.36 | 174.3 → 206.7 / 203.7 | 527,951 |

## 4. Warm runtime performance (`runtime`, ms p50 / p95)

| Project | Pre Amu | Post Amu (`5ed0dd12`) | Post/C `-O2` | C `-O2` | Rust `-O2` | C `-O0` / Rs `-O0` | RSS MB (A/C/R) | Size KB (A/C/R) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `syntax-conv` | 1.09 | 1.08 / 3.18 | 1.09× / 1.05× | 0.99 / 3.04 | 1.15 / 3.98 | 0.95 / 1.11 | 2.3 / 1.5 / 1.7 | 114.0 / 33.6 / 474.1 |
| `refactor-suite` | 81.95 | **82.31 / 92.22** | **20.50× / 20.62×** | 4.02 / 4.47 | 4.64 / 5.27 | 8.65 / 11.54 | **996.5 / 1.8 / 2.3** | 162.1 / 49.9 / 491.1 |
| `ksl-manifest` | 38.20 | **37.94 / 38.68** | **7.92× / 7.71×** | 4.79 / 5.01 | 5.39 / 5.70 | 14.96 / 35.23 | **53.3 / 1.5 / 1.8** | 114.0 / 34.1 / 474.7 |

## 5. Single-machine `chain` & `fanout` (`bench-1062.mts` on `zebulun-lan`, ms p50 / p95)

| Workload | Size | Pre (`e7de972b`) | Post (`5ed0dd12`) | Speedup | Apple Clang 17 | Post/C p50 / p95 | rustc 1.95.0 | Post/Rust | Bytes (A/C/R) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `chain` | 1 | 105.99 / 134.37 | 75.81 / 78.83 | 1.40× | 55.99 / 70.59 | 1.35× / 1.12× | 64.26 / 85.41 | 1.18× | 51,072 / 33,448 / 467,176 |
| `chain` | 128 | 718.69 / 753.44 | 153.99 / 158.75 | 4.67× | 58.25 / 75.92 | 2.64× / 2.09× | 77.09 / 97.46 | 2.00× | 100,320 / 36,264 / 506,856 |
| `chain` | 1,024 | 11,558.70 / 11,627.50\* | **440.78 / 458.39** | **26.22×** | 98.17 / 102.00 | 4.49× / 4.49× | 163.93 / 187.80 | 2.69× | 428,640 / 106,584 / 752,904 |
| `chain` | 4,096 | `EHOST` (skipped) | **1,798.86 / 1,908.04** | n/a | 180.57 / 183.92 | 9.96× / 10.37× | 482.24 / 504.85 | 3.73× | 1,150,944 / 346,008 / 1,630,088 |
| `fanout` | 1 | 106.06 / 138.01 | 74.58 / 77.89 | 1.42× | 59.47 / 69.97 | 1.25× / 1.11× | 65.74 / 84.62 | 1.13× | 51,072 / 33,448 / 467,176 |
| `fanout` | 128 | 180.60 / 196.32 | 129.16 / 134.62 | 1.40× | 57.65 / 74.65 | 2.24× / 1.80× | 81.58 / 102.55 | 1.58× | 67,488 / 36,264 / 506,856 |
| `fanout` | 1,024 | 336.25 / 359.14 | **179.64 / 182.29** | **1.87×** | 81.62 / 101.59 | 2.20× / 1.79× | 189.56 / 212.31 | **0.95×** | 182,400 / 106,648 / 835,464 |
| `fanout` | 4,096 | 1,099.69 / 1,154.85 | **501.88 / 520.57** | **2.19×** | 171.80 / 188.36 | 2.92× / 2.76× | 723.83 / 748.48 | **0.69×** | 559,968 / 379,096 / 2,009,864 |

\* Pre-change `chain-1024` used 5 reps (`raw/chain-pre-1024-5reps.json`); all other cells used 24 reps.

## Remaining gaps (`>= 1.0×`) and root causes

1. **Multi-module `leaf`/`caller` edits (`1.39×–2.20×` vs split C `-O0`, `cache=miss-store`)** → **`KOTOBA-1063` Phase 3 (`drv-pj-emitmod` `io-write-bytes` in `seed/90-drv.kotoba` / `seed/02-io.kotoba`)**: `KPC1` is whole-project; editing 1 module still re-checks and re-emits all modules instead of reusing per-module `KSEEDO1` objects.
2. **Multi-module `noop` warm hit (`22–52 ms` vs `0.01–0.04 ms` split C / `8.3–18.3 ms` Cargo)** → fail-closed HW SHA-256 binary pin checks (`mc-pinned?` on `amu-full-root` + `kotoba-packager-root`) + source hashing + Mach-O copy/chmod on every invocation. Already meets `KOTOBA-988` (`< 50 ms` 61-mod unchanged rebuild).
3. **`dev-fresh` (`1.00×–1.68×` vs Clang `-O0`, except `ksl-manifest leaf` `0.99×`)** → no `-O0` / `compile-dev` multi-module flag exists yet.
4. **`chain-128/1024/4096` (`2.64×–9.96×` vs Clang, `2.00×–3.73×` vs `rustc`) & `fanout-128/1024/4096` (`2.20×–2.92×` vs Clang)** → **`KOTOBA-1062` Step 3**: post-change `opt2_d4` cut `chain-1024` by `26.2×`, and `fanout-1024/4096` now beat `rustc 1.95.0`, but `chain-1024` (`440.78 ms`) still trails Clang (`98.17 ms`) and `rustc` (`163.93 ms`).
5. **Warm runtime & RSS (`refactor-suite` `20.50×` / `996.5 MB`, `ksl-manifest` `7.92×` / `53.3 MB`)** → runtime codegen & lack of arena reclamation inside loops (separate from compile time).
6. **CLI RSS trade-off (`+30–36 MB`)** → `amu-cli.macho` grew slightly (`3.14` → `3.22 MB`) and peak RSS rose from `128–174 MB` to `164–207 MB` with the embedded `KPC1` cache & HW SHA-256 code.

## Reproduction

```console
B="docs/benchmarks/real-projects-post-20261221"
(cd "$B" && shasum -a 256 -c SHA256SUMS)
mkdir -p -m 700 /private/tmp/amu-1064-repro/out /private/tmp/amu-1064-repro/work
node "$B/harness-post.mts" \
  --amu-post /path/to/post/amu-cli.macho \
  --amu-pre /path/to/pre/amu-cli.macho \
  --rustc /path/to/rustc \
  --cargo /path/to/cargo \
  --clang /usr/bin/clang \
  --projects docs/benchmarks/real-projects-20261221/projects \
  --repo-src src \
  --out /private/tmp/amu-1064-repro/out \
  --work /private/tmp/amu-1064-repro/work \
  --reps 24
```
