import Init.Data.BitVec.Lemmas

namespace SirI64Mul

abbrev Word := BitVec 64
abbrev ValueId := Nat

/-- SIR `BOP-SHL` semantics (`seed/SIR`): shift count is taken modulo 64 (`lslv`). -/
def sirShl (x k : Word) : Word :=
  x <<< (k.toNat % 64)

/-- Wrapping 64-bit two's-complement multiplication computes the low 64 bits of the product. -/
theorem mul_mod (x y : Word) : (x * y).toNat = (x.toNat * y.toNat) % 2^64 :=
  BitVec.toNat_mul _ _

-- Algebraic laws over 64-bit two's-complement words (BitVec 64).

theorem mul_comm (x y : Word) : x * y = y * x :=
  BitVec.mul_comm x y

theorem mul_assoc (x y z : Word) : (x * y) * z = x * (y * z) :=
  BitVec.mul_assoc x y z

theorem mul_one (x : Word) : x * 1 = x := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.toNat_mul]
  have h1 : (1 : Word).toNat = 1 := rfl
  rw [h1, Nat.mul_one, Nat.mod_eq_of_lt x.isLt]

theorem one_mul (x : Word) : 1 * x = x := by
  rw [mul_comm, mul_one]

theorem mul_zero (x : Word) : x * 0 = 0 := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.toNat_mul]
  have h0 : (0 : Word).toNat = 0 := rfl
  rw [h0, Nat.mul_zero, Nat.zero_mod]

theorem zero_mul (x : Word) : 0 * x = 0 := by
  rw [mul_comm, mul_zero]

theorem mul_add_left (x y z : Word) : x * (y + z) = x * y + x * z :=
  BitVec.mul_add

theorem mul_add_right (x y z : Word) : (x + y) * z = x * z + y * z :=
  BitVec.add_mul

theorem mul_neg_one (x : Word) : x * (-1 : Word) = -x := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.toNat_mul]
  have hx : x.toNat < 2 ^ 64 := x.isLt
  have hneg1 : (-1 : Word).toNat = 2 ^ 64 - 1 := by decide
  rw [hneg1, BitVec.toNat_neg]
  by_cases h0 : x.toNat = 0
  · simp [h0]
  · have hpos : 0 < x.toNat := Nat.pos_of_ne_zero h0
    have hmul : x.toNat * (2 ^ 64 - 1) = (x.toNat - 1) * 2 ^ 64 + (2 ^ 64 - x.toNat) := by
      have h1 : x.toNat * (2 ^ 64 - 1) + x.toNat = x.toNat * 2 ^ 64 := by
        rw [Nat.mul_sub_left_distrib, Nat.mul_one]
        have : x.toNat ≤ x.toNat * 2 ^ 64 := Nat.le_mul_of_pos_right _ (by decide)
        omega
      have h2 : (x.toNat - 1) * 2 ^ 64 + (2 ^ 64 - x.toNat) + x.toNat = x.toNat * 2 ^ 64 := by
        rw [Nat.sub_mul, Nat.one_mul]
        have : 2 ^ 64 ≤ x.toNat * 2 ^ 64 := Nat.le_mul_of_pos_left _ hpos
        omega
      omega
    rw [hmul, Nat.mul_add_mod_self_right]

-- Strength reduction: multiplying by 2^k (for k < 64) equals shifting left by k.

theorem pow2_lt_64 (k : Nat) (hk : k < 64) : 2 ^ k < 2 ^ 64 :=
  Nat.pow_lt_pow_right (by decide : 1 < 2) hk

theorem mul_pow2_eq_shl (x : Word) (k : Nat) (hk : k < 64) :
    x * BitVec.ofNat 64 (2 ^ k) = x <<< k := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.toNat_mul, BitVec.toNat_ofNat, BitVec.toNat_shiftLeft]
  rw [Nat.mod_eq_of_lt (pow2_lt_64 k hk), Nat.shiftLeft_eq]

theorem one_shl_eq_pow2 (k : Nat) :
    ((1 : Word) <<< k) = BitVec.ofNat 64 (2 ^ k) := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.toNat_shiftLeft, BitVec.toNat_ofNat]
  have h1 : (1 : Word).toNat = 1 := rfl
  rw [h1, Nat.shiftLeft_eq, Nat.one_mul]

theorem mul_one_shl_eq_shl (x : Word) (k : Nat) (hk : k < 64) :
    x * ((1 : Word) <<< k) = x <<< k := by
  rw [one_shl_eq_pow2 k]
  exact mul_pow2_eq_shl x k hk

