# Preview 5 benchmark pack (`v0.1.0-preview.5` vs Clang, Python, and `preview.4`) · 2026-12-25

Reproducible build, runtime, Embench 19-kernel, 4-file `refactor-suite`, `FULL-MANIFEST` self-compile, and 10 MB CLI-tool benchmark pack for `v0.1.0-preview.5` (pinned commit `903132df8`, source unity `491b212af3d5`).

Harness: [`bench_preview5.py`](bench_preview5.py). Raw data: [`raw/mac-preview5.json`](raw/mac-preview5.json) and [`raw/gad-preview5.json`](raw/gad-preview5.json). Every run checked exact expected output.

## Environment and pinned binaries

### macOS Apple M4

| Field | Value |
| --- | --- |
| CPU | Apple M4 |
| Load (before -> after) | `2.50, 2.72, 2.88` -> `3.18, 2.93, 2.95` |
| Compilers | `Apple clang version 17.0.0 (clang-1700.6.4.2)`, `Python 3.9.6` |
| `amu` | `amu v0.1.0-preview.5 aarch64-macos 491b212af3d5` (`sha256: 12ad64b1e3ccd1cc43cfcc45b9d60225ad34dc1c5ae179c1b4ed37176c5bbd3f`) |
| Command | `python3 bench_preview5.py mac <src> mac-preview5.json 24` |

### Linux x86-64

| Field | Value |
| --- | --- |
| CPU | `AMD RYZEN AI MAX+ 395 w/ Radeon 8060S` |
| Pinning / sibling gate / load | Core `14,30`: pinned to `cpu14` (`taskset -c 14 nice -n 19`), sibling `cpu30` left untouched. Every timed run read `/proc/stat` before and after and counted only when `cpu30` was `>= 95%` idle. Load `1.35, 1.43, 1.54` -> `1.97, 1.61, 1.59`. Total discarded runs: Embench `0` C / `2` Amu (`bitcount`); 10 MB tools `0` C / `1` Python (`wc`) / `0` Amu. |
| Compilers | `Ubuntu clang version 18.1.3 (1ubuntu1)`, `Python 3.12.3` |
| `amu` | `amu v0.1.0-preview.5 x86_64-linux 491b212af3d5` (`sha256: ca0793a11c95cf09729205a5e3eef94548debd84a7d5eb818cf64352160596fb`) |
| Command | `python3 bench_preview5.py gad <src> gad-preview5.json 24` |

## 1. 19 Embench kernels (`24` alternating rounds vs Clang `-O2`)

| Kernel | M4 Clang `-O2` (ms) | M4 Amu (ms) | M4 `Amu/C` | x86-64 Clang `-O2` (ms) | x86-64 Amu (ms) | x86-64 `Amu/C` | x86-64 discarded `(C, Amu)` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `crc32` | 4.81 | 4.86 | 1.010× | 5.45 | 5.55 | 1.018× | `(0,0)` |
| `aha-mont64` | 4.55 | 5.16 | 1.134× | 4.75 | 6.84 | 1.440× | `(0,0)` |
| `matmult-int` | 7.68 | 10.29 | 1.340× | 11.60 | 15.91 | 1.371× | `(0,0)` |
| `sha256-mix` | 3.26 | 4.41 | 1.353× | 2.69 | 4.79 | 1.776× | `(0,0)` |
| `shellsort` | 1.49 | 2.08 | 1.397× | 0.67 | 1.10 | 1.629× | `(0,0)` |
| `bitcount` | 11.89 | 17.36 | 1.461× | 15.07 | 18.74 | 1.244× | `(0,2)` |
| `primecount` | 5.72 | 6.11 | 1.069× | 9.45 | 11.40 | 1.207× | `(0,0)` |
| `edn-fir` | 2.61 | 3.73 | 1.427× | 2.58 | 5.57 | 2.159× | `(0,0)` |
| `ud-modinv` | 7.95 | 8.52 | 1.071× | 7.10 | 9.34 | 1.316× | `(0,0)` |
| `md5-mix` | 5.08 | 5.99 | 1.180× | 2.69 | 4.02 | 1.495× | `(0,0)` |
| `huff-freq` | 5.30 | 9.60 | 1.812× | 4.46 | 9.19 | 2.057× | `(0,0)` |
| `tar-cksum` | 4.80 | 4.91 | 1.022× | 3.86 | 3.91 | 1.013× | `(0,0)` |
| `statemate-fsm` | 5.56 | 7.12 | 1.280× | 6.50 | 7.96 | 1.225× | `(0,0)` |
| `sglib-hash` | 6.20 | 8.61 | 1.390× | 4.69 | 8.68 | 1.852× | `(0,0)` |
| `aes-mix` | 4.80 | 6.95 | 1.448× | 5.82 | 10.44 | 1.794× | `(0,0)` |
| `nsichneu-net` | 6.91 | 9.02 | 1.306× | 9.49 | 14.88 | 1.567× | `(0,0)` |
| `picojpeg-dct` | 1.93 | 2.75 | 1.427× | 1.53 | 2.89 | 1.881× | `(0,0)` |
| `qrduino-gf` | 4.24 | 5.33 | 1.257× | 4.53 | 7.44 | 1.642× | `(0,0)` |
| `slre-match` | 4.55 | 6.63 | 1.456× | 5.09 | 13.16 | 2.584× | `(0,0)` |
| **Geomean (19, p50)** | — | — | **1.2935×** | — | — | **1.5460×** | — |
| **Geomean (19, min)** | — | — | **1.2913×** | — | — | **1.5841×** | — |

