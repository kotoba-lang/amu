# KOTOBA-1045 (amu-s1) · Lean 4 proof of the Amu AArch64 64-bit immediate materializer

- **Proves:** On ARM64, the one to four instructions that load a 64-bit constant leave exactly that constant in the register.
- **Compiler code:** [`gn-hw` to `gn-mov-imm`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/seed/41-a64gen.kotoba#L187-L207).
- **CI checks that they match:** No. Whether the model matches the code is checked by reading only.

## Scope

[`SirA64MovImm.lean`](SirA64MovImm.lean) models `gn-mov-imm` and its helpers `gn-hw`, `gn-cnt`,
`gn-first-not` and `gn-movks` (`seed/41-a64gen.kotoba`), and the effect of the three wide moves
encoded by `enc-movz`, `enc-movn` and `enc-movk` (`seed/40-a64enc.kotoba`), over `BitVec 64` in
Lean 4 (`v4.21.0`).

For every 64-bit constant `k` and every previous register value `x`:

- `movImm_correct`: running the emitted sequence leaves exactly `k` in the destination register,
  on both branches (movz + movk, and movn + movk when more halfwords are `0xffff` than `0`);
- `movImm_length`: the sequence has one to four instructions;
- `movImm_fields`: every instruction has `imm16 < 65536` and `hw <= 3`, so `enc-movw` never
  returns its `-1` refusal for a sequence this generator emits.

The proof splits each of the four halfwords into three classes (`0`, `0xffff`, other), which fixes
the emitted list in each of the 81 cases, and closes each case with `bv_decide`.

## Trust base

No proof holes and no custom axioms. `movImm_correct` uses `bv_decide`, so `#print axioms` lists
`Lean.ofReduceBool` next to `propext`, `Classical.choice` and `Quot.sound`: the SAT solver's LRAT
certificate is checked by compiled code. `movImm_length` and `movImm_fields` use only `propext` and
`Quot.sound`. The other five packages do not use `bv_decide`.

## Boundaries

The model mirrors the Kotoba source by reading; it is not extracted from it, and no test ties the
two together mechanically. The Kotoba `gn-cnt`, `gn-first-not` and `gn-movks` recurse on `i` and stop
at `(> i 3)`; the model counts down the `4 - i` halfwords left, which stops at the same index.

## Reproduce

```sh
cd proofs/sir-a64-mov-imm
lake build
lean -DwarningAsError=true SirA64MovImm.lean
```
