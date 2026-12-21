# KOTOBA-1063 Pre-1062 Scratch Benchmark (`dan-lan`, 24 Trials)

> **Status: PRE-1062 SCRATCH EVIDENCE — NOT the final post-repin qualified benchmark.**
> Measured against a scratch `amu-cli.macho` built from `amu-1063-persist-incr` (before KOTOBA-1062 merges and before `seed/bootstrap/aarch64-macos/{amu-cli.macho,cli.json,root.json}` are repinned). Re-run `bench_dan_lan.py` after KOTOBA-1062 merges and the single combined repin completes to record the final qualified KOTOBA-1063 / KOTOBA-988 evidence.

## Endpoint & Load

- Host: `dan-lan` (`dannoMac-mini.local`, Darwin 25.6.0 `RELEASE_ARM64_T8132`, Apple M4, 16 GiB RAM, stock `/usr/bin/python3` 3.9.6)
- Load **before**: `1.76 / 1.57 / 1.56` (`uptime: 19:52  up 28 days, 18:14, 1 user, load averages: 1.76 1.57 1.56`)
- Load **after**: `2.29 / 1.74 / 1.62` (`uptime: 19:53  up 28 days, 18:14, 1 user, load averages: 2.29 1.74 1.62`)
- Trials: `24` measured + `2` discarded warmup per workload / phase
- Raw JSON: [`dan-lan-24trials.json`](dan-lan-24trials.json)

## Binaries & Headroom

| Artifact | Bytes | SHA-256 |
|---|---:|---|
| scratch `amu-cli.macho` | `3,186,560` | `5eb9030a1ef440aefb9a10fa32dfb907c11c4d23ed49bcaf22ff02b40101cb45` |
| scratch `amu-cli.raw` | `3,090,168 / 4,456,448` (`69.34%`) | `afa73b1096b928c8405023f7c283b4fbe1174c297d61453cd772eba05107e52e` |
| `amu-full-root.macho` (unchanged) | `4,319,232` | `f5bd27763e131bfe8bae988a2358b8dda3a5cc9813e7de2942ea08297504861b` |
| `kotoba-packager-root.macho` (unchanged) | `280,928` | `1c95379508efade22b0504c63fec01e0a6212d1b64fc74497862c3b7e42231ea` |

- `amu-cli.raw` headroom vs `MAC-GENERAL-RAW-BYTES = 4,456,448`: **`1,366,280` bytes (`1.30 MiB` free, `41.7×` `default-floor-raw = 32,768`)**.
- Stored `KPC1` entry sizes: `1-mod = 51,792` bytes, `61-mod = 84,624` bytes.

## End-to-End Results (24 Trials)

| Workload | min (ms) | p50 (ms) | p95 (ms) | max (ms) | `< 50 ms` | Statuses |
|---|---:|---:|---:|---:|---:|---|
| `1-mod --help` (startup) | 1.31 | **1.45** | **1.85** | 1.89 | 24/24 | — |
| `1-mod check` (pin-check proxy) | 22.55 | **22.87** | **24.12** | 24.33 | 24/24 | — |
| `1-mod compile warm-hit` | 21.90 | **22.31** | **23.77** | 23.91 | 24/24 | `hit` |
| `1-mod compile fresh` (`--no-cache`) | 36.05 | **36.70** | **37.46** | 38.02 | 24/24 | `bypass` |
| `compile-dev 1-mod` | 14.57 | **14.79** | **15.18** | 15.21 | 24/24 | — |
| **`61-mod --source-lock warm-hit`** | 22.86 | **23.26** | **24.14** | 25.51 | **24/24** | `hit` |
| **`61-mod --source-path warm-hit`** | 25.84 | **26.35** | **27.70** | 27.86 | **24/24** | `hit` |
| `61-mod --source-lock fresh` (`--no-cache`) | 270.10 | **276.52** | **289.84** | 292.14 | 0/24 | `bypass` |
| `61-mod leaf-edit miss-store` | 272.58 | **276.22** | **281.96** | 282.68 | 0/24 | `miss-store` |

- `61-mod --source-lock warm-hit`: **`11.9×`** faster than fresh on `dan-lan` (`23.26 ms` p50, `24.14 ms` p95 — **24/24 `< 50 ms`**).
- `61-mod --source-path warm-hit`: **`10.5×`** faster than fresh on `dan-lan` (`26.35 ms` p50, `27.70 ms` p95 — **24/24 `< 50 ms`**).
- Note: Full fail-closed SHA-256 verification (`mc-pinned?` over 4.3 MB `amu-full-root.macho` + 281 KB `kotoba-packager-root.macho`) runs on **every** invocation.

## Separated Phase Breakdown (24 Trials)

### Directly Measured Isolated FD3 Phases

| Phase | min (ms) | p50 (ms) | p95 (ms) | max (ms) |
|---|---:|---:|---:|---:|
| `root check 61-mod (FD3)` | 232.22 | **238.13** | 243.05 | 248.64 |
| `root compile 61-mod (FD3)` | 234.06 | **237.12** | 244.84 | 250.31 |
| `extract-native 61-mod` | 1.47 | **1.56** | 1.63 | 1.67 |
| `packager 61-mod` | 1.66 | **1.69** | 1.79 | 1.86 |
| `codesign ad-hoc 61-mod` | 5.40 | **5.80** | 6.27 | 6.52 |

Sum of isolated FD3 pipeline phases (p50): **`246.17 ms`** (vs `276.52 ms` end-to-end fresh -> `~30.35 ms` CLI overhead: startup + HW pin checks + staging/bundle/cleanup).

### Derived p50 Deltas (not separately instrumented inside `amu-cli`)

| Derived Component | p50 delta (ms) | Formula |
|---|---:|---|
| Pin check + single-file check | `21.42` | `1-mod check` − `1-mod --help` |
| 61-mod lock parse/verify/rewrite/lookup vs 1-mod | `0.95` | `61-mod --source-lock warm-hit` − `1-mod compile warm-hit` |
| `--source-path` walk (`fstat64`+single-read) vs `--source-lock` | `3.10` | `61-mod --source-path warm-hit` − `61-mod --source-lock warm-hit` |

### Module Processing Counts

| Path | `typecheck` modules | `codegen/regen` modules | `relink` count |
|---|---:|---:|---:|
| `61-mod` warm hit (`KPC1`) | `0` | `0` | `0` |
| `61-mod` fresh (`--no-cache`) | `61` | `61` | `1` |
| `61-mod` leaf-edit (`miss-store`) | `61` | `61` | `1` |

*(Per-module `KSEEDO1` reuse on leaf edit awaits Phase 2 `drv-pj-emitmod` `io-write-bytes` fix in `seed/90-drv.kotoba` / `seed/02-io.kotoba`, which requires a `root.json` repin.)*

## Reproduction Recipe

```python
# 1. Stage binaries (amu-cli.macho, amu-full-root.macho, kotoba-packager-root.macho) into BIN_DIR.
# 2. Run (zero .sh/.mjs, stock macOS python3 3.9+):
python3 docs/benchmarks/kotoba-1063-pre1062/bench_dan_lan.py \
  --bin-dir /path/to/bin-dir \
  --work-dir /tmp/amu-1063-bench/work \
  --out-json /tmp/amu-1063-bench/dan-lan-24trials.json \
  --trials 24 --warmup 2
```
