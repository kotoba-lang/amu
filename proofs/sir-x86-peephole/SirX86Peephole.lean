import Init.Data.BitVec.Lemmas

namespace SirX86Peephole

abbrev Word := BitVec 64

/-!
# KOTOBA-964 · Formal verification of Amu `x86_64` peephole optimizations

Models 64-bit two's-complement machine words (`BitVec 64`) and `x86_64` ALU flags /
branch / immediate-encoding invariants matching `seed/00-ns.kotoba` and
`seed/70-x86_64-linux.kotoba` / `seed/74-x86_64-aiueos-object.kotoba`:

1. Unsigned single-compare bounds checks (`dec rax; cmp rax, used; jae ud2` and
   `cmp idx, len; jae ud2`) capturing both lower (`<= 0` / `< 0`) and upper bounds.
2. `OP-CMP` + `OP-BRZ` / `OP-BRNZ` fusion across all 5 SIR signed integer comparison
   predicates (`CC-EQ=1 .. CC-GE=5`).
3. Compact `OP-CONST` 32-bit sign-extension (`movsxd`/`mov imm32`) and zero-extending
   `xor eax, eax` zero-idiom equivalence.
-/

-- ============================================================================
-- Section 1: Unsigned Single-Compare Bounds Check Equivalence
-- ============================================================================

private theorem toNat_lt_half_of_msb_false {x : Word} (hx : x.msb = false) :
    x.toNat < 2 ^ 63 := by
  have h := BitVec.msb_eq_false_iff_two_mul_lt.mp hx
  omega

private theorem toNat_ge_half_of_msb_true {x : Word} (hx : x.msb = true) :
    2 ^ 63 ≤ x.toNat := by
  have h := BitVec.msb_eq_true_iff_two_mul_ge.mp hx
  omega

private theorem toInt_nonneg_eq_toNat {x : Word} (hx : x.msb = false) :
    x.toInt = (x.toNat : Int) :=
  BitVec.toInt_eq_toNat_of_msb hx

private theorem toInt_neg_eq_sub {x : Word} (hx : x.msb = true) :
    x.toInt = (x.toNat : Int) - 2 ^ 64 := by
  rw [BitVec.toInt_eq_msb_cond, hx]
  simp

