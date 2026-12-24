# Amu native product, compiler lineage, and CDCI

This document preserves the detailed product, compiler-lineage, native-use,
and native-CDCI documentation moved verbatim from `README.md` when adding the
short preview quickstart.

## Formal verification of one optimization

**Why does an overflow test return 42?** In [this tiny Kotoba program](../proofs/sir-i64-add/witness.kotoba),
`42` means both additions passed. Adding one to the largest signed 64-bit
integer must wrap to the smallest, and adding one to `-1` must give zero.

With [Elan](https://github.com/leanprover/elan) installed, check the
[Lean model for this constant-folding rule](../proofs/sir-i64-add/#reproduce)
from the repository root.

```sh
cd proofs/sir-i64-add
lean -DwarningAsError=true Fold.lean
```

This proves one modeled SIR rewrite within a single block. In a separate
[Linux x86-64 self-build](evidence/sir-i64-add-selfbuild-20261213/qualification.json),
the checker verified all 338 accepted applications of that rule. The proof
does not extend to machine-code generation. Star Amu to follow the
[growing set of compiler proofs](../proofs/).

## From Spec to Silicon, Preserve the Meaning.

**Amu's correctness goal is to preserve the behavior specified by Kotoba.**
The [Kotoba language semantics](https://github.com/kotoba-lang/kotoba-lang/blob/main/docs/lang/semantics-ssot.md)
sets the direction for executable rewrite rules and graph reduction over
checked S-forms. Amu aims to verify its lowering, optimization, and code
generation against the specified observations for each supported profile,
including values, traps, fuel, and ordered effects where applicable.
Connecting each model to the transformations Amu actually emits remains a
separate verification step.

In an exploratory Apple M4 measurement, translated Kotoba ports ran in
**0.80× the time of C** across 19 Embench workloads. This was one sample per
workload using a particular compiler snapshot with audited algorithm
substitutions. It is not a result for the current released compiler, an
official Embench score, or a universal speed ranking. [Read the measurements,
method and audit](https://kotoba-lang.org/blog/embench-c-parity-20261015/).

Amu checks canonical Kotoba and compiles it through the adopted compiler
lineage. `bin/amu` is an Amu-built, self-rebuilt native **macOS ARM64**
executable. `bin/kotoba` and `bin/kotoba-compiler` name that same Mach-O.
It has no dylib dependency. On Linux x86_64 the public entry is
`bin/x86_64-linux/amu`. Each public entry compiles for its own host when
`--target` is omitted (ADR 0396). The engine-neutral Linux compiler
`bin/amu-linux-x86_64` requires an explicit target.

The complete product is `seed/FULL-MANIFEST`: all 18 adopted core modules
in a 61-module compiler (`sourceModuleCount: 61` in `native-product.json` and
`docs/qualification/qualifier-native-20261108.json`) with definition identity,
native Linux emitters, browser Wasm/JS ESM, bounded Kototama i64
AOT/receipts/cache, native CDCI/FS2 and the AIUEOS image/EFI route.
The frontend, lowering, optimization and AArch64 backend measured by the
19-workload Embench corpus remain in this lineage. This migration publishes
correctness evidence; it publishes no new performance score.

`compile-kototama` compiles the closed `kototama.pure-i64-aot/v1` profile
from canonical DAG-CBOR into metered scalar native code using that same
core. It has empty guest authority, no heap and a static stack bound.
See [the profile, command and native gate](kototama-i64-aot.md).
The explicit `kototama.pure-i64-receipt/v2` profile also accepts fuel0 and
returns typed failure/spent/remaining receipts with the same closed language
and empty authority. See [its ABI and native qualification](kototama-i64-receipt.md).

## Native compiler use (from a repository checkout)

On an Apple Silicon Mac, use the native CLI directly:

```sh
printf '(ns hello (:export [main]))\n(defn main [] :i64 42)\n' > hello.kotoba
bin/amu check hello.kotoba
bin/amu compile hello.kotoba
bin/amu run hello.kotoba
bin/amu run ./hello
```

`check` prints `ok`. `compile` creates the signed native executable `hello`;
use `-o PATH` or `--output PATH` to choose a new output. Both `run` commands
print `42` and exit zero. Change the source to `43` and run it again.
No FD3, target, source lock, extraction, packaging or signing command is
needed. Existing output files are preserved. Unicode and space-containing
paths work. See the [Mac ARM64 first run](../examples/foundation-starter/MACOS-ARM64.md).

This public Mac host chooses its native target and accepts a single canonical
Kotoba source (up to 1 MiB), with one exported `main [] :i64` for compile/run.
Native programs include their source. `run PROGRAM` recompiles that source,
checks the complete generated image and runs the regenerated private image.
Guest filesystem/process capabilities are denied; `run` closes inherited
descriptors >=3 and limits child execution to5 seconds. Arguments follow `--`. Full Mac runtime and independent-user release
qualification remain separate.

The full bootstrap compiler remains available at
`seed/bootstrap/aarch64-macos/amu-full-root.macho` for explicit-target,
FD3-scoped development commands and exact KSL1 project locks. Its omitted
target still refuses `E2`; the public Mac host default does not change that
engine-neutral compiler contract. Unsupported public flags refuse instead
of silently dropping source paths or locks.

Linux x86_64 users use `bin/x86_64-linux/amu` (omitted `--target` =
`x86_64-linux`), or `bin/amu-linux-x86_64` with an explicit target, and the
[pinned Linux starter](../examples/foundation-starter/README.md), whose immutable
snapshot retains its original Linux entry. No Node/NBB/KBB, JVM, C compiler,
Linux VM or emulator is used by the Mac CLI.

See [native product and controller scope](native-public-entry.md),
[the product identity](../native-product.json), and
[the compiler-core decision](adr/0370-embench-measured-compiler-core.md).

## Native CDCI

The native controller executes exactly two mandatory roles: Amu selfhost
and Kotoba native. The Amu role reproduces the pinned complete core;
the Kotoba role checks every one of the fixed 24 native cases, including
actual result, process exit and remaining fuel. The controller and gate
are Kotoba source, built into loaderless x86_64 ELF by the same compiler.
Input/image substitution and malformed manifests fail closed.

GitHub Actions and Python perform build/test staging, process observation
and artifact transport. The native controller owns its ordered gate
verdict and receipt; it invokes no shell or hosted interpreter. Controller
artifact qualification, workflow completion and service deployment are
recorded separately in the evidence scope.

The earlier `fleet-ci-gates` / `kotoba-authoring` names, C-loader pins and
CLJK/KBB-first conditions are retired. Old launchers and dependency
manifests are preserved as complete, hashed, non-executable historical
[text](retired/legacy-public-entry-20261023/index.json). They are not
fallbacks or current execution instructions. Historical source and corpus
files remain available for complete native ports.

## Architecture and evidence

Kototama defines the computation and authority contract; Amu is its
compiler, and AiueOS is a separate host/OS implementation. Static hosting,
browser execution, native runtime qualification and live services retain
their own boundaries.

- [Compiler architecture & primary measurements (EN)](compiler-architecture.md) / [日本語版 (JA)](compiler-architecture.ja.md)
- [Selfhost priority and current contract](selfhost-priority.md)
- [Native evidence](evidence/native-cdci-20261023/)
- [Previous workflow retirement](native-cdci-retirement.md)
- [Compiler decisions](adr/)

The complete former README is retained with its digest in the historical
text archive. Its hosted-route claims do not qualify the native product.

The native-only entry refuses `--format platform-linked` with E2. The
optional provider backend source and corpus are retained, but libc/dynamic-
loader execution is excluded from mandatory native CDCI. The static
launcher, complete core, all24 native cases and hardening remain required.
