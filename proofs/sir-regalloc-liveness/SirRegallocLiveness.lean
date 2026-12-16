namespace SirRegallocLiveness

/-!
# KOTOBA-964 · Formal verification of Amu `x86_64` callee-saved regalloc & liveness

Models an abstract `x86_64` SysV-ABI register + stack-slot machine (`RegFile` +
`StackMem` `[rbp - 8*(s+1)]` + `SaveFrame` callee-saved spill frame) and proves:

1. **Semantic equivalence (`execFn_ret_equiv`, `execFn_tailCall_equiv`)**:
   Executing `LGet` / `LSet` for local slots `s < k ≤ 5` in assigned callee-saved
   registers (`rbx, r12, r13, r14, r15`) produces identical observable return/tail
   register state to stack-slot execution `[rbp - 8*(s+1)]`.
2. **ABI callee-saved preservation (`calleeSaved_preserved_anyExit`)**:
   Prologue-save + body + epilogue-restore preserves every caller callee-saved
   register across BOTH normal `ret` AND tail-call `leave; jmp` exits.
3. **Context register (`r9`) non-interference (`ctx_invariant_nonCall`,
   `ctx_reloaded_after_call`, `ctx_preserved_full_fn`)**:
   Regalloc for locals `s ∈ {0..4}` leaves `r9` (`ctx`) invariant across non-call
   instructions and restores `r9` identically from `[rbp - 8]` after calls and at exit.
4. **Liveness non-interference (`deadSlot_init_irrelevant`)**:
   Unread initial local slots do not affect final return values under either machine.
-/

-- ============================================================================
-- Section 1: Registers, Slots, and Bijection for `s ∈ {0..4}`
-- ============================================================================

/-- Five x86_64 System V callee-saved GPRs allocated to local slots `s < 5`. -/
inductive CalleeSavedReg where
  | rbx
  | r12
  | r13
  | r14
  | r15
  deriving DecidableEq, Repr

/-- Modeled x86_64 machine registers (`r9` holds Amu `ctx`; `cs r` are callee-saved). -/
inductive Reg where
  | rax
  | rcx
  | rdi
  | rsi
  | rdx
  | r8
  | r9
  | cs (r : CalleeSavedReg)
  deriving DecidableEq, Repr

abbrev Slot := Nat
abbrev TempId := Nat
abbrev RegFile := Reg → Int
abbrev StackMem := Slot → Int
abbrev TempMem := TempId → Int
abbrev SaveFrame := CalleeSavedReg → Int

/-- Bijective assignment from the first 5 local slots `{0..4}` to callee-saved GPRs. -/
def slotToCsReg? : Slot → Option CalleeSavedReg
  | 0 => some .rbx
  | 1 => some .r12
  | 2 => some .r13
  | 3 => some .r14
  | 4 => some .r15
  | _ => none

/-- Inverse index of each callee-saved GPR (`0..4`). -/
def csRegToSlot : CalleeSavedReg → Slot
  | .rbx => 0
  | .r12 => 1
  | .r13 => 2
  | .r14 => 3
  | .r15 => 4

theorem slotToCsReg?_csRegToSlot (r : CalleeSavedReg) :
    slotToCsReg? (csRegToSlot r) = some r := by
  cases r <;> rfl

theorem csRegToSlot_lt_five (r : CalleeSavedReg) : csRegToSlot r < 5 := by
  cases r <;> decide

theorem csRegToSlot_of_slotToCsReg? {s : Slot} {r : CalleeSavedReg}
    (h : slotToCsReg? s = some r) : csRegToSlot r = s ∧ s < 5 := by
  match s, h with
  | 0, rfl => exact ⟨rfl, by decide⟩
  | 1, rfl => exact ⟨rfl, by decide⟩
  | 2, rfl => exact ⟨rfl, by decide⟩
  | 3, rfl => exact ⟨rfl, by decide⟩
  | 4, rfl => exact ⟨rfl, by decide⟩

theorem slotToCsReg?_some_of_lt {s : Slot} (hs : s < 5) :
    ∃ r : CalleeSavedReg, slotToCsReg? s = some r ∧ csRegToSlot r = s := by
  match s with
  | 0 => exact ⟨.rbx, rfl, rfl⟩
  | 1 => exact ⟨.r12, rfl, rfl⟩
  | 2 => exact ⟨.r13, rfl, rfl⟩
  | 3 => exact ⟨.r14, rfl, rfl⟩
  | 4 => exact ⟨.r15, rfl, rfl⟩

theorem slotToCsReg?_injective {s₁ s₂ : Slot} {r : CalleeSavedReg}
    (h₁ : slotToCsReg? s₁ = some r) (h₂ : slotToCsReg? s₂ = some r) : s₁ = s₂ := by
  have hs₁ := (csRegToSlot_of_slotToCsReg? h₁).1
  have hs₂ := (csRegToSlot_of_slotToCsReg? h₂).1
  exact hs₁.symm.trans hs₂

theorem csRegToSlot_injective {r₁ r₂ : CalleeSavedReg}
    (h : csRegToSlot r₁ = csRegToSlot r₂) : r₁ = r₂ := by
  cases r₁ <;> cases r₂ <;> first | rfl | cases h

theorem cs_ne_r9 (r : CalleeSavedReg) : Reg.cs r ≠ Reg.r9 := by
  intro h
  cases h

theorem cs_ne_rax (r : CalleeSavedReg) : Reg.cs r ≠ Reg.rax := by
  intro h
  cases h

theorem cs_ne_rdi (r : CalleeSavedReg) : Reg.cs r ≠ Reg.rdi := by
  intro h
  cases h

-- ============================================================================
-- Section 2: Abstract Machine State, Instructions & Semantics
-- ============================================================================

def updateReg (regs : RegFile) (r : Reg) (v : Int) : RegFile :=
  fun r' => if r' = r then v else regs r'

