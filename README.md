# Amu

**Amu is the native compiler for Kotoba's Lisp machine in development.**
In Lisp, programs are data: Amu compiles canonical `.kotoba` forms directly to
native AArch64, x86-64, and Wasm code without a JVM, Node.js, or C compiler.

## Quick start (preview `v0.1.0-preview.3`, no 2.2 GB clone)

Preview binaries are distributed as **prerelease, SHA-256 only (unsigned)** with
commit mapping and checksums in
[`provenance.json`](https://github.com/kotoba-lang/amu/releases/tag/v0.1.0-preview.3).

### Homebrew (macOS arm64 and Linux x86_64)

```sh
brew install kotoba-lang/kotoba/amu
```

(On Homebrew 6, run `brew tap kotoba-lang/kotoba && brew trust kotoba-lang/kotoba && brew install kotoba-lang/kotoba/amu`.)
Nothing to install: [run it in your browser](https://kotoba-lang.org/play/#code=KG5zIGhlbGxvICg6ZXhwb3J0IFttYWluXSkpCgooZGVmbiBtYWluIFtdIDppNjQKICAoKyA0MCAyKSkK).

### Apple Silicon macOS (arm64, ~2.0 MB download)

```sh
curl -fsSLO https://github.com/kotoba-lang/amu/releases/download/v0.1.0-preview.3/amu-v0.1.0-preview.3-aarch64-macos.tar.gz
curl -fsSLO https://github.com/kotoba-lang/amu/releases/download/v0.1.0-preview.3/SHA256SUMS
grep aarch64-macos SHA256SUMS | shasum -a 256 -c -
tar -xzf amu-v0.1.0-preview.3-aarch64-macos.tar.gz
./amu-v0.1.0-preview.3-aarch64-macos/amu run ./amu-v0.1.0-preview.3-aarch64-macos/examples/hello.kotoba
```

### Linux x86_64 (static ELF64, ~1.8 MB download)

```sh
curl -fsSLO https://github.com/kotoba-lang/amu/releases/download/v0.1.0-preview.3/amu-v0.1.0-preview.3-x86_64-linux.tar.gz
curl -fsSLO https://github.com/kotoba-lang/amu/releases/download/v0.1.0-preview.3/SHA256SUMS
grep x86_64-linux SHA256SUMS | sha256sum -c -
tar -xzf amu-v0.1.0-preview.3-x86_64-linux.tar.gz
./amu-v0.1.0-preview.3-x86_64-linux/amu run ./amu-v0.1.0-preview.3-x86_64-linux/examples/hello.kotoba
```

Expected output on both platforms: `42` (exit `0`). No environment variables are required.
The macOS binary is ad-hoc signed, not notarized by Apple; downloading via
`curl` or Homebrew avoids browser quarantine warnings.

Windows and Linux ARM64 are not included in this preview. The command of
`v0.1.0-preview.3` builds programs for the system it runs on; Wasm and Linux
programs with `--target` come with [the next preview](#compile-for-another-system-from-the-next-preview). Independent third-party release
qualification is incomplete.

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
The preview CLI accepts a single canonical `.kotoba` file up to 1 MiB (`.cljk`
for `check` only) with one exported `main [] :i64` and a 5-second `run`
timeout. Compiled programs receive only stdout, stderr, and argv by default
(no file, process, or network access).

Known problems in `v0.1.0-preview.3` (see [`CHANGELOG.md`](CHANGELOG.md)):
on macOS, `conj` in a loop copies the vector or list each time, and above
about 16,000 elements the program runs out of memory (Linux does not have this
problem; [`#2010`](https://github.com/kotoba-lang/amu/issues/2010)).
`vector-assoc` copies the whole vector each time; `vector-assoc!` changes a
vector of integers in place, so pass its result on and do not use the old
vector again — the compiler does not check this rule yet, and breaking it can
give different results on macOS and Linux ([`#2011`](https://github.com/kotoba-lang/amu/issues/2011)).

### Compile for another system (from the next preview)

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

### Write a command (from the next preview)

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

Three tools to use or to change, about 40 to 55 lines each ([compared with C and Python](docs/benchmarks/kotoba-1073-tools-20261225/README.md)):

- [`tally`](examples/tools/tally.kotoba) counts lines, words and bytes of standard input or of several files.
- [`csvsum`](examples/tools/csvsum.kotoba) adds up one column of a CSV file: `amu run csvsum.kotoba --allow-read sales.csv -- amount sales.csv`.
- [`top`](examples/tools/top.kotoba) prints the most frequent words of a text.

## Performance (published benchmarks, including slower cases)

Measured on an Apple M4 unless the row names another machine, and on earlier snapshots
(not the `v0.1.0-preview.3` commit). Reproduce
from the linked directories with raw data and SHA-256 sums:

| Condition (median) | Amu | Apple Clang 17 | rustc 1.95 | Source |
| --- | ---: | ---: | ---: | --- |
| `compile-dev`, 1 file, 128 helpers, clean | 35.41 ms | 52.67 ms | 78.86 ms | [`docs/benchmarks/native-dev-20261221`](docs/benchmarks/native-dev-20261221/) |
| `compile-dev`, 1 file, 1,024 helpers, clean (24 trials, small arithmetic) | 59.26 ms | 71.11 ms | 151.66 ms | same |
| `compile-dev`, 1 file, 4,096 helpers, clean | 142.70 ms | 156.62 ms | 463.73 ms | same |
| Optimized build, 4 modules (`refactor-suite`, Clang `-O2`) | 109.74 ms | 213.03 ms | 217.57 ms | [`docs/benchmarks/real-projects-post-20261221`](docs/benchmarks/real-projects-post-20261221/) |
| **Slower:** unoptimized 2 modules (`syntax-conv`, Clang `-O0`) | 109.98 ms | 65.30 ms | 97.90 ms | same |
| **Slower:** unchanged rebuild (`KPC1` warm hit) | 22–52 ms | < 0.1 ms (`make`/split C) | 8–18 ms (Cargo inc) | same |
| **Slower:** runtime (`refactor-suite`, vs C `-O2`) | 20.50× (996.5 MB RSS) | 1× | — | same |
| **Slower:** runtime of 19 small kernels modelled on Embench (vs C `-O2`, 2026-12-18 lineage; Apple M1 Max and x86_64) | 1.294368× (Apple M1 Max), 1.659629× (x86_64) | 1× | — | [`20261218-kotoba1045-r2`](bench/embench/receipts/20261218-kotoba1045-r2-x86opt-embench.md) |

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
