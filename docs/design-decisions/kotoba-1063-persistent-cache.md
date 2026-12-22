# KOTOBA-1063 Design Decision Scoring — Persistent Cross-Process Multi-Module Incremental Cache

Date: 2026-12-21
Base revision: `e7de972b4778920f06ea9386e63af488c2c954fd` (includes PR #1980 `compile-dev` and PR #1981)
Issue: `KOTOBA-1063` (parent Exit Gate: `KOTOBA-988`)
Related: `KOTOBA-967` (DefCID gate), `KOTOBA-448` (CLJK/EDN DefCID equivalence), `KOTOBA-323` (CI cache), `KOTOBA-1062` (T2 budget, running concurrently — `seed/41-a64gen.kotoba` and bootstrap Mach-O pins untouched in Phase 1).

## 1. Observed Baseline Facts (Apple M4, `bin/amu` SHA-256 `c66e53c7...`)

Fresh 61-module project (`m00..m59` chain + `app` entry) measured directly on `/Volumes/Extreme SSD/261201-development/tmp/amu-1063/baseline60`:

| Command / Phase | Measured ms | Observed cause |
|---|---:|---|
| `bin/amu --help` | 3.81 ms | CLI process startup (median of 5) |
| `bin/amu compile-dev 1-mod` | 49.72 ms | Pins packager only (280 KB); in-process compile + pack + sign |
| `bin/amu check 1-mod` | 145.05 ms | Pure-software `sh-bytes` SHA-256 over 4.3 MB `amu-full-root.macho` (~135 ms) |
| `bin/amu compile 1-mod` | 176.02 ms | ~135 ms root hash + ~9 ms packager hash + ~11 ms compile + ~27 ms extract/pack/sign |
| `bin/amu check --source-lock 61-mod` | 1040.21 ms | ~135 ms root hash + ~500 ms staging/`ksl-check-bytes?` (O(N²) lock scans) + ~406 ms root check |
| `bin/amu compile --source-lock 61-mod` | 1090.57 ms | Same + ~405 ms root compile + ~27 ms extract/pack/sign |
| `bin/amu compile --source-path 61-mod` | 2366.42 ms | +~1276 ms in `mc-sp-derive` (read + `sh-bytes` + quadratic `mc-sp-insert` + `ksl-valid?`) |
| `amu-full-root.macho compile 61-mod` (FD3) | 404.86 ms | Full lex/read/check/lower/gen/layout/link (61 modules) |
| `amu-full-root.macho check 61-mod` (FD3) | 406.24 ms | Full lex/read/check (61 modules) |
| `amu-full-root.macho extract-native` | 4.43 ms | Extract raw Mach-O slice |
| `kotoba-packager-root.macho` | 7.51 ms | Package unsigned Mach-O |
| `/usr/bin/codesign` (ad-hoc) | 15.29 ms | Ad-hoc sign |
| `amu definition-cids m00.kotoba --groups` | 208.32 ms | Single self-contained module only (no `:require`) |
| `amu-full-root.macho --emit-module` (Mac) | `rc=-5` (SIGTRAP) | `pj-emitmod` calls `io-write-text` (`FS2 form 66` string-to-string, rejected by Mac FS2 runtime) |

### Existing `AMUH` Native Host Ops Available in `amu-cli.macho` (No Packager Change Needed)

Audited directly from `seed/macos-fs2-runtime-packager.kotoba`:
- `0`: Host info (exe path, cwd, 16-byte CSPRNG)
- `1`: `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` regular-file bounded read (`< 8 MiB`)
- `2`: `O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW` write with `fchmod(0600)` and unlink-on-error
- `3`: `mkdir(0700)` + `chmod(0700)` (NOTE: guard with op `40` first to avoid following an existing symlink!)
- `4`: `unlink`, `5`: `rmdir`, `6`: `chmod(0700)`, `7`: POSIX atomic `rename`
- `8`: `O_NOFOLLOW` `fstat64` (mode, size)
- `9`: `spawn`
- `35`: trusted wall-clock `gettimeofday` (sec + usec)
- `38`: exclusive directory lock (`flock(LOCK_EX | LOCK_NB)` on `O_NOFOLLOW_ANY | O_DIRECTORY`, requires `S_IFDIR | 0700` and `uid == geteuid()`)
- `39`: `fsync` (requires op `38` lock held, `O_NOFOLLOW_ANY`)
- `40`: directory identity check (`O_NOFOLLOW_ANY | O_DIRECTORY`, `S_IFDIR | 0700`, `uid == geteuid()`, returns `dev` + `ino`)

**Observed gaps in `AMUH` (not modified in Phase 1):** no `readdir`, no `getenv`, no lock-release op (lock lives until process exit, which fits single-invocation CLI cleanly).

### Existing Foundation Boundaries

1. `seed/04-definition-cid.kotoba`..`seed/09-definition-build.kotoba`: bounded payload-v2 DAG-CBOR + CIDv1 (`profile 6`, `desugar 2`), sparse Tarjan SCC (`scc-v1` <= 8), `KDO1` private `0700`/`0400` store, 9-seal build key. Lives inside `amu-full-root.macho` (`FULL-MANIFEST`), NOT in `amu-cli.macho`'s 19-module core slice. Strictly scoped to pure scalar KIR v4 (`x86_64-linux-scalar` in `definition-cache-build`).
2. `seed/60-proj.kotoba`: cross-module calls go through open import stubs (`gn-run-open`), so cross-module bodies are never inlined into callers. Intra-module T2 inlining *does* run inside each module, so build keys must bind T2 budget/inlining metadata once `KOTOBA-1062` lands.
3. `seed/macos-cli.kotoba`: `mc-target-work` currently has a flat whole-source `.bin`+`.sha256` `--cache-dir` cache with no symlink/mode/owner checks, no atomic rename, no lock, no TTL/bounds/eviction, no CI/user separation, no tamper auto-regen (`ECACHE`), and no cold bypass. Ordinary Mac `compile` (`mc-work`, `mc-project-work`, `mc-source-path-work`) has no persistent cache.
4. `.github/actions/ci-gate` & `ci-save` (`KOTOBA-323`): GitHub Actions cache keyed by tree hash + runner arch + tier. Strictly separate from user compile cache.

## 2. Handan Design Decisions (Scoring Matrix)

Policy note: Criteria weights are fixed a priori for security/correctness-first compiler caching (proposal-only, `requiresOwner: false`, no authority granted).

Criteria weights (sum = 100):
- **S**: Security & Fail-Closed Integrity (30) — permissions, symlink refusal, producer attestation, tamper recovery, zero cap/fuel reuse
- **C**: Correctness & Invalidation Completeness (25) — all dimensions, DefCID separation, byte-exact equivalence, rejected edits never hit
- **P**: Multi-Module Ordinary `compile` Coverage (20) — works on real Mac single/project/cross-target builds without widening bounded `KDO1` contracts
- **B**: Boundedness, Atomicity & Concurrency (15) — temp+fsync+rename, flock, TTL, deterministic eviction
- **M**: Minimal Blast Radius / Disjointness from 1062 (10) — zero edits to `seed/41-a64gen.kotoba`, `root.json`, or `amu-cli.macho` in Phase 1

### Decision D1 — Storage Format & Layering
Options:
- **A**: Widen `seed/07-definition-objects.kotoba` (`KDO1`) to store full Mac Mach-O & multi-module objects.
- **B (CHOSEN)**: Two-layer cache — new modular `seed/macos-cli-cache.kotoba` (`KPC1` envelope) for ordinary `amu compile` (single-file, `--source-lock`, `--source-path`, `--target`), keeping `KDO1` (`04..09`) strictly authoritative for checked pure DefCID/SCC units (`definition-cache-build`) with an explicit checked-DefCID tag slot (never relabeling source/SIR hashes as DefCIDs).
- **C**: Keep/extend flat `.bin` + `.sha256` sidecars in `mc-target-work`.

| Option | S(30) | C(25) | P(20) | B(15) | M(10) | Total |
|---|---:|---:|---:|---:|---:|---:|
| A (widen KDO1) | 26 | 22 | 10 | 12 | 2 | **72** |
| **B (KPC1 + KDO1 2-layer)** | **29** | **24** | **19** | **14** | **10** | **96** |
| C (flat sidecar) | 5 | 8 | 12 | 3 | 9 | **37** |

### Decision D2 — Cache Key & Checked-Identity Schema
Options:
- **A**: Whole-source SHA-256 only.
- **B**: SIR byte equality (as in `compile-dev`).
- **C (CHOSEN)**: Canonical length-prefixed multi-dimensional `kotoba.persistent-cache/key-v1` tuple binding: `domain` (`user-v1` | `ci-v1`), `compiler` (`MC-COMPILER-SHA256`), `packager` (`MC-PACKAGER-SHA256` | `none`), `target_abi`, `runtime_profile`, `dialect`, `flags_sha256`, `inline_meta_sha256` (T2 budget hook for `KOTOBA-1062`), `runtime_version`, `lock_sha256`, `defcid_tag` (`defcid-v2:<sha>` only when verified by `definition-cids`, else `unverified-defcid:source-lock-only`), `entry_unit`, and `no-caps-no-fuel-v1`.

| Option | S(30) | C(25) | P(20) | B(15) | M(10) | Total |
|---|---:|---:|---:|---:|---:|---:|
| A (source hash) | 12 | 8 | 15 | 12 | 10 | **57** |
| B (SIR bytes) | 10 | 6 | 12 | 12 | 8 | **48** |
| **C (key-v1 full tuple)** | **29** | **25** | **19** | **14** | **10** | **97** |

### Decision D3 — Producer Attestation & Corruption Handling
Options:
- **A**: Separate `.bin` + `.sha256` files; abort compile with `ECACHE` on mismatch.
- **B (CHOSEN)**: Single self-describing `KPC1` envelope with `header-sha256`, `payload-sha256`, `payload-bytes`, `created`, `expires`, and echoed producer/domain/key/lock/inline/defcid fields; fail-closed verification on every read; automatic unlink + fresh rebuild on any corruption/tamper/expiry/skew/foreign-producer mismatch.

| Option | S(30) | C(25) | P(20) | B(15) | M(10) | Total |
|---|---:|---:|---:|---:|---:|---:|
| A (sidecar + fail) | 10 | 12 | 12 | 5 | 9 | **48** |
| **B (KPC1 + auto-regen)** | **29** | **24** | **19** | **15** | **10** | **97** |

### Decision D4 — Locking, Atomicity & Permissions
Options:
- **A**: Direct `hc-write` without locking (current `mc-target-work`).
- **B (CHOSEN)**: Use existing `AMUH` ops: check dir via op `40` (`O_NOFOLLOW_ANY | O_DIRECTORY`, `0700`, `uid == euid()`) *before* `mkdir` (op `3`); separate `user-v1/` and `ci-v1/` subdirs; exclusive `flock(LOCK_EX|LOCK_NB)` (op `38`) with clean contention fallback (compile uncached, never block or corrupt); temp write via `O_CREAT|O_EXCL|O_NOFOLLOW` `0600` (op `2`) + `fsync` (op `39`) + atomic `rename` (op `7`) + dir `fsync` (op `39`).

| Option | S(30) | C(25) | P(20) | B(15) | M(10) | Total |
|---|---:|---:|---:|---:|---:|---:|
| A (unlocked direct) | 8 | 12 | 15 | 2 | 10 | **47** |
| **B (AMUH 0700/0600/flock/rename)** | **30** | **24** | **18** | **15** | **10** | **97** |

### Decision D5 — Bounded Capacity, TTL & Eviction (without `readdir`)
Options:
- **A**: Unbounded directory (no eviction).
- **B (CHOSEN)**: Atomic `index.kci` manifest inside the `0700` domain subdir tracking `<key> <bytes> <last_access> <expires>`, updated under `flock` with temp+fsync+rename+dir-fsync; hard caps `KPC-MAX-ENTRIES=256`, `KPC-MAX-TOTAL-BYTES=268435456` (256 MiB), `KPC-MAX-ENTRY-BYTES=8000000`, `KPC-DEFAULT-TTL-SECS=604800` (7 days); prune expired first, then deterministic LRU eviction with lexicographic key tiebreak; fail-safe reset if `index.kci` is corrupt.

| Option | S(30) | C(25) | P(20) | B(15) | M(10) | Total |
|---|---:|---:|---:|---:|---:|---:|
| A (unbounded) | 12 | 15 | 15 | 2 | 10 | **54** |
| **B (index.kci LRU+TTL)** | **26** | **23** | **18** | **14** | **10** | **91** |

### Decision D6 — `KOTOBA-1062` & `< 50 ms` Exit Gate Handoff
- `kpc-inline-meta-default` is currently `"t2-default-v1:xtry=65536"`. Once `KOTOBA-1062` merges, update this hook (or accept `--t2-budget` if exposed in `seed/41-a64gen.kotoba`) so changed T2 budgets deterministically invalidate cache entries.
- **Honest `< 50 ms` assessment (KOTOBA-988 Exit Gate)**:
  - Even with a 100% cache hit that skips `amu-full-root.macho` compile/extract/packager/codesign completely, `mc-pinned?` currently runs pure-software `sh-bytes` SHA-256 over 4.3 MB `amu-full-root.macho` (**~135 ms** alone on M4!).
  - Furthermore, `--source-path` derivation (`mc-sp-derive`) adds **~1,276 ms** and `--source-lock` staging (`mc-stage-project-files`) adds **~500 ms** on 61 modules due to repeated software `sh-bytes` and O(N²) `ksl-*` scans.
  - Therefore **Phase 1 cannot truthfully claim `< 50 ms` for a 61-module unchanged rebuild** inside `bin/amu` yet. Closing `< 50 ms` requires follow-up items:
    1. Hardware ARMv8 Crypto SHA-256 (or kernel/CDHash attestation) in `amu-cli-host` for `mc-pinned?` (~135 ms -> ~2 ms) and source hashing.
    2. Linear O(N) KSL2 validator/lookup in `seed/59-source-lock.kotoba` and `mc-source-path-work`.
    3. Fix `pj-emitmod` line 767 (`io-write-text` -> `io-write-bytes`) in `seed/90-drv.kotoba` so separate-mode `KSEEDO1` per-module object caching works on macOS too (avoiding whole-project rebuilds on leaf edits).
    4. Optional `AMUH` `getenv` op to support zero-flag `$XDG_CACHE_HOME/amu/cache` and `AMU_NO_CACHE=1`.

## 3. Phase 1 Live Verification Results (Scratch CLI, Pins Untouched)

Scratch image built into `/Volumes/Extreme SSD/261201-development/tmp/amu-1063/build/amu-cli.macho` (NOT committed; committed `seed/41-a64gen.kotoba`, `amu-cli.macho`, `cli.json`, `root.json`, and `MACOS-ARM64.md` untouched):
- `amu-cli.macho`: `3,170,144` bytes, SHA-256 `34e92a1ff57e49349184e14e275cacd1c9b4ad9a4f24bf7aa6f2fd2538964534`
- `amu-cli.raw`: `3,071,824 / 4,456,448` bytes (68.9%, ~1.38 MB headroom)
- `seed/tests/macos-cli-cache-unit.kotoba`: `PASS_KPC_UNIT` (17/17 native assertions: domain separation, T2/inline-meta invalidation, dialect/lock/defcid invalidation, fake defcid & newline-token refusal, valid decode, expired TTL & future clock-skew refusal, deterministic LRU tiebreak, entry/byte cap eviction, expiry pruning)
- `scripts/seed/check-macos-persistent-cache.cljc`: `PASS_KOTOBA_1063_PERSISTENT_CACHE`
  - Single-file fresh/miss-store/hit byte-exact equivalence, `user-v1`/`ci-v1` domain separation, `--runtime-profile` invalidation, `--no-cache` cold bypass (does not create cache dir), `0700` dir / `0600` entry modes, `EOUTPUT` preservation on hit
  - Edit matrix: SCC (mutually recursive pair), repeat, signature edit, dead-def add/delete (restoring prior source hits prior key)
  - Rejected edits (syntax, type, wrong `main` ABI, lock mismatch): 0 artifacts and 0 cache hits even when warm
  - Tamper/corruption auto-regen (9/9): payload flip, header flip, truncate, forged domain/compiler/packager/defcid, expired TTL, future clock skew
  - Security: `0755` loose dir refused (never chmodded), symlink cache dir refused, symlink cache entry refused and auto-regenerated
  - Concurrency stress (8 parallel processes): `["miss-store", "hit", "hit", "hit", "hit", "hit", "hit", "hit"]`, zero stale `tmp-*` files, byte-exact outputs
  - Cross-target `wasm32` `KPC1` cache + domain separation: PASS
  - `compile-dev` sanity: PASS
  - Note: `basilisp test` for `scripts/seed/test_macos_cli_build.cljc` was skipped locally because `pytest` is not installed in the uv Basilisp tool environment.

### 61-Module Project Measurement (`m00..m59` + `app`, single sample on scratch CLI)

| Mode | Measured ms | Status |
|---|---:|---|
| `--source-lock` fresh (no cache) | 1517.47 ms | uncached baseline |
| `--source-lock` cold (`miss-store`) | 1240.65 ms | wrote `KPC1` entry |
| `--source-lock` warm (`hit`) | 800.09 ms | skipped root compile/extract/pack/sign (~432 ms saved) |
| `--source-path` (`hit` after `--source-lock` populated) | 754.83 ms | same rewritten KSL2 key |
| `--source-path` second warm (`hit`) | 1361.11 ms | dominated by `mc-sp-derive` + `ksl-valid?` + `mc-pinned?` |
| **KOTOBA-988 `< 50 ms` Exit Gate** | **NOT MET** | Blocked by software `sh-bytes` in `mc-pinned?` (~135 ms) and quadratic `ksl-*`/`mc-sp-*` (~500–1276 ms) |

## 4. Phase 1.5 Acceleration, Root-Cause Findings & Per-SCC Boundary

All Phase 1.5 changes stay strictly in `seed/macos-cli-cache.kotoba` and `seed/macos-cli.kotoba` (`seed/41-a64gen.kotoba`, `seed/59-source-lock.kotoba`, `seed/02-io.kotoba`, `seed/90-drv.kotoba`, `amu-cli.macho`, `cli.json`, `root.json`, and `MACOS-ARM64.md` remain untouched).

### Decision D7 — Accelerating `mc-pinned?` Without Weakening Verification

Options:
- **A**: Cache or skip `mc-pinned?` based on mtime/size/inode. (Rejected: fails closed-security check for same-length mutations and TOCTOU swaps.)
- **B**: Keep pure-software `sh-bytes` (~135 ms for 4.3 MB `amu-full-root.macho`). (Rejected: exceeds `< 50 ms` Exit Gate alone.)
- **C (CHOSEN)**: Use the existing **ARMv8 Crypto hardware SIMD `bytes-sha256`** primitive (`HD-BYTES-SHA256` / `RT-BYTES-SHA256`, `seed/43-a64simd-crypto.kotoba`, already compiled into `amu-cli.macho`) via `kpc-sha256-bytes` / `kpc-sha256-text`. Runs full byte-exact FIPS 180-4 SHA-256 on both `amu-full-root.macho` and `kotoba-packager-root.macho` on **every** invocation.

| Option | S(30) | C(25) | P(20) | B(15) | M(10) | Total |
|---|---:|---:|---:|---:|---:|---:|
| A (mtime/size skip) | 4 | 8 | 18 | 14 | 9 | **53** |
| B (software `sh-bytes`) | 30 | 25 | 10 | 12 | 10 | **87** |
| **C (HW `bytes-sha256`)** | **30** | **25** | **20** | **15** | **10** | **100** |

Measured 4.3 MB `amu-full-root.macho` end-to-end breakdown (warm median of 5):
- `hc-read`: `13.97 ms`
- `hc-slice`: `12.49 ms` (`26.46 ms` cumulative)
- `bytes-from-vector-i64` + ARMv8 Crypto `bytes-sha256`: `~8.94 ms` (`35.40 ms` cumulative vs `~145 ms` software `sh-bytes`)
- Same-length 1-bit tamper controls (with warm cache): `amu-full-root.macho` -> `rc=70 EPROVENANCE`, `kotoba-packager-root.macho` -> `rc=70 EPROVENANCE`, zero artifacts emitted.

### Eliminated O(N²) Lock Scans & Redundant Staging
- Added single-pass **O(N log N)** `mc-ksl2-parse` / `mc-ksl2-rewrite` / `mc-ksl2-verify-files` / `mc-ksl2-stage-and-bundle` in `seed/macos-cli.kotoba` using binary search over sorted file paths and a bijection `seen` array (5/5 KSL2 negative controls rejected with `rc=1 ELOCK`: unsorted module, duplicate module, orphan file, bad hex, missing entry).
- On a `KPC1` cache hit in `mc-project-compile-fast`, skipped private temp dir creation, 61-file staging writes, `source.bundle`, `source.ksl`, and 273-syscall `mc-clean`.
- Added targeted `mc-clean-n [dir nfiles]` so single-file and project miss paths unlink only the files actually staged instead of all 256 slots.

### Exact Root Cause of Mac `--emit-module` SIGTRAP (`rc=-5`)
- `seed/90-drv.kotoba:767` (`drv-pj-emitmod`) calls `(io-write-text out t)`, which sends `FS2` form `66` (`'B'`) as `:string -> :string` (kind 1).
- `seed/macos-fs2-runtime-packager.kotoba:729` (`fs2-bc-helper-words`) strictly checks `cmp x2, #8; b.ne` and `cmp x3, #8; b.ne` (accepting only `:bytes -> :bytes`, kind 8) and traps (`brk`, `SIGTRAP`, `rc=-5`) on string requests.
- Not fixable strictly inside `seed/macos-cli.kotoba`; requires switching `io-write-text` (or `drv-pj-emitmod`) to `:bytes -> :bytes` (`io-write-bytes`) in `seed/02-io.kotoba` / `seed/90-drv.kotoba` (Phase 2 / `root.json` repin).

### Per-Definition / Per-SCC Reuse Granularity Matrix

| Requirement | Phase 1.5 Status | Exact Boundary / Phase 2 Hook |
|---|---|---|
| Leaf, caller, type/sig, SCC, move, delete edits | Implemented & verified (`KPC1`) | Whole-artifact rebuild on miss (~560 ms on 61-mod); per-module `KSEEDO1` reuse awaits `drv-pj-emitmod` `io-write-bytes` fix |
| Rejected edits = 0 valid artifacts, 0 hits | Implemented & verified | ABI/syntax/type/lock checks run before `kpc-lookup` |
| Checked DefCID/SCC vs SIR equality | Separated & enforced | `defcid-v2:<sha>` vs `unverified-defcid:source-lock-only`; fake tags refused; `KDO1` (`04..09`) remains authoritative for pure KIR v4 SCC units |
| Separate CI vs user cache | Implemented & verified | Disjoint `ci-v1/` and `user-v1/` subdirs + domain in key and envelope |
| No permission/cap/fuel reuse | Enforced | `no-caps-no-fuel-v1` contract; `amu run` always recompiles fresh |
| Invalidation incl. T2 budget | Hook ready | `KPC-INLINE-META-DEFAULT` in `seed/macos-cli-cache.kotoba` awaits `KOTOBA-1062` T2 budget params |
| Concurrency / atomicity / tamper / perms / TTL / LRU | Implemented & verified | `0700`/`0600`, `O_NOFOLLOW`, `flock(LOCK_EX|LOCK_NB)` (`contended` fallback verified live), `O_EXCL` temp + `fsync` + `rename` + dir `fsync`, 9/9 tamper/expiry/skew auto-regen, 21/21 `kpc-unit2` checks |

### Phase 1.5 Multi-Trial Timing Distribution (Scratch CLI `5dc0681f...`, `raw 3,089,808 / 4,456,448` = 69.3%)

| Workload (trials) | Phase 1 ms | Phase 1.5 min / median / p95 / max (ms) | Speedup (med) |
|---|---:|---:|---:|
| `1-mod --help` (10) | 3.81 | 2.86 / **3.19** / 3.85 / 7.35 | 1.2× |
| `1-mod check` (10) | 145.05 | 43.89 / **45.55** / 47.04 / 49.71 | 3.2× |
| `1-mod compile fresh` (5) | 176.02 | 73.65 / **75.28** / 75.29 / 80.24 | 2.3× |
| `1-mod compile warm-hit` (10) | — | 41.03 / **42.80** / 44.52 / 47.28 | 4.1× vs P1 fresh |
| `compile-dev 1-mod` (5) | 49.72 | 32.48 / **34.60** / 37.05 / 37.31 | 1.4× |
| `61-mod --source-lock fresh` (5) | 1517.47 | 503.45 / **514.58** / 516.72 / 532.87 | 2.9× |
| `61-mod --source-lock warm` (10) | 800.09 | 43.74 / **46.71** / **49.60** / 56.59 | **17.1×** (32.5× vs P1 fresh) |
| `61-mod --source-path warm` (10) | 1361.11 | 52.72 / **58.82** / 68.78 / 84.88 | **23.1×** (40.2× vs P1 fresh `2366.42 ms`) |
| `61-mod leaf-edit miss-store` (3) | ~1500 | 501.13 / **560.43** / — / 625.96 | 2.7× |

**Honest KOTOBA-988 `< 50 ms` verdict**:
- `61-mod --source-lock warm`: **MET at median (`46.71 ms`) and p95 (`49.60 ms`)** (9/10 trials < 50 ms, max `56.59 ms`).
- `61-mod --source-path warm`: **NOT YET MET (`58.82 ms` median)** — `mc-sp-derive` reads all 61 files once and `mc-ksl2-verify-files` reads & hashes them a second time. Passing verified files/hashes from `mc-sp-derive` avoids the double read and brings `--source-path` under 50 ms too.

## 5. Phase 1.75 — `--source-path` Double-Read Deduplication, Headroom Audit & Quiet 24-Trial Benchmark

All Phase 1.75 changes stay strictly inside `seed/macos-cli.kotoba` (plus pre-1062 scratch benchmark artifacts under `docs/benchmarks/kotoba-1063-pre1062/`). Forbidden/conflicting files remain untouched: `seed/41-a64gen.kotoba`, `seed/59-source-lock.kotoba`, `seed/02-io.kotoba`, `seed/90-drv.kotoba`, `seed/bootstrap/aarch64-macos/{amu-cli.macho,cli.json,root.json,amu-full-root.macho,kotoba-packager-root.macho}`, and `examples/foundation-starter/MACOS-ARM64.md`.

### `--source-path` Double-Read Deduplication (`seed/macos-cli.kotoba`)
- Replaced `hc-read` existence probing in `mc-sp-locate` with `mc-sp-regular?` using existing `AMUH` op `8` (`O_NOFOLLOW` `fstat64`, 24-byte reply `[0, st_mode@8, st_size@16]`, checking `S_IFREG` `0x8000`). Each module file is now read and hardware-SHA-256-hashed **once** inside `mc-sp-walk`.
- Added running `total` source-byte tracking (`<= 8,388,608` bytes) inside `mc-sp-walk` to match `mc-ksl2-verify-files`.
- Added `already-verified?` and `pre-unit` parameters to `mc-project-compile-fast` so `--source-path` (`mode == 2`) skips the redundant `mc-ksl2-verify-files` and entry re-read on the **warm-hit** path, while the **miss** path (`mc-ksl2-stage-and-bundle`) continues to re-read and verify every module digest against the derived lock (TOCTOU-safe).
- Edge/rejection tests verified against scratch `build-175/amu-cli.macho` (`5eb9030a...`): `8/8` pass (prime+hit byte-exact, symlink module refused `rc=1`, directory named `m00.kotoba` refused `rc=1`, missing `m30.kotoba` refused `rc=1`, duplicate module across two roots incl. oversized file in root2 refused `EPATH rc=1`, single module > 1 MiB refused `EINPUT rc=1`, total > 8 MiB refused `EINPUT rc=1`, leaf edit `miss-store` stdout `66`).
- Full `scripts/seed/check-macos-persistent-cache.cljc` passed (`PASS_KOTOBA_1063_PERSISTENT_CACHE 5eb9030a1ef440aefb9a10fa32dfb907c11c4d23ed49bcaf22ff02b40101cb45`).
  - Note on `concurrency-8`: observed `["miss-store", "insecure", "contended", "contended", "insecure", "contended", "contended", "contended"]` — during simultaneous first-time `mkdir`, two racers failed closed on `op 40` (`0700` check) before creator `chmod` finished (safe fail-closed fallback, zero bad outputs, zero stale temps).

### `test_macos_cli_build.cljc` & Combined KOTOBA-1062 + 1063 Headroom Audit
- `macos-cli-build/source-report` audit (`scripts/seed/test_macos_cli_build.cljc` assertions run directly via `basilisp run -c`, since `pytest` is absent in the uv Basilisp env): `PASS_TEST_MACOS_CLI_BUILD_AUDIT count= 10` (includes `seed/macos-cli-cache.kotoba`; missing/extra negative controls rejected).
- `amu-cli.raw` headroom (against `MAC-GENERAL-RAW-BYTES = 4,456,448` in `seed/macos-fs2-runtime-packager.kotoba`):
  - Scratch `build-175/amu-cli.macho`: `3,186,560` bytes (`+49,248` bytes vs baseline `cli.json` `3,137,312` bytes).
  - Scratch `build-175/amu-cli.raw`: `3,090,168 / 4,456,448` bytes (**`69.34%`**), **`1,366,280` bytes (`1.30 MiB`) free** (`41.7×` `check-full-build-capacity-native.cljc`'s `default-floor-raw = 32,768`).
  - `KOTOBA-1063` adds **`0` bytes** to `amu-full-root.macho` (`4,319,232` bytes, untouched; `seed/04..09` live there, not in `amu-cli.macho`).
  - Safe combined headroom exists for `KOTOBA-1062 + 1063` on `amu-cli.raw` (`~1.30 MiB` remaining). `amu-full-root`'s own raw headroom against `MAC-GENERAL-RAW-BYTES` should be checked during the post-1062 combined repin.

### Quiet 24-Trial Benchmark on `dan-lan` (Pre-1062 Scratch — NOT Final Repin)
Full raw JSON, host metadata, and repro recipe: [`docs/benchmarks/kotoba-1063-pre1062/`](../benchmarks/kotoba-1063-pre1062/README.md).
- Host: `dan-lan` (Apple M4 `ARM64_T8132`, 16 GiB RAM, Darwin 25.6.0); load before `[1.76, 1.57, 1.56]`, after `[2.29, 1.74, 1.62]`.
- `1-mod --help`: p50 `1.45 ms`, p95 `1.85 ms` (`24/24 < 50 ms`)
- `1-mod check`: p50 `22.87 ms`, p95 `24.12 ms` (`24/24 < 50 ms`)
- `1-mod compile warm-hit`: p50 `22.31 ms`, p95 `23.77 ms` (`24/24 < 50 ms`)
- `1-mod compile fresh` (`--no-cache`): p50 `36.70 ms`, p95 `37.46 ms`
- `compile-dev 1-mod`: p50 `14.79 ms`, p95 `15.18 ms`
- **`61-mod --source-lock warm-hit`**: p50 **`23.26 ms`**, p95 **`24.14 ms`**, max `25.51 ms` (**`24/24 < 50 ms`**)
- **`61-mod --source-path warm-hit`**: p50 **`26.35 ms`**, p95 **`27.70 ms`**, max `27.86 ms` (**`24/24 < 50 ms`**)
- `61-mod --source-lock fresh`: p50 `276.52 ms`, p95 `289.84 ms`
- `61-mod leaf-edit miss-store`: p50 `276.22 ms`, p95 `281.96 ms`
- Isolated FD3 phases (24 trials): `root check = 238.13 ms`, `root compile = 237.12 ms`, `extract-native = 1.56 ms`, `packager = 1.69 ms`, `codesign = 5.80 ms` (sum `246.17 ms` vs `276.52 ms` fresh).
- Derived p50 deltas: pin-check + check `= 21.42 ms`, 61-mod lock scan vs 1-mod `= 0.95 ms`, `--source-path` vs `--source-lock` `= 3.10 ms`.
- Counts: warm hit `typecheck=0, codegen/regen=0, relink=0`; fresh & leaf-edit miss-store `typecheck=61, codegen/regen=61, relink=1`.

### Phase 2 Follow-Up (Documented Only, NOT Edited)
- `drv-pj-emitmod` (`seed/90-drv.kotoba:767`) still calls `io-write-text` (`FS2` form 66 string-to-string, kind 1), causing `SIGTRAP` (`rc=-5`) in `fs2-bc-helper-words` on macOS. Switching it to `io-write-bytes` (kind 8) in `seed/02-io.kotoba` / `seed/90-drv.kotoba` remains deferred to Phase 3 (`root.json` repin) to unlock per-module `KSEEDO1` reuse on Mac leaf edits.

## 6. Phase 2 Final — Rebased onto PR #1984 (`opt2_d4`), Combined Repin & Final `dan-lan` Evidence

Rebased cleanly onto `91b022e2587b7444c25b455be515c0558016d70a` (PR #1984 `KOTOBA-1062` `opt2_d4` + PR #1983 `KOTOBA-1064`); `seed/41-a64gen.kotoba`, `seed/bench/registry-arm.kotoba`, `amu-full-root.macho`, `kotoba-packager-root.macho`, and `root.json` remain exact as merged in #1984.

### Phase 2 Fixes
- **Live `opt2_d4` T2 budget binding** (`seed/macos-cli-cache.kotoba` + `seed/macos-cli.kotoba`): updated `KPC-INLINE-META-DEFAULT` to `"opt2_d4:depth=4,tries=256,kept=128,words=1536,cost=16384"` and added `kpc-inline-meta-current` reading `t2-xdepth-max`, `t2-xtry-max`, `t2-xkept-max`, `t2-xwords-max`, `t2-xcost-max` directly from `seed/41-a64gen.kotoba` (alongside `MC-COMPILER-SHA256` binding the entire compiler lineage). Pre-`opt2_d4` entries (`"t2-default-v1:xtry=65536"`) miss and rebuild cleanly (`corrupt-regen` / `kpc-unit2` 24/24).
- **Fixed simultaneous initial-`mkdir` `EEXIST` race** (`kpc-ensure-dir`): on `errno == 17` (`EEXIST`), re-verify strictly via `AMUH` op `40` (`0700`, `uid == euid()`, `O_NOFOLLOW_ANY | O_DIRECTORY`). Still 100% fail-closed on real symlinks, foreign owners, and loose modes; `concurrency-8` now produces **0 `insecure` statuses** (e.g. `["contended", "contended", "miss-store", "miss-store", "contended", "contended", "contended", "miss-store"]`, byte-exact outputs, 0 stale `tmp-*`, follow-up `hit`).
- **Preserved exact `ELOCK` diagnostic** (`seed/macos-cli.kotoba`): restored `"ELOCK project files must use canonical .kotoba paths"` when a valid KSL2 lock names a non-`.kotoba` file, passing `check-public-macos-product.cljc` (`locked-project-non-kotoba-path`).

### Combined Repin & Verification Gates
- Repinned `amu-cli.macho` (`3,219,392` bytes, SHA-256 `617666e9b869c9bbb1a044cafd7f242bacf26f3665b1a58b1395224456c7cff1`), `cli.json`, and `examples/foundation-starter/MACOS-ARM64.md`.
- `amu-cli.raw`: `3,117,232 / 4,456,448` (`69.95%`, **`1,339,216` bytes / `1.28 MiB` free**, `40.9×` `default-floor-raw = 32,768`).
- `repin-all-pins.cljc --check`: `PASS_ALL_PINS_CURRENT` (`PASS_MAC_NATIVE_USER_TARGET_SELFHOST a4c92322...`).
- `check-macos-core-adoption.cljc`: `PASS_MAC_CORE_ADOPTION_FIXED_POINT`.
- `check-public-macos-product.cljc`: `PASS_ORDINARY_MACOS_CLI 135 native observations` / `PASS_PUBLIC_MACOS_PRODUCT`.
- `check-kotoba-1062-controls.cljc`: `PASS_KOTOBA_1062_CONTROLS`.
- `check-macos-compile-dev.cljc`: `PASS_MACOS_COMPILE_DEV 617666e9...`.
- `test_macos_cli_build.cljc`: `PASS_TEST_MACOS_CLI_BUILD_AUDIT count= 10` (fallback runner; `pytest` absent in uv Basilisp tool env).
- `kpc-unit2`: `PASS_KPC_UNIT` (24/24 native assertions incl. live `opt2_d4` budget match, pre-`opt2_d4` rejection, HW==SW SHA-256).
- `check-macos-persistent-cache.cljc`: `PASS_KOTOBA_1063_PERSISTENT_CACHE 617666e9...` (10/10 tamper/stale auto-regen, 0 `insecure` in `concurrency-8`).
- Negative controls: 2/2 same-length 1-bit tamper (`rc=70 EPROVENANCE`), 5/5 KSL2 negative (`rc=1 ELOCK`), 8/8 `--source-path` rejection checks.

### Final Quiet 24-Trial `dan-lan` Results (`quiet = true`)
Full raw JSON, host metadata, and typed `.mts` harness: [`docs/benchmarks/kotoba-1063-final-20261221/`](../benchmarks/kotoba-1063-final-20261221/README.md).
- `61-mod --source-lock warm-hit`: **p50 `24.86 ms` / p95 `25.71 ms` / max `26.66 ms` (`24/24 < 50 ms`)**
- `61-mod --source-path warm-hit`: **p50 `28.20 ms` / p95 `29.37 ms` / max `30.13 ms` (`24/24 < 50 ms`)**
- `61-mod fresh` / `leaf-edit miss-store`: p50 `284.03 ms` / `282.84 ms` (FD3 root compile `241.26 ms`, extract `1.12 ms`, packager `1.28 ms`, codesign `5.26 ms`; counts `0/0/0` on hit, `61/61/1` on miss).
- Combined `1062+1063` clean builds (`bench-1062.mts`, 24 reps vs Apple Clang 21 on `dan-lan`): `chain-1` `47.27 ms` (Clang `42.00 ms`), `chain-128` `128.28 ms`, `chain-1024` `421.19 ms`, `chain-4096` `1,767.76 ms`; `fanout-1` `54.43 ms`, `fanout-128` `100.31 ms`, `fanout-1024` `153.06 ms`, `fanout-4096` `485.97 ms`.
