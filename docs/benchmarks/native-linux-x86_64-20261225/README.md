# Linux x86-64 clean-build measurements (2026-12-25)

First published clean-build (`from scratch`, no cache) measurements for Amu on Linux `x86_64` (`bin/x86_64-linux/amu` from `v0.1.0-preview.2` candidate `f220754bf609a042b13a279ad4a19e37abb6244e`).

This document reports measured conditions, medians, interquartile ranges (Q1–Q3), binary sizes, load averages, and failures only. It covers small single-file arithmetic programs and three small multi-module projects. It does not measure execution speed, incremental rebuilds, or general C/Rust projects.

## Environment and pinned binaries

| Field | Value |
| --- | --- |
| CPU | AMD RYZEN AI MAX+ 395 w/ Radeon 8060S (32 logical CPUs) |
| OS / Kernel | Ubuntu 24.04 (`7.0.0-38-generic`, `x86_64`) |
| Amu (`x86_64-linux`) | `amu v0.1.0-preview.2 x86_64-linux 72133009786d`, commit `f220754bf609a042b13a279ad4a19e37abb6244e`, SHA-256 `bb67058d63ed102071e85dc6e9d46bb5bc7facc5b9b2de1e1be92a43c3fcde10` |
| Clang | `Ubuntu clang version 18.1.3 (1ubuntu1)`, SHA-256 `8ef402d453d1ba4902e4ee0f0f847f6cfa01400c95aa43c24e97818b9c0e3f45` |
| GCC | `x86_64-linux-gnu-gcc-13 (Ubuntu 13.3.0-6ubuntu2~24.04.2) 13.3.0`, SHA-256 `d32b775cee11c3940d0ae8ca0cac87a0ff7d0506792b036100172134e8c0337c` |
| rustc | `rustc 1.98.0 (88d9e12ae 2026-08-18)`, SHA-256 `3690cc576ede140504698405d5d8fa3826aaadbe71699c6c4ed0a565d6f493e2`, `librustc_driver` `56047570f302ba09b1abf3b2996bd1d76560c06f3c95c0fcfa7dc3decd2faa2c` |
| Observer | Python `3.12.3`, [`bench_linux_x86_64.py`](bench_linux_x86_64.py) SHA-256 `81cebfe3bb250a104f46dc9c6513c2e6660dbf13f98226f6e9412cad886296d8` |
| Protocol | 2 discarded warmup rounds + 24 measured rounds per group; tool order shuffled each round; pinned via `taskset -c` to a single logical CPU core (`cpu25` pass 1, `cpu24` pass 2) |
| Quantiles | Median (`p50`) averages the two middle values for even `n`; `Q1`/`Q3` use linear interpolation `(n-1)*q`; `p95` is the 23rd ordered observation (`ceil(0.95*n)-1`) |

## Note on linking modes and shared-host load

- **Static vs dynamic linking**: `amu compile` on Linux emits a **loaderless static ELF64** (no dynamic loader, no glibc). Default `clang` and `gcc` and `rustc` commands link **dynamically against glibc**. A separate `chain-1024` reference group compares `clang -static` and `gcc -static` (static glibc).
- **Shared-host load**: The host ran other jobs concurrently. Load averages (`1m`) and available memory before/after each group are recorded below and in every raw JSON file. During pass 1, load spiked to `77.25–80.20` starting in `chain-4096`; all five affected groups were rerun in pass 2 at lower load (`15.72–30.40`). The noisy pass 1 files are retained unmodified in [`raw/excluded-noisy-pass1/`](raw/excluded-noisy-pass1/).
- **Optimization flags**: `amu compile` on Linux has no `-O0` or `-O2` flag. All single-file outputs were executed outside the timer and matched expected stdout identically (`chain-128`: `34637`, `chain-1024`: `49663`, `independent-1024`: `168698`, `chain-4096`: `57941`).

## 1. Single-file clean builds (ms: median (Q1–Q3), `n = 24`)

Inputs match the M4 benchmark [`docs/benchmarks/native-dev-20261221`](../native-dev-20261221/README.md) byte-for-byte (`.kotoba` SHA-256 verified in [`raw/single-file-sources.json`](raw/single-file-sources.json)).

