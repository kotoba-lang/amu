# Automatic scalar arena reclamation (`KOTOBA-1071`) · 2026-12-24

Reuses existing ABI v6 scalar `arena-scope` runtime slots (`OP-RT 224` enter / `OP-RT 232` leave) in `seed/30-lower.kotoba` across AArch64 macOS, AArch64 Linux, x86_64 Linux, and wasm32 (which slices `kxrt-slot-224`/`kxrt-slot-232` directly from `seed/77-aarch64-static-rt.kotoba`). Adds opt-in poison mode (`KEXE_ARENA_POISON=1`, `G+800`) to `seed/76-x86_64-static-rt.kotoba` and `seed/77-aarch64-static-rt.kotoba`.

## Design decision (`design-decision-policy.mts`)

Recorded in [`design-decision.json`](design-decision.json) (`criteriaSet`: `design-default@2026-12-18.1`, `outcome: "agent-executes"`, `inputsDigest`: `ee5eb17ef5ed2f9e945e5e7fbbe10a386e2c2a2507897af29f80e53032a2521a`):

| Rank | Option | Total |
| -- | -- | --: |
| 1 | `scalar-fn-and-loop-reset` | **114** |
| 2 | `scalar-fn-reset` | 109 |
| 3 | `scalar-loop-reset` | 103 |
| 4 | `small-value-copy-loop` | 68 |
| 5 | `rc-or-copying-gc` | 36 |

## Value-origin / handle-taint safety analysis (soundness fix for `:i64`-typed handles)

An earlier draft (`3b1262b65`) relied on static types (`TY-I64`, `TY-BOOL`, `TY-F64`). Because Kotoba represents `pair`, records, variants, options, results, strings, vectors, and bytes as unboxed `:i64` handles at runtime, a function or loop returning or carrying a `pair` handle looked scalar and was released too early.

The current pass (`lw-ar-taint-fn` in `seed/30-lower.kotoba`) runs a **flow-sensitive, interprocedural value-origin fixed-point** directly on lowered SIR over a 16-bit monotone bitwise-OR lattice:

- `0` (`PURE-NUM`): proven plain integer, boolean, or f64 — cannot be or contain a heap handle.
- `bit 0` (`1`, `LOCAL-MAYBE-HANDLE`): may be a heap handle created or extracted inside the current scope (or derived via arithmetic/copy/join/call from one).
- `bit k` (`1 << k`, `k = 1..15`, `PARAM-k`): derived from the caller's `k`-th parameter (local slots `1..np`; functions with `np > 15` fail closed to `1`).

A function is auto-scoped only when `safe[f] == 1`, `acyc[f] == 1`, `alloc[f] == 1`, `ret-st[f] == 0` (proven `PURE-NUM` on all paths), and static depth `<= 64`. A loop is auto-scoped only when `safe[f] == 1`, `acyc[f] == 1`, `alloc == 1`, `lbad[lh] == 0` (no carried slot at any `recur` leave and no loop exit result has `bit 0` set), and depth `<= 64`. Any oversized frame (`w > 512`), oversized label span (`lspan > 4096` or `lspan * w > 65536`), non-converging fixed point (`> 16` iterations), unknown opcode/RT slot, or `OP-RT 208` (`vector-assoc-in-place`) storing a non-zero tainted value fails closed.

### Complete audit of every SIR opcode and `OP-RT` slot yielding an `:i64`-typed handle

Derived from `seed/00-ns-static.kotoba`, `seed/30-lower.kotoba`, `seed/77-aarch64-static-rt.kotoba`, and `seed/73-keyword-intern.kotoba`.

#### SIR opcodes (`OP-FN..OP-RET2`, all 26)

| Opcode | Code | Origin rule | Scoped? |
| -- | --: | -- | -- |
| `OP-CONST` | 3 | `0` (`PURE-NUM`) | allowed |
| `OP-TAB` | 21 | `0` (`PURE-NUM`, compile-time literal i64 table) | allowed |
| `OP-CMP` | 7 | `0` (`PURE-NUM`, boolean `0`/`1`) | allowed |
| `OP-LGET` / `OP-LSET` | 4 / 5 | copy taint (also tracks `atom`/`deref`/`reset!`, which lower to `OP-LGET`/`OP-LSET`) | allowed |
| `OP-BIN` | 6 | `taint(b) \| taint(b+1)` (blocks arithmetic hiding such as `(+ (pair a b) 0)`) | allowed |
| `OP-UN` | 8 | `0` for `UOP-NOT`; else `taint(b)` | allowed |
| `OP-STR` / `OP-VEC` / `OP-VECP` | 16 / 17 / 24 | `1` (`LOCAL-MAYBE-HANDLE`) | allowed (cannot escape) |
| `OP-CALL` | 13 | interprocedural `ret-st[g]`: `bit 0` plus `taint(arg k)` for each `bit k` set | allowed if callee safe |
| `OP-RT` | 14 | per-slot table below | per-slot allowlist |
| `OP-CAP` | 15 | `1` | **forbidden** |
| `OP-FADDR` / `OP-CALLI` | 22 / 23 | `1` (closures / `fn-ref` / indirect calls / HOFs) | **forbidden** |
| `OP-RES2` / `OP-RET2` | 25 / 26 | `1` (effect handlers / `resume`) | **forbidden** |
| `OP-FN`/`OP-END`/`OP-LABEL`/`OP-BR`/`OP-BRZ`/`OP-BRNZ`/`OP-FUEL`/`OP-RET`/`OP-TRAP` | 1,2,9–12,18–20 | CFG fixed-point join / return accumulation | control flow |

