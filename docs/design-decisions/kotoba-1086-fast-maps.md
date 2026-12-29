# KOTOBA-1086 Design Decision Scoring & Benchmark Summary — Fast Large Maps

Date: 2026-12-25
Scope: `codex:KOTOBA-1086` (`amu#2039`, preview.5)
Base: `com-junkawasaki/kotoba-1095-inline-loop` (`378466276`, `MM-NODE-CAP 860160`, `MM-WORDS 33,521,664 < 2^25`)
Policy: `com-junkawasaki/west-manifest` `docs/process-cycle/ontology/design-decision-policy.mts`
Criteria set: `design-default@2026-12-18.2` (canonical weights fixed by policy, never set by deciding agent)
Status: proposal-only record (`Data != Authority`; `requiresOwner: false`)

## 1. Benchmark Results (10 MB `top.kotoba`, 24 alternating runs)

Input: `docs/benchmarks/kotoba-1073-tools-20261225/data.py 10000000` (`text_bytes = 10,000,005`).
All outputs matched byte-for-byte against `top.c` and `top.py`.

### Linux x86-64 (`gad`, Ryzen AI Max+ 395, kernel 7.0.0-38-generic)

- Python: `/usr/bin/python3` (`Python 3.12.3`)
- Command: `taskset -c 12 <bin> -- 10` (gated on SMT sibling CPU 28 idle >= 95%)
- `load_start: [3.57, 5.46, 7.45]`, `load_end: [4.27, 5.14, 7.04]`

| Implementation | Median (ms) | Min (ms) | p95 (ms) | vs Python 3.12.3 | vs C | Peak RSS (MB) | Discards |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `Kotoba-base` (`1168a3727`) | 1836.1 | 1790.3 | 1903.6 | 10.67× | 76.20× | 790.3 | 7 |
| `Kotoba-step1` (`8ce3f6ed6`) | 1153.5 | 1131.0 | 1228.0 | 6.70× | 47.87× | 790.5 | 4 |
| `Kotoba-4a` (inline pair/span, byte-0) | 1084.2 | 1057.2 | 1143.1 | 6.30× | 44.99× | 790.1 | 4 |
| **`Kotoba-fast-maps`** | **285.3** | **274.3** | **297.4** | **1.66×** | **11.84×** | **82.2** | **3** |
| `Python-3.12.3` | 172.1 | 168.6 | 184.4 | 1.00× | 7.14× | 102.0 | 4 |
| `C` (`cc -O2`) | 24.1 | 23.1 | 25.1 | 0.14× | 1.00× | 11.6 | 3 |

### Apple M4 arm64 (`issachar-lan`, Darwin 25.6.0)

- Python: `/usr/bin/python3` (`Python 3.9.6`, matching preview.4 benchmark page)
- Command: `/usr/bin/python3` running `<bin> -- 10` (after warm-up clearing first-run ad-hoc signing check)
- `load_start: [1.39, 1.77, 1.77]`, `load_end: [2.39, 1.98, 1.84]`

