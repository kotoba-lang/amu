# KOTOBA-964 / KOTOBA-965 · Verified `sir-i64-add` Native SIR Reconciliation & `x86_64-linux` Selfbuild Qualification

Date: `2026-12-13`  
Host: `Linux x86_64 7.0.0-38-generic` (`gad`, bare-metal KVM self-host node)  
Lean / Lake / SAT solver in normal native build, bootstrap, or runtime: **none (`false`)**  
C compiler / C loader / Node / JVM: **none (`false`)**

## Guarantee Scope Boundary

- **Guaranteed**: `SIR → SIR` semantics preservation for contiguous single-block `[CONST t x, CONST (t+1) y, BIN BOP-ADD t]` folding under `SirI64Add.rawAccepts` (`ruleId = sir-i64-add`, `ruleVersion = 1`, `specTag = 355b82d2cf6f152f`) and conservative local forward liveness (`lw-sfa-rhs-live?`).
- **Explicitly outside this proof & qualification**: graph reduction equivalence, `SIR → machine code` semantics preservation, and additional targets outside the `x86_64-linux` native selfhost path.

## KOTOBA-964 · Shared Specification, Correspondence Theorem & Native Verification

- **Single source of truth**: `proofs/sir-i64-add/rule-spec.json` (`specTag = 355b82d2cf6f152f`). KOTOBA-1078 moved it to [`proofs/constant-folding/rules.json`](../../../proofs/constant-folding/rules.json), entry `windows`, and `generate_rule.py` to [`proofs/generate_rules.py`](../../../proofs/generate_rules.py).
- **Generator & sync gate**: `python3 proofs/sir-i64-add/generate_rule.py --check` (`PASS_RULE_SPEC_SYNC`) verifies byte-exact generation into both `proofs/sir-i64-add/Fold.lean` and `seed/30-lower.kotoba`.
- **Lean 4.21.0 kernel check** (`lean -DwarningAsError=true Fold.lean`, SHA-256 verified release `6741444a63ee`):
  - `SirI64Add.rawAccepts_implies_accepts`, `SirI64Add.rawAccepts_sound`, `SirI64Add.rawAccepts_continuation_sound`: **0 warnings, 0 `sorry`/`admit`, axioms strictly `[propext, Quot.sound]`**.
- **Native `.kotoba` verification (`seed/tests/sir-i64-add-verify.kotoba` + `scripts/seed/check-sir-i64-add-verify.py`)**:
  - `8/8` native positive & negative tests passed (`checkDurationNs = 26,160 ns` ≈ `26.2 µs`):
    - Positive wrapping/overflow (`-1 + 1 = 0`, `INT64_MAX + 1 = INT64_MIN`, `40 + 2 = 42`) with `lw-interp` equivalence (`result = 42`, fuel unchanged).
    - `rhsLive = 1` preservation (`[CONST (t+1) y, CONST t sum]` emitted and verified when `t+1` is read after `BIN BOP-ADD t`).
    - Not-applicable (`(+ x 1)`, `BOP-SUB`, `OP-FUEL`, `OP-TRAP`) preserves original SIR verbatim (`inputSirId == outputSirId`).
    - Negative controls all rejected: mutated output sum (`+1`), mutated output opcode (`OP-BIN`), dropped live `rhs`, cross-sequence receipt mismatch, missing verification (`verified != accepted` / `passVerified = false`), corrupted 128-bit `receiptDigest`, existing receipt path refusal, and mutated compiler build (`lw-sfa-fold-sum` `+1` bug → fail-closed `exit 1`, `E3003`, no ELF written).

## KOTOBA-965 · `x86_64-linux` Native Selfbuild Qualification

Full machine-readable report: [`qualification.json`](qualification.json).

### Consecutive Selfbuild Fixed Point & Real Rule Applications

| Manifest | Generations | Fixed Point | Real Applications | Verified / Rejected | Not Applicable | `rhsDead` / `rhsLive` |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| `seed/FULL-MANIFEST` (61 modules) | `G1 → G2 → G3` | `G2 == G3 == bin/amu-linux-x86_64` (`75eba86b4293c4ed...`), `--sir-proof-receipt` byte-identical | **338** | **338 / 0** (100%) | 16,330 | 106 / 232 |
| `seed/X86_64-LINUX-SELFHOST-MANIFEST` (30 modules) | `S1 → S2 → S3` | `S1 == S2 == S3` (`1b336c49331b23a5...`) | **88** | **88 / 0** (100%) | 3,386 | 39 / 49 |

### Fail-Closed Negative Qualification Controls (`6/6` rejected)

- `appliedVerifiedMismatch` (`338 != 337`), `corruptedJson`, `corruptedDigest`, `missingReceipt`, `wrongSequenceReceipt`, `zeroApplications` (`0 < 1`): all failed closed.

### Same-Host, Same-Input Baseline (`origin/main` pinned `bin/amu-linux-x86_64`) vs Candidate (`G3`)

| Workload / Metric | Baseline | Candidate (`G3`) | Delta |
| --- | ---: | ---: | ---: |
| `FULL-MANIFEST` compile median (3 alternating runs) | `10.1086 s` | `10.2816 s` | `+0.1730 s` (`+1.7%` incl. SIR hash + verify) |
| `FULL-MANIFEST` ELF size / `:code-bytes` | `10,756,608 B` / `10,750,616 B` | `10,748,416 B` / `10,740,704 B` | **`-8,192 B` / `-9,912 B`** |
| `X86_64-LINUX-SELFHOST-MANIFEST` ELF / `:code-bytes` | `3,043,840 B` / `3,038,799 B` | `3,043,840 B` / `3,036,023 B` | **`0 B` / `-2,776 B`** |
| `seed/static-cases.json` (`24` cases) | `24/24` pass | `24/24` pass | **Exact result & `remainingFuel` parity** |
| `i64-add` 200k-iter benchmark (`8/8` folded) `:code-bytes` | `392,147 B` | `391,819 B` | **`-328 B`** |
| `i64-add` 200k-iter benchmark runtime median (7 runs) | `3.456 ms` | `2.764 ms` | **`1.25×` speedup** (exact result & fuel parity) |
| Arena (`:vector-descriptors`) | `4,194,304` | `4,194,304` | Unchanged |
| Hardening & Refusals (`seccomp`, `SIGSYS`, `SIGXCPU`, `SIGSEGV`, `E2`, `E2101`) | Pass | Pass | Exact parity |
