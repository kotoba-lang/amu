# KOTOBA-1064 Design Decision Scoring — Per-Module `KSEEDO1` Incremental Reuse

Date: 2026-12-24
Scope: `codex:KOTOBA-1064` (parent `KOTOBA-988`)
Policy: `com-junkawasaki/west-manifest` `docs/process-cycle/ontology/design-decision-policy.mts`
Criteria set: `design-default@2026-12-18.2` (canonical weights fixed by policy, never set by deciding agent)
Status: proposal-only record (`Data != Authority`; `requiresOwner: false`, reversible owned-repo change within existing authority)

## Decision 1 — Per-Module `KSEEDO1` Incremental Reuse Architecture

Question: How should ordinary `amu compile` on macOS reuse unchanged modules across processes on a single-file edit?

| Option | `verified-goal-throughput` (w=4) | `reversibility` (w=3) | `canonical-source-alignment` (w=3) | `impact-containment` (w=2) | `operational-simplicity` (w=1) | `cost-performance` (w=3) | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **A**: Multi-process `amu-cli` spawning `compile --emit-module` per module + `link` | 5 (20) | 8 (24) | 7 (21) | 7 (14) | 6 (6) | 5 (15) | **100** |
| **B (Selected)**: Fix `drv-pj-emitmod` (`io-write-bytes`) + `io-bput-words` loop, add in-process `pj-incr-compile` (`--source-lock --object-dir`) in `60-proj`/`90-drv`, wrap cached `.kso` objects in `KPC1` envelopes under `<cache-dir>/<domain>/mods/` in `macos-cli` | 9 (36) | 9 (27) | 9 (27) | 8 (16) | 7 (7) | 8 (24) | **137** |
| **C**: Grant `amu-full-root.macho` direct cache-dir filesystem access (modify packager sandbox) | 9 (36) | 4 (12) | 3 (9) | 2 (4) | 4 (4) | 7 (21) | **86** |

### Evidence per score

- **Option B selected (137 > 100 > 86, no tie, all scores present)**:
  - `verified-goal-throughput`: Single compiler process spawn on both clean and 1-file-edit builds; skips lex/read/check/lower/gen/layout for unchanged modules whose direct dependency semantic interfaces (`E` lines without blob offsets + `K` line) are unchanged. Also fixes standalone `--emit-module` `SIGTRAP` (`rc=-5`) in `seed/90-drv.kotoba:767`.
  - `reversibility`: Existing `--no-cache` and `KPC1` whole-project hit paths are untouched. Reverting is a single PR revert + repin.
  - `canonical-source-alignment`: Pure `.kotoba` seed implementation (`02-io`, `60-proj`, `90-drv`, `macos-cli-cache`, `macos-cli`), zero `.sh`/`.mjs`, zero new runtime dependencies. Reuses existing `KSEEDO1` object format (metadata in ignored `M ` line) and `KPC1` envelope (`kpc-decode-verify` / `kpc-store-in-dir`).
  - `impact-containment`: Preserves the exact `FD3` sandbox of `amu-full-root.macho` and leaves `kotoba-packager-root.macho` untouched. Zero codegen changes (`21-check`, `30-lower`, `40-a64enc`, `41-a64gen`, `42-layout` unchanged).
  - `operational-simplicity`: Reuses existing `pj-emit` and `pj-link-objects` and `KPC1` `flock`/`fsync`/atomic-rename primitives.
  - `cost-performance`: Cuts 61-module leaf-edit typecheck/codegen from `61/61` to `1/1` (`reused=60`), reducing CI and local developer rebuild time without extra runner capacity.

Note 2027-01-01 (KOTOBA-1131), what the code has now where the evidence above names something else; the decision and the scores stay as they are:

- The `--emit-module` fix (`io-write-bytes` in place of `io-write-text`) is in `drv-pj-emitmod` in `seed/90-drv.kotoba`; line 767 of that file is other code today.
- There is no `kpc-store-in-dir`. Whole-program entries are stored by `kpc-store-locked` (`seed/macos-cli-cache.kotoba`) and module entries by `mc-mod-store-emitted-locked` (`seed/macos-cli.kotoba`); `kpc-decode-verify` reads both.
- Module entries reuse the `flock` and the atomic rename, but not the `fsync`: they are written with `kpc-atomic-write-nofsync` and verified by SHA-256 on every read.
