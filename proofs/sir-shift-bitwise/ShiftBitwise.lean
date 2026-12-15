import Init.Data.BitVec.Lemmas

namespace SirShiftBitwise

abbrev Word := BitVec 64
abbrev ValueId := Nat

-- Masked 64-bit shift semantics matching `seed/00-ns.kotoba` (`BOP-SHL=8`, `BOP-USHR=9`, `BOP-SSHR=10`)
-- and ADR-0412 (`amu#1929` shift audit: x86_64 `shl/shr/sar rax, cl` and AArch64 `lslv/lsrv/asrv`).

/-- SIR `BOP-SHL` (`i64-shift-left`): shift count masked modulo 64. -/
def sirShl (x k : Word) : Word :=
  x <<< (k.toNat % 64)

/-- SIR `BOP-USHR` (`u64-shift-right`): logical shift right with count masked modulo 64. -/
def sirUshr (x k : Word) : Word :=
  x >>> (k.toNat % 64)

/-- SIR `BOP-SSHR` (`i64-shift-right`): arithmetic shift right with count masked modulo 64. -/
def sirSshr (x k : Word) : Word :=
  BitVec.sshiftRight x (k.toNat % 64)

-- Shift masking equivalence (`k &&& 63` equals `k.toNat % 64`) and shift identities.

theorem toNat_and_63 (k : Word) : (k &&& (63 : Word)).toNat = k.toNat % 64 := by
  rw [BitVec.toNat_and]
  have h63 : (63 : Word).toNat = 2 ^ 6 - 1 := rfl
  rw [h63, Nat.and_two_pow_sub_one_eq_mod]

theorem sirShl_mask (x k : Word) : sirShl x (k &&& (63 : Word)) = sirShl x k := by
  unfold sirShl
  rw [toNat_and_63, Nat.mod_mod]

theorem sirUshr_mask (x k : Word) : sirUshr x (k &&& (63 : Word)) = sirUshr x k := by
  unfold sirUshr
  rw [toNat_and_63, Nat.mod_mod]

theorem sirSshr_mask (x k : Word) : sirSshr x (k &&& (63 : Word)) = sirSshr x k := by
  unfold sirSshr
  rw [toNat_and_63, Nat.mod_mod]

theorem sirShl_zero (x : Word) : sirShl x 0 = x := by
  unfold sirShl
  have h0 : (0 : Word).toNat % 64 = 0 := rfl
  rw [h0]
  exact BitVec.shiftLeft_zero x

theorem sirUshr_zero (x : Word) : sirUshr x 0 = x := by
  unfold sirUshr
  have h0 : (0 : Word).toNat % 64 = 0 := rfl
  rw [h0]
  exact BitVec.ushiftRight_zero x

theorem sirSshr_zero (x : Word) : sirSshr x 0 = x := by
  unfold sirSshr
  have h0 : (0 : Word).toNat % 64 = 0 := rfl
  rw [h0]
  exact BitVec.sshiftRight_zero

theorem sirShl_64 (x : Word) : sirShl x 64 = x := by
  unfold sirShl
  have h64 : (64 : Word).toNat % 64 = 0 := rfl
  rw [h64]
  exact BitVec.shiftLeft_zero x

theorem sirUshr_64 (x : Word) : sirUshr x 64 = x := by
  unfold sirUshr
  have h64 : (64 : Word).toNat % 64 = 0 := rfl
  rw [h64]
  exact BitVec.ushiftRight_zero x

theorem sirSshr_64 (x : Word) : sirSshr x 64 = x := by
  unfold sirSshr
  have h64 : (64 : Word).toNat % 64 = 0 := rfl
  rw [h64]
  exact BitVec.sshiftRight_zero

theorem sirShl_zero_lhs (k : Word) : sirShl 0 k = 0 := by
  unfold sirShl
  exact BitVec.zero_shiftLeft (k.toNat % 64)

theorem sirUshr_zero_lhs (k : Word) : sirUshr 0 k = 0 := by
  unfold sirUshr
  exact BitVec.zero_ushiftRight

theorem sirSshr_zero_lhs (k : Word) : sirSshr 0 k = 0 := by
  unfold sirSshr
  exact BitVec.zero_sshiftRight

private theorem neg_one_eq_allOnes : (-1 : Word) = BitVec.allOnes 64 := by decide

