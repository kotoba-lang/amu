# Preview 4 benchmark pack (`af3288f2f` vs `preview.3`, Clang, Rust, Python) · 2026-12-25

Reproducible build, runtime, Embench 19-kernel, and 10 MB CLI-tool benchmark pack for the `v0.1.0-preview.4` candidate **`af3288f2f245b60d12da20bcd8aa7de50445d1fb`** (the final `seed/` state before `VERSION` bump), compared on the same machine and hour against `v0.1.0-preview.3` (`ce9bc4f08`), Clang, Rust, and Python.

All previous draft numbers from `5855d642f` / `5f8a80d9e` have been replaced. Every run verified exact expected output. No derived pins were modified.

## Environment and pinned binaries

### macOS Apple M4 (`judah-lan`, `judahnoMac-mini.local`)

| Field | Value |
| --- | --- |
| CPU / RAM | Apple M4, 10 logical cores, 16 GiB RAM |
| OS / Build | macOS `26.7.2` (`25G332`), `darwin-arm64` |
| Load (before → after) | Build: `5.51, 5.15, 4.02` → `7.70, 5.67, 4.59`; Runtime: `4.54, 5.12, 4.47` → `4.26, 5.00, 4.45`; Part B: `3.78, 4.70, 4.38` → `3.92, 4.61, 4.36` (note: an unrelated `child` process, PID `63776`, spun at 100% of one core throughout these runs) |
| Compilers | `Apple clang version 17.0.0 (clang-1700.6.4.2)`, `rustc 1.98.0 (88d9e12ae 2026-08-18) (Homebrew)`, `cargo 1.98.0 (797e8a9bc 2026-08-05) (Homebrew)`, `Python 3.9.6`, Node `v26.4.0` |
| `af3288f2f` SHA-256 | `amu`: `8889133ed3d98fb170c0d48aec390ec0378956d0596e07b4a955e7a1867c53a6` (`3,629,776` B, reproduced bit-for-bit); `amu-full-root.macho`: `3a51304195373f55c61d204f988d14e31877cdfce5a088fb5bae0ad47f862b19`; `kotoba-packager-root.macho`: `944d2af419c1c0882d29656257ae9abc890a32685d6c7d797eec7c58aa538023` |
| `preview.3` (`ce9bc4f08`) SHA-256 | `amu-full-root.macho`: `0907de9d41c552ebac4b8d4c2e9f97a7d6faa2037da782392b1e1b8965ede0c5`; `packager-p3.macho`: `2b7b23f27dfb3b83baf8c2f19283ea16f51a535308ca45dcce690ea64d600c03` |

### Linux x86-64 (`gad`)

| Field | Value |
| --- | --- |
| CPU / OS | `AMD RYZEN AI MAX+ 395 w/ Radeon 8060S`, Ubuntu `24.04` |
| Pinning / sibling gate / load | Core `15,31` (`thread_siblings_list`): pinned to `cpu15` (`taskset -c 15 nice -n 19`), sibling `cpu31` left untouched. Every timed run was read from `/proc/stat` immediately before and after and counted only when the sibling was `>= 95%` idle. Load `2.73, 3.84, 6.51` → `2.61, 3.73, 6.39`. Total discarded runs: `0` for C, `0` for Amu (Embench) and `0` for all 3 tools. |
| Compilers | `Ubuntu clang version 18.1.3 (1ubuntu1)`, `Python 3.12.3` |
| `ac1958415` Linux `amu` | `bin/x86_64-linux/amu` (`ac1958415`, codegen identical to `af3288f2f` — only `MM-TOK-CAP` changed `1048576 → 1064960`); SHA-256 `cb0d6d6164566cdeeb7728fef1a44b3b6355cabb0a4dce361ed8d80174ead4f7` (`8,261,208` B) |

