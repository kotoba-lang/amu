# Release-CLI 19-kernel Embench-modeled measurement (Apple M4, 2026-12-25)

This is the release-CLI 19-kernel subset (`bench/embench/release-cli-suite/`) compared against Apple `clang -O2`, plus a separate comparison of `bench/embench/picojpeg-full.kotoba` (`floor-quot`). It is not an official Embench score.

Method matches `bench/embench/receipts/20261218-kotoba1045-r2-x86opt-embench.md`: same C and Kotoba sources, `clang -O2`, 2 warmup runs and 24 rotating rounds per kernel, median wall-clock time per kernel, unweighted geometric mean of `amu / C`. The 14-kernel subset is the first 14 kernels in `bench/embench/release-cli-suite/manifest.json`.

`x86_64-linux` is omitted from this receipt because the shared Linux build host was saturated during this window.

## Environment and toolchains

- CPU: Apple M4, 16 GiB RAM
- OS: `macOS-26.7.2-arm64-arm-64bit`
- C compiler: `Apple clang version 17.0.0 (clang-1700.6.4.2)` (`-O2`)
- Load average: `5.07 / 3.27 / 2.60` before, `5.40 / 3.63 / 2.77` after (the 1-minute average was decaying from the preceding test run; warm medians for `picojpeg-full` stayed tight within `0.04 ms`).
- Toolchains (`aarch64-macos`, `amu-program` mode):
  - `preview.2` (`v0.1.0-preview.2`): compiler SHA-256 `67daa234abb07d71a92febd277de3e89ce579d0befbba5b97c72a2a927abb617`, packager SHA-256 `1c2490df64839244d428c43d6b1ac20257b33c2e5cf9b4a3a95f7bcdb1584fdd`
  - `preview.3` (`ce9bc4f08`): compiler SHA-256 `0907de9d41c552ebac4b8d4c2e9f97a7d6faa2037da782392b1e1b8965ede0c5`, packager SHA-256 `2b7b23f27dfb3b83baf8c2f19283ea16f51a535308ca45dcce690ea64d600c03`
  - `preview.4` (`5f8a80d9e`, built fresh from `seed/`): compiler SHA-256 `867ac8502995487b0b835ca22889dc477a8b36c48791935a1614cf6f40f1d691`, packager SHA-256 `2dbc5b4c773662ff199b1f10a3a801af70af318a8afbe0c9860c8b31d46fc47c`

## Summary (ratio vs `clang -O2`, lower is faster)

| Toolchain | 19 kernels (geomean) | 14 kernels (geomean) | Range (min .. max) |
|---|---:|---:|---|
| `preview.2` (`v0.1.0-preview.2`) | 1.4636x | 1.3235x | 1.005x (`tar-cksum`) .. 5.698x (`slre-match`) |
| `preview.3` (`ce9bc4f08`) | 1.4803x | 1.3428x | 0.983x (`crc32`) .. 6.197x (`slre-match`) |
| `preview.4` (`5f8a80d9e`) | 1.4859x | 1.3430x | 0.976x (`crc32`) .. 6.339x (`slre-match`) |

Note on `primecount` and `slre-match`:
- `primecount` runs `(quot n d)` in its inner trial-division loop and slowed from `10.889 ms` (min `7.131 ms`) in `preview.2` to `13.875 ms` (min `9.298 ms`) in `preview.3` and `13.827 ms` (min `9.477 ms`) in `preview.4` (about `+27%` at the median).
- `slre-match` builds 2,000 192-element vectors with `vector-conj` and accounts for the upper end of the range (`5.698x` to `6.339x`). Its minimum across 24 rounds stayed nearly flat (`31.475 ms`, `31.614 ms`, `31.852 ms`), while the median moved from `32.295 ms` to `35.127 ms` and `35.931 ms`. These three binaries predate the macOS `conj` growth change (`amu#2018`).

## Per-kernel medians (ms) and ratios vs `clang -O2`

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

## `picojpeg-full` (`floor-quot`) vs `preview.2`

`floor-quot` is in `bench/embench/picojpeg-full.kotoba` (not in `release-cli-suite/picojpeg-dct.kotoba`). The benchmark exports `[bench repeated-state bounds-probe]`, so it was wrapped with a `main` function calling `(bench 32)` 16 times (`512` full fixture decodes, expected output `16`), warmed up twice, and measured over 24 rotating rounds:

| Toolchain | Median (ms) | Min .. max (ms) | Ratio vs `preview.2` |
|---|---:|---|---:|
| `preview.2` (`v0.1.0-preview.2`) | 7.063 | 6.990 .. 7.440 | 1.0000x |
| `preview.3` (`ce9bc4f08`) | 7.095 | 7.018 .. 7.305 | 1.0044x (`+0.44%`) |
| `preview.4` (`5f8a80d9e`) | 7.076 | 7.027 .. 7.356 | 1.0018x (`+0.18%`) |

All three toolchains agreed on every output across all 19 kernels and `picojpeg-full`.

## Files

- `raw/embench-m4.json`: raw per-round timings, medians, ratios, binary sizes, and toolchain hashes.
- `run_embench_m4.py`: runner script used on Apple M4.
- `SHA256SUMS`: checksums for files in this directory.
