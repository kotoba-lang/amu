import Init.Data.BitVec.Lemmas

namespace SirConstFold

abbrev Word := BitVec 64
abbrev VarId := Nat
abbrev Env := VarId → Word

/-- SIR unary operations over 64-bit words (`seed/SIR`: `UOP-NOT`, `UOP-BITNOT`). -/
inductive UnOp where
  | boolNot
  | bitNot
  deriving DecidableEq

/-- SIR total i64 binary operations (`seed/SIR`: `BOP-ADD`..`BOP-SSHR`, excluding trapping `BOP-QUOT`). -/
inductive BinOp where
  | add
  | sub
  | mul
  | bitAnd
  | bitOr
  | bitXor
  | shl
  | ushr
  | sshr
  deriving DecidableEq

/-- SIR signed i64 comparison operations (`seed/SIR`: `CC-EQ`..`CC-GE`). -/
inductive CmpOp where
  | eq
  | lt
  | gt
  | le
  | ge
  deriving DecidableEq

/-- SIR expression AST over i64 arithmetic, comparison, and conditional selection. -/
inductive Expr where
  | const (v : Word)
  | var (x : VarId)
  | un (op : UnOp) (e : Expr)
  | bin (op : BinOp) (lhs rhs : Expr)
  | cmp (op : CmpOp) (lhs rhs : Expr)
  | ite (cond thenBr elseBr : Expr)
  deriving DecidableEq

/-- Structured SIR program AST with assignments, sequencing, branches, fuel charges, and traps. -/
inductive Prog where
  | nop
  | assign (dst : VarId) (rhs : Expr)
  | seq (first second : Prog)
  | branch (cond : Expr) (thenBr elseBr : Prog)
  | fuel
  | trap (code : Nat)
  deriving DecidableEq

inductive Trap where
  | exhausted
  | explicit (code : Nat)
  deriving DecidableEq

structure State where
  env : Env
  fuel : Nat

inductive Outcome where
  | ok (state : State)
  | trapped (trap : Trap) (fuel : Nat)

def Env.write (env : Env) (x : VarId) (v : Word) : Env :=
  fun id => if id = x then v else env id

def boolWord (b : Bool) : Word :=
  if b then 1 else 0

def evalUn (op : UnOp) (x : Word) : Word :=
  match op with
  | .boolNot => x ^^^ 1
  | .bitNot => ~~~x

def evalBin (op : BinOp) (x y : Word) : Word :=
  match op with
  | .add => x + y
  | .sub => x - y
  | .mul => x * y
  | .bitAnd => x &&& y
  | .bitOr => x ||| y
  | .bitXor => x ^^^ y
  | .shl => x <<< (y.toNat % 64)
  | .ushr => x >>> (y.toNat % 64)
  | .sshr => BitVec.sshiftRight x (y.toNat % 64)

def evalCmp (op : CmpOp) (x y : Word) : Word :=
  match op with
  | .eq => boolWord (x == y)
  | .lt => boolWord (BitVec.slt x y)
  | .gt => boolWord (BitVec.slt y x)
  | .le => boolWord (BitVec.sle x y)
  | .ge => boolWord (BitVec.sle y x)

def evalExpr (env : Env) : Expr → Word
  | .const v => v
  | .var x => env x
  | .un op e => evalUn op (evalExpr env e)
  | .bin op l r => evalBin op (evalExpr env l) (evalExpr env r)
  | .cmp op l r => evalCmp op (evalExpr env l) (evalExpr env r)
  | .ite c t e => if evalExpr env c != 0 then evalExpr env t else evalExpr env e

def eval (prog : Prog) (s : State) : Outcome :=
  match prog with
  | .nop => .ok s
  | .assign dst rhs => .ok { s with env := s.env.write dst (evalExpr s.env rhs) }
  | .seq p q =>
      match eval p s with
      | .ok s' => eval q s'
      | .trapped t f => .trapped t f
  | .branch cond t e =>
      if evalExpr s.env cond != 0 then eval t s else eval e s
  | .fuel =>
      match s.fuel with
      | 0 => .trapped .exhausted 0
      | n + 1 => .ok { s with fuel := n }
  | .trap code => .trapped (.explicit code) s.fuel

-- Helper word identities used by the constant-folding pass.

private theorem word_add_zero (x : Word) : x + 0 = x := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.toNat_add]
  have h0 : (0 : Word).toNat = 0 := rfl
  rw [h0, Nat.add_zero, Nat.mod_eq_of_lt x.isLt]

private theorem word_zero_add (x : Word) : 0 + x = x := by
  rw [BitVec.add_comm, word_add_zero]

private theorem word_sub_zero (x : Word) : x - 0 = x := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.toNat_sub]
  have h0 : (0 : Word).toNat = 0 := rfl
  rw [h0, Nat.sub_zero, Nat.add_comm, Nat.add_mod_right, Nat.mod_eq_of_lt x.isLt]

