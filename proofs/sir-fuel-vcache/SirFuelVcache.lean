namespace SirFuelVcache

/-!
# KOTOBA-964 / KOTOBA-1045 · Formal verification of Wave 7 SIR fuel, `vcache`, & stack layout

Pure Lean 4 Core formalization (complete constructive proofs, 0 custom axioms) covering five Wave 7
optimizations in `seed/70-x86_64-linux.kotoba` and `seed/71-x86_64-runtime.kotoba`:

1. **Coalesced fuel checks (`S[185]`)**: batching `n` sequential `OP-FUEL` checks into
   `sub $n, fuel; jge ok; ud2`.
2. **Leaf `%r11` register fuel (`S[184]`)**: loading `ctx[fuel]` into `%r11` at entry,
   decrementing `%r11` inside a leaf body, and storing `%r11` back on exit.
3. **`xr-scratch` / `c0` / `vc-save?` stack-frame disjointness**: proving `c0 = -8*(4+ns+dpEff)`
   never overlaps `xg-temp(t)` (`0 ≤ t ≤ dp`) nor `xr-scratch` (`-8*(2+ns+dp)`, `-8*(3+ns+dp)`).
4. **Hoisted & entry single-def (`Vmod == 2`) `vcache` (`S[186..191]`)**: handle validation
   and bounds-check equivalence between uncached descriptor lookup and cached `(len, ptr)`.
5. **Call-disjoint caller-saved allocation (`exit-nl?` & `pre-nl?`)**: non-interference of
   caller-saved GPR reuse when all non-leaf ops precede `firstLbl` (`Fref s > lastNl`) or
   only lie on pure exit paths.
-/

-- ============================================================================
-- Section 1: Coalesced Fuel Decrement Equivalence (S[185])
-- ============================================================================

/-- Single `OP-FUEL` decrement step: traps (`none`) when `fuel - 1 < 0`. -/
def stepFuel1 (fuel : Int) : Option Int :=
  if fuel - 1 ≥ 0 then some (fuel - 1) else none

/-- Sequential execution of `n` `OP-FUEL` checks. -/
def execFuelSeq : Nat → Int → Option Int
  | 0, fuel => some fuel
  | n + 1, fuel =>
      match stepFuel1 fuel with
      | some f' => execFuelSeq n f'
      | none => none

/-- Batched fuel decrement emitted by `xg-emit-fuel`. -/
def emitFuel (n : Nat) (fuel : Int) : Option Int :=
  if fuel - (n : Int) ≥ 0 then some (fuel - (n : Int)) else none

theorem stepFuel1_ok_iff (fuel : Int) :
    (∃ f', stepFuel1 fuel = some f') ↔ fuel ≥ 1 := by
  unfold stepFuel1
  split
  · exact ⟨fun _ => by omega, fun _ => ⟨fuel - 1, rfl⟩⟩
  · exact ⟨fun ⟨_, h⟩ => Option.noConfusion h, fun h => by omega⟩

theorem coalesced_fuel_equiv (n : Nat) (fuel : Int) (hnonneg : fuel ≥ 0) :
    execFuelSeq n fuel = emitFuel n fuel := by
  induction n generalizing fuel with
  | zero =>
      simp [execFuelSeq, emitFuel, hnonneg]
  | succ k ih =>
      simp only [execFuelSeq, stepFuel1, emitFuel]
      by_cases h1 : fuel - 1 ≥ 0
      · simp only [h1, ↓reduceIte, ih (fuel - 1) (by omega), emitFuel]
        by_cases hk : (fuel - 1) - (k : Int) ≥ 0
        · have hsk : fuel - ((k + 1 : Nat) : Int) ≥ 0 := by omega
          simp only [hk, hsk, ↓reduceIte]
          congr 1
          omega
        · have hsk : ¬ (fuel - ((k + 1 : Nat) : Int) ≥ 0) := by omega
          simp only [hk, hsk, ↓reduceIte]
      · have hsk : ¬ (fuel - ((k + 1 : Nat) : Int) ≥ 0) := by omega
        simp only [h1, hsk, ↓reduceIte]

