# Text for the front page and for `/proofs/` on kotoba-lang.org (KOTOBA-1078)

Some of the compiler's rules are proved with Lean. For example, replacing `x * 8` by a shift gives the same result for every 64-bit number `x`. The Lean definitions of these rules are translated from the compiler code. The theorems are written by hand.

Most of these rules are used only for macOS. The rule for the sum of two constants is used for every target.

The compiler as a whole is not proved.

Check the proof with Lean 4.21.0, in the folder `proofs/constant-folding` of the Amu repository:

`lean -DwarningAsError=true ConstantFolding.lean`

Check that the compiler and the Lean definitions agree, in the main folder:

`python3 proofs/generate_rules.py --check`

[All rules, and what is not covered](https://github.com/kotoba-lang/amu/tree/main/proofs)
