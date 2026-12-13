import Init.Data.BitVec.Lemmas

namespace SirI64Add

abbrev Word := BitVec 64
abbrev ValueId := Nat

inductive Op where
  | const (dst : ValueId) (value : Word)
  | add (dst lhs rhs : ValueId)
  | fuel
  | trap (code : Nat)
  deriving DecidableEq

inductive Trap where
  | exhausted
  | explicit (code : Nat)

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
  | .add dst lhs rhs :: rest => observe live (s.write dst (s.value lhs + s.value rhs)) rest
  | .fuel :: rest =>
      match s.fuel with
      | 0 => .trapped .exhausted 0 s.context
      | n + 1 => observe live { s with fuel := n } rest
  | .trap code :: _ => .trapped (.explicit code) s.fuel s.context

theorem add_mod (x y : Word) : (x + y).toNat = (x.toNat + y.toNat) % 2^64 :=
  BitVec.toNat_add _ _

private def foldWord (x y : Word) : Word := BitVec.ofNat 64 (x.toNat + y.toNat)

private theorem foldWord_eq_add (x y : Word) : foldWord x y = x + y := by
  apply BitVec.eq_of_toNat_eq
  simp [foldWord, add_mod]

/-- The SSA replacement redirects uses of `dst`. Keep both operand definitions
    in the model whenever they are observable across the region's exit. -/
def folded (live : List ValueId) (lhs rhs dst : ValueId) (x y : Word) : List Op :=
  (if lhs ∈ live then [.const lhs x] else []) ++
  (if rhs ∈ live then [.const rhs y] else []) ++ [.const dst (foldWord x y)]

/-- Check one closed, adjacent slice of a single block, after resolving SSA IDs. -/
def accepts (live : List ValueId) (before after : List Op) : Bool :=
  match before with
  | [.const lhs x, .const rhs y, .add dst a b] =>
      decide (lhs = a ∧ rhs = b ∧ lhs ≠ rhs ∧ dst ≠ lhs ∧ dst ≠ rhs ∧
        after = folded live lhs rhs dst x y)
  | _ => false

private theorem observe_folded (s : State Context) (live : List ValueId)
    (lhs rhs dst : ValueId) (x y : Word) (distinct : lhs ≠ rhs) :
    observe live s [.const lhs x, .const rhs y, .add dst lhs rhs] =
      observe live s (folded live lhs rhs dst x y) := by
  simp only [observe, State.write, distinct, if_false, if_true, ↓reduceIte]
  unfold folded
  rw [foldWord_eq_add]
  by_cases hl : lhs ∈ live <;> by_cases hr : rhs ∈ live <;>
    simp only [hl, hr, if_true, if_false, List.nil_append, List.cons_append, observe, State.write]
  all_goals
    congr 1
    apply List.map_congr_left
    intro id hid
    by_cases hd : id = dst <;> by_cases hleft : id = lhs <;> by_cases hright : id = rhs <;>
      simp_all

/-- All incoming values, fuel amounts, and opaque context states are quantified.
    An exit observer receives only the live SSA values, fuel and context (or a trap). -/
theorem accepts_sound (live : List ValueId) (before after : List Op)
    (accepted : accepts live before after = true) (s : State Context) :
    observe live s before = observe live s after := by
  unfold accepts at accepted
  split at accepted
  next lhs x rhs y dst a b =>
    obtain ⟨rfl, rfl, distinct, _, _, rfl⟩ := of_decide_eq_true accepted
    exact observe_folded s live lhs rhs dst x y distinct
  next => contradiction

theorem continuation_sound (live : List ValueId) (before after : List Op)
    (accepted : accepts live before after = true) (s : State Context)
    (observeExit : Observation Context → Result) :
    observeExit (observe live s before) = observeExit (observe live s after) :=
  congrArg observeExit (accepts_sound live before after accepted s)

private def sum (x y : Word) : List Op := [.const 1 x, .const 2 y, .add 3 1 2]

-- Signed max + 1: sign bit changes. All ones + 1: wraps to zero.
example : accepts [3] (sum 0x7fffffffffffffff 1) [.const 3 0x8000000000000000] = true := by decide
example : accepts [3] (sum 0xffffffffffffffff 1) [.const 3 0] = true := by decide
example : accepts [2, 3] (sum 40 2) [.const 2 2, .const 3 42] = true := by decide

-- Wrong sum, discarded live rhs, and a window crossing a fuel charge or trap.
example : accepts [3] (sum 40 2) [.const 3 43] = false := by decide
example : accepts [2, 3] (sum 40 2) [.const 3 42] = false := by decide
example : accepts [3] [.const 1 40, .fuel, .const 2 2, .add 3 1 2] [.const 3 42] = false := by decide
example : accepts [3] [.const 1 40, .fuel, .const 2 2, .add 3 1 2] [.const 3 42, .fuel] = false := by decide
example : accepts [3] [.const 1 40, .trap 8, .const 2 2, .add 3 1 2] [.const 3 42] = false := by decide