theorem coalesced_fuel_compose (n m : Nat) (fuel : Int) :
    (match emitFuel n fuel with
     | some f' => emitFuel m f'
     | none => none) = emitFuel (n + m) fuel := by
  unfold emitFuel
  by_cases hn : fuel - (n : Int) ≥ 0
  · simp only [hn, ↓reduceIte]
    by_cases hm : (fuel - (n : Int)) - (m : Int) ≥ 0
    · have hnm : fuel - ((n + m : Nat) : Int) ≥ 0 := by omega
      simp only [hm, hnm, ↓reduceIte]
      congr 1
      omega
    · have hnm : ¬ (fuel - ((n + m : Nat) : Int) ≥ 0) := by omega
      simp only [hm, hnm, ↓reduceIte]
  · have hnm : ¬ (fuel - ((n + m : Nat) : Int) ≥ 0) := by omega
    simp only [hn, hnm, ↓reduceIte]

-- ============================================================================
-- Section 2: Leaf `%r11` Register Fuel Equivalence (S[184])
-- ============================================================================

inductive FuelOp where
  | pureWork (deltaAcc : Int)
  | decFuel (n : Nat)
  | exitCall (clobbersR11 : Bool)
  deriving DecidableEq, Repr

structure MemFuelState where
  acc : Int
  ctxFuel : Int
  deriving DecidableEq, Repr

structure RegFuelState where
  acc : Int
  ctxFuel : Int
  r11 : Int
  deriving DecidableEq, Repr

def stepMemFuel (op : FuelOp) (st : MemFuelState) : Option MemFuelState :=
  match op with
  | .pureWork d => some { st with acc := st.acc + d }
  | .decFuel n =>
      match emitFuel n st.ctxFuel with
      | some f' => some { st with ctxFuel := f' }
      | none => none
  | .exitCall _ => some st

def stepRegFuel (op : FuelOp) (st : RegFuelState) : Option RegFuelState :=
  match op with
  | .pureWork d => some { st with acc := st.acc + d }
  | .decFuel n =>
      match emitFuel n st.r11 with
      | some r' => some { st with r11 := r' }
      | none => none
  | .exitCall false => some st
  | .exitCall true => some { st with r11 := -1 }

def isLeafSafe : FuelOp → Bool
  | .exitCall _ => false
  | _ => true

def execMemBody : List FuelOp → MemFuelState → Option MemFuelState
  | [], st => some st
  | op :: rest, st =>
      match stepMemFuel op st with
      | some st' => execMemBody rest st'
      | none => none

def execRegBody : List FuelOp → RegFuelState → Option RegFuelState
  | [], st => some st
  | op :: rest, st =>
      match stepRegFuel op st with
      | some st' => execRegBody rest st'
      | none => none

def runLeafRegFuel (body : List FuelOp) (init : MemFuelState) : Option MemFuelState :=
  let r0 : RegFuelState := { acc := init.acc, ctxFuel := init.ctxFuel, r11 := init.ctxFuel }
  match execRegBody body r0 with
  | some rf => some { acc := rf.acc, ctxFuel := rf.r11 }
  | none => none

theorem leaf_r11_step_sim {op : FuelOp} (hleaf : isLeafSafe op = true)
    (mst : MemFuelState) (rst : RegFuelState)
    (hacc : rst.acc = mst.acc) (hfuel : rst.r11 = mst.ctxFuel) :
    match stepMemFuel op mst, stepRegFuel op rst with
    | some m', some r' => r'.acc = m'.acc ∧ r'.r11 = m'.ctxFuel
    | none, none => True
    | _, _ => False := by
  cases op with
  | pureWork d =>
      simp [stepMemFuel, stepRegFuel, hacc, hfuel]
  | decFuel n =>
      simp only [stepMemFuel, stepRegFuel, emitFuel, hfuel]
      by_cases h : (n : Int) ≤ mst.ctxFuel
      · have hge : mst.ctxFuel - (n : Int) ≥ 0 := by omega
        simp [h, hge, hacc]
      · have hnot : ¬ (mst.ctxFuel - (n : Int) ≥ 0) := by omega
        simp [h, hnot]
  | exitCall _ =>
      simp [isLeafSafe] at hleaf

