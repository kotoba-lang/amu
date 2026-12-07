# Amu T2 wrapping i64 factor experiment

Orca item 676 pins the initial compiler to `04777a0dd0ff2bdcb9dc95006695b7b1f6670949`.
The prototype uses the low-level native compiler’s standalone unity command.

With `probe.kotoba` in the granted scratch directory, run from the repository root.

```sh
seed/bootstrap/aarch64-macos/amu-full-root.macho compile /probe.kotoba \
  --target aarch64-macos --output probe.kseed --t2-factor 3<"$scratch"
```

An optional `--source-lock LOCK --source-lock-sha256 DIGEST` precedes `--t2-factor`.
The opt-in requires an explicit Mac target and a file output. Project builds
and other targets retain their existing compiler routes.

T2 recognizes adjacent live `MUL`, `MUL`, and `ADD` SSA values in one block.
The two products must each have exactly one resolved use. All three leaves
must be checked i64 entry parameters and precede both products. The rule
keeps the root ID, uses the later product slot for `b+c`, and lets ordinary
DCE remove the earlier product after recounting uses. Since `ADD` and `MUL`
keep the low 64 bits and use non-flag-setting encodings, distributivity holds
in `Z/(2^64)`. The three adjacent nodes contain no effect, trap, or fuel
charge, and the rule does not reevaluate any operand. The existing T2 size and
register checks still decide whether the generated body is kept.

The native observer `scripts/seed/check-macos-t2-factor.py` takes a pinned
baseline, a selfhost-rebuilt candidate, the native packager, and a fresh
output directory. It compares three arms for correctness and default output
bytes. The positive test uses the function value of the exported kernel
across 729 edge triples and one million xorshift64 triples. The observer
checks that the generated function address reaches the extracted kernel.
It also checks a shared-use product, a distinct factor, a phi, quotient
and trap cases, floating-point arithmetic, a vector write, stale locks, and
flag refusal on other targets. For the compiler mutation, build a separate
candidate with the new `q` opcode changed from `BOP-ADD` to `BOP-SUB`, and pass
that candidate as `--mutant`. The unchanged fixture must exit 1.

`--pairs 20` records alternating ABBA/BAAB blocks on a quiet Apple Silicon
host. Use the same selfhost-built compiler, source lock, seed, target, and
packager in both arms. Observe build processes, CPU idle, and thermal state
before timing and after each block. Each compile has a fresh output. Repeated
guest runs use the already packaged executable and report end-to-end wall
time per input. The observer captures the native kernel words, raw code plus
pool, Mach-O text segment, compile wall time, peak RSS, and paired ratios.
The paired protocol includes the synthetic kernel and the `crc32` and
`matmult-int` Embench-derived controls with standalone test entries. This
experiment uses no Embench scoring protocol. Fresh-output compiles use a
warmed filesystem. OS cold-cache and unchanged incremental builds are
listed as skips.

The existing emitter can use `MUL + MADD` for the unfactored expression, so
the SSA reduction alone predicts no instruction-count saving. Code selection,
measured cost, and any adoption decision are recorded separately in the item’s
OSDK experiment evidence.