Re-measurement rules used for Linux x86-64 (required because an earlier run on `gad` suffered SMT sibling contention, inflating `edn-fir`, `aha-mont64`, and `matmult-int` to `1.7028×` geomean):
1. Look up the sibling thread in `/sys/devices/system/cpu/cpuN/topology/thread_siblings_list`. Pin only to the first thread (`cpu15`); leave the second thread (`cpu31`) untouched.
2. Read the sibling thread's idle and total jiffies from `/proc/stat` directly before and after each run; keep the run only if idle `>= 95%` (for sub-10 ms runs where `/proc/stat`'s jiffy counter did not tick, `dt == 0`, the run is kept and counted in `zeroTickC`/`zeroTickAmu`). Repeat until 24 counted alternating rounds per kernel (5 per 10 MB tool), tracking discarded runs separately for C and Amu.
3. If a core fails to stay quiet for 5 minutes, rotate to another core (never stop other processes). Here core `15,31` stayed quiet throughout (`0` rotations, `0` discards).
4. Record `perf stat -e cycles,instructions` once per kernel for C and Amu on the same pinned thread.

Note on Apple M4 (`judah-lan`): Apple M4 has no SMT (one hardware thread per core). Although an unrelated `child` process (PID `63776`) kept one core at 100% throughout the M4 runs, there is no sibling thread to contend with execution units, so the M4 numbers are kept unchanged.

## 1. Real multi-module build times (Apple M4, ms, p50 / p95, `24` runs)

`cold_first` starts from an empty cache directory (first build a new user sees). `hit` is a no-op rebuild with warm cache. `warm_pins_miss` rebuilds after a single leaf edit with warm `pins.kci`. `no_cache` passes `--no-cache` (re-hashes the compiler and packager on every invocation). Harness: [`bench-preview4.mts`](bench-preview4.mts). Raw data: [`raw/real-projects-24reps.json`](raw/real-projects-24reps.json).

| Project | Mod | Amu `no_cache` | Amu `cold_first` | Amu `warm_pins_miss` | Amu `hit` | Amu `warm_run` | Clang `-O0` | Clang `-O2` | `make` noop | `make` leaf | `rustc -O0` | `rustc -O2` | `cargo` noop | `cargo` leaf |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `syntax-conv` | 2 | 62.74 / 63.16 | 76.85 / 77.66 | 49.45 / 50.10 | **4.48 / 4.63** | 8.23 / 10.21 | 57.51 / 58.90 | 125.81 / 127.06 | 5.74 / 5.96 | 53.73 / 55.34 | 96.62 / 98.73 | 288.92 / 293.95 | 101.30 / 102.51 | 101.71 / 103.83 |
| `refactor-suite` | 4 | 93.28 / 94.29 | 115.99 / 117.32 | 54.38 / 55.43 | **5.54 / 5.77** | 21.06 / 24.09 | 85.67 / 89.46 | 221.06 / 225.18 | 5.77 / 5.98 | 53.83 / 54.76 | 117.54 / 120.28 | 265.22 / 271.58 | 108.28 / 110.05 | 108.12 / 111.38 |
| `ksl-manifest` | 5 | 81.29 / 82.24 | 100.37 / 102.38 | 47.68 / 55.45 | **4.82 / 5.13** | 36.52 / 38.77 | 88.80 / 92.17 | 151.30 / 155.31 | 5.81 / 5.92 | 50.22 / 51.81 | 102.23 / 103.84 | 270.18 / 272.99 | 102.59 / 103.97 | 102.78 / 104.75 |

`amu check` (ms, p50 / p95, `24` runs):

| Project | `check --no-cache` | `check` (warm cache) |
| --- | ---: | ---: |
| `syntax-conv` | 47.42 / 47.87 | **2.42 / 2.49** |
| `refactor-suite` | 76.36 / 77.48 | **2.92 / 3.04** |
| `ksl-manifest` | 66.08 / 67.39 | **2.61 / 2.73** |