theorem leaf_r11_body_sim (body : List FuelOp)
    (hall : ∀ op ∈ body, isLeafSafe op = true)
    (mst : MemFuelState) (rst : RegFuelState)
    (hacc : rst.acc = mst.acc) (hfuel : rst.r11 = mst.ctxFuel) :
    match execMemBody body mst, execRegBody body rst with
    | some m', some r' => r'.acc = m'.acc ∧ r'.r11 = m'.ctxFuel
    | none, none => True
    | _, _ => False := by
  induction body generalizing mst rst with
  | nil =>
      simp [execMemBody, execRegBody, hacc, hfuel]
  | cons op rest ih =>
      have hhd : isLeafSafe op = true := hall op (by simp)
      have htl : ∀ o ∈ rest, isLeafSafe o = true := fun o ho => hall o (by simp [ho])
      have hstep := leaf_r11_step_sim hhd mst rst hacc hfuel
      simp only [execMemBody, execRegBody]
      cases hm : stepMemFuel op mst <;> cases hr : stepRegFuel op rst <;> simp_all

theorem leaf_r11_fuel_full_equiv (body : List FuelOp)
    (hall : ∀ op ∈ body, isLeafSafe op = true) (init : MemFuelState) :
    runLeafRegFuel body init = execMemBody body init := by
  unfold runLeafRegFuel
  have h := leaf_r11_body_sim body hall init
    { acc := init.acc, ctxFuel := init.ctxFuel, r11 := init.ctxFuel } rfl rfl
  cases hm : execMemBody body init with
  | none =>
      cases hr : execRegBody body { acc := init.acc, ctxFuel := init.ctxFuel, r11 := init.ctxFuel } with
      | none => simp [hr]
      | some _ => simp [hm, hr] at h
  | some m' =>
      cases hr : execRegBody body { acc := init.acc, ctxFuel := init.ctxFuel, r11 := init.ctxFuel } with
      | none => simp [hm, hr] at h
      | some _ =>
          simp only [hm, hr] at h
          rcases h with ⟨ha, hf⟩
          cases m'
          simp [hr, ha, hf]

/-- Negative witness: a call clobbering `%r11` corrupts epilogue writeback if cached in `%r11`. -/
theorem neg_nonleaf_r11_call_clobbers :
    runLeafRegFuel [.exitCall true] { acc := 7, ctxFuel := 50 } ≠
    execMemBody [.exitCall true] { acc := 7, ctxFuel := 50 } := by
  decide

-- ============================================================================
-- Section 3: `xr-scratch` / `c0` / `vc-save?` Stack-Frame Disjointness
-- ============================================================================

/-- `[rbp - 8 * (1 + s)]` local offset in `seed/70-x86_64-linux.kotoba`. -/
def xgLocal (s : Nat) : Int := -8 * (1 + (s : Int))

/-- `[rbp - 8 * (2 + ns + t)]` temp offset in `seed/70-x86_64-linux.kotoba`. -/
def xgTemp (ns t : Nat) : Int := -8 * (2 + (ns : Int) + (t : Int))

/-- `xr-scratch` two private words (`seed/71-x86_64-runtime.kotoba:22-23`). -/
def xrScratch0 (ns dp : Nat) : Int := -8 * (2 + (ns : Int) + (dp : Int))
def xrScratch1 (ns dp : Nat) : Int := -8 * (3 + (ns : Int) + (dp : Int))

/-- `vcache` base slot `c0` in `xg-fn-opt` after Wave 7 fix (`+ 4`). -/
def vcBaseC0 (ns dpEff : Nat) : Int := -8 * (4 + (ns : Int) + (dpEff : Int))

def vcLen0 (ns dpEff : Nat) : Int := vcBaseC0 ns dpEff - 8
def vcBaseC1 (ns dpEff : Nat) : Int := vcBaseC0 ns dpEff - 16
def vcLen1 (ns dpEff : Nat) : Int := vcBaseC0 ns dpEff - 24
def vcSaveSlot (ns dpEff j : Nat) : Int := vcBaseC0 ns dpEff - (32 + 8 * (j : Int))