private theorem word_mul_zero (x : Word) : x * 0 = 0 := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.toNat_mul]
  have h0 : (0 : Word).toNat = 0 := rfl
  rw [h0, Nat.mul_zero, Nat.zero_mod]

private theorem word_zero_mul (x : Word) : 0 * x = 0 := by
  rw [BitVec.mul_comm, word_mul_zero]

private theorem word_mul_one (x : Word) : x * 1 = x := by
  apply BitVec.eq_of_toNat_eq
  rw [BitVec.toNat_mul]
  have h1 : (1 : Word).toNat = 1 := rfl
  rw [h1, Nat.mul_one, Nat.mod_eq_of_lt x.isLt]

private theorem word_one_mul (x : Word) : 1 * x = x := by
  rw [BitVec.mul_comm, word_mul_one]

private theorem word_and_zero (x : Word) : x &&& 0 = 0 :=
  BitVec.and_zero

private theorem word_zero_and (x : Word) : 0 &&& x = 0 :=
  BitVec.zero_and

private theorem word_or_zero (x : Word) : x ||| 0 = x :=
  BitVec.or_zero

private theorem word_zero_or (x : Word) : 0 ||| x = x :=
  BitVec.zero_or

private theorem word_xor_zero (x : Word) : x ^^^ 0 = x :=
  BitVec.xor_zero

private theorem word_zero_xor (x : Word) : 0 ^^^ x = x :=
  BitVec.zero_xor

private theorem word_shl_zero (x : Word) : x <<< ((0 : Word).toNat % 64) = x := by
  have h0 : (0 : Word).toNat % 64 = 0 := rfl
  rw [h0]
  exact BitVec.shiftLeft_zero x

private theorem word_ushr_zero (x : Word) : x >>> ((0 : Word).toNat % 64) = x := by
  have h0 : (0 : Word).toNat % 64 = 0 := rfl
  rw [h0]
  exact BitVec.ushiftRight_zero x

private theorem word_sshr_zero (x : Word) : BitVec.sshiftRight x ((0 : Word).toNat % 64) = x := by
  have h0 : (0 : Word).toNat % 64 = 0 := rfl
  rw [h0]
  exact BitVec.sshiftRight_zero

-- Constant-folding & dead-branch-elimination pass.

def foldBin (op : BinOp) (l r : Expr) : Expr :=
  match l, r with
  | .const x, .const y => .const (evalBin op x y)
  | x, .const 0 =>
      match op with
      | .add | .sub | .bitOr | .bitXor | .shl | .ushr | .sshr => x
      | .mul | .bitAnd => .const 0
  | .const 0, y =>
      match op with
      | .add | .bitOr | .bitXor => y
      | .mul | .bitAnd => .const 0
      | _ => .bin op (.const 0) y
  | x, .const 1 =>
      match op with
      | .mul => x
      | _ => .bin op x (.const 1)
  | .const 1, y =>
      match op with
      | .mul => y
      | _ => .bin op (.const 1) y
  | l, r => .bin op l r

def foldExpr : Expr → Expr
  | .const v => .const v
  | .var x => .var x
  | .un op e =>
      match foldExpr e with
      | .const v => .const (evalUn op v)
      | e' => .un op e'
  | .bin op l r => foldBin op (foldExpr l) (foldExpr r)
  | .cmp op l r =>
      match foldExpr l, foldExpr r with
      | .const x, .const y => .const (evalCmp op x y)
      | l', r' => .cmp op l' r'
  | .ite c t e =>
      let c' := foldExpr c
      let t' := foldExpr t
      let e' := foldExpr e
      match c' with
      | .const v => if v != 0 then t' else e'
      | _ => if t' == e' then t' else .ite c' t' e'

def foldSeq (p' q' : Prog) : Prog :=
  match p', q' with
  | .nop, q' => q'
  | p', .nop => p'
  | .trap code, _ => .trap code
  | p', q' => .seq p' q'

def foldPass : Prog → Prog
  | .nop => .nop
  | .assign dst rhs => .assign dst (foldExpr rhs)
  | .seq p q => foldSeq (foldPass p) (foldPass q)
  | .branch cond t e =>
      let c' := foldExpr cond
      let t' := foldPass t
      let e' := foldPass e
      match c' with
      | .const v => if v != 0 then t' else e'
      | _ => if t' == e' then t' else .branch c' t' e'
  | .fuel => .fuel
  | .trap code => .trap code

-- Semantics preservation proofs.

