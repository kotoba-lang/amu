import Init.Data.BitVec.Lemmas

namespace SirDceCfg

abbrev Word := BitVec 64
abbrev VarId := Nat
abbrev Env := VarId → Word

/-- SIR unary operations over 64-bit words. -/
inductive UnOp where
  | boolNot
  | bitNot
  deriving DecidableEq

/-- SIR total (non-trapping) i64 binary operations. -/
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

/-- SIR signed i64 comparison operations. -/
inductive CmpOp where
  | eq
  | lt
  | gt
  | le
  | ge
  deriving DecidableEq

/-- Pure SIR expression AST (guaranteed total and side-effect free). -/
inductive Expr where
  | const (v : Word)
  | var (x : VarId)
  | un (op : UnOp) (e : Expr)
  | bin (op : BinOp) (lhs rhs : Expr)
  | cmp (op : CmpOp) (lhs rhs : Expr)
  deriving DecidableEq

/-- Structured SIR CFG statement AST with pure bindings, branches, fuel, and traps. -/
inductive Stmt where
  | nop
  | assign (dst : VarId) (rhs : Expr)
  | seq (first second : Stmt)
  | branch (cond : Expr) (thenBr elseBr : Stmt)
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

def eval (stmt : Stmt) (s : State) : Outcome :=
  match stmt with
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

-- Observable bounded-environment equivalence relations.

/-- Two environments agree on all live variables in `live`. -/
def EnvEqOn (live : List VarId) (e1 e2 : Env) : Prop :=
  ∀ x, x ∈ live → e1 x = e2 x

/-- Two execution outcomes are indistinguishable on `live` (identical traps, fuel, and live vars). -/
def OutcomeEqOn (live : List VarId) : Outcome → Outcome → Prop
  | .ok s1, .ok s2 => s1.fuel = s2.fuel ∧ EnvEqOn live s1.env s2.env
  | .trapped t1 f1, .trapped t2 f2 => t1 = t2 ∧ f1 = f2
  | _, _ => False

theorem EnvEqOn.refl (live : List VarId) (e : Env) : EnvEqOn live e e :=
  fun _ _ => rfl

theorem EnvEqOn.symm {live : List VarId} {e1 e2 : Env} (h : EnvEqOn live e1 e2) :
    EnvEqOn live e2 e1 :=
  fun x hx => (h x hx).symm

theorem EnvEqOn.trans {live : List VarId} {e1 e2 e3 : Env}
    (h1 : EnvEqOn live e1 e2) (h2 : EnvEqOn live e2 e3) : EnvEqOn live e1 e3 :=
  fun x hx => (h1 x hx).trans (h2 x hx)

theorem EnvEqOn.mono {l1 l2 : List VarId} {e1 e2 : Env}
    (hsub : ∀ x, x ∈ l1 → x ∈ l2) (h : EnvEqOn l2 e1 e2) : EnvEqOn l1 e1 e2 :=
  fun x hx => h x (hsub x hx)

theorem OutcomeEqOn.refl (live : List VarId) (o : Outcome) : OutcomeEqOn live o o := by
  cases o with
  | ok s => exact ⟨rfl, EnvEqOn.refl live s.env⟩
  | trapped t f => exact ⟨rfl, rfl⟩

theorem OutcomeEqOn.trans {live : List VarId} {o1 o2 o3 : Outcome}
    (h1 : OutcomeEqOn live o1 o2) (h2 : OutcomeEqOn live o2 o3) : OutcomeEqOn live o1 o3 := by
  cases o1 <;> cases o2 <;> cases o3 <;> simp [OutcomeEqOn] at h1 h2 ⊢
  · exact ⟨h1.1.trans h2.1, h1.2.trans h2.2⟩
  · exact ⟨h1.1.trans h2.1, h1.2.trans h2.2⟩

-- Free variables of pure expressions and expression dependence lemma.

def exprVars : Expr → List VarId
  | .const _ => []
  | .var x => [x]
  | .un _ e => exprVars e
  | .bin _ l r => exprVars l ++ exprVars r
  | .cmp _ l r => exprVars l ++ exprVars r