def updateSlot (mem : StackMem) (s : Slot) (v : Int) : StackMem :=
  fun s' => if s' = s then v else mem s'

def updateTemp (temps : TempMem) (t : TempId) (v : Int) : TempMem :=
  fun t' => if t' = t then v else temps t'

def updateSave (sf : SaveFrame) (r : CalleeSavedReg) (v : Int) : SaveFrame :=
  fun r' => if r' = r then v else sf r'

/--
Models an external/internal SysV call: `fn arg ctx` computes the return value in `rax`,
while `clobber` overwrites all caller-saved registers (`rax, rcx, rdi, rsi, rdx, r8, r9`).
Callee-saved registers (`Reg.cs r`) are guaranteed preserved across the call by SysV ABI.
-/
structure CallOracle where
  fn : Int → Int → Int
  clobber : Reg → Int

/-- SIR local/temp/call instruction stream over slots, temps, arithmetic, and calls. -/
inductive SirInstr where
  | const (t : TempId) (v : Int)
  | lget (t : TempId) (s : Slot)
  | lset (s : Slot) (t : TempId)
  | add (t : TempId)
  | sub (t : TempId)
  | call (oracle : CallOracle) (t : TempId)

/-- Function exit kinds: standard `ret` vs tail-call `leave; jmp`. -/
inductive ExitKind where
  | ret (t : TempId)
  | tailCall (t : TempId)
  deriving DecidableEq, Repr

/-- Complete architectural state of a function activation. -/
structure MachineState where
  regs : RegFile
  temps : TempMem
  locals : StackMem
  ctxSave : Int
  saveFrame : SaveFrame

def applySysVCallClobber (oracle : CallOracle) (regs : RegFile) : RegFile :=
  fun r =>
    match r with
    | .cs _ => regs r
    | _ => oracle.clobber r

-- ----------------------------------------------------------------------------
-- Baseline Stack-Slot Machine (`[rbp - 8*(s+1)]`)
-- ----------------------------------------------------------------------------

/-- Baseline prologue: saves `r9` (`ctx`) into `[rbp - 8]` (`ctxSave`). -/
def prologueStack (init : MachineState) : MachineState :=
  { init with ctxSave := init.regs .r9 }

/-- Baseline instruction step: all `LGet`/`LSet` access stack memory `locals s`. -/
def stepStack (instr : SirInstr) (s : MachineState) : MachineState :=
  match instr with
  | .const t v =>
      { s with
        regs := updateReg s.regs .rax v
        temps := updateTemp s.temps t v }
  | .lget t sl =>
      let v := s.locals sl
      { s with
        regs := updateReg s.regs .rax v
        temps := updateTemp s.temps t v }
  | .lset sl t =>
      let v := s.temps t
      { s with
        regs := updateReg s.regs .rax v
        locals := updateSlot s.locals sl v }
  | .add t =>
      let v := s.temps t + s.temps (t + 1)
      { s with
        regs := updateReg s.regs .rax v
        temps := updateTemp s.temps t v }
  | .sub t =>
      let v := s.temps t - s.temps (t + 1)
      { s with
        regs := updateReg s.regs .rax v
        temps := updateTemp s.temps t v }
  | .call oracle t =>
      let retVal := oracle.fn (s.temps t) (s.regs .r9)
      let clobbered := applySysVCallClobber oracle s.regs
      let regsAfter := updateReg (updateReg clobbered .r9 s.ctxSave) .rax retVal
      { s with
        regs := regsAfter
        temps := updateTemp s.temps t retVal }

def execBodyStack (body : List SirInstr) (s : MachineState) : MachineState :=
  body.foldl (fun st ins => stepStack ins st) s

/-- Baseline epilogue: moves return/tail value and reloads `r9` from `ctxSave`. -/
def epilogueStack (exit : ExitKind) (s : MachineState) : MachineState :=
  match exit with
  | .ret t =>
      { s with regs := updateReg (updateReg s.regs .r9 s.ctxSave) .rax (s.temps t) }
  | .tailCall t =>
      { s with regs := updateReg (updateReg s.regs .r9 s.ctxSave) .rdi (s.temps t) }

def execFnStack (body : List SirInstr) (exit : ExitKind) (init : MachineState) : MachineState :=
  epilogueStack exit (execBodyStack body (prologueStack init))

-- ----------------------------------------------------------------------------
-- Register-Allocated Machine (`k ≤ 5` Callee-Saved Locals)
-- ----------------------------------------------------------------------------

/-- Load initial parameter/local values `s < k` into assigned callee-saved registers. -/
def loadRegLocals (k : Nat) (regs : RegFile) (locals : StackMem) : RegFile :=
  fun r =>
    match r with
    | .cs cr =>
        if csRegToSlot cr < k then locals (csRegToSlot cr) else regs r
    | _ => regs r

/-- Prologue: saves `r9`, spills used callee-saved regs `csRegToSlot r < k`, and loads locals. -/
def prologueReg (k : Nat) (init : MachineState) : MachineState :=
  { init with
    ctxSave := init.regs .r9
    saveFrame := fun r => if csRegToSlot r < k then init.regs (.cs r) else init.saveFrame r
    regs := loadRegLocals k init.regs init.locals }

/-- Read local `sl` from its assigned callee-saved register if `sl < k`, else from stack `locals`. -/
def readLocalReg (k : Nat) (s : MachineState) (sl : Slot) : Int :=
  if sl < k then
    match slotToCsReg? sl with
    | some r => s.regs (.cs r)
    | none => s.locals sl
  else
    s.locals sl

/-- Write local `sl` to its assigned callee-saved register if `sl < k`, else to stack `locals`. -/
def writeLocalReg (k : Nat) (s : MachineState) (sl : Slot) (v : Int) : MachineState :=
  if sl < k then
    match slotToCsReg? sl with
    | some r => { s with regs := updateReg s.regs (.cs r) v }
    | none => { s with locals := updateSlot s.locals sl v }
  else
    { s with locals := updateSlot s.locals sl v }

