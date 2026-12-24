# KOTOBA-1078 · Constant-folding rules: record of the checks

Taken on 25 December 2026 (Japan time) on a Linux x86-64 machine with Lean 4.21.0 and `qemu-aarch64-static`. The source is branch `com-junkawasaki/growth-1078-rules` at `08d45537d`, with `kotoba-preview-4` (`ded856913`) and `kotoba-preview-3` (`ce9bc4f08`) merged in. "Before" is the same merge without this branch. No image in the repository was replaced.

The comparison of the two compilers and the programs with T2 on were done again after `5f8a80d9e` (the repair of T2 in `kotoba-preview-4`) was merged.

## The program did not change

The compiler built itself from the source before and after this change. In both cases the first, second and third generation are identical.

| | SHA-256 (first 16) | Bytes |
|---|---|---|
| before | `888ec289f0f3ab53` | 8,011,832 |
| after | `62b013623e47a7c8` | 8,011,832 |

The two files differ in 19 bytes of `.debug_line`, which holds line numbers. All code and data are equal, so compile time and run time cannot change; they were not measured.

## Wrong rules are refused

[`refused.txt`](refused.txt) is the output of `python3 proofs/test_generate_rules.py --lean lean`: 96 of 96 as expected. Without Lean it makes 53 of these checks, in about 8 seconds.

- Without Lean, 53 changes are refused: in the compiler code (at least one in every generated block), in `rules.json`, in the marks, in the code next to a block, in the Lean files and in `coverage.edn`.
- With Lean, 42 more are refused. 20 are wrong rules that are written into the compiler and Lean together, so that the files still agree. 20 are mistakes in the generator itself, among them the four of the review of 25 December: the identity rule gives the other operand, `<=` becomes `<`, and the window does not test for a branch target or for the second operation. 2 are theorems made weaker.
- Without a change, Lean accepts both files.

## Compilers with a wrong rule give wrong results

This shows that the tests reach the rules. [`broken.txt`](broken.txt) is the output of [`broken_compilers.py`](broken_compilers.py): 74 compilers with one wrong rule each, and one without a change. "T2 off" uses the older ARM64 code writer, which otherwise only gets the functions that stage T2 leaves to it.

- 65 of the 74 give a wrong result, or refuse to compile, in at least one fixed case.
- 7 are changes in `compare-old-arm64` and `unary-old-arm64` with T2 on. They give no wrong result, because T2 then compiles all of these cases itself. The same 7 changes are found with T2 off.
- 2 give no wrong result, because no program was found that reaches the changed code. `x - k` with a constant is turned into `x + (-k)` earlier, so the two arms for subtraction in `late-add-sub` are not used (one of them was changed here). The comparison "not equal" is only made from `not` of an equality; with two constants, that was always folded earlier in the programs tried.
- The compiler without a change passes.

In `broken.txt`, the names are the fixed cases that failed. `FAIL` is the wanted answer for a broken compiler.

## Random programs

Results are compared with an evaluator written in Python. Each program also ran with exactly the fuel it needs, and with one unit less, which must stop it. Seeds 7000 to 7199 in each of the modes fold, general, vector, trap and diamond:

| Code | Programs | Wrong |
|---|---|---|
| Linux x86-64 | 1,000 | 0 |
| ARM64 as written for macOS, T2 off | 1,000 | 0 |
| ARM64 as written for macOS, T2 on, before the repair | 1,000 | 13 |
| ARM64 as written for macOS, T2 on, after the repair (seeds 0 to 499) | 2,500 | 0 |

The 13 wrong programs (12 diamond, 1 general) are **not** caused by this change: the compiler without it gives the same wrong results. The fault came into `kotoba-preview-4` with `b900530a5`: with 200 general and 200 diamond programs, `36f11e8be` gives no wrong result and `b900530a5` gives 13, and no other commit between them changes `seed/`. `5f8a80d9e` repairs it.

The fixed cases of `fuzz/differential/cases` passed: all 26 on Linux x86-64, and 19 on ARM64 (21 of 28 after the repair, which adds two). The other 7 use maps and need the macOS runtime.

The ARM64 code was not run on a Mac. Only its integer and vector parts were run, with four small helpers in place of the macOS runtime (`fuzz/differential/a64box.py`).

`--target aarch64-linux` has its own code writer and does not contain these rules, except the `+` rule. It was not tested here: its programs do not start under qemu.