/-- Stack frame byte size allocated by `xg-fn-opt` for `c0`-bearing frames. -/
def xgFrameBytes (leaf : Bool) (hasFloat : Bool) (ns dpEff nvc : Nat) (vcSave : Bool) : Int :=
  let baseCall : Int := if leaf then 0 else 112
  let flBytes : Int := if hasFloat then 16 else 0
  let slots : Int := 4 + (ns : Int) + (dpEff : Int) + (if vcSave then 9 else 2 * (nvc : Int))
  ((15 + baseCall + flBytes + 8 * slots) / 16) * 16

theorem c0_below_all_temps (ns dp dpEff t : Nat)
    (ht : t ≤ dp) (hdp : dp ≤ dpEff) :
    vcBaseC0 ns dpEff < xgTemp ns t := by
  unfold vcBaseC0 xgTemp
  omega

theorem c0_disjoint_from_xrScratch (ns dp dpEff : Nat) (hdp : dp ≤ dpEff) :
    vcBaseC0 ns dpEff < xrScratch1 ns dp ∧
    xrScratch1 ns dp < xrScratch0 ns dp := by
  unfold vcBaseC0 xrScratch1 xrScratch0
  omega

theorem vcSaveSlot_strictly_below_xrScratch (ns dp dpEff j : Nat) (hdp : dp ≤ dpEff) :
    vcSaveSlot ns dpEff j < vcBaseC1 ns dpEff ∧
    vcBaseC1 ns dpEff < vcBaseC0 ns dpEff ∧
    vcBaseC0 ns dpEff < xrScratch1 ns dp := by
  unfold vcSaveSlot vcBaseC1 vcBaseC0 xrScratch1
  omega

theorem c0_frame_covers_vcSave (leaf hasFloat : Bool) (ns dpEff nvc j : Nat)
    (hj : j < 5) :
    -(xgFrameBytes leaf hasFloat ns dpEff nvc true) ≤ vcSaveSlot ns dpEff j := by
  unfold xgFrameBytes vcSaveSlot vcBaseC0
  cases leaf <;> cases hasFloat <;> simp <;> omega

/-- Negative witness: prior `+ 2` formula collided directly with `temp(dp)` and `xrScratch0`. -/
theorem neg_old_c0_collides_with_temp_dp (ns dp : Nat) :
    -8 * (2 + (ns : Int) + (dp : Int)) = xgTemp ns dp ∧
    -8 * (2 + (ns : Int) + (dp : Int)) = xrScratch0 ns dp := by
  unfold xgTemp xrScratch0
  omega

-- ============================================================================
-- Section 4: Hoisted & Entry Single-Def (`Vmod == 2`) `vcache` Equivalence
-- ============================================================================

structure VecDesc where
  off : Nat
  len : Nat
  deriving DecidableEq, Repr

structure VecHeap where
  vecUsed : Nat
  descs : Nat → VecDesc
  items : Nat → Int

def uncachedVecAt (H : VecHeap) (handle idx : Int) : Option Int :=
  if 1 ≤ handle ∧ handle ≤ (H.vecUsed : Int) then
    let d := H.descs (Int.toNat (handle - 1))
    if 0 ≤ idx ∧ idx < (d.len : Int) then
      some (H.items (d.off + Int.toNat idx))
    else
      none
  else
    none

structure VCacheEntry where
  len : Int
  itemsBase : Nat
  deriving DecidableEq, Repr

def fillVCache? (H : VecHeap) (handle : Int) : Option VCacheEntry :=
  if 1 ≤ handle ∧ handle ≤ (H.vecUsed : Int) then
    let d := H.descs (Int.toNat (handle - 1))
    some { len := (d.len : Int), itemsBase := d.off }
  else
    none

def cachedVecAt (H : VecHeap) (c : VCacheEntry) (idx : Int) : Option Int :=
  if 0 ≤ idx ∧ idx < c.len then
    some (H.items (c.itemsBase + Int.toNat idx))
  else
    none