theorem mul_pow2_eq_sirShl (x k : Word) (hk : k.toNat < 64) :
    x * ((1 : Word) <<< k.toNat) = sirShl x k := by
  unfold sirShl
  rw [Nat.mod_eq_of_lt hk]
  exact mul_one_shl_eq_shl x k.toNat hk

-- SIR execution semantics for i64 multiplication, constant folding, and strength reduction.

inductive Op where
  | const (dst : ValueId) (value : Word)
  | mul (dst lhs rhs : ValueId)
  | shl (dst lhs rhs : ValueId)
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
  | .mul dst lhs rhs :: rest => observe live (s.write dst (s.value lhs * s.value rhs)) rest
  | .shl dst lhs rhs :: rest => observe live (s.write dst (sirShl (s.value lhs) (s.value rhs))) rest
  | .fuel :: rest =>
      match s.fuel with
      | 0 => .trapped .exhausted 0 s.context
      | n + 1 => observe live { s with fuel := n } rest
  | .trap code :: _ => .trapped (.explicit code) s.fuel s.context

private def foldMulWord (x y : Word) : Word :=
  BitVec.ofNat 64 (x.toNat * y.toNat)

private theorem foldMulWord_eq_mul (x y : Word) : foldMulWord x y = x * y := by
  apply BitVec.eq_of_toNat_eq
  simp [foldMulWord, mul_mod]

/-- SSA constant-multiplication fold replacement preserving live operand definitions. -/
def foldedMul (live : List ValueId) (lhs rhs dst : ValueId) (x y : Word) : List Op :=
  (if lhs ∈ live then [.const lhs x] else []) ++
  (if rhs ∈ live then [.const rhs y] else []) ++ [.const dst (foldMulWord x y)]

/-- Check one closed, adjacent slice of a single block for i64 constant multiplication folding. -/
def acceptsFold (live : List ValueId) (before after : List Op) : Bool :=
  match before with
  | [.const lhs x, .const rhs y, .mul dst a b] =>
      decide (lhs = a ∧ rhs = b ∧ lhs ≠ rhs ∧ dst ≠ lhs ∧ dst ≠ rhs ∧
        after = foldedMul live lhs rhs dst x y)
  | _ => false

private theorem observe_foldedMul (s : State Context) (live : List ValueId)
    (lhs rhs dst : ValueId) (x y : Word) (distinct : lhs ≠ rhs) :
    observe live s [.const lhs x, .const rhs y, .mul dst lhs rhs] =
      observe live s (foldedMul live lhs rhs dst x y) := by
  simp only [observe, State.write, distinct, if_false, if_true, ↓reduceIte]
  unfold foldedMul
  rw [foldMulWord_eq_mul]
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
  next lhs x rhs y dst a b =>
    obtain ⟨rfl, rfl, distinct, _, _, rfl⟩ := of_decide_eq_true accepted
    exact observe_foldedMul s live lhs rhs dst x y distinct
  next => contradiction

theorem continuationFold_sound (live : List ValueId) (before after : List Op)
    (accepted : acceptsFold live before after = true) (s : State Context)
    (observeExit : Observation Context → Result) :
    observeExit (observe live s before) = observeExit (observe live s after) :=
  congrArg observeExit (acceptsFold_sound live before after accepted s)

/-- Strength-reduction replacement: `mul dst lhs (1 <<< k)` → `shl dst lhs k` (for `k < 64`),
    restoring the power-of-two constant in `rhs` if `rhs` is live out. -/
def strengthReduced (live : List ValueId) (lhs rhs dst : ValueId) (k : Word) : List Op :=
  [.const rhs k, .shl dst lhs rhs] ++
  (if rhs ∈ live then [.const rhs ((1 : Word) <<< k.toNat)] else [])