private theorem foldBin_sound (op : BinOp) (l r : Expr) (env : Env) :
    evalExpr env (foldBin op l r) = evalBin op (evalExpr env l) (evalExpr env r) := by
  unfold foldBin
  split
  · rfl
  · rename_i x _
    cases op <;> simp [evalExpr, evalBin, word_add_zero, word_sub_zero, word_mul_zero,
      word_and_zero, word_or_zero, word_xor_zero, word_shl_zero, word_ushr_zero, word_sshr_zero]
  · rename_i y _
    cases op <;> simp [evalExpr, evalBin, word_zero_add, word_zero_mul,
      word_zero_and, word_zero_or, word_zero_xor]
  · rename_i x _ _
    cases op <;> simp [evalExpr, evalBin, word_mul_one]
  · rename_i y _ _ _
    cases op <;> simp [evalExpr, evalBin, word_one_mul]
  · rfl

theorem foldExpr_sound (e : Expr) (env : Env) :
    evalExpr env (foldExpr e) = evalExpr env e := by
  induction e with
  | const v => rfl
  | var x => rfl
  | un op e ih =>
      simp only [foldExpr]
      split
      · rename_i v hv
        simp only [evalExpr, ← ih, hv]
      · rename_i e' _
        simp only [evalExpr, ih]
  | bin op l r ihl ihr =>
      simp only [foldExpr, foldBin_sound, ihl, ihr, evalExpr]
  | cmp op l r ihl ihr =>
      simp only [foldExpr]
      split
      · rename_i x y hx hy
        simp only [evalExpr, ← ihl, ← ihr, hx, hy]
      · rename_i l' r' _
        simp only [evalExpr, ihl, ihr]
  | ite c t e ihc iht ihe =>
      simp only [foldExpr]
      split
      · rename_i v hv
        by_cases hv0 : v = 0#64
        · simp [hv0, evalExpr, ← ihc, hv, ihe]
        · simp [hv0, evalExpr, ← ihc, hv, iht]
      · rename_i c' _
        by_cases hte : (foldExpr t == foldExpr e) = true
        · have heq : foldExpr t = foldExpr e := eq_of_beq hte
          simp [hte, evalExpr, ← iht, ← ihe, heq]
        · simp [hte, evalExpr, ihc, iht, ihe]

private theorem eval_seq_nop_right (p : Prog) (s : State) :
    eval (.seq p .nop) s = eval p s := by
  simp only [eval]
  cases eval p s <;> rfl

private theorem foldSeq_sound (p' q' : Prog) (s : State) :
    eval (foldSeq p' q') s = eval (.seq p' q') s := by
  unfold foldSeq
  split
  · simp [eval]
  · exact (eval_seq_nop_right _ s).symm
  · simp [eval]
  · rfl

theorem foldPass_sound (prog : Prog) (s : State) :
    eval (foldPass prog) s = eval prog s := by
  induction prog generalizing s with
  | nop => rfl
  | assign dst rhs =>
      simp only [foldPass, eval, foldExpr_sound]
  | seq p q ihp ihq =>
      simp only [foldPass, foldSeq_sound, eval, ihp s]
      cases eval p s with
      | ok s' => exact ihq s'
      | trapped t f => rfl
  | branch cond t e iht ihe =>
      simp only [foldPass]
      split
      · rename_i v hv
        have hc : evalExpr s.env cond = v := by
          rw [← foldExpr_sound cond s.env, hv]; rfl
        by_cases hv0 : v = 0#64
        · simp [hv0, eval, hc, ihe s]
        · simp [hv0, eval, hc, iht s]
      · rename_i c' _
        by_cases hte : (foldPass t == foldPass e) = true
        · have heq : foldPass t = foldPass e := eq_of_beq hte
          simp only [hte, ↓reduceIte, eval]
          by_cases hcond : evalExpr s.env cond = 0#64
          · simp [hcond, ← ihe s, ← heq]
          · simp [hcond, iht s]
        · simp [hte, eval, foldExpr_sound, iht s, ihe s]
  | fuel => rfl
  | trap code => rfl

/-- Environment-oriented corollary: `eval (foldPass prog) ⟨env, fuel⟩ = eval prog ⟨env, fuel⟩`. -/
theorem foldPass_env_sound (prog : Prog) (env : Env) (fuel : Nat) :
    eval (foldPass prog) ⟨env, fuel⟩ = eval prog ⟨env, fuel⟩ :=
  foldPass_sound prog ⟨env, fuel⟩

/-- Repeating `foldPass` preserves semantics. -/
theorem foldPass_iter_sound (prog : Prog) (s : State) :
    eval (foldPass (foldPass prog)) s = eval prog s := by
  rw [foldPass_sound, foldPass_sound]

-- Positive witnesses (decidable syntactic & semantic checks).

-- 1. Signed overflow wrap and multiplication wrap fold to exact BitVec 64 constants.
example : foldExpr (.bin .add (.const 0x7fffffffffffffff) (.const 1)) =
    .const 0x8000000000000000 := by decide
