# Why the table of the benchmark host has new hashes (KOTOBA-1080, 2026-12-25)

`seed/bench/registry-arm.kotoba` lists the size, the entry offsets and the SHA-256 of the machine code of the 19 Embench
programs. The benchmark host refuses every other code. v0.1.0-preview.3 changes the code that the compiler writes, so the
table has new values. The programs, the counts and the expected numbers are unchanged.

## How it was compared

All 19 programs (`bench/embench/reproduce-20261015/ports`) were compiled for `aarch64-macos` with `--no-crypto-hw`, once with
the compiler of `main` (v0.1.0-preview.2) and once with the compiler of this change, and the code of each program was compared
word by word (one word is 4 bytes). The output of the compiler of `main` equals the old table in every size, offset and hash.

## What differs

Number of words that differ:

| Program | Words before | Words now | A | B | C | D | E |
|---|---:|---:|---:|---:|---:|---:|---:|
| aha-mont64 | 1440 | 1440 | 13 | 2 | 0 | 0 | 4 |
| crc32 | 1160 | 1160 | 22 | 0 | 0 | 0 | 1 |
| depthconv | 5478 | 5478 | 23 | 0 | 0 | 0 | 10 |
| edn | 6312 | 6294 | 46 | 0 | 23 | 0 | 140 |
| huffbench | 5026 | 5026 | 21 | 0 | 1 | 0 | 1 |
| matmult-int | 3799 | 3800 | 9 | 2 | 0 | 0 | 2 |
| md5sum | 4043 | 4044 | 16 | 2 | 0 | 0 | 2 |
| nettle-aes | 14488 | 14488 | 86 | 2 | 6 | 0 | 18 |
| nettle-sha256 | 5270 | 5270 | 18 | 2 | 0 | 0 | 3 |
| nsichneu | 34357 | 34358 | 265 | 2 | 0 | 0 | 2 |
| picojpeg | 28376 | 28360 | 60 | 19 | 0 | 29 | 135 |
| qrduino | 17404 | 17404 | 66 | 2 | 0 | 0 | 5 |
| sglib-combined | 12352 | 12354 | 44 | 2 | 0 | 0 | 7 |
| slre | 9421 | 9421 | 25 | 0 | 0 | 0 | 0 |
| statemate | 56966 | 56967 | 126 | 2 | 0 | 0 | 2 |
| tarfind | 1685 | 1686 | 15 | 2 | 0 | 0 | 2 |
| ud | 3030 | 3030 | 16 | 2 | 0 | 0 | 3 |
| wikisort | 7037 | 7038 | 23 | 2 | 0 | 0 | 2 |
| xgboost | 16513 | 16513 | 15 | 2 | 0 | 0 | 3 |
| all | 234157 | 234131 | 909 | 45 | 30 | 29 | 342 |

- A: a stop instruction has a number now (`brk #258` and not `brk #0`), so that the message can say why the program stopped.
- B: the division MIN / -1 has a stop of its own, apart from the stop for division by zero.
- C: a vector position outside the vector ends in the stop for "position outside", no longer in the one for division by zero.
  Equal stops are shared, so `edn` is 72 bytes smaller.
- D: `floor-quot` in `picojpeg` keeps its plain copy. The compiler keeps the optimised copy of a function only if it is smaller
  (`t2-size-ok?` in `seed/41-a64gen.kotoba`), and the words of B make it larger. Both copies compute the same.
- E: consequences of A to D: the distance of a branch, the shifted address of a constant, filling words.

No word is left without one of these reasons.

## The run with the new table

The checks of the workflow (`stage-native-benchmark-corpus`, `check-native-benchmark-host --full-counts`) ran on an x86-64 Linux
machine. The Linux x86-64 compiler of this change made the arm64 host, and `qemu-aarch64` 8.2.2 ran it. All 19 programs ended
with the registered number of iterations, and the fuel of the program, the fuel of its check and the memory counters equal
`round-sa-m104-20261015/records/round/expected-accounting-mw.json` in all 19. No expected number was changed. All inputs that
the host has to refuse were refused.

Limits: this `qemu` has no `seccomp`, so the arm64 runs had `KEXE_SECCOMP=if-available`. Times under `qemu` say nothing about
speed and are not recorded. Whether the plain copy in D costs speed was not measured here. The run on a real arm64 machine is the
job `qualify-benchmark-arm-host` of the pull request.