/-- info: 'SirI64Add.add_mod' depends on axioms: [propext] -/
#guard_msgs in
#print axioms add_mod

/-- info: 'SirI64Add.accepts_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms accepts_sound

/-- info: 'SirI64Add.continuation_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms continuation_sound

-- KOTOBA-964: Shared-spec raw 4-word SIR record checker and correspondence theorem.
-- BEGIN GENERATED sir-i64-add-rule (proofs/sir-i64-add/generate_rule.py)
def rawRuleVersion : Nat := 1
def rawSpecTag : Word := 0x355b82d2cf6f152f
def rawMaxTemp : Nat := 1048576
def rawOpConst : Word := 3
def rawOpBin : Word := 6
def rawBopAdd : Word := 1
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

def rawBeforeOk (b0 b1 b2 : RawInstr) : Bool :=
  let t := b0.a
  b0.op == rawOpConst &&
  b0.c == 0 &&
  decide (t.toNat < rawMaxTemp) &&
  b1.op == rawOpConst &&
  b1.a == t + 1 &&
  b1.c == 0 &&
  b2.op == rawOpBin &&
  b2.a == rawBopAdd &&
  b2.b == t &&
  b2.c == 0

def rawAfterOk (rhsLive : Bool) (t x y : Word) (after : List RawInstr) : Bool :=
  let sum := foldWord x y
  if rhsLive then
    match after with
    | [a0, a1] =>
        a0.op == rawOpConst && a0.a == t + 1 && a0.b == y && a0.c == 0 &&
        a1.op == rawOpConst && a1.a == t && a1.b == sum && a1.c == 0
    | _ => false
  else
    match after with
    | [a0] =>
        a0.op == rawOpConst && a0.a == t && a0.b == sum && a0.c == 0
    | _ => false

def rawAccepts (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr) : Bool :=
  rawBeforeOk b0 b1 b2 && rawAfterOk rhsLive b0.a b0.b b1.b after
-- END GENERATED sir-i64-add-rule

def decodeRawOp (t : Word) (dstId : ValueId) (r : RawInstr) : Option Op :=
  if r.op == rawOpConst && r.c == 0 then
    if r.a == t then some (.const dstId r.b)
    else if r.a == t + 1 then some (.const rawSsaRhs r.b)
    else none
  else if r.op == rawOpBin && r.a == rawBopAdd && r.b == t && r.c == 0 then
    some (.add rawSsaDst rawSsaLhs rawSsaRhs)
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

theorem rawAccepts_implies_accepts
    (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr)
    (h : rawAccepts rhsLive b0 b1 b2 after = true) :
    ∃ beforeOps afterOps,
      decodeRawBefore b0 b1 b2 = some beforeOps ∧
      decodeRawAfter b0.a after = some afterOps ∧
      accepts (liveOfFlag rhsLive) beforeOps afterOps = true := by
  unfold rawAccepts rawBeforeOk rawAfterOk at h
  simp only [Bool.and_eq_true, beq_iff_eq, decide_eq_true_eq] at h
  rcases h with ⟨⟨⟨⟨⟨⟨⟨⟨⟨⟨hb0op, hb0c⟩, _⟩, hb1op⟩, hb1a⟩, hb1c⟩, hb2op⟩, hb2a⟩, hb2b⟩, hb2c⟩, hafter⟩
  have hne : (b0.a + 1 == b0.a) = false := t_ne_t_add_one b0.a
  have hbefore : decodeRawBefore b0 b1 b2 =
      some [.const rawSsaLhs b0.b, .const rawSsaRhs b1.b, .add rawSsaDst rawSsaLhs rawSsaRhs] := by
    unfold decodeRawBefore decodeRawOp
    simp [hb0op, hb0c, hb1op, hb1a, hb1c, hb2op, hb2a, hb2b, hb2c, hne,
      rawOpConst, rawOpBin, rawBopAdd]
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
              refine ⟨[.const rawSsaLhs b0.b, .const rawSsaRhs b1.b, .add rawSsaDst rawSsaLhs rawSsaRhs],
                      [.const rawSsaDst (foldWord b0.b b1.b)], hbefore, ?_, ?_⟩
              · simp [decodeRawAfter, decodeRawOp, ha0op, ha0a, ha0b, ha0c, rawOpConst]
              · unfold accepts folded liveOfFlag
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
                  refine ⟨[.const rawSsaLhs b0.b, .const rawSsaRhs b1.b, .add rawSsaDst rawSsaLhs rawSsaRhs],
                          [.const rawSsaRhs b1.b, .const rawSsaDst (foldWord b0.b b1.b)], hbefore, ?_, ?_⟩
                  · simp [decodeRawAfter, decodeRawOp, ha0op, ha0a, ha0b, ha0c, ha1op, ha1a, ha1b, ha1c, hne, rawOpConst]
                  · unfold accepts folded liveOfFlag
                    simp [rawSsaLhs, rawSsaRhs, rawSsaDst]