example : foldExpr (.bin .mul (.const 0xffffffffffffffff) (.const 2)) =
    .const 0xfffffffffffffffe := by decide

-- 2. Shift count modulo 64 folds identically to SIR `lslv`/`lsrv`/`asrv`.
example : foldExpr (.bin .shl (.const 1) (.const 65)) = .const 2 := by decide
example : foldExpr (.bin .sshr (.const 0xffffffffffffffff) (.const 4)) =
    .const 0xffffffffffffffff := by decide

-- 3. Signed comparisons treat -1 < 1 as true (1) and 1 < -1 as false (0).
example : foldExpr (.cmp .lt (.const (-1 : Word)) (.const 1)) = .const 1 := by decide
example : foldExpr (.cmp .lt (.const 1) (.const (-1 : Word))) = .const 0 := by decide

-- 4. Dead-branch elimination eliminates an unreachable trap on constant true/false branches.
private def progDeadTrapElse : Prog :=
  .branch (.cmp .lt (.const (-1 : Word)) (.const 1))
    (.assign 0 (.bin .add (.const 40) (.const 2)))
    (.trap 99)

example : foldPass progDeadTrapElse = .assign 0 (.const 42) := by decide

private def progDeadTrapThen : Prog :=
  .branch (.cmp .lt (.const 1) (.const (-1 : Word)))
    (.trap 77)
    (.assign 0 (.bin .add (.var 1) (.const 0)))

example : foldPass progDeadTrapThen = .assign 0 (.var 1) := by decide

-- 5. Algebraic folding eliminates `x * 0 + (y + 0)` down to `y`.
example : foldExpr (.bin .add (.bin .mul (.var 0) (.const 0)) (.bin .add (.var 1) (.const 0))) =
    .var 1 := by decide

-- 6. Dead code after an unconditional trap is eliminated; fuel before work is preserved.
example : foldPass (.seq (.trap 7) (.assign 0 (.const 1))) = .trap 7 := by decide
example : foldPass (.seq .fuel (.assign 0 (.bin .add (.const 1) (.const 2)))) =
    .seq .fuel (.assign 0 (.const 3)) := by decide

-- Negative witness theorems: proving unsound transformations are rejected by semantics.

private def observeVar (x : VarId) : Outcome → Option Word
  | .ok s => some (s.env x)
  | .trapped _ _ => none

/-- Negative witness 1: taking the wrong branch on `cond = 0` breaks semantics. -/
theorem neg_wrong_branch_unsound :
    ∃ s : State,
      observeVar 0 (eval (.assign 0 (.const 1)) s) ≠
      observeVar 0 (eval (.branch (.const 0) (.assign 0 (.const 1)) (.assign 0 (.const 2))) s) := by
  refine ⟨⟨fun _ => 0, 1⟩, ?_⟩
  decide

/-- Negative witness 2: dropping a `fuel` instruction breaks semantics when fuel is exhausted. -/
theorem neg_drop_fuel_unsound :
    ∃ s : State,
      observeVar 0 (eval (.assign 0 (.const 42)) s) ≠
      observeVar 0 (eval (.seq .fuel (.assign 0 (.const 42))) s) := by
  refine ⟨⟨fun _ => 0, 0⟩, ?_⟩
  decide

/-- Negative witness 3: folding signed `<` on `(-1, 1)` as unsigned `0` disagrees with `evalExpr`. -/
theorem neg_unsigned_cmp_unsound :
    ∃ env : Env,
      evalExpr env (.const 0) ≠
      evalExpr env (.cmp .lt (.const (-1 : Word)) (.const 1)) := by
  refine ⟨fun _ => 0, ?_⟩
  decide

/-- Negative witness 4: folding a live variable `var 0` to `const 0` disagrees on nonzero envs. -/
theorem neg_live_var_const_unsound :
    ∃ env : Env, evalExpr env (.const 0) ≠ evalExpr env (.var 0) := by
  refine ⟨fun _ => 1, ?_⟩
  decide

-- Zero custom axioms verification via #guard_msgs.

/-- info: 'SirConstFold.foldExpr_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms foldExpr_sound

/-- info: 'SirConstFold.foldPass_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms foldPass_sound

/-- info: 'SirConstFold.foldPass_env_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms foldPass_env_sound

/-- info: 'SirConstFold.foldPass_iter_sound' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms foldPass_iter_sound

/-- info: 'SirConstFold.neg_wrong_branch_unsound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms neg_wrong_branch_unsound

/-- info: 'SirConstFold.neg_drop_fuel_unsound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms neg_drop_fuel_unsound

/-- info: 'SirConstFold.neg_unsigned_cmp_unsound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms neg_unsigned_cmp_unsound

/-- info: 'SirConstFold.neg_live_var_const_unsound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms neg_live_var_const_unsound

end SirConstFold
