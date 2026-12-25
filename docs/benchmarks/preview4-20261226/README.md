# Preview 4 build & self-compile benchmark (`5855d642f` vs Apple Clang 17 vs Rust 1.98.0) · 2026-12-25

Reproducible benchmark pack for `kotoba-preview-4` (`5855d642f`, KOTOBA-1064 Round 2: Waves 1–3 T2 compiler optimizations + Round 1 `glx-prepare`/fast-skips/in-place warm `amu run`). All outputs are **100% byte-for-byte identical** to `79219cf4b` (`chain-128..4096`, `FULL-MANIFEST` `51f176512590fdf1`, and the multi-feature stress test `6256489fa545afa3`).

> No derived pins were changed on `kotoba-preview-4`. The CLI under test was built locally from `5855d642f` sources inside a temporary directory on the benchmark host (with SHA-256 hashes recorded below).

## Environment and pinned binaries

Measured on **`judah-lan`** (quiet Apple M4 Mac mini, load `1.70, 1.81, 2.04` → `2.37, 2.35, 2.26`):

| Field | Value |
| --- | --- |
| CPU / RAM | Apple M4, 10 logical cores, 16 GiB RAM |
| OS / Build | macOS `26.7.2` (`25G332`), `darwin-arm64` |
| Observer | Node `v26.4.0`, [`bench-preview4.mts`](bench-preview4.mts), `24` measured reps (`12` for `chain-4096`/`fanout-4096`) after `2` warmup reps |
| Amu commit | `5855d642f` (base `79219cf4b`) |
| Amu CLI (`amu`) | `02044e6af51525bdf934f57f68ab15d9d5fabdb4687a097cdd57c644ab1ded8f` |
| Amu compiler (`amu-full-root.macho`) | `6b051a2553498c1578249dab4126a677215d0bfe091f3f520e723d574769fb6a` |
| Amu packager (`kotoba-packager-root.macho`) | `de030d9bb37a4b36aec98255edb98b43a870deaa164ea051e984d656e9b63dd3` |
| Apple Clang | `Apple clang version 17.0.0 (clang-1700.6.4.2)`, SHA-256 `61e77a2d557f8677a9da3b403c054c8b6e2d2ba5f6389bce100b55b65977df2e` |
| Rust toolchain | `rustc 1.98.0 (88d9e12ae 2026-08-18) (Homebrew)`, `cargo 1.98.0 (797e8a9bc 2026-08-05) (Homebrew)` |

Note: the previous [`real-projects-post-20261221`](../real-projects-post-20261221/README.md) pack ran on `zebulun-lan` (also Apple M4, 16 GiB, macOS `26.7.2`, Clang `17.0.0`) with `rustc 1.95.0`. `judah-lan` has `rustc 1.98.0`. All raw samples are in [`raw/`](raw/).

## 1. Real multi-module projects (ms, p50 / p95, `24` runs)

`warm_pins_miss` measures a rebuild **after a leaf file edit** on a machine where `amu` has run before (`pins.kci` is warm, so the compiler/packager binaries are not re-hashed) — it is **not** a cold first build of the project. `no_cache` passes `--no-cache` (disables `pins.kci`, forcing full SHA-256 verification of the compiler and packager binaries on every invocation).

| Project | Mod | Amu `no_cache` | Amu `warm_pins_miss` | Amu `hit` (noop) | Amu `warm_run` | Clang `-O0` | Clang `-O2` | `make` noop | `make` leaf | `rustc -O0` | `rustc -O2` | `cargo` noop | `cargo` leaf |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `syntax-conv` | 2 | 81.83 / 83.85 | 52.97 / 53.85 | **3.76 / 3.89** | **5.07 / 5.20** | 52.33 / 53.46 | 113.47 / 115.66 | 5.18 / 5.43 | 49.38 / 51.64 | 88.07 / 88.89 | 258.50 / 260.05 | 93.87 / 95.40 | 94.22 / 95.17 |
| `refactor-suite` | 4 | 108.68 / 109.82 | **58.79 / 60.35** | **4.61 / 4.80** | 94.08 / 111.40 | 77.56 / 82.17 | 199.48 / 203.16 | 5.21 / 5.40 | 49.19 / 50.12 | 106.72 / 115.31 | 238.67 / 239.75 | 100.05 / 102.18 | 100.52 / 102.69 |
| `ksl-manifest` | 5 | 94.66 / 95.64 | **46.49 / 47.16** | **3.79 / 3.91** | 43.14 / 44.00 | 80.28 / 80.96 | 136.19 / 138.72 | 5.28 / 5.37 | 46.15 / 46.93 | 93.01 / 94.45 | 242.78 / 245.34 | 94.95 / 96.41 | 95.65 / 96.87 |

`amu check` (ms, p50 / p95, `24` runs):