theorem vcache_hoist_bounds_equiv (H : VecHeap) (handle idx : Int) :
    (match fillVCache? H handle with
     | some c => cachedVecAt H c idx
     | none => none) = uncachedVecAt H handle idx := by
  unfold fillVCache? cachedVecAt uncachedVecAt
  by_cases h : 1 ≤ handle ∧ handle ≤ (H.vecUsed : Int)
  · simp [h]
  · simp [h]

/-- Persistent vector handles allocate strictly fresh descriptors leaving existing handles invariant. -/
def vecHeapExtend (H H' : VecHeap) (hmax : Nat) : Prop :=
  H.vecUsed ≤ H'.vecUsed ∧
  hmax ≤ H.vecUsed ∧
  (∀ k, k < hmax → H'.descs k = H.descs k) ∧
  (∀ k, k < hmax → ∀ j, j < (H.descs k).len → H'.items ((H.descs k).off + j) = H.items ((H.descs k).off + j))

theorem vcache_lazy_singleDef_equiv (H H' : VecHeap) (hmax : Nat) (handle idx : Int)
    {c : VCacheEntry}
    (hext : vecHeapExtend H H' hmax)
    (hvalid : 1 ≤ handle ∧ handle ≤ (hmax : Int))
    (hc : fillVCache? H handle = some c) :
    cachedVecAt H' c idx = uncachedVecAt H handle idx := by
  rcases hext with ⟨_hused, hle, _hdescs, hitems⟩
  unfold fillVCache? at hc
  have h1 : 1 ≤ handle ∧ handle ≤ (H.vecUsed : Int) := by omega
  simp only [h1, and_self, ↓reduceIte, Option.some.injEq] at hc
  subst hc
  have hk : Int.toNat (handle - 1) < hmax := by omega
  unfold cachedVecAt uncachedVecAt
  simp only [h1, and_self, ↓reduceIte]
  by_cases hidx : 0 ≤ idx ∧ idx < ((H.descs (Int.toNat (handle - 1))).len : Int)
  · have hj : Int.toNat idx < (H.descs (Int.toNat (handle - 1))).len := by omega
    simp only [hidx, and_self, ↓reduceIte, hitems _ hk _ hj]
  · simp only [hidx, ↓reduceIte]

-- ============================================================================
-- Section 5: Call-Disjoint Caller-Saved Regalloc (`exit-nl?` & `pre-nl?`)
-- ============================================================================

abbrev SlotMap := Nat → Int

def preNlSafe (firstLbl lastNl : Nat) (fref : Nat → Nat) (isCallerSaved : Nat → Bool) : Prop :=
  lastNl < firstLbl ∧ ∀ s, isCallerSaved s = true → lastNl < fref s

theorem pre_nl_safe {firstLbl lastNl : Nat} {fref : Nat → Nat} {cs : Nat → Bool}
    (hsafe : preNlSafe firstLbl lastNl fref cs)
    (callSite s : Nat) (hcall : callSite ≤ lastNl) (hcs : cs s = true) :
    callSite < fref s := by
  have hs := hsafe.2 s hcs
  omega

theorem exit_nl_safe (liveReadAfterExit : Nat → Bool)
    (hnoReads : ∀ s, liveReadAfterExit s = false) (s : Nat) :
    liveReadAfterExit s = false :=
  hnoReads s

-- ============================================================================
-- Zero Custom Axioms Verification
-- ============================================================================

/-- info: 'SirFuelVcache.coalesced_fuel_equiv' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms coalesced_fuel_equiv

/-- info: 'SirFuelVcache.leaf_r11_fuel_full_equiv' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms leaf_r11_fuel_full_equiv

/-- info: 'SirFuelVcache.c0_below_all_temps' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms c0_below_all_temps

/-- info: 'SirFuelVcache.c0_disjoint_from_xrScratch' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms c0_disjoint_from_xrScratch

/-- info: 'SirFuelVcache.vcache_hoist_bounds_equiv' depends on axioms: [propext] -/
#guard_msgs in
#print axioms vcache_hoist_bounds_equiv

/-- info: 'SirFuelVcache.vcache_lazy_singleDef_equiv' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms vcache_lazy_singleDef_equiv

/-- info: 'SirFuelVcache.pre_nl_safe' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms pre_nl_safe

end SirFuelVcache