theorem sirSshr_allOnes (k : Word) : sirSshr (-1 : Word) k = -1 := by
  unfold sirSshr
  rw [neg_one_eq_allOnes]
  apply BitVec.eq_of_getElem_eq
  intro i hi
  simp only [BitVec.getElem_sshiftRight, BitVec.getElem_allOnes, BitVec.msb_allOnes]
  split <;> rfl

theorem sirShl_compose (x a b : Word) (hab : a.toNat + b.toNat < 64) :
    sirShl (sirShl x a) b = sirShl x (a + b) := by
  unfold sirShl
  have ha : a.toNat < 64 := by omega
  have hb : b.toNat < 64 := by omega
  have hab_word : (a + b).toNat = a.toNat + b.toNat := by
    rw [BitVec.toNat_add]
    have hlt : a.toNat + b.toNat < 2 ^ 64 := by omega
    exact Nat.mod_eq_of_lt hlt
  rw [hab_word, Nat.mod_eq_of_lt ha, Nat.mod_eq_of_lt hb, Nat.mod_eq_of_lt hab]
  exact (BitVec.shiftLeft_add x a.toNat b.toNat).symm

theorem sirUshr_compose (x a b : Word) (hab : a.toNat + b.toNat < 64) :
    sirUshr (sirUshr x a) b = sirUshr x (a + b) := by
  unfold sirUshr
  have ha : a.toNat < 64 := by omega
  have hb : b.toNat < 64 := by omega
  have hab_word : (a + b).toNat = a.toNat + b.toNat := by
    rw [BitVec.toNat_add]
    have hlt : a.toNat + b.toNat < 2 ^ 64 := by omega
    exact Nat.mod_eq_of_lt hlt
  rw [hab_word, Nat.mod_eq_of_lt ha, Nat.mod_eq_of_lt hb, Nat.mod_eq_of_lt hab]
  apply BitVec.eq_of_getLsbD_eq
  intro i hi
  simp only [BitVec.getLsbD_ushiftRight]
  congr 1
  omega

-- Bitwise AND / OR / XOR identities and De Morgan laws over BitVec 64.

theorem and_comm (x y : Word) : x &&& y = y &&& x := BitVec.and_comm x y
theorem and_assoc (x y z : Word) : (x &&& y) &&& z = x &&& (y &&& z) := BitVec.and_assoc x y z
theorem and_self (x : Word) : x &&& x = x := BitVec.and_self
theorem and_zero (x : Word) : x &&& 0 = 0 := BitVec.and_zero
theorem and_allOnes (x : Word) : x &&& (-1 : Word) = x := by
  rw [neg_one_eq_allOnes]
  apply BitVec.eq_of_getElem_eq; intro i hi
  simp only [BitVec.getElem_and, BitVec.getElem_allOnes, Bool.and_true]

theorem or_comm (x y : Word) : x ||| y = y ||| x := BitVec.or_comm x y
theorem or_assoc (x y z : Word) : (x ||| y) ||| z = x ||| (y ||| z) := BitVec.or_assoc x y z
theorem or_self (x : Word) : x ||| x = x := BitVec.or_self
theorem or_zero (x : Word) : x ||| 0 = x := BitVec.or_zero
theorem or_allOnes (x : Word) : x ||| (-1 : Word) = -1 := by
  rw [neg_one_eq_allOnes]
  apply BitVec.eq_of_getElem_eq; intro i hi
  simp only [BitVec.getElem_or, BitVec.getElem_allOnes, Bool.or_true]

theorem xor_comm (x y : Word) : x ^^^ y = y ^^^ x := BitVec.xor_comm x y
theorem xor_assoc (x y z : Word) : (x ^^^ y) ^^^ z = x ^^^ (y ^^^ z) := BitVec.xor_assoc x y z
theorem xor_self (x : Word) : x ^^^ x = 0 := BitVec.xor_self
theorem xor_zero (x : Word) : x ^^^ 0 = x := BitVec.xor_zero
theorem xor_allOnes (x : Word) : x ^^^ (-1 : Word) = ~~~x := by
  rw [neg_one_eq_allOnes]
  apply BitVec.eq_of_getElem_eq; intro i hi
  simp only [BitVec.getElem_xor, BitVec.getElem_allOnes, BitVec.getElem_not, Bool.xor_true]

theorem xor_cancel_right (x y : Word) : (x ^^^ y) ^^^ y = x := by
  rw [xor_assoc, xor_self, xor_zero]

