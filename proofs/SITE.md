# Text for the front page and for `/proofs/` on kotoba-lang.org (KOTOBA-1078)

Some of the compiler's rules are proved with Lean. For example: replacing `x * 8` by a shift, or `2 + 3` by `5`, gives the same result for every 64-bit number, and a division that must stop is never removed. The compiler code of these rules and the statements in the proof are written from one file, so they cannot drift apart unnoticed.

The compiler as a whole is not proved. How it finds the places to use a rule, and the machine code it writes, are tested, not proved.

Check that compiler and proof contain the same rules, in a copy of the Amu repository:

`python3 proofs/generate_rules.py --check`

[All rules, and what is not covered](https://github.com/kotoba-lang/amu/tree/main/proofs)
