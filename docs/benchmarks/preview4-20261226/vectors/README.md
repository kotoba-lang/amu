# preview.4 vectors benchmark (2026-12-25, commit `639dced045706e07640385aa5c24a108950833ce`)

Measured on **2026-12-25** on an **Apple M4** (16 GiB RAM, `macOS-26.7.2-arm64-arm-64bit`), `Apple clang version 17.0.0 (clang-1700.6.4.2)` (`-O2`), `rustc 1.98.0 (88d9e12ae 2026-08-18) (Homebrew)` (`-O`).

Method: 2 warmup runs and 24 rotating rounds per program via `/usr/bin/time -l`, recording wall-clock time (median, min, max), maximum resident set size (MiB), and page reclaims. Load average was `1.74 / 2.37 / 2.57` before and `1.94 / 2.36 / 2.56` after.

Toolchains:
- `preview.3` (`ce9bc4f08`): compiler SHA-256 `0907de9d41c552ebac4b8d4c2e9f97a7d6faa2037da782392b1e1b8965ede0c5`, packager SHA-256 `2b7b23f27dfb3b83baf8c2f19283ea16f51a535308ca45dcce690ea64d600c03`
- `639dced045706e07640385aa5c24a108950833ce` (built fresh from `seed/`): compiler SHA-256 `9bfa525d8a7eb4d8afcac867c3b524cf3e04469681d24bbfb464a73b0ebed566`, packager SHA-256 `a04a40bbe7f4441fcf8f44d34fad7fe3c2fddafc685ced028b191e4e6af75a91`

## Results (median ms, `[min .. max]` ms, max RSS MiB)

| Program | `clang -O2` | `rustc -O` | `preview.3` | `639dced04` |
|---|---|---|---|---|
| `refactor_suite` | 5.537 `[5.241 .. 8.291]` / 1.77 MiB | 5.931 `[5.770 .. 7.750]` / 2.09 MiB | 83.721 `[81.972 .. 85.215]` / 950.34 MiB | 13.581 `[13.153 .. 13.942]` / 48.22 MiB |
| `binary_heap_10k` | 2.930 `[2.793 .. 9.475]` / 1.48 MiB | 3.064 `[2.957 .. 7.958]` / 1.64 MiB | 30.293 `[29.604 .. 45.583]` / 382.98 MiB | 3.454 `[2.932 .. 4.013]` / 1.61 MiB |
| `sieve_10m` | 54.156 `[53.681 .. 74.378]` / 77.64 MiB | 54.222 `[53.798 .. 61.687]` / 77.78 MiB | 61.955 `[59.325 .. 63.205]` / 77.61 MiB | 62.129 `[59.626 .. 62.823]` / 77.61 MiB |
| `one_user_heap` (100k pushes/pops) | 6.787 `[6.613 .. 11.501]` / 2.17 MiB | 8.177 `[8.046 .. 11.634]` / 2.33 MiB | out of memory (`rc=120`) | 10.534 `[10.403 .. 12.927]` / 4.38 MiB |
| `one_user_queue` (60k rounds) | 2.680 `[2.579 .. 9.665]` / 2.33 MiB | 2.832 `[2.712 .. 7.131]` / 2.48 MiB | out of memory (`rc=120`) | 3.151 `[3.040 .. 6.920]` / 5.00 MiB |
| `one_user_stack` (300k rounds) | 3.707 `[3.607 .. 7.692]` / 5.73 MiB | 4.239 `[4.104 .. 7.654]` / 5.89 MiB | out of memory (`rc=120`) | 6.667 `[6.320 .. 10.221]` / 10.48 MiB |
| `scope_conj_outer_loop_300k` | — | — | 147.130 `[145.532 .. 147.806]` / 1.34 MiB | 111.364 `[111.066 .. 112.009]` / 1.38 MiB |

`one_user_heap`, `one_user_queue`, and `one_user_stack` are the exact fixed programs in `fuzz/differential/cases/one-user-*.kotoba` (`100,000` pushes/pops, `60,000` rounds of two pushes and one pop, and `300,000` rounds of two pushes and one pop). All passing binaries matched their expected stdout on every run.

## Files

- `raw/vectors-639d-m4.json`: per-round wall-clock time, max RSS, and page reclaims for every program.
- `SHA256SUMS`: checksums for files in this directory.