theorem not_not (x : Word) : ~~~(~~~x) = x := by
  apply BitVec.eq_of_getLsbD_eq; intro i hi; simp [hi]

theorem and_not_self (x : Word) : x &&& ~~~x = 0 := by
  apply BitVec.eq_of_getLsbD_eq; intro i hi; simp [hi]

theorem or_not_self (x : Word) : x ||| ~~~x = -1 := by
  rw [neg_one_eq_allOnes]
  apply BitVec.eq_of_getLsbD_eq; intro i hi; simp [hi]

theorem demorgan_not_and (x y : Word) : ~~~(x &&& y) = ~~~x ||| ~~~y := by
  apply BitVec.eq_of_getLsbD_eq; intro i hi; simp [hi, Bool.not_and]

theorem demorgan_not_or (x y : Word) : ~~~(x ||| y) = ~~~x &&& ~~~y := by
  apply BitVec.eq_of_getLsbD_eq; intro i hi; simp [hi, Bool.not_or]

theorem and_or_distrib_left (x y z : Word) : x &&& (y ||| z) = (x &&& y) ||| (x &&& z) := by
  apply BitVec.eq_of_getLsbD_eq; intro i hi; simp [hi, Bool.and_or_distrib_left]

theorem or_and_distrib_left (x y z : Word) : x ||| (y &&& z) = (x ||| y) &&& (x ||| z) := by
  apply BitVec.eq_of_getLsbD_eq; intro i hi; simp [hi, Bool.or_and_distrib_left]

theorem and_xor_distrib_left (x y z : Word) : x &&& (y ^^^ z) = (x &&& y) ^^^ (x &&& z) := by
  apply BitVec.eq_of_getLsbD_eq; intro i hi; simp [hi, Bool.and_xor_distrib_left]

-- Fail-closed unmasked shift divergence proofs & ADR-0412 (`amu#1929`) surface-head admission.

/-- Unmasked shift left (`x <<< k.toNat`) disagrees with masked SIR `sirShl` at `k = 64`. -/
theorem unmasked_shl_diverges : ∃ x k : Word, sirShl x k ≠ x <<< k.toNat := by
  refine ⟨1, 64, ?_⟩
  decide

/-- Unmasked logical shift right (`x >>> k.toNat`) disagrees with masked SIR `sirUshr` at `k = 64`. -/
theorem unmasked_ushr_diverges : ∃ x k : Word, sirUshr x k ≠ x >>> k.toNat := by
  refine ⟨1, 64, ?_⟩
  decide

/-- Unmasked arithmetic shift right disagrees with masked SIR `sirSshr` at `k = 64`. -/
theorem unmasked_sshr_diverges : ∃ x k : Word, sirSshr x k ≠ BitVec.sshiftRight x k.toNat := by
  refine ⟨1, 64, ?_⟩
  decide

/-- Surface shift heads audited in ADR-0412 (`amu#1929`). -/
inductive ShiftSurfaceHead where
  | i64ShiftLeft
  | u64ShiftRight
  | i64ShiftRight
  | i32ShiftLeft
  | i32ShiftRight
  | legacyBitShiftLeft
  | legacyBitShiftRight
  | legacyUnsignedBitShiftRight
  deriving DecidableEq

/-- Canonical SIR admission policy for shift heads (ADR-0412):
    - `i64-shift-left`, `u64-shift-right`, `i64-shift-right` are admitted with mod-64 masking.
    - `i32-shift-left`, `i32-shift-right` require a literal shift count in `0..31` (fail closed otherwise).
    - Legacy Clojure aliases (`bit-shift-*`, `unsigned-bit-shift-right`) are refused fail-closed (`E2101`). -/
def admitsShiftHead (head : ShiftSurfaceHead) (literalCount : Option Nat) : Bool :=
  match head with
  | .i64ShiftLeft | .u64ShiftRight | .i64ShiftRight => true
  | .i32ShiftLeft | .i32ShiftRight =>
      match literalCount with
      | some n => decide (n < 32)
      | none => false
  | .legacyBitShiftLeft | .legacyBitShiftRight | .legacyUnsignedBitShiftRight => false

-- SIR execution semantics for shift & bitwise operations (`BOP-AND=5`..`BOP-SSHR=10`).

inductive BitBinOp where
  | band
  | bor
  | bxor
  | shl
  | ushr
  | sshr
  deriving DecidableEq