theorem evalExpr_eq_of_envEqOn (e : Expr) {e1 e2 : Env}
    (h : EnvEqOn (exprVars e) e1 e2) : evalExpr e1 e = evalExpr e2 e := by
  induction e with
  | const v => rfl
  | var x =>
      exact h x (by simp [exprVars])
  | un op e ih =>
      simp only [evalExpr]
      rw [ih h]
  | bin op l r ihl ihr =>
      simp only [evalExpr]
      have hl : EnvEqOn (exprVars l) e1 e2 :=
        h.mono (fun x hx => by simp [exprVars, hx])
      have hr : EnvEqOn (exprVars r) e1 e2 :=
        h.mono (fun x hx => by simp [exprVars, hx])
      rw [ihl hl, ihr hr]
  | cmp op l r ihl ihr =>
      simp only [evalExpr]
      have hl : EnvEqOn (exprVars l) e1 e2 :=
        h.mono (fun x hx => by simp [exprVars, hx])
      have hr : EnvEqOn (exprVars r) e1 e2 :=
        h.mono (fun x hx => by simp [exprVars, hx])
      rw [ihl hl, ihr hr]

-- Backward liveness + Dead-Code Elimination + Unreachable-Branch Pruning pass.

/-- Check whether `x` appears in `live`. -/
def isLive (x : VarId) (live : List VarId) : Bool :=
  live.any (fun y => y == x)

private theorem isLive_eq_true_iff (x : VarId) (live : List VarId) :
    isLive x live = true ↔ x ∈ live := by
  unfold isLive
  simp only [List.any_eq_true, beq_iff_eq]
  constructor
  · rintro ⟨y, hy, rfl⟩; exact hy
  · intro hx; exact ⟨x, hx, rfl⟩

/-- Structured CFG sequence simplification after DCE on both halves. -/
def dceSeq (p' q' : Stmt) : Stmt :=
  match p', q' with
  | .trap code, _ => .trap code
  | .nop, q' => q'
  | p', .nop => p'
  | p', q' => .seq p' q'

/-- Backward liveness + DCE pass returning `(liveBefore, optimizedStmt)`.
    - Eliminates dead pure bindings (`assign dst rhs` when `dst ∉ liveAfter`).
    - Prunes unreachable branches on constant conditions (`.branch (.const v) t e`).
    - Collapses branches whose optimized arms are syntactically identical (including `.nop`).
    - Eliminates dead code after an unconditional `.trap` and dead pure bindings before a `.trap`.
    - Preserves all `.fuel` charges and reachable `.trap` sites. -/
