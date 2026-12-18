import Std.Tactic.BVDecide

/-
KOTOBA-1045 (amu-s1): Lean 4 proof of the Amu AArch64 64-bit immediate materializer.

Model of `gn-mov-imm` and its helpers in `seed/41-a64gen.kotoba` (`gn-hw`, `gn-cnt`,
`gn-first-not`, `gn-movks`) and of the three wide moves encoded by `enc-movz`,
`enc-movn` and `enc-movk` in `seed/40-a64enc.kotoba`.

Proved, for every 64-bit constant `k` and every prior register value `x`:
* `movImm_correct`: running the emitted sequence leaves exactly `k` in the register;
* `movImm_length`: the sequence has one to four instructions;
* `movImm_fields`: every instruction has `imm16 < 65536` and `hw <= 3`, so the
  encoder `enc-movw` never returns its `-1` refusal for this sequence.

No proof holes and no custom axioms. `movImm_correct` closes each case with `bv_decide`,
so its trust base adds `Lean.ofReduceBool` (the LRAT certificate is checked by compiled code).
-/

namespace SirA64MovImm

/-- `gn-hw`: halfword `i` of `k` (`(k >>> 16 i) & 0xffff`). -/
def hw (k : BitVec 64) (i : Nat) : BitVec 64 := (k >>> (16 * i)) &&& 0xFFFF#64

/-- The three AArch64 wide moves, 64-bit form, with an imm16 and a halfword index. -/
inductive Insn where
  | movz (imm : BitVec 64) (h : Nat)
  | movn (imm : BitVec 64) (h : Nat)
  | movk (imm : BitVec 64) (h : Nat)
  deriving Repr