def evalBitBin (op : BitBinOp) (x y : Word) : Word :=
  match op with
  | .band => x &&& y
  | .bor => x ||| y
  | .bxor => x ^^^ y
  | .shl => sirShl x y
  | .ushr => sirUshr x y
  | .sshr => sirSshr x y

inductive Op where
  | const (dst : ValueId) (value : Word)
  | bin (op : BitBinOp) (dst lhs rhs : ValueId)
  | fuel
  | trap (code : Nat)
  deriving DecidableEq

inductive Trap where
  | exhausted
  | explicit (code : Nat)
  deriving DecidableEq

structure State (Context : Type) where
  value : ValueId → Word
  fuel : Nat
  context : Context

inductive Observation (Context : Type) where
  | next (values : List Word) (fuel : Nat) (context : Context)
  | trapped (trap : Trap) (fuel : Nat) (context : Context)

def State.write (s : State Context) (dst : ValueId) (value : Word) : State Context :=
  { s with value := fun id => if id = dst then value else s.value id }

def observe (live : List ValueId) (s : State Context) : List Op → Observation Context
  | [] => .next (live.map s.value) s.fuel s.context
  | .const dst value :: rest => observe live (s.write dst value) rest
  | .bin op dst lhs rhs :: rest =>
      observe live (s.write dst (evalBitBin op (s.value lhs) (s.value rhs))) rest
  | .fuel :: rest =>
      match s.fuel with
      | 0 => .trapped .exhausted 0 s.context
      | n + 1 => observe live { s with fuel := n } rest
  | .trap code :: _ => .trapped (.explicit code) s.fuel s.context

/-- SSA constant-fold replacement for any shift or bitwise binary op. -/
def foldedBitBin (live : List ValueId) (op : BitBinOp)
    (lhs rhs dst : ValueId) (x y : Word) : List Op :=
  (if lhs ∈ live then [.const lhs x] else []) ++
  (if rhs ∈ live then [.const rhs y] else []) ++ [.const dst (evalBitBin op x y)]

/-- Fail-closed checker for folding shift/bitwise constant pairs; rejects unmasked shift folds
    because `evalBitBin` mandates modulo-64 masking. -/
def acceptsFold (live : List ValueId) (before after : List Op) : Bool :=
  match before with
  | [.const lhs x, .const rhs y, .bin op dst a b] =>
      decide (lhs = a ∧ rhs = b ∧ lhs ≠ rhs ∧ dst ≠ lhs ∧ dst ≠ rhs ∧
        after = foldedBitBin live op lhs rhs dst x y)
  | _ => false

private theorem observe_foldedBitBin (s : State Context) (live : List ValueId)
    (op : BitBinOp) (lhs rhs dst : ValueId) (x y : Word) (distinct : lhs ≠ rhs) :
    observe live s [.const lhs x, .const rhs y, .bin op dst lhs rhs] =
      observe live s (foldedBitBin live op lhs rhs dst x y) := by
  simp only [observe, State.write, distinct, if_false, if_true, ↓reduceIte]
  unfold foldedBitBin
  by_cases hl : lhs ∈ live <;> by_cases hr : rhs ∈ live <;>
    simp only [hl, hr, if_true, if_false, List.nil_append, List.cons_append, observe, State.write]
  all_goals
    congr 1
    apply List.map_congr_left
    intro id hid
    by_cases hd : id = dst <;> by_cases hleft : id = lhs <;> by_cases hright : id = rhs <;>
      simp_all

theorem acceptsFold_sound (live : List ValueId) (before after : List Op)
    (accepted : acceptsFold live before after = true) (s : State Context) :
    observe live s before = observe live s after := by
  unfold acceptsFold at accepted
  split at accepted
  next lhs x rhs y op dst a b =>
    obtain ⟨rfl, rfl, distinct, _, _, rfl⟩ := of_decide_eq_true accepted
    exact observe_foldedBitBin s live op lhs rhs dst x y distinct
  next => contradiction

theorem continuationFold_sound (live : List ValueId) (before after : List Op)
    (accepted : acceptsFold live before after = true) (s : State Context)
    (observeExit : Observation Context → Result) :
    observeExit (observe live s before) = observeExit (observe live s after) :=
  congrArg observeExit (acceptsFold_sound live before after accepted s)

/-- Fail-closed shift-mask rewrite: `[const rhs k, bin shift dst lhs rhs]` →
    `[const rhs (k &&& 63), bin shift dst lhs rhs]` (restoring `rhs` if live out). -/