#### `OP-RT` slots (all 29 slots)

| Slot | Name / AST head(s) | Result origin | Notes |
| --: | -- | -- | -- |
| `48` | `RT-CAP-CALL` | `1` | **forbidden** |
| `56` | `RT-PAIR-NEW` (`pair`, `defrecord`, `record-new`, `variant-new`, `option-some`, `result-ok`/`err`, abort wrap) | `1` | handle typed `:i64` |
| `64` | `RT-PAIR-FIRST` (`pair-first`, `record-get`, variant/option/result payload) | `1` | conservative: may hold inner handle (`c3`) |
| `72` | `RT-PAIR-SECOND` (`pair-second`, `record-get`, result tag) | `1` | conservative: may hold inner handle (`c3`) |
| `72` (marker `720000000`) | `HD-STRING-LENGTH`, `HD-STRING-BYTE-LENGTH` | `0` | compile-time marker, rewritten to `72` before backend |
| `80` | `__r6-kgput` | `1` | **forbidden** (global graph write) |
| `88` | `__r6-kgget` | `1` | reads global graph (may hold handle) |
| `96` | `__r6-kiput` | `1` | **forbidden** (global intern write) |
| `104` | `__r6-kiget` | `1` | reads global intern table (may hold handle) |
| `112` | `RT-STRING-EQUAL` | `0` | returns `0`/`1` |
| `120` | `RT-STRING-CONCAT` | `1` | string handle |
| `128` | `RT-TYPED-CAP-CALL` | `1` | **forbidden** |
| `136` | `RT-STRING-SUBSTRING` | `1` | string handle |
| `144` | `RT-STRING-CODE-POINT-AT` | `0` | Unicode scalar value |
| `152` | `RT-VECTOR-NEW-EMPTY` | `1` | vector handle |
| `160` | `RT-VECTOR-CONJ` | `1` | new vector handle |
| `168` | `RT-VECTOR-COUNT` | `0` | vector/bytes length |
| `176` | `RT-VECTOR-AT` (`vector-at`, `nth`, `map-get`, `list-nth`, `set-nth`) | `1` | conservative: `:vector-i64` may hold handles (`c5`) |
| `176` (marker `176000000`) | `HD-BYTES-AT` | `0` | compile-time marker, rewritten to `176` before backend (`0..255` enforced by `kxrt-bytes-ok?`) |
| `184` | `RT-VECTOR-ASSOC` | `1` | new vector handle |
| `192` | `RT-VECTOR-DROP` | `1` | new vector handle |
| `200` | `RT-VECTOR-ALLOC` | `1` | new vector handle |
| `208` | `RT-VECTOR-ASSOC-IN-PLACE` (`vector-assoc!`) | preserves `h` | **fails closed (`safe=0`) if stored value taint `!= 0`** |
| `216` | `RT-STRING-INDEX-OF` | `0` | byte index or `-1` |
| `224` / `232` | `arena-scope` enter / leave | no value change | allowed |
| `240` | `RT-STRING-COMPARE` | `0` | `-1`/`0`/`1` |
| `352` | `RT-STRING-FROM-UTF8` | `1` | string handle |
| `360` | `RT-BYTES-FROM-VECTOR` | `1` | bytes/vector handle |
| `368` | `RT-BYTES-SLICE` | `1` | bytes handle |
| `376` | `RT-BYTES-CONCAT` | `1` | bytes handle |
| `448` / `456` / `464` / `472` | `RT-BYTES-SHA256` / `BLAKE3` / `*-SCALAR` | `1` | bytes handle |
| any other | unknown | `1` | **forbidden** |

Loops additionally forbid `HD-RESET`, `HD-SWAP`, `HD-ATOM`, `HD-TRY`, `HD-THROW`, `HD-FN`, `HD-FN-REF`, `HD-INVOKE`, `HD-APPLY`, `HD-CALLK`, `HD-CALLV`, `HD-HOF-MAP`, `HD-FILTER`, `HD-REDUCE`, explicit `arena-scope`, and direct self-calls.

## Measurements after soundness fix (`taint4`, `raw/results.json`)

### Apple M4, 24-rep alternating paired (`1567946f8` pre vs `taint4` post vs Clang 17 `-O2`)

