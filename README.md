# Amu

**Amu is the native compiler for Kotoba's Lisp machine in development.**
In Lisp, programs are data: Amu compiles canonical `.kotoba` forms directly to
native AArch64, x86-64, and Wasm code without a JVM, Node.js, or C compiler.

## Quick start (preview `v0.1.0-preview.1`, no 2.2 GB clone)

Preview binaries are built from commit
[`a4c3bed6b`](https://github.com/kotoba-lang/amu/commit/a4c3bed6b514118c4d36fe0cd93f20ee3281f035)
and distributed as **prerelease, SHA-256 only (unsigned)** with
[`provenance.json`](https://github.com/kotoba-lang/amu/releases/tag/v0.1.0-preview.1).

### Apple Silicon macOS (arm64, ~2.0 MB download)

```sh
curl -fsSLO https://github.com/kotoba-lang/amu/releases/download/v0.1.0-preview.1/amu-v0.1.0-preview.1-aarch64-macos.tar.gz
curl -fsSLO https://github.com/kotoba-lang/amu/releases/download/v0.1.0-preview.1/SHA256SUMS
grep aarch64-macos SHA256SUMS | shasum -a 256 -c -
tar -xzf amu-v0.1.0-preview.1-aarch64-macos.tar.gz
./amu-v0.1.0-preview.1-aarch64-macos/amu run ./amu-v0.1.0-preview.1-aarch64-macos/examples/hello.kotoba
```

Or install via Homebrew (macOS arm64 and Linux x86_64):

```sh
brew install kotoba-lang/kotoba/amu
```

(On Homebrew 6, run `brew tap kotoba-lang/kotoba && brew trust kotoba-lang/kotoba && brew install kotoba-lang/kotoba/amu`.)
The macOS binary is ad-hoc signed, not notarized by Apple; downloading via
`curl` or Homebrew avoids browser quarantine warnings.

### Linux x86_64 (static ELF64, ~1.7 MB download)

```sh
curl -fsSLO https://github.com/kotoba-lang/amu/releases/download/v0.1.0-preview.1/amu-v0.1.0-preview.1-x86_64-linux.tar.gz
curl -fsSLO https://github.com/kotoba-lang/amu/releases/download/v0.1.0-preview.1/SHA256SUMS
grep x86_64-linux SHA256SUMS | sha256sum -c -
tar -xzf amu-v0.1.0-preview.1-x86_64-linux.tar.gz
cd amu-v0.1.0-preview.1-x86_64-linux
KEXE_ALLOW=35,37,38,39 KEXE_CAP_RESOURCES_35="$PWD" KEXE_STACK_BYTES=8388608 ./amu compile "$PWD/examples/hello.kotoba" --output "$PWD/hello" --format static
chmod +x ./hello && KEXE_ALLOW=- KEXE_FUEL=1000000 KEXE_STRUCTURED_REPORT=1 ./hello
```

Expected output: `{:status :ok :result 42 :fuel {:initial 1000000 :remaining 1000000}}` (exit `0`). Running `./hello` without `KEXE_STRUCTURED_REPORT=1` exits with status `42`.

Windows and Linux ARM64 are not included in this preview. Independent
third-party release qualification is incomplete.

## Example

```clojure
(ns hello (:export [main]))

(defn main [] :i64
  (+ 40 2))
```

Save as `hello.kotoba`, then on Apple Silicon macOS:

```sh
amu check hello.kotoba
amu compile hello.kotoba -o hello
amu run hello.kotoba
./hello
```

`check` prints `ok`, and both runs print `42`. Change `(+ 40 2)` to `(+ 40 3)`,
recompile to a new output path, and run again to print `43`. The Mac host
accepts a single canonical `.kotoba` file up to 1 MiB (`.cljk` for `check`
only) with one exported `main [] :i64` and a 5-second `run` timeout.

## Performance (published benchmarks, including slower cases)

Measured on an Apple M4 unless the row names another machine, and on earlier snapshots
(not the `a4c3bed6b` preview commit). Reproduce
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

- [Formal verification of `sir-i64-add` constant folding (`proofs/sir-i64-add/`)](proofs/sir-i64-add/) and [all compiler proofs](proofs/)
- [Native product, compiler lineage, and CDCI details](docs/native-product-and-cdci.md) (moved verbatim from the previous README)
- [Native public entry and `compile-dev` contract](docs/native-public-entry.md)
- [Mac ARM64 first run (from checkout)](examples/foundation-starter/MACOS-ARM64.md) and [pinned Linux starter](examples/foundation-starter/README.md)
- [Compiler architecture & primary measurements (EN)](docs/compiler-architecture.md) / [日本語版 (JA)](docs/compiler-architecture.ja.md)
- [Selfhost priority and current contract](docs/selfhost-priority.md)
- [Native evidence](docs/evidence/native-cdci-20261023/) and [ADRs](docs/adr/)
- [How to help](CONTRIBUTING.md): from an empty machine to a pull request
- [Issues](https://github.com/kotoba-lang/amu/issues) · [Releases](https://github.com/kotoba-lang/amu/releases) · [Apache-2.0 License](LICENSE)
