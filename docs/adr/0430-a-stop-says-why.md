# ADR-0430: a program that stops says why

- Status: **accepted** (2026-12-25)
- Tracking: KOTOBA-1080 (parent KOTOBA-1066); amu#2014
- Follows: ADR 0005 (stops instead of wrong numbers), ADR 0429

## Context

`check` said ok and the program then ended with `signal 5` (macOS) or `KEXE_TRAP {:kind :signal :signal :SIGILL}` (Linux).
Nothing told which limit was reached. Deep recursion was a segmentation fault, on Linux after 5,130 calls, on macOS after
about 200,000.

## Decisions

1. **A stop has a number.** The number stands in the trap instruction itself, so a program that does not stop pays nothing:
   `brk #(256 + n)` on aarch64, `ud1` with the number in its operand on x86-64, an argument of the handler call in Wasm and
   JavaScript. `ud2`, `brk` below 256 and `udf #1` have no number. `udf #0`, a vector position in generated aarch64
   code, is number 1. A division signal on x86-64 is told apart by the divisor: 0 is a division by zero, another one is a
   quotient that does not fit.
2. **One table of sentences**: `io-stop-text`, `io-stop-op` and `io-stop-why` in `seed/02-io.kotoba`. A number from 64 names an
   operation and a reason: `n = 64 * reason + operation`. The library of 21-check stops with `(__r6-stop N)`. The
   macOS packager is a separate program and holds a copy; `fuzz/differential/stops.py` compares the two.
3. **One line on stderr**: `program stopped: <sentence>`, exit status 120. Linux keeps the `KEXE_TRAP` lines before it, so
   programs that read those lines still work. A stop without a sentence behaves as before.
4. **The end of the stack is a stop.** A fault within 64 KiB of the stack pointer is "recursion too deep". The handler
   runs on its own stack. In Wasm and JavaScript the engine notices it, and the repository's Worker host prints the sentence.
5. **64 MiB of stack** on Linux and macOS (it was 1 MiB and 8 MiB). Only used pages count as memory. When the hard limit of
   the process is lower, or the system cannot give so much, the program gets less, at least 1 MiB as before.
   `KEXE_STACK_BYTES` still sets it, and the public `run` hands it to the program.
6. **Small gaps closed instead of explained**: `document-contains` takes a set, `document-count` of nil is 0, `first`, `second`
   and `rest` take a set.
7. **Used-up fuel is a stop with a sentence**: `it used up its fuel of N steps; set KEXE_FUEL to a larger number for more`
   (Linux), and the option `fuel` in a browser. Linux programs and the Worker host know that fuel was the reason, because they
   count it. A macOS program has no fuel limit: it does not read `KEXE_FUEL`, so it cannot stop for this reason.
   A program with the kernel object format has no table of sentences; its stops keep the plain `ud2`.
8. **The number of a stop is part of the identity.** `definition-cids` writes such a stop as `(__r6-stop N)`, so every definition
   that had a CID still has one, and two stops with different sentences are different definitions. **The CID changes** for a
   definition that is a library function with a numbered stop, or that calls one, directly or through others: the EDN,
   document and byte search functions (`string-find-byte`). Other CIDs stay. `assert` had no identity before (`REFUSED:unbridged-source`) and has one now.
9. **Nested sets and maps are put in order from the inside out**, each collection once, with a table of its members. Before,
   each level did the work of the level below twice: 30 levels took minutes. The order itself is that of ADR 0429.
   Members are compared item by item up to the first difference, without a text of their own.
10. **The end of a pair list is number 1**: `first`, `rest`, `second`, `pair-first` and `pair-second` of a value that is no pair.
11. **On macOS a signal from outside ends the program at once**: a stop without a number sets the default action and sends the
    signal again.

12. **A permission that is missing is one more sentence, with an exit code of its own.** `it asked for :net/dial, which is not
    allowed`, exit status **126**; every other stop keeps 120. The program itself says it, with the names of `io-cap-name`, on
    Linux, macOS, Wasm and JavaScript, single file or project, with or without the compile cache. The number is 65536 + the
    number of the capability, so it can be mixed up with no other stop. `amu run` no longer guesses it from the signal, as it did
    on macOS. The report of `KEXE_STRUCTURED_REPORT` says `:exit 126` too. **This changes** the exit code from 120 (Linux) and
    from 132 or 133 (macOS). A browser page that does not grant a capability, or whose broker says no, gives the same.
    A page that grants `:io/read` and then gives no text (it aborts the read, or the answer is too long or not valid text) has
    refused nothing: `program stopped: the page gave no text for :io/read`, exit status 120 (number 14).

## Limits that remain

An endless recursion uses its 64 MiB before it stops. Where the system gives a program less, for example a container with 48 MB,
it kills the program and there is no sentence; `KEXE_STACK_BYTES` sets a smaller stack.

A document collection of 32 items is still a limit; now the program names it. Maps and sets have no such limit any more
(ADR 0431, numbers 16 and 17 are free again): one that uses up the memory of the program stops with "out of memory".
Stops of file, network and process operations have no sentence yet, for example a file that cannot be read, or an fs35 program
started without a folder.
`document-equal?` on two large documents that differ in their text needs memory that grows with the square of the length, as before.

## Checks

`fuzz/differential/stops.py`: programs with a known sentence on five systems, and with `--traps N` random programs whose sentence
must be the same everywhere. On v0.1.0-preview.2 51 of 167 answers were right.
`fuzz/differential/nested.py`: deep, wide and random documents with a time limit and an exact model of the order.
`scripts/seed/check-definition-identities.cljc`: no program of `examples/`, `seed/tests/` and the measured projects has fewer
identities than recorded. `scripts/seed/check-seed-manifests.cljc`: every list of sources in `seed/` compiles on its own; it
runs in CI and before pins are made.
Cost on x86-64 (best of 12 and of 5 runs, seconds, before and after): 42nd Fibonacci number 1.92 and 1.76, 60,000 x 4,000 deep calls
1.21 and 1.20, 400 million quotients 1.23 and 1.13, 600 million vector reads 0.43 and 0.41; a program is 12 to 16 KB larger.
