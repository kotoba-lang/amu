namespace SirInlineCopy

/-!
# Facts used by inlining, register demotion and vector copy

Hand-written models. They are not generated from the compiler source, and no check compares them with it.

1. Renumbered slots and temps of an inlined function do not collide with the caller's, and stay above `c0`.
2. Moving a value from `rax` to `r10` (or to its stack slot) keeps every temp's value. A store and load of a slot can be
   dropped if the slot is dead.
3. Copying four words and then the rest equals copying all words.
-/

-- ============================================================================
-- Section 1: Inlining Slot/Temp Disjointness
-- ============================================================================

def remapLocal (callerNs calleeSlot : Nat) : Nat := callerNs + calleeSlot

def remapTemp (callerBase calleeTemp : Nat) : Nat := callerBase + calleeTemp

theorem inl_slot_disjoint (callerNs sCaller sCallee : Nat) (hcaller : sCaller < callerNs) :
    sCaller ≠ remapLocal callerNs sCallee := by
  unfold remapLocal
  omega

theorem inl_temp_disjoint (cb tLive tCallee : Nat) (hlive : tLive < cb) :
    tLive ≠ remapTemp cb tCallee := by
  unfold remapTemp
  omega

theorem inl_c0_margin (ns cb calleeNs calleeDp dp : Nat)
    (hbudget : cb + calleeNs + calleeDp ≤ 46)
    (ht : ∀ t, t ≤ calleeDp → cb + calleeNs + t < 48) :
    ∀ t, t ≤ calleeDp →
      -8 * (4 + (ns : Int) + (if dp > 48 then dp else 48 : Nat)) <
      -8 * (2 + (ns : Int) + ((cb + calleeNs + t : Nat) : Int)) := by
  intro t hle
  have hm := ht t hle
  split <;> omega

theorem inl_temp_margin_of_budget (cb calleeNs calleeDp t : Nat)
    (hbudget : cb + calleeNs + calleeDp ≤ 46) (hle : t ≤ calleeDp) :
    cb + calleeNs + t < 48 := by
  omega

-- ============================================================================
-- Section 2: `RAX`/`R10` Demotion & Single-Use `OP-LSET + OP-LGET` Fusion
-- ============================================================================

structure DeferState where
  rax : Int
  r10 : Int
  temps : Nat → Option Int
  locals : Nat → Int
  raxTemp : Option Nat
  r10Temp : Option Nat

def readTemp (st : DeferState) (t : Nat) : Int :=
  if st.raxTemp = some t then st.rax
  else if st.r10Temp = some t then st.r10
  else (st.temps t).getD 0

def demoteRax (st : DeferState) : DeferState :=
  match st.raxTemp with
  | none => st
  | some rt =>
      match st.r10Temp with
      | none => { st with r10 := st.rax, raxTemp := none, r10Temp := some rt }
      | some _ => { st with temps := fun t => if t = rt then some st.rax else st.temps t, raxTemp := none }

theorem demote_rax_r10_preserves (st : DeferState) (t : Nat)
    (hwf : ∀ r1, st.raxTemp = some r1 → st.r10Temp = some r1 → False) :
    readTemp (demoteRax st) t = readTemp st t := by
  unfold demoteRax readTemp
  cases hrax : st.raxTemp with
  | none =>
      simp [hrax]
  | some rt =>
      cases hr10 : st.r10Temp with
      | none =>
          simp only [hrax, hr10]
          by_cases ht : rt = t
          · subst ht; simp
          · have h1 : ¬ ((none : Option Nat) = some t) := by simp
            have h2 : ¬ ((some rt : Option Nat) = some t) := by simp [ht]
            simp [h1, h2]
      | some rt10 =>
          simp only [hrax, hr10]
          by_cases ht : rt = t
          · subst ht
            have hne : rt10 ≠ rt := fun heq => hwf rt hrax (by rw [← heq]; exact hr10)
            have hnot : ¬ ((some rt10 : Option Nat) = some rt) := by simp [hne]
            simp [hnot]
          · have h1 : ¬ ((none : Option Nat) = some t) := by simp
            have h2 : ¬ ((some rt : Option Nat) = some t) := by simp [ht]
            have h3 : t ≠ rt := Ne.symm ht
            simp only [h1, h2, ↓reduceIte]
            by_cases h10 : rt10 = t
            · subst h10; simp [h3]
            · have h4 : ¬ ((some rt10 : Option Nat) = some t) := by simp [h10]
              simp [h4, h3]

/-- Holds only when the rest of the program (`kont`) does not depend on slot `a` (`hdead`). That the compiler applies
the rewrite only then is assumed here, not proved. -/
theorem lset_lget_fuse_equiv (v : Int) (locals : Nat → Int) (a : Nat)
    (kont : Int → (Nat → Int) → Int)
    (hdead : ∀ locs1 locs2, (∀ s, s ≠ a → locs1 s = locs2 s) → kont v locs1 = kont v locs2) :
    kont ((fun s => if s = a then v else locals s) a) (fun s => if s = a then v else locals s) =
    kont v locals := by
  simp only [↓reduceIte]
  apply hdead
  intro s hs
  simp [hs]

-- ============================================================================
-- Section 3: Copying Four Words at a Time
-- ============================================================================

/-- Abstract word-by-word copy preserving all already-copied indices `< pos`. -/
def copyRange (src dst : Nat → Int) (start count : Nat) : Nat → Int :=
  fun i => if start ≤ i ∧ i < start + count then src i else dst i

/-- One 4-word copy step followed by the remaining words. Registers and overlapping memory are not modelled. -/
def sse2Copy4 (src dst : Nat → Int) (start rem : Nat) : Nat → Int :=
  if rem < 4 then
    copyRange src dst start rem
  else
    let d1 := copyRange src dst start 4
    copyRange src d1 (start + 4) (rem - 4)

theorem sse2_copy_split_equiv (src dst : Nat → Int) (start rem : Nat) :
    sse2Copy4 src dst start rem = copyRange src dst start rem := by
  funext j
  unfold sse2Copy4 copyRange
  by_cases hrem : rem < 4
  · simp [hrem]
  · simp only [hrem, ↓reduceIte]
    by_cases h1 : start + 4 ≤ j ∧ j < start + 4 + (rem - 4) <;>
    by_cases h2 : start ≤ j ∧ j < start + 4 <;>
    by_cases h3 : start ≤ j ∧ j < start + rem <;>
    simp [h1, h2, h3] <;> omega

theorem sse2_tail_step (src dst : Nat → Int) (start rem : Nat) (hrem : rem > 0) :
    copyRange src (copyRange src dst start 1) (start + 1) (rem - 1) =
    copyRange src dst start rem := by
  funext j
  unfold copyRange
  by_cases h0 : start ≤ j <;> by_cases h1 : j < start + rem <;> split <;> try split <;> omega

-- ============================================================================
-- Zero Custom Axioms Verification
-- ============================================================================

/-- info: 'SirInlineCopy.inl_slot_disjoint' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms inl_slot_disjoint

/-- info: 'SirInlineCopy.inl_temp_disjoint' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms inl_temp_disjoint

/-- info: 'SirInlineCopy.inl_c0_margin' depends on axioms: [propext, Quot.sound] -/
#guard_msgs in
#print axioms inl_c0_margin

/-- info: 'SirInlineCopy.demote_rax_r10_preserves' depends on axioms: [propext] -/
#guard_msgs in
#print axioms demote_rax_r10_preserves

/-- info: 'SirInlineCopy.sse2_copy_split_equiv' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms sse2_copy_split_equiv

end SirInlineCopy
