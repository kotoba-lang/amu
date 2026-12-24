# Release-CLI 19-kernel Embench-modeled measurement (Apple M4, 2026-12-25)

This is the release-CLI 19-kernel subset (`bench/embench/release-cli-suite/`) compared against Apple `clang -O2`, plus a separate comparison of `bench/embench/picojpeg-full.kotoba` (`floor-quot`). It is not an official Embench score.

Method matches `bench/embench/receipts/20261218-kotoba1045-r2-x86opt-embench.md`: same C and Kotoba sources, `clang -O2`, 2 warmup runs and 24 rotating rounds per kernel, median wall-clock time per kernel, unweighted geometric mean of `amu / C`. The 14-kernel subset is the first 14 kernels in `bench/embench/release-cli-suite/manifest.json`.

`x86_64-linux` is omitted from this receipt because the shared Linux build host was saturated during this window.

## Which run the site shows

Both Apple M4 hosts agree within 3% (`+0.43%` for `preview.2`, `+1.55%` for `preview.3`), so the site quotes the quieter second run (`raw/embench-quiet-m4.json`): **`preview.3` is `1.5033x` (`1.50x`) `clang -O2`** (19 kernels, median; `1.4870x` at minimum). The first run (`raw/embench-m4.json`, which also includes `preview.4` at `5f8a80d9e` and `picojpeg-full`) is kept beside it below.

## Environments and toolchains

- CPU / OS (both hosts): Apple M4, 16 GiB RAM, `macOS-26.7.2-arm64-arm-64bit`.
- **Second run (quieter host, `raw/embench-quiet-m4.json`)**: `Apple clang version 21.0.0 (clang-2100.0.123.102)` (`-O2`), no other compiler lane running; all 57 binaries were prebuilt and warmed once before timing. macOS `XprotectService` kept load average at `2.38 / 2.39 / 2.42` before timing (`Python` briefly `15.1%` at start).
- **First run (`raw/embench-m4.json`)**: `Apple clang version 17.0.0 (clang-1700.6.4.2)` (`-O2`), load average `5.07 / 3.27 / 2.60` before, `5.40 / 3.63 / 2.77` after (1-minute average decaying from the preceding test run).
- Toolchains (`aarch64-macos`, `amu-program` mode):
  - `preview.2` (`v0.1.0-preview.2`): compiler SHA-256 `67daa234abb07d71a92febd277de3e89ce579d0befbba5b97c72a2a927abb617`, packager SHA-256 `1c2490df64839244d428c43d6b1ac20257b33c2e5cf9b4a3a95f7bcdb1584fdd`
  - `preview.3` (`ce9bc4f08`): compiler SHA-256 `0907de9d41c552ebac4b8d4c2e9f97a7d6faa2037da782392b1e1b8965ede0c5`, packager SHA-256 `2b7b23f27dfb3b83baf8c2f19283ea16f51a535308ca45dcce690ea64d600c03`
  - `preview.4` (`5f8a80d9e`, first run only, built fresh from `seed/`): compiler SHA-256 `867ac8502995487b0b835ca22889dc477a8b36c48791935a1614cf6f40f1d691`, packager SHA-256 `2dbc5b4c773662ff199b1f10a3a801af70af318a8afbe0c9860c8b31d46fc47c`

## Summary: both runs (ratio vs `clang -O2`, lower is faster)

| Run | Toolchain | 19 kernels (median) | 14 kernels (median) | 19 kernels (min) | 14 kernels (min) | Range (median) |
|---|---|---:|---:|---:|---:|---|
| Second (quieter host, load `2.38`) | `preview.2` | 1.4699x | 1.3262x | 1.4647x | 1.3132x | 1.001x (`crc32`) .. 5.902x (`slre-match`) |
| Second (quieter host, load `2.38`) | **`preview.3`** | **1.5033x** | **1.3649x** | **1.4870x** | **1.3406x** | 1.004x (`crc32`) .. 5.900x (`slre-match`) |
| First (load `5.07`) | `preview.2` | 1.4636x | 1.3235x | — | — | 1.005x (`tar-cksum`) .. 5.698x (`slre-match`) |
| First (load `5.07`) | `preview.3` | 1.4803x | 1.3428x | — | — | 0.983x (`crc32`) .. 6.197x (`slre-match`) |
| First (load `5.07`) | `preview.4` (`5f8a80d9e`) | 1.4859x | 1.3430x | — | — | 0.976x (`crc32`) .. 6.339x (`slre-match`) |

