# Amu

**Amu is the native compiler for Kotoba's Lisp machine in development.**
In Lisp, programs are data: Amu compiles canonical `.kotoba` forms directly to
native AArch64, x86-64, and Wasm code without a JVM, Node.js, or C compiler.

## Quick start (preview `v0.1.0-preview.4`, no 2.2 GB clone)

Preview binaries are distributed as **prerelease, SHA-256 only (unsigned)** with
commit mapping and checksums in
[`provenance.json`](https://github.com/kotoba-lang/amu/releases/tag/v0.1.0-preview.4).

### Homebrew (macOS arm64 and Linux x86_64)

```sh
brew install kotoba-lang/kotoba/amu
```

(On Homebrew 6, run `brew tap kotoba-lang/kotoba && brew trust kotoba-lang/kotoba && brew install kotoba-lang/kotoba/amu`.)
Nothing to install: [run it in your browser](https://kotoba-lang.org/play/#code=KG5zIGhlbGxvICg6ZXhwb3J0IFttYWluXSkpCgooZGVmbiBtYWluIFtdIDppNjQKICAoKyA0MCAyKSkK).

### Apple Silicon macOS (arm64, ~2.0 MB download)

```sh
curl -fsSLO https://github.com/kotoba-lang/amu/releases/download/v0.1.0-preview.4/amu-v0.1.0-preview.4-aarch64-macos.tar.gz
curl -fsSLO https://github.com/kotoba-lang/amu/releases/download/v0.1.0-preview.4/SHA256SUMS
grep aarch64-macos SHA256SUMS | shasum -a 256 -c -
tar -xzf amu-v0.1.0-preview.4-aarch64-macos.tar.gz
./amu-v0.1.0-preview.4-aarch64-macos/amu run ./amu-v0.1.0-preview.4-aarch64-macos/examples/hello.kotoba
```

### Linux x86_64 (static ELF64, ~1.8 MB download)

```sh
curl -fsSLO https://github.com/kotoba-lang/amu/releases/download/v0.1.0-preview.4/amu-v0.1.0-preview.4-x86_64-linux.tar.gz
curl -fsSLO https://github.com/kotoba-lang/amu/releases/download/v0.1.0-preview.4/SHA256SUMS
grep x86_64-linux SHA256SUMS | sha256sum -c -
tar -xzf amu-v0.1.0-preview.4-x86_64-linux.tar.gz
./amu-v0.1.0-preview.4-x86_64-linux/amu run ./amu-v0.1.0-preview.4-x86_64-linux/examples/hello.kotoba
```

Expected output on both platforms: `42` (exit `0`). No environment variables are required.
The macOS binary is ad-hoc signed, not notarized by Apple; downloading via
`curl` or Homebrew avoids browser quarantine warnings.

Windows and Linux ARM64 are not included in this preview. Nobody outside the
project has audited it.

## Example

```clojure
(ns hello (:export [main]))

(defn main [] :i64
  (+ 40 2))
```

Nothing to install: [run it in your browser](https://kotoba-lang.org/play/#code=KG5zIGhlbGxvICg6ZXhwb3J0IFttYWluXSkpCgooZGVmbiBtYWluIFtdIDppNjQKICAoKyA0MCAyKSkK).

Save as `hello.kotoba`, then on macOS arm64 or Linux x86_64:

```sh
amu --version
amu check hello.kotoba
amu compile hello.kotoba -o hello
amu run hello.kotoba
./hello
```

`check` prints `ok`, and both runs print `42`. Change `(+ 40 2)` to `(+ 40 3)`,
recompile to a new output path, and run again to print `43`. All bundled
examples work as-is: `hello.kotoba` (`42`), `sum.kotoba` (`55`),
`primes.kotoba` (`1229`), and `printing.kotoba` (3 lines + `0`).

Errors print file, line, column, and a caret pointing at the location.
A program that stops prints why and exits with `120` (all stop reasons), or
`126` when it asked for something that is not allowed.

A program exports one `main`, which takes no arguments and returns `:i64`. A
source file (`.kotoba`; `.cljk` for `check` only) can have up to 1 MiB, a
program up to 256 files. `amu run` stops a program after 5 seconds of processor
time; `--time-limit SECONDS` allows more. A program gets its input, its output
and its arguments. It gets a file only when the person who starts it allows it,
and it gets no network and no other process.

Known problems in `v0.1.0-preview.4` (see [`CHANGELOG.md`](CHANGELOG.md)):
`vector-assoc!` changes the vector itself, and every name of it sees the
change. Use only its answer after that; the compiler does not check this yet
([`#2011`](https://github.com/kotoba-lang/amu/issues/2011)). Changing a large
map is slow ([`#2039`](https://github.com/kotoba-lang/amu/issues/2039)). Memory
that a program used is given back only when it ends, or where you write
`arena-scope`.

### Compile for another system

```console
$ amu compile hello.kotoba --target wasm32-wasi -o hello.wasm
compiled hello.wasm
$ wasmtime hello.wasm
42
```

| `--target` | amu on macOS | amu on Linux | runs on |
| --- | --- | --- | --- |
| `wasm32-wasi` | yes | yes | wasmtime, Node 24 or newer |
| `x86_64-linux` | yes | yes (the default) | Linux x86-64 |
| `aarch64-macos` | yes (the default) | no | macOS arm64 |

Programs of several files work too, and both systems write the same bytes.
[Node, Node 22, permissions and limits](docs/native-public-entry.md#compile-for-another-system---target-kotoba-1089).

### What a program may touch

`amu check` names every permission a program asks for that `amu run` does not grant, with the file and the line, libraries included.
`(:capabilities [...])` in the first file is the limit for the whole program: the compiler refuses anything beyond it, in your code and in every library.
`amu check FILE --capabilities` prints the full list, one permission per line, for a script or a review.

```console
$ amu check report.kotoba --source-path .
ok
:net/dial is used in chart.kotoba, line 14. amu run does not grant it.

$ amu check report.kotoba --source-path .    # after adding (:capabilities [:io/write]) to report.kotoba
chart.kotoba:14:18: E2176 :net/dial is used here, but report.kotoba does not allow it. Its (:capabilities ...) is the limit for the whole program.
  (string-length (typed-cap-call :net/dial :string :string "127.0.0.1:9")))
                 ^
```

Code that is never called counts too. [How the list is made, and what it does not cover](docs/capability-list.md).

### Write a command

```clojure
(ns size (:command main))

(defn main [] :i64
  (let [args *command-line-args*
        text (if (empty? args) (slurp *in*) (slurp (first args)))]
    (if (= text "")
      (do (eprintln "nothing to read") 1)
      (do (println (string-length text) "bytes") 0))))
```

`(:command main)` makes the value of `main` the exit code. Standard input is always there. A file is not: the person who
runs the program allows it, by `amu run` and for the compiled program alike.

```console
$ echo hello | amu run size.kotoba
6 bytes
$ amu run size.kotoba -- notes.txt
program stopped: it asked to read notes.txt, which is not allowed. To allow it, start it with --allow-read notes.txt -- before its arguments
$ amu run size.kotoba --allow-read notes.txt -- notes.txt
8 bytes
```

[All names, limits and refusals](docs/small-tools.md), and [`wc` in 18 lines](seed/tests/small-tools/wc.kotoba).

Three tools to use or to change, about 40 to 55 lines each, also in the archive under `examples/tools` ([compared with C and Python](docs/benchmarks/kotoba-1073-tools-20261225/README.md)):

- [`tally`](examples/tools/tally.kotoba) counts lines, words and bytes of standard input or of several files.
- [`csvsum`](examples/tools/csvsum.kotoba) adds up one column of a CSV file: `amu run csvsum.kotoba --allow-read sales.csv -- amount sales.csv`.
- [`top`](examples/tools/top.kotoba) prints the most frequent words of a text.

## Performance

Measured with this version on an Apple M4 (macOS 26, Apple clang 17, rustc 1.98), medians of 24 rounds.
[All results, scripts and raw data](docs/benchmarks/preview4-20261226/README.md), slower cases included.

**Building** a project of 4 files (`refactor-suite`) and one of 2 files (`syntax-conv`):

| | `amu compile` | `clang -O2` | `rustc -O` | `clang -O0` | `rustc` without `-O` |
| --- | ---: | ---: | ---: | ---: | ---: |
| 4 files, first build | 116 ms | 221 ms | 265 ms | 86 ms | 118 ms |
| 2 files, first build | 77 ms | 126 ms | 289 ms | 58 ms | 97 ms |
| 4 files, one of them changed | 54 ms | | | 54 ms with `make` | 108 ms with `cargo` |
| 4 files, nothing changed | 5.5 ms | | | 5.8 ms with `make` | 108 ms with `cargo` |

`amu compile` always optimizes. Its first build is quicker than `clang -O2` and slower than `clang -O0`. One large
file is slower than with Clang: 1,024 functions that call each other take 215 ms, with `clang -O2` 75 ms. The last two rows
need the cache, which exists on macOS only.

**Running**, time and most memory used:

| | Kotoba | C (`clang -O2`) | Rust (`rustc -O`) |
| --- | ---: | ---: | ---: |
| `syntax-conv` | 2.9 ms, 1.6 MiB | 2.8 ms, 1.4 MiB | 3.0 ms, 1.6 MiB |
| `primecount` | 8.7 ms, 1.3 MiB | 7.7 ms, 1.3 MiB | 8.0 ms, 1.5 MiB |
| `binary_heap_10k` | 4.3 ms, 1.6 MiB | 3.9 ms, 1.5 MiB | 4.0 ms, 1.6 MiB |
| `sieve_10m`, a vector of 10 million numbers | 66.8 ms, 78 MiB | 57.3 ms, 78 MiB | 57.4 ms, 78 MiB |
| `refactor-suite` | 15.1 ms, 48 MiB | 6.3 ms, 1.8 MiB | 6.7 ms, 2.2 MiB |

19 small kernels modelled on Embench take 1.37 times as long as C at `-O2` on the M4 (from 1.01 to 1.96 times), and
1.70 times on an AMD Ryzen AI Max+ 395 with Linux (from 0.93 to 2.90 times).

Older measurements: [`compile-dev`, a mode that does not optimize, 21 December](docs/benchmarks/native-dev-20261221/) and
[real projects, 21 December](docs/benchmarks/real-projects-post-20261221/).

In an exploratory October 2026 Apple M4 measurement, translated Kotoba ports
ran in **0.80× the time of C** across 19 Embench workloads (one sample per
workload, audited algorithm substitutions). The corrected run with the same
algorithms gave [0.82× and 0.79×](bench/embench/reproduce-20261015/README.md) on two
Apple M4 machines. These are **not** measurements of the current preview release. [Read the October audit](https://kotoba-lang.org/blog/embench-c-parity-20261015/).

## Proofs and documentation

- [Lean proof of one optimisation rule, checked against the compiler source (`proofs/sir-i64-add/`)](proofs/sir-i64-add/), and [ten more Lean proofs, with what each one does and does not cover](proofs/)
- [Native product, compiler lineage, and CDCI details](docs/native-product-and-cdci.md) (moved verbatim from the previous README)
- [Native public entry and `compile-dev` contract](docs/native-public-entry.md)
- [Mac ARM64 first run (from checkout)](examples/foundation-starter/MACOS-ARM64.md) and [pinned Linux starter](examples/foundation-starter/README.md)
- [Compiler architecture & primary measurements (EN)](docs/compiler-architecture.md) / [日本語版 (JA)](docs/compiler-architecture.ja.md)
- [Selfhost priority and current contract](docs/selfhost-priority.md)
- [Native evidence](docs/evidence/native-cdci-20261023/) and [ADRs](docs/adr/)
- [How to help](CONTRIBUTING.md): from an empty machine to a pull request
- [Issues](https://github.com/kotoba-lang/amu/issues) · [Releases](https://github.com/kotoba-lang/amu/releases) · [Apache-2.0 License](LICENSE)
