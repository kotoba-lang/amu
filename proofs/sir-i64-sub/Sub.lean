import Init.Data.BitVec.Lemmas

namespace SirI64Sub

abbrev Word := BitVec 64
abbrev ValueId := Nat

-- Modular semantics and algebraic laws over 64-bit two's-complement words (BitVec 64).

/-- Wrapping 64-bit two's-complement subtraction semantics. -/
theorem sub_mod (x y : Word) : (x - y).toNat = (2^64 - y.toNat + x.toNat) % 2^64 :=
  BitVec.toNat_sub x y

theorem sub_eq_add_neg (x y : Word) : x - y = x + (-y) := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.toNat_sub, BitVec.toNat_add, BitVec.toNat_neg]
  have hx : x.toNat < 2 ^ 64 := x.isLt
  have hy : y.toNat < 2 ^ 64 := y.isLt
  omega

theorem sub_self (x : Word) : x - x = 0 :=
  BitVec.sub_self x

theorem sub_zero (x : Word) : x - 0 = x := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.toNat_sub]
  have h0 : (0 : Word).toNat = 0 := rfl
  rw [h0, Nat.sub_zero, Nat.add_comm, Nat.add_mod_right, Nat.mod_eq_of_lt x.isLt]

theorem zero_sub (x : Word) : 0 - x = -x := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.toNat_sub, BitVec.toNat_neg]
  have h0 : (0 : Word).toNat = 0 := rfl
  rw [h0, Nat.add_zero]

private theorem word_add_zero (x : Word) : x + 0 = x := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.toNat_add]
  have h0 : (0 : Word).toNat = 0 := rfl
  rw [h0, Nat.add_zero, Nat.mod_eq_of_lt x.isLt]

theorem sub_add_cancel (x y : Word) : (x + y) - y = x := by
  rw [sub_eq_add_neg, BitVec.add_assoc, ← sub_eq_add_neg, sub_self, word_add_zero]

theorem add_sub_cancel (x y : Word) : (x - y) + y = x := by
  rw [sub_eq_add_neg, BitVec.add_assoc, BitVec.add_comm (-y) y, ← sub_eq_add_neg, sub_self,
    word_add_zero]

theorem sub_sub (x y z : Word) : (x - y) - z = x - (y + z) := by
  apply BitVec.eq_of_toNat_eq
  have hx : x.toNat < 2 ^ 64 := x.isLt
  have hy : y.toNat < 2 ^ 64 := y.isLt
  have hz : z.toNat < 2 ^ 64 := z.isLt
  simp only [BitVec.toNat_sub, BitVec.toNat_add]
  omega

theorem neg_sub (x y : Word) : -(x - y) = y - x := by
  apply BitVec.eq_of_toNat_eq
  have hx : x.toNat < 2 ^ 64 := x.isLt
  have hy : y.toNat < 2 ^ 64 := y.isLt
  simp only [BitVec.toNat_neg, BitVec.toNat_sub]
  omega

theorem sub_anticomm (x y : Word) : x - y = -(y - x) :=
  (neg_sub y x).symm

-- Borrow / underflow preservation theorems.

/-- Without unsigned borrow (`y.toNat ≤ x.toNat`), wrapping subtraction equals exact `Nat` subtraction. -/
theorem sub_no_borrow_toNat (x y : Word) (h : y.toNat ≤ x.toNat) :
    (x - y).toNat = x.toNat - y.toNat := by
  rw [BitVec.toNat_sub]
  have hx : x.toNat < 2 ^ 64 := x.isLt
  have hy : y.toNat < 2 ^ 64 := y.isLt
  omega

/-- Under unsigned borrow (`x.toNat < y.toNat`), wrapping subtraction wraps by adding `2^64`. -/
theorem sub_underflow_toNat (x y : Word) (h : x.toNat < y.toNat) :
    (x - y).toNat = 2 ^ 64 + x.toNat - y.toNat := by
  rw [BitVec.toNat_sub]
  have hx : x.toNat < 2 ^ 64 := x.isLt
  have hy : y.toNat < 2 ^ 64 := y.isLt
  omega

/-- Unsigned borrow predicate matches `BitVec.ult x y`. -/
theorem sub_borrow_iff_ult (x y : Word) :
    (x.toNat < y.toNat) ↔ (BitVec.ult x y = true) := by
  simp [BitVec.ult]

