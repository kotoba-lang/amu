# preview.4 vectors benchmark (2026-12-25, commit `139bfb2e4cf8a6f6b7dc91c669ba891120716f63`)

Measured on **2026-12-25** on an **Apple M4** (16 GiB RAM, `macOS-26.7.2-arm64-arm-64bit`), `Apple clang version 17.0.0 (clang-1700.6.4.2)` (`-O2`), `rustc 1.98.0 (88d9e12ae 2026-08-18) (Homebrew)` (`-O`).

Method: 2 warmup runs and 24 rotating rounds per program via `/usr/bin/time -l`, recording wall-clock time (median, min, max), maximum resident set size (MiB), and page reclaims. Load average was `2.72 / 2.39 / 2.44` before and `2.85 / 2.46 / 2.47` after.

Toolchains:
- `preview.3` (`ce9bc4f08`): compiler SHA-256 `0907de9d41c552ebac4b8d4c2e9f97a7d6faa2037da782392b1e1b8965ede0c5`, packager SHA-256 `2b7b23f27dfb3b83baf8c2f19283ea16f51a535308ca45dcce690ea64d600c03`
- `139bfb2e4cf8a6f6b7dc91c669ba891120716f63` (built fresh from `seed/`): compiler SHA-256 `f93762a380839486c58b51bf006b528f1735399dd4648010533352c619e2f6b1`, packager SHA-256 `367f73960bc7fd078bde5904a655796c038f8b76d3fb599631a096fb73f3b471`

## Results (median ms, `[min .. max]` ms, max RSS MiB)

| Program | `clang -O2` | `rustc -O` | `preview.3` | `139bfb2e4` |
|---|---|---|---|---|
| `refactor_suite` | 5.906 `[5.691 .. 6.337]` / 1.77 MiB | 6.443 `[6.201 .. 6.643]` / 2.14 MiB | 89.513 `[87.964 .. 91.389]` / 950.34 MiB | 14.576 `[13.840 .. 14.855]` / 48.23 MiB |
| `binary_heap_10k` | 3.126 `[2.958 .. 7.261]` / 1.48 MiB | 3.303 `[3.231 .. 4.741]` / 1.64 MiB | 32.119 `[31.467 .. 32.985]` / 382.98 MiB | 3.667 `[3.209 .. 3.916]` / 1.61 MiB |
| `sieve_10m` | 54.092 `[53.714 .. 54.693]` / 77.64 MiB | 54.221 `[53.927 .. 55.146]` / 77.78 MiB | 63.020 `[60.371 .. 111.430]` / 77.61 MiB | 62.880 `[60.127 .. 64.109]` / 77.62 MiB |
| `one_user_heap` (100k pushes/pops) | 7.241 `[7.078 .. 7.413]` / 2.17 MiB | 8.737 `[8.608 .. 9.042]` / 2.33 MiB | out of memory (`rc=120`) | 11.262 `[11.135 .. 11.542]` / 4.38 MiB |
| `one_user_queue` (60k rounds) | 2.873 `[2.776 .. 6.872]` / 2.33 MiB | 3.036 `[2.951 .. 4.432]` / 2.48 MiB | out of memory (`rc=120`) | 3.373 `[3.274 .. 3.761]` / 4.98 MiB |
| `one_user_stack` (300k rounds) | 3.981 `[3.897 .. 4.623]` / 5.73 MiB | 4.548 `[4.441 .. 4.771]` / 5.89 MiB | out of memory (`rc=120`) | 7.160 `[6.957 .. 7.385]` / 10.48 MiB |
| `scope_conj_outer_loop_300k` | — | — | 159.695 `[157.724 .. 162.717]` / 1.34 MiB | 120.964 `[119.581 .. 123.341]` / 1.39 MiB |

`one_user_heap`, `one_user_queue`, and `one_user_stack` are the exact fixed programs in `fuzz/differential/cases/one-user-*.kotoba`. All passing binaries matched their expected stdout on every run.

## Files

- `raw/vectors-139b-m4.json`: per-round wall-clock time, max RSS, and page reclaims for every program.
- `SHA256SUMS`: checksums for files in this directory.
