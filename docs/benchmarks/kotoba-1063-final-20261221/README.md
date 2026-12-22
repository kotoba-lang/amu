# KOTOBA-1063 Final Combined (`1062 opt2_d4 + 1063 KPC1`) Benchmark (`dan-lan`, 24 Trials)

**Linear:** `KOTOBA-1063` (parent Exit Gate: `KOTOBA-988` `< 50 ms` 60+ module unchanged rebuild)
**Run:** `amu-helium-20261221T1024Z`
**Base revision:** `91b022e2587b7444c25b455be515c0558016d70a` (merged PR #1984 `KOTOBA-1062` `opt2_d4` + PR #1983 `KOTOBA-1064`)
**Host:** `dan-lan` (`dannoMac-mini.local`, Darwin 25.6.0 `RELEASE_ARM64_T8132`, Apple M4, 16 GiB RAM, Node `v22.22.2`, `/usr/bin/clang` Apple clang `21.0.0` `clang-2100.0.123.102`).
*(Note: `issachar-lan` in PR #1984 ran Apple clang 17.0.0; `dan-lan` has Apple clang 21.0.0.)*

## Binaries & Headroom

| Artifact | Bytes | SHA-256 |
|---|---:|---|
| `amu-cli.macho` (repinned `1062+1063`) | `3,219,392` | `617666e9b869c9bbb1a044cafd7f242bacf26f3665b1a58b1395224456c7cff1` |
| `amu-cli.raw` (scratch build output) | `3,117,232 / 4,456,448` (`69.95%`) | — (`1,339,216` bytes / `1.28 MiB` free; `40.9×` `default-floor-raw = 32,768`) |
| `amu-full-root.macho` (unchanged from #1984) | `4,352,064` | `5595cb7128b18f2463544ba9551eb63519dfd0d8556416691af72ee93a62ee81` |
| `kotoba-packager-root.macho` (unchanged from #1984) | `264,512` | `1c2490df64839244d428c43d6b1ac20257b33c2e5cf9b4a3a95f7bcdb1584fdd` |
| `/usr/bin/clang` (Apple clang 21.0.0) | — | `61e77a2d557f8677a9da3b403c054c8b6e2d2ba5f6389bce100b55b65977df2e` |

- `KPC1` stored entry sizes: `1-mod = 51,792` bytes, `61-mod = 84,624` bytes.
- `KPC-INLINE-META-DEFAULT` / `kpc-inline-meta-current`: `opt2_d4:depth=4,tries=256,kept=128,words=1536,cost=16384` (read live from `seed/41-a64gen.kotoba` constants `t2-xdepth-max`, `t2-xtry-max`, `t2-xkept-max`, `t2-xwords-max`, `t2-xcost-max`).

## Quietness Verification (All 3 Runs `quiet = true`)

| Raw JSON | Load Before | CPU Before | Load After | CPU After | Quiet |
|---|---|---:|---|---:|---|
| [`raw/dan-lan-61mod-24trials.json`](raw/dan-lan-61mod-24trials.json) | `1.393 / 1.561 / 1.663` | `3.70%` | `2.000 / 1.688 / 1.704` | `1.98%` | `true` |
| [`raw/dan-lan-chain-24reps.json`](raw/dan-lan-chain-24reps.json) | `2.000 / 1.688 / 1.704` | `2.35%` | `2.226 / 1.819 / 1.749` | `5.58%` | `true` |
| [`raw/dan-lan-fanout-24reps.json`](raw/dan-lan-fanout-24reps.json) | `2.226 / 1.819 / 1.749` | `3.79%` | `2.501 / 1.982 / 1.813` | `5.25%` | `true` |

## 1. Persistent Cache & 61-Module Unchanged Rebuild (`bench-final.mts`, 24 Trials + 2 Warmup)

| Workload | min (ms) | p50 (ms) | p95 (ms) | max (ms) | `< 50 ms` | Statuses |
|---|---:|---:|---:|---:|---:|---|
| `1-mod --help` (startup) | 0.94 | **1.04** | **1.18** | 1.19 | 24/24 | — |
| `1-mod check` (pin-check proxy) | 23.92 | **24.68** | **25.81** | 26.30 | 24/24 | — |
| `1-mod compile warm-hit` | 22.97 | **23.64** | **24.42** | 24.53 | 24/24 | `hit` |
| `1-mod compile fresh` (`--no-cache`) | 37.78 | **38.50** | **39.35** | 39.44 | 24/24 | `bypass` |
| `compile-dev 1-mod` | 13.92 | **14.17** | **14.45** | 14.57 | 24/24 | — |
| **`61-mod --source-lock warm-hit`** | 24.07 | **24.86** | **25.71** | 26.66 | **24/24** | `hit` |
| **`61-mod --source-path warm-hit`** | 27.58 | **28.20** | **29.37** | 30.13 | **24/24** | `hit` |
| `61-mod --source-lock fresh` (`--no-cache`) | 276.74 | **284.03** | **309.05** | 313.16 | 0/24 | `bypass` |
| `61-mod leaf-edit miss-store` | 277.09 | **282.84** | **292.79** | 294.88 | 0/24 | `miss-store` |

- **KOTOBA-988 `< 50 ms` Exit Gate (61-mod unchanged rebuild, full end-to-end wall clock incl. fail-closed HW SHA-256 `mc-pinned?` on every run):**
  - `--source-lock warm-hit`: **MET** — **`24.86 ms` p50 / `25.71 ms` p95 / `26.66 ms` max** (**24/24 `< 50 ms`**, `11.4×` faster than fresh).
  - `--source-path warm-hit`: **MET** — **`28.20 ms` p50 / `29.37 ms` p95 / `30.13 ms` max** (**24/24 `< 50 ms`**, `10.1×` faster than fresh).

### Separated Isolated FD3 Phases & Module Counts (24 Trials)

| Phase | min (ms) | p50 (ms) | p95 (ms) | max (ms) |
|---|---:|---:|---:|---:|
| `root check 61-mod (FD3)` | 234.44 | **240.86** | 258.00 | 258.69 |
| `root compile 61-mod (FD3)` | 233.97 | **241.26** | 260.85 | 269.63 |
| `extract-native 61-mod` | 1.08 | **1.12** | 1.20 | 1.31 |
| `packager 61-mod` | 1.21 | **1.28** | 1.38 | 1.40 |
| `codesign ad-hoc 61-mod` | 5.19 | **5.26** | 5.48 | 5.51 |

- Sum of isolated FD3 pipeline phases (p50): **`248.92 ms`** (vs `284.03 ms` end-to-end fresh -> `~35.1 ms` CLI overhead: startup + HW pin checks + staging/bundle/cleanup).
- Derived p50 deltas (not separately instrumented inside `amu-cli`): pin-check + single check `= 23.63 ms`, 61-mod lock scan vs 1-mod `= 1.22 ms`, `--source-path` walk vs `--source-lock` `= 3.34 ms`.
- Counts: warm hit `typecheck=0, codegen/regen=0, relink=0`; fresh & leaf-edit miss-store `typecheck=61, codegen/regen=61, relink=1` (per-module `KSEEDO1` reuse awaits Phase 3 `drv-pj-emitmod` `io-write-bytes` fix in `seed/90-drv.kotoba` / `seed/02-io.kotoba`, requiring a `root.json` repin).

## 2. Clean-Build `chain` & `fanout` (`bench-1062.mts`, 24 Reps, Combined `1062 opt2_d4 + 1063`)

All cells: `okCount = 24, failedCount = 0`. Output binary sizes and SHA-256s match PR #1984 `opt2_d4`.

| Workload | Size | Combined `1062+1063` `amu compile` (p50 / p95 ms) | PR #1984 `opt2_d4` alone (p50 ms) | Apple Clang 21 on `dan-lan` (p50 / p95 ms) | Output Bytes |
|---|---:|---:|---:|---:|---:|
| `chain` | 1 | **47.27 / 52.15** | 118.19 | 42.00 / 65.74 | 51,072 |
| `chain` | 128 | **128.28 / 155.98** | 211.58 | 55.13 / 79.04 | 100,320 |
| `chain` | 1,024 | **421.19 / 442.94** | 546.53 | 83.60 / 105.74 | 428,640 |
| `chain` | 4,096 | **1,767.76 / 1,826.43** | 2,117.51 | 181.39 / 199.06 | 1,150,944 |
| `fanout` | 1 | **54.43 / 77.74** | 109.27 | 48.29 / 66.40 | 51,072 |
| `fanout` | 128 | **100.31 / 130.43** | 168.80 | 49.18 / 75.58 | 67,488 |
| `fanout` | 1,024 | **153.06 / 182.88** | 230.07 | 79.71 / 108.10 | 182,400 |
| `fanout` | 4,096 | **485.97 / 506.10** | 595.06 | 185.72 / 203.93 | 559,968 |

## Reproduction

```console
B="docs/benchmarks/kotoba-1063-final-20261221"
(cd "$B" && shasum -a 256 -c SHA256SUMS)
node --experimental-strip-types "$B/bench-final.mts" --bin-dir=/path/to/bin --work-dir=/private/tmp/k1063/work --out-json=/private/tmp/k1063/dan-lan-61mod-24trials.json --trials=24 --warmup=2
node --experimental-strip-types docs/benchmarks/ordinary-compile-t2-20261221/bench-1062.mts --amu=/path/to/amu-cli.macho --clang=/usr/bin/clang --mode=compile --kind=chain --sizes=1,128,1024,4096 --reps=24 --compilers=amu,clang --scratch=/private/tmp/k1063 --out=/private/tmp/k1063/dan-lan-chain-24reps.json
node --experimental-strip-types docs/benchmarks/ordinary-compile-t2-20261221/bench-1062.mts --amu=/path/to/amu-cli.macho --clang=/usr/bin/clang --mode=compile --kind=fanout --sizes=1,128,1024,4096 --reps=24 --compilers=amu,clang --scratch=/private/tmp/k1063 --out=/private/tmp/k1063/dan-lan-fanout-24reps.json
```