-- SIR execution semantics for i64 subtraction, constant folding, and algebraic lowering.

inductive Op where
  | const (dst : ValueId) (value : Word)
  | sub (dst lhs rhs : ValueId)
  | add (dst lhs rhs : ValueId)
  | neg (dst src : ValueId)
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
  | .sub dst lhs rhs :: rest => observe live (s.write dst (s.value lhs - s.value rhs)) rest
  | .add dst lhs rhs :: rest => observe live (s.write dst (s.value lhs + s.value rhs)) rest
  | .neg dst src :: rest => observe live (s.write dst (-s.value src)) rest
  | .fuel :: rest =>
      match s.fuel with
      | 0 => .trapped .exhausted 0 s.context
      | n + 1 => observe live { s with fuel := n } rest
  | .trap code :: _ => .trapped (.explicit code) s.fuel s.context

private def foldSubWord (x y : Word) : Word :=
  BitVec.ofNat 64 (2 ^ 64 - y.toNat + x.toNat)

private theorem foldSubWord_eq_sub (x y : Word) : foldSubWord x y = x - y := by
  apply BitVec.eq_of_toNat_eq
  simp [foldSubWord, sub_mod]

/-- SSA constant-subtraction fold replacement preserving live operand definitions. -/
def foldedSub (live : List ValueId) (lhs rhs dst : ValueId) (x y : Word) : List Op :=
  (if lhs ∈ live then [.const lhs x] else []) ++
  (if rhs ∈ live then [.const rhs y] else []) ++ [.const dst (foldSubWord x y)]

/-- Check one closed, adjacent slice of a single block for i64 constant subtraction folding. -/
def acceptsFold (live : List ValueId) (before after : List Op) : Bool :=
  match before with
  | [.const lhs x, .const rhs y, .sub dst a b] =>
      decide (lhs = a ∧ rhs = b ∧ lhs ≠ rhs ∧ dst ≠ lhs ∧ dst ≠ rhs ∧
        after = foldedSub live lhs rhs dst x y)
  | _ => false

private theorem observe_foldedSub (s : State Context) (live : List ValueId)
    (lhs rhs dst : ValueId) (x y : Word) (distinct : lhs ≠ rhs) :
    observe live s [.const lhs x, .const rhs y, .sub dst lhs rhs] =
      observe live s (foldedSub live lhs rhs dst x y) := by
  simp only [observe, State.write, distinct, if_false, if_true, ↓reduceIte]
  unfold foldedSub
  rw [foldSubWord_eq_sub]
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
    exact observe_foldedSub s live lhs rhs dst x y distinct
  next => contradiction

theorem continuationFold_sound (live : List ValueId) (before after : List Op)
    (accepted : acceptsFold live before after = true) (s : State Context)
    (observeExit : Observation Context → Result) :
    observeExit (observe live s before) = observeExit (observe live s after) :=
  congrArg observeExit (acceptsFold_sound live before after accepted s)

/-- Self-subtraction elimination: `sub dst x x` → `const dst 0`. -/
def acceptsSubSelf (before after : List Op) : Bool :=
  match before with
  | [.sub dst lhs rhs] => decide (lhs = rhs ∧ after = [.const dst 0])
  | _ => false

theorem acceptsSubSelf_sound (live : List ValueId) (before after : List Op)
    (accepted : acceptsSubSelf before after = true) (s : State Context) :
    observe live s before = observe live s after := by
  unfold acceptsSubSelf at accepted
  split at accepted
  next dst lhs rhs =>
    obtain ⟨rfl, rfl⟩ := of_decide_eq_true accepted
    simp [observe, sub_self]
  next => contradiction

/-- Identity subtraction lowering: `sub dst lhs rhs` → `neg tmp rhs; add dst lhs tmp`
    when `tmp` is a fresh dead temporary (`tmp ∉ live`, `tmp ≠ lhs`, `tmp ≠ dst`). -/
def acceptsSubAsAddNeg (live : List ValueId) (tmp : ValueId) (before after : List Op) : Bool :=
  match before with
  | [.sub dst lhs rhs] =>
      decide (tmp ∉ live ∧ tmp ≠ lhs ∧ tmp ≠ dst ∧
        after = [.neg tmp rhs, .add dst lhs tmp])
  | _ => false