/-- Architectural effect on the destination register (Arm ARM C6.2: MOVZ, MOVN, MOVK). -/
def Insn.exec (x : BitVec 64) : Insn → BitVec 64
  | .movz imm h => imm <<< (16 * h)
  | .movn imm h => ~~~(imm <<< (16 * h))
  | .movk imm h => (x &&& ~~~(0xFFFF#64 <<< (16 * h))) ||| (imm <<< (16 * h))

def Insn.imm : Insn → BitVec 64
  | .movz imm _ | .movn imm _ | .movk imm _ => imm

def Insn.h : Insn → Nat
  | .movz _ h | .movn _ h | .movk _ h => h

def run (x : BitVec 64) (p : List Insn) : BitVec 64 := p.foldl Insn.exec x

/-- `gn-cnt`: number of halfwords `i..3` of `k` equal to `v`. `go` counts down the
`4 - i` halfwords left, which is the Kotoba `(> i 3)` stop. -/
def cnt (k v : BitVec 64) (i : Nat) : Nat := go i (4 - i)
where
  go (i : Nat) : Nat → Nat
    | 0 => 0
    | n + 1 => (if hw k i = v then 1 else 0) + go (i + 1) n

/-- `gn-first-not`: first halfword index `>= i` that differs from `v`, else 0. -/
def firstNot (k v : BitVec 64) (i : Nat) : Nat := go i (4 - i)
where
  go (i : Nat) : Nat → Nat
    | 0 => 0
    | n + 1 => if hw k i ≠ v then i else if i = 3 then 0 else go (i + 1) n

/-- `gn-movks`: a `movk` for every halfword `i..3` of `k` that differs from `v`. -/
def movks (k v : BitVec 64) (i : Nat) : List Insn := go i (4 - i)
where
  go (i : Nat) : Nat → List Insn
    | 0 => []
    | n + 1 => if hw k i = v then go (i + 1) n else .movk (hw k i) i :: go (i + 1) n

/-- The movn branch of `gn-mov-imm`, first halfword `i`. -/
def movnSeq (k : BitVec 64) (i : Nat) : List Insn :=
  .movn (hw k i ^^^ 0xFFFF#64) i :: movks k 0xFFFF#64 (i + 1)

/-- The movz branch of `gn-mov-imm`, first halfword `i`. -/
def movzSeq (k : BitVec 64) (i : Nat) : List Insn :=
  .movz (hw k i) i :: movks k 0#64 (i + 1)

/-- `gn-mov-imm`: movn + movk when more halfwords are `0xffff` than `0`, else movz + movk. -/
def movImm (k : BitVec 64) : List Insn :=
  if cnt k 0xFFFF#64 0 > cnt k 0#64 0 then movnSeq k (firstNot k 0xFFFF#64 0)
  else movzSeq k (firstNot k 0#64 0)

/-- Each halfword is zero, all ones, or neither. -/
theorem hw_cases (k : BitVec 64) (i : Nat) :
    hw k i = 0#64 ∨ hw k i = 0xFFFF#64 ∨ (hw k i ≠ 0#64 ∧ hw k i ≠ 0xFFFF#64) := by
  by_cases a : hw k i = 0#64
  · exact Or.inl a
  · by_cases b : hw k i = 0xFFFF#64
    · exact Or.inr (Or.inl b)
    · exact Or.inr (Or.inr ⟨a, b⟩)

theorem hw_lt (k : BitVec 64) (i : Nat) : (hw k i).toNat < 65536 := by
  unfold hw
  rw [BitVec.toNat_and]
  exact Nat.lt_of_le_of_lt Nat.and_le_right (by decide)

theorem run_nil (x : BitVec 64) : run x [] = x := rfl
theorem run_cons (x : BitVec 64) (i : Insn) (p : List Insn) : run x (i :: p) = run (i.exec x) p := rfl

/-- The 81 halfword classes: each case fixes the emitted list, then bit-blasting closes it. -/
theorem movImm_correct (k x : BitVec 64) : run x (movImm k) = k := by
  rcases hw_cases k 0 with a | a | ⟨a, a'⟩ <;>
  rcases hw_cases k 1 with b | b | ⟨b, b'⟩ <;>
  rcases hw_cases k 2 with c | c | ⟨c, c'⟩ <;>
  rcases hw_cases k 3 with d | d | ⟨d, d'⟩ <;>
  · simp [movImm, movnSeq, movzSeq, cnt, cnt.go, firstNot, firstNot.go, movks, movks.go, *] <;>
    simp only [run_cons, run_nil, Insn.exec] <;>
    simp only [hw] at * <;>
    bv_decide

theorem movImm_length (k : BitVec 64) : 1 ≤ (movImm k).length ∧ (movImm k).length ≤ 4 := by
  rcases hw_cases k 0 with a | a | ⟨a, a'⟩ <;>
  rcases hw_cases k 1 with b | b | ⟨b, b'⟩ <;>
  rcases hw_cases k 2 with c | c | ⟨c, c'⟩ <;>
  rcases hw_cases k 3 with d | d | ⟨d, d'⟩ <;>
  simp [movImm, movnSeq, movzSeq, cnt, cnt.go, firstNot, firstNot.go, movks, movks.go, *]

theorem movImm_fields (k : BitVec 64) :
    ∀ ins ∈ movImm k, ins.imm.toNat < 65536 ∧ ins.h ≤ 3 := by
  have x : (∀ i, (hw k i).toNat ^^^ 65535 < 65536) := by
    intro i
    exact Nat.xor_lt_two_pow (n := 16) (hw_lt k i) (by decide)
  rcases hw_cases k 0 with a | a | ⟨a, a'⟩ <;>
  rcases hw_cases k 1 with b | b | ⟨b, b'⟩ <;>
  rcases hw_cases k 2 with c | c | ⟨c, c'⟩ <;>
  rcases hw_cases k 3 with d | d | ⟨d, d'⟩ <;>
  simp [movImm, movnSeq, movzSeq, cnt, cnt.go, firstNot, firstNot.go, movks, movks.go, Insn.imm, Insn.h, hw_lt, x, *]

end SirA64MovImm