Compared to `v0.1.0-preview.4` (`docs/benchmarks/preview4-20261226`, M4 `1.3655×`, x86-64 `1.5729×`), overall geometric mean improved on both systems.

Cases that were slower than Clang `-O2`: all 19 kernels on both systems (`1.010×` to `1.812×` on M4, `1.013×` to `2.584×` on x86-64).

Cases whose ratio to Clang `-O2` was higher than in `preview.4`:
- **Apple M4**: `matmult-int` (`1.273×` -> `1.340×`), `sha256-mix` (`1.302×` -> `1.353×`), `bitcount` (`1.402×` -> `1.461×`), `md5-mix` (`1.156×` -> `1.180×`), `aes-mix` (`1.430×` -> `1.448×`).
- **Linux x86-64**: `sha256-mix` (`1.551×` -> `1.776×`), `shellsort` (`1.501×` -> `1.629×`), `bitcount` (`1.217×` -> `1.244×`), `ud-modinv` (`1.281×` -> `1.316×`), `md5-mix` (`1.397×` -> `1.495×`), `picojpeg-dct` (`1.844×` -> `1.881×`), `qrduino-gf` (`1.585×` -> `1.642×`), `matmult-int` (`1.348×` -> `1.371×`), `primecount` (`1.200×` -> `1.207×`), `crc32` (`1.008×` -> `1.018×`).

### Linux x86-64 `perf stat -e cycles,instructions` (one run per kernel on `cpu14`)

| Kernel | C cycles | C instructions | C IPC | Amu cycles | Amu instructions | Amu IPC |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `crc32` | 17,085,290 | 23,328,611 | 1.36 | 17,849,432 | 62,528,995 | 3.50 |
| `aha-mont64` | 15,188,886 | 31,313,663 | 2.06 | 22,535,019 | 110,892,812 | 4.92 |
| `matmult-int` | 51,281,029 | 214,775,789 | 4.19 | 71,872,922 | 579,901,637 | 8.07 |
| `sha256-mix` | 9,667,624 | 67,322,802 | 6.96 | 20,121,725 | 137,206,295 | 6.82 |
| `shellsort` | 1,091,605 | 1,018,439 | 0.93 | 4,063,574 | 6,954,326 | 1.71 |
| `bitcount` | 66,647,621 | 312,861,587 | 4.69 | 84,648,345 | 552,658,262 | 6.53 |
| `primecount` | 41,459,167 | 96,456,062 | 2.33 | 51,533,511 | 126,934,328 | 2.46 |
| `edn-fir` | 9,987,303 | 45,159,123 | 4.52 | 24,868,167 | 200,621,692 | 8.07 |
| `ud-modinv` | 30,204,994 | 44,849,994 | 1.49 | 41,788,822 | 81,895,540 | 1.96 |
| `md5-mix` | 10,330,305 | 44,767,167 | 4.33 | 16,888,822 | 103,525,999 | 6.13 |
| `huff-freq` | 18,296,174 | 50,243,884 | 2.75 | 43,004,318 | 162,580,548 | 3.78 |
| `tar-cksum` | 16,107,454 | 49,251,558 | 3.06 | 16,383,829 | 104,973,223 | 6.41 |
| `statemate-fsm` | 27,383,909 | 86,637,182 | 3.16 | 34,825,919 | 179,326,682 | 5.15 |
| `sglib-hash` | 18,055,045 | 107,363,289 | 5.95 | 38,473,424 | 262,394,030 | 6.82 |
| `aes-mix` | 23,671,105 | 138,544,715 | 5.85 | 45,470,610 | 311,635,669 | 6.85 |
| `nsichneu-net` | 41,403,896 | 232,786,430 | 5.62 | 67,302,047 | 374,588,686 | 5.57 |
| `picojpeg-dct` | 4,853,935 | 19,375,633 | 3.99 | 11,420,322 | 80,109,596 | 7.01 |
| `qrduino-gf` | 18,537,831 | 28,793,585 | 1.55 | 33,084,461 | 125,954,763 | 3.81 |
| `slre-match` | 20,484,372 | 18,889,637 | 0.92 | 60,557,497 | 193,136,003 | 3.19 |

