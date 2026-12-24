# Large maps (KOTOBA-1086), 2026-12-25

Programs and raw data for maps above 31 entries. Every output was compared with the expected one. Kotoba is slower and
uses more memory than C++ `std::map` and Rust `BTreeMap` in all three orders.

## 1,000,000 integer keys: built, then all read

macOS: Mac mini, Apple M4, 16 GB, load 2.2, median of 9 runs. Linux: Ryzen AI Max+ 395, median of 3 runs on a **busy**
machine (load 34 to 48), so its times are only a rough guide. `g++ -O2`, `rustc -O`. Seconds of wall time, peak memory.

| Order | Program | macOS ARM64 | | Linux x86-64 (busy) | |
|---|---|--:|--:|--:|--:|
| ascending | Kotoba | 0.309 s | 543 MB | 0.759 s | 550 MB |
| | C++ `std::map` | 0.068 s | 47 MB | 0.344 s | 65 MB |
| | Rust `BTreeMap` | 0.071 s | 35 MB | 0.145 s | 37 MB |
| descending | Kotoba | 0.403 s | 848 MB | 1.150 s | 856 MB |
| | C++ `std::map` | 0.067 s | 47 MB | 0.327 s | 65 MB |
| | Rust `BTreeMap` | 0.050 s | 35 MB | 0.116 s | 37 MB |
| random | Kotoba | 0.568 s | 744 MB | 2.075 s | 752 MB |
| | C++ `std::map` | 0.142 s | 47 MB | 0.414 s | 64 MB |
| | Rust `BTreeMap` | 0.165 s | 28 MB | 0.675 s | 30 MB |

The two others change one map in place. In Kotoba every `assoc` gives a new version and leaves the old one valid; the
memory of old versions is not given back during the run.

## 110,000 words, 10,000 different ones, counted

`10000 words, checksum 2494848371192832170, most frequent bababa 1023`, the same as `words.py`.
macOS 0.139 s and 76 MB, Linux 0.592 s and 76 MB (busy).

## Small maps and sets, before and after

macOS, 24 runs each, the two compilers in turn, median user time in ms (`small.py`).

| Loop | Before | After | |
|---|--:|--:|--:|
| `get`, 1 entry | 40.0 | 38.1 | -4.9 % |
| `get`, 8 entries | 50.1 | 38.7 | -22.8 % |
| `get`, 31 entries | 62.1 | 40.5 | -34.8 % |
| `contains?`, 16 entries | 50.3 | 38.1 | -24.3 % |
| `get`, 16 string keys | 95.8 | 96.2 | +0.4 % |
| `assoc`, 8 entries | 13.7 | 13.4 | -2.0 % |
| `assoc`, 30 entries | 16.2 | 15.3 | -5.4 % |
| `dissoc`, 16 entries | 25.8 | 25.9 | +0.4 % |
| `typed-map-equal`, 16 entries | 41.4 | 33.5 | -19.1 % |
| `reduce` over a set of 16 | 26.8 | 27.8 | +3.6 % |
| `nth` of `(keys m)`, 16 entries | 38.7 | 41.9 | +8.3 % (fastest run +2 %) |
| **`count` of a map** | 43.0 | 56.5 | **+31.3 %** |
| **`nth` of a set** | 13.9 | 57.2 | **4.1 times** |

The last two are slower. They cost about 0.2 ns and 1.1 ns more per call (60 and 40 million calls), because the program
must first ask whether the value is large.

## Program size

Bytes, before and after (`sizes.py`; `raw/sizes.txt` has all four targets).

| Program | Linux x86-64 | macOS ARM64 | wasm32-wasi |
|---|--:|--:|--:|
| no map or set | +0 | +0 | +0 |
| a map that is only written out and read | +0 | +0 | +0 |
| `get` and `assoc` | +13,192 | +11,837 | +9,495 |
| `assoc` and `dissoc` | +17,584 | +17,241 | +15,254 |
| everything | +21,872 | +20,617 | +18,651 |

## Repeat

```sh
python3 run.py COMPILER PACKAGER|- RUSTC|- 9        # PACKAGER only on macOS, "-" on Linux
python3 small.py OLD NEW PACKAGER|- 24
python3 sizes.py OLD NEW
python3 limits.py COMPILER [PACKAGER]               # how many assoc one run can do (ADR 0431)
```