Note on `primecount` and `slre-match`:
- `primecount` runs `(quot n d)` in its inner trial-division loop. Even at minimum on the quieter host, `preview.3` is `+33.1%` slower than `preview.2` (`8.215 ms` vs `6.170 ms`; median `10.485 ms` vs `7.548 ms`) because the inline `INT64_MIN / -1` guard added in `preview.3` caused `t2-size-ok?` to roll back `is-prime` to the plain copy.
- `slre-match` builds 2,000 192-element vectors with `vector-conj` and accounts for the upper end of the range. On the quieter host `preview.2` (`28.834 ms`) and `preview.3` (`28.825 ms`) agree to `0.03%`. These builds predate the macOS `conj` growth change (`amu#2018`).

## Second run (quieter host): per-kernel medians and minimums

| Kernel | C med / min (ms) | `preview.2` med / min (ms) | `p2 / C` med / min | `preview.3` med / min (ms) | `p3 / C` med / min |
|---|---:|---:|---:|---:|---:|
| `crc32` | 4.822 / 4.714 | 4.825 / 4.722 | 1.001x / 1.002x | 4.842 / 4.750 | 1.004x / 1.008x |
| `aha-mont64` | 4.486 / 4.383 | 5.184 / 5.097 | 1.156x / 1.163x | 5.227 / 5.074 | 1.165x / 1.158x |
| `matmult-int` | 7.569 / 7.410 | 9.753 / 9.405 | 1.289x / 1.269x | 9.780 / 9.377 | 1.292x / 1.265x |
| `sha256-mix` | 3.304 / 3.165 | 4.376 / 4.168 | 1.324x / 1.317x | 4.404 / 4.157 | 1.333x / 1.313x |
| `shellsort` | 1.446 / 1.361 | 2.006 / 1.974 | 1.388x / 1.450x | 2.069 / 1.989 | 1.431x / 1.461x |
| `bitcount` | 11.926 / 11.679 | 17.351 / 16.656 | 1.455x / 1.426x | 17.280 / 16.755 | 1.449x / 1.435x |
| `primecount` | 5.744 / 5.579 | 7.548 / 6.170 | 1.314x / 1.106x | 10.485 / 8.215 | 1.826x / 1.472x |
| `edn-fir` | 2.561 / 2.437 | 4.175 / 4.020 | 1.630x / 1.650x | 4.171 / 3.982 | 1.628x / 1.634x |
| `ud-modinv` | 7.922 / 7.838 | 8.602 / 8.491 | 1.086x / 1.083x | 8.594 / 8.523 | 1.085x / 1.087x |
| `md5-mix` | 5.037 / 4.952 | 5.950 / 5.741 | 1.181x / 1.159x | 5.960 / 5.738 | 1.183x / 1.159x |
| `huff-freq` | 5.265 / 5.132 | 10.256 / 10.138 | 1.948x / 1.975x | 10.431 / 10.094 | 1.981x / 1.967x |
| `tar-cksum` | 4.757 / 4.651 | 4.826 / 4.753 | 1.015x / 1.022x | 4.838 / 4.767 | 1.017x / 1.025x |
| `statemate-fsm` | 5.518 / 5.371 | 7.688 / 7.549 | 1.393x / 1.406x | 7.703 / 7.601 | 1.396x / 1.415x |
| `sglib-hash` | 6.235 / 6.082 | 10.766 / 10.538 | 1.727x / 1.733x | 10.819 / 10.472 | 1.735x / 1.722x |
| `aes-mix` | 4.973 / 4.789 | 6.936 / 6.761 | 1.395x / 1.412x | 6.995 / 6.772 | 1.407x / 1.414x |
| `nsichneu-net` | 7.220 / 6.997 | 12.460 / 12.213 | 1.726x / 1.745x | 12.505 / 12.280 | 1.732x / 1.755x |
| `picojpeg-dct` | 1.871 / 1.753 | 2.800 / 2.709 | 1.497x / 1.545x | 2.833 / 2.730 | 1.514x / 1.557x |
| `qrduino-gf` | 4.242 / 4.101 | 5.778 / 5.692 | 1.362x / 1.388x | 5.786 / 5.679 | 1.364x / 1.385x |
| `slre-match` | 4.886 / 4.780 | 28.834 / 28.125 | 5.902x / 5.884x | 28.825 / 27.727 | 5.900x / 5.801x |

