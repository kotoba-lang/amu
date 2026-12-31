## ELI5
<!-- Explain in 2-3 plain sentences what changed, why it matters, and what is affected. -->

## Problem & Linked Issue
- Linear: `KOTOBA-XXXX` (Parent: `AWAI-XXXX`)
- Bot Item / PR context: `#XXXX`
- Problem statement:

## Before / After
- Before:
- After:

## DesignDecision & OSDK Receipt
- `decisionId` / `inputsDigest` / winning option (when applicable):
- `VALIDATE_ONLY` -> `VALIDATE_AND_EXECUTE` receipt digest (when applicable):
- `dataEqualsAuthority: false` / `proposalOnly: true`

## Testing & Golden Journey
- [ ] `python3 scripts/evidence.py check` (no new files `> 100 kB`, tree `<= 150 MB`)
- [ ] `node scripts/static-ratchets.mts --check` (all 7 canonical ratchets)
- [ ] `node --test scripts/static-ratchets.test.mts`
- [ ] `node --test tools/perf-contract-amu.test.mts` (`perf-kotoba-compile-sir-kexe` N/10N contract)
- [ ] `node --test tools/*.test.mts`
- [ ] If `seed/` changed: `basilisp run -p scripts/seed scripts/seed/repin-all-pins.cljc -- --check` (`PASS_ALL_PINS_FIXED_POINT`, `sourceRevision: null`)
- [ ] Required CI checks green: `native-preflight`, `bootstrap-arm64`, `qualify-arm64`, `qualify-benchmark-arm`, `derive-x86_64`, `qualify-x86-shards`, `qualify-x86_64`, `qualify-benchmark-x86-factory`, `wasm32-browser target`, `Shared text / DOM / text-edit`, and `static-ratchets-and-perf-contract`
- AI assistance disclosure & verification summary:

## Performance Contract
- N / 10N operation count deltas (AST/SIR passes, file reads/writes, IR nodes, quadratic re-analyses):
- Unmeasured items (keep explicitly as `unmeasured`; never coerce to `0` or `pass`):

## Risk & Rollback
- Failure modes & residual risk:
- Rollback procedure (single command or PR revert target):
- `requiresOwner`: `false` / `true` (reason)

## Handan Scope
- Linear: `KOTOBA-XXXX` / Scope: `codex:KOTOBA-XXXX`