| Workload | Load `1m` (start→end) | Core | `amu` (default, static) | `clang` (default) | `clang -O0` | `clang -O2` | `gcc` (default) | `gcc -O0` | `gcc -O2` | `rustc` (default) | `rustc -C opt-level=2` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `chain-128` | 15.44→15.25 | 25 | 63.50 (59.35–66.25) | 52.96 (50.21–56.31) | 53.76 (48.73–55.99) | 58.75 (54.01–61.01) | 41.92 (39.93–45.63) | 42.33 (40.18–45.22) | 33.65 (31.77–35.93) | 59.95 (57.53–62.27) | 62.24 (58.46–64.69) |
| `chain-1024` | 15.70→18.47 | 25 | 97.33 (93.14–108.60) | 97.25 (92.88–103.81) | 93.84 (89.53–101.50) | 131.92 (124.66–138.74) | 203.26 (187.12–215.40) | 196.32 (190.82–221.45) | 124.94 (121.20–131.86) | 156.31 (151.47–170.17) | 202.68 (197.71–213.13) |
| `independent-1024` | 18.19→16.19 | 25 | 100.10 (95.45–101.10) | 98.43 (96.23–105.27) | 98.25 (96.00–106.32) | 123.55 (117.02–129.73) | 182.62 (176.12–189.21) | 191.03 (184.09–198.79) | 76.58 (74.82–80.36) | 186.99 (181.27–194.10) | 117.36 (115.38–122.26) |
| `chain-4096` | 21.08→18.97 | 24 | 217.31 (200.47–234.19) | 262.23 (245.99–284.19) | 252.84 (240.71–287.06) | 455.58 (430.88–502.83) | 717.92 (667.74–819.37) | 780.20 (698.39–806.45) | 650.48 (617.34–735.96) | 542.83 (526.00–589.63) | 1786.27 (1636.82–1855.83) |

### Single-file output binary sizes (bytes, dynamic C/Rust vs loaderless static Amu)

| Workload | `amu` | `clang -O0` | `clang -O2` | `gcc -O0` | `gcc -O2` | `rustc` | `rustc -C opt-level=2` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `chain-128` | 186,808 | 27,808 | 16,008 | 27,760 | 15,968 | 4,545,848 | 4,508,240 |
| `chain-1024` | 299,088 | 135,736 | 16,008 | 135,688 | 15,968 | 4,798,552 | 4,508,240 |
| `independent-1024` | 254,032 | 148,024 | 16,008 | 139,784 | 15,968 | 4,907,536 | 4,508,240 |
| `chain-4096` | 692,304 | 498,232 | 16,008 | 506,376 | 15,968 | 5,667,928 | 4,508,240 |

## 2. Static-link reference on `chain-1024` (ms: median (Q1–Q3), `n = 24`)

Core `24`, load `1m` `23.51→21.55`.

| Config | Link mode | Median (Q1–Q3) ms | p95 ms | Output bytes |
| --- | --- | ---: | ---: | ---: |
| `amu-default` | `static-loaderless` | 92.40 (90.47–94.67) | 104.47 | 299,088 |
| `clang-static-O0` | `static-glibc` | 100.49 (98.66–104.73) | 115.63 | 913,352 |
| `clang-static-O2` | `static-glibc` | 131.52 (126.24–135.75) | 148.59 | 793,632 |
| `gcc-static-O0` | `static-glibc` | 194.64 (187.55–202.80) | 209.16 | 896,808 |
| `gcc-static-O2` | `static-glibc` | 127.98 (124.04–134.90) | 139.93 | 785,272 |

## 3. Multi-module clean builds (`docs/benchmarks/real-projects-20261221/projects`)

### Can `amu` on Linux `x86_64` build runnable multi-module ELF64 binaries?

**No (できない) at commit `f220754bf609a042b13a279ad4a19e37abb6244e`.**