## First run (with `preview.4`): per-kernel medians and ratios vs `clang -O2`

| Kernel | C `-O2` (ms) | `preview.2` (ms) | `p2 / C` | `preview.3` (ms) | `p3 / C` | `preview.4` (ms) | `p4 / C` |
|---|---:|---:|---:|---:|---:|---:|---:|
| `crc32` | 5.769 | 5.845 | 1.013x | 5.671 | 0.983x | 5.628 | 0.976x |
| `aha-mont64` | 5.262 | 6.029 | 1.146x | 6.119 | 1.163x | 6.019 | 1.144x |
| `matmult-int` | 8.520 | 10.702 | 1.256x | 10.905 | 1.280x | 10.921 | 1.282x |
| `sha256-mix` | 3.882 | 5.038 | 1.298x | 5.006 | 1.289x | 4.967 | 1.279x |
| `shellsort` | 1.752 | 2.421 | 1.382x | 2.464 | 1.406x | 2.457 | 1.402x |
| `bitcount` | 13.752 | 19.613 | 1.426x | 19.069 | 1.387x | 19.172 | 1.394x |
| `primecount` | 6.903 | 10.889 | 1.577x | 13.875 | 2.010x | 13.827 | 2.003x |
| `edn-fir` | 3.009 | 4.739 | 1.575x | 4.722 | 1.569x | 4.725 | 1.570x |
| `ud-modinv` | 9.306 | 10.059 | 1.081x | 9.832 | 1.056x | 9.898 | 1.063x |
| `md5-mix` | 6.111 | 7.088 | 1.160x | 6.886 | 1.127x | 7.005 | 1.146x |
| `huff-freq` | 6.333 | 11.822 | 1.867x | 11.968 | 1.890x | 12.071 | 1.906x |
| `tar-cksum` | 5.740 | 5.769 | 1.005x | 5.841 | 1.018x | 5.827 | 1.015x |
| `statemate-fsm` | 6.595 | 9.143 | 1.386x | 9.106 | 1.381x | 9.095 | 1.379x |
| `sglib-hash` | 7.441 | 12.463 | 1.675x | 12.576 | 1.690x | 12.624 | 1.696x |
| `aes-mix` | 5.696 | 7.941 | 1.394x | 7.765 | 1.363x | 8.038 | 1.411x |
| `nsichneu-net` | 8.198 | 14.467 | 1.765x | 14.549 | 1.775x | 14.503 | 1.769x |
| `picojpeg-dct` | 2.322 | 3.420 | 1.473x | 3.282 | 1.413x | 3.253 | 1.401x |
| `qrduino-gf` | 5.105 | 6.793 | 1.331x | 6.701 | 1.312x | 6.870 | 1.345x |
| `slre-match` | 5.668 | 32.295 | 5.698x | 35.127 | 6.197x | 35.931 | 6.339x |

## `picojpeg-full` (`floor-quot`) vs `preview.2` (first run)

`floor-quot` is in `bench/embench/picojpeg-full.kotoba` (not in `release-cli-suite/picojpeg-dct.kotoba`). The benchmark exports `[bench repeated-state bounds-probe]`, so it was wrapped with a `main` function calling `(bench 32)` 16 times (`512` full fixture decodes, expected output `16`), warmed up twice, and measured over 24 rotating rounds:

| Toolchain | Median (ms) | Min .. max (ms) | Ratio vs `preview.2` |
|---|---:|---|---:|
| `preview.2` (`v0.1.0-preview.2`) | 7.063 | 6.990 .. 7.440 | 1.0000x |
| `preview.3` (`ce9bc4f08`) | 7.095 | 7.018 .. 7.305 | 1.0044x (`+0.44%`) |
| `preview.4` (`5f8a80d9e`) | 7.076 | 7.027 .. 7.356 | 1.0018x (`+0.18%`) |

All toolchains agreed on every output across all 19 kernels and `picojpeg-full` in both runs.

## Files

- `raw/embench-quiet-m4.json`: raw data for the quieter second run (`preview.2`, `preview.3`, `clang -O2`; `preview.3` `1.5033x`).
- `raw/embench-m4.json`: raw data for the first run (`preview.2`, `preview.3`, `preview.4`, `clang -O2`, `picojpeg-full`).
- `run_embench_quiet.py`: runner script for the quieter second run.
- `run_embench_m4.py`: runner script for the first run.
- `SHA256SUMS`: checksums for files in this directory.