## 2. Four CLI tools on 10 MB input (`24` alternating rounds, stdout matched C and Python)

Input generated by `docs/benchmarks/kotoba-1073-tools-20261225/data.py 10000000` (`text.txt` `10,000,005` B, `sales.csv` `10,000,039` B), compared against that directory's C and Python implementations. `wc` is `seed/tests/small-tools/wc.kotoba` (measured beside `tally.c` and `tally.py`). Peak RSS recorded with `/usr/bin/time -l` (macOS) and `/usr/bin/time -f %M` (Linux).

| Tool | Platform | C (`clang -O2`) | Python 3 | Amu | `Amu/C` | `Amu/Py` |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `tally` | Apple M4 | 54.9 ms (12.94 MB) | 92.9 ms (93.83 MB) | 95.9 ms (11.06 MB) | 1.745× | 1.032× |
| `tally` | Linux x86-64 | 14.7 ms (10.60 MB) | 61.0 ms (92.43 MB) | 51.5 ms (13.81 MB) | 3.491× | **0.844×** |
| `wc` | Apple M4 | 54.4 ms (12.94 MB) | 92.1 ms (93.83 MB) | 96.0 ms (11.05 MB) | 1.767× | 1.043× |
| `wc` | Linux x86-64 | 14.9 ms (10.60 MB) | 60.8 ms (92.57 MB) | 51.8 ms (13.81 MB) | 3.479× | **0.851×** |
| `csvsum` | Apple M4 | 61.7 ms (12.94 MB) | 140.9 ms (9.88 MB) | 220.4 ms (93.02 MB) | 3.569× | 1.564× |
| `csvsum` | Linux x86-64 | 18.1 ms (10.85 MB) | 108.2 ms (11.11 MB) | 339.6 ms (96.75 MB) | 18.747× | 3.139× |
| `top` | Apple M4 | 68.8 ms (12.98 MB) | 218.0 ms (104.38 MB) | 240.5 ms (76.45 MB) | 3.494× | 1.103× |
| `top` | Linux x86-64 | 24.9 ms (11.85 MB) | 172.4 ms (102.17 MB) | 281.8 ms (82.41 MB) | 11.306× | 1.635× |

`top` uses 76.45 MB RSS on M4 and 82.41 MB on Linux (lower than Python's 104.38 MB and 102.17 MB). Slower than C on all 8 rows, and slower than Python on all rows except `tally` and `wc` on Linux x86-64 (`0.844×`, `0.851×`).

## 3. 4-file `refactor-suite` build and runtime (`24` rounds)

| Metric | Apple M4 (ms) | Linux x86-64 (ms) |
| --- | ---: | ---: |
| `amu compile --no-cache` (p50 / p95) | 89.03 / 90.23 | 79.20 / 81.00 |
| `amu compile` cold cache (`miss-store`, p50) | 108.89¹ | — (no Linux cache) |
| `amu compile` warm cache (`hit`, p50) | 6.18¹ | — (no Linux cache) |
| `clang -O0` (p50 / p95) | 79.29 / 81.21 | 89.38 / 90.84 |
| `clang -O2` (p50 / p95) | 207.03 / 210.82 | 342.06 / 345.47 |
| Runtime: Amu (p50 / RSS) | 12.15 ms (48.23 MB) | 51.95 ms (48.02 MB) |
| Runtime: Clang `-O2` (p50 / RSS) | 4.33 ms (1.80 MB) | 3.18 ms (1.56 MB) |
| Runtime `Amu/C` | 2.806× | 16.336× |

¹ Measured in a separate 24-round run using a `0700` cache directory under `$HOME` (`cache=miss-store` min `107.54`, max `119.04`; `cache=hit` min `6.04`, max `6.71`). In the main `mac-preview5.json` run, `tempfile.mkdtemp()` sat under `/var/folders/...`, which `amu` refused as an insecure cache directory (`ECACHE`), falling back to uncached compilation (`90.06` / `90.58 ms`).

Where slower: on Apple M4, `amu compile --no-cache` (`89.03 ms`) and cold cache (`108.89 ms`) are slower than `clang -O0` (`79.29 ms`). Runtime is slower than `clang -O2` on both systems (`2.806×` M4, `16.336×` x86-64).

## 4. `FULL-MANIFEST` self-compile (`5` runs)

- **Apple M4** (bare FD3 `amu-full-root.macho`): p50 **`3,182.13 ms`**, output `4,772,835` B (`d4157fec3f528fe9`) — `preview.4` was `3,259.29 ms`.
- **Linux x86-64** (`bin/amu-linux-x86_64 --format host-entry`): p50 **`1,885.35 ms`**, output `8,296,336` B (`ca0793a11c95cf09`).

## Integrity

Checksums for all files in this directory are in [`SHA256SUMS`](SHA256SUMS).
