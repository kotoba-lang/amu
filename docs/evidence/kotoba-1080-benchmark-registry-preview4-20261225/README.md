# Why the table of the benchmark host has new hashes in v0.1.0-preview.4 (KOTOBA-1080, 2026-12-25)

`seed/bench/registry-arm.kotoba` lists the size, the entry offsets and the SHA-256 of the machine code of the 19 Embench
programs. The benchmark host refuses every other code. v0.1.0-preview.4 writes different code for 15 of the 19 programs, so
the table has new values. The programs, the counts and the expected numbers are unchanged. The table for preview.3 is explained
in [`kotoba-1080-benchmark-registry-20261225`](../kotoba-1080-benchmark-registry-20261225/README.md).

## How it was compared

All 19 programs (`bench/embench/reproduce-20261015/ports`) were compiled for `aarch64-macos` with `--no-crypto-hw`, with the
compiler of v0.1.0-preview.3 (`810b4e8f3`) and with the compiler of this change. The code of each program was compared word by
word (one word is 4 bytes).

## What differs

| Program | Words before | Words now | Words added, removed or changed | Only the distance of a branch or address |
|---|---:|---:|---:|---:|
| aha-mont64 | 1440 | 1440 | 7 | 0 |
| crc32 | 1160 | 1160 | 0 | 0 |
| depthconv | 5478 | 5478 | 0 | 0 |
| edn | 6294 | 6294 | 0 | 0 |
| huffbench | 5026 | 5026 | 0 | 0 |
| matmult-int | 3800 | 3800 | 7 | 0 |
| md5sum | 4044 | 4044 | 7 | 0 |
| nettle-aes | 14488 | 14488 | 7 | 0 |
| nettle-sha256 | 5270 | 5270 | 7 | 0 |
| nsichneu | 34358 | 34358 | 7 | 0 |
| picojpeg | 28360 | 28392 | 97 | 64 |
| qrduino | 17404 | 17490 | 137 | 92 |
| sglib-combined | 12354 | 12354 | 7 | 0 |
| slre | 9421 | 9949 | 605 | 427 |
| statemate | 56967 | 56967 | 7 | 0 |
| tarfind | 1686 | 1686 | 7 | 0 |
| ud | 3030 | 3030 | 7 | 0 |
| wikisort | 7038 | 7038 | 7 | 0 |
| xgboost | 16513 | 16587 | 128 | 32 |
| all | 234131 | 234851 | 1044 | 615 |

`crc32`, `depthconv`, `edn` and `huffbench` are the same, byte for byte.

- **Division.** The check for MIN / -1 stood in the middle of the code. Now a rare jump leads to it at the end of the function.
  This is the whole difference (7 words) in the eleven programs with 7 changed words.
- **`floor-quot` in `picojpeg`.** The compiler keeps the optimised copy of a function only if it is smaller than the plain one.
  In preview.3 the check for MIN / -1 made it too large, so the plain copy stayed alone. With the check at the end, the
  optimised copy is back. The other differences in `picojpeg` are divisions, and distances that changed because of both.
- **Text (`KOTOBA-1096`).** `slre`, `qrduino` and `xgboost` read text with `string-code-point-at`. The code that reads a
  character without a call now also takes a text that the program has built, and not only one that is written in the source.
  This needs more words, and the compiler chooses other registers in the functions around it.

The new treatment of vectors (`KOTOBA-1084`, `KOTOBA-1085`) changes none of the 19: a compiler from before that change
(`1289f6f0d`) gives the same code for all of them.

## The run with the new table

`stage-native-benchmark-corpus` and `check-native-benchmark-host --full-counts` ran on an x86-64 Linux machine. The Linux
x86-64 compiler with the vectors of this version made the arm64 host, and `qemu-aarch64` 8.2.2 ran it. All 19 programs ended with
the registered number of iterations, and fuel and memory counters equal the reference in all 19. No expected number was changed.

Limits: this `qemu` has no `seccomp`, so the arm64 runs had `KEXE_SECCOMP=if-available`. Times under `qemu` say nothing about
speed and are not recorded. The run on a real arm64 machine is the job `qualify-benchmark-arm-host` of the pull request.