def isShiftOp : BitBinOp → Bool
  | .shl | .ushr | .sshr => true
  | .band | .bor | .bxor => false

private theorem evalBitBin_shift_mask (op : BitBinOp) (hop : isShiftOp op = true) (x k : Word) :
    evalBitBin op x (k &&& (63 : Word)) = evalBitBin op x k := by
  cases op <;> simp [isShiftOp] at hop
  · exact sirShl_mask x k
  · exact sirUshr_mask x k
  · exact sirSshr_mask x k

def maskedShiftReplacement (live : List ValueId) (op : BitBinOp)
    (lhs rhs dst : ValueId) (k : Word) : List Op :=
  [.const rhs (k &&& (63 : Word)), .bin op dst lhs rhs] ++
  (if rhs ∈ live then [.const rhs k] else [])

def acceptsShiftMaskNormalize (live : List ValueId) (before after : List Op) : Bool :=
  match before with
  | [.const rhs k, .bin op dst lhs rhs'] =>
      decide (isShiftOp op = true ∧ rhs = rhs' ∧ lhs ≠ rhs ∧ dst ≠ rhs ∧
        after = maskedShiftReplacement live op lhs rhs dst k)
  | _ => false

theorem acceptsShiftMaskNormalize_sound (live : List ValueId) (before after : List Op)
    (accepted : acceptsShiftMaskNormalize live before after = true) (s : State Context) :
    observe live s before = observe live s after := by
  unfold acceptsShiftMaskNormalize at accepted
  split at accepted
  next rhs k op dst lhs rhs' =>
    obtain ⟨hop, rfl, hlr, hdr, rfl⟩ := of_decide_eq_true accepted
    unfold maskedShiftReplacement
    by_cases hr : rhs ∈ live
    · simp only [hr, if_true, List.cons_append, List.nil_append, observe, State.write,
        hlr, if_false, if_true, ↓reduceIte, evalBitBin_shift_mask op hop]
      congr 1
      apply List.map_congr_left
      intro id _
      by_cases hd : id = dst <;> by_cases hrr : id = rhs <;> simp_all
    · simp only [hr, if_false, List.append_nil, observe, State.write,
        hlr, if_false, if_true, ↓reduceIte, evalBitBin_shift_mask op hop]
      congr 1
      apply List.map_congr_left
      intro id hid
      by_cases hd : id = dst <;> by_cases hrr : id = rhs <;> simp_all
  next => contradiction

-- Raw 4-word SIR record checker (`seed/00-ns.kotoba`: `BOP-AND=5`..`BOP-SSHR=10`).

def rawMaxTemp : Nat := 1048576
def rawOpConst : Word := 3
def rawOpBin : Word := 6
def rawBopAnd : Word := 5
def rawBopOr : Word := 6
def rawBopXor : Word := 7
def rawBopShl : Word := 8
def rawBopUshr : Word := 9
def rawBopSshr : Word := 10
def rawOpFuel : Word := 18
def rawOpTrap : Word := 20
def rawSsaLhs : ValueId := 1
def rawSsaRhs : ValueId := 2
def rawSsaDst : ValueId := 3

def decodeRawBitBinOp (code : Word) : Option BitBinOp :=
  if code == rawBopAnd then some .band
  else if code == rawBopOr then some .bor
  else if code == rawBopXor then some .bxor
  else if code == rawBopShl then some .shl
  else if code == rawBopUshr then some .ushr
  else if code == rawBopSshr then some .sshr
  else none

structure RawInstr where
  op : Word
  a : Word
  b : Word
  c : Word
  deriving DecidableEq

def liveOfFlag (rhsLive : Bool) : List ValueId :=
  if rhsLive then [rawSsaRhs, rawSsaDst] else [rawSsaDst]

def rawBeforeBitBinOk (b0 b1 b2 : RawInstr) : Option BitBinOp :=
  let t := b0.a
  if b0.op == rawOpConst &&
     b0.c == 0 &&
     decide (t.toNat < rawMaxTemp) &&
     b1.op == rawOpConst &&
     b1.a == t + 1 &&
     b1.c == 0 &&
     b2.op == rawOpBin &&
     b2.b == t &&
     b2.c == 0
  then decodeRawBitBinOp b2.a
  else none

def rawAfterBitBinOk (rhsLive : Bool) (op : BitBinOp) (t x y : Word) (after : List RawInstr) : Bool :=
  let res := evalBitBin op x y
  if rhsLive then
    match after with
    | [a0, a1] =>
        a0.op == rawOpConst && a0.a == t + 1 && a0.b == y && a0.c == 0 &&
        a1.op == rawOpConst && a1.a == t && a1.b == res && a1.c == 0
    | _ => false
  else
    match after with
    | [a0] =>
        a0.op == rawOpConst && a0.a == t && a0.b == res && a0.c == 0
    | _ => false

def rawAcceptsShiftBitwise (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr) : Bool :=
  match rawBeforeBitBinOk b0 b1 b2 with
  | some op => rawAfterBitBinOk rhsLive op b0.a b0.b b1.b after
  | none => false

def decodeRawOp (t : Word) (dstId : ValueId) (r : RawInstr) : Option Op :=
  if r.op == rawOpConst && r.c == 0 then
    if r.a == t then some (.const dstId r.b)
    else if r.a == t + 1 then some (.const rawSsaRhs r.b)
    else none
  else if r.op == rawOpBin && r.b == t && r.c == 0 then
    match decodeRawBitBinOp r.a with
    | some op => some (.bin op rawSsaDst rawSsaLhs rawSsaRhs)
    | none => none
  else if r.op == rawOpFuel then
    some .fuel
  else if r.op == rawOpTrap then
    some (.trap r.a.toNat)
  else
    none

def decodeRawBefore (b0 b1 b2 : RawInstr) : Option (List Op) :=
  let t := b0.a
  match decodeRawOp t rawSsaLhs b0, decodeRawOp t rawSsaLhs b1, decodeRawOp t rawSsaLhs b2 with
  | some o0, some o1, some o2 => some [o0, o1, o2]
  | _, _, _ => none

def decodeRawAfter (t : Word) : List RawInstr → Option (List Op)
  | [] => some []
  | r :: rest =>
      match decodeRawOp t rawSsaDst r, decodeRawAfter t rest with
      | some o, some os => some (o :: os)
      | _, _ => none

private theorem t_ne_t_add_one (t : Word) : (t + 1 == t) = false := by
  cases h : (t + 1 == t) with
  | false => rfl
  | true =>
      have heq : t + 1 = t := eq_of_beq h
      have htoNat := congrArg BitVec.toNat heq
      rw [BitVec.toNat_add] at htoNat
      have hlt : t.toNat < 2 ^ 64 := t.isLt
      have h1 : (1 : Word).toNat = 1 := rfl
      rw [h1] at htoNat
      omega

theorem rawAcceptsShiftBitwise_implies_acceptsFold
    (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr)
    (h : rawAcceptsShiftBitwise rhsLive b0 b1 b2 after = true) :
    ∃ beforeOps afterOps,
      decodeRawBefore b0 b1 b2 = some beforeOps ∧
      decodeRawAfter b0.a after = some afterOps ∧
      acceptsFold (liveOfFlag rhsLive) beforeOps afterOps = true := by
  unfold rawAcceptsShiftBitwise at h
  cases hbefOp : rawBeforeBitBinOk b0 b1 b2 with
  | none => simp [hbefOp] at h
  | some op =>
      simp only [hbefOp] at h
      unfold rawBeforeBitBinOk at hbefOp
      dsimp only at hbefOp
      split at hbefOp
      next hcond =>
        simp only [Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at hcond
        rcases hcond with ⟨⟨⟨⟨⟨⟨⟨⟨hb0op, hb0c⟩, _⟩, hb1op⟩, hb1a⟩, hb1c⟩, hb2op⟩, hb2b⟩, hb2c⟩
        have hne : (b0.a + 1 == b0.a) = false := t_ne_t_add_one b0.a
        have hbefore : decodeRawBefore b0 b1 b2 =
            some [.const rawSsaLhs b0.b, .const rawSsaRhs b1.b, .bin op rawSsaDst rawSsaLhs rawSsaRhs] := by
          unfold decodeRawBefore decodeRawOp
          simp [hb0op, hb0c, hb1op, hb1a, hb1c, hb2op, hb2b, hb2c, hbefOp, hne,
            rawOpConst, rawOpBin]
        unfold rawAfterBitBinOk at h
        cases rhsLive with
        | false =>
            cases after with
            | nil => simp at h
            | cons a0 rest =>
                cases rest with
                | cons _ _ => simp at h
                | nil =>
                    simp only [Bool.false_eq_true, ↓reduceIte, Bool.and_eq_true, beq_iff_eq] at h
                    rcases h with ⟨⟨⟨ha0op, ha0a⟩, ha0b⟩, ha0c⟩
                    refine ⟨[.const rawSsaLhs b0.b, .const rawSsaRhs b1.b, .bin op rawSsaDst rawSsaLhs rawSsaRhs],
                            [.const rawSsaDst (evalBitBin op b0.b b1.b)], hbefore, ?_, ?_⟩
                    · simp [decodeRawAfter, decodeRawOp, ha0op, ha0a, ha0b, ha0c, rawOpConst]
                    · unfold acceptsFold foldedBitBin liveOfFlag
                      simp [rawSsaLhs, rawSsaRhs, rawSsaDst]
        | true =>
            cases after with
            | nil => simp at h
            | cons a0 rest =>
                cases rest with
                | nil => simp at h
                | cons a1 tail =>
                    cases tail with
                    | cons _ _ => simp at h
                    | nil =>
                        simp only [↓reduceIte, Bool.and_eq_true, beq_iff_eq] at h
                        rcases h with ⟨⟨⟨⟨⟨⟨⟨ha0op, ha0a⟩, ha0b⟩, ha0c⟩, ha1op⟩, ha1a⟩, ha1b⟩, ha1c⟩
                        refine ⟨[.const rawSsaLhs b0.b, .const rawSsaRhs b1.b, .bin op rawSsaDst rawSsaLhs rawSsaRhs],
                                [.const rawSsaRhs b1.b, .const rawSsaDst (evalBitBin op b0.b b1.b)], hbefore, ?_, ?_⟩
                        · simp [decodeRawAfter, decodeRawOp, ha0op, ha0a, ha0b, ha0c, ha1op, ha1a, ha1b, ha1c, hne, rawOpConst]
                        · unfold acceptsFold foldedBitBin liveOfFlag
                          simp [rawSsaLhs, rawSsaRhs, rawSsaDst]
      next => contradiction

theorem rawAcceptsShiftBitwise_sound
    (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr)
    (h : rawAcceptsShiftBitwise rhsLive b0 b1 b2 after = true) (s : State Context) :
    ∃ beforeOps afterOps,
      decodeRawBefore b0 b1 b2 = some beforeOps ∧
      decodeRawAfter b0.a after = some afterOps ∧
      observe (liveOfFlag rhsLive) s beforeOps =
        observe (liveOfFlag rhsLive) s afterOps := by
  obtain ⟨beforeOps, afterOps, hbef, haft, hacc⟩ :=
    rawAcceptsShiftBitwise_implies_acceptsFold rhsLive b0 b1 b2 after h
  exact ⟨beforeOps, afterOps, hbef, haft,
    acceptsFold_sound (liveOfFlag rhsLive) beforeOps afterOps hacc s⟩

theorem rawAcceptsShiftBitwise_continuation_sound
    (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr)
    (h : rawAcceptsShiftBitwise rhsLive b0 b1 b2 after = true) (s : State Context)
    (observeExit : Observation Context → Result) :
    ∃ beforeOps afterOps,
      decodeRawBefore b0 b1 b2 = some beforeOps ∧
      decodeRawAfter b0.a after = some afterOps ∧
      observeExit (observe (liveOfFlag rhsLive) s beforeOps) =
        observeExit (observe (liveOfFlag rhsLive) s afterOps) := by
  obtain ⟨beforeOps, afterOps, hbef, haft, hobs⟩ :=
    rawAcceptsShiftBitwise_sound rhsLive b0 b1 b2 after h s
  exact ⟨beforeOps, afterOps, hbef, haft, congrArg observeExit hobs⟩

-- Positive and negative kernel-checked regression examples.

-- Positive: masked shifts (k=65 -> k=1, k=64 -> k=0), arithmetic sign-extension, bitwise ops, ADR-0412 admission.
example : acceptsFold [3] [.const 1 1, .const 2 65, .bin .shl 3 1 2] [.const 3 2] = true := by decide
example : acceptsFold [3] [.const 1 0x8000000000000000, .const 2 63, .bin .ushr 3 1 2] [.const 3 1] = true := by decide
example : acceptsFold [3] [.const 1 0x8000000000000000, .const 2 63, .bin .sshr 3 1 2] [.const 3 0xffffffffffffffff] = true := by decide
example : acceptsFold [3] [.const 1 0xf0f0, .const 2 0x0ff0, .bin .bxor 3 1 2] [.const 3 0xff00] = true := by decide
example : acceptsShiftMaskNormalize [3] [.const 2 65, .bin .shl 3 1 2] [.const 2 1, .bin .shl 3 1 2] = true := by decide
example : acceptsShiftMaskNormalize [2, 3] [.const 2 65, .bin .shl 3 1 2]
    [.const 2 1, .bin .shl 3 1 2, .const 2 65] = true := by decide
example : admitsShiftHead .i64ShiftLeft none = true := by decide
example : admitsShiftHead .u64ShiftRight none = true := by decide
example : admitsShiftHead .i64ShiftRight none = true := by decide
example : admitsShiftHead .i32ShiftLeft (some 31) = true := by decide
example : rawAcceptsShiftBitwise false
    ⟨3, 0, 1, 0⟩ ⟨3, 1, 65, 0⟩ ⟨6, 8, 0, 0⟩
    [⟨3, 0, 2, 0⟩] = true := by decide
example : rawAcceptsShiftBitwise true
    ⟨3, 2, 0x8000000000000000, 0⟩ ⟨3, 3, 4, 0⟩ ⟨6, 10, 2, 0⟩
    [⟨3, 3, 4, 0⟩, ⟨3, 2, 0xf800000000000000, 0⟩] = true := by decide

-- Negative: fail-closed unmasked shift fold (1 << 64 != 0!), out-of-range i32 shift (32),
-- non-literal i32 shift, legacy Clojure shift aliases, non-shift mask normalize, fuel/trap crossing.
example : acceptsFold [3] [.const 1 1, .const 2 64, .bin .shl 3 1 2] [.const 3 0] = false := by decide
example : acceptsFold [3] [.const 1 1, .const 2 64, .bin .ushr 3 1 2] [.const 3 0] = false := by decide
example : acceptsShiftMaskNormalize [3] [.const 2 65, .bin .band 3 1 2] [.const 2 1, .bin .band 3 1 2] = false := by decide
example : admitsShiftHead .i32ShiftLeft (some 32) = false := by decide
example : admitsShiftHead .i32ShiftRight none = false := by decide
example : admitsShiftHead .legacyBitShiftLeft (some 1) = false := by decide
example : admitsShiftHead .legacyBitShiftRight (some 1) = false := by decide
example : admitsShiftHead .legacyUnsignedBitShiftRight (some 1) = false := by decide
example : rawAcceptsShiftBitwise false
    ⟨3, 0, 1, 0⟩ ⟨3, 1, 64, 0⟩ ⟨6, 8, 0, 0⟩
    [⟨3, 0, 0, 0⟩] = false := by decide
example : rawAcceptsShiftBitwise false
    ⟨3, 0, 1, 0⟩ ⟨18, 0, 0, 0⟩ ⟨6, 8, 0, 0⟩
    [⟨3, 0, 1, 0⟩] = false := by decide

-- Zero custom axioms verification via #guard_msgs.

/-- info: 'SirShiftBitwise.toNat_and_63' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms toNat_and_63

/-- info: 'SirShiftBitwise.sirShl_mask' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms sirShl_mask

/-- info: 'SirShiftBitwise.sirUshr_mask' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms sirUshr_mask

/-- info: 'SirShiftBitwise.sirSshr_mask' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms sirSshr_mask

/-- info: 'SirShiftBitwise.demorgan_not_and' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms demorgan_not_and

/-- info: 'SirShiftBitwise.demorgan_not_or' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms demorgan_not_or

/-- info: 'SirShiftBitwise.unmasked_shl_diverges' depends on axioms: [propext] -/
#guard_msgs in
#print axioms unmasked_shl_diverges

/-- info: 'SirShiftBitwise.acceptsFold_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms acceptsFold_sound

/-- info: 'SirShiftBitwise.acceptsShiftMaskNormalize_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms acceptsShiftMaskNormalize_sound

/-- info: 'SirShiftBitwise.rawAcceptsShiftBitwise_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms rawAcceptsShiftBitwise_sound

/-- info: 'SirShiftBitwise.rawAcceptsShiftBitwise_continuation_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms rawAcceptsShiftBitwise_continuation_sound

end SirShiftBitwise