| Project | Pre p50 (ms) | Post `taint4` p50 (ms) | Clang `-O2` p50 (ms) | Pre → Post RSS | Page reclaims | Compile ms (5-rep med) | Bin bytes |
| -- | --: | --: | --: | --: | --: | --: | --: |
| `refactor-suite` | 87.330 | **70.259** (-19.5%, 15.47× C) | 4.543 | **996.49 → 8.09 MB (-99.19%)** | 60,982 → **655** | 95.8 → 96.3 | 165,984 → 165,984 |
| `ksl-manifest` | 38.707 | **38.493** (-0.6%, 7.17× C) | 5.370 | **53.28 → 1.51 MB (-97.17%)** | 3,413 → **253** | 81.5 → 82.3 | 116,736 → 116,736 |
| `syntax-conv` | 1.605 | **1.552** (-3.3%, 1.04× C) | 1.491 | 2.26 → 2.24 MB (-0.9%) | 299 → 298 | 74.4 → 74.6 | 116,736 → 116,736 |

### Slower / remaining gaps (same table, not hidden)

- `refactor-suite` stays at **15.47× Clang `-O2`** (target `< 5×`): profiling showed `cst/read` on input `T4` accounts for **405.78 MB / 474.5M instructions** because Mac runtime (`seed/macos-fs2-runtime-packager.kotoba` `vector-helper-words`) lacks the `region-map` capacity-doubling growth already present in `seed/76` and `seed/77`, causing `O(N^2)` copying inside `push-tok`. In addition, Mac `scope-words` zeroes released vector items word-by-word on leave (`+47.8M` instructions on `refactor-suite`).
- `ksl-manifest` stays at **7.17× Clang `-O2`**: `valid?`/`file-count` account for `443.8M` instructions (50.5%) while using only `4.95 MB` (string code-point/substring calls, not arena allocation).
- `c4.kotoba` (pairs used and dropped inside a function) is conservatively not scoped because `pair-first` returns `LOCAL-MAYBE-HANDLE` and `OP-BIN` propagates taint; it still returns `999000` cleanly.
- `HD-BYTES-AT` is marked `PURE-NUM` because `kxrt-bytes-ok?` clamps items to `0..255` (the same unboxed-integer property allows forging small handles `1..255` via arithmetic constants like `(+ 0 1)`).
- `/play/` `wasm32-wasi` linear memory remains **423.19 MiB** because `seed/82-wasm32-rt.kotoba` eagerly maps `KXRT-ITEMS` (`33,554,432` words) and other buffers up front via `kxrt-map` at `kxrt-start`.
- `KEXE_ARENA_POISON=1` is implemented on Linux (`seed/76`, `seed/77`). macOS runtime poison mode is not yet implemented; the 620-program soundness corpus ran with `KEXE_ARENA_POISON=1` on Linux x86_64.

### 63-module self-host fixed point (`F2 == F3`, Apple M4)

| Generation | Compile time (ms) | Max RSS | Page reclaims | Raw sha256 prefix |
| -- | --: | --: | --: | -- |
| `F0` (baseline `amu-full-root`) | 12,095.3 | 434.96 MB | 26,708 | — |
| `F3` (`taint4`, compiled by `F2`) | 13,870.0 | **277.20 MiB (290.66 MB, -33.2%)** | **19,832** | `f610b50ff0587c92` (`F2 == F3` byte-identical) |

### Soundness regression & fuzz verification

- **7 `mem-review/` cases (`a1`, `a2`, `c1`, `c2`, `c3`, `c4`, `c5`)**:
  - `aarch64-macos`: **7/7 PASS** (`11044`, `11044`, `1009`, `4950`, `506`, `999000`, `6051`).
  - `x86_64-linux` (normal + `KEXE_ARENA_POISON=1`): **7/7 PASS**.
  - `wasm32-wasi` (`node:wasi`): **7/7 PASS**.
  - `wasm32-browser` (executed with `kotoba:host` stub in Node): **7/7 PASS** (`11044`, `11044`, `1009`, `4950`, `506`, `999000`, `6051`; `32,458–32,749 B`).
- **Differential + poison fuzz corpus (`scripts/seed/check-arena-reclaim-soundness.py --count 600`)** on Linux x86_64 (`gad`):
  - **620 passed, 0 failed, 3 skipped** (all 3 skips were unsupported syntax in extra adversarial drafts: `atom` escaping let, `option-some`, annotated `fn` literal parameter — rejected identically by baseline and new compiler).
  - Every passing program matched baseline `(returncode, stdout)` both normally and under `KEXE_ARENA_POISON=1`.

### Next steps for `< 5× C` and `/play/`

1. Port `region-map` capacity-doubling growth from `seed/76`/`seed/77` into `seed/macos-fs2-runtime-packager.kotoba` (`vector-helper-words`) to remove `O(N^2)` `vector-conj` copying on Mac (`refactor-suite`).
2. Switch Mac `scope-words` to high-water-mark zeroing at `vector-alloc` (matching `seed/76`/`seed/77` `G+760`) to remove the word-by-word zero-on-leave loop.
3. Land `amu#1988` (separate small PR): reuse `M` via `pj-reset` on `ck-hint-again?` retries in `xg-front-h`/`xg-front-raw-h` and emit `:arena :vector-items-exhausted` instead of bare `SIGILL`.
