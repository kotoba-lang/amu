# KOTOBA-1078 · Constant-folding rules: record of the checks

Taken on 25 December 2026 (Japan time) on a Linux x86-64 machine with Lean 4.21.0 and `qemu-aarch64-static`. The source is branch `com-junkawasaki/growth-1078-rules`, with `kotoba-preview-3` at `49da0f893` merged in. No image in the repository was replaced.

## The program did not change

The compiler built itself from the source before and after this change. In both cases the second and the third generation are identical.

| | SHA-256 (first 16) | Bytes |
|---|---|---|
| before | `08cf47f0e2794a1f` | 7,877,824 |
| after | `7f865f8e041d234b` | 7,877,824 |

The two files differ in 17 bytes of `.debug_line`, which holds line numbers. All code and data are equal, so compile time and run time cannot change; they were not measured.

## Wrong rules are refused

[`refused.txt`](refused.txt) is the output of `python3 proofs/test_generate_rules.py --lean lean`: 71 of 71 as expected.

- 23 changes in compiler code, at least one in every generated block, and 20 wrong rules in `rules.json`: the check refuses each.
- 7 other changes, such as a removed mark, a changed number of an operation, a changed Lean definition: refused.
- The same 20 wrong rules written into the compiler and Lean together, which the check cannot see: Lean refuses each. Without a change, Lean accepts.

## Compilers with a wrong rule give wrong results

This shows that the tests reach the rules. [`broken.txt`](broken.txt) is the output of [`broken_compilers.py`](broken_compilers.py): 60 compilers with one wrong rule each, and one without a change. "T2 off" uses the older ARM64 code writer, which otherwise only gets the functions that stage T2 leaves to it.

- 58 of the 60 give a wrong result, or refuse to compile, in at least one fixed case.
- 2 give no wrong result, because no program was found that reaches the changed code. `x - k` with a constant is turned into `x + (-k)` earlier, so the two arms for subtraction in `late-add-sub` are not used (one of them was changed here). The comparison "not equal" (`t2-cc-ne`) is only made from `not` of an equality; with two constants, that was always folded earlier in the programs tried.
- The compiler without a change passes.

In `broken.txt`, the names are the fixed cases that failed. `FAIL` is the wanted answer for a broken compiler.

## Random programs

No difference was found between the results and an evaluator written in Python. Each program also ran with exactly the fuel it needs, and with one unit less, which must stop it.

| Code | Modes | Programs |
|---|---|---|
| Linux x86-64 | fold, general, vector, trap, diamond | 1,000 |
| ARM64 as written for macOS, under qemu | the same five | 1,000 |
| the same with T2 off | the same five | 1,000 |

The fixed cases of `fuzz/differential/cases` passed too: all 25 on Linux x86-64, and 18 on ARM64. The other 7 use large maps and need the macOS runtime.

The ARM64 code was not run on a Mac. Only its integer and vector parts were run, with four small helpers in place of the macOS runtime (`fuzz/differential/a64box.py`).

An earlier test of this branch used `--target aarch64-linux`. That target has its own code writer and does not contain these rules, so that test said nothing about them. It is not counted here.
