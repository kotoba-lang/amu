# KOTOBA-1078 · Constant-folding rules: one source for the compiler and the proof

[`rules.json`](rules.json) holds the rules. [`generate_rules.py`](../generate_rules.py) writes them as Kotoba code between `;; BEGIN GENERATED` and `;; END GENERATED` in the compiler. Then it translates this code, operator by operator, into the Lean definitions in [`ConstantFolding.lean`](ConstantFolding.lean). The theorems in that file are about these definitions. They cover every 64-bit value; nothing is tried out by example.

What the theorems compare with is written by hand, at the top of the Lean file: the meaning of each operation as whole numbers cut to 64 bits, when `quot` stops, and what each ARM64 instruction does.

| Theorem | Says |
|---|---|
| `fold_sound`, `x64Fold_sound` | the folded value is the value of the operation |
| `foldable_never_hides_a_stop` | an operation that stops is not folded |
| `float_never_folded` | an operation on floating-point numbers is not folded |
| `compareFold_sound`, `unaryFold_sound` | the same for comparisons, `not` and `bit-not` |
| `compareFoldOld_sound`, `unaryFoldOld_sound` | the same in the older ARM64 code writer (`gn-*`), which compiles the functions that the late stage (`t2-*`) leaves to it |
| `identity_sound` | the operand that is kept is the value of the operation, and the operation does not stop |
| `commutes_sound` | changing the places of the operands changes nothing |
| `pow2_sound`, `tz_steps_enough` | a positive answer `p` of `gn-pow2` means `k = 2^p`, with p from 1 to 62 |
| `immediate_sound`, `lateImmediate_sound`, `lateMultiply_sound` | the chosen instruction gives the value of the operation |
| `immediate_encodable`, `lateImmediate_encodable` | its constant fits the field of the instruction |
| `scaled_sound` | the shifted operand is the product |
| `sub_as_add`, `add_together`, `scale_sum` | the equations behind `t2-ra-val`. Its code is written by hand; these say nothing about it |

At the end of the file, `#check` repeats the full statement of each theorem. A theorem that is made weaker no longer matches it, and Lean refuses the file.

## Check it

```sh
python3 proofs/generate_rules.py --check                        # the compiler has the rules of rules.json, and Lean has the rules of the compiler
python3 proofs/test_generate_rules.py --lean lean               # wrong rules are refused
cd proofs/constant-folding && lean -DwarningAsError=true ConstantFolding.lean   # Lean 4.21.0
```

The second command makes one change at a time in a copy. It changes every generated block of the compiler, and it changes an operator, a constant or a side condition in `rules.json`; the check must refuse each. Then it writes each wrong rule into the compiler and Lean together, and also breaks the part of the generator that writes compiler code; Lean must refuse all of these. It also makes two theorems weaker. The [record](../../docs/evidence/constant-folding-rules-20261225/) also has results for compilers that were built with a wrong rule.

## Change a rule

Edit `rules.json`, run `python3 proofs/generate_rules.py`, and repair the proof if Lean refuses it. Never edit between the marks. [`coverage.edn`](coverage.edn) is written by the same script and lists, for each rule, the code, the theorem, the tests and what is not covered.

## What you have to trust

- Lean, and its three standard axioms `propext`, `Classical.choice` and `Quot.sound`. The file uses no others and no `sorry`.
- The translation from Kotoba to Lean: the table `OPERATORS` in the script (that `bit-and` in Kotoba is `&&&` in Lean, and so on), and how it completes a block that is only a part of a function (`FRAMES`, `l_rules`). The shape of a rule is written once, so it is not on this list.
- That `t2-src`, or the register field that the quick path reads, gives the operand `x`. The script only checks that the text is the expected one.
- The meaning of the operations and instructions that is written by hand.
- The compiler that compiles these lines.

## Not covered

- Finding out that an operand is a constant, and replacing the uses of a result.
- The bits of the instructions and the choice of registers.
- `and`, `or`, `xor` with a constant in one ARM64 instruction (kind 3), and division by a constant (kind 5). These are still written by hand and have no proof.
- All other folding that is written by hand. The [list](../README.md#folding-that-is-not-proved) names what we know.
- Floating point, except that it is never folded by `gn-fold`. Linux ARM64 output, which has its own code writer without these rules.

[Differential tests](../../fuzz/differential/) run whole programs against these parts. They can find errors there; they do not prove that there are none.
