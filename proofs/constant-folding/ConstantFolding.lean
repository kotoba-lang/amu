import Init.Data.BitVec.Lemmas

/-! The constant-folding rules of the compiler (KOTOBA-1078).

The definitions between the GENERATED marks are a translation of the compiler code they are named after, made by
`generate_rules.py`. Everything else in this file is written by hand: first what the program must compute, then the
theorems. -/

namespace ConstantFolding

abbrev Word := BitVec 64

inductive Side where
  | x
  | y
  deriving DecidableEq

def Side.pick (s : Side) (x y : Word) : Word :=
  match s with
  | .x => x
  | .y => y

/-- One ARM64 instruction with one operand register, or no instruction (`copy`). -/
inductive Instr where
  | copy
  | addImm (m : Word)
  | subImm (m : Word)
  | lsl (s : Word)
  | lsr (s : Word)
  | asr (s : Word)
  | addLsl (s : Word)
  deriving DecidableEq

-- BEGIN GENERATED rules
abbrev BOP_ADD : Word := 1#64
abbrev BOP_SUB : Word := 2#64
abbrev BOP_MUL : Word := 3#64
abbrev BOP_QUOT : Word := 4#64
abbrev BOP_AND : Word := 5#64
abbrev BOP_OR : Word := 6#64
abbrev BOP_XOR : Word := 7#64
abbrev BOP_SHL : Word := 8#64
abbrev BOP_USHR : Word := 9#64
abbrev BOP_SSHR : Word := 10#64
abbrev CC_EQ : Word := 1#64
abbrev CC_LT : Word := 2#64
abbrev CC_GT : Word := 3#64
abbrev CC_LE : Word := 4#64
abbrev CC_GE : Word := 5#64
abbrev t2_cc_ne : Word := 6#64
abbrev UOP_NOT : Word := 1#64
abbrev UOP_BITNOT : Word := 2#64