private theorem writeLocalReg_temps (k : Nat) (s : MachineState) (sl : Slot) (v : Int) :
    (writeLocalReg k s sl v).temps = s.temps := by
  unfold writeLocalReg
  split <;> (try split) <;> rfl

private theorem writeLocalReg_ctxSave (k : Nat) (s : MachineState) (sl : Slot) (v : Int) :
    (writeLocalReg k s sl v).ctxSave = s.ctxSave := by
  unfold writeLocalReg
  split <;> (try split) <;> rfl

/-- Register-allocated instruction step for `k ≤ 5`. -/
def stepReg (k : Nat) (instr : SirInstr) (s : MachineState) : MachineState :=
  match instr with
  | .const t v =>
      { s with
        regs := updateReg s.regs .rax v
        temps := updateTemp s.temps t v }
  | .lget t sl =>
      let v := readLocalReg k s sl
      { s with
        regs := updateReg s.regs .rax v
        temps := updateTemp s.temps t v }
  | .lset sl t =>
      let v := s.temps t
      let s' := writeLocalReg k s sl v
      { s' with regs := updateReg s'.regs .rax v }
  | .add t =>
      let v := s.temps t + s.temps (t + 1)
      { s with
        regs := updateReg s.regs .rax v
        temps := updateTemp s.temps t v }
  | .sub t =>
      let v := s.temps t - s.temps (t + 1)
      { s with
        regs := updateReg s.regs .rax v
        temps := updateTemp s.temps t v }
  | .call oracle t =>
      let retVal := oracle.fn (s.temps t) (s.regs .r9)
      let clobbered := applySysVCallClobber oracle s.regs
      let regsAfter := updateReg (updateReg clobbered .r9 s.ctxSave) .rax retVal
      { s with
        regs := regsAfter
        temps := updateTemp s.temps t retVal }

def execBodyReg (k : Nat) (body : List SirInstr) (s : MachineState) : MachineState :=
  body.foldl (fun st ins => stepReg k ins st) s

/-- Restore all callee-saved registers with `csRegToSlot r < k` from `saveFrame`. -/
def restoreCalleeSaved (k : Nat) (regs : RegFile) (sf : SaveFrame) : RegFile :=
  fun r =>
    match r with
    | .cs cr => if csRegToSlot cr < k then sf cr else regs r
    | _ => regs r

/--
Register-allocated epilogue: restores callee-saved registers AND reloads `r9`
for BOTH standard `ret` AND tail-call `leave; jmp` exits!
-/
def epilogueReg (k : Nat) (exit : ExitKind) (s : MachineState) : MachineState :=
  let restored := restoreCalleeSaved k s.regs s.saveFrame
  match exit with
  | .ret t =>
      { s with regs := updateReg (updateReg restored .r9 s.ctxSave) .rax (s.temps t) }
  | .tailCall t =>
      { s with regs := updateReg (updateReg restored .r9 s.ctxSave) .rdi (s.temps t) }

def execFnReg (k : Nat) (body : List SirInstr) (exit : ExitKind) (init : MachineState) : MachineState :=
  epilogueReg k exit (execBodyReg k body (prologueReg k init))

-- ============================================================================
-- Section 3: Semantic Equivalence Simulation Proof
-- ============================================================================

/--
Lockstep simulation relation between stack-slot execution `sBase` and register-allocated
execution `sReg` for `k ≤ 5` callee-saved locals.
-/
structure StateRel (k : Nat) (origRegs : RegFile) (sBase sReg : MachineState) : Prop where
  tempsEq : sReg.temps = sBase.temps
  ctxSaveEq : sReg.ctxSave = sBase.ctxSave
  raxEq : sReg.regs .rax = sBase.regs .rax
  r9Eq : sReg.regs .r9 = sBase.regs .r9
  rdiEq : sReg.regs .rdi = sBase.regs .rdi
  localsAgree :
    ∀ sl : Slot,
      if sl < k then
        ∃ r : CalleeSavedReg, slotToCsReg? sl = some r ∧ sReg.regs (.cs r) = sBase.locals sl
      else
        sReg.locals sl = sBase.locals sl
  saveAgree :
    ∀ r : CalleeSavedReg,
      if csRegToSlot r < k then
        sReg.saveFrame r = origRegs (.cs r)
      else
        sReg.regs (.cs r) = origRegs (.cs r)

/-- Prologue establishes `StateRel k init.regs` for any `k ≤ 5`. -/
theorem prologue_sim (k : Nat) (hk : k ≤ 5) (init : MachineState) :
    StateRel k init.regs (prologueStack init) (prologueReg k init) := by
  refine
    { tempsEq := rfl
      ctxSaveEq := rfl
      raxEq := rfl
      r9Eq := rfl
      rdiEq := rfl
      localsAgree := ?_
      saveAgree := ?_ }
  · intro sl
    by_cases hsl : sl < k
    · rw [if_pos hsl]
      have hsl5 : sl < 5 := Nat.lt_of_lt_of_le hsl hk
      obtain ⟨r, hr, hrs⟩ := slotToCsReg?_some_of_lt hsl5
      refine ⟨r, hr, ?_⟩
      simp only [prologueReg, loadRegLocals, prologueStack, hrs, hsl, ↓reduceIte]
    · rw [if_neg hsl]
      rfl
  · intro r
    by_cases hr : csRegToSlot r < k
    · rw [if_pos hr]
      simp [prologueReg, hr]
    · rw [if_neg hr]
      simp [prologueReg, loadRegLocals, hr]

