# KOTOBA-1064 Design Decision Scoring — Fast No-Op & Tool Pin Verification Cache

Date: 2026-12-25
Scope: `codex:KOTOBA-1064` (parent `KOTOBA-988`)
Policy: `com-junkawasaki/west-manifest` `docs/process-cycle/ontology/design-decision-policy.mts`
Criteria set: `design-default@2026-12-18.2` (canonical weights fixed by policy, never set by deciding agent)
Status: proposal-only record (`Data != Authority`; `requiresOwner: false`, reversible owned-repo change within existing authority)

## Decision 2 — Avoiding Repeated Full SHA-256 of `amu-full-root.macho` & `kotoba-packager-root.macho`

Question: How should `amu compile` eliminate the ~20–25 ms per-invocation `mc-pinned?` overhead (which dominates no-op warm hits and adds ~20 ms to every edit rebuild) without weakening tool-substitution detection?

| Option | `verified-goal-throughput` (w=4) | `reversibility` (w=3) | `canonical-source-alignment` (w=3) | `impact-containment` (w=2) | `operational-simplicity` (w=1) | `cost-performance` (w=3) | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **A**: Defer `mc-pinned?` on verified `KPC1` cache hit only (keep full SHA-256 on miss/edit) | 6 (24) | 9 (27) | 7 (21) | 6 (12) | 9 (9) | 6 (18) | **111** |
| **B (Selected)**: Add `AMUH op 59` (`fstat-id`: `O_NOFOLLOW` + `fstat64` + `S_IFREG` returning 8-qword kernel stat tuple `dev/mode/nlink, ino, uid/gid, mtime_s, mtime_ns, ctime_s, ctime_ns, size`) + SHA-256-verified `<dom-dir>/pins.kci` (`KP1\n`) checked on both hit and edit rebuilds; fall back to full `mc-pinned?` on any mismatch, missing/corrupt `pins.kci`, or non-`0700` dir | 9 (36) | 8 (24) | 9 (27) | 9 (18) | 7 (7) | 9 (27) | **139** |
| **C**: Add `AMUH op 60` in-host ARMv8 SHA-256 Crypto assembly (still read & hash 4.35 MB on every invocation) | 7 (28) | 7 (21) | 5 (15) | 7 (14) | 4 (4) | 6 (18) | **100** |

### Evidence per score

- **Option B selected (139 > 111 > 100, no tie, all scores present)**:
  - `verified-goal-throughput`: Eliminates reading 4.35 MB + 34.8 MB `vector-i64` expansion + hashing on **both** warm no-op hits (targeting `< 10 ms`, beating `make` / Cargo) **and** every edit rebuild (`-20 ms` across `syntax-conv`, `refactor-suite`, `ksl-manifest`, `p61`).
  - `reversibility`: Additive `AMUH op 59` leaving existing `op 8` untouched; `--no-cache` and callers without `--cache-dir` keep direct `mc-pinned?`. Reverting is a single PR revert + repin.
  - `canonical-source-alignment`: Pure `.kotoba` in `seed/macos-fs2-runtime-packager.kotoba`, `seed/macos-cli-cache.kotoba`, and `seed/macos-cli.kotoba`; reuses exact `fstat64` offsets and `O_NOFOLLOW | O_NONBLOCK` + `S_IFREG` checks already used in `mh-resident-tools` and `mh-label 30`.
  - `impact-containment`: Any binary overwrite, atomic rename, hardlink swap, chmod, chown, symlink, or `utimes`-backdated `mtime` (nanosecond `st_ctime` changes on POSIX/macOS) immediately forces a full SHA-256 re-check and `EPROVENANCE` (exit 70) on mismatch — even on a warm `KPC1` cache hit. Corrupt/truncated/forged `pins.kci` or non-`0700`/symlink cache dirs are rejected and fall back to full `mc-pinned?`.
  - `operational-simplicity`: Stored in a single bounded (`<= 8 KiB`) `<dom-dir>/pins.kci` written atomically under the same single `flock` as `.kmod`/`.kpc`.
  - `cost-performance`: Removes ~20 ms of fixed CPU and memory bandwidth on every cached compilation without relaxing `KPC1` payload verification or tool identity guarantees.
