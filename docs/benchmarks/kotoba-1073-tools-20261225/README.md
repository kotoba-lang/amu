# Three small tools in Kotoba, C and Python (KOTOBA-1073), 2026-12-25

`tally`, `csvsum` and `top` ([source](../../../examples/tools)) against the same tools in C (`cc -O2`) and Python, on files of
10 MB. **Kotoba is the slowest in all three, and `csvsum` cannot read the whole file on macOS.** The reasons are below, each with an issue.

Median processor time (user and system) of 24 rounds, the programs in turn; peak memory of one run. `run.py` first checks that
the three programs print the same answer. The time to start is included.

## After KOTOBA-1096 (`kotoba-preview-4` at 92e7fd857)

9 rounds. `string-code-point-at` is read in line, and the small maps are in. **`tally` takes about the time of Python; the other
two are still slower.** Both machines were busy (Linux load 24 to 25 with 32 threads, Apple M4 load 6 to 8 with 10 cores).
"With #2018" is a local trial merge with the vectors of #2018 (3eb57b744); it was measured on macOS only.
Raw output: [Linux](raw/linux-x86-64-92e7fd857.txt), [macOS](raw/macos-arm64-92e7fd857.txt).

| Tool | Linux: Kotoba | Python | C | macOS: Kotoba | with #2018 | Python | C |
|---|--:|--:|--:|--:|--:|--:|--:|
| `tally` | 0.076 s, 14 MB | 0.089 s | 0.017 s | 0.052 s, 11 MB | 0.056 s, 11 MB | 0.056 s | 0.012 s |
| `csvsum amount` | 0.680 s, 101 MB | 0.152 s | 0.020 s | **stops: out of memory** | 0.234 s, 100 MB | 0.156 s | 0.019 s |
| `top 10` | 3.084 s, 791 MB | 0.277 s | 0.041 s | 4.574 s, 1,011 MB | 4.565 s, 776 MB | 0.203 s | 0.026 s |

The tables below are the state before.

## Linux x86-64

Ryzen AI Max+ 395, gcc 13.3, Python 3.12.3, amu from `kotoba-preview-4` at ded856913. The machine was **busy** (load 73 to 132
with 32 threads), so the times are a rough guide; the ratios are more reliable. [Raw output](raw/linux-x86-64.txt).

| Tool | Kotoba | | C | | Python | |
|---|--:|--:|--:|--:|--:|--:|
| `tally`: 143,047 lines, 1,360,332 words | 0.380 s | 14 MB | 0.021 s | 11 MB | 0.110 s | 93 MB |
| `csvsum amount`: 238,717 rows | 3.141 s | 97 MB | 0.024 s | 11 MB | 0.221 s | 12 MB |
| `top 10`: 5,523 different words | 3.951 s | 790 MB | 0.048 s | 12 MB | 0.351 s | 102 MB |

Kotoba needs 18, 130 and 83 times the time of C, and 3.5, 14 and 11 times the time of Python.

## macOS

Apple M4, 10 cores, Apple clang 17.0.0, Python 3.9.6, amu from the branch of this change (built at dcda0bc12). Load 2.2 at the
start and 4.9 at the end. [Raw output](raw/macos-arm64.txt).

| Tool | Kotoba | | C | | Python | |
|---|--:|--:|--:|--:|--:|--:|
| `tally` | 0.455 s | 11 MB | 0.006 s | 13 MB | 0.045 s | 94 MB |
| `csvsum amount` | **stops: out of memory** | | 0.013 s | 13 MB | 0.129 s | 10 MB |
| `top 10` | 4.420 s | 1,011 MB | 0.020 s | 13 MB | 0.168 s | 104 MB |

Kotoba needs 76 and 218 times the time of C, and 10 and 26 times the time of Python.

`csvsum` does not finish on macOS: there, adding an item to a list copies the whole list, so `string-split` into lines needs memory
with the square of their number. 16,000 lines work, 16,400 do not. On Linux the same file needs 97 MB.
[#2018](https://github.com/kotoba-lang/amu/pull/2018) brings the way of Linux to macOS.

## What was hard to write, and what is slow

| | Issue |
|---|---|
| `(recur (rest xs))` copies the list: 20,000 items need 1.5 GB. The first `csvsum` ended with `out of memory` on 1 MB. | [#2037](https://github.com/kotoba-lang/amu/issues/2037) |
| On macOS a list that grows is copied for every item: a text of more than about 16,000 lines cannot be split. | [#2018](https://github.com/kotoba-lang/amu/pull/2018) |
| `string-split` needs 112 ns per byte, a third of the time of `csvsum`. | [#2038](https://github.com/kotoba-lang/amu/issues/2038) |
| Counting in a map takes most of the time of `top` and nearly all of its memory. | [#2039](https://github.com/kotoba-lang/amu/issues/2039) |
| No name lists a folder or gives the size of a file, so "the largest files here" cannot be written. | [#2040](https://github.com/kotoba-lang/amu/issues/2040) |
| Only standard input can be read line by line. | [#2041](https://github.com/kotoba-lang/amu/issues/2041) |
| In a `loop`, a binding cannot use an earlier one, and the message misleads. | [#2036](https://github.com/kotoba-lang/amu/issues/2036) |
| `{}` and `result-ok?` need the type written out. | [#2042](https://github.com/kotoba-lang/amu/issues/2042) |
| Lower case stops at the first letter outside ASCII. | [#2043](https://github.com/kotoba-lang/amu/issues/2043) |
| No `sort-by`. | [#2044](https://github.com/kotoba-lang/amu/issues/2044) |
| `string-to-utf8` of a large text says `out of memory` when a size limit is the reason. | [#2045](https://github.com/kotoba-lang/amu/issues/2045) |

Two more, without an issue: every tool that goes through text needs its own `width` function to find the next character, and
decimals have to be added as integers, because `+` takes no `:f64`.

## Run it

```console
$ python3 run.py path/to/amu 24
```
