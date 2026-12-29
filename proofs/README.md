# Lean proofs

Some rules of the Amu compiler are proved with Lean 4. **For the rules in the first table, one script writes the compiler code and translates that code into the Lean definitions, and CI fails when they differ.** The theorems about these definitions are written by hand. The four proofs in the second table are about models written by hand. Nothing here proves the compiler as a whole or the machine code it writes.

Check it from the root of the repository, with Python 3 (a second or less):

```sh
python3 proofs/generate_rules.py --check
```

It prints `RULES_IN_STEP` when the compiler and the proofs contain the same rules. To check the proofs themselves, install [Lean](https://lean-lang.org/) 4.21.0 and run `lean -DwarningAsError=true ConstantFolding.lean` in `proofs/constant-folding`, and `lean -DwarningAsError=true Fold.lean` in `proofs/sir-i64-add`. CI does all of this.

## Rules with one source

All values are 64-bit. "Stop" is what a program does when it divides by zero, or divides the smallest number by -1.

| Rule | In the compiler | Used for | Not covered |
|---|---|---|---|
| The sum of two constants is replaced by its value; results still needed, fuel and stops stay the same | `seed/30-lower.kotoba`, `lw-sfa-*` | every target: macOS, Linux x86-64, Linux ARM64, `wasm32`, `wasm32-browser`, `wasm32-wasi`, `js-browser` | the search for unused values, the loop that rewrites the program |
| `+ - *`, and, or, xor and shifts of two constants are replaced by their value. Shift counts use their low 6 bits | `seed/41-a64gen.kotoba`, `gn-fold` | macOS | finding the constants |
| `quot` of two constants is replaced by its value, but never when it must stop | `seed/41-a64gen.kotoba`, `gn-foldable`, `gn-fold` | macOS | finding the constants |
| The same operations without `quot` | `seed/70-x86_64-linux.kotoba`, `xg-bin-opt` | Linux x86-64 | finding the constants; that callers pass only integer operations |
| Comparisons of two constants are replaced by 1 or 0 | `seed/41-a64gen.kotoba`, `t2-foldk`, `gn-cmp-fold` | macOS | finding the constants |
| `not` and `bit-not` of a constant are replaced by their value | `seed/41-a64gen.kotoba`, `t2-foldk`, `gn-op-un` | macOS | finding the constant |
| `x+0 0+x x-0 x*1 1*x`, `quot x 1`, or and xor with 0, and with -1, and shifts by a multiple of 64 are replaced by `x` | `seed/41-a64gen.kotoba`, `t2-bin-identity` | macOS | finding the constant, replacing the uses of the result |
| The operands of `+ *`, and, or, xor may change places | `seed/41-a64gen.kotoba`, `t2-comm?` | macOS | the code that swaps them; the older ARM64 writer has its own list (`gn-bin-emit`) |
| When the test for powers of two answers p, the number is 2^p, with p from 1 to 62 | `seed/41-a64gen.kotoba`, `gn-tz`, `gn-pow2` | macOS | that it finds every power of two (a missed one costs speed, not correctness); its other uses, such as division |
| `x + k` and `x - k` with a small `k` become one add or subtract instruction; a shift by a constant becomes one shift | `seed/41-a64gen.kotoba`, `gn-imm-kind`, `gn-bin-imm`, `t2-e-bin` | macOS | the bits of the instructions, the choice of registers |
| `x * 2^p` becomes a shift, `x * (2^p + 1)` becomes one add with a shifted operand | `seed/41-a64gen.kotoba`, `gn-imm-kind`, `gn-bin-imm`, `t2-e-bin` | macOS | the same |
| `y + x * 2^p` and `y + (x << k)` use one instruction with a shifted operand; the shift is right | `seed/41-a64gen.kotoba`, `t2-prod-kind`, `t2-e-fused` | macOS | that the product has no other use, the instruction that is written |

The first rule is in [`sir-i64-add`](sir-i64-add/), the others are in [`constant-folding`](constant-folding/). [`coverage.edn`](constant-folding/coverage.edn) has the same information for programs: each written rule with its code, its theorem, its tests and what is not covered.

Most of these rules are used only for macOS. Linux x86-64 uses the first rule and the folding of two constants. Linux ARM64 has its own simple code writer (`seed/80-aarch64-linux.kotoba`) and, like Wasm and JavaScript, uses only the first.

## Folding that is not proved

This code also replaces or simplifies operations on constants. It is written by hand, no theorem is about it, and only tests check it. The list names what we know.

| Code | What it does |
|---|---|
| `seed/41`, `sm-fold`, `sm-cc-true?` | folds operations and comparisons inside the state-machine loops |
| `seed/41`, `gn-call-sign`, `gn-call-range` | computes the sign-extension and the 32-bit range check of a constant |
| `seed/41`, `gn-op-brz`, `t2-u-constbrz?` | takes or removes a branch on a constant |
| `seed/41`, `gn-cmp-emit-i`, `t2-e-cmpflags` | compares with a small constant, also a negative one, in one instruction |
| `seed/41`, `t2-aff`, `t2-step-of` | finds constant factors and steps of loop indexes |
| `seed/41`, `t2-tr-node`, `t2-tr-eval` | decides a comparison with a constant when the path already tells the answer |
| `seed/41`, `t2-sel-identity` | `if` with a constant condition or equal results |
| `seed/41`, `t2-ra-val` | moves constants together: `x-k`, `(y+j)+k`, `(y+k)*m`, `(y+k)<<s`. The three equations are proved (`sub_as_add`, `add_together`, `scale_sum`); that the code follows them is not |
| `seed/41`, `t2-ra-not` and `t2-ra-brz` | turns `not` of a comparison into the opposite comparison, and a branch on `not x` into the opposite branch on `x` |
| `seed/41`, kinds 3 and 5 of `gn-imm-kind`, and the same arms of `t2-e-bin` | `and`, `or`, `xor` with a constant in one instruction; division by a constant |
| `seed/41`, unused operations (`t2-dce`, `t2-e-bin`) | removes an operation whose result is not used, but keeps a division that may stop |
| `seed/70`, `xg-bin-opt` below the block | one operand is constant: shift by a multiple of 64, small constants in the instruction, add or subtract 1, `and` with `0xffffffff` |

Operations on floating-point numbers are not covered. For macOS, `float_never_folded` proves that the rule for two constants leaves them alone.

## What you have to trust

- [`generate_rules.py`](generate_rules.py). It writes each rule once, as compiler code, and translates the finished code to Lean: so a mistake in the compiler code reaches the theorems. Of the wrong edits that were tried, every one that gives wrong programs is refused, by Lean or by the script ([record](../docs/evidence/constant-folding-rules-20261225/)). What stays an assumption is the table `OPERATORS` (that `bit-and` in Kotoba is `&&&` in Lean, and so on), and how the script completes a block that is only a part of a function (`FRAMES` and `l_rules`). `--check` compares the lines next to such a block, not the whole function.
- That `t2-src`, and the register field that `t2-e-bin` reads directly, give the operand `x`. The script only checks that the text is the expected one.
- What the program must compute, and what each ARM64 instruction does. Both are written by hand in the Lean files.
- Lean, and the compiler that compiles this code.

## Models written by hand

Lean shows that these theorems hold. It does not show that a model matches the compiler.

| Proof | Proves | Compiler code | CI checks that they match |
|---|---|---|---|
| [`sir-a64-mov-imm`](sir-a64-mov-imm/) | On ARM64, the one to four instructions that load a 64-bit constant leave exactly that constant in the register. It uses `bv_decide`, so it also trusts Lean's compiler (the axiom `Lean.ofReduceBool`). | [`gn-hw` to `gn-mov-imm`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L187-L207). | No. Whether the model matches the code is checked by reading only. |
| [`sir-x86-peephole`](sir-x86-peephole/) | On x86-64, the shorter bounds checks, the direct compare-and-branch and the shorter constant loads give the same answer as the long forms. | [`xg-mov-imm`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L437), [`xg-rt-vec-bounds`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L887), [`xg-emit-cmp-br`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L1506). Swapped operands, `not` before a branch and jump threading are not covered. | No. Whether the model matches the code is checked by reading only. |
| [`sir-fuel-vcache`](sir-fuel-vcache/) | One fuel check of n equals n checks of 1, counting fuel in a register equals counting it in memory, and a cached vector read equals an uncached one. | [`xg-emit-fuel`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L783), [`xg-fn-opt`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L835), [`xr-scratch`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/71-x86_64-runtime.kotoba#L22). The order of fuel updates and other effects is not covered. | No. Whether the model matches the code is checked by reading only. |
| [`sir-inline-copy`](sir-inline-copy/) | Renumbered variables of an inlined function do not collide with the caller's, moving a value from `rax` to `r10` keeps it, and copying four words at a time equals copying one at a time. | Limits used by [`xg-ra-init`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L558) and [`xg-code-run`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/70-x86_64-linux.kotoba#L1642). In-place vector update, conditional moves and direct register updates are not covered. | No. Whether the model matches the code is checked by reading only. |

Links to code point to commit `266233549`, where the models were compared with the code by reading. A later change to that code can make a model out of date.

## Removed

Six earlier proofs were removed in December 2026. `sir-i64-mul`, `sir-i64-sub`, `sir-shift-bitwise` and `sir-const-fold` were about rules written only for the proof; the rules above replace them. `sir-dce-cfg` and `sir-regalloc-liveness` described a dead-code remover and a register allocator that were written for the proof; they are not the ones in the compiler (`t2-dce`, `xg-ra-init`). They are in the history of this repository.