| Project | `check --no-cache` | `check` (warm cache) |
| --- | ---: | ---: |
| `syntax-conv` | 62.47 / 63.83 | **2.09 / 2.22** |
| `refactor-suite` | 87.64 / 89.14 | **2.59 / 2.66** |
| `ksl-manifest` | 75.15 / 76.62 | **2.38 / 2.43** |

Per-phase breakdown (earlier `judah-lan` Round 2 profile on `79219cf4b`, `--no-cache`, median ms):

| Project | Mod | Total | `check` | `compile` | `extract` | `pack` | `sign` | CLI / `pins` overhead |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `syntax-conv` | 2 | 77.45 | 63.82 | 40.81 | 2.15 | 2.24 | 6.82 | 25.44 |
| `refactor-suite` | 4 | 105.19 | 90.22 | 66.20 | 2.32 | 2.48 | 6.87 | 27.31 |
| `ksl-manifest` | 5 | 91.57 | 76.63 | 53.37 | 2.15 | 2.25 | 6.75 | 27.06 |

Key observations:
- With default cache (`pins.kci` warm), **all 3 projects beat `make` noop** (`3.76–4.61 ms` vs `5.18–5.28 ms`), **beat Clang `-O2` by `2.1×–3.4×`**, **beat `rustc -O0` by `1.7×–2.0×`**, **beat `rustc -O2` by `4.1×–5.2×`**, and **beat `cargo` incremental leaf builds by `1.7×–2.1×`**.
- **Where we lose on real projects:** `syntax-conv` `warm_pins_miss` (`52.97 ms`) is `0.64 ms` behind Clang `-O0` (`52.33 ms`); `make` leaf (`46.15–49.38 ms`) is faster than `warm_pins_miss` on all 3 projects (`+0.34` to `+9.60 ms`); and `no_cache` loses to Clang `-O0` on all 3 projects because `--no-cache` disables `pins.kci` and re-hashes the compiler and packager binaries on every invocation.

## 2. Single-file `chain` & `fanout` (ms, p50 / p95)

`24` measured runs (`12` for `4096`), `2` warmup dropped.

| Workload | Amu `no_cache` | Amu `warm_pins_miss` | Amu `hit` | Clang `-O0` | Clang `-O2` | `rustc -O0` | `rustc -O2` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `chain-128` | 66.42 / 67.35 | 43.88 / 44.33 | 5.43 / 5.59 | 34.23 / 34.86 | 36.31 / 36.60 | 60.17 / 60.77 | 64.76 / 65.17 |
| `chain-256` | 91.95 / 93.68 | 69.64 / 70.84 | 7.29 / 7.49 | 37.44 / 37.96 | 40.94 / 42.03 | 69.16 / 70.81 | 78.01 / 78.90 |
| `chain-512` | 123.75 / 126.03 | 103.64 / 105.33 | 10.97 / 11.28 | 43.39 / 44.16 | 50.48 / 51.39 | 87.15 / 88.82 | 109.46 / 111.19 |
| `chain-1024` | 208.87 / 212.66 | 190.26 / 194.74 | 18.94 / 19.40 | 56.44 / 57.28 | 69.65 / 70.91 | 123.42 / 125.77 | 190.28 / 194.41 |
| `chain-2048` | 394.05 / 402.80 | 374.92 / 382.75 | 34.57 / 35.12 | 82.79 / 84.11 | 109.72 / 112.03 | 196.23 / 199.75 | 433.80 / 440.42 |
| `chain-4096` | 688.76 / 707.62 | 680.54 / 688.20 | 62.18 / 63.36 | 134.22 / 136.45 | 196.62 / 200.16 | 345.76 / 352.10 | 1274.05 / 1287.56 |
| `fanout-128` | 55.81 / 56.72 | 36.31 / 36.92 | 5.33 / 5.44 | 34.32 / 35.06 | 36.19 / 36.80 | 60.54 / 60.91 | 60.39 / 61.11 |
| `fanout-256` | 65.24 / 66.15 | 47.06 / 47.43 | 7.37 / 7.50 | 37.66 / 38.19 | 40.68 / 41.64 | 70.10 / 70.97 | 67.21 / 68.19 |
| `fanout-512` | 77.19 / 78.55 | 60.29 / 60.95 | 11.43 / 11.64 | 44.11 / 45.58 | 49.45 / 50.29 | 89.75 / 91.30 | 81.08 / 82.93 |
| `fanout-1024` | 109.51 / 110.90 | 93.77 / 94.96 | 19.31 / 19.69 | 58.40 / 59.45 | 69.12 / 70.51 | 130.64 / 132.71 | 109.65 / 112.07 |
| `fanout-2048` | 176.64 / 178.47 | 162.34 / 164.65 | 35.59 / 35.95 | 85.83 / 87.36 | 108.85 / 112.05 | 212.56 / 214.43 | 168.18 / 171.36 |
| `fanout-4096` | 317.18 / 321.78 | 304.65 / 308.93 | 68.89 / 69.87 | 142.36 / 144.59 | 198.55 / 201.58 | 385.74 / 389.96 | 300.17 / 302.12 |

