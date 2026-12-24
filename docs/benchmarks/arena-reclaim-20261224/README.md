# Automatic scalar arena reclamation (`KOTOBA-1071`) · 2026-12-25 (`v3`)

Reuses existing ABI v6 scalar `arena-scope` runtime slots (`OP-RT 224` enter / `OP-RT 232` leave) in `seed/30-lower.kotoba` across AArch64 macOS, AArch64 Linux, x86_64 Linux, and wasm32 (which slices `kxrt-slot-224`/`kxrt-slot-232` directly from `seed/77-aarch64-static-rt.kotoba`). Adds opt-in poison mode (`KEXE_ARENA_POISON=1`, **`KXRT-G-POISON = 4000`**, disjoint from all 102 other `G+` slots) to `seed/76-x86_64-static-rt.kotoba` and `seed/77-aarch64-static-rt.kotoba`.

## Specification: opaque `:i64` handle numbers

Handle integer IDs returned by heap constructors (`pair`, records, vectors, strings, bytes) are **unspecified opaque identifiers** and may change or be reused across releases or after arena reclamation. For example, in `ce_handle_num`, `(let [x (noise 5)] (pair 1 2))` returns `4` without reclamation and `1` with reclamation. Any program that inspects, compares against non-zero integers, converts, or performs arithmetic on a handle integer is unsupported; the analysis below detects and fails closed on those operations so working programs that pass handles through numeric operations keep running safely.

## Design decision (`design-decision-policy.mts`)

Recorded in [`design-decision.json`](design-decision.json) (`criteriaSet`: `design-default@2026-12-18.1`, `outcome: "agent-executes"`, `inputsDigest`: `ee5eb17ef5ed2f9e945e5e7fbbe10a386e2c2a2507897af29f80e53032a2521a`):

| Rank | Option | Total |
| -- | -- | --: |
| 1 | `scalar-fn-and-loop-reset` | **114** |
| 2 | `scalar-fn-reset` | 109 |
| 3 | `scalar-loop-reset` | 103 |
| 4 | `small-value-copy-loop` | 68 |
| 5 | `rc-or-copying-gc` | 36 |

## Value-origin, element-taint & numeric-escape analysis (`v3`)

Addresses all four causes and audit gaps identified in the independent review of `569392a7b`:

1. **Disjoint poison slot (`KXRT-G-POISON = 4000`)**: moved out of `G+800` (owned by `seed/73-keyword-intern.kotoba`). Verified automatically by `check_g_slots()` across `seed/72`, `seed/73`, `seed/76`, `seed/77`, and `seed/82` (disjoint from 102 `G+` slots, 8-byte aligned, `< 8192`).
2. **Strict callee-first depth ordering (`done[]`)**: bottom-up Kahn loop processes `f` only when every `OP-CALL g` already has `done[g] == 1`; both `acyc` and `done` loops run up to `nf` passes (no 64-pass cap).
3. **Explicit `arena-scope` budget isolation (`under-exp[]`)**: functions containing or reachable from an explicit `OP-RT 224` receive zero automatic scopes, preserving the full documented 256-level explicit `arena-scope` limit.
4. **Numeric escape blocking + element taint (`cur-lo`/`cur-hi`, `eret-st`, `esc-st`, `zcur`)**:
   - Tracks two 32-bit masks per slot: `cur-lo` (the value itself) and `cur-hi` (elements stored inside a vector or `pair`):
     - `bit 0` (`1`): `LOCAL-MAYBE-HANDLE` (created or extracted inside the current scope).
     - `bit k` (`1 << k`, `k = 1..15`): derived from caller's `k`-th parameter `lo`.
     - `bit 16+k` (`1 << (16+k)`, `k = 1..15`): derived from caller's `k`-th parameter `hi`.
     - `0`: `PURE-NUM` (proven plain integer, boolean, or f64).
   - Numeric ops (`OP-BIN`, non-`UOP-NOT` `OP-UN`, `OP-CMP` except `CC-EQ` against literal `0`, `OP-RT 200` length, `OP-RT 136/144/176/184/192/208/368/lw-ar-bytes-at` indices) record operand `lo` into `esc-st`. Byte/UTF-8 extraction (`OP-RT 352`, `OP-RT 360`) records vector element taint `hi` into `esc-st`. If a local handle (`bit 0`) escapes numerically, the function fails closed (`safe = 0`).
   - Element taint (`cur-hi`) distinguishes pure-integer vectors/pairs (`refactor-suite`, `ksl-manifest`, `c4`) from vectors/pairs carrying handles (`c5`, `c3`, `ce4_bytes_indirect`, `ce4_utf8_indirect`).
   - `OP-RT 208` (`vector-assoc!`) fails closed if the stored value has `lo != 0`.
5. **Fail-closed opcode classification & single-RET check**: `lw-ar-scan-fn`, `lw-ar-taint-fn`, and `lw-ar-run` use explicit control-op whitelists (`lw-ar-ctrl-op?`); unknown opcodes fail closed (`ok=0` / `bad=1`). Verified automatically by `check_opcode_coverage()` across all 26 `OP-*` definitions in `seed/00-ns-static.kotoba`. Kept functions require `ret-n == 1` at `dec e`.
6. **Core `MM-CODE-CAP` raised `655360 -> 786432`** (`+131072` words in `seed/MEMORY-MAP` and `seed/00-ns.kotoba`, `MM-WORDS = 17,563,648 < 2^25`; `seed/00-ns-static.kotoba` unchanged) so the `seed/MANIFEST` core image fits with headroom.