Tiny single-file CLI (`24` runs after `2` warmups, [`vectors/raw/vectors-m4.json`](vectors/raw/vectors-m4.json)):
- `amu run` (warm cache): **4.451 ms** (p95 `4.884`, min `4.288`, max `8.509`)
- `amu check --no-cache`: **4.631 ms** (p95 `4.748`, min `4.489`, max `5.051`)
- `amu check` (warm cache): **2.953 ms** (p95 `3.095`, min `2.821`, max `3.581`)

Where Amu build times are slower:
- First build from an empty cache (`cold_first`) is slower than Clang `-O0` on all 3 projects (`1.34×` on `syntax-conv`, `1.35×` on `refactor-suite`, `1.13×` on `ksl-manifest`). It beats Clang `-O2` (`0.52×–0.66×`), `rustc -O0` (`0.80×–0.99×`), and `rustc -O2` (`0.27×–0.44×`) on all 3.
- `no_cache` is slower than Clang `-O0` on `syntax-conv` (`62.74` vs `57.51 ms`) and `refactor-suite` (`93.28` vs `85.67 ms`).
- `warm_pins_miss` on `refactor-suite` (`54.38 ms`) is `0.55 ms` slower than `make` leaf (`53.83 ms`). `syntax-conv` and `ksl-manifest` beat `make` leaf.
- On no-op rebuilds, `hit` (`4.48–5.54 ms`) beats `make` noop (`5.74–5.81 ms`) and `cargo` noop (`101.30–108.28 ms`) on all 3 projects.

## 2. Single-file `chain` & `fanout` build times (Apple M4, ms, p50 / p95)

Raw data: [`raw/chain-fanout-24reps.json`](raw/chain-fanout-24reps.json).

| Workload | Amu `no_cache` | Amu `cold_first` | Amu `warm_pins_miss` | Amu `hit` | Clang `-O0` | Clang `-O2` | `rustc -O0` | `rustc -O2` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `chain-128` | 48.10 / 48.85 | 50.68 / 51.26 | 47.59 / 48.49 | **2.28 / 2.38** | 37.15 / 37.77 | 39.02 / 39.80 | 66.41 / 68.08 | 71.63 / 72.45 |
| `chain-256` | 78.00 / 79.00 | 80.40 / 81.77 | 78.12 / 79.33 | **2.40 / 2.46** | 40.68 / 41.52 | 44.61 / 45.52 | 76.57 / 77.36 | 86.34 / 87.35 |
| `chain-512` | 115.69 / 116.38 | 119.40 / 120.66 | 117.47 / 119.20 | **2.55 / 2.62** | 47.73 / 48.89 | 54.61 / 55.73 | 96.27 / 97.60 | 119.21 / 121.10 |
| `chain-1024` | 210.26 / 212.20 | 215.48 / 218.45 | 213.98 / 215.83 | **2.93 / 3.12** | 61.58 / 62.77 | 75.22 / 78.07 | 134.98 / 137.17 | 205.90 / 208.21 |
| `chain-2048` | 398.08 / 402.52 | 405.20 / 409.46 | 405.10 / 409.03 | **3.64 / 3.76** | 88.39 / 89.46 | 119.20 / 121.22 | 213.09 / 216.98 | 462.69 / 468.83 |
| `chain-4096` | 624.97 / 639.58 | 635.93 / 654.41 | 632.21 / 648.86 | **4.45 / 4.58** | 139.97 / 142.75 | 204.40 / 210.49 | 362.58 / 367.36 | 1327.93 / 1334.97 |
| `fanout-128` | 33.50 / 34.05 | 35.58 / 36.05 | 36.33 / 36.81 | **2.10 / 2.19** | 34.84 / 35.61 | 36.90 / 37.51 | 62.39 / 63.43 | 62.23 / 62.93 |
| `fanout-256` | 43.83 / 44.60 | 45.59 / 46.81 | 47.30 / 48.41 | **2.15 / 2.22** | 38.53 / 39.70 | 41.38 / 42.20 | 72.61 / 73.78 | 69.25 / 70.36 |
| `fanout-512` | 57.63 / 58.39 | 59.71 / 60.44 | 62.65 / 63.75 | **2.31 / 2.39** | 45.33 / 46.40 | 51.16 / 52.45 | 93.26 / 94.62 | 83.42 / 85.27 |
| `fanout-1024` | 91.92 / 93.36 | 94.87 / 96.42 | 98.78 / 100.48 | **2.58 / 2.65** | 59.20 / 60.29 | 70.57 / 71.81 | 134.82 / 136.57 | 113.17 / 114.47 |
| `fanout-2048` | 162.26 / 165.30 | 166.56 / 170.64 | 171.28 / 173.89 | **3.14 / 3.25** | 87.67 / 89.03 | 111.73 / 113.92 | 217.92 / 221.04 | 173.44 / 175.08 |
| `fanout-4096` | ERR (`E1104`) | ERR (`E1104`) | ERR (`E1104`) | ERR (`E1104`) | 146.86 / 149.50 | 202.87 / 206.32 | 396.41 / 401.68 | 304.10 / 307.93 |