**Where we lose on `chain`/`fanout`:** Amu `no_cache` and `warm_pins_miss` still lose to Apple Clang `-O0` and `-O2` across all 12 rows (and to `rustc -O0` on `chain-256..4096`). On `chain-4096`, `warm_pins_miss` (`680.54 ms`) is `1.87×` faster than `rustc -O2` (`1,274.05 ms`), and on `chain-1024/2048` it matches or beats `rustc -O2` (`190.26` vs `190.28`, `374.92` vs `433.80 ms`).

Bare compiler (`amu-full-root.macho` via FD3, paired Wave 1+2+3 progression on `judah-lan`, all byte-for-byte identical):

| Workload | `79219cf4b` (R1) | `b900530a5` (W2) | `5855d642f` (W3) | Speedup vs R1 |
| --- | ---: | ---: | ---: | ---: |
| `chain-128` | 27.62 ms | 24.71 ms | **23.24 ms** | `1.19×` |
| `chain-256` | 54.70 ms | 48.72 ms | **46.08 ms** | `1.19×` |
| `chain-512` | 91.52 ms | 80.47 ms | **74.52 ms** | `1.23×` |
| `chain-1024` | 184.24 ms | 158.33 ms | **148.52 ms** | `1.24×` |
| `chain-2048` | 383.88 ms | 335.18 ms | **308.66 ms** | `1.24×` |
| `chain-4096` | 712.06 ms | 623.88 ms | **576.97 ms** | `1.23×` |

Diagnostic-only `t2-xdepth-max` sensitivity (NOT shipped; `xd4` is required for byte identity):
- `xd4` (shipped): `chain-1024 = 183.56 ms`, `chain-4096 = 706.00 ms`
- `xd2`: `chain-1024 = 143.95 ms`, `chain-4096 = 543.37 ms`
- `xd1`: `chain-1024 = 125.85 ms`, `chain-4096 = 471.05 ms`
- `xd0`: `chain-1024 = 94.82 ms`, `chain-4096 = 338.83 ms`

## 3. `FULL-MANIFEST` self-compile (`71,517` lines, `4.83 MB`, SHA-256 `51f176512590fdf1`)

5 runs on `judah-lan` (bare compiler FD3):
- Base (`79219cf4b`): p50 `13,362.78 ms`, p95 `14,475.64 ms`, IQR `1,563.59 ms`
- Wave 3 (`5855d642f`): p50 `13,719.89 ms`, p95 `13,998.35 ms`, IQR `468.85 ms` (`min 12,560.63 ms`)

Top passes and overhead measured by ablation on `judah-lan` (`~13.5–14.4 s` total; `T2` is bypassed because `MM-SIR-N > t2-max-sir`, and all 7 passes in `blt-old-run` — `hld`, `ls`, `mp`, `cf`, `of`, `sf`, `cpp` — return unchanged `51f176512590fdf1`):

| Rank | Phase / pass | Measured cost (delta vs full baseline) | Notes |
| ---: | --- | ---: | --- |
| 1 | `gn-loop` core codegen (`gn-op-*`, `gn-pre`, `gn-emit`, `gn-fix`) | `~11,000 ms` | Dominant body inside `gn-run-open` |
| 2 | `lx + rd` (lex & read) | `902.7 ms` | Measured via phase stop |
| 3 | `OP-FUEL` 63 chained `*-entry` matchers | `753.0 ms` | `14,433.6 → 13,680.6 ms` when bypassed |
| 4 | `trg-prepare` | `608.9 ms` | `13,466.1 → 12,857.2 ms` when bypassed |
| 5 | `OP-LABEL` 6 chained `*-entry` matchers | `484.1 ms` | `13,466.1 → 12,982.0 ms` when bypassed |
| 6 | `nm + ck` (names & type check) | `411.9 ms` | Measured via phase stop |
| 7 | `OP-FN` `sr-admit` + `sc-admit` | `260.6 ms` | `14,433.6 → 14,173.0 ms` when bypassed |
| 8 | `alen-prepare` | `183.0 ms` | `13,466.1 → 13,283.1 ms` when bypassed |
| 9 | `cpp-prepare` | `176.0 ms` | `13,466.1 → 13,290.1 ms` when bypassed |
| 10 | `lw` (lowering) | `36.4 ms` | Measured via phase stop |

Note: disabling `glx-prepare` blows `FULL-MANIFEST` up from `13.5 s` → **`83.7 s`** (`+70.2 s`), confirming the Round 1 compact label index fix is essential.

## Integrity

Checksums for all files in this directory are recorded in [`SHA256SUMS`](SHA256SUMS).