/--
Unsigned single-compare handle bounds check equivalence:
`dec rax; cmp rax, used; jb ok / jae ud2` checks `(h - 1#64).ult used`.
When `used` is a valid non-negative signed i64 length (`used.msb = false`,
so `0 ≤ used.toInt < 2^63`), the single unsigned comparison succeeds iff
`0 < h.toInt ∧ h.toInt ≤ used.toInt`, rejecting `h = 0`, all negative `i64`
handles (including `INT64_MIN`), and all handles `> used` at once.
-/
theorem handleBoundsCheckEquiv (h used : Word) (hused : used.msb = false) :
    (h - 1#64).ult used = true ↔ (0 < h.toInt ∧ h.toInt ≤ used.toInt) := by
  have husedNat : used.toNat < 2 ^ 63 := toNat_lt_half_of_msb_false hused
  have husedInt : used.toInt = (used.toNat : Int) := toInt_nonneg_eq_toNat hused
  have hhLt : h.toNat < 2 ^ 64 := h.isLt
  have h1Nat : (1#64 : Word).toNat = 1 := rfl
  rw [BitVec.ult_eq_decide, decide_eq_true_eq, BitVec.toNat_sub, h1Nat, husedInt]
  cases hmsb : h.msb
  · have hhNat : h.toNat < 2 ^ 63 := toNat_lt_half_of_msb_false hmsb
    have hhInt : h.toInt = (h.toNat : Int) := toInt_nonneg_eq_toNat hmsb
    rw [hhInt]
    by_cases hz : h.toNat = 0
    · simp [hz]
      omega
    · have hge1 : 1 ≤ h.toNat := Nat.pos_of_ne_zero hz
      have hsub : (2 ^ 64 - 1 + h.toNat) % 2 ^ 64 = h.toNat - 1 := by omega
      rw [hsub]
      omega
  · have hhNat : 2 ^ 63 ≤ h.toNat := toNat_ge_half_of_msb_true hmsb
    have hhInt : h.toInt = (h.toNat : Int) - 2 ^ 64 := toInt_neg_eq_sub hmsb
    rw [hhInt]
    have hsub : (2 ^ 64 - 1 + h.toNat) % 2 ^ 64 = h.toNat - 1 := by omega
    rw [hsub]
    omega

/--
Contrapositive trap equivalence for handle bounds check (`jae ud2`):
trap is taken (`(h - 1#64).ult used = false`) iff `h.toInt ≤ 0 ∨ used.toInt < h.toInt`.
-/
theorem handleBoundsTrapEquiv (h used : Word) (hused : used.msb = false) :
    (h - 1#64).ult used = false ↔ (h.toInt ≤ 0 ∨ used.toInt < h.toInt) := by
  have heq := handleBoundsCheckEquiv h used hused
  cases hchk : (h - 1#64).ult used <;> rw [hchk] at heq
  · simp only [Bool.false_eq_true, false_iff] at heq
    constructor
    · intro _; omega
    · intro _; rfl
  · simp only [true_iff] at heq
    constructor
    · intro hfalse; contradiction
    · intro hbad; omega

theorem handleBoundsCheck_zero_false (used : Word) (hused : used.msb = false) :
    ((0#64 : Word) - 1#64).ult used = false := by
  rw [handleBoundsTrapEquiv 0#64 used hused]
  left
  simp [BitVec.toInt_zero]

theorem handleBoundsCheck_neg_false (h used : Word) (hh : h.msb = true) (hused : used.msb = false) :
    (h - 1#64).ult used = false := by
  rw [handleBoundsTrapEquiv h used hused]
  left
  exact Int.le_of_lt (BitVec.toInt_neg_of_msb_true hh)

theorem handleBoundsCheck_int64Min_false (used : Word) (hused : used.msb = false) :
    ((0x8000000000000000#64 : Word) - 1#64).ult used = false := by
  apply handleBoundsCheck_neg_false _ used _ hused
  decide

/--
Unsigned single-compare zero-based index bounds check equivalence:
`cmp idx, len; jb ok / jae ud2` checks `idx.ult len`.
For non-negative `len` (`len.msb = false`), `idx.ult len = true ↔ (0 ≤ idx.toInt ∧ idx.toInt < len.toInt)`.
-/
theorem indexBoundsCheckEquiv (idx len : Word) (hlen : len.msb = false) :
    idx.ult len = true ↔ (0 ≤ idx.toInt ∧ idx.toInt < len.toInt) := by
  have hlenNat : len.toNat < 2 ^ 63 := toNat_lt_half_of_msb_false hlen
  have hlenInt : len.toInt = (len.toNat : Int) := toInt_nonneg_eq_toNat hlen
  have hidxLt : idx.toNat < 2 ^ 64 := idx.isLt
  rw [BitVec.ult_eq_decide, decide_eq_true_eq, hlenInt]
  cases hmsb : idx.msb
  · have hidxNat : idx.toNat < 2 ^ 63 := toNat_lt_half_of_msb_false hmsb
    have hidxInt : idx.toInt = (idx.toNat : Int) := toInt_nonneg_eq_toNat hmsb
    rw [hidxInt]
    omega
  · have hidxNat : 2 ^ 63 ≤ idx.toNat := toNat_ge_half_of_msb_true hmsb
    have hidxInt : idx.toInt = (idx.toNat : Int) - 2 ^ 64 := toInt_neg_eq_sub hmsb
    rw [hidxInt]
    omega

theorem indexBoundsTrapEquiv (idx len : Word) (hlen : len.msb = false) :
    idx.ult len = false ↔ (idx.toInt < 0 ∨ len.toInt ≤ idx.toInt) := by
  have heq := indexBoundsCheckEquiv idx len hlen
  cases hchk : idx.ult len <;> rw [hchk] at heq
  · simp only [Bool.false_eq_true, false_iff] at heq
    constructor
    · intro _; omega
    · intro _; rfl
  · simp only [true_iff] at heq
    constructor
    · intro hfalse; contradiction
    · intro hbad; omega

theorem indexBoundsCheck_neg_false (idx len : Word) (hidx : idx.msb = true) (hlen : len.msb = false) :
    idx.ult len = false := by
  rw [indexBoundsTrapEquiv idx len hlen]
  left
  exact BitVec.toInt_neg_of_msb_true hidx

/-- Negative witness: omitting the `used.msb = false` precondition breaks the equivalence. -/
theorem neg_handleBounds_signedOverflow_used :
    ∃ h used : Word,
      (h - 1#64).ult used = true ∧ ¬ (0 < h.toInt ∧ h.toInt ≤ used.toInt) := by
  refine ⟨1#64, 0x8000000000000000#64, ?_, ?_⟩ <;> decide

-- ============================================================================
-- Section 2: `OP-CMP` + `OP-BRZ` / `OP-BRNZ` Fusion Equivalence
-- ============================================================================

/-- SIR signed i64 comparison predicates (`seed/00-ns.kotoba`: `CC-EQ=1 .. CC-GE=5`). -/
inductive CmpPred where
  | eq
  | lt
  | gt
  | le
  | ge
  deriving DecidableEq, Repr

/-- x86_64 signed/equality conditional jump mnemonics emitted by fused `OP-CMP` + branch. -/
inductive JccOp where
  | je
  | jne
  | jl
  | jge
  | jg
  | jle
  deriving DecidableEq, Repr

/-- Relevant x86_64 RFLAGS bits set by `cmp a, b` (`a - b`). -/
structure CpuFlags where
  zf : Bool
  sf : Bool
  of : Bool
  deriving DecidableEq, Repr

/-- Flag state produced by x86_64 `cmp a, b` (`a - b`). -/
def cmpFlags (a b : Word) : CpuFlags :=
  { zf := (a - b) == 0#64
    sf := (a - b).msb
    of := (a.msb != b.msb) && ((a - b).msb != a.msb) }

/-- SIR predicate evaluation on 64-bit signed words. -/
def evalCmpPred (p : CmpPred) (a b : Word) : Bool :=
  match p with
  | .eq => a == b
  | .lt => BitVec.slt a b
  | .gt => BitVec.slt b a
  | .le => BitVec.sle a b
  | .ge => BitVec.sle b a

/-- x86_64 `Jcc` condition evaluation against `RFLAGS`. -/
def evalJcc (j : JccOp) (f : CpuFlags) : Bool :=
  match j with
  | .je => f.zf
  | .jne => !f.zf
  | .jl => f.sf != f.of
  | .jge => f.sf == f.of
  | .jg => !f.zf && (f.sf == f.of)
  | .jle => f.zf || (f.sf != f.of)

/-- Fused `Jcc` when branching on `OP-BRNZ` (condition is true). -/
def jccOfPred (p : CmpPred) : JccOp :=
  match p with
  | .eq => .je
  | .lt => .jl
  | .gt => .jg
  | .le => .jle
  | .ge => .jge

/-- Fused negated `Jcc` when branching on `OP-BRZ` (condition is false). -/
def jccNotOfPred (p : CmpPred) : JccOp :=
  match p with
  | .eq => .jne
  | .lt => .jge
  | .gt => .jle
  | .le => .jg
  | .ge => .jl

/-- Unfused `setcc al; movzx rax, al` boolean materialization (`0#64` or `1#64`). -/
def materializeBool (b : Bool) : Word :=
  if b then 1#64 else 0#64

/-- Unfused `test rax, rax` zero flag (`ZF = 1` iff `v == 0#64`). -/
def testRaxZero (v : Word) : Bool :=
  (v &&& v) == 0#64

private theorem cmpFlags_zf_eq (a b : Word) : ((a - b) == 0#64) = (a == b) := by
  apply Bool.eq_iff_iff.2
  simp only [beq_iff_eq]
  constructor
  · intro h
    have hn : (a - b).toNat = (0#64 : Word).toNat := congrArg BitVec.toNat h
    have h0 : (0#64 : Word).toNat = 0 := rfl
    rw [BitVec.toNat_sub, h0] at hn
    have ha : a.toNat < 2 ^ 64 := a.isLt
    have hb : b.toNat < 2 ^ 64 := b.isLt
    apply BitVec.eq_of_toNat_eq
    omega
  · intro h
    subst h
    exact BitVec.sub_self a

private theorem bitvec_sub_toNat_cases (a b : Word) :
    (a - b).toNat = if b.toNat ≤ a.toNat then a.toNat - b.toNat else 2 ^ 64 + a.toNat - b.toNat := by
  have ha : a.toNat < 2 ^ 64 := a.isLt
  have hb : b.toNat < 2 ^ 64 := b.isLt
  rw [BitVec.toNat_sub]
  split <;> omega

private theorem cmpFlags_sf_bne_of_eq_slt (a b : Word) :
    ((a - b).msb != ((a.msb != b.msb) && ((a - b).msb != a.msb))) = BitVec.slt a b := by
  apply Bool.eq_iff_iff.2
  rw [BitVec.slt_eq_decide, decide_eq_true_eq]
  have haLt : a.toNat < 2 ^ 64 := a.isLt
  have hbLt : b.toNat < 2 ^ 64 := b.isLt
  have hsub := bitvec_sub_toNat_cases a b
  rw [BitVec.toInt_eq_msb_cond a, BitVec.toInt_eq_msb_cond b]
  cases ha : a.msb <;> cases hb : b.msb <;> cases hc : (a - b).msb <;> by_cases hle : b.toNat ≤ a.toNat
  all_goals
    try (have haN := toNat_lt_half_of_msb_false ha)
    try (have haN := toNat_ge_half_of_msb_true ha)
    try (have hbN := toNat_lt_half_of_msb_false hb)
    try (have hbN := toNat_ge_half_of_msb_true hb)
    try (have hcN := toNat_lt_half_of_msb_false hc; rw [hsub, if_pos hle] at hcN)
    try (have hcN := toNat_lt_half_of_msb_false hc; rw [hsub, if_neg hle] at hcN)
    try (have hcN := toNat_ge_half_of_msb_true hc; rw [hsub, if_pos hle] at hcN)
    try (have hcN := toNat_ge_half_of_msb_true hc; rw [hsub, if_neg hle] at hcN)
    simp only [Bool.bne_self_left, Bool.bne_self_right, Bool.false_bne, Bool.true_bne,
      Bool.and_false, Bool.and_true, Bool.false_and, Bool.true_and, bne_self_eq_false,
      Bool.bne_false, Bool.bne_true, Bool.not_false, Bool.not_true,
      Bool.false_eq_true, false_iff, true_iff, ↓reduceIte] at *
    omega

private theorem slt_swap_eq (a b : Word) :
    BitVec.slt b a = (!(a == b) && !(BitVec.slt a b)) := by
  apply Bool.eq_iff_iff.2
  simp only [BitVec.slt_eq_decide, decide_eq_true_eq, Bool.and_eq_true, Bool.not_eq_true',
    beq_eq_false_iff_ne, decide_eq_false_iff_not, ← BitVec.toInt_ne]
  omega

private theorem sle_eq_or (a b : Word) :
    BitVec.sle a b = ((a == b) || BitVec.slt a b) := by
  apply Bool.eq_iff_iff.2
  simp only [BitVec.sle_eq_decide, BitVec.slt_eq_decide, Bool.or_eq_true, decide_eq_true_eq,
    beq_iff_eq, ← BitVec.toInt_inj]
  omega

private theorem sle_swap_eq_not_slt (a b : Word) :
    BitVec.sle b a = !(BitVec.slt a b) := by
  apply Bool.eq_iff_iff.2
  simp only [BitVec.sle_eq_decide, BitVec.slt_eq_decide, decide_eq_true_eq,
    Bool.not_eq_true', decide_eq_false_iff_not]
  omega

private theorem bool_not_bne (x y : Bool) : (!(x != y)) = (x == y) := by
  cases x <;> cases y <;> rfl

/-- Core hardware flags correspondence across all 5 SIR comparison predicates. -/
theorem x86Flags_evalJcc_eq_evalCmpPred (p : CmpPred) (a b : Word) :
    evalJcc (jccOfPred p) (cmpFlags a b) = evalCmpPred p a b := by
  have hzf := cmpFlags_zf_eq a b
  have hslt := cmpFlags_sf_bne_of_eq_slt a b
  have hge : ((a - b).msb == ((a.msb != b.msb) && ((a - b).msb != a.msb))) = !(BitVec.slt a b) := by
    rw [← bool_not_bne, hslt]
  cases p
  · simp [jccOfPred, evalJcc, cmpFlags, evalCmpPred, hzf]
  · simp [jccOfPred, evalJcc, cmpFlags, evalCmpPred, hslt]
  · simp [jccOfPred, evalJcc, cmpFlags, evalCmpPred, hzf, hge, slt_swap_eq a b]
  · simp [jccOfPred, evalJcc, cmpFlags, evalCmpPred, hzf, hslt, sle_eq_or a b]
  · simp [jccOfPred, evalJcc, cmpFlags, evalCmpPred, hge, sle_swap_eq_not_slt a b]

/-- Negated `Jcc` correspondence for fused `OP-CMP` + `OP-BRZ`. -/
theorem x86Flags_evalJccNot_eq_not_evalCmpPred (p : CmpPred) (a b : Word) :
    evalJcc (jccNotOfPred p) (cmpFlags a b) = !(evalCmpPred p a b) := by
  have hzf := cmpFlags_zf_eq a b
  have hslt := cmpFlags_sf_bne_of_eq_slt a b
  have hge : ((a - b).msb == ((a.msb != b.msb) && ((a - b).msb != a.msb))) = !(BitVec.slt a b) := by
    rw [← bool_not_bne, hslt]
  cases p
  · simp [jccNotOfPred, evalJcc, cmpFlags, evalCmpPred, hzf]
  · simp [jccNotOfPred, evalJcc, cmpFlags, evalCmpPred, hge]
  · simp [jccNotOfPred, evalJcc, cmpFlags, evalCmpPred, hzf, hslt, slt_swap_eq a b,
      Bool.not_and, Bool.not_not]
  · simp [jccNotOfPred, evalJcc, cmpFlags, evalCmpPred, hzf, hge, sle_eq_or a b, Bool.not_or]
  · simp [jccNotOfPred, evalJcc, cmpFlags, evalCmpPred, hslt, sle_swap_eq_not_slt a b]

theorem testRaxZero_materializeBool (b : Bool) :
    testRaxZero (materializeBool b) = !b := by
  cases b <;> decide

/--
Master `OP-CMP` + `OP-BRNZ` fusion theorem:
direct flag-based conditional jump `jccOfPred p` equals unfused `setcc/movzx`
followed by `test rax, rax; jnz`.
-/
theorem cmpBrnzFusionEquiv (p : CmpPred) (a b : Word) :
    evalJcc (jccOfPred p) (cmpFlags a b) = !(testRaxZero (materializeBool (evalCmpPred p a b))) := by
  rw [x86Flags_evalJcc_eq_evalCmpPred, testRaxZero_materializeBool, Bool.not_not]

/--
Master `OP-CMP` + `OP-BRZ` fusion theorem:
direct flag-based conditional jump `jccNotOfPred p` equals unfused `setcc/movzx`
followed by `test rax, rax; jz`.
-/
theorem cmpBrzFusionEquiv (p : CmpPred) (a b : Word) :
    evalJcc (jccNotOfPred p) (cmpFlags a b) = testRaxZero (materializeBool (evalCmpPred p a b)) := by
  rw [x86Flags_evalJccNot_eq_not_evalCmpPred, testRaxZero_materializeBool]

-- Explicit per-predicate specializations for all 5 SIR comparison opcodes (`eq`, `lt`, `gt`, `le`, `ge`).

theorem cmpBrnzFusion_eq (a b : Word) :
    evalJcc .je (cmpFlags a b) = !(testRaxZero (materializeBool (evalCmpPred .eq a b))) :=
  cmpBrnzFusionEquiv .eq a b

theorem cmpBrnzFusion_lt (a b : Word) :
    evalJcc .jl (cmpFlags a b) = !(testRaxZero (materializeBool (evalCmpPred .lt a b))) :=
  cmpBrnzFusionEquiv .lt a b

theorem cmpBrnzFusion_gt (a b : Word) :
    evalJcc .jg (cmpFlags a b) = !(testRaxZero (materializeBool (evalCmpPred .gt a b))) :=
  cmpBrnzFusionEquiv .gt a b

theorem cmpBrnzFusion_le (a b : Word) :
    evalJcc .jle (cmpFlags a b) = !(testRaxZero (materializeBool (evalCmpPred .le a b))) :=
  cmpBrnzFusionEquiv .le a b

theorem cmpBrnzFusion_ge (a b : Word) :
    evalJcc .jge (cmpFlags a b) = !(testRaxZero (materializeBool (evalCmpPred .ge a b))) :=
  cmpBrnzFusionEquiv .ge a b

theorem cmpBrzFusion_eq (a b : Word) :
    evalJcc .jne (cmpFlags a b) = testRaxZero (materializeBool (evalCmpPred .eq a b)) :=
  cmpBrzFusionEquiv .eq a b

theorem cmpBrzFusion_lt (a b : Word) :
    evalJcc .jge (cmpFlags a b) = testRaxZero (materializeBool (evalCmpPred .lt a b)) :=
  cmpBrzFusionEquiv .lt a b

theorem cmpBrzFusion_gt (a b : Word) :
    evalJcc .jle (cmpFlags a b) = testRaxZero (materializeBool (evalCmpPred .gt a b)) :=
  cmpBrzFusionEquiv .gt a b

theorem cmpBrzFusion_le (a b : Word) :
    evalJcc .jg (cmpFlags a b) = testRaxZero (materializeBool (evalCmpPred .le a b)) :=
  cmpBrzFusionEquiv .le a b

theorem cmpBrzFusion_ge (a b : Word) :
    evalJcc .jl (cmpFlags a b) = testRaxZero (materializeBool (evalCmpPred .ge a b)) :=
  cmpBrzFusionEquiv .ge a b

/-- Branch target selection equivalence for both `BRZ` (`brz = true`) and `BRNZ` (`brz = false`). -/
def selectBranchTarget {α : Type} (cond : Bool) (brz : Bool) (taken fallthrough : α) : α :=
  let take := if brz then cond else !cond
  if take then taken else fallthrough

theorem evalFusedBranch_eq_unfused {α : Type} (p : CmpPred) (brz : Bool) (a b : Word)
    (taken fallthrough : α) :
    selectBranchTarget
      (evalJcc (if brz then jccNotOfPred p else jccOfPred p) (cmpFlags a b))
      true taken fallthrough =
    selectBranchTarget
      (testRaxZero (materializeBool (evalCmpPred p a b)))
      brz taken fallthrough := by
  cases brz
  · simp [selectBranchTarget, cmpBrnzFusionEquiv]
  · simp [selectBranchTarget, cmpBrzFusionEquiv]

/--
Negative witness: eliding boolean materialization is ONLY sound when the temporary
holding `OP-CMP`'s output is dead after the branch; if a consumer reads that temp
later, skipping `materializeBool` diverges from the unfused execution.
-/
theorem neg_fusion_live_temp_unsound :
    ∃ (p : CmpPred) (a b prevRax : Word),
      materializeBool (evalCmpPred p a b) ≠ prevRax := by
  refine ⟨.lt, 3#64, 5#64, 99#64, ?_⟩
  decide

-- ============================================================================
-- Section 3: Compact `OP-CONST` Sign-Extension & `xor eax, eax` Equivalence
-- ============================================================================

/--
Exact signed value preservation under x86_64 `movsxd` / `mov r64, imm32`
(`BitVec.signExtend 64`).
-/
theorem signExtend32_toInt (imm : BitVec 32) :
    (BitVec.signExtend 64 imm).toInt = imm.toInt :=
  BitVec.toInt_signExtend_of_le (by decide : 32 ≤ 64)

/--
When a 64-bit constant `v` fits in signed 32-bit range `[-2^31, 2^31)`,
encoding `OP-CONST v` as compact sign-extending `mov rax, imm32` reproduces `v` identically.
-/
theorem compactMovImm32_equiv (v : Word)
    (hlo : -(2 ^ 31 : Int) ≤ v.toInt) (hhi : v.toInt < (2 ^ 31 : Int)) :
    BitVec.signExtend 64 (v.truncate 32) = v := by
  apply BitVec.eq_of_toInt_eq
  rw [signExtend32_toInt, BitVec.truncate_eq_setWidth, BitVec.toInt_setWidth, Int.bmod_eq_emod]
  have hvLt : v.toNat < 2 ^ 64 := v.isLt
  have h232 : ((2 ^ 32 : Nat) : Int) = 4294967296 := rfl
  cases hmsb : v.msb
  · have hvN := toNat_lt_half_of_msb_false hmsb
    have hvI := toInt_nonneg_eq_toNat hmsb
    rw [hvI] at hlo hhi ⊢
    simp only [h232] at *
    split <;> omega
  · have hvN := toNat_ge_half_of_msb_true hmsb
    have hvI := toInt_neg_eq_sub hmsb
    rw [hvI] at hlo hhi ⊢
    simp only [h232] at *
    split <;> omega

/--
When a 64-bit constant `v` fits in unsigned 32-bit range `[0, 2^32)`,
encoding `OP-CONST v` as compact 32-bit `mov eax, imm32` (implicit zero-extension
to `rax`) reproduces `v` identically.
-/
theorem compactMovUImm32_equiv (v : Word) (h : v.toNat < 2 ^ 32) :
    BitVec.zeroExtend 64 (v.truncate 32) = v := by
  apply BitVec.eq_of_toNat_eq
  simp only [BitVec.zeroExtend_eq_setWidth, BitVec.truncate_eq_setWidth, BitVec.toNat_setWidth]
  have h1 : v.toNat % 2 ^ 32 = v.toNat := Nat.mod_eq_of_lt h
  rw [h1]
  have hv : v.toNat < 2 ^ 64 := v.isLt
  exact Nat.mod_eq_of_lt hv

/--
x86_64 `xor eax, eax` zero-idiom equivalence:
32-bit `xor` zeros `eax` AND implicitly zero-extends to 64-bit `rax = 0#64`
regardless of the prior 64-bit contents `r` of `rax`.
-/
theorem xorEaxEax_zero (r : Word) :
    BitVec.zeroExtend 64 (r.truncate 32 ^^^ r.truncate 32) = 0#64 := by
  rw [BitVec.xor_self]
  rfl

/-- Compact x86_64 `OP-CONST` instruction selection variants. -/
inductive CompactConstOp where
  | xorEaxEax
  | movImm32 (imm : BitVec 32)
  | movUImm32 (imm : BitVec 32)
  | movAbs64 (imm : Word)
  deriving DecidableEq, Repr

/-- Select the shortest exact x86_64 instruction for 64-bit constant `v`. -/
def emitCompactConst (v : Word) : CompactConstOp :=
  if v == 0#64 then
    .xorEaxEax
  else if v.toNat < 2 ^ 32 then
    .movUImm32 (v.truncate 32)
  else if -(2 ^ 31 : Int) ≤ v.toInt && v.toInt < (2 ^ 31 : Int) then
    .movImm32 (v.truncate 32)
  else
    .movAbs64 v

/-- Architectural semantics of `CompactConstOp` writing `rax`. -/
def evalCompactConst (op : CompactConstOp) (prevRax : Word) : Word :=
  match op with
  | .xorEaxEax => BitVec.zeroExtend 64 (prevRax.truncate 32 ^^^ prevRax.truncate 32)
  | .movImm32 imm => BitVec.signExtend 64 imm
  | .movUImm32 imm => BitVec.zeroExtend 64 imm
  | .movAbs64 imm => imm

/-- End-to-end soundness of compact `OP-CONST` instruction selection. -/
theorem emitCompactConst_sound (v prevRax : Word) :
    evalCompactConst (emitCompactConst v) prevRax = v := by
  unfold emitCompactConst
  split
  · rename_i hz
    simp only [beq_iff_eq] at hz
    subst hz
    exact xorEaxEax_zero prevRax
  · split
    · rename_i _ hu32
      exact compactMovUImm32_equiv v hu32
    · split
      · rename_i _ _ hs32
        simp only [Bool.and_eq_true, decide_eq_true_eq] at hs32
        exact compactMovImm32_equiv v hs32.1 hs32.2
      · rfl

/--
Negative witness: `0x80000000#64` (`2^31`) fits in unsigned 32-bit (`mov eax, imm32`)
but MUST NOT be emitted as sign-extended `mov rax, imm32` because `signExtend` flips
the upper 32 bits to `0xffffffff80000000#64`.
-/
theorem neg_signExtend32_outOfRange :
    BitVec.signExtend 64 ((0x80000000#64 : Word).truncate 32) ≠ 0x80000000#64 := by
  decide

-- Kernel-checked boundary examples across all three optimization families.

example : (1#64 - 1#64).ult 4#64 = true := by decide
example : (4#64 - 1#64).ult 4#64 = true := by decide
example : (0#64 - 1#64).ult 4#64 = false := by decide
example : (5#64 - 1#64).ult 4#64 = false := by decide
example : (0x8000000000000000#64 - 1#64).ult 0x7fffffffffffffff#64 = false := by decide

example : evalJcc (jccOfPred .lt) (cmpFlags (-5#64) 3#64) = true := by decide
example : evalJcc (jccNotOfPred .lt) (cmpFlags (-5#64) 3#64) = false := by decide
example : evalJcc (jccOfPred .gt) (cmpFlags 0x7fffffffffffffff#64 0x8000000000000000#64) = true := by decide
example : evalJcc (jccOfPred .ge) (cmpFlags (-7#64) (-7#64)) = true := by decide
example : evalJcc (jccNotOfPred .le) (cmpFlags 10#64 9#64) = true := by decide

example : emitCompactConst 0#64 = .xorEaxEax := by decide
example : emitCompactConst 0x80000000#64 = .movUImm32 0x80000000#32 := by decide
example : emitCompactConst (-1#64) = .movImm32 0xffffffff#32 := by decide
example : emitCompactConst 0x123456789abcdef0#64 = .movAbs64 0x123456789abcdef0#64 := by decide

-- Zero custom axioms verification via #guard_msgs.

/-- info: 'SirX86Peephole.handleBoundsCheckEquiv' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms handleBoundsCheckEquiv

/-- info: 'SirX86Peephole.indexBoundsCheckEquiv' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms indexBoundsCheckEquiv

/-- info: 'SirX86Peephole.x86Flags_evalJcc_eq_evalCmpPred' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms x86Flags_evalJcc_eq_evalCmpPred

/-- info: 'SirX86Peephole.cmpBrnzFusionEquiv' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms cmpBrnzFusionEquiv

/-- info: 'SirX86Peephole.cmpBrzFusionEquiv' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms cmpBrzFusionEquiv

/-- info: 'SirX86Peephole.evalFusedBranch_eq_unfused' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms evalFusedBranch_eq_unfused

/-- info: 'SirX86Peephole.signExtend32_toInt' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms signExtend32_toInt

/-- info: 'SirX86Peephole.compactMovImm32_equiv' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms compactMovImm32_equiv

/-- info: 'SirX86Peephole.xorEaxEax_zero' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms xorEaxEax_zero

/-- info: 'SirX86Peephole.emitCompactConst_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms emitCompactConst_sound

end SirX86Peephole
