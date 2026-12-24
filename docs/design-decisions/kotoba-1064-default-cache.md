# KOTOBA-1064 Design Decision Scoring — Default-On Persistent Cache

Date: 2026-12-25
Scope: `codex:KOTOBA-1064` (parent `KOTOBA-988`)
Policy: `com-junkawasaki/west-manifest` `docs/process-cycle/ontology/design-decision-policy.mts`
Criteria set: `design-default@2026-12-18.2` (canonical weights fixed by policy, never set by deciding agent)
Status: proposal-only record (`Data != Authority`; `requiresOwner: false`, held until independent verifier clears `amu#1989`/`amu#1995` and `preview.2` releases)

## Trust Boundary & Runtime Notes

**Treat the cache folder with the same trust as compiled programs.**
（cache のフォルダは、コンパイル済みのプログラムと同じように信頼して扱う。）

- Default cache currently applies to macOS (`$HOME/Library/Caches/amu`). Linux `x86_64` default cache is tracked separately in `KOTOBA-1083`.
- Cache keys bind the live `amu` CLI binary SHA-256 (TOCTOU-safe via `pins.kci` stat-before/hash/stat-after), embedded `MC-CLI-SOURCE-SHA256`, and `kern.osversion` (`AMUH op 62` via raw `SYS___sysctl`), in addition to compiler/packager hashes and T2 budget metadata.
- On `amu run`, macOS evaluates newly written executables at a fresh random temporary path (AMFI / code-signature assessment), so warm `run` still takes ~105–143 ms and does not drop to single-digit milliseconds like `compile` or `check`.
- On an empty cache (first build for a given `amu` binary), hashing the `amu` executable itself adds cold overhead (single-file M4 median: `56.0 ms` cold vs `39.2 ms` `--no-cache`, then `2.30 ms` warm hit; `21`-module `check`: `4.31 ms` warm hit).
- Verification/product test scripts (`macos_cli_product.cljc`, `check-macos-fs35.cljc`) explicitly strip `HOME` so tests never read or populate the user's real `~/Library/Caches/amu`.

## Decision 3 — Default Cache Location & Opt-Out Policy

Question: Where should ordinary `amu compile`, `amu run`, and `amu check` store persistent cache entries when no `--cache-dir` or `--no-cache` flag is given?

| Option | `verified-goal-throughput` (w=4) | `reversibility` (w=3) | `canonical-source-alignment` (w=3) | `impact-containment` (w=2) | `operational-simplicity` (w=1) | `cost-performance` (w=3) | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **A**: Hidden folder inside the project directory (e.g. `.amu-cache/`) | 8 (32) | 7 (21) | 4 (12) | 3 (6) | 7 (7) | 7 (21) | **99** |
| **B (Selected)**: User's own OS cache directory only via allowlisted `AMUH op 61` (`HOME` / `XDG_CACHE_HOME` only — macOS `~/Library/Caches/amu`, Linux `$XDG_CACHE_HOME/amu` or `~/.cache/amu`); refuse non-owned, non-`0700`, or symlinked dirs with a 1-line stderr notice and fall back to a normal build; `--no-cache` opts out silently; CI domain (`ci-v1`) stays separate from user domain (`user-v1`) | 9 (36) | 9 (27) | 9 (27) | 9 (18) | 8 (8) | 9 (27) | **143** |
| **C**: Require explicit `--cache-dir` forever | 3 (12) | 10 (30) | 7 (21) | 10 (20) | 9 (9) | 3 (9) | **101** |

### Evidence per score

- **Option B selected (143 > 101 > 99, no tie, all scores present)**:
  - `verified-goal-throughput`: Delivers `< 5 ms` unchanged rebuilds and per-module incremental reuse to ordinary `amu compile`, `amu run`, and `amu check` invocations with zero extra flags.
  - `reversibility`: `--no-cache` opts out immediately; `--cache-dir` overrides explicitly; reverting is a single PR revert.
  - `canonical-source-alignment`: Allowlisted `AMUH op 61` exposes only `HOME` and `XDG_CACHE_HOME` (never arbitrary env vars, ADR-0093). Strict `0700`, euid-owned, no-symlink checks match `KPC1` and `AMUH op 40`.
  - `impact-containment`: Never creates files inside user project repositories, never follows symlinks, never chmods loose dirs, never fails a build because the cache dir is unavailable or unwritable (prints one stderr line and falls back cleanly), and isolates `ci-v1` from `user-v1`.
  - `operational-simplicity`: Single bounded cache root per user (`<= 256` `.kpc` / `256 MiB` and `<= 512` `.kmod` / `256 MiB` counted separately, up to `512 MiB` per domain and the same again for `ci-v1`, 7-day TTL, oldest-first eviction where hits do not renew an entry, orphan/tmp sweep under exclusive `flock`).
  - `cost-performance`: Reuses the verified `AMUH op 59` `pins.kci` stat pin cache and `KSEEDO1` incremental reuse across projects without bloating working trees.
