# Lean proofs

Some rules of the Amu compiler are proved with Lean 4. **For the rules in the first table, the compiler code and the Lean statement are written by one script from one file, and CI fails when they differ.** The four proofs in the second table are about models written by hand. Nothing here proves the compiler as a whole or the machine code it writes.

Check it from the root of the repository, with Python 3 (a second or less):

```sh
python3 proofs/generate_rules.py --check
```

It prints `RULES_IN_STEP` when the compiler and the proofs contain the same rules. To check the proofs themselves, install [Lean](https://lean-lang.org/) 4.21.0 and run `lean -DwarningAsError=true ConstantFolding.lean` in `proofs/constant-folding`, and `lean -DwarningAsError=true Fold.lean` in `proofs/sir-i64-add`. CI does all of this.

## Rules with one source

All values are 64-bit. "Stop" is what a program does when it divides by zero, or divides the smallest number by -1.

| Rule | In the compiler | Used for | Not covered |
|---|---|---|---|
| The sum of two constants is replaced by its value; results still needed, fuel and stops stay the same | `seed/30-lower.kotoba`, `lw-sfa-*` | every native target | the search for unused values, the loop that rewrites the program |
| `+ - *`, and, or, xor and shifts of two constants are replaced by their value. Shift counts use their low 6 bits | `seed/41-a64gen.kotoba`, `gn-fold` | macOS | finding the constants |
| `quot` of two constants is replaced by its value, but never when it must stop | `seed/41-a64gen.kotoba`, `gn-foldable`, `gn-fold` | macOS | finding the constants |
| The same operations without `quot` | `seed/70-x86_64-linux.kotoba`, `xg-bin-opt` | Linux x86-64 | finding the constants; that callers pass only integer operations |
| The six comparisons of two constants are replaced by 1 or 0 | `seed/41-a64gen.kotoba`, `t2-foldk` | macOS | finding the constants |
| `not` and `bit-not` of a constant are replaced by their value | `seed/41-a64gen.kotoba`, `t2-foldk` | macOS | finding the constant |
| `x+0 0+x x-0 x*1 1*x`, `quot x 1`, or and xor with 0, and with -1, and shifts by a multiple of 64 are replaced by `x` | `seed/41-a64gen.kotoba`, `t2-bin-identity` | macOS | finding the constant, replacing the uses of the result |
| The operands of `+ *`, and, or, xor may change places | `seed/41-a64gen.kotoba`, `t2-comm?` | macOS | the code that swaps them |
| A test finds the numbers 2, 4, 8 … 2^62 and their exponent | `seed/41-a64gen.kotoba`, `gn-tz`, `gn-pow2` | macOS | its other uses, such as division |
| `x + k` and `x - k` with a small `k` become one add or subtract instruction; a shift by a constant becomes one shift | `seed/41-a64gen.kotoba`, `gn-imm-kind`, `gn-bin-imm`, `t2-e-bin` | macOS | the bits of the instructions, the choice of registers |
| `x * 2^p` becomes a shift, `x * (2^p + 1)` becomes one add with a shifted operand | `seed/41-a64gen.kotoba`, `gn-imm-kind`, `gn-bin-imm`, `t2-e-bin` | macOS | the same |
| `y + x * 2^p` and `y + (x << k)` use one instruction with a shifted operand; the shift is right | `seed/41-a64gen.kotoba`, `t2-prod-kind`, `t2-e-fused` | macOS | that the product has no other use, the instruction that is written |

The first rule is in [`sir-i64-add`](sir-i64-add/), the others are in [`constant-folding`](constant-folding/). [`coverage.edn`](constant-folding/coverage.edn) has the same information for programs: each written rule with its code, its theorem, its tests and what is not covered.

Linux ARM64 has its own simple code writer (`seed/80-aarch64-linux.kotoba`). Of these rules it only uses the first.

## Models written by hand

Lean shows that these theorems hold. It does not show that a model matches the compiler.

| Proof | Proves | Compiler code | CI checks that they match |
|---|---|---|---|
| [`sir-a64-mov-imm`](sir-a64-mov-imm/) | On ARM64, the one to four instructions that load a 64-bit constant leave exactly that constant in the register. | [`gn-hw` to `gn-mov-imm`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L187-L207). | No. Whether the model matches the code is checked by reading only. |
| [`sir-x86-peephole`](sir-x86-peephole/) | On x86-64, the shorter bounds checks, the direct compare-and-branch and the shorter constant loads give the same answer as the long forms. | [`xg-mov-imm`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L437), [`xg-rt-vec-bounds`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L887), [`xg-emit-cmp-br`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L1506). Swapped operands, `not` before a branch and jump threading are not covered. | No. Whether the model matches the code is checked by reading only. |
| [`sir-fuel-vcache`](sir-fuel-vcache/) | One fuel check of n equals n checks of 1, counting fuel in a register equals counting it in memory, and a cached vector read equals an uncached one. | [`xg-emit-fuel`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L783), [`xg-fn-opt`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L835), [`xr-scratch`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/71-x86_64-runtime.kotoba#L22). The order of fuel updates and other effects is not covered. | No. Whether the model matches the code is checked by reading only. |
| [`sir-inline-copy`](sir-inline-copy/) | Renumbered variables of an inlined function do not collide with the caller's, moving a value from `rax` to `r10` keeps it, and copying four words at a time equals copying one at a time. | Limits used by [`xg-ra-init`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L558) and [`xg-code-run`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L1642). In-place vector update, conditional moves and direct register updates are not covered. | No. Whether the model matches the code is checked by reading only. |

Links to code point to commit `266233549`, where the models were compared with the code by reading. A later change to that code can make a model out of date.

## Removed

Six earlier proofs were removed in December 2026. `sir-i64-mul`, `sir-i64-sub`, `sir-shift-bitwise` and `sir-const-fold` were about rules written only for the proof; the rules above replace them. `sir-dce-cfg` and `sir-regalloc-liveness` described a dead-code remover and a register allocator that the compiler does not have. They are in the history of this repository.