def dce (liveAfter : List VarId) : Stmt → List VarId × Stmt
  | .nop => (liveAfter, .nop)
  | .assign dst rhs =>
      if isLive dst liveAfter then
        (exprVars rhs ++ liveAfter.filter (fun id => id != dst), .assign dst rhs)
      else
        (liveAfter, .nop)
  | .seq p q =>
      let (liveMid, q') := dce liveAfter q
      let (liveBefore, p') := dce liveMid p
      (liveBefore, dceSeq p' q')
  | .branch cond t e =>
      match cond with
      | .const v =>
          if v != 0 then dce liveAfter t else dce liveAfter e
      | _ =>
          let (liveT, t') := dce liveAfter t
          let (liveE, e') := dce liveAfter e
          if t' == e' then
            (liveT ++ liveE, t')
          else
            (exprVars cond ++ liveT ++ liveE, .branch cond t' e')
  | .fuel => (liveAfter, .fuel)
  | .trap code => ([], .trap code)

/-- Top-level DCE pass given the exit live-variable set `liveOut`. -/
def dcePass (liveOut : List VarId) (stmt : Stmt) : Stmt :=
  (dce liveOut stmt).2

-- Soundness proofs across arbitrary bounded state environments.

private theorem eval_dceSeq_eq (p' q' : Stmt) (s : State) :
    eval (dceSeq p' q') s = eval (.seq p' q') s := by
  unfold dceSeq
  split
  · simp [eval]
  · simp [eval]
  · simp only [eval]
    cases eval p' s <;> rfl
  · rfl

/-- Shared helper for non-constant branch DCE soundness. -/
private theorem dce_branch_nonconst_sound
    (cond : Expr) (t e : Stmt) (liveAfter : List VarId) (s1 s2 : State)
    (hfuel : s1.fuel = s2.fuel)
    (iht : ∀ (l : List VarId) (a b : State), a.fuel = b.fuel →
      EnvEqOn (dce l t).1 a.env b.env → OutcomeEqOn l (eval (dce l t).2 a) (eval t b))
    (ihe : ∀ (l : List VarId) (a b : State), a.fuel = b.fuel →
      EnvEqOn (dce l e).1 a.env b.env → OutcomeEqOn l (eval (dce l e).2 a) (eval e b))
    (henv : EnvEqOn
      (if ((dce liveAfter t).2 == (dce liveAfter e).2) = true
       then (dce liveAfter t).1 ++ (dce liveAfter e).1
       else exprVars cond ++ (dce liveAfter t).1 ++ (dce liveAfter e).1)
      s1.env s2.env) :
    OutcomeEqOn liveAfter
      (eval
        (if ((dce liveAfter t).2 == (dce liveAfter e).2) = true
         then (dce liveAfter t).2
         else .branch cond (dce liveAfter t).2 (dce liveAfter e).2)
        s1)
      (eval (.branch cond t e) s2) := by
  cases hte : ((dce liveAfter t).2 == (dce liveAfter e).2) with
  | true =>
      have heq : (dce liveAfter t).2 = (dce liveAfter e).2 := eq_of_beq hte
      simp only [hte, ↓reduceIte] at henv ⊢
      have htEnv : EnvEqOn (dce liveAfter t).1 s1.env s2.env :=
        henv.mono (fun y hy => by simp [hy])
      have heEnv : EnvEqOn (dce liveAfter e).1 s1.env s2.env :=
        henv.mono (fun y hy => by simp [hy])
      simp only [eval]
      by_cases hc : evalExpr s2.env cond != 0
      · simp only [hc, ↓reduceIte]
        exact iht liveAfter s1 s2 hfuel htEnv
      · simp only [hc, Bool.false_eq_true, ↓reduceIte]
        rw [heq]
        exact ihe liveAfter s1 s2 hfuel heEnv
  | false =>
      simp only [hte, Bool.false_eq_true, ↓reduceIte] at henv ⊢
      have hcEnv : EnvEqOn (exprVars cond) s1.env s2.env :=
        henv.mono (fun y hy => by simp [hy])
      have htEnv : EnvEqOn (dce liveAfter t).1 s1.env s2.env :=
        henv.mono (fun y hy => by simp [hy])
      have heEnv : EnvEqOn (dce liveAfter e).1 s1.env s2.env :=
        henv.mono (fun y hy => by simp [hy])
      have hcond : evalExpr s1.env cond = evalExpr s2.env cond :=
        evalExpr_eq_of_envEqOn cond hcEnv
      simp only [eval, hcond]
      by_cases hc : evalExpr s2.env cond != 0
      · simp only [hc, ↓reduceIte]
        exact iht liveAfter s1 s2 hfuel htEnv
      · simp only [hc, Bool.false_eq_true, ↓reduceIte]
        exact ihe liveAfter s1 s2 hfuel heEnv

/-- Core relational soundness theorem:
    if `s1` and `s2` have equal fuel and agree on the required input live set `(dce liveAfter stmt).1`,
    then running the DCE-optimized statement from `s1` and the original statement from `s2`
    yields indistinguishable outcomes on `liveAfter` (same trap/fuel or same live-out values). -/
theorem dce_rel_sound (stmt : Stmt) :
    ∀ (liveAfter : List VarId) (s1 s2 : State),
      s1.fuel = s2.fuel →
      EnvEqOn (dce liveAfter stmt).1 s1.env s2.env →
      OutcomeEqOn liveAfter (eval (dce liveAfter stmt).2 s1) (eval stmt s2) := by
  induction stmt with
  | nop =>
      intro liveAfter s1 s2 hfuel henv
      exact ⟨hfuel, henv⟩
  | assign dst rhs =>
      intro liveAfter s1 s2 hfuel henv
      simp only [dce] at henv ⊢
      split at henv
      · rename_i hlive
        simp only [hlive, ↓reduceIte, eval, OutcomeEqOn]
        refine ⟨hfuel, ?_⟩
        have hrhs : evalExpr s1.env rhs = evalExpr s2.env rhs :=
          evalExpr_eq_of_envEqOn rhs (henv.mono (fun x hx => by simp [hx]))
        intro x hx
        unfold Env.write
        by_cases hxd : x = dst
        · simp [hxd, hrhs]
        · have hxmem : x ∈ liveAfter.filter (fun id => id != dst) := by
            simp [hx, hxd]
          have hxe : s1.env x = s2.env x := henv x (by simp [hxmem])
          simp [hxd, hxe]
      · rename_i hdead
        simp only [hdead, ↓reduceIte, eval, OutcomeEqOn]
        refine ⟨hfuel, ?_⟩
        intro x hx
        have hnotlive : dst ∉ liveAfter := by
          intro hmem
          have ht : isLive dst liveAfter = true := (isLive_eq_true_iff dst liveAfter).2 hmem
          exact hdead ht
        have hxd : x ≠ dst := fun heq => hnotlive (heq ▸ hx)
        simp [Env.write, hxd, henv x hx]
  | seq p q ihp ihq =>
      intro liveAfter s1 s2 hfuel henv
      simp only [dce] at henv ⊢
      rw [eval_dceSeq_eq]
      simp only [eval]
      have hp := ihp (dce liveAfter q).1 s1 s2 hfuel henv
      cases h1 : eval (dce (dce liveAfter q).1 p).2 s1 with
      | ok s1' =>
          cases h2 : eval p s2 with
          | ok s2' =>
              rw [h1, h2] at hp
              exact ihq liveAfter s1' s2' hp.1 hp.2
          | trapped t2 f2 =>
              rw [h1, h2] at hp
              exact False.elim hp
      | trapped t1 f1 =>
          cases h2 : eval p s2 with
          | ok s2' =>
              rw [h1, h2] at hp
              exact False.elim hp
          | trapped t2 f2 =>
              rw [h1, h2] at hp
              exact hp
  | branch cond t e iht ihe =>
      intro liveAfter s1 s2 hfuel henv
      cases cond with
      | const v =>
          simp only [dce] at henv ⊢
          cases hv : (v != 0) with
          | false =>
              simp only [hv, Bool.false_eq_true, ↓reduceIte] at henv ⊢
              simp only [eval, evalExpr, hv, Bool.false_eq_true, ↓reduceIte]
              exact ihe liveAfter s1 s2 hfuel henv
          | true =>
              simp only [hv, ↓reduceIte] at henv ⊢
              simp only [eval, evalExpr, hv, ↓reduceIte]
              exact iht liveAfter s1 s2 hfuel henv
      | var x =>
          simp only [dce, apply_ite Prod.fst, apply_ite Prod.snd] at henv ⊢
          exact dce_branch_nonconst_sound (.var x) t e liveAfter s1 s2 hfuel iht ihe henv
      | un op a =>
          simp only [dce, apply_ite Prod.fst, apply_ite Prod.snd] at henv ⊢
          exact dce_branch_nonconst_sound (.un op a) t e liveAfter s1 s2 hfuel iht ihe henv
      | bin op l r =>
          simp only [dce, apply_ite Prod.fst, apply_ite Prod.snd] at henv ⊢
          exact dce_branch_nonconst_sound (.bin op l r) t e liveAfter s1 s2 hfuel iht ihe henv
      | cmp op l r =>
          simp only [dce, apply_ite Prod.fst, apply_ite Prod.snd] at henv ⊢
          exact dce_branch_nonconst_sound (.cmp op l r) t e liveAfter s1 s2 hfuel iht ihe henv
  | fuel =>
      intro liveAfter s1 s2 hfuel henv
      simp only [dce, eval] at henv ⊢
      cases hf1 : s1.fuel with
      | zero =>
          have hf2 : s2.fuel = 0 := hfuel.symm.trans hf1
          simp [hf2, OutcomeEqOn]
      | succ n =>
          have hf2 : s2.fuel = n + 1 := hfuel.symm.trans hf1
          simp [hf2, OutcomeEqOn, henv]
  | trap code =>
      intro liveAfter s1 s2 hfuel _
      simp [dce, eval, OutcomeEqOn, hfuel]

/-- Pre-pass semantics == post-pass semantics on `liveOut` for any initial state `s`. -/
theorem dcePass_sound (liveOut : List VarId) (stmt : Stmt) (s : State) :
    OutcomeEqOn liveOut (eval (dcePass liveOut stmt) s) (eval stmt s) :=
  dce_rel_sound stmt liveOut s s rfl (EnvEqOn.refl _ s.env)

/-- Environment-explicit corollary: pre-pass == post-pass across arbitrary `(env, fuel)`. -/
theorem dcePass_env_sound (liveOut : List VarId) (stmt : Stmt) (env : Env) (fuel : Nat) :
    OutcomeEqOn liveOut (eval (dcePass liveOut stmt) ⟨env, fuel⟩) (eval stmt ⟨env, fuel⟩) :=
  dcePass_sound liveOut stmt ⟨env, fuel⟩

/-- Iterating `dcePass` preserves observable semantics on `liveOut`. -/
theorem dcePass_iter_sound (liveOut : List VarId) (stmt : Stmt) (s : State) :
    OutcomeEqOn liveOut (eval (dcePass liveOut (dcePass liveOut stmt)) s) (eval stmt s) :=
  (dcePass_sound liveOut (dcePass liveOut stmt) s).trans (dcePass_sound liveOut stmt s)

-- Positive witnesses (decidable syntactic transformations verified by Lean kernel).

-- 1. Chained dead pure bindings (`t1 := x + 1; t2 := t1 * 2; out := y`) eliminated to `out := y`.
private def progDeadChain : Stmt :=
  .seq (.assign 1 (.bin .add (.var 10) (.const 1)))
    (.seq (.assign 2 (.bin .mul (.var 1) (.const 2)))
      (.assign 0 (.var 11)))

example : dcePass [0] progDeadChain = .assign 0 (.var 11) := by decide

-- 2. Unreachable constant branch containing a trap is pruned cleanly.
private def progUnreachableTrap : Stmt :=
  .branch (.const 0)
    (.trap 99)
    (.assign 0 (.const 42))

example : dcePass [0] progUnreachableTrap = .assign 0 (.const 42) := by decide

private def progUnreachableElse : Stmt :=
  .branch (.const 1)
    (.assign 0 (.bin .add (.var 1) (.const 3)))
    (.trap 77)

example : dcePass [0] progUnreachableElse = .assign 0 (.bin .add (.var 1) (.const 3)) := by decide

-- 3. Branch whose arms only write dead pure bindings collapses to `.nop`.
private def progDeadBranch : Stmt :=
  .branch (.var 5)
    (.assign 1 (.const 10))
    (.assign 2 (.const 20))

example : dcePass [0] progDeadBranch = .nop := by decide

-- 4. Dead code after an unconditional trap and dead pure binding before a trap are both eliminated.
example : dcePass [0] (.seq (.trap 5) (.assign 0 (.const 1))) = .trap 5 := by decide
example : dcePass [0] (.seq (.assign 1 (.var 9)) (.trap 5)) = .trap 5 := by decide

-- 5. Fuel charge before a trap or live assignment is strictly preserved.
example : dcePass [0] (.seq .fuel (.trap 5)) = .seq .fuel (.trap 5) := by decide
example : dcePass [0] (.seq .fuel (.assign 0 (.var 1))) = .seq .fuel (.assign 0 (.var 1)) := by decide

-- Negative witness theorems: proving unsound DCE rewrites break observable semantics.

private def observeVar (x : VarId) : Outcome → Option Word
  | .ok s => some (s.env x)
  | .trapped _ _ => none

/-- Negative witness 1: eliminating a live assignment disagrees with original semantics. -/
theorem neg_drop_live_assign_unsound :
    ∃ s : State,
      observeVar 0 (eval .nop s) ≠
      observeVar 0 (eval (.assign 0 (.const 42)) s) := by
  refine ⟨⟨fun _ => 0, 1⟩, ?_⟩
  decide

/-- Negative witness 2: eliminating a `fuel` instruction breaks semantics when fuel is 0. -/
theorem neg_drop_fuel_unsound :
    ∃ s : State,
      observeVar 0 (eval (.assign 0 (.const 7)) s) ≠
      observeVar 0 (eval (.seq .fuel (.assign 0 (.const 7))) s) := by
  refine ⟨⟨fun _ => 0, 0⟩, ?_⟩
  decide

/-- Negative witness 3: eliminating a reachable `trap` breaks semantics. -/
theorem neg_drop_trap_unsound :
    ∃ s : State,
      observeVar 0 (eval .nop s) ≠
      observeVar 0 (eval (.trap 12) s) := by
  refine ⟨⟨fun _ => 0, 5⟩, ?_⟩
  decide

/-- Negative witness 4: pruning a non-constant branch breaks semantics on nonzero condition. -/
theorem neg_prune_live_branch_unsound :
    ∃ s : State,
      observeVar 0 (eval (.assign 0 (.const 2)) s) ≠
      observeVar 0 (eval (.branch (.var 1) (.assign 0 (.const 1)) (.assign 0 (.const 2))) s) := by
  refine ⟨⟨fun _ => 1, 5⟩, ?_⟩
  decide

-- Zero custom axioms verification via #guard_msgs.

/-- info: 'SirDceCfg.evalExpr_eq_of_envEqOn' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms evalExpr_eq_of_envEqOn

/-- info: 'SirDceCfg.dce_rel_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms dce_rel_sound

/-- info: 'SirDceCfg.dcePass_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms dcePass_sound

/-- info: 'SirDceCfg.dcePass_env_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms dcePass_env_sound

/-- info: 'SirDceCfg.dcePass_iter_sound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms dcePass_iter_sound

/-- info: 'SirDceCfg.neg_drop_live_assign_unsound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms neg_drop_live_assign_unsound

/-- info: 'SirDceCfg.neg_drop_fuel_unsound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms neg_drop_fuel_unsound

/-- info: 'SirDceCfg.neg_drop_trap_unsound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms neg_drop_trap_unsound

/-- info: 'SirDceCfg.neg_prune_live_branch_unsound' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms neg_prune_live_branch_unsound

end SirDceCfg