## Measurements (`v3`, `raw/results.json`)

### Apple M4, 24-rep alternating paired (`pre` vs `v3`; `/usr/bin/time -l` wall ms includes ~1 ms process wrapper equally on both sides)

| Project | Pre p50 (ms) | Post `v3` p50 (ms) | Pre → Post RSS | Page reclaims | Bin bytes |
| -- | --: | --: | --: | --: | --: |
| `refactor-suite` | 89.720 | **71.513** (-20.3%) | **996.49 → 8.09 MB (-99.19%)** | 60,982 → **655** | 165,984 → 165,984 |
| `ksl-manifest` | 38.978 | **38.858** (-0.3%) | **53.28 → 1.51 MB (-97.17%)** | 3,413 → **253** | 116,736 → 116,736 |
| `syntax-conv` | 2.528 | **2.524** (-0.2%) | 2.26 → 2.24 MB (-0.9%) | 299 → 298 | 116,736 → 116,736 |

Reference Clang 17 `-O2` baselines on the same M4 host from the prior `taint4` capture (`raw/results.json`, without `/usr/bin/time -l` wrapper): `refactor-suite` **4.543 ms / 1.90 MB**, `ksl-manifest` **5.370 ms / 1.51 MB**, `syntax-conv` **1.491 ms / 1.51 MB**.

### 63-module self-host fixed point (`F2 == F3`, Apple M4)

| Build | Compile time | Max RSS | Page reclaims | Note |
| -- | --: | --: | --: | -- |
| `F0` (baseline `amu-full-root`) | 12.1 s | 434.96 MB | 26,708 | single run |
| `F3` (`v3` pre-compact, compiled by `F2`) | 13.1 s | **280.94 MiB (294.58 MB, -32.3%)** | **18,140** | `F2 == F3` (`776f0d7b56989f3f`) |

Independent review measured compiler self-build time as **13.3–13.8 s → 13.1–14.1 s** (no clear speedup); this note does not claim a self-build compile-time speedup.

### Slower / remaining gaps (same table, not hidden)

- `refactor-suite` remains ~15.5× Clang `-O2` (target `< 5×`): Mac `seed/macos-fs2-runtime-packager.kotoba` lacks the capacity-doubling `region-map` growth present in `seed/76`/`seed/77` and zeroes released vector items word-by-word on leave.
- `ksl-manifest` remains ~7.2× Clang `-O2`: `valid?`/`file-count` are CPU-bound string code-point/substring calls rather than arena allocation.
- `/play/` `wasm32-wasi` linear memory remains **423.19 MiB** because `seed/82-wasm32-rt.kotoba` eagerly maps `KXRT-ITEMS` (`33,554,432` words) at `kxrt-start`.
- `KEXE_ARENA_POISON=1` is implemented on Linux (`seed/76`, `seed/77`). macOS runtime poison mode and wasm poison mode remain separate follow-up work.
- `aarch64-linux` runtime execution was not tested directly in this cycle (cross-compiled image regenerated and pinned).

## Verification matrix (exact repinned `v3f` binaries)

- **Static checks** (`scripts/seed/check-arena-reclaim-soundness.py`):
  - `G+` slot overlap check: `KXRT-G-POISON=4000` disjoint from 102 `G+` slots.
  - SIR opcode coverage check: all 26 `OP-*` definitions in `seed/00-ns-static.kotoba` explicitly classified in `lw-ar-scan-fn`, `lw-ar-taint-fn`, and `lw-ar-run`.
- **macOS arm64**:
  - `scripts/seed/check-arena-reclaim.cljc`: `refactor-suite` `8,126,464 B` (`<= 100 MiB`), `ksl-manifest` `1,507,328 B` (`<= 16 MiB`), `c4_100k` `4,784,128 B` (`<= 16 MiB`), all **16/16** soundness & counterexample cases (`a1`, `a2`, `c1`, `c2`, `c3`, `c4`, `c5`, `ce1_keyword`, `ce2_chain300`, `ce3_exp_scope_256`, `ce4_str`, `ce4_bytes`, `ce4_bytes_indirect`, `ce4_utf8_indirect`, `ce4_valloc`, `ce4_same`) **PASS**.
  - `scripts/seed/check-macos-arena-scope.cljc`: **PASS** (depth 256 -> `0`, depth 257 -> `70`, underflow -> `70`).
  - `scripts/seed/repin-all-pins.cljc`: **PASS** fixed point after 3 rounds (`F1 == F2`, `G1 == G2 == G3`, `135` native CLI observations, `DESCRIPTORS_CURRENT`).
- **Linux x86_64** (normal + `KEXE_ARENA_POISON=1`):
  - Differential + poison fuzz (`--base 1567946f8 --new bin/amu-linux-x86_64 --count 600 --seed 1071`): **631 passed, 0 failed, 0 skipped**.
  - CI self-poison mode (wired into `qualify-x86-runtime` in `.github/workflows/selfhost-native.yml`, `--count 100 --seed 1071`): **131 passed, 0 failed, 0 skipped**.
  - 3 repository keyword tests (`keyword-intern-boundary`, `browser-keyword-intern`, `native-keyword-flock`): **3/3 PASS** (normal + poison).
- **`wasm32-wasi`** (Node): **17/17 PASS** (`a1..c5`, `ce1_keyword`, `ce2_chain300`, `ce3_exp_scope_256`, `ce4_*`, `ce_handle_num`).
- **CI gate check** (`scripts/ci/test_ci_gate.cljc`): **PASS**.