| Project | Modules | `compile --source-path` | `compile --source-lock` (default/`static`) | `compile --format kx64-v1` (non-ELF, with `KEXE_CAP_RESOURCES_35`) | `check --source-lock` (with `KEXE_CAP_RESOURCES_35`) |
| --- | ---: | --- | --- | --- | --- |
| `syntax-conv` | 2 | `rc=1` (`seed: E6015 a multi-module compile nee`) | `rc=2` / `rc=2` (`E1 usage`) | `rc=1` (`seed: E7102`) | `rc=0` (`ok`) |
| `refactor-suite` | 4 | `rc=1` (`seed: E6015 a multi-module compile nee`) | `rc=2` / `rc=2` (`E1 usage`) | `rc=0` (55,834 B, raw `KX64V1`, not runnable ELF64) | `rc=0` (`ok`) |
| `ksl-manifest` | 5 | `rc=1` (`seed: E6015 a multi-module compile nee`) | `rc=2` / `rc=2` (`E1 usage`) | `rc=0` (38,419 B, raw `KX64V1`, not runnable ELF64) | `rc=0` (`ok`) |

### Clang / GCC / rustc multi-module clean builds (ms: median (Q1–Q3), `n = 24`)

| Project | Load `1m` (start→end) | Core | `clang` (default) | `clang -O0` | `clang -O2` | `gcc` (default) | `gcc -O0` | `gcc -O2` | `rustc` (default) | `rustc -C opt-level=2` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `syntax-conv` | 19.41→16.40 | 24 | 75.67 (72.52–78.95) | 74.91 (72.33–77.93) | 208.30 (200.51–214.20) | 60.56 (59.81–63.27) | 60.43 (58.65–62.19) | 182.44 (180.11–185.27) | 101.60 (98.22–107.14) | 281.24 (272.78–292.46) |
| `refactor-suite` | 15.97→18.48 | 24 | 139.68 (134.28–150.57) | 138.68 (133.59–144.19) | 468.25 (433.64–484.41) | 120.22 (110.50–126.57) | 117.67 (112.46–131.25) | 395.10 (362.94–415.84) | 153.88 (145.60–166.22) | 538.47 (507.18–578.25) |
| `ksl-manifest` | 18.60→28.28 | 24 | 220.33 (204.45–230.41) | 222.12 (198.71–233.30) | 432.02 (416.87–450.37) | 144.57 (135.54–148.34) | 142.66 (137.08–155.07) | 373.04 (361.72–381.56) | 155.86 (145.39–160.63) | 432.57 (416.84–446.10) |

### Reference only: Amu `check` and non-executable `kx64-v1` (with `KEXE_CAP_RESOURCES_35` + `KSL2`, ms: median (Q1–Q3), `n = 24`)

These are not runnable ELF64 builds and are reported separately for reference only.

| Project | Load `1m` (start→end) | `amu check --source-lock` | `amu compile --format kx64-v1` (non-ELF) |
| --- | --- | ---: | ---: |
| `syntax-conv` | 15.72→15.72 | 49.70 (49.25–50.42) | refused (`E7102`) |
| `refactor-suite` | 17.80→17.80 | 75.25 (74.78–75.71) | 35.71 (35.38–36.28) |
| `ksl-manifest` | 29.05→30.40 | 97.99 (93.45–103.08) | 47.20 (42.34–51.69) |

## 4. Reproduction

Stage `bin/x86_64-linux/amu` from commit `f220754bf609a042b13a279ad4a19e37abb6244e` (SHA-256 `bb67058d63ed102071e85dc6e9d46bb5bc7facc5b9b2de1e1be92a43c3fcde10`) and copy `docs/benchmarks/real-projects-20261221/projects/{syntax-conv,refactor-suite,ksl-manifest}` into a temporary directory on an Ubuntu 24.04 `x86_64` host with `clang`, `gcc`, `rustc`, `taskset`, and `python3`:

```console
(cd docs/benchmarks/native-linux-x86_64-20261225 && sha256sum -c SHA256SUMS)
python3 docs/benchmarks/native-linux-x86_64-20261225/bench_linux_x86_64.py \
  --amu /path/to/amu \
  --amu-commit f220754bf609a042b13a279ad4a19e37abb6244e \
  --rustc /path/to/rustc \
  --projects /path/to/projects \
  --out /path/to/out \
  --work /path/to/work \
  --warmup 2 --reps 24
```

All raw records, including the pass 1 groups affected by the `loadavg 77–80` spike (`raw/excluded-noisy-pass1/`), are preserved under `raw/`.