/-- Check strength reduction on a closed 2-op slice `[const rhs (1 <<< k), mul dst lhs rhs]`. -/
def acceptsStrengthReduce (live : List ValueId) (k : Word) (before after : List Op) : Bool :=
  match before with
  | [.const rhs c, .mul dst lhs rhs'] =>
      decide (rhs = rhs' ∧ lhs ≠ rhs ∧ dst ≠ rhs ∧
        k.toNat < 64 ∧ c = ((1 : Word) <<< k.toNat) ∧
        after = strengthReduced live lhs rhs dst k)
  | _ => false

theorem acceptsStrengthReduce_sound (live : List ValueId) (k : Word) (before after : List Op)
    (accepted : acceptsStrengthReduce live k before after = true) (s : State Context) :
    observe live s before = observe live s after := by
  unfold acceptsStrengthReduce at accepted
  split at accepted
  next rhs c dst lhs rhs' =>
    obtain ⟨rfl, hlr, hdr, hk, rfl, rfl⟩ := of_decide_eq_true accepted
    unfold strengthReduced
    by_cases hr : rhs ∈ live
    · simp only [hr, if_true, List.cons_append, List.nil_append, observe, State.write,
        hlr, if_false, if_true, ↓reduceIte]
      rw [mul_pow2_eq_sirShl (s.value lhs) k hk]
      congr 1
      apply List.map_congr_left
      intro id _
      by_cases hd : id = dst <;> by_cases hrr : id = rhs <;> simp_all
    · simp only [hr, if_false, List.append_nil, observe, State.write,
        hlr, if_false, if_true, ↓reduceIte]
      rw [mul_pow2_eq_sirShl (s.value lhs) k hk]
      congr 1
      apply List.map_congr_left
      intro id hid
      by_cases hd : id = dst <;> by_cases hrr : id = rhs <;> simp_all
  next => contradiction

theorem continuationStrengthReduce_sound (live : List ValueId) (k : Word) (before after : List Op)
    (accepted : acceptsStrengthReduce live k before after = true) (s : State Context)
    (observeExit : Observation Context → Result) :
    observeExit (observe live s before) = observeExit (observe live s after) :=
  congrArg observeExit (acceptsStrengthReduce_sound live k before after accepted s)

-- Raw 4-word SIR record checker (matching `seed/SIR` constants) and correspondence theorems.

def rawMaxTemp : Nat := 1048576
def rawOpConst : Word := 3
def rawOpBin : Word := 6
def rawBopMul : Word := 3
def rawBopShl : Word := 8
def rawOpFuel : Word := 18
def rawOpTrap : Word := 20
def rawSsaLhs : ValueId := 1
def rawSsaRhs : ValueId := 2
def rawSsaDst : ValueId := 3

structure RawInstr where
  op : Word
  a : Word
  b : Word
  c : Word
  deriving DecidableEq

def liveOfFlag (rhsLive : Bool) : List ValueId :=
  if rhsLive then [rawSsaRhs, rawSsaDst] else [rawSsaDst]

def rawBeforeMulOk (b0 b1 b2 : RawInstr) : Bool :=
  let t := b0.a
  b0.op == rawOpConst &&
  b0.c == 0 &&
  decide (t.toNat < rawMaxTemp) &&
  b1.op == rawOpConst &&
  b1.a == t + 1 &&
  b1.c == 0 &&
  b2.op == rawOpBin &&
  b2.a == rawBopMul &&
  b2.b == t &&
  b2.c == 0

def rawAfterMulOk (rhsLive : Bool) (t x y : Word) (after : List RawInstr) : Bool :=
  let prod := foldMulWord x y
  if rhsLive then
    match after with
    | [a0, a1] =>
        a0.op == rawOpConst && a0.a == t + 1 && a0.b == y && a0.c == 0 &&
        a1.op == rawOpConst && a1.a == t && a1.b == prod && a1.c == 0
    | _ => false
  else
    match after with
    | [a0] =>
        a0.op == rawOpConst && a0.a == t && a0.b == prod && a0.c == 0
    | _ => false

def rawAcceptsMul (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr) : Bool :=
  rawBeforeMulOk b0 b1 b2 && rawAfterMulOk rhsLive b0.a b0.b b1.b after

def decodeRawOp (t : Word) (dstId : ValueId) (r : RawInstr) : Option Op :=
  if r.op == rawOpConst && r.c == 0 then
    if r.a == t then some (.const dstId r.b)
    else if r.a == t + 1 then some (.const rawSsaRhs r.b)
    else none
  else if r.op == rawOpBin && r.a == rawBopMul && r.b == t && r.c == 0 then
    some (.mul rawSsaDst rawSsaLhs rawSsaRhs)
  else if r.op == rawOpBin && r.a == rawBopShl && r.b == t && r.c == 0 then
    some (.shl rawSsaDst rawSsaLhs rawSsaRhs)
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

theorem rawAcceptsMul_implies_acceptsFold
    (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr)
    (h : rawAcceptsMul rhsLive b0 b1 b2 after = true) :
    ∃ beforeOps afterOps,
      decodeRawBefore b0 b1 b2 = some beforeOps ∧
      decodeRawAfter b0.a after = some afterOps ∧
      acceptsFold (liveOfFlag rhsLive) beforeOps afterOps = true := by
  unfold rawAcceptsMul rawBeforeMulOk rawAfterMulOk at h
  simp only [Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  rcases h with ⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨hb0op, hb0c⟩, _⟩, hb1op⟩, hb1a⟩, hb1c⟩, hb2op⟩, hb2a⟩, hb2b⟩, hb2c⟩, hafter⟩
  have hne : (b0.a + 1 == b0.a) = false := t_ne_t_add_one b0.a
  have hbefore : decodeRawBefore b0 b1 b2 =
      some [.const rawSsaLhs b0.b, .const rawSsaRhs b1.b, .mul rawSsaDst rawSsaLhs rawSsaRhs] := by
    unfold decodeRawBefore decodeRawOp
    simp [hb0op, hb0c, hb1op, hb1a, hb1c, hb2op, hb2a, hb2b, hb2c, hne,
      rawOpConst, rawOpBin, rawBopMul]
  cases rhsLive with
  | false =>
      cases after with
      | nil => simp at hafter
      | cons a0 rest =>
          cases rest with
          | cons _ _ => simp at hafter
          | nil =>
              simp only [Bool.false_eq_true, ↓reduceIte, Bool.and_eq_true, beq_iff_eq] at hafter
              rcases hafter with ⟨⟨⟨ha0op, ha0a⟩, ha0b⟩, ha0c⟩
              refine ⟨[.const rawSsaLhs b0.b, .const rawSsaRhs b1.b, .mul rawSsaDst rawSsaLhs rawSsaRhs],
                      [.const rawSsaDst (foldMulWord b0.b b1.b)], hbefore, ?_, ?_⟩
              · simp [decodeRawAfter, decodeRawOp, ha0op, ha0a, ha0b, ha0c, rawOpConst]
              · unfold acceptsFold foldedMul liveOfFlag
                simp [rawSsaLhs, rawSsaRhs, rawSsaDst]
  | true =>
      cases after with
      | nil => simp at hafter
      | cons a0 rest =>
          cases rest with
          | nil => simp at hafter
          | cons a1 tail =>
              cases tail with
              | cons _ _ => simp at hafter
              | nil =>
                  simp only [↓reduceIte, Bool.and_eq_true, beq_iff_eq] at hafter
                  rcases hafter with ⟨⟨⟨⟨⟨⟨⟨ha0op, ha0a⟩, ha0b⟩, ha0c⟩, ha1op⟩, ha1a⟩, ha1b⟩, ha1c⟩
                  refine ⟨[.const rawSsaLhs b0.b, .const rawSsaRhs b1.b, .mul rawSsaDst rawSsaLhs rawSsaRhs],
                          [.const rawSsaRhs b1.b, .const rawSsaDst (foldMulWord b0.b b1.b)], hbefore, ?_, ?_⟩
                  · simp [decodeRawAfter, decodeRawOp, ha0op, ha0a, ha0b, ha0c, ha1op, ha1a, ha1b, ha1c, hne, rawOpConst]
                  · unfold acceptsFold foldedMul liveOfFlag
                    simp [rawSsaLhs, rawSsaRhs, rawSsaDst]

theorem rawAcceptsMul_sound
    (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr)
    (h : rawAcceptsMul rhsLive b0 b1 b2 after = true) (s : State Context) :
    ∃ beforeOps afterOps,
      decodeRawBefore b0 b1 b2 = some beforeOps ∧
      decodeRawAfter b0.a after = some afterOps ∧
      observe (liveOfFlag rhsLive) s beforeOps =
        observe (liveOfFlag rhsLive) s afterOps := by
  obtain ⟨beforeOps, afterOps, hbef, haft, hacc⟩ :=
    rawAcceptsMul_implies_acceptsFold rhsLive b0 b1 b2 after h
  exact ⟨beforeOps, afterOps, hbef, haft,
    acceptsFold_sound (liveOfFlag rhsLive) beforeOps afterOps hacc s⟩

theorem rawAcceptsMul_continuation_sound
    (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr)
    (h : rawAcceptsMul rhsLive b0 b1 b2 after = true) (s : State Context)
    (observeExit : Observation Context → Result) :
    ∃ beforeOps afterOps,
      decodeRawBefore b0 b1 b2 = some beforeOps ∧
      decodeRawAfter b0.a after = some afterOps ∧
      observeExit (observe (liveOfFlag rhsLive) s beforeOps) =
        observeExit (observe (liveOfFlag rhsLive) s afterOps) := by
  obtain ⟨beforeOps, afterOps, hbef, haft, hobs⟩ :=
    rawAcceptsMul_sound rhsLive b0 b1 b2 after h s
  exact ⟨beforeOps, afterOps, hbef, haft, congrArg observeExit hobs⟩

-- Positive and negative kernel-checked regression examples.

private def prod (x y : Word) : List Op := [.const 1 x, .const 2 y, .mul 3 1 2]

-- Positive: signed max * 2 wraps, (-1) * (-1) = 1, live rhs preserved, strength reduction k=0,3,63.
example : acceptsFold [3] (prod 0x7fffffffffffffff 2) [.const 3 0xfffffffffffffffe] = true := by decide
example : acceptsFold [3] (prod 0xffffffffffffffff 0xffffffffffffffff) [.const 3 1] = true := by decide
example : acceptsFold [2, 3] (prod 6 7) [.const 2 7, .const 3 42] = true := by decide
example : acceptsStrengthReduce [3] 3 [.const 2 8, .mul 3 1 2] [.const 2 3, .shl 3 1 2] = true := by decide
example : acceptsStrengthReduce [2, 3] 3 [.const 2 8, .mul 3 1 2]
    [.const 2 3, .shl 3 1 2, .const 2 8] = true := by decide
example : acceptsStrengthReduce [3] 63 [.const 2 0x8000000000000000, .mul 3 1 2]
    [.const 2 63, .shl 3 1 2] = true := by decide
example : rawAcceptsMul false
    ⟨3, 0, 0x7fffffffffffffff, 0⟩ ⟨3, 1, 2, 0⟩ ⟨6, 3, 0, 0⟩
    [⟨3, 0, 0xfffffffffffffffe, 0⟩] = true := by decide
example : rawAcceptsMul true
    ⟨3, 2, 6, 0⟩ ⟨3, 3, 7, 0⟩ ⟨6, 3, 2, 0⟩
    [⟨3, 3, 7, 0⟩, ⟨3, 2, 42, 0⟩] = true := by decide

-- Negative: wrong product, dropped live rhs, non-power-of-two strength reduction, k >= 64,
-- wrong binop (BOP-ADD=1), fuel/trap crossing slice.
example : acceptsFold [3] (prod 6 7) [.const 3 43] = false := by decide
example : acceptsFold [2, 3] (prod 6 7) [.const 3 42] = false := by decide
example : acceptsStrengthReduce [3] 3 [.const 2 9, .mul 3 1 2] [.const 2 3, .shl 3 1 2] = false := by decide
example : acceptsStrengthReduce [3] 64 [.const 2 1, .mul 3 1 2] [.const 2 64, .shl 3 1 2] = false := by decide
example : acceptsStrengthReduce [2, 3] 3 [.const 2 8, .mul 3 1 2] [.const 2 3, .shl 3 1 2] = false := by decide
example : rawAcceptsMul false
    ⟨3, 0, 6, 0⟩ ⟨3, 1, 7, 0⟩ ⟨6, 1, 0, 0⟩
    [⟨3, 0, 42, 0⟩] = false := by decide
example : rawAcceptsMul false
    ⟨3, 0, 6, 0⟩ ⟨18, 0, 0, 0⟩ ⟨6, 3, 0, 0⟩
    [⟨3, 0, 42, 0⟩] = false := by decide
example : rawAcceptsMul false
    ⟨3, 0, 6, 0⟩ ⟨20, 8, 0, 0⟩ ⟨6, 3, 0, 0⟩
    [⟨3, 0, 42, 0⟩] = false := by decide

-- Zero custom axioms verification via #guard_msgs.

/-- info: 'SirI64Mul.mul_mod' depends on axioms: [propext] -/
#guard_msgs in
#print axioms mul_mod

/-- info: 'SirI64Mul.mul_comm' depends on axioms: [propext] -/
#guard_msgs in
#print axioms mul_comm

/-- info: 'SirI64Mul.mul_assoc' depends on axioms: [propext] -/
#guard_msgs in
#print axioms mul_assoc

/-- info: 'SirI64Mul.mul_one' depends on axioms: [propext] -/
#guard_msgs in
#print axioms mul_one

/-- info: 'SirI64Mul.mul_zero' depends on axioms: [propext] -/
#guard_msgs in
#print axioms mul_zero

/-- info: 'SirI64Mul.mul_pow2_eq_shl' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms mul_pow2_eq_shl

/-- info: 'SirI64Mul.mul_pow2_eq_sirShl' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms mul_pow2_eq_sirShl

/-- info: 'SirI64Mul.acceptsFold_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms acceptsFold_sound

/-- info: 'SirI64Mul.acceptsStrengthReduce_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms acceptsStrengthReduce_sound

/-- info: 'SirI64Mul.rawAcceptsMul_implies_acceptsFold' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms rawAcceptsMul_implies_acceptsFold

/-- info: 'SirI64Mul.rawAcceptsMul_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms rawAcceptsMul_sound

/-- info: 'SirI64Mul.rawAcceptsMul_continuation_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms rawAcceptsMul_continuation_sound

end SirI64Mul
