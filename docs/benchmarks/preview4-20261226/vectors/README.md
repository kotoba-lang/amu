# `v0.1.0-preview.4` Runtime & Vector Benchmarks (`af3288f2f` vs `preview.3`, C, Rust) · 2026-12-25

Measured on **`judah-lan`** (`judahnoMac-mini.local`, Apple M4, 10 cores, 16 GiB RAM, macOS `26.7.2` `25G332`, load `4.54, 5.12, 4.47` → `4.26, 5.00, 4.45`; one unrelated `child` process PID `63776` held 100% of one core during the run) with:
- `Apple clang version 17.0.0 (clang-1700.6.4.2)` (`-O2`)
- `rustc 1.98.0 (88d9e12ae 2026-08-18) (Homebrew)` (`-O`)
- `v0.1.0-preview.3` (`ce9bc4f08`, `amu-full-root.macho` `0907de9d…`, `packager-p3.macho` `2b7b23f2…`)
- `p4` (`af3288f2f245b60d12da20bcd8aa7de50445d1fb`, `amu-full-root.macho` `3a513041…`, `kotoba-packager-root.macho` `944d2af4…`)

Method: 2 warmup runs per binary, then **24 rotating rounds** (`/usr/bin/time -l`, order rotated each round). Every run verified exact expected stdout. Raw per-run data: [`raw/vectors-m4.json`](raw/vectors-m4.json). Harness: [`../run_part_a_rt.py`](../run_part_a_rt.py).

## 1. Median Wall Time and Peak RSS (Apple M4, 24 rotating rounds)

| Program | Expected | C (`clang -O2`) | Rust (`rustc -O`) | `preview.3` (`ce9bc4f08`) | `p4` (`af3288f2f`) | `p4 / C` | `p4 / Rust` | `p4 / preview.3` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `refactor_suite` | `995581707` | 6.293 ms / 1.78 MiB | 6.718 ms / 2.19 MiB | 93.263 ms / 950.34 MiB | **15.148 ms / 48.23 MiB** | 2.41× | 2.25× | 0.162× (-83.8% wall, -94.9% RSS) |
| `syntax_conv` | `0` | 2.782 ms / 1.42 MiB | 2.970 ms / 1.56 MiB | 2.887 ms / 2.17 MiB | **2.873 ms / 1.59 MiB** | 1.03× | **0.97×** | 0.995× |
| `primecount` | `26000544901081` | 7.691 ms / 1.33 MiB | 8.017 ms / 1.47 MiB | 12.183 ms / 1.31 MiB | **8.674 ms / 1.30 MiB** | 1.13× | 1.08× | 0.712× (-28.8% wall) |
| `binary_heap_10k` | `479874` | 3.877 ms / 1.48 MiB | 3.974 ms / 1.64 MiB | 40.685 ms / 382.98 MiB | **4.348 ms / 1.62 MiB** | 1.12× | 1.09× | 0.107× (-89.3% wall, -99.6% RSS) |
| `sieve_10m` | `664579` | 57.303 ms / 77.64 MiB | 57.396 ms / 77.78 MiB | 66.669 ms / 77.61 MiB | **66.814 ms / 77.61 MiB** | 1.17× | 1.16× | 1.002× |
| `one_user_heap` | `5506223971` | 7.693 ms / 2.17 MiB | 9.192 ms / 2.33 MiB | stopped (`rc=120`) | **11.863 ms / 4.38 MiB** | 1.54× | 1.29× | — |
| `one_user_queue` | `7530113091` | 2.942 ms / 2.33 MiB | 3.205 ms / 2.48 MiB | stopped (`rc=120`) | **3.570 ms / 5.00 MiB** | 1.21× | 1.11× | — |
| `one_user_stack` | `510168411` | 4.165 ms / 5.73 MiB | 4.757 ms / 5.89 MiB | stopped (`rc=120`) | **7.538 ms / 10.47 MiB** | 1.81× | 1.58× | — |
| `scope_conj_outer_loop_300k` | `300599999` | — | — | 166.702 ms / 1.34 MiB | **126.251 ms / 1.39 MiB** | — | — | **0.757×** (-24.3% wall, +3.7% RSS) |

Notes:
- **Where `p4` is slower than C/Rust:** `p4` is slower than Clang `-O2` on all 8 compared programs (`1.03×` on `syntax_conv` to `2.41×` on `refactor_suite`). It beats Rust on `syntax_conv` (`0.97×`) and is slower on the other 7 (`1.08×` to `2.25×`).
- The earlier `scope_conj_outer_loop_300k` regression observed on `c45b19955` (`227.934 ms` vs `preview.3` `156.048 ms`) is **resolved** on `af3288f2f`: `p4` now runs in `126.251 ms` vs `preview.3` `166.702 ms` (`0.757×`). Historical diagnosis data for the earlier snapshot remains in [`raw/scope-diag.json`](raw/scope-diag.json).
- On `preview.3`, `one_user_heap`, `one_user_queue`, and `one_user_stack` stop with `rc=120`.
- Binary sizes on `p4`: `refactor_suite` `133,168` B (C `51,152` B, Rust `470,576` B, `preview.3` `116,752` B); `syntax_conv` `116,752` B (C `34,464` B, Rust `469,536` B, `preview.3` `100,336` B); standalone programs `67,504` B.

## 2. Tiny single-file CLI timings (Apple M4, 24 rounds after 2 warmups)

| Command | p50 (ms) | p95 (ms) | min (ms) | max (ms) |
| --- | ---: | ---: | ---: | ---: |
| `amu run` (warm cache) | 4.451 | 4.884 | 4.288 | 8.509 |
| `amu check --no-cache` | 4.631 | 4.748 | 4.489 | 5.051 |
| `amu check` (warm cache) | 2.953 | 3.095 | 2.821 | 3.581 |

## 3. Integrity

Checksums are in [`SHA256SUMS`](SHA256SUMS).