Where Amu is slower or fails on `chain` / `fanout`:
- On every `chain` row and `fanout-256..2048`, `cold_first`, `no_cache`, and `warm_pins_miss` are slower than both Clang `-O0` and Clang `-O2`. (On `fanout-128`, `no_cache` `33.50 ms` and `cold_first` `35.58 ms` beat Clang `-O2` `36.90 ms`.)
- `chain-1024..4096` `cold_first` and `warm_pins_miss` are slower than `rustc -O0`, while `chain-2048` and `chain-4096` beat `rustc -O2` (`405.10` vs `462.69 ms`, `632.21` vs `1327.93 ms`).
- `hit` is fast even on large single files (`chain-4096` `4.45 ms`, down from `62.18 ms` in the earlier preview.4 snapshot).
- **`fanout-4096` fails to compile** on `af3288f2f` with `E1104 too many forms inside each other (at most 3000, and a fn counts as six)`.

## 3. `FULL-MANIFEST` self-compile (Apple M4, `5` runs, bare compiler FD3)

Raw data: [`raw/full-manifest.json`](raw/full-manifest.json).

- `preview.3` (`ce9bc4f08`): p50 **`15,979.21 ms`**, p95 `16,624.13 ms`, min `15,521.67 ms`, max `16,724.77 ms` (`6a58d48f97cae434`)
- `af3288f2f`: p50 **`3,259.29 ms`**, p95 `3,283.54 ms`, min `3,235.96 ms`, max `3,286.38 ms` (`bb2bfb107e975b68`)
- Ratio: **`0.204×`** (**`4.90×` faster** than `preview.3`; output hashes differ because codegen changed between `preview.3` and `af3288f2f`).

## 4. Runtime and peak RSS (Apple M4, `24` rotating rounds)

Full table and notes are in [`vectors/README.md`](vectors/README.md) (harness: [`run_part_a_rt.py`](run_part_a_rt.py), raw data: [`vectors/raw/vectors-m4.json`](vectors/raw/vectors-m4.json)).

## 5. 19 Embench kernels: macOS ARM64 vs Linux x86-64 (`24` alternating rounds vs Clang `-O2`)

First published Linux x86-64 numbers since 2026-12-18 (re-measured with SMT sibling idle gating; `0` discarded runs for C and `0` for Amu). Harnesses: [`run_part_b.py`](run_part_b.py) (M4) and [`run_part_b_smt.py`](run_part_b_smt.py) (Linux x86-64). Raw data: [`raw/mac-partB-af3288f2f.json`](raw/mac-partB-af3288f2f.json) and [`raw/gad-partB-af3288f2f.json`](raw/gad-partB-af3288f2f.json).

