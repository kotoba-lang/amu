# KOTOBA-204 — Native CDCI Bootstrap Gate Receipt

**Ticket**: KOTOBA-204
**Owner item**: #816
**Linear**: https://linear.app/kotobalabs/issue/KOTOBA-204
**Date**: 2026-12-09
**Fixed SHA**: `90536bf9841642e4d73cb12e720e2306f707d85c`
**Evidence tier**: exact-head-ci

## Summary

Both KOTOBA-204 remaining gates are verified as PASS at the fixed SHA
`90536bf9841642e4d73cb12e720e2306f707d85c` in CI run
[48080301244](https://github.com/kotoba-lang/amu/actions/runs/48080301244).

This receipt connects the existing ioAcceptance TCP/spawn fixtures to the
native CDCI controller bootstrap gate and records the spawn fault injection
results. No code changes were needed — the wiring was already present and
passing.

## Gate 1 — ioAcceptance TCP/spawn Wiring

**Status**: PASS

Source: `bootstrap-arm64` artifact (`selfhost-bootstrap.json`) and
`runtime-checks-arm64` artifact (`spawn/spawn-runtime.json`) from CI run
48080301244.

### net-runtime (TCP wires 43-47)

- Status: `PASS_NET_RUNTIME`
- Checker accepts wires 43-47: true
- Execution native: true
- Compiler: 4,198,912 bytes ELF, SHA256
  `58775576f6857466ff45fe7cc1c559cc3b9d68e1cb929ce259ac1842e9a54e07`
- Host: Linux aarch64 7.0.0-1020-azure
- 30 admission entries across wires 43-47:
  - 3 spelling passes per wire (numeric, keyword, friendly)
  - 2 ceiling refusals per wire (`#{}` and `#{:state}`)
  - 1 positive admission per wire (the wire's own operation)
- Total: 20 passes, 10 refusals

### spawn-runtime (wire 20)

- Status: `PASS_SPAWN_RUNTIME`
- Execution native: true
- 18 grant knob cases, 33 wire cases
- Wire case count note: the bootstrap JSON records 32 wire cases while the
  runtime-checks JSON and CI log both record 33. This discrepancy is recorded
  as-is.
- Cross-architecture: x86_64-linux also passed with 18 grant cases and 33
  wire cases (from `qualify-x86-runtime` job in the same run).

## Gate 2 — Spawn Fault Injection

**Status**: PASS

Source: CI log from `qualify-arm64-runtime` job, step "Spawn setup refusals
under injected seccomp faults (arm64, JUN-292)".

Script: `scripts/seed/check-spawn-fault-injection.py` at fixed SHA.

| Fault | Verdict | Detail |
|-------|---------|--------|
| none | PASS | program ran |
| close_range | PASS | refused spawn/isolation-unavailable, program did not run |
| fchdir | PASS | refused spawn/setup-failed, program did not run |

### Architectural exclusions

- **prctl** (stage 2): Cannot be injected because the runtime and container
  process start use prctl. Documented in the script's `notCovered` field.
- **dup3** (stage 0): Cannot be injected because the runtime and container
  process start use dup3. Documented in the script's `notCovered` field.

These exclusions are architectural limitations, not test failures. They are
cross-referenced in both `check-spawn-fault-injection.py` and
`spawn-runtime.json`'s `notCovered` field.

### Evidence note

Fault injection results are from CI logs only. The `upload-artifact` step in
the workflow does not include fault injection per-case JSON — it covers
spawn-runtime, io-read, durable-sleep, private-store, and sleep-resume
artifacts only.

## Prior Evidence

- Kanji's ruling: `rcpt-b6c86b4a-64a` (accepts TCP wires 43-47 + spawn wire 20)
- Prior blocked receipt: `rcpt-bdbb2e65de3b3a` (OSDK, blocked with remaining
  conditions — these gates resolve that blocker)
- Prior evidence at this SHA:
  - `docs/evidence/tcp-spawn-native-20261023/`
  - `docs/evidence/native-cdci-20261023/`

## Excluded as separate gates

- wire20 single bounded exec
- JUN-288/JUN-298 resident bidirectional stdio

## Evidence discipline

This is exact-head CI evidence. It is not a local test, not remote main, not
a deployment, not runtime evidence, and not user acceptance. Unmeasured or
unavailable values are recorded as unknown, not zero.