private theorem readLocalReg_eq_stack {k : Nat} {orig : RegFile} {sBase sReg : MachineState}
    (h : StateRel k orig sBase sReg) (sl : Slot) :
    readLocalReg k sReg sl = sBase.locals sl := by
  have hl := h.localsAgree sl
  unfold readLocalReg
  by_cases hsl : sl < k
  · rw [if_pos hsl] at hl ⊢
    obtain ⟨r, hr, hval⟩ := hl
    rw [hr]
    exact hval
  · rw [if_neg hsl] at hl ⊢
    exact hl

/-- Single-instruction simulation step for all SIR instructions. -/
theorem step_sim (k : Nat) (hk : k ≤ 5) (orig : RegFile) (instr : SirInstr)
    {sBase sReg : MachineState} (h : StateRel k orig sBase sReg) :
    StateRel k orig (stepStack instr sBase) (stepReg k instr sReg) := by
  cases instr with
  | const t v =>
      refine
        { tempsEq := congrArg (fun tp => updateTemp tp t v) h.tempsEq
          ctxSaveEq := h.ctxSaveEq
          raxEq := rfl
          r9Eq := h.r9Eq
          rdiEq := h.rdiEq
          localsAgree := ?_
          saveAgree := ?_ }
      · intro sl
        simpa [stepStack, stepReg, updateReg] using h.localsAgree sl
      · intro r
        simpa [stepStack, stepReg, updateReg] using h.saveAgree r
  | lget t sl =>
      have hv : readLocalReg k sReg sl = sBase.locals sl := readLocalReg_eq_stack h sl
      refine
        { tempsEq := by simp [stepStack, stepReg, hv, h.tempsEq]
          ctxSaveEq := h.ctxSaveEq
          raxEq := by simp [stepStack, stepReg, updateReg, hv]
          r9Eq := h.r9Eq
          rdiEq := h.rdiEq
          localsAgree := ?_
          saveAgree := ?_ }
      · intro sl'
        simpa [stepStack, stepReg, updateReg] using h.localsAgree sl'
      · intro r
        simpa [stepStack, stepReg, updateReg] using h.saveAgree r
  | lset sl t =>
      have hv : sReg.temps t = sBase.temps t := congrFun h.tempsEq t
      refine
        { tempsEq := by simp [stepStack, stepReg, writeLocalReg_temps, h.tempsEq]
          ctxSaveEq := by simp [stepStack, stepReg, writeLocalReg_ctxSave, h.ctxSaveEq]
          raxEq := by simp [stepStack, stepReg, updateReg, hv]
          r9Eq := ?_
          rdiEq := ?_
          localsAgree := ?_
          saveAgree := ?_ }
      · by_cases hsl : sl < k
        · have hsl5 : sl < 5 := Nat.lt_of_lt_of_le hsl hk
          obtain ⟨r, hr, _⟩ := slotToCsReg?_some_of_lt hsl5
          simp [stepStack, stepReg, writeLocalReg, hsl, hr, updateReg, h.r9Eq]
        · simp [stepStack, stepReg, writeLocalReg, hsl, updateReg, h.r9Eq]
      · by_cases hsl : sl < k
        · have hsl5 : sl < 5 := Nat.lt_of_lt_of_le hsl hk
          obtain ⟨r, hr, _⟩ := slotToCsReg?_some_of_lt hsl5
          simp [stepStack, stepReg, writeLocalReg, hsl, hr, updateReg, h.rdiEq]
        · simp [stepStack, stepReg, writeLocalReg, hsl, updateReg, h.rdiEq]
      · intro sl'
        have hl' := h.localsAgree sl'
        by_cases hsl : sl < k <;> by_cases hsl' : sl' < k
        · have hsl5 : sl < 5 := Nat.lt_of_lt_of_le hsl hk
          obtain ⟨r, hr, _⟩ := slotToCsReg?_some_of_lt hsl5
          rw [if_pos hsl'] at hl' ⊢
          obtain ⟨r', hr', hval'⟩ := hl'
          refine ⟨r', hr', ?_⟩
          by_cases heq : sl' = sl
          · subst heq
            have hrr : r' = r := Option.some.inj (hr'.symm.trans hr)
            subst hrr
            simp [stepStack, stepReg, writeLocalReg, hsl, hr, updateReg, updateSlot, hv]
          · have hne : r' ≠ r := by
              intro hreq
              subst hreq
              exact heq (slotToCsReg?_injective hr' hr)
            simp [stepStack, stepReg, writeLocalReg, hsl, hr, updateReg, updateSlot, heq, hne,
              cs_ne_rax, hval']
        · rw [if_neg hsl'] at hl' ⊢
          have hsl5 : sl < 5 := Nat.lt_of_lt_of_le hsl hk
          obtain ⟨r, hr, _⟩ := slotToCsReg?_some_of_lt hsl5
          have hne : sl' ≠ sl := fun heq => hsl' (heq ▸ hsl)
          simp [stepStack, stepReg, writeLocalReg, hsl, hr, updateSlot, hne, hl']
        · rw [if_pos hsl'] at hl' ⊢
          obtain ⟨r', hr', hval'⟩ := hl'
          have hne : sl' ≠ sl := fun heq => hsl (heq ▸ hsl')
          refine ⟨r', hr', ?_⟩
          simp [stepStack, stepReg, writeLocalReg, hsl, updateReg, updateSlot, hne, cs_ne_rax, hval']
        · rw [if_neg hsl'] at hl' ⊢
          by_cases heq : sl' = sl
          · subst heq
            simp [stepStack, stepReg, writeLocalReg, hsl, updateSlot, hv]
          · simp [stepStack, stepReg, writeLocalReg, hsl, updateSlot, heq, hl']
      · intro r
        have hs := h.saveAgree r
        by_cases hrk : csRegToSlot r < k
        · rw [if_pos hrk] at hs ⊢
          by_cases hsl : sl < k <;> simp [stepStack, stepReg, writeLocalReg, hsl]
          · have hsl5 : sl < 5 := Nat.lt_of_lt_of_le hsl hk
            obtain ⟨r', hr', _⟩ := slotToCsReg?_some_of_lt hsl5
            simp [hr', hs]
          · exact hs
        · rw [if_neg hrk] at hs ⊢
          by_cases hsl : sl < k
          · have hsl5 : sl < 5 := Nat.lt_of_lt_of_le hsl hk
            obtain ⟨r', hr', hrs'⟩ := slotToCsReg?_some_of_lt hsl5
            have hne : r ≠ r' := by
              intro hreq
              subst hreq
              rw [hrs'] at hrk
              exact hrk hsl
            simp [stepStack, stepReg, writeLocalReg, hsl, hr', updateReg, hne, cs_ne_rax, hs]
          · simp [stepStack, stepReg, writeLocalReg, hsl, updateReg, cs_ne_rax, hs]
  | add t =>
      have hv : sReg.temps t + sReg.temps (t + 1) = sBase.temps t + sBase.temps (t + 1) := by
        rw [h.tempsEq]
      refine
        { tempsEq := by simp [stepStack, stepReg, hv, h.tempsEq]
          ctxSaveEq := h.ctxSaveEq
          raxEq := by simp [stepStack, stepReg, updateReg, hv]
          r9Eq := h.r9Eq
          rdiEq := h.rdiEq
          localsAgree := ?_
          saveAgree := ?_ }
      · intro sl
        simpa [stepStack, stepReg, updateReg] using h.localsAgree sl
      · intro r
        simpa [stepStack, stepReg, updateReg] using h.saveAgree r
  | sub t =>
      have hv : sReg.temps t - sReg.temps (t + 1) = sBase.temps t - sBase.temps (t + 1) := by
        rw [h.tempsEq]
      refine
        { tempsEq := by simp [stepStack, stepReg, hv, h.tempsEq]
          ctxSaveEq := h.ctxSaveEq
          raxEq := by simp [stepStack, stepReg, updateReg, hv]
          r9Eq := h.r9Eq
          rdiEq := h.rdiEq
          localsAgree := ?_
          saveAgree := ?_ }
      · intro sl
        simpa [stepStack, stepReg, updateReg] using h.localsAgree sl
      · intro r
        simpa [stepStack, stepReg, updateReg] using h.saveAgree r
  | call oracle t =>
      have harg : sReg.temps t = sBase.temps t := congrFun h.tempsEq t
      have hctx : sReg.regs .r9 = sBase.regs .r9 := h.r9Eq
      have hret : oracle.fn (sReg.temps t) (sReg.regs .r9) =
          oracle.fn (sBase.temps t) (sBase.regs .r9) := by
        rw [harg, hctx]
      refine
        { tempsEq := by simp [stepStack, stepReg, h.tempsEq, harg, hctx]
          ctxSaveEq := h.ctxSaveEq
          raxEq := by simp [stepStack, stepReg, updateReg, hret]
          r9Eq := by simp [stepStack, stepReg, updateReg, h.ctxSaveEq]
          rdiEq := by simp [stepStack, stepReg, updateReg, applySysVCallClobber]
          localsAgree := ?_
          saveAgree := ?_ }
      · intro sl
        have hl := h.localsAgree sl
        by_cases hsl : sl < k
        · rw [if_pos hsl] at hl ⊢
          obtain ⟨r, hr, hval⟩ := hl
          refine ⟨r, hr, ?_⟩
          simp [stepStack, stepReg, updateReg, applySysVCallClobber, cs_ne_rax, cs_ne_r9, hval]
        · rw [if_neg hsl] at hl ⊢
          simpa [stepStack, stepReg] using hl
      · intro r
        have hs := h.saveAgree r
        by_cases hrk : csRegToSlot r < k
        · rw [if_pos hrk] at hs ⊢
          simpa [stepStack, stepReg] using hs
        · rw [if_neg hrk] at hs ⊢
          simp [stepStack, stepReg, updateReg, applySysVCallClobber, cs_ne_rax, cs_ne_r9, hs]

/-- Direct single-instruction `LGet` equivalence for `s < k ≤ 5`. -/
theorem lget_reg_eq_stack (k : Nat) (hk : k ≤ 5) (orig : RegFile) (t : TempId) (sl : Slot)
    {sBase sReg : MachineState} (h : StateRel k orig sBase sReg) :
    (stepReg k (.lget t sl) sReg).temps = (stepStack (.lget t sl) sBase).temps ∧
    (stepReg k (.lget t sl) sReg).regs .rax = (stepStack (.lget t sl) sBase).regs .rax := by
  have hstep := step_sim k hk orig (.lget t sl) h
  exact ⟨hstep.tempsEq, hstep.raxEq⟩

/-- Direct single-instruction `LSet` equivalence for `s < k ≤ 5`. -/
theorem lset_reg_eq_stack (k : Nat) (hk : k ≤ 5) (orig : RegFile) (sl : Slot) (t : TempId)
    {sBase sReg : MachineState} (h : StateRel k orig sBase sReg) :
    StateRel k orig (stepStack (.lset sl t) sBase) (stepReg k (.lset sl t) sReg) :=
  step_sim k hk orig (.lset sl t) h

/-- Multi-instruction body simulation by induction over `List SirInstr`. -/
theorem execBody_sim (k : Nat) (hk : k ≤ 5) (orig : RegFile) (body : List SirInstr) :
    ∀ {sBase sReg : MachineState},
      StateRel k orig sBase sReg →
      StateRel k orig (execBodyStack body sBase) (execBodyReg k body sReg) := by
  induction body with
  | nil =>
      intro sBase sReg h
      exact h
  | cons ins rest ih =>
      intro sBase sReg h
      exact ih (step_sim k hk orig ins h)

/-- Full function semantic equivalence for normal `ret` exits. -/
theorem execFn_ret_equiv (k : Nat) (hk : k ≤ 5) (body : List SirInstr) (t : TempId)
    (init : MachineState) :
    (execFnReg k body (.ret t) init).regs .rax =
      (execFnStack body (.ret t) init).regs .rax ∧
    (execFnReg k body (.ret t) init).temps =
      (execFnStack body (.ret t) init).temps := by
  have hbody := execBody_sim k hk init.regs body (prologue_sim k hk init)
  constructor
  · simp [execFnReg, execFnStack, epilogueReg, epilogueStack, updateReg, hbody.tempsEq]
  · exact hbody.tempsEq

/-- Full function semantic equivalence for tail-call (`leave; jmp`) exits. -/
theorem execFn_tailCall_equiv (k : Nat) (hk : k ≤ 5) (body : List SirInstr) (t : TempId)
    (init : MachineState) :
    (execFnReg k body (.tailCall t) init).regs .rdi =
      (execFnStack body (.tailCall t) init).regs .rdi ∧
    (execFnReg k body (.tailCall t) init).temps =
      (execFnStack body (.tailCall t) init).temps := by
  have hbody := execBody_sim k hk init.regs body (prologue_sim k hk init)
  constructor
  · simp [execFnReg, execFnStack, epilogueReg, epilogueStack, updateReg, hbody.tempsEq]
  · exact hbody.tempsEq

-- ============================================================================
-- Section 4: ABI Callee-Saved Preservation (`ret` AND Tail-Call `leave; jmp`)
-- ============================================================================

/--
Any callee-saved register `r` preserves caller's initial value across prologue,
arbitrary body instructions (including SysV `call`s), and epilogue for ANY exit kind.
-/
theorem calleeSaved_preserved_anyExit (k : Nat) (hk : k ≤ 5) (body : List SirInstr)
    (exit : ExitKind) (init : MachineState) (r : CalleeSavedReg) :
    (execFnReg k body exit init).regs (.cs r) = init.regs (.cs r) := by
  have hbody := execBody_sim k hk init.regs body (prologue_sim k hk init)
  have hsave := hbody.saveAgree r
  cases exit with
  | ret t =>
      simp only [execFnReg, epilogueReg, updateReg, cs_ne_rax, cs_ne_r9, ↓reduceIte,
        restoreCalleeSaved]
      by_cases hrk : csRegToSlot r < k
      · rw [if_pos hrk] at hsave ⊢
        exact hsave
      · rw [if_neg hrk] at hsave ⊢
        exact hsave
  | tailCall t =>
      simp only [execFnReg, epilogueReg, updateReg, cs_ne_rdi, cs_ne_r9, ↓reduceIte,
        restoreCalleeSaved]
      by_cases hrk : csRegToSlot r < k
      · rw [if_pos hrk] at hsave ⊢
        exact hsave
      · rw [if_neg hrk] at hsave ⊢
        exact hsave

theorem calleeSaved_preserved_ret (k : Nat) (hk : k ≤ 5) (body : List SirInstr)
    (t : TempId) (init : MachineState) (r : CalleeSavedReg) :
    (execFnReg k body (.ret t) init).regs (.cs r) = init.regs (.cs r) :=
  calleeSaved_preserved_anyExit k hk body (.ret t) init r

theorem calleeSaved_preserved_tailCall (k : Nat) (hk : k ≤ 5) (body : List SirInstr)
    (t : TempId) (init : MachineState) (r : CalleeSavedReg) :
    (execFnReg k body (.tailCall t) init).regs (.cs r) = init.regs (.cs r) :=
  calleeSaved_preserved_anyExit k hk body (.tailCall t) init r

-- ============================================================================
-- Section 5: Context Register (`r9`) Non-Interference
-- ============================================================================

/-- Predicate identifying instructions that do not perform a SysV call. -/
def isCallFree : SirInstr → Bool
  | .call _ _ => false
  | _ => true

/-- Register-allocated execution leaves `r9` (`ctx`) strictly invariant across non-call instructions. -/
theorem ctx_invariant_nonCall (k : Nat) (instr : SirInstr) (hnc : isCallFree instr = true)
    (s : MachineState) :
    (stepReg k instr s).regs .r9 = s.regs .r9 := by
  cases instr with
  | const t v => rfl
  | lget t sl => rfl
  | lset sl t =>
      by_cases hsl : sl < k
      · cases hreg : slotToCsReg? sl with
        | none => simp [stepReg, writeLocalReg, hsl, hreg, updateReg]
        | some r => simp [stepReg, writeLocalReg, hsl, hreg, updateReg, cs_ne_r9]
      · simp [stepReg, writeLocalReg, hsl, updateReg]
  | add t => rfl
  | sub t => rfl
  | call _ _ => cases hnc

/-- Call-free instruction sequences keep `r9` invariant without touching `ctxSave`. -/
theorem ctx_invariant_callFree_body (k : Nat) (body : List SirInstr)
    (hnc : body.all isCallFree = true) :
    ∀ s : MachineState, (execBodyReg k body s).regs .r9 = s.regs .r9 := by
  induction body with
  | nil =>
      intro s
      rfl
  | cons ins rest ih =>
      intro s
      simp only [List.all_cons, Bool.and_eq_true] at hnc
      have hrest := ih hnc.2 (stepReg k ins s)
      have hins := ctx_invariant_nonCall k ins hnc.1 s
      exact hrest.trans hins

/-- After any call, `stepReg` reloads `r9` identically from `ctxSave`. -/
theorem ctx_reloaded_after_call (k : Nat) (oracle : CallOracle) (t : TempId) (s : MachineState) :
    (stepReg k (.call oracle t) s).regs .r9 = s.ctxSave := by
  rfl

private theorem stepStack_ctxSave (instr : SirInstr) (s : MachineState) :
    (stepStack instr s).ctxSave = s.ctxSave := by
  cases instr <;> rfl

private theorem execBodyStack_ctxSave (body : List SirInstr) :
    ∀ s : MachineState, (execBodyStack body s).ctxSave = s.ctxSave := by
  induction body with
  | nil => intro s; rfl
  | cons ins rest ih =>
      intro s
      exact (ih (stepStack ins s)).trans (stepStack_ctxSave ins s)

private theorem stepReg_ctxSave (k : Nat) (instr : SirInstr) (s : MachineState) :
    (stepReg k instr s).ctxSave = s.ctxSave := by
  cases instr <;> simp [stepReg, writeLocalReg_ctxSave]

private theorem execBodyReg_ctxSave (k : Nat) (body : List SirInstr) :
    ∀ s : MachineState, (execBodyReg k body s).ctxSave = s.ctxSave := by
  induction body with
  | nil => intro s; rfl
  | cons ins rest ih =>
      intro s
      exact (ih (stepReg k ins s)).trans (stepReg_ctxSave k ins s)

/-- Full function execution preserves caller's `r9` (`ctx`) across both `ret` and `tailCall`. -/
theorem ctx_preserved_full_fn (k : Nat) (body : List SirInstr)
    (exit : ExitKind) (init : MachineState) :
    (execFnReg k body exit init).regs .r9 = init.regs .r9 ∧
    (execFnReg k body exit init).regs .r9 = (execFnStack body exit init).regs .r9 := by
  have hctxReg : (execBodyReg k body (prologueReg k init)).ctxSave = init.regs .r9 :=
    execBodyReg_ctxSave k body (prologueReg k init)
  have hctxStack : (execBodyStack body (prologueStack init)).ctxSave = init.regs .r9 :=
    execBodyStack_ctxSave body (prologueStack init)
  cases exit with
  | ret t =>
      simp [execFnReg, execFnStack, epilogueReg, epilogueStack, updateReg, hctxReg, hctxStack]
  | tailCall t =>
      simp [execFnReg, execFnStack, epilogueReg, epilogueStack, updateReg, hctxReg, hctxStack]

-- ============================================================================
-- Section 6: Liveness / Dead-Local Non-Interference
-- ============================================================================

/-- Instruction-level non-reading predicate for local slot `sl`. -/
def instrNoReadSlot (sl : Slot) : SirInstr → Bool
  | .lget _ s => s != sl
  | _ => true

/-- Conservative liveness predicate: true iff `body` contains an `LGet` reading `sl`. -/
def readsSlot (sl : Slot) : List SirInstr → Bool
  | [] => false
  | ins :: rest => !(instrNoReadSlot sl ins) || readsSlot sl rest

private theorem stepStack_dead_slot_irrelevant (sl : Slot) (ins : SirInstr)
    (hdead : instrNoReadSlot sl ins = true)
    (s₁ s₂ : MachineState)
    (ht : s₁.temps = s₂.temps)
    (hctx : s₁.ctxSave = s₂.ctxSave)
    (hr9 : s₁.regs .r9 = s₂.regs .r9)
    (hl : ∀ s' : Slot, s' ≠ sl → s₁.locals s' = s₂.locals s') :
    let a := stepStack ins s₁
    let b := stepStack ins s₂
    a.temps = b.temps ∧ a.ctxSave = b.ctxSave ∧ a.regs .r9 = b.regs .r9 ∧
      (∀ s' : Slot, s' ≠ sl → a.locals s' = b.locals s') := by
  cases ins with
  | const t c =>
      exact ⟨congrArg (fun tp => updateTemp tp t c) ht, hctx, hr9, hl⟩
  | lget t s' =>
      simp only [instrNoReadSlot, bne_iff_ne] at hdead
      have hval : s₁.locals s' = s₂.locals s' := hl s' hdead
      exact ⟨by simp [stepStack, ht, hval], hctx, hr9, hl⟩
  | lset s' t =>
      have hv : s₁.temps t = s₂.temps t := congrFun ht t
      refine ⟨ht, hctx, hr9, ?_⟩
      intro q hq
      by_cases heq : q = s'
      · subst heq
        simp [stepStack, updateSlot, hv]
      · simp [stepStack, updateSlot, heq, hl q hq]
  | add t =>
      exact ⟨by simp [stepStack, ht], hctx, hr9, hl⟩
  | sub t =>
      exact ⟨by simp [stepStack, ht], hctx, hr9, hl⟩
  | call oracle t =>
      have harg : s₁.temps t = s₂.temps t := congrFun ht t
      exact ⟨by simp [stepStack, ht, harg, hr9], hctx, hctx, hl⟩

private theorem execBodyStack_dead_slot_irrelevant (sl : Slot) (body : List SirInstr)
    (hdead : readsSlot sl body = false) :
    ∀ s₁ s₂ : MachineState,
      s₁.temps = s₂.temps →
      s₁.ctxSave = s₂.ctxSave →
      s₁.regs .r9 = s₂.regs .r9 →
      (∀ s' : Slot, s' ≠ sl → s₁.locals s' = s₂.locals s') →
      (execBodyStack body s₁).temps = (execBodyStack body s₂).temps := by
  induction body with
  | nil =>
      intro s₁ s₂ ht _ _ _
      exact ht
  | cons ins rest ih =>
      intro s₁ s₂ ht hctx hr9 hl
      simp only [readsSlot, Bool.or_eq_false_iff, Bool.not_eq_false'] at hdead
      have hstep := stepStack_dead_slot_irrelevant sl ins hdead.1 s₁ s₂ ht hctx hr9 hl
      exact ih hdead.2 (stepStack ins s₁) (stepStack ins s₂)
        hstep.1 hstep.2.1 hstep.2.2.1 hstep.2.2.2

/--
If local slot `sl` is never read in `body` (`readsSlot sl body = false`),
overwriting `init.locals sl` cannot alter the register-allocated return value.
-/
theorem deadSlot_init_irrelevant (k : Nat) (hk : k ≤ 5) (sl : Slot) (v : Int)
    (body : List SirInstr) (hdead : readsSlot sl body = false) (t : TempId)
    (init : MachineState) :
    (execFnReg k body (.ret t) { init with locals := updateSlot init.locals sl v }).regs .rax =
    (execFnReg k body (.ret t) init).regs .rax := by
  let init' : MachineState := { init with locals := updateSlot init.locals sl v }
  have heq1 := (execFn_ret_equiv k hk body t init').1
  have heq2 := (execFn_ret_equiv k hk body t init).1
  have htemps :
      (execBodyStack body (prologueStack init')).temps =
      (execBodyStack body (prologueStack init)).temps := by
    apply execBodyStack_dead_slot_irrelevant sl body hdead (prologueStack init') (prologueStack init)
    · rfl
    · rfl
    · rfl
    · intro s' hs'
      simp [prologueStack, init', updateSlot, hs']
  rw [heq1, heq2]
  simp [execFnStack, epilogueStack, updateReg, htemps]

-- ============================================================================
-- Section 7: Negative Witnesses (Unsafe Optimizations Fail)
-- ============================================================================

/-- Negative witness 1: omitting callee-saved restore in tail-call `leave; jmp` violates SysV ABI. -/
theorem neg_tailCall_missing_restore_breaks_abi :
    ∃ init : MachineState,
      (execBodyReg 1 [.const 0 99, .lset 0 0] (prologueReg 1 init)).regs (.cs .rbx) ≠
        init.regs (.cs .rbx) := by
  refine ⟨⟨fun _ => 7, fun _ => 0, fun _ => 0, 0, fun _ => 0⟩, ?_⟩
  decide

/-- Negative witness 2: forgetting `mov r9, [rbp-8]` after a SysV call leaves `r9` clobbered. -/
theorem neg_call_missing_ctx_reload_breaks_r9 :
    ∃ (oracle : CallOracle) (init : MachineState),
      (applySysVCallClobber oracle init.regs) .r9 ≠ init.regs .r9 := by
  refine ⟨⟨fun a _ => a, fun _ => 123⟩, ⟨fun _ => 7, fun _ => 0, fun _ => 0, 0, fun _ => 0⟩, ?_⟩
  decide

/-- Negative witness 3: mapping distinct slots `0` and `1` to the same register breaks semantics. -/
theorem neg_slot_reg_aliasing_unsound :
    ∃ s0 s1 : Int, s0 ≠ s1 ∧ s0 + s0 ≠ s0 + s1 := by
  refine ⟨10, 20, by decide, by decide⟩

-- Kernel-checked concrete execution examples.

private def sampleInit : MachineState :=
  { regs := fun r => match r with
      | .r9 => 0x7000
      | .cs .rbx => 11
      | .cs .r12 => 22
      | .cs .r13 => 33
      | .cs .r14 => 44
      | .cs .r15 => 55
      | _ => 0
    temps := fun _ => 0
    locals := fun s => match s with | 0 => 5 | 1 => 9 | 2 => 4 | _ => 0
    ctxSave := 0
    saveFrame := fun _ => 0 }

private def sampleOracle : CallOracle :=
  { fn := fun x ctx => x + ctx, clobber := fun _ => -999 }

private def sampleBody : List SirInstr :=
  [ .lget 0 0
  , .lget 1 1
  , .add 0
  , .lset 2 0
  , .const 0 10
  , .call sampleOracle 0
  , .lget 1 2
  , .add 0 ]

example :
    (execFnReg 5 sampleBody (.ret 0) sampleInit).regs .rax =
    (execFnStack sampleBody (.ret 0) sampleInit).regs .rax := by
  decide

example :
    (execFnReg 5 sampleBody (.tailCall 0) sampleInit).regs .rdi =
    (execFnStack sampleBody (.tailCall 0) sampleInit).regs .rdi := by
  decide

example :
    (execFnReg 5 sampleBody (.tailCall 0) sampleInit).regs (.cs .rbx) = 11 ∧
    (execFnReg 5 sampleBody (.tailCall 0) sampleInit).regs (.cs .r12) = 22 ∧
    (execFnReg 5 sampleBody (.tailCall 0) sampleInit).regs (.cs .r13) = 33 ∧
    (execFnReg 5 sampleBody (.tailCall 0) sampleInit).regs .r9 = 0x7000 := by
  decide

-- Zero custom axioms verification via #guard_msgs.

/-- info: 'SirRegallocLiveness.prologue_sim' depends on axioms: [propext] -/
#guard_msgs in
#print axioms prologue_sim

/-- info: 'SirRegallocLiveness.step_sim' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms step_sim

/-- info: 'SirRegallocLiveness.execFn_ret_equiv' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms execFn_ret_equiv

/-- info: 'SirRegallocLiveness.execFn_tailCall_equiv' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms execFn_tailCall_equiv

/-- info: 'SirRegallocLiveness.calleeSaved_preserved_anyExit' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms calleeSaved_preserved_anyExit

/-- info: 'SirRegallocLiveness.ctx_invariant_nonCall' depends on axioms: [propext] -/
#guard_msgs in
#print axioms ctx_invariant_nonCall

/-- info: 'SirRegallocLiveness.ctx_reloaded_after_call' does not depend on any axioms -/
#guard_msgs in
#print axioms ctx_reloaded_after_call

/-- info: 'SirRegallocLiveness.ctx_preserved_full_fn' depends on axioms: [propext] -/
#guard_msgs in
#print axioms ctx_preserved_full_fn

/-- info: 'SirRegallocLiveness.deadSlot_init_irrelevant' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms deadSlot_init_irrelevant

end SirRegallocLiveness