| Kernel | M4 Clang `-O2` (ms) | M4 Amu (ms) | M4 `Amu/C` | x86-64 Clang `-O2` (ms) | x86-64 Amu (ms) | x86-64 `Amu/C` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `crc32` | 5.35 | 5.39 | 1.007× | 5.98 | 6.03 | 1.008× |
| `aha-mont64` | 5.13 | 5.80 | 1.131× | 4.43 | 6.70 | 1.514× |
| `matmult-int` | 8.23 | 10.47 | 1.273× | 11.97 | 16.14 | 1.348× |
| `sha256-mix` | 3.66 | 4.77 | 1.302× | 3.05 | 4.72 | 1.551× |
| `shellsort` | 1.63 | 2.40 | 1.474× | 0.83 | 1.25 | 1.501× |
| `bitcount` | 13.26 | 18.59 | 1.402× | 15.59 | 18.97 | 1.217× |
| `primecount` | 6.47 | 7.29 | 1.126× | 10.07 | 12.09 | 1.200× |
| `edn-fir` | 2.88 | 4.63 | 1.608× | 2.81 | 6.23 | 2.220× |
| `ud-modinv` | 8.95 | 9.57 | 1.070× | 7.75 | 9.93 | 1.281× |
| `md5-mix` | 5.67 | 6.55 | 1.156× | 3.18 | 4.44 | 1.397× |
| `huff-freq` | 5.90 | 11.58 | 1.964× | 4.94 | 12.05 | 2.441× |
| `tar-cksum` | 5.37 | 5.50 | 1.024× | 4.02 | 4.34 | 1.080× |
| `statemate-fsm` | 6.39 | 8.86 | 1.387× | 6.85 | 8.51 | 1.241× |
| `sglib-hash` | 6.86 | 12.06 | 1.757× | 4.33 | 8.60 | 1.985× |
| `aes-mix` | 5.28 | 7.56 | 1.430× | 6.17 | 13.81 | 2.239× |
| `nsichneu-net` | 7.76 | 14.07 | 1.812× | 9.67 | 17.31 | 1.790× |
| `picojpeg-dct` | 2.06 | 3.11 | 1.513× | 1.57 | 2.90 | 1.844× |
| `qrduino-gf` | 4.67 | 6.36 | 1.363× | 4.91 | 7.78 | 1.585× |
| `slre-match` | 5.03 | 8.18 | 1.626× | 5.51 | 14.24 | 2.585× |
| **Geomean (19)** | — | — | **1.3655×** | — | — | **1.5729×** |

Linux x86-64 `perf stat -e cycles,instructions` (one run per kernel on `cpu15`, sibling `cpu31` idle):

| Kernel | C cycles | C instructions | C IPC | Amu cycles | Amu instructions | Amu IPC |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `crc32` | 17,127,646 | 23,321,705 | 1.36 | 17,654,201 | 58,248,659 | 3.30 |
| `aha-mont64` | 15,081,580 | 31,228,693 | 2.07 | 26,298,397 | 134,058,514 | 5.10 |
| `matmult-int` | 51,410,093 | 214,769,433 | 4.18 | 72,776,543 | 582,130,104 | 8.00 |
| `sha256-mix` | 9,569,978 | 67,319,670 | 7.03 | 19,113,051 | 131,178,666 | 6.86 |
| `shellsort` | 989,831 | 1,017,128 | 1.03 | 4,002,786 | 6,950,973 | 1.74 |
| `bitcount` | 66,606,522 | 312,814,536 | 4.70 | 82,070,468 | 504,921,464 | 6.15 |
| `primecount` | 41,869,159 | 96,652,381 | 2.31 | 51,372,794 | 126,787,091 | 2.47 |
| `edn-fir` | 9,884,422 | 45,166,890 | 4.57 | 24,894,303 | 201,779,175 | 8.11 |
| `ud-modinv` | 30,422,010 | 45,085,058 | 1.48 | 41,811,788 | 82,078,305 | 1.96 |
| `md5-mix` | 10,444,251 | 44,972,912 | 4.31 | 16,308,567 | 103,364,808 | 6.34 |
| `huff-freq` | 17,997,253 | 50,250,831 | 2.79 | 51,918,766 | 159,797,565 | 3.08 |
| `tar-cksum` | 16,052,215 | 49,253,099 | 3.07 | 16,203,130 | 90,984,756 | 5.62 |
| `statemate-fsm` | 27,963,261 | 86,624,800 | 3.10 | 35,179,754 | 179,095,457 | 5.09 |
| `sglib-hash` | 17,834,528 | 107,349,400 | 6.02 | 39,014,752 | 262,230,618 | 6.72 |
| `aes-mix` | 23,762,512 | 138,552,443 | 5.83 | 65,064,053 | 419,086,308 | 6.44 |
| `nsichneu-net` | 41,305,778 | 232,787,604 | 5.64 | 78,776,893 | 323,518,052 | 4.11 |
| `picojpeg-dct` | 4,617,981 | 19,374,676 | 4.20 | 11,586,194 | 80,245,266 | 6.93 |
| `qrduino-gf` | 18,566,846 | 28,787,996 | 1.55 | 32,848,758 | 126,138,739 | 3.84 |
| `slre-match` | 20,627,561 | 18,887,391 | 0.92 | 65,474,672 | 200,138,221 | 3.06 |