theorem acceptsSubAsAddNeg_sound (live : List ValueId) (tmp : ValueId) (before after : List Op)
    (accepted : acceptsSubAsAddNeg live tmp before after = true) (s : State Context) :
    observe live s before = observe live s after := by
  unfold acceptsSubAsAddNeg at accepted
  split at accepted
  next dst lhs rhs =>
    obtain ⟨htlive, htl, htd, rfl⟩ := of_decide_eq_true accepted
    have hlt : lhs ≠ tmp := Ne.symm htl
    simp only [observe, State.write, hlt, if_false, if_true, ↓reduceIte, sub_eq_add_neg]
    congr 1
    apply List.map_congr_left
    intro id hid
    by_cases hd : id = dst
    · simp [hd]
    · have htne : id ≠ tmp := fun h => htlive (h ▸ hid)
      simp [hd, htne]
  next => contradiction

/-- Zero-RHS subtraction elimination: `[const rhs 0, sub dst lhs rhs]` preserves `lhs` into `dst`. -/
def acceptsSubZero (live : List ValueId) (before after : List Op) : Bool :=
  match before with
  | [.const rhs c, .sub dst lhs rhs'] =>
      decide (c = 0 ∧ rhs = rhs' ∧ lhs ≠ rhs ∧ dst = lhs ∧
        after = (if rhs ∈ live then [.const rhs 0] else []))
  | _ => false

theorem acceptsSubZero_sound (live : List ValueId) (before after : List Op)
    (accepted : acceptsSubZero live before after = true) (s : State Context) :
    observe live s before = observe live s after := by
  unfold acceptsSubZero at accepted
  split at accepted
  next rhs c dst lhs rhs' =>
    obtain ⟨rfl, rfl, hlr, rfl, rfl⟩ := of_decide_eq_true accepted
    by_cases hr : rhs ∈ live
    · simp only [hr, if_true, observe, State.write, hlr, if_false, ↓reduceIte, sub_zero]
      congr 1
      apply List.map_congr_left
      intro id _
      by_cases hl : id = dst <;> by_cases hrr : id = rhs <;> simp_all
    · simp only [hr, if_false, observe, State.write, hlr, if_false, ↓reduceIte, sub_zero]
      congr 1
      apply List.map_congr_left
      intro id hid
      by_cases hl : id = dst <;> by_cases hrr : id = rhs <;> simp_all
  next => contradiction

-- Raw 4-word SIR record checker (`seed/00-ns.kotoba`: `OP-CONST = 3`, `OP-BIN = 6`, `BOP-SUB = 2`).

def rawMaxTemp : Nat := 1048576
def rawOpConst : Word := 3
def rawOpBin : Word := 6
def rawBopSub : Word := 2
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

def rawBeforeSubOk (b0 b1 b2 : RawInstr) : Bool :=
  let t := b0.a
  b0.op == rawOpConst &&
  b0.c == 0 &&
  decide (t.toNat < rawMaxTemp) &&
  b1.op == rawOpConst &&
  b1.a == t + 1 &&
  b1.c == 0 &&
  b2.op == rawOpBin &&
  b2.a == rawBopSub &&
  b2.b == t &&
  b2.c == 0

def rawAfterSubOk (rhsLive : Bool) (t x y : Word) (after : List RawInstr) : Bool :=
  let diff := foldSubWord x y
  if rhsLive then
    match after with
    | [a0, a1] =>
        a0.op == rawOpConst && a0.a == t + 1 && a0.b == y && a0.c == 0 &&
        a1.op == rawOpConst && a1.a == t && a1.b == diff && a1.c == 0
    | _ => false
  else
    match after with
    | [a0] =>
        a0.op == rawOpConst && a0.a == t && a0.b == diff && a0.c == 0
    | _ => false

def rawAcceptsSub (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr) : Bool :=
  rawBeforeSubOk b0 b1 b2 && rawAfterSubOk rhsLive b0.a b0.b b1.b after

def decodeRawOp (t : Word) (dstId : ValueId) (r : RawInstr) : Option Op :=
  if r.op == rawOpConst && r.c == 0 then
    if r.a == t then some (.const dstId r.b)
    else if r.a == t + 1 then some (.const rawSsaRhs r.b)
    else none
  else if r.op == rawOpBin && r.a == rawBopSub && r.b == t && r.c == 0 then
    some (.sub rawSsaDst rawSsaLhs rawSsaRhs)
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

theorem rawAcceptsSub_implies_acceptsFold
    (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr)
    (h : rawAcceptsSub rhsLive b0 b1 b2 after = true) :
    ∃ beforeOps afterOps,
      decodeRawBefore b0 b1 b2 = some beforeOps ∧
      decodeRawAfter b0.a after = some afterOps ∧
      acceptsFold (liveOfFlag rhsLive) beforeOps afterOps = true := by
  unfold rawAcceptsSub rawBeforeSubOk rawAfterSubOk at h
  simp only [Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  rcases h with ⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨hb0op, hb0c⟩, _⟩, hb1op⟩, hb1a⟩, hb1c⟩, hb2op⟩, hb2a⟩, hb2b⟩, hb2c⟩, hafter⟩
  have hne : (b0.a + 1 == b0.a) = false := t_ne_t_add_one b0.a
  have hbefore : decodeRawBefore b0 b1 b2 =
      some [.const rawSsaLhs b0.b, .const rawSsaRhs b1.b, .sub rawSsaDst rawSsaLhs rawSsaRhs] := by
    unfold decodeRawBefore decodeRawOp
    simp [hb0op, hb0c, hb1op, hb1a, hb1c, hb2op, hb2a, hb2b, hb2c, hne,
      rawOpConst, rawOpBin, rawBopSub]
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
              refine ⟨[.const rawSsaLhs b0.b, .const rawSsaRhs b1.b, .sub rawSsaDst rawSsaLhs rawSsaRhs],
                      [.const rawSsaDst (foldSubWord b0.b b1.b)], hbefore, ?_, ?_⟩
              · simp [decodeRawAfter, decodeRawOp, ha0op, ha0a, ha0b, ha0c, rawOpConst]
              · unfold acceptsFold foldedSub liveOfFlag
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
                  refine ⟨[.const rawSsaLhs b0.b, .const rawSsaRhs b1.b, .sub rawSsaDst rawSsaLhs rawSsaRhs],
                          [.const rawSsaRhs b1.b, .const rawSsaDst (foldSubWord b0.b b1.b)], hbefore, ?_, ?_⟩
                  · simp [decodeRawAfter, decodeRawOp, ha0op, ha0a, ha0b, ha0c, ha1op, ha1a, ha1b, ha1c, hne, rawOpConst]
                  · unfold acceptsFold foldedSub liveOfFlag
                    simp [rawSsaLhs, rawSsaRhs, rawSsaDst]

theorem rawAcceptsSub_sound
    (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr)
    (h : rawAcceptsSub rhsLive b0 b1 b2 after = true) (s : State Context) :
    ∃ beforeOps afterOps,
      decodeRawBefore b0 b1 b2 = some beforeOps ∧
      decodeRawAfter b0.a after = some afterOps ∧
      observe (liveOfFlag rhsLive) s beforeOps =
        observe (liveOfFlag rhsLive) s afterOps := by
  obtain ⟨beforeOps, afterOps, hbef, haft, hacc⟩ :=
    rawAcceptsSub_implies_acceptsFold rhsLive b0 b1 b2 after h
  exact ⟨beforeOps, afterOps, hbef, haft,
    acceptsFold_sound (liveOfFlag rhsLive) beforeOps afterOps hacc s⟩

theorem rawAcceptsSub_continuation_sound
    (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr)
    (h : rawAcceptsSub rhsLive b0 b1 b2 after = true) (s : State Context)
    (observeExit : Observation Context → Result) :
    ∃ beforeOps afterOps,
      decodeRawBefore b0 b1 b2 = some beforeOps ∧
      decodeRawAfter b0.a after = some afterOps ∧
      observeExit (observe (liveOfFlag rhsLive) s beforeOps) =
        observeExit (observe (liveOfFlag rhsLive) s afterOps) := by
  obtain ⟨beforeOps, afterOps, hbef, haft, hobs⟩ :=
    rawAcceptsSub_sound rhsLive b0 b1 b2 after h s
  exact ⟨beforeOps, afterOps, hbef, haft, congrArg observeExit hobs⟩

-- Positive and negative kernel-checked regression examples.

private def diffOps (x y : Word) : List Op := [.const 1 x, .const 2 y, .sub 3 1 2]

-- Positive: underflow `0 - 1 = 0xffffffffffffffff`, signed min underflow, self-sub, live rhs, add-neg lowering.
example : acceptsFold [3] (diffOps 0 1) [.const 3 0xffffffffffffffff] = true := by decide
example : acceptsFold [3] (diffOps 0x8000000000000000 1) [.const 3 0x7fffffffffffffff] = true := by decide
example : acceptsFold [2, 3] (diffOps 50 8) [.const 2 8, .const 3 42] = true := by decide
example : acceptsSubSelf [.sub 3 1 1] [.const 3 0] = true := by decide
example : acceptsSubZero [1] [.const 2 0, .sub 1 1 2] [] = true := by decide
example : acceptsSubZero [1, 2] [.const 2 0, .sub 1 1 2] [.const 2 0] = true := by decide
example : acceptsSubAsAddNeg [3] 9 [.sub 3 1 2] [.neg 9 2, .add 3 1 9] = true := by decide
example : rawAcceptsSub false
    ⟨3, 0, 0, 0⟩ ⟨3, 1, 1, 0⟩ ⟨6, 2, 0, 0⟩
    [⟨3, 0, 0xffffffffffffffff, 0⟩] = true := by decide
example : rawAcceptsSub true
    ⟨3, 2, 50, 0⟩ ⟨3, 3, 8, 0⟩ ⟨6, 2, 2, 0⟩
    [⟨3, 3, 8, 0⟩, ⟨3, 2, 42, 0⟩] = true := by decide

-- Negative: wrong diff, dropped live rhs, distinct operands in sub-self, live tmp in add-neg,
-- wrong binop (BOP-ADD=1), fuel/trap crossing slice.
example : acceptsFold [3] (diffOps 50 8) [.const 3 41] = false := by decide
example : acceptsFold [2, 3] (diffOps 50 8) [.const 3 42] = false := by decide
example : acceptsSubSelf [.sub 3 1 2] [.const 3 0] = false := by decide
example : acceptsSubAsAddNeg [3, 9] 9 [.sub 3 1 2] [.neg 9 2, .add 3 1 9] = false := by decide
example : rawAcceptsSub false
    ⟨3, 0, 50, 0⟩ ⟨3, 1, 8, 0⟩ ⟨6, 1, 0, 0⟩
    [⟨3, 0, 42, 0⟩] = false := by decide
example : rawAcceptsSub false
    ⟨3, 0, 50, 0⟩ ⟨18, 0, 0, 0⟩ ⟨6, 2, 0, 0⟩
    [⟨3, 0, 42, 0⟩] = false := by decide
example : rawAcceptsSub false
    ⟨3, 0, 50, 0⟩ ⟨20, 8, 0, 0⟩ ⟨6, 2, 0, 0⟩
    [⟨3, 0, 42, 0⟩] = false := by decide

-- Zero custom axioms verification via #guard_msgs.

/-- info: 'SirI64Sub.sub_mod' depends on axioms: [propext] -/
#guard_msgs in
#print axioms sub_mod

/-- info: 'SirI64Sub.sub_eq_add_neg' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms sub_eq_add_neg

/-- info: 'SirI64Sub.sub_self' depends on axioms: [propext] -/
#guard_msgs in
#print axioms sub_self

/-- info: 'SirI64Sub.sub_zero' depends on axioms: [propext] -/
#guard_msgs in
#print axioms sub_zero

/-- info: 'SirI64Sub.sub_no_borrow_toNat' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms sub_no_borrow_toNat

/-- info: 'SirI64Sub.sub_underflow_toNat' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms sub_underflow_toNat

/-- info: 'SirI64Sub.acceptsFold_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms acceptsFold_sound

/-- info: 'SirI64Sub.acceptsSubSelf_sound' depends on axioms: [propext] -/
#guard_msgs in
#print axioms acceptsSubSelf_sound

/-- info: 'SirI64Sub.acceptsSubAsAddNeg_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms acceptsSubAsAddNeg_sound

/-- info: 'SirI64Sub.acceptsSubZero_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms acceptsSubZero_sound

/-- info: 'SirI64Sub.rawAcceptsSub_implies_acceptsFold' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms rawAcceptsSub_implies_acceptsFold

/-- info: 'SirI64Sub.rawAcceptsSub_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms rawAcceptsSub_sound

/-- info: 'SirI64Sub.rawAcceptsSub_continuation_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms rawAcceptsSub_continuation_sound

end SirI64Sub