theorem rawAccepts_sound
    (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr)
    (h : rawAccepts rhsLive b0 b1 b2 after = true) (s : State Context) :
    ∃ beforeOps afterOps,
      decodeRawBefore b0 b1 b2 = some beforeOps ∧
      decodeRawAfter b0.a after = some afterOps ∧
      observe (liveOfFlag rhsLive) s beforeOps =
        observe (liveOfFlag rhsLive) s afterOps := by
  obtain ⟨beforeOps, afterOps, hbef, haft, hacc⟩ :=
    rawAccepts_implies_accepts rhsLive b0 b1 b2 after h
  exact ⟨beforeOps, afterOps, hbef, haft,
    accepts_sound (liveOfFlag rhsLive) beforeOps afterOps hacc s⟩

theorem rawAccepts_continuation_sound
    (rhsLive : Bool) (b0 b1 b2 : RawInstr) (after : List RawInstr)
    (h : rawAccepts rhsLive b0 b1 b2 after = true) (s : State Context)
    (observeExit : Observation Context → Result) :
    ∃ beforeOps afterOps,
      decodeRawBefore b0 b1 b2 = some beforeOps ∧
      decodeRawAfter b0.a after = some afterOps ∧
      observeExit (observe (liveOfFlag rhsLive) s beforeOps) =
        observeExit (observe (liveOfFlag rhsLive) s afterOps) := by
  obtain ⟨beforeOps, afterOps, hbef, haft, hobs⟩ :=
    rawAccepts_sound rhsLive b0 b1 b2 after h s
  exact ⟨beforeOps, afterOps, hbef, haft, congrArg observeExit hobs⟩

-- Raw 4-word SIR positive and negative kernel-checked regression examples.
example : rawAccepts false
    ⟨3, 0, 0x7fffffffffffffff, 0⟩ ⟨3, 1, 1, 0⟩ ⟨6, 1, 0, 0⟩
    [⟨3, 0, 0x8000000000000000, 0⟩] = true := by decide
example : rawAccepts false
    ⟨3, 0, 0xffffffffffffffff, 0⟩ ⟨3, 1, 1, 0⟩ ⟨6, 1, 0, 0⟩
    [⟨3, 0, 0, 0⟩] = true := by decide
example : rawAccepts true
    ⟨3, 2, 40, 0⟩ ⟨3, 3, 2, 0⟩ ⟨6, 1, 2, 0⟩
    [⟨3, 3, 2, 0⟩, ⟨3, 2, 42, 0⟩] = true := by decide

-- Negative examples: wrong sum, dropped live rhs, mutated opcode, non-adjacent temp,
-- wrong binop (BOP-SUB=2), fuel or trap inside slice, nonzero c field.
example : rawAccepts false
    ⟨3, 0, 40, 0⟩ ⟨3, 1, 2, 0⟩ ⟨6, 1, 0, 0⟩
    [⟨3, 0, 43, 0⟩] = false := by decide
example : rawAccepts true
    ⟨3, 2, 40, 0⟩ ⟨3, 3, 2, 0⟩ ⟨6, 1, 2, 0⟩
    [⟨3, 2, 42, 0⟩] = false := by decide
example : rawAccepts false
    ⟨3, 0, 40, 0⟩ ⟨3, 1, 2, 0⟩ ⟨6, 1, 0, 0⟩
    [⟨6, 0, 42, 0⟩] = false := by decide
example : rawAccepts false
    ⟨3, 0, 40, 0⟩ ⟨3, 2, 2, 0⟩ ⟨6, 1, 0, 0⟩
    [⟨3, 0, 42, 0⟩] = false := by decide
example : rawAccepts false
    ⟨3, 0, 40, 0⟩ ⟨3, 1, 2, 0⟩ ⟨6, 2, 0, 0⟩
    [⟨3, 0, 42, 0⟩] = false := by decide
example : rawAccepts false
    ⟨3, 0, 40, 0⟩ ⟨18, 0, 0, 0⟩ ⟨6, 1, 0, 0⟩
    [⟨3, 0, 42, 0⟩] = false := by decide
example : rawAccepts false
    ⟨3, 0, 40, 0⟩ ⟨20, 8, 0, 0⟩ ⟨6, 1, 0, 0⟩
    [⟨3, 0, 42, 0⟩] = false := by decide
example : rawAccepts false
    ⟨3, 0, 40, 1⟩ ⟨3, 1, 2, 0⟩ ⟨6, 1, 0, 0⟩
    [⟨3, 0, 42, 0⟩] = false := by decide

/-- info: 'SirI64Add.rawAccepts_implies_accepts' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms rawAccepts_implies_accepts

/-- info: 'SirI64Add.rawAccepts_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms rawAccepts_sound

/-- info: 'SirI64Add.rawAccepts_continuation_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms rawAccepts_continuation_sound

end SirI64Add