Where Amu is slower on Embench:
- On **Apple M4**, Amu is slower than Clang `-O2` on all 19 kernels (`1.007×` to `1.964×`; slowest: `huff-freq` `1.964×`, `nsichneu-net` `1.812×`, `sglib-hash` `1.757×`).
- On **Linux x86-64**, Amu is slower than Clang `-O2` on all 19 kernels (`1.008×` to `2.585×`; slowest: `slre-match` `2.585×`, `huff-freq` `2.441×`, `aes-mix` `2.239×`, `edn-fir` `2.220×`).

## 6. Three CLI tools on 10 MB input (`tally`, `csvsum`, `top`, `5` runs, stdout matched C and Python)

Note: `examples/tools/tally.kotoba` implements `wc`-style `lines words bytes` (matched identically in C and Python). All 6 tool runs exited `0` with identical output across C, Python, and Amu. On Linux x86-64, all three tools moved by more than `5%` under the idle-sibling gate (`tally` `-7.2%`, `csvsum` `-45.9%`, `top` `-5.1%` vs the earlier contended run), so all three Linux rows were replaced (`0` discarded runs).

| Tool | Input | Platform | C (`clang -O2`, ms) | Python 3 (ms) | Amu (ms) | `Amu/C` | `Amu/Py` |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| `tally` | `9,999,986` B | Apple M4 | 52.5 | 102.0 | **96.1** | 1.83× | **0.94×** |
| `tally` | `9,999,986` B | Linux x86-64 | 12.9 | 60.7 | **42.4** | 3.29× | **0.70×** |
| `csvsum` | `9,988,663` B | Apple M4 | 57.6 | 546.1 | **394.6** | 6.85× | **0.72×** |
| `csvsum` | `9,988,663` B | Linux x86-64 | 11.1 | 404.2 | 625.4 | 56.57× | 1.55× |
| `top` | `9,999,720` B | Apple M4 | 64.7 | 343.2 | 3132.3 | 48.39× | 9.13× |
| `top` | `9,999,720` B | Linux x86-64 | 17.5 | 265.7 | 1478.3 | 84.58× | 5.56× |

Where Amu is slower on 10 MB tools:
- Amu is slower than C (`clang -O2`) on all 6 rows (`1.83×` to `84.58×`).
- Compared to Python 3, Amu beats Python on `tally` (both platforms: `0.94×` M4, `0.70×` x86-64) and `csvsum` on M4 (`0.72×`), and is slower than Python on `csvsum` on Linux x86-64 (`1.55×`) and on `top` on both platforms (`9.13×` M4, `5.56×` x86-64).

## Integrity

Checksums for all files in this directory are recorded in [`SHA256SUMS`](SHA256SUMS).
