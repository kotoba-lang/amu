# Text for the front page and for `/proofs/` on kotoba-lang.org (KOTOBA-1078)

Some of the compiler's rules are proved with Lean. For example: replacing `x * 8` by a shift, or `2 + 3` by `5`, gives the same result for every 64-bit number, and a division that must stop is never replaced by a number. The Lean definitions are translated from the compiler code, so they cannot drift apart unnoticed. The theorems are written by hand.

Most rules are for macOS. Linux x86-64 folds two constants; Linux ARM64 folds only their sum.

The compiler as a whole is not proved. Finding places for a rule and writing machine code are tested, not proved.

Check it in the Amu repository:

`python3 proofs/generate_rules.py --check`

[All rules, and what is not covered](https://github.com/kotoba-lang/amu/tree/main/proofs)
