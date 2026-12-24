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

## Limits that remain

A map of 31 entries, a set of 32 items and a document collection of 32 items are still limits; now the program names them.
Stops of file, network and process operations have no sentence yet; a refused permission has its own (KOTOBA-1073).

## Checks

`fuzz/differential/stops.py`: 42 programs on five systems. On v0.1.0-preview.2 51 of 167 answers were right.
Cost on x86-64 (best of 12 and of 5 runs, seconds, before and after): 42nd Fibonacci number 1.92 and 1.76, 60,000 x 4,000 deep calls
1.21 and 1.20, 400 million quotients 1.23 and 1.13, 600 million vector reads 0.43 and 0.41; a program is 12 to 16 KB larger.