/-- `gn-foldable`, seed/41. `isFloat` is the answer of `gn-fl-bop?`. -/
def foldable (isFloat : Bool) (op x y : Word) : Bool :=
  (if isFloat then false else
    if (op == BOP_QUOT) then ((y != 0#64) && (!((y == (BitVec.ofInt 64 (-1))) && (x == (BitVec.ofInt 64 (-9223372036854775808)))))) else true)

/-- `gn-fold`, seed/41. -/
def fold (op x y : Word) : Word :=
  (if op == BOP_ADD then (x + y) else
    if op == BOP_SUB then (x - y) else
    if op == BOP_MUL then (x * y) else
    if op == BOP_QUOT then (BitVec.sdiv x y) else
    if op == BOP_AND then (x &&& y) else
    if op == BOP_OR then (x ||| y) else
    if op == BOP_XOR then (x ^^^ y) else
    if op == BOP_SHL then (x <<< (y &&& 63#64)) else
    if op == BOP_USHR then (x >>> (y &&& 63#64)) else
    if op == BOP_SSHR then (BitVec.sshiftRight' x (y &&& 63#64)) else 0#64)

/-- `xg-bin-opt`, seed/70: the value when both operands are constants (kind 1). -/
def x64Fold (lk rk op lv rv : Word) : Option Word :=
  if ((lk == 1#64) && (rk == 1#64) && (op != 4#64)) then some (let v : Word := (if op == 1#64 then (lv + rv) else
    if op == 2#64 then (lv - rv) else
    if op == 3#64 then (lv * rv) else
    if op == 5#64 then (lv &&& rv) else
    if op == 6#64 then (lv ||| rv) else
    if op == 7#64 then (lv ^^^ rv) else
    if op == 8#64 then (lv <<< (rv &&& 63#64)) else
    if op == 9#64 then (lv >>> (rv &&& 63#64)) else (BitVec.sshiftRight' lv (rv &&& 63#64))); v) else none

/-- The compare part of `t2-foldk`, seed/41. -/
def compareFold (cc x y : Word) : Word :=
  (if (if (cc == CC_EQ) then (x == y) else
    if (cc == CC_LT) then (BitVec.slt x y) else
    if (cc == CC_GT) then (BitVec.slt y x) else
    if (cc == CC_LE) then (BitVec.sle x y) else
    if (cc == t2_cc_ne) then (x != y) else (BitVec.sle y x)) then 1#64 else 0#64)

/-- `gn-cmp-fold`, seed/41. -/
def compareFoldOld (cc x y : Word) : Word :=
  (if cc == CC_EQ then (if (x == y) then 1#64 else 0#64) else
    if cc == CC_LT then (if (BitVec.slt x y) then 1#64 else 0#64) else
    if cc == CC_GT then (if (BitVec.slt y x) then 1#64 else 0#64) else
    if cc == CC_LE then (if (BitVec.sle x y) then 1#64 else 0#64) else
    if cc == CC_GE then (if (BitVec.sle y x) then 1#64 else 0#64) else 0#64)

/-- The one-operand part of `t2-foldk`, seed/41. -/
def unaryFold (op x : Word) : Word :=
  (if (op == UOP_NOT) then (x ^^^ 1#64) else (~~~x))

/-- The constant part of `gn-op-un`, seed/41. -/
def unaryFoldOld (op x : Word) : Word :=
  (if (op == UOP_NOT) then (x ^^^ 1#64) else (~~~x))

/-- `t2-comm?`, seed/41. -/
def commutes (op : Word) : Bool :=
  ((op == BOP_ADD) || (op == BOP_MUL) || (op == BOP_AND) || (op == BOP_OR) || (op == BOP_XOR))

/-- `t2-bin-identity`, seed/41: the operand that is the result. xc and yc say which operand is a known
    constant, kx and ky are the constants. -/
def identity (op : Word) (xc yc : Bool) (kx ky : Word) : Option Side :=
  (if (yc && (ky == 0#64) && ((op == BOP_ADD) || (op == BOP_SUB) || (op == BOP_OR) || (op == BOP_XOR))) then some .x else
    if (xc && (kx == 0#64) && ((op == BOP_ADD) || (op == BOP_OR) || (op == BOP_XOR))) then some .y else
    if (yc && ((ky &&& 63#64) == 0#64) && ((op == BOP_SHL) || (op == BOP_USHR) || (op == BOP_SSHR))) then some .x else
    if (yc && (ky == 1#64) && ((op == BOP_MUL) || (op == BOP_QUOT))) then some .x else
    if (xc && (kx == 1#64) && (op == BOP_MUL)) then some .y else
    if (yc && (ky == (BitVec.ofInt 64 (-1))) && (op == BOP_AND)) then some .x else
    if (xc && (kx == (BitVec.ofInt 64 (-1))) && (op == BOP_AND)) then some .y else none)

/-- `gn-tz`, seed/41, with a bound on the number of steps. -/
def tzSteps : Nat → Word → Word → Word
  | 0, _, n => n
  | steps + 1, k, n => (if ((BitVec.sle 63#64 n) || ((k &&& 1#64) == 1#64)) then n else (tzSteps steps (k >>> 1#64) (n + 1#64)))
def tz (k n : Word) : Word := tzSteps 64 k n

/-- `gn-pow2`, seed/41. -/
def pow2 (k : Word) : Word :=
  (if ((BitVec.slt 1#64 k) && ((k &&& (k - 1#64)) == 0#64)) then (tz k 0#64) else 0#64)

/-- The rows of `gn-imm-kind` for kinds 1, 2, 4 and 6, seed/41. -/
def immediateKind (op k : Word) : Word :=
  (if (((op == BOP_ADD) || (op == BOP_SUB)) && (BitVec.slt (BitVec.ofInt 64 (-4096)) k) && (BitVec.slt k 4096#64)) then 1#64 else
    if ((op == BOP_SHL) || (op == BOP_USHR) || (op == BOP_SSHR)) then 2#64 else
    if ((op == BOP_MUL) && (BitVec.slt 0#64 (pow2 k))) then 4#64 else
    if ((op == BOP_MUL) && (BitVec.slt 2#64 k) && (BitVec.slt 0#64 (pow2 (k - 1#64)))) then 6#64 else 0#64)

/-- The arms for these kinds in `gn-bin-imm`, seed/41. -/
def immediateArm (kind op k : Word) : Option Instr :=
  if kind == 1#64 then some (let add : Bool := (if (op == BOP_ADD) then (BitVec.sle 0#64 k) else (BitVec.slt k 0#64)); let m : Word := (if (BitVec.slt k 0#64) then (0#64 - k) else k); (if (m == 0#64) then Instr.copy else (if add then (Instr.addImm m) else (Instr.subImm m))))
  else if kind == 2#64 then some (let s : Word := (k &&& 63#64); (if (s == 0#64) then Instr.copy else
    if (op == BOP_SHL) then (Instr.lsl s) else
    if (op == BOP_USHR) then (Instr.lsr s) else (Instr.asr s)))
  else if kind == 4#64 then some (Instr.lsl (pow2 k))
  else if kind == 6#64 then some (Instr.addLsl (pow2 (k - 1#64)))
  else none

/-- The first arms of `t2-e-bin`, seed/41. xc and yc say which operand is a known constant, ky is the constant y,
    inRegister says that the operand x is not in memory. -/
def lateImmediate (op : Word) (xc yc inRegister : Bool) (ky : Word) : Option Instr :=
  if (yc && ((op == BOP_ADD) || (op == BOP_SUB)) && (BitVec.sle 0#64 ky) && (BitVec.slt ky 4096#64) && (!xc)) then some (if inRegister then (if (op == BOP_ADD) then (Instr.addImm ky) else (Instr.subImm ky))
    else (if (op == BOP_ADD) then (Instr.addImm ky) else (Instr.subImm ky)))
  else if (yc && ((op == BOP_ADD) || (op == BOP_SUB)) && (BitVec.slt ky 0#64) && (BitVec.slt (BitVec.ofInt 64 (-4096)) ky) && (!xc)) then some (if (op == BOP_ADD) then (Instr.subImm (0#64 - ky)) else (Instr.addImm (0#64 - ky)))
  else if (yc && ((op == BOP_SHL) || (op == BOP_USHR) || (op == BOP_SSHR)) && (!xc)) then some (let s : Word := (ky &&& 63#64); (if (op == BOP_SHL) then (Instr.lsl s) else
    if (op == BOP_USHR) then (Instr.lsr s) else (Instr.asr s)))
  else none

/-- When `t2-e-bin` hands a multiplication to `gn-bin-imm`. -/
def lateMultiply (op ky : Word) : Bool :=
  (((op == BOP_MUL) && ((BitVec.slt 0#64 (pow2 ky)) || ((BitVec.slt 2#64 ky) && (BitVec.slt 0#64 (pow2 (ky - 1#64)))))))

/-- The rows of `t2-prod-kind` that answer 2: the product a * b or a << b can be a shifted operand of an add or
    subtract. ac and bc say which operand is a known constant, ka and kb are the constants. -/
def scaledKind (op : Word) (ac bc : Bool) (ka kb : Word) : Word :=
  (if ((op == BOP_MUL) && (!ac) && bc && (BitVec.slt 0#64 (pow2 kb))) then 2#64 else
    if ((op == BOP_MUL) && ac && (!bc) && (BitVec.slt 0#64 (pow2 ka))) then 2#64 else
    if ((op == BOP_SHL) && (!ac) && bc && (BitVec.slt 0#64 (kb &&& 63#64))) then 2#64 else 0#64)

/-- The shift that `t2-e-fused` then uses. -/
def scaledShift (op k : Word) : Word :=
  (if (op == BOP_SHL) then (k &&& 63#64) else (pow2 k))
-- END GENERATED rules

/-- `gn-bin-imm`, seed/41, chooses the arm for the kind that `gn-imm-kind` gives. -/
def immediate (op k : Word) : Option Instr := immediateArm (immediateKind op k) op k

/-! ## What the program must compute

Written from the table in `seed/SIR`, with whole numbers and without the operators of the rules above. -/

inductive Result where
  | value (w : Word)
  | stop
  deriving DecidableEq

/-- The meaning of `BIN op`; `none` for an operation that this file does not describe (floats, unknown codes). -/
def binary (op x y : Word) : Option Result :=
  let count := y.toNat % 64
  match op.toNat with
  | 1 => some (.value (BitVec.ofInt 64 (x.toInt + y.toInt)))
  | 2 => some (.value (BitVec.ofInt 64 (x.toInt - y.toInt)))
  | 3 => some (.value (BitVec.ofInt 64 (x.toInt * y.toInt)))
  | 4 => some (if y.toInt = 0 ∨ (x.toInt = -2^63 ∧ y.toInt = -1) then .stop
               else .value (BitVec.ofInt 64 (x.toInt.tdiv y.toInt)))
  | 5 => some (.value (BitVec.ofNat 64 (x.toNat &&& y.toNat)))
  | 6 => some (.value (BitVec.ofNat 64 (x.toNat ||| y.toNat)))
  | 7 => some (.value (BitVec.ofNat 64 (x.toNat ^^^ y.toNat)))
  | 8 => some (.value (BitVec.ofNat 64 (x.toNat * 2 ^ count)))
  | 9 => some (.value (BitVec.ofNat 64 (x.toNat / 2 ^ count)))
  | 10 => some (.value (BitVec.ofInt 64 (x.toInt / 2 ^ count)))
  | _ => none

/-- The meaning of `CMP cc`: signed; code 6 is "not equal", used only inside the late ARM64 stage. -/
def compare (cc x y : Word) : Option Bool :=
  match cc.toNat with
  | 1 => some (decide (x.toInt = y.toInt))
  | 2 => some (decide (x.toInt < y.toInt))
  | 3 => some (decide (x.toInt > y.toInt))
  | 4 => some (decide (x.toInt ≤ y.toInt))
  | 5 => some (decide (x.toInt ≥ y.toInt))
  | 6 => some (decide (x.toInt ≠ y.toInt))
  | _ => none

/-- The meaning of `UN op`: `not` changes the lowest bit, `bit-not` every bit. -/
def unary (op x : Word) : Option Word :=
  match op.toNat with
  | 1 => some (BitVec.ofNat 64 (if x.toNat % 2 = 0 then x.toNat + 1 else x.toNat - 1))
  | 2 => some (BitVec.ofInt 64 (-1 - x.toInt))
  | _ => none

/-- The value an instruction leaves in its result register, for the operand x. The ARM64 manual is the source. -/
def Instr.run (x : Word) : Instr → Word
  | .copy => x
  | .addImm m => x + m
  | .subImm m => x - m
  | .lsl s => x <<< s.toNat
  | .lsr s => x >>> s.toNat
  | .asr s => x.sshiftRight s.toNat
  | .addLsl s => x + x <<< s.toNat

/-- The operand fits the field of the instruction: 12 bits for a constant, 0 to 63 for a shift. -/
def Instr.encodable : Instr → Prop
  | .copy => True
  | .addImm m | .subImm m => m.toNat < 4096
  | .lsl s | .lsr s | .asr s | .addLsl s => s.toNat < 64

/-! ## Helper facts -/

private theorem ofInt_ofNat (n : Nat) : BitVec.ofInt 64 (n : Int) = BitVec.ofNat 64 n := by
  apply BitVec.eq_of_toNat_eq; simp [BitVec.toNat_ofInt]

private theorem int_add (x y : Word) : BitVec.ofInt 64 (x.toInt + y.toInt) = x + y := by
  rw [BitVec.ofInt_add, BitVec.ofInt_toInt, BitVec.ofInt_toInt]

private theorem int_mul (x y : Word) : BitVec.ofInt 64 (x.toInt * y.toInt) = x * y := by
  rw [BitVec.ofInt_mul, BitVec.ofInt_toInt, BitVec.ofInt_toInt]

private theorem int_sub (x y : Word) : BitVec.ofInt 64 (x.toInt - y.toInt) = x - y := by
  rw [Int.sub_eq_add_neg, BitVec.ofInt_add, BitVec.ofInt_neg, BitVec.ofInt_toInt, BitVec.ofInt_toInt, BitVec.sub_eq_add_neg]

private theorem low6 (y : Word) : (y &&& 63#64).toNat = y.toNat % 64 := by
  rw [BitVec.toNat_and]
  exact Nat.and_two_pow_sub_one_eq_mod y.toNat 6

private theorem shl_mask (x y : Word) : BitVec.ofNat 64 (x.toNat * 2 ^ (y.toNat % 64)) = x <<< (y &&& 63#64) := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.shiftLeft_eq', BitVec.toNat_shiftLeft, low6, Nat.shiftLeft_eq, BitVec.toNat_ofNat]

private theorem ushr_mask (x y : Word) : BitVec.ofNat 64 (x.toNat / 2 ^ (y.toNat % 64)) = x >>> (y &&& 63#64) := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.ushiftRight_eq', BitVec.toNat_ushiftRight, low6, Nat.shiftRight_eq_div_pow, BitVec.toNat_ofNat]
  exact Nat.mod_eq_of_lt (Nat.lt_of_le_of_lt (Nat.div_le_self _ _) x.isLt)

private theorem sshr_mask (x y : Word) : BitVec.ofInt 64 (x.toInt / 2 ^ (y.toNat % 64)) = BitVec.sshiftRight' x (y &&& 63#64) := by
  show _ = BitVec.sshiftRight x (y &&& 63#64).toNat
  rw [low6, BitVec.sshiftRight, Int.shiftRight_eq_div_pow]
  simp

private theorem quot_int (x y : Word) : BitVec.ofInt 64 (x.toInt.tdiv y.toInt) = BitVec.sdiv x y := by
  apply BitVec.eq_of_toInt_eq
  rw [BitVec.toInt_ofInt, BitVec.toInt_sdiv]

private theorem word_and (x y : Word) : BitVec.ofNat 64 (x.toNat &&& y.toNat) = x &&& y := by
  rw [← BitVec.toNat_and, BitVec.ofNat_toNat, BitVec.setWidth_eq]
private theorem word_or (x y : Word) : BitVec.ofNat 64 (x.toNat ||| y.toNat) = x ||| y := by
  rw [← BitVec.toNat_or, BitVec.ofNat_toNat, BitVec.setWidth_eq]
private theorem word_xor (x y : Word) : BitVec.ofNat 64 (x.toNat ^^^ y.toNat) = x ^^^ y := by
  rw [← BitVec.toNat_xor, BitVec.ofNat_toNat, BitVec.setWidth_eq]

private theorem op_eq (op : Word) (n : Nat) (h : op.toNat = n) (hn : n < 2 ^ 64) : op = BitVec.ofNat 64 n := by
  apply BitVec.eq_of_toNat_eq; rw [h, BitVec.toNat_ofNat, Nat.mod_eq_of_lt hn]

/-- An operation with a meaning is one of the ten codes. -/
private theorem ten_codes (op x y : Word) (r : Result) (h : binary op x y = some r) :
    op = 1#64 ∨ op = 2#64 ∨ op = 3#64 ∨ op = 4#64 ∨ op = 5#64 ∨ op = 6#64 ∨ op = 7#64 ∨ op = 8#64 ∨ op = 9#64 ∨ op = 10#64 := by
  unfold binary at h
  split at h <;> first
    | (rename_i e; have e' := op_eq op _ e (by decide); simp [e'])
    | simp at h

/-! ## The meaning of each operation, in the operators of the rules -/

private theorem add_is (x y : Word) : binary 1#64 x y = some (.value (x + y)) := congrArg (some ∘ Result.value) (int_add x y)
private theorem sub_is (x y : Word) : binary 2#64 x y = some (.value (x - y)) := congrArg (some ∘ Result.value) (int_sub x y)
private theorem mul_is (x y : Word) : binary 3#64 x y = some (.value (x * y)) := congrArg (some ∘ Result.value) (int_mul x y)
private theorem and_is (x y : Word) : binary 5#64 x y = some (.value (x &&& y)) := congrArg (some ∘ Result.value) (word_and x y)
private theorem or_is (x y : Word) : binary 6#64 x y = some (.value (x ||| y)) := congrArg (some ∘ Result.value) (word_or x y)
private theorem xor_is (x y : Word) : binary 7#64 x y = some (.value (x ^^^ y)) := congrArg (some ∘ Result.value) (word_xor x y)
private theorem shl_is (x y : Word) : binary 8#64 x y = some (.value (x <<< (y &&& 63#64))) := congrArg (some ∘ Result.value) (shl_mask x y)
private theorem ushr_is (x y : Word) : binary 9#64 x y = some (.value (x >>> (y &&& 63#64))) := congrArg (some ∘ Result.value) (ushr_mask x y)
private theorem sshr_is (x y : Word) : binary 10#64 x y = some (.value (BitVec.sshiftRight' x (y &&& 63#64))) :=
  congrArg (some ∘ Result.value) (sshr_mask x y)
private theorem quot_is (x y : Word) (zero : y ≠ 0#64) (wrap : ¬(y = BitVec.ofInt 64 (-1) ∧ x = BitVec.ofInt 64 (-9223372036854775808))) :
    binary 4#64 x y = some (.value (BitVec.sdiv x y)) := by
  have go : ¬(y.toInt = 0 ∨ (x.toInt = -2^63 ∧ y.toInt = -1)) := by
    rintro (h | ⟨h1, h2⟩)
    · exact zero (BitVec.eq_of_toInt_eq h)
    · exact wrap ⟨BitVec.eq_of_toInt_eq h2, BitVec.eq_of_toInt_eq h1⟩
  have form : binary 4#64 x y = some (if y.toInt = 0 ∨ (x.toInt = -2^63 ∧ y.toInt = -1) then .stop
      else .value (BitVec.ofInt 64 (x.toInt.tdiv y.toInt))) := rfl
  rw [form, if_neg go, quot_int]

/-! ## Folding two constants -/

/-- ARM64: when `gn-foldable` agrees, the operation does not stop the program and `gn-fold` is its value. -/
theorem fold_sound (isFloat : Bool) (op x y : Word) (r : Result) (meaning : binary op x y = some r)
    (folds : foldable isFloat op x y = true) : r = .value (fold op x y) := by
  apply Option.some.inj
  rw [← meaning]
  rcases ten_codes op x y r meaning with h | h | h | h | h | h | h | h | h | h <;> subst h
  · exact add_is x y
  · exact sub_is x y
  · exact mul_is x y
  · cases isFloat
    · replace folds : ((y != 0#64) && !(y == BitVec.ofInt 64 (-1) && x == BitVec.ofInt 64 (-9223372036854775808))) = true := folds
      simp only [Bool.and_eq_true, bne_iff_ne, Bool.not_eq_true', Bool.and_eq_false_iff, beq_eq_false_iff_ne] at folds
      exact quot_is x y folds.1 (fun h => folds.2.elim (· h.1) (· h.2))
    · exact absurd folds Bool.false_ne_true
  · exact and_is x y
  · exact or_is x y
  · exact xor_is x y
  · exact shl_is x y
  · exact ushr_is x y
  · exact sshr_is x y

/-- ARM64: an operation that stops the program is never folded. -/
theorem foldable_never_hides_a_stop (isFloat : Bool) (op x y : Word) (stops : binary op x y = some .stop) :
    foldable isFloat op x y = false := by
  cases h : foldable isFloat op x y
  · rfl
  · exact absurd (fold_sound isFloat op x y .stop stops h) (by simp)

/-- ARM64: an operation on floating-point numbers is never folded. -/
theorem float_never_folded (op x y : Word) : foldable true op x y = false := rfl

/-- x86-64: the rule is used only when both operands are constants (kind 1), and then the operation has a value, which
    is the folded one. -/
theorem x64Fold_sound (lk rk op x y v : Word) (r : Result) (meaning : binary op x y = some r)
    (rule : x64Fold lk rk op x y = some v) : lk = 1#64 ∧ rk = 1#64 ∧ r = .value v := by
  unfold x64Fold at rule
  split at rule
  · rename_i c
    simp only [Bool.and_eq_true, beq_iff_eq, bne_iff_ne] at c
    obtain ⟨⟨left, right⟩, noQuot⟩ := c
    refine ⟨left, right, ?_⟩
    rw [← Option.some.inj rule]
    apply Option.some.inj
    rw [← meaning]
    rcases ten_codes op x y r meaning with h | h | h | h | h | h | h | h | h | h <;> subst h
    · exact add_is x y
    · exact sub_is x y
    · exact mul_is x y
    · exact absurd rfl noQuot
    · exact and_is x y
    · exact or_is x y
    · exact xor_is x y
    · exact shl_is x y
    · exact ushr_is x y
    · exact sshr_is x y
  · cases rule

/-- A comparison with a meaning has one of the six codes. -/
private theorem six_codes (cc x y : Word) (holds : Bool) (h : compare cc x y = some holds) :
    cc = 1#64 ∨ cc = 2#64 ∨ cc = 3#64 ∨ cc = 4#64 ∨ cc = 5#64 ∨ cc = 6#64 := by
  unfold compare at h
  split at h <;> first
    | (rename_i e; have e' := op_eq cc _ e (by decide); simp [e'])
    | simp at h

/-- ARM64: a comparison of two constants is 1 when it holds for the signed numbers, else 0. -/
theorem compareFold_sound (cc x y : Word) (holds : Bool) (meaning : compare cc x y = some holds) :
    compareFold cc x y = if holds then 1#64 else 0#64 := by
  have eq : (x == y) = decide (x.toInt = y.toInt) := by
    rw [Bool.eq_iff_iff]; simp [BitVec.toInt_inj]
  have ne : (x != y) = decide (x.toInt ≠ y.toInt) := by
    rw [Bool.eq_iff_iff]; simp [BitVec.toInt_inj]
  rcases six_codes cc x y holds meaning with h | h | h | h | h | h <;> subst h <;> rw [← Option.some.inj meaning]
  · exact congrArg (fun c : Bool => if c then 1#64 else 0#64) eq
  · rfl
  · rfl
  · rfl
  · rfl
  · exact congrArg (fun c : Bool => if c then 1#64 else 0#64) ne

/-- The older ARM64 writer: the same for the five comparisons of the language. "Not equal" exists only in the late stage. -/
theorem compareFoldOld_sound (cc x y : Word) (holds : Bool) (meaning : compare cc x y = some holds) (known : cc ≠ t2_cc_ne) :
    compareFoldOld cc x y = if holds then 1#64 else 0#64 := by
  rw [← compareFold_sound cc x y holds meaning]
  rcases six_codes cc x y holds meaning with h | h | h | h | h | h <;> subst h
  · rfl
  · rfl
  · rfl
  · rfl
  · rfl
  · exact absurd rfl known

private theorem minus_toInt (x : Word) : BitVec.ofInt 64 (-x.toInt) = -x := by rw [BitVec.ofInt_neg, BitVec.ofInt_toInt]

private theorem not_low_bit (n : Nat) : n ^^^ 1 = if n % 2 = 0 then n + 1 else n - 1 := by
  have high : (n ^^^ 1) / 2 = n / 2 := by rw [Nat.xor_div_two]; simp
  have low : (n ^^^ 1) % 2 = 1 ↔ ¬(n % 2 = 1) := by rw [Nat.xor_mod_two_eq_one]; simp
  split <;> omega

/-- ARM64: `not` and `bit-not` of a constant. -/
theorem unaryFold_sound (op x v : Word) (meaning : unary op x = some v) : unaryFold op x = v := by
  have codes : op = 1#64 ∨ op = 2#64 := by
    unfold unary at meaning
    split at meaning <;> first
      | (rename_i e; have e' := op_eq op _ e (by decide); simp [e'])
      | simp at meaning
  rcases codes with h | h <;> subst h <;> rw [← Option.some.inj meaning]
  · show x ^^^ 1#64 = _
    rw [← word_xor, ← not_low_bit]; rfl
  · show ~~~x = _
    rw [Int.sub_eq_add_neg, BitVec.ofInt_add, minus_toInt, BitVec.not_eq_neg_add, BitVec.sub_eq_add_neg, BitVec.add_comm]
    rfl

/-- The older ARM64 writer: the same. -/
theorem unaryFoldOld_sound (op x v : Word) (meaning : unary op x = some v) : unaryFoldOld op x = v :=
  unaryFold_sound op x v meaning

/-- ARM64: the operations whose operands may change places. -/
theorem commutes_sound (op x y : Word) (c : commutes op = true) : binary op x y = binary op y x := by
  simp only [commutes, Bool.or_eq_true, beq_iff_eq] at c
  rcases c with (((h | h) | h) | h) | h <;> subst h
  · rw [add_is, add_is, BitVec.add_comm]
  · rw [mul_is, mul_is, BitVec.mul_comm]
  · rw [and_is, and_is, BitVec.and_comm]
  · rw [or_is, or_is, BitVec.or_comm]
  · rw [xor_is, xor_is, BitVec.xor_comm]

/-! ## Operations that change nothing -/

private theorem all_ones : BitVec.ofInt 64 (-1) = BitVec.allOnes 64 := by decide

/-- ARM64: the operand that `t2-bin-identity` answers is the value of the operation, which does not stop the program. -/
theorem identity_sound (op x y : Word) (xc yc : Bool) (kx ky : Word) (s : Side)
    (hx : xc = true → kx = x) (hy : yc = true → ky = y) (rule : identity op xc yc kx ky = some s) :
    binary op x y = some (.value (s.pick x y)) := by
  unfold identity at rule
  repeat' split at rule
  all_goals cases rule
  all_goals
    rename_i c
    simp only [Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq] at c
    obtain ⟨⟨known, k⟩, code⟩ := c
    first | (have e := hx known; subst e) | (have e := hy known; subst e)
  · subst k; rcases code with ((h | h) | h) | h <;> subst h
    · rw [add_is]; simp [Side.pick]
    · rw [sub_is]; simp [Side.pick]
    · rw [or_is]; simp [Side.pick]
    · rw [xor_is]; simp [Side.pick]
  · subst k; rcases code with (h | h) | h <;> subst h
    · rw [add_is]; simp [Side.pick]
    · rw [or_is]; simp [Side.pick]
    · rw [xor_is]; simp [Side.pick]
  · rcases code with (h | h) | h <;> subst h
    · rw [shl_is, k]; simp [Side.pick]
    · rw [ushr_is, k]; simp [Side.pick]
    · rw [sshr_is, k]; simp [Side.pick, BitVec.sshiftRight']
  · subst k; rcases code with h | h <;> subst h
    · rw [mul_is]; simp [Side.pick]
    · rw [quot_is x 1#64 (by decide) (fun h => absurd h.1 (by decide))]; simp [Side.pick]
  · subst k; subst code; rw [mul_is]; simp [Side.pick]
  · subst k; subst code; rw [and_is, all_ones, BitVec.and_allOnes]; rfl
  · subst k; subst code; rw [and_is, all_ones, BitVec.allOnes_and]; rfl

/-! ## Powers of two -/

private theorem nat_power_of_two (n : Nat) : n ≠ 0 → n &&& (n - 1) = 0 → ∃ j, n = 2 ^ j := by
  induction n using Nat.strongRecOn with
  | ind n ih =>
    intro positive single
    have half : n / 2 &&& (n - 1) / 2 = 0 := by rw [← Nat.and_div_two, single]
    rcases Nat.mod_two_eq_zero_or_one n with even | odd
    · have below : (n - 1) / 2 = n / 2 - 1 := by omega
      rw [below] at half
      obtain ⟨j, hj⟩ := ih (n / 2) (by omega) (by omega) half
      exact ⟨j + 1, by rw [Nat.pow_succ]; omega⟩
    · have same : (n - 1) / 2 = n / 2 := by omega
      rw [same, Nat.and_self] at half
      exact ⟨0, by omega⟩

private theorem tz_of_power : ∀ j : Fin 64, tz (BitVec.twoPow 64 j.val) 0#64 = BitVec.ofNat 64 j.val := by decide

/-- `gn-tz` called with n = 0 is done after at most 64 steps, so the bound in `tzSteps` changes nothing. -/
theorem tz_steps_enough (more : Nat) (k : Word) : tzSteps (64 + more) k 0#64 = tz k 0#64 := by
  have general : ∀ (left : Nat) (k n : Word), n.toNat + left = 64 → 0 < left → tzSteps (left + more) k n = tzSteps left k n := by
    intro left
    induction left with
    | zero => intro k n _ h; omega
    | succ m ih =>
      intro k n total _
      rw [Nat.succ_add]
      simp only [tzSteps]
      split
      · rfl
      · rename_i go
        have small : n.toNat < 63 := by
          simp only [Bool.or_eq_true, not_or, Bool.not_eq_true] at go
          have := go.1
          rw [BitVec.sle_eq_decide, decide_eq_false_iff_not] at this
          have e63 : (63#64 : Word).toInt = 63 := by decide
          rw [e63, BitVec.toInt_eq_toNat_cond] at this
          omega
        apply ih
        · rw [BitVec.toNat_add]
          show (n.toNat + 1) % 2 ^ 64 + m = 64
          omega
        · omega
  exact general 64 k 0#64 rfl (by decide)

/-- `gn-pow2` answers a positive number p only for the constant 2^p, and p is 1 to 62. -/
theorem pow2_sound (k : Word) (positive : BitVec.slt 0#64 (pow2 k) = true) :
    ∃ p, 1 ≤ p ∧ p ≤ 62 ∧ pow2 k = BitVec.ofNat 64 p ∧ k = BitVec.twoPow 64 p := by
  unfold pow2 at positive ⊢
  split at positive
  · rename_i c
    rw [if_pos c]
    simp only [Bool.and_eq_true, beq_iff_eq, BitVec.slt_eq_decide, decide_eq_true_eq] at c
    obtain ⟨big, single⟩ := c
    have e1 : (1#64 : Word).toInt = 1 := by decide
    rw [e1, BitVec.toInt_eq_toNat_cond] at big
    have size := k.isLt
    have low : 1 < k.toNat ∧ k.toNat < 2 ^ 63 := by split at big <;> omega
    have nat : k.toNat &&& (k.toNat - 1) = 0 := by
      have := congrArg BitVec.toNat single
      rw [BitVec.toNat_and, BitVec.toNat_sub] at this
      have less : (2 ^ 64 - (1#64 : Word).toNat + k.toNat) % 2 ^ 64 = k.toNat - 1 := by
        show (2 ^ 64 - 1 + k.toNat) % 2 ^ 64 = _
        omega
      rw [less] at this
      exact this
    obtain ⟨j, hj⟩ := nat_power_of_two k.toNat (by omega) nat
    have j1 : 1 ≤ j := by
      rcases Nat.eq_zero_or_pos j with h | h
      · subst h; omega
      · exact h
    have j2 : j ≤ 62 := by
      rcases Nat.lt_or_ge j 63 with h | h
      · omega
      · have := Nat.pow_le_pow_right (n := 2) (by decide) h; omega
    have power : k = BitVec.twoPow 64 j := by
      apply BitVec.eq_of_toNat_eq
      rw [BitVec.toNat_twoPow, hj, Nat.mod_eq_of_lt (Nat.pow_lt_pow_right (by decide) (by omega))]
    exact ⟨j, j1, j2, by rw [power]; exact tz_of_power ⟨j, by omega⟩, power⟩
  · exact absurd positive (by decide)

/-! ## One operand is a constant -/

section
attribute [local irreducible] pow2 tz

private theorem small_power (p : Nat) (h : p ≤ 62) : (BitVec.ofNat 64 p).toNat = p := by
  rw [BitVec.toNat_ofNat]; omega

private theorem times_power (x k : Word) (positive : BitVec.slt 0#64 (pow2 k) = true) : x * k = x <<< (pow2 k).toNat := by
  obtain ⟨p, _, h, e, power⟩ := pow2_sound k positive
  rw [e, small_power p h, power, BitVec.mul_twoPow_eq_shiftLeft]

private theorem times_power_plus_one (x k : Word) (positive : BitVec.slt 0#64 (pow2 (k - 1#64)) = true) :
    x * k = x + x <<< (pow2 (k - 1#64)).toNat := by
  rw [← times_power x _ positive, BitVec.mul_sub, BitVec.mul_one, BitVec.add_comm, BitVec.sub_add_cancel]

private theorem power_fits (k : Word) (positive : BitVec.slt 0#64 (pow2 k) = true) : (pow2 k).toNat < 64 := by
  obtain ⟨p, _, h, e, _⟩ := pow2_sound k positive
  rw [e, small_power p h]; omega

private theorem mask_fits (k : Word) : (k &&& 63#64).toNat < 64 := by rw [low6]; omega

private theorem minus_negative (x k : Word) : x - (0#64 - k) = x + k := by
  rw [BitVec.zero_sub, BitVec.sub_eq_add_neg, BitVec.neg_neg]
private theorem plus_negative (x k : Word) : x + (0#64 - k) = x - k := by
  rw [BitVec.zero_sub, ← BitVec.sub_eq_add_neg]

private theorem small_positive (k : Word) (low : BitVec.sle 0#64 k = true) (high : BitVec.slt k 4096#64 = true) : k.toNat < 4096 := by
  rw [BitVec.sle_eq_decide, decide_eq_true_eq] at low
  rw [BitVec.slt_eq_decide, decide_eq_true_eq] at high
  have e0 : (0#64 : Word).toInt = 0 := by decide
  have e1 : (4096#64 : Word).toInt = 4096 := by decide
  rw [e0] at low; rw [e1] at high
  rw [BitVec.toInt_eq_toNat_cond] at low high
  have := k.isLt
  split at low <;> omega

private theorem small_negative (k : Word) (low : BitVec.slt (BitVec.ofInt 64 (-4096)) k = true) (high : BitVec.slt k 0#64 = true) :
    (0#64 - k).toNat < 4096 := by
  rw [BitVec.slt_eq_decide, decide_eq_true_eq] at low high
  have e0 : (0#64 : Word).toInt = 0 := by decide
  have e1 : (BitVec.ofInt 64 (-4096) : Word).toInt = -4096 := by decide
  rw [e0] at high; rw [e1] at low
  rw [BitVec.toInt_eq_toNat_cond] at low high
  have := k.isLt
  rw [BitVec.toNat_sub]
  show (2 ^ 64 - k.toNat + 0) % 2 ^ 64 < 4096
  split at low <;> omega

private theorem not_negative (k : Word) (h : BitVec.slt k 0#64 = false) : BitVec.sle 0#64 k = true := by
  rw [BitVec.slt_eq_decide, decide_eq_false_iff_not] at h
  rw [BitVec.sle_eq_decide, decide_eq_true_eq]; omega
private theorem negative (k : Word) (h : BitVec.slt k 0#64 = true) : BitVec.sle 0#64 k = false := by
  rw [BitVec.slt_eq_decide, decide_eq_true_eq] at h
  rw [BitVec.sle_eq_decide, decide_eq_false_iff_not]; omega

/-- What both theorems below need of a chosen instruction. -/
private def Right (op k : Word) (i : Instr) : Prop :=
  (∀ x, binary op x k = some (.value (i.run x))) ∧ i.encodable

private theorem right_or_copy (op k test : Word) (i : Instr) (zero : test = 0#64 → ∀ x, binary op x k = some (.value x))
    (right : Right op k i) : Right op k (if (test == 0#64) = true then .copy else i) := by
  split
  · rename_i c; exact ⟨zero (beq_iff_eq.mp c), trivial⟩
  · exact right

private theorem shl_right (k : Word) : Right 8#64 k (.lsl (k &&& 63#64)) := ⟨fun x => shl_is x k, mask_fits k⟩
private theorem ushr_right (k : Word) : Right 9#64 k (.lsr (k &&& 63#64)) := ⟨fun x => ushr_is x k, mask_fits k⟩
private theorem sshr_right (k : Word) : Right 10#64 k (.asr (k &&& 63#64)) := ⟨fun x => sshr_is x k, mask_fits k⟩
private theorem add_right (k : Word) (fits : k.toNat < 4096) : Right 1#64 k (.addImm k) := ⟨fun x => add_is x k, fits⟩
private theorem sub_right (k : Word) (fits : k.toNat < 4096) : Right 2#64 k (.subImm k) := ⟨fun x => sub_is x k, fits⟩
private theorem add_negative_right (k : Word) (fits : (0#64 - k).toNat < 4096) : Right 1#64 k (.subImm (0#64 - k)) :=
  ⟨fun x => by rw [add_is, ← minus_negative]; rfl, fits⟩
private theorem sub_negative_right (k : Word) (fits : (0#64 - k).toNat < 4096) : Right 2#64 k (.addImm (0#64 - k)) :=
  ⟨fun x => by rw [sub_is, ← plus_negative]; rfl, fits⟩

private theorem immediate_right (op k : Word) (i : Instr) (rule : immediate op k = some i) : Right op k i := by
  unfold immediate immediateKind at rule
  split at rule
  · rename_i c
    simp only [Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq] at c
    obtain ⟨⟨code, low⟩, high⟩ := c
    have zero_minus : 0#64 - k = 0#64 → k = 0#64 := fun h => by
      rw [BitVec.zero_sub] at h; simpa using h
    have add_zero : k = 0#64 → ∀ x, binary 1#64 x k = some (.value x) := fun h x => by rw [add_is, h, BitVec.add_zero]
    have sub_zero : k = 0#64 → ∀ x, binary 2#64 x k = some (.value x) := fun h x => by rw [sub_is, h, BitVec.sub_zero]
    cases sign : BitVec.slt k 0#64
    · have fits := small_positive k (not_negative k sign) high
      rcases code with h | h <;> subst h <;> cases rule <;> rw [sign, not_negative k sign]
      · exact right_or_copy _ _ k _ add_zero (add_right k fits)
      · exact right_or_copy _ _ k _ sub_zero (sub_right k fits)
    · have fits := small_negative k low sign
      rcases code with h | h <;> subst h <;> cases rule <;> rw [sign, negative k sign]
      · exact right_or_copy _ _ _ _ (fun h => add_zero (zero_minus h)) (add_negative_right k fits)
      · exact right_or_copy _ _ _ _ (fun h => sub_zero (zero_minus h)) (sub_negative_right k fits)
  · split at rule
    · rename_i c
      simp only [Bool.or_eq_true, beq_iff_eq] at c
      rcases c with (h | h) | h <;> subst h <;> cases rule
      · exact right_or_copy _ _ _ _ (fun h x => by rw [shl_is, h]; simp) (shl_right k)
      · exact right_or_copy _ _ _ _ (fun h x => by rw [ushr_is, h]; simp) (ushr_right k)
      · exact right_or_copy _ _ _ _ (fun h x => by rw [sshr_is, h]; simp [BitVec.sshiftRight']) (sshr_right k)
    · split at rule
      · rename_i c
        simp only [Bool.and_eq_true, beq_iff_eq] at c
        obtain ⟨h, positive⟩ := c; subst h; cases rule
        exact ⟨fun x => by rw [mul_is, times_power x k positive]; rfl, power_fits k positive⟩
      · split at rule
        · rename_i c
          simp only [Bool.and_eq_true, beq_iff_eq] at c
          obtain ⟨⟨h, _⟩, positive⟩ := c; subst h; cases rule
          exact ⟨fun x => by rw [mul_is, times_power_plus_one x k positive]; rfl, power_fits _ positive⟩
        · cases rule

/-- ARM64: the instruction chosen by `gn-imm-kind` and `gn-bin-imm` leaves the value of the operation. -/
theorem immediate_sound (op x k : Word) (i : Instr) (rule : immediate op k = some i) :
    binary op x k = some (.value (i.run x)) := (immediate_right op k i rule).1 x

/-- Its constant or shift fits the instruction. -/
theorem immediate_encodable (op k : Word) (i : Instr) (rule : immediate op k = some i) : i.encodable :=
  (immediate_right op k i rule).2

private theorem late_right (op k : Word) (xc yc inRegister : Bool) (i : Instr) (rule : lateImmediate op xc yc inRegister k = some i) :
    yc = true ∧ Right op k i := by
  unfold lateImmediate at rule
  split at rule
  · rename_i c
    simp only [Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq] at c
    obtain ⟨⟨⟨⟨known, code⟩, low⟩, high⟩, _⟩ := c
    have fits := small_positive k low high
    refine ⟨known, ?_⟩
    rcases code with h | h <;> subst h <;> cases inRegister <;> cases rule
    · exact add_right k fits
    · exact add_right k fits
    · exact sub_right k fits
    · exact sub_right k fits
  · split at rule
    · rename_i c
      simp only [Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq] at c
      obtain ⟨⟨⟨⟨known, code⟩, high⟩, low⟩, _⟩ := c
      have fits := small_negative k low high
      refine ⟨known, ?_⟩
      rcases code with h | h <;> subst h <;> cases rule
      · exact add_negative_right k fits
      · exact sub_negative_right k fits
    · split at rule
      · rename_i c
        simp only [Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq] at c
        obtain ⟨⟨known, code⟩, _⟩ := c
        refine ⟨known, ?_⟩
        rcases code with (h | h) | h <;> subst h <;> cases rule
        · exact shl_right k
        · exact ushr_right k
        · exact sshr_right k
      · cases rule

/-- ARM64, late stage: the instruction chosen by the first arms of `t2-e-bin` leaves the value of the operation. The
    rule is used only when y is a known constant. -/
theorem lateImmediate_sound (op x y ky : Word) (xc yc inRegister : Bool) (i : Instr) (hy : yc = true → ky = y)
    (rule : lateImmediate op xc yc inRegister ky = some i) : binary op x y = some (.value (i.run x)) := by
  obtain ⟨known, right⟩ := late_right op ky xc yc inRegister i rule
  rw [← hy known]
  exact right.1 x

/-- Its constant or shift fits the instruction. -/
theorem lateImmediate_encodable (op ky : Word) (xc yc inRegister : Bool) (i : Instr) (rule : lateImmediate op xc yc inRegister ky = some i) :
    i.encodable := (late_right op ky xc yc inRegister i rule).2.2

/-- ARM64, late stage: a multiplication handed to `gn-bin-imm` has a row there, and that row is right. -/
theorem lateMultiply_sound (op x k : Word) (rule : lateMultiply op k = true) :
    ∃ i, immediate op k = some i ∧ binary op x k = some (.value (i.run x)) := by
  simp only [lateMultiply, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq] at rule
  obtain ⟨code, form⟩ := rule
  subst code
  have row : ∃ i, immediate BOP_MUL k = some i := by
    simp only [immediate, immediateKind, BOP_ADD, BOP_SUB, BOP_MUL, BOP_SHL, BOP_USHR, BOP_SSHR, BitVec.reduceBEq, Bool.or_self,
      Bool.false_and, Bool.true_and, Bool.false_eq_true, if_false]
    split
    · exact ⟨_, rfl⟩
    · rename_i no
      split
      · exact ⟨_, rfl⟩
      · rename_i no2
        rcases form with h | h
        · exact absurd h no
        · exact absurd (by simpa using h) no2
  obtain ⟨i, h⟩ := row
  exact ⟨i, h, immediate_sound _ x k i h⟩

/-- A positive shift by at most 63 that gives the product. -/
private def Scales (op x k : Word) : Prop :=
  binary op x k = some (.value (x <<< (scaledShift op k).toNat)) ∧
    1 ≤ (scaledShift op k).toNat ∧ (scaledShift op k).toNat ≤ 63

private theorem scales_mul (x k : Word) (positive : BitVec.slt 0#64 (pow2 k) = true) : Scales 3#64 x k := by
  show binary 3#64 x k = some (.value (x <<< (pow2 k).toNat)) ∧ 1 ≤ (pow2 k).toNat ∧ (pow2 k).toNat ≤ 63
  obtain ⟨p, h1, h2, e, _⟩ := pow2_sound k positive
  refine ⟨by rw [mul_is, times_power x k positive], ?_, ?_⟩ <;> rw [e, small_power p h2] <;> omega

private theorem scales_shl (x k : Word) (positive : BitVec.slt 0#64 (k &&& 63#64) = true) : Scales 8#64 x k := by
  show binary 8#64 x k = some (.value (x <<< (k &&& 63#64).toNat)) ∧ 1 ≤ (k &&& 63#64).toNat ∧ (k &&& 63#64).toNat ≤ 63
  have fits := mask_fits k
  refine ⟨shl_is x k, ?_, by omega⟩
  rcases Nat.eq_zero_or_pos (k &&& 63#64).toNat with zero | pos
  · have : k &&& 63#64 = 0#64 := BitVec.eq_of_toNat_eq zero
    rw [this] at positive; exact absurd positive (by decide)
  · exact pos

/-- ARM64, late stage: when `t2-prod-kind` answers 2 for a and b, exactly one of them is a known constant. The product is
    the other one shifted by the shift that `t2-e-fused` uses, and that shift is 1 to 63. -/
theorem scaled_sound (op a b ka kb : Word) (ac bc : Bool) (ha : ac = true → ka = a) (hb : bc = true → kb = b)
    (rule : scaledKind op ac bc ka kb = 2#64) :
    ac = !bc ∧
    binary op a b = some (.value ((if ac then b else a) <<< (scaledShift op (if ac then ka else kb)).toNat)) ∧
      1 ≤ (scaledShift op (if ac then ka else kb)).toNat ∧ (scaledShift op (if ac then ka else kb)).toNat ≤ 63 := by
  unfold scaledKind at rule
  cases ac <;> cases bc <;> simp only [Bool.not_true, Bool.not_false, Bool.and_true, Bool.and_false, Bool.false_and,
    Bool.false_eq_true, if_false, if_true] at rule ⊢
  · exact absurd rule (by decide)
  · refine ⟨trivial, ?_⟩
    rw [← hb rfl]
    split at rule
    · rename_i c
      simp only [Bool.and_eq_true, beq_iff_eq] at c
      obtain ⟨h, positive⟩ := c; subst h
      exact scales_mul a kb positive
    · split at rule
      · rename_i c
        simp only [Bool.and_eq_true, beq_iff_eq] at c
        obtain ⟨h, positive⟩ := c; subst h
        exact scales_shl a kb positive
      · exact absurd rule (by decide)
  · refine ⟨trivial, ?_⟩
    rw [← ha rfl]
    split at rule
    · rename_i c
      simp only [Bool.and_eq_true, beq_iff_eq] at c
      obtain ⟨h, positive⟩ := c; subst h
      have swap : binary 3#64 ka b = binary 3#64 b ka := commutes_sound 3#64 ka b (by decide)
      rw [swap]
      exact scales_mul b ka positive
    · exact absurd rule (by decide)
  · exact absurd rule (by decide)

end

/-! ## Moving constants together

`t2-ra-val` in seed/41 uses these equations. Its code is written by hand, so they show that the idea is right, not that
the code follows it. -/

/-- `x - k` becomes `x + (-k)`. -/
theorem sub_as_add (x k : Word) : x - k = x + (0#64 - k) := by
  rw [BitVec.zero_sub, BitVec.sub_eq_add_neg]

/-- `(y + j) + k` becomes `y + (k + j)`. -/
theorem add_together (y j k : Word) : y + j + k = y + (k + j) := by
  rw [BitVec.add_assoc, BitVec.add_comm j k]

/-- `(y + k) * m` becomes `y * m + k * m`, and `(y + k) << s` becomes `(y << s) + (k << s)`. -/
theorem scale_sum (y k m : Word) (s : Nat) : (y + k) * m = y * m + k * m ∧ (y + k) <<< s = y <<< s + k <<< s := by
  constructor
  · rw [BitVec.mul_comm, BitVec.mul_add, BitVec.mul_comm m y, BitVec.mul_comm m k]
  · rw [BitVec.shiftLeft_eq_mul_twoPow, BitVec.shiftLeft_eq_mul_twoPow, BitVec.shiftLeft_eq_mul_twoPow, BitVec.mul_comm,
      BitVec.mul_add, BitVec.mul_comm _ y, BitVec.mul_comm _ k]

/-! ## The theorems are about something: examples at the edges -/

private abbrev minimum : Word := BitVec.ofInt 64 (-2^63)
private abbrev minusOne : Word := BitVec.ofInt 64 (-1)

example : ∀ op : Fin 10, (binary (BitVec.ofNat 64 (op.val + 1)) 7#64 2#64).isSome = true := by decide
example : fold BOP_ADD (BitVec.ofInt 64 (2^63 - 1)) 1#64 = minimum := by decide
example : fold BOP_SUB minimum 1#64 = BitVec.ofInt 64 (2^63 - 1) := by decide
example : fold BOP_SHL 1#64 64#64 = 1#64 := by decide
example : fold BOP_SHL 1#64 minusOne = minimum := by decide
example : fold BOP_SSHR minimum 127#64 = minusOne := by decide
example : foldable false BOP_QUOT 7#64 0#64 = false := by decide
example : foldable false BOP_QUOT minimum minusOne = false := by decide
example : foldable false BOP_QUOT minimum 1#64 = true := by decide
example : binary BOP_QUOT minimum minusOne = some .stop := by decide
example : x64Fold 1#64 1#64 BOP_QUOT 7#64 2#64 = none := by decide
example : x64Fold 1#64 2#64 BOP_ADD 7#64 2#64 = none := by decide
example : x64Fold 1#64 1#64 BOP_SUB 7#64 2#64 = some 5#64 := by decide
example : compareFoldOld CC_LE 5#64 5#64 = 1#64 := by decide
example : unaryFoldOld UOP_BITNOT 7#64 = BitVec.ofInt 64 (-8) := by decide
example : compareFold CC_LT minusOne 0#64 = 1#64 := by decide
example : identity BOP_SUB true false 0#64 7#64 = none := by decide
example : identity BOP_SHL false true 7#64 minusOne = none := by decide
example : immediate BOP_MUL 8#64 = some (.lsl 3#64) := by decide
example : immediate BOP_MUL 9#64 = some (.addLsl 3#64) := by decide
example : immediate BOP_MUL 1#64 = none := by decide
example : immediate BOP_MUL minimum = none := by decide
example : immediate BOP_ADD 4096#64 = none := by decide
example : lateImmediate BOP_SUB false true false (BitVec.ofInt 64 (-4095)) = some (.addImm 4095#64) := by decide
example : lateImmediate BOP_USHR false true true 65#64 = some (.lsr 1#64) := by decide
example : lateImmediate BOP_USHR false false true 65#64 = none := by decide
example : scaledKind BOP_SHL false true 0#64 64#64 = 0#64 := by decide
example : scaledKind BOP_MUL true false 8#64 0#64 = 2#64 := by decide
example : scaledKind BOP_SHL true false 8#64 0#64 = 0#64 := by decide

/-! ## The full statements, and what they rest on

A theorem that was made weaker changes a statement here, and Lean refuses the file. The axioms are Lean's own standard
ones: no gap, no new axiom, no compiled checker. -/

/-- info: ConstantFolding.fold_sound (isFloat : Bool) (op x y : Word) (r : Result) (meaning : binary op x y = some r)
  (folds : foldable isFloat op x y = true) : r = Result.value (fold op x y) -/
#guard_msgs in
#check fold_sound
/-- info: 'ConstantFolding.fold_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms fold_sound

/-- info: ConstantFolding.foldable_never_hides_a_stop (isFloat : Bool) (op x y : Word)
  (stops : binary op x y = some Result.stop) : foldable isFloat op x y = false -/
#guard_msgs in
#check foldable_never_hides_a_stop
/-- info: 'ConstantFolding.foldable_never_hides_a_stop' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms foldable_never_hides_a_stop

/-- info: ConstantFolding.float_never_folded (op x y : Word) : foldable true op x y = false -/
#guard_msgs in
#check float_never_folded
/-- info: 'ConstantFolding.float_never_folded' does not depend on any axioms -/
#guard_msgs in
#print axioms float_never_folded

/-- info: ConstantFolding.x64Fold_sound (lk rk op x y v : Word) (r : Result) (meaning : binary op x y = some r)
  (rule : x64Fold lk rk op x y = some v) : lk = 1#64 ∧ rk = 1#64 ∧ r = Result.value v -/
#guard_msgs in
#check x64Fold_sound
/-- info: 'ConstantFolding.x64Fold_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms x64Fold_sound

/-- info: ConstantFolding.compareFold_sound (cc x y : Word) (holds : Bool) (meaning : compare cc x y = some holds) :
  compareFold cc x y = if holds = true then 1#64 else 0#64 -/
#guard_msgs in
#check compareFold_sound
/-- info: 'ConstantFolding.compareFold_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms compareFold_sound

/-- info: ConstantFolding.compareFoldOld_sound (cc x y : Word) (holds : Bool) (meaning : compare cc x y = some holds)
  (known : cc ≠ t2_cc_ne) : compareFoldOld cc x y = if holds = true then 1#64 else 0#64 -/
#guard_msgs in
#check compareFoldOld_sound
/-- info: 'ConstantFolding.compareFoldOld_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms compareFoldOld_sound

/-- info: ConstantFolding.unaryFold_sound (op x v : Word) (meaning : unary op x = some v) : unaryFold op x = v -/
#guard_msgs in
#check unaryFold_sound
/-- info: 'ConstantFolding.unaryFold_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms unaryFold_sound

/-- info: ConstantFolding.unaryFoldOld_sound (op x v : Word) (meaning : unary op x = some v) : unaryFoldOld op x = v -/
#guard_msgs in
#check unaryFoldOld_sound
/-- info: 'ConstantFolding.unaryFoldOld_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms unaryFoldOld_sound

/-- info: ConstantFolding.commutes_sound (op x y : Word) (c : commutes op = true) : binary op x y = binary op y x -/
#guard_msgs in
#check commutes_sound
/-- info: 'ConstantFolding.commutes_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms commutes_sound

/-- info: ConstantFolding.identity_sound (op x y : Word) (xc yc : Bool) (kx ky : Word) (s : Side) (hx : xc = true → kx = x)
  (hy : yc = true → ky = y) (rule : identity op xc yc kx ky = some s) : binary op x y = some (Result.value (s.pick x y)) -/
#guard_msgs in
#check identity_sound
/-- info: 'ConstantFolding.identity_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms identity_sound

/-- info: ConstantFolding.tz_steps_enough (more : Nat) (k : Word) : tzSteps (64 + more) k 0#64 = tz k 0#64 -/
#guard_msgs in
#check tz_steps_enough
/-- info: 'ConstantFolding.tz_steps_enough' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms tz_steps_enough

/-- info: ConstantFolding.pow2_sound (k : Word) (positive : (0#64).slt (pow2 k) = true) :
  ∃ p, 1 ≤ p ∧ p ≤ 62 ∧ pow2 k = BitVec.ofNat 64 p ∧ k = BitVec.twoPow 64 p -/
#guard_msgs in
#check pow2_sound
/-- info: 'ConstantFolding.pow2_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms pow2_sound

/-- info: ConstantFolding.immediate_sound (op x k : Word) (i : Instr) (rule : immediate op k = some i) :
  binary op x k = some (Result.value (Instr.run x i)) -/
#guard_msgs in
#check immediate_sound
/-- info: 'ConstantFolding.immediate_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms immediate_sound

/-- info: ConstantFolding.immediate_encodable (op k : Word) (i : Instr) (rule : immediate op k = some i) : i.encodable -/
#guard_msgs in
#check immediate_encodable
/-- info: 'ConstantFolding.immediate_encodable' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms immediate_encodable

/-- info: ConstantFolding.lateImmediate_sound (op x y ky : Word) (xc yc inRegister : Bool) (i : Instr) (hy : yc = true → ky = y)
  (rule : lateImmediate op xc yc inRegister ky = some i) : binary op x y = some (Result.value (Instr.run x i)) -/
#guard_msgs in
#check lateImmediate_sound
/-- info: 'ConstantFolding.lateImmediate_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms lateImmediate_sound

/-- info: ConstantFolding.lateImmediate_encodable (op ky : Word) (xc yc inRegister : Bool) (i : Instr)
  (rule : lateImmediate op xc yc inRegister ky = some i) : i.encodable -/
#guard_msgs in
#check lateImmediate_encodable
/-- info: 'ConstantFolding.lateImmediate_encodable' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms lateImmediate_encodable

/-- info: ConstantFolding.lateMultiply_sound (op x k : Word) (rule : lateMultiply op k = true) :
  ∃ i, immediate op k = some i ∧ binary op x k = some (Result.value (Instr.run x i)) -/
#guard_msgs in
#check lateMultiply_sound
/-- info: 'ConstantFolding.lateMultiply_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms lateMultiply_sound

/-- info: ConstantFolding.scaled_sound (op a b ka kb : Word) (ac bc : Bool) (ha : ac = true → ka = a) (hb : bc = true → kb = b)
  (rule : scaledKind op ac bc ka kb = 2#64) :
  ac = !bc ∧
    binary op a b =
        some
          (Result.value
            ((if ac = true then b else a) <<< BitVec.toNat (scaledShift op (if ac = true then ka else kb)))) ∧
      1 ≤ BitVec.toNat (scaledShift op (if ac = true then ka else kb)) ∧
        BitVec.toNat (scaledShift op (if ac = true then ka else kb)) ≤ 63 -/
#guard_msgs in
#check scaled_sound
/-- info: 'ConstantFolding.scaled_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms scaled_sound

/-- info: ConstantFolding.sub_as_add (x k : Word) : x - k = x + (0#64 - k) -/
#guard_msgs in
#check sub_as_add
/-- info: 'ConstantFolding.sub_as_add' depends on axioms: [propext] -/
#guard_msgs in
#print axioms sub_as_add

/-- info: ConstantFolding.add_together (y j k : Word) : y + j + k = y + (k + j) -/
#guard_msgs in
#check add_together
/-- info: 'ConstantFolding.add_together' depends on axioms: [propext] -/
#guard_msgs in
#print axioms add_together

/-- info: ConstantFolding.scale_sum (y k m : Word) (s : Nat) : (y + k) * m = y * m + k * m ∧ (y + k) <<< s = y <<< s + k <<< s -/
#guard_msgs in
#check scale_sum
/-- info: 'ConstantFolding.scale_sum' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms scale_sum

end ConstantFolding
