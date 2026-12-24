# KOTOBA-1078 · Constant-folding rules: record of the checks

Taken on 25 December 2026 (Japan time) on a Linux x86-64 machine with Lean 4.21.0 and `qemu-aarch64-static`. The source is branch `com-junkawasaki/growth-1078-rules`, with `kotoba-preview-3` at `31097df3d` merged in. No image in the repository was replaced.

## The program did not change

The compiler built itself from the source before and after this change. In both cases the second and the third generation are identical.

| | SHA-256 (first 16) | Bytes |
|---|---|---|
| before | `1333666cd7bd9732` | 7,852,224 |
| after | `a4c385377e47f045` | 7,852,224 |

The two files differ in 17 bytes of `.debug_line`, which holds line numbers. All code and data are equal, so compile time and run time cannot change; they were not measured.

## Wrong rules are refused

[`refused.txt`](refused.txt) is the output of `python3 proofs/test_generate_rules.py --lean lean`: 71 of 71 as expected.

- 23 changes in compiler code, at least one in every generated block, and 20 wrong rules in `rules.json`: the check refuses each.
- 7 other changes, such as a removed mark, a changed number of an operation, a changed Lean definition: refused.
- The same 20 wrong rules written into the compiler and Lean together, which the check cannot see: Lean refuses each. Without a change, Lean accepts.

## Compilers with a wrong rule give wrong results

This shows that the tests reach the rules. [`broken.txt`](broken.txt) is the output of [`broken_compilers.py`](broken_compilers.py): 60 compilers with one wrong rule each, and one without a change. "T2 off" uses the older ARM64 code writer, which otherwise only gets the functions that stage T2 leaves to it.

@@RESULT@@

## Random programs

No difference was found between the results and an evaluator written in Python. Each program also ran with exactly the fuel it needs, and with one unit less, which must stop it.

| Code | Modes | Programs |
|---|---|---|
| Linux x86-64 | fold, general, vector, trap, diamond | @@X@@ |
| ARM64 as written for macOS, under qemu | the same five | @@A@@ |
| the same with T2 off | the same five | @@O@@ |

The ARM64 code was not run on a Mac. Only its integer and vector parts were run, with four small helpers in place of the macOS runtime (`fuzz/differential/a64box.py`).

An earlier test of this branch used `--target aarch64-linux`. That target has its own code writer and does not contain these rules, so that test said nothing about them. It is not counted here.