| Implementation | Median (ms) | Min (ms) | p95 (ms) | vs Python 3.9.6 | vs C | Peak RSS (MB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `Kotoba-base` (`1168a3727`) | 3622.7 | 3522.9 | 3666.6 | 22.38× | 184.34× | 775.8 |
| `Kotoba-step1` (`8ce3f6ed6`) | 592.0 | 578.4 | 610.9 | 3.66× | 30.13× | 775.8 |
| **`Kotoba-fast-maps`** | **181.5** | **177.8** | **188.2** | **1.12×** | **9.24×** | **76.5** |
| `Python-3.9.6` | 161.9 | 158.6 | 168.4 | 1.00× | 8.24× | 104.3 |
| `C` (`cc -O2`) | 19.7 | 19.4 | 22.5 | 0.12× | 1.00× | 13.0 |

Target (`<= 2.00×` Python on both systems): **MET** (`1.66×` Linux x86-64, `1.12×` Apple M4). Peak RSS dropped **9.6×–10.1×**, below Python on both systems.

## 2. Independent Review of Step 1 (`com-junkawasaki/growth-1086-compare`, `8ce3f6ed6`)

- `kxrt-compare` in `seed/76-x86_64-static-rt.kotoba` and `seed/77-aarch64-static-rt.kotoba`: bounds checked via `kxrt-pair`/`kxrt-span`, mark checked before skipping UTF-8 validation, 8-byte word equality loop strictly inside `[a, a+n)` and `[b, b+n)`, unsigned byte fallback preserves ordering for UTF-8 bytes >= `0x80`, handles empty keys, shared prefixes, and length-only differences.
- `seed/macos-fs2-runtime-packager.kotoba`: `compare-look-words` (`@8140..8192`) fits before `RAW-START = 8192`, `x2` preserved on fast and fallback paths, unsigned `rev` + `cmp` + `cset hi`/`csinv hs` verified on `issachar-lan`, stack 16-byte aligned; KOTOBA-1084/1085 patch on word 12 of `pure-helper-words` preserved.
- `fuzz/maps/strings.py`: 40 programs / 19,200 comparisons, **0 wrong** on both Linux x86-64 and Apple M4.

## 3. Profile Table (`top-step1`, 10 MB text)

| Component | Linux x86-64 (`gad`, 1135 ms) | Apple M4 (`issachar-lan`, 593 ms) |
| --- | ---: | ---: |
| Reading (`slurp`) | 4.4 ms (0.4%) | 11.8 ms (2.0%) |
| Scanning (no substr/lower) | 82.8 ms (7.3%) | 32.0 ms (5.4%) |
| `string-substring` | 41.3 ms (3.6%) | 8.9 ms (1.5%) |
| `lower` | 21.5 ms (1.9%) | 18.6 ms (3.1%) |
| Sort/print | ~0 ms | 2.6 ms (0.4%) |
| String compare (`kxrt-compare` / `kxrt-pair` / `__mt-cmp`) | ~552 ms (48.7%) | ~160 ms (27.0%) |
| Path copy / alloc (`__mt-refs` / `__mt-putnode` / `kernel_init_pages` / etc.) | ~324 ms (28.5%) | ~240 ms (40.5%) |
| Tree walk / search (`__mt-child` / `__mt-find` / `__mt-slot`) | ~101 ms (8.9%) | ~119 ms (20.1%) |

## 4. Design Decision Score

Question: How should `kotoba-lang/amu` speed up large map updates (`top <= 2×` Python on both Apple M4 and Linux x86-64) without changing persistent map semantics or raising any compiler table?

| Option | `verified-goal-throughput` (w=4) | `reversibility` (w=3) | `canonical-source-alignment` (w=3) | `impact-containment` (w=2) | `operational-simplicity` (w=1) | `cost-performance` (w=3) | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **A**: String compare fast-paths only (Step 1 + Step 4a) | 5 (20) | 10 (30) | 8 (24) | 9 (18) | 9 (9) | 4 (12) | **113** |
| **B**: Persistent B+tree tuning only (wider/narrower nodes, always copy) | 4 (16) | 8 (24) | 7 (21) | 8 (16) | 4 (4) | 3 (9) | **90** |
| **C (Selected)**: Two-layer single-owner in-place B+tree (`MUT_BIT` bit 60 runtime mark + conservative compile-time `lw-mt-own` proof) + direct-mapped 1-word/bucket string entry cache (verified by exact key equality, cleared per-leaf on insert/split) + Step 1 & Step 4a compare fast-paths + `seed/21-check.kotoba` literal folding (zero table raise) | 10 (40) | 9 (27) | 9 (27) | 9 (18) | 6 (6) | 10 (30) | **148** |
| **D**: Aggressive compile-time alias analysis without runtime `MUT_BIT` guard | 9 (36) | 5 (15) | 5 (15) | 4 (8) | 3 (3) | 9 (27) | **104** |

- **Option C selected** (`148 > 113 > 104 > 90`, no tie, all scores present).
- Every in-place mutation in `__mt-mput` is gated by **both** compile-time `lw-mt-own` (`md` bit `2048`) **and** runtime `MUT_BIT` (bit 60 of `V[1]`). When either is absent, `__mt-put` copies via the persistent B+tree path.

## 5. Aliasing Protection Matrix (`fuzz/maps/aliasing.py`)

| Case | Scenario | Protection Layer | Linux x86-64 | Apple M4 |
| --- | --- | --- | --- | --- |
| 1a/1b | Function returning its argument / one of two args (`:i64`, `:string`) | `lw-mt-own` (`c >= np`) + `MUT_BIT` (`own=0`) | PASS | PASS |
| 2a | Old map used in later argument of same call | `lw-mt-own` (read of `c` after `ip`) + `MUT_BIT` | PASS | PASS |
| 2b/2d | Old map snapshot kept in `recur` (`:i64`, `:string`) | `lw-mt-own` (alias `old = cur`) + `MUT_BIT` | PASS | PASS |
| 2c | Old map used in other branch of `if` | `lw-mt-own` (`c >= np`) + `MUT_BIT` | PASS | PASS |
| 2e | Old map read between `assoc` and `recur` | `lw-mt-own` (`ip < j < sc` read rejected) + `MUT_BIT` | PASS | PASS |
| 3 | Vector, list, record, option, set, or outer map holding the map | `lw-mt-own` (escape rejected) + `MUT_BIT` | PASS | PASS |
| 4 | Two params = same map; two `let` names = same map | `lw-mt-own` (`c >= np` & alias rejected) + `MUT_BIT` | PASS | PASS |
| 5 | `fn` value operating on map (`OP-FADDR`; Kotoba `fn` does not capture maps) | `lw-mt-own` (`OP-FADDR` rejected) + `MUT_BIT` | PASS | PASS |
| 6 | Non-tail recursion with map used after call | `lw-mt-own` (`c >= np`) + `MUT_BIT` | PASS | PASS |
| 7 | Multi-file project passing map through exported function | `lw-mt-own` (`c >= np` across export) + `MUT_BIT` | PASS | PASS (`projects.py`) |
| 8 | `keys`, `count`, `typed-map-equal` while changed version is alive | `lw-mt-own` + `MUT_BIT` | PASS | PASS |
| 9 | Map made before `arena-scope` changed inside it, and map created/changed inside `arena-scope` | `lw-mt-own` (`OP-RT 224/232` rejected) + `MUT_BIT` | PASS | PASS |

All 14/14 Linux and 14/14 M4 single-file aliasing checks match expected values and the older copying compiler (`bin/amu-linux-x86_64` / `seed/bootstrap/aarch64-macos/amu-full-root.macho`).

## 6. NODE Headroom & Reproducibility

- No table raised (`MM-WORDS = 33,521,664 < 2^25`, `MM-NODE-CAP = 860,160`).
- Tightened `seed/21-check.kotoba`: deleted 133 dead/single-use `ck-r6b-t-*` helper definitions, inlined 43 single-use calls, folded 89 pure `(string-concat LIT LIT)` pairs (`-10,172` bytes).
- Measured exact remaining room (binary search on `(defn- _p [] :i64 (+ 0 ...))` on `gad`): **2,170 free `0`-literals (~2,176 free NODE records)**, exceeding the `>= 1,000` target.
- Fixed `__mt-hash` and `__mt-mut?` topological order inside `ck-mt-lib` (moved below `__mt-copy` so callers precede callees in `lw-mt-fns`; resolved `projects.py` `E7102` / `E4203`).
- Self-reproduction:
  - Linux x86-64 `host-entry`: `F1 == F2 == F3` (`8,284,048` B, `sha256 = a0c2613346ceedf57dc4dd928e9cc812fe5341059b0fd7d3db4cde8e7c2d89c3`).
  - Apple M4 arm64 raw: `F1 == F2 == F3` (`de42996b6ed4ed78`).

## 7. Verification Summary (Both Platforms)

| Suite | Linux x86-64 (`gad`) | Apple M4 arm64 (`issachar`/`dan`/`zebulun`) |
| --- | --- | --- |
| `fuzz/maps/model.py` (4 versions alive in 100%, `:i64`, `:string`, collection keys, maps & sets) | **5,000 / 5,000** (`82,647` seqs, `2,243` `<=32`, `2,757` `>31`, `242.1 s`) | **5,000 / 5,000** (`1,700 + 1,700 + 1,600`; `82,647` seqs, `2,243` `<=32`, `2,757` `>31`) |
| `fuzz/maps/large.py` (up to 100,000 entries, 300,000 ops) | **24 / 24** (`4.2 s`) | **24 / 24** (`6.7 s`) |
| Custom `own=1` mutable B+tree & cache stress (up to 100k `:i64` / 20k `:string`, `""`, prefix, UTF-8 `é`, `INT64_MIN`/`MAX`, fallback >49,152 words) | **60 / 60** (`6.7 s`) | covered by `top-fm3` & `aliasing.py` |
| `fuzz/maps/aliasing.py` (all 9 cases vs expected & old copying compiler) | **14 / 14** | **14 / 14** (case 7 via `projects.py`) |
| `fuzz/maps/projects.py` (cross-module maps & sets) | **196 / 196** | **196 / 196** |
| `fuzz/maps/strings.py` (19,200 comparisons) | **40 / 40, 0 wrong** | **40 / 40, 0 wrong** |
| `fuzz/maps/literals.py` (incl. 6 duplicate-key refusals) | **40 / 40, 0 wrong** | **40 / 40, 0 wrong** |
| Byte-identity (`378466276` vs `378466276` + `seed/21-check.kotoba` literal folding only, fixed output basename) | **659 programs (1,185 built, 289 refused), DIFFERENT: 0** (`63.5 s`) | N/A |
| Self-reproduction (`F1 == F2 == F3`) | **PASS** (`a0c2613346ceedf5`) | **PASS** (raw `de42996b6ed4ed78`) |

Note: `top-fm` on Linux was checked via `objdump -d` to confirm `mov $0x806,%ecx` (`own=1`) at the `call <__mt-put>` site in `count-words`.

