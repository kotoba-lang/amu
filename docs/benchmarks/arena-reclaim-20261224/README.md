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

## Safety invariants (fail-closed)

A function or loop is wrapped in `OP-RT 224`/`232` only when all of the following hold on the final lowered SIR:
1. Scalar result (and scalar loop binders): `TY-I64`, `TY-BOOL`, or `TY-F64`.
2. Non-aborting, non-specialization, `FK-DEFN`/`FK-PRIV` only (no `FK-ADAPTER`, no `FK-LAMBDA`).
3. Strict safe-op allowlist: no `OP-CAP`, `OP-CALLI`, `OP-FADDR`, `OP-RET2`, `OP-RES2`, no `OP-RT 80` (`__r6-kgput`), no `OP-RT 96` (`__r6-kiput`), no unknown `OP-RT` slots.
4. Loops forbid `HD-RESET`, `HD-SWAP`, `HD-ATOM`, `HD-TRY`, `HD-THROW`, `HD-FN`, `HD-FN-REF`, `HD-INVOKE`, `HD-APPLY`, `HD-CALLK`, `HD-CALLV`, `HD-HOF-MAP`, `HD-FILTER`, `HD-REDUCE`, explicit `arena-scope`, and direct self-calls.
5. Acyclic call graph via Kahn topological sort (`acyc = 1`); recursive functions and loops inside recursion cycles are never auto-scoped. Static nesting depth capped at `64` (well below `KXRT-SCOPES = 256`).
6. Allocation witness required: pure non-allocating functions and loops emit zero `OP-RT 224`/`232` ops.

## Measurements (`raw/results.json`)

### Apple M4, 24-rep alternating paired (`1567946f8` pre vs `F3` post vs Clang 17 `-O2`)

| Project | Pre p50 / p95 (ms) | Post F3 p50 / p95 (ms) | Clang `-O2` p50 / p95 (ms) | Pre → Post RSS | Page reclaims | Instr | Bin bytes |
| -- | --: | --: | --: | --: | --: | --: | --: |
| `refactor-suite` | 81.582 / 83.113 | **70.138 / 70.361** (-14.0%, 15.55× C) | 4.509 / 4.732 | **996.49 → 8.09 MB (-99.19%)** | 60,982 → **655** | 1.299B → 1.347B (+3.7%) | 165,984 → 165,984 |
| `ksl-manifest` | 37.297 / 38.595 | 37.760 / 38.184 (+1.2%, 7.14× C) | 5.292 / 5.503 | **53.28 → 1.47 MB (-97.24%)** | 3,413 → **251** | 877.5M → 887.4M (+1.1%) | 116,736 → 116,736 |
| `syntax-conv` | 1.563 / 3.936 | 1.572 / 4.801 (+0.6%, 1.05× C) | 1.494 / 3.178 | 2.26 → 2.24 MB (-0.7%) | 299 → 298 | 11.81M → 11.83M (+0.2%) | 116,736 → 116,736 |

### Slower / remaining gaps (same table, not hidden)

- `refactor-suite` stays at **15.55× Clang `-O2`** (target was `< 5×`): profiling showed `cst/read` on input `T4` alone accounts for **405.78 MB / 474.5M instructions** because the Mac runtime (`seed/macos-fs2-runtime-packager.kotoba` `vector-helper-words`) lacks the `region-map` capacity-doubling growth already present in `seed/76` and `seed/77`, causing `O(N^2)` copying inside `push-tok`. In addition, Mac `scope-words` zeroes released vector items word-by-word on leave (`+47.8M` instructions on `refactor-suite`).
- `ksl-manifest` p50 moved `+0.46 ms` (`+1.2%`) and stays at **7.14× Clang `-O2`**: `valid?`/`file-count` account for `443.8M` instructions (50.5%) while using only `4.95 MB` (string code-point/substring calls, not arena allocation).
- `Embench` `cli19` (12 of 19 changed, 7 byte-identical): `md5-mix` `1.014×`, `qrduino-gf` `1.009×`, `matmult-int` `1.004×`; faster on `slre-match` `0.908×`, `shellsort` `0.936×`, `huff-freq` `0.951×`, `picojpeg-dct` `0.988×`. Geometric mean across the 12 changed workloads: `0.982×`.

### 63-module self-host fixed point (`F2 == F3`, Apple M4)

| Generation | Compile time (ms) | Max RSS | Peak footprint | Page reclaims | Raw bytes |
| -- | --: | --: | --: | --: | --: |
| `F0` (baseline `amu-full-root`) | 12,095.3 | 434.96 MB | 432.51 MB | 26,708 | — |
| `F2` (compiled by `F1`) | 12,779.3 | 436.17 MB | 433.65 MB | 26,782 | 4,315,472 |
| `F3` (compiled by `F2`) | 13,547.2 | **289.31 MB (-33.49%)** | **286.74 MB** | **17,818** | 4,315,472 |

`F2` and `F3` are byte-identical (`e1ff1fa35c2c06914d92408bb157fa395cebe80c2d971bc620774c9719d2fda2`).

### Linux x86_64 (`gad`) + `KEXE_ARENA_POISON=1`

| Test | Pre | Post (`F3`) | Post + `KEXE_ARENA_POISON=1` |
| -- | -- | -- | -- |
| `auto_test` (100K iters) | `pairs=400000 pool=1.1MB vecs=300000 items=600000 releases=0` | `pairs=0 pool=0 vecs=0 items=0 releases=200002 rc=155` | `rc=155` PASS |
| `auto_600k` (600K iters) | **1,360.5 MB RSS**, 44,012 minor faults | **4.14 MB RSS (-99.70%)**, 41 minor faults, `releases=1200002`, `rc=0` | `rc=0` PASS |
| `amu-linux-x86_64` compiling `auto_test` | — | — | `34.9 MB RSS`, `115,049` poisoned releases, `rc=0`, output `rc=155` |

### Next steps for `< 5× C`

1. Port `region-map` capacity-doubling growth from `seed/76`/`seed/77` into `seed/macos-fs2-runtime-packager.kotoba` (`vector-helper-words`) to remove `O(N^2)` `vector-conj` copying on Mac (`refactor-suite`).
2. Switch Mac `scope-words` to high-water-mark zeroing at `vector-alloc` (matching `seed/76`/`seed/77` `G+760`) to remove the word-by-word zero-on-leave loop.
3. Fix `amu#1988` (reuse `M` via `pj-read` on checker retries instead of re-allocating a second 254 MiB `MM-WORDS` table, especially for `/play/` wasm32-wasi).
