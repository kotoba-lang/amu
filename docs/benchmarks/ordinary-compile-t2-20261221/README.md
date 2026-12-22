# Ordinary `amu compile` T2 Expansion Budget and `of-run`/`cf-run` Indexing · 2026-12-21

**Linear:** `KOTOBA-1062`
**Run:** `amu-helium-20261221T1024Z`
**Base revision:** `e7de972b4778920f06ea9386e63af488c2c954fd`
**Measurement host:** `issachar-lan` (Apple M4, 10 cores, macOS 26.7.2 / Darwin 25.6.0, SDK 26.2, Node v26.4.0, Apple clang 17.0.0, staged `rustc 1.95.0` — cleaned up after run).

## Root Causes & Changes (`seed/41-a64gen.kotoba`, `seed/bench/registry-arm.kotoba`)

1. **Unbounded recursive T2 expansion (`t2-xcall`) + Step 2 `opt2_d4` policy**:
   - `t2-xcall` passed `d` instead of `(inc d)` to `t2-xinline`, so `(<= depth t2-xdepth-max)` never triggered.
   - Initial PR #1984 (`d=3, kept=64, words=1024, cost=8192`) was held after measuring a reproducible `picojpeg` `+1.28%–+1.47%` median regression and 3/19 Embench payload changes (`picojpeg`, `sglib-combined`, `statemate`) triggering `KREFUSE:1003` in `seed/bench/registry-arm.kotoba`.
   - Step 2 updated the general, non-hardcoded budget constants to:
     - `t2-xdepth-max = 4`
     - `t2-xtry-max = 256` (down from `65536`)
     - `t2-xkept-max = 128`
     - `t2-xwords-max = 1536` (inside `t2-maxops = 2048`)
     - `t2-xcost-max = 16384`
   - When a budget is hit, `t2-xcall` falls back cleanly via `t2-xcall-out` (real call or ordinary already-emitted codegen), preserving semantics, fuel, diagnostics, and signatures. Blanket disabling (`t2-xtry-max = 0`) is NOT used, and ordinary `amu compile` is NOT routed to `compile-dev`.

2. **Quadratic `of-run` / `cf-run` rescans**:
   - Single-pass flat CSR index (`of-idx-build`) using iterative heapsort over `FF-CODE` to compute exact `sf-codeend`, `label-by-fn`, `fix-by-fn`, `fix-target-by-fn`, `fix_lit32_before`, and external raw-branch / `ADR` / literal-load flags.
   - 64-bit FNV-1a content fingerprint (`of-idx-fp`, `of-idx-valid?`) invalidates on any mutation, including **same-length mutations**.
   - Duplicate `FF-CODE` values fall back to the original unindexed checks.

3. **Zero-semantic-change T2 compile-time speedups (`opt2_d4`, +133/-72 lines in `seed/41-a64gen.kotoba`)**:
   - Hoisted `t2-base` in `t2-wzero`, `t2-wfill`, `t2-new`, `t2-clear-x`, `t2-clear-defs`.
   - Generation-stamped `t2-a-hash` (`t2-a-hgen` using unused `t2-a-lpos[0]`, `t2-hclear`/`t2-hget`/`t2-hput`), eliminating 4×4096-slot clears per function.
   - Trimmed `t2-expand` `t2-a-lref` clear to `xlab`, and bounded `t2-clear-blocks`, `t2-dom-init`, `t2-freach`, `t2-loopplan` (`t2-a-bloop`), and `t2-hstats` clears to `nb` instead of `t2-maxb` (512).
   - Single-check `t2-gvn-vals`, change-gated `t2-reassoc` extra `t2-gvn-blocks` passes (`t2-s-rach`, `t2-s-ldch`), acyclic `t2-loopplan` fast-skip (`t2-has-backedge?`).
   - Fast skips via `t2-s-hasmem`/`t2-s-hashnd` (covering `t2-vat`, `t2-vset`, `t2-slen`, `t2-cpa`, `t2-cpz`, `t2-vcnt`, `t2-tab`, `t2-dtab`) for `t2-ldcse`, `t2-chk`, and `t2-handles`, guarding external `t2-a-cls`/`t2-a-cmx` readers (`t2-mid`, `t2-alias-arg`, `t2-hslot`) on `t2-s-nslot > 0`.
   - Variable-width liveness bitsets `nw = min(32, (nv + 64) / 64)` in `t2-ue-all`, `t2-orw`, `t2-newin-w`, `t2-cpw` (with `t2-cpw4` in `t2-descliveness`), and `t2-eqw?`.
   - `seed/macos-cli.kotoba` was intentionally left untouched for `KOTOBA-1063` (HW SHA-256 CLI floor work).

4. **`seed/bench/registry-arm.kotoba` pin refresh (`KREFUSE:1003` preserved)**:
   - Only `id=14 statemate` changed among the 19 Embench `--no-crypto-hw` payloads (`bytes 264184 -> 227864`, `bench 262552 -> 226232`, `verify 263320 -> 227000`, `sha256 46dd8bd8bdf07f397df77edd9fb85a92246ae9e94e505947c69c23f318bb9bbf`). All other 18/19 payloads matched unchanged pins.

## Design Decision Scoring

Evaluated with unmodified canonical `design-decision-policy.mts` weights (`design-default@2026-12-18.2`: `4, 3, 3, 2, 1, 3`): [design-decision.json](design-decision.json).

- Step 1: `opt-c-bounded-t2-and-indexed-passes` (**136**) > `opt-d` (111) > `opt-a` (73) > `opt-b` (47).
- Step 2 re-decision: `opt-d4-opt2` (**141**) > `opt-d6-opt1` (120) > `opt-d3-pr1984` (99).

## Clean-Build Benchmark Results (End-to-End CLI, Median / p95 ms)

All cells ran **24 fresh-process trials** (`okCount = 24, failedCount = 0`).
Note on quietness: `raw/opt2-chain.json` recorded `cpuBusyBeforePct = 12.5%, cpuBusyAfterPct = 3.16%` (`load 1.78 -> 2.43`); `raw/opt2-fanout.json` recorded `cpuBusyBeforePct = 4.97%, cpuBusyAfterPct = 10.2%` (`load 2.43 -> 2.46`). Earlier `raw/chain-*.json`, `raw/fanout.json` all had `<10%` at both endpoints.

| Workload | Size | `opt2_d4` `amu compile` | PR #1984 (`d=3`) | Pre `amu compile` | Apple Clang 17 | rustc 1.95.0 | Output Bytes (`Pre -> opt2_d4`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `chain` | 1 | **118.19 / 132.87** | 131.86 / 136.20 | 106.49 / 133.24 | 45.38 / 67.54 | 58.90 / 84.54 | 51,072 -> 51,072 |
| `chain` | 128 | **211.58 / 225.88** | 222.99 / 228.18 | 710.69 / 729.09 | 54.05 / 74.28 | 75.21 / 97.47 | 346,560 -> **100,320 (-71.1%)** |
| `chain` | 1,024 | **546.53 / 567.37** | 632.21 / 642.89 | 11,281.20 / 11,656.40\* | 92.88 / 100.88 | 161.67 / 184.44 | 2,611,968 -> **428,640 (-83.6%)** |
| `chain` | 4,096 | **2,117.51 / 2,232.55** | 2,370.31 / 2,429.85 | FAILED\* | 176.45 / 181.25 | 469.17 / 484.22 | overflow -> **1,150,944** |
| `fanout` | 1 | **109.27 / 114.12** | 132.65 / 136.34 | 124.25 / 136.17 | 44.14 / 71.12 | 57.93 / 86.07 | 51,072 -> 51,072 |
| `fanout` | 128 | **168.80 / 188.56** | 192.57 / 200.00 | 180.23 / 202.76 | 54.53 / 68.03 | 77.79 / 102.16 | 67,488 -> 67,488 |
| `fanout` | 1,024 | **230.07 / 241.67** | 337.10 / 347.97 | 332.77 / 361.10 | 79.93 / 96.10 | 188.70 / 212.99 | 182,400 -> 182,400 |
| `fanout` | 4,096 | **595.06 / 612.66** | 974.18 / 998.53 | 1,087.48 / 1,124.02 | 167.35 / 184.23 | 717.99 / 744.56 | 559,968 -> 559,968 |

\* Pre-change `chain-1024` used 3 reps (`raw/base-chain.json`); pre-change `chain-4096` failed in 1 rep (`raw/base-chain-4096.json`).

**Low-level `amu-full-root.macho` (`fd3`) vs End-to-End CLI & `KOTOBA-1063` estimate (`~23 ms` HW SHA-256 CLI floor):**
- `chain-1024`: low-level **`397.9 ms`** (`-27.8%` vs PR #1984 `551.4 ms`; `~421 ms` est. with `KOTOBA-1063` vs `rustc` `161.67 ms` / Clang `92.88 ms` — clear Step 3 target after `KOTOBA-1063` lands).
- `fanout-1024`: low-level **`102.1 ms`** (`2.20x` faster than base `224.9 ms`; `~125 ms` est. with `KOTOBA-1063`, faster than `rustc` `188.70 ms`).
- `fanout-4096`: low-level **`421.5 ms`** (`2.40x` faster than base `1,012.1 ms`); **end-to-end `595.06 ms` already beats `rustc` (`717.99 ms`) even before `KOTOBA-1063`.**

## Embench 19, `release-cli-suite`, Execution Speed & CDCI Parity

Raw per-trial arrays (24 interleaved paired trials per workload): [raw/verify_opt2_results.json](raw/verify_opt2_results.json).

- **`bench/embench/release-cli-suite` (19/19 kernels)**: **19/19 byte-for-byte identical** to `e7de972b`.
- **`bench/embench/reproduce-20261015/ports` (19/19 official ports via `bench-verify`)**: **18/19 byte-for-byte identical** to `e7de972b` (including `picojpeg` `109,196 B`, `sglib-combined` `49,776 B`, `xgboost` `66,512 B`). Only `statemate` changed (`264,508 -> 228,188 B`, **-13.7%**, compile `2,133.9 -> 680.5 ms`, **3.14x faster**).
- **24 interleaved paired execution trials (zero regression vs `e7de972b`):**
  - `picojpeg` (20,000 iters, `byte_eq = true`): `243.645 -> 243.717 ms` (`1.00030x`)
  - `sglib-combined` (20,000 iters, `byte_eq = true`): `143.242 -> 142.761 ms` (`0.99664x`)
  - `statemate` (50,000 iters, `byte_eq = false`): `3.670 -> 3.647 ms` (`0.99373x`)
  - `statemate` (2,000,000 iters, `byte_eq = false`): `84.664 -> 84.606 ms` (**`0.99931x`**, paired median `0.99900x`, min `0.985`, p95 `1.006`, max `1.027`)
- **`seed/bench/registry-arm.kotoba` (`--no-crypto-hw`)**: **19/19 match** (18/19 unchanged; `id=14 statemate` refreshed).
- **`seed/cdci/kotoba-gate.kotoba`**: **unchanged** (all 24 static ELF case images byte-for-byte identical).

## Tool Hashes (`opt2_d4` Repinned)

- Post-change `amu-cli.macho`: `56d1bdfbde84ceb21e7470e7505dc07bda80c5b1dec63105f76ec8509bbd43ab`
- Post-change `amu-full-root.macho`: `5595cb7128b18f2463544ba9551eb63519dfd0d8556416691af72ee93a62ee81`
- Post-change `kotoba-packager-root.macho`: `1c2490df64839244d428c43d6b1ac20257b33c2e5cf9b4a3a95f7bcdb1584fdd`
- Pre-change `amu-cli.macho`: `c66e53c7e20db535c9d279ff4d5d9da0cb4832ed8b3cc3136beecfd463a769a8`
- Pre-change `amu-full-root.macho`: `f5bd27763e131bfe8bae988a2358b8dda3a5cc9813e7de2942ea08297504861b`
- Pre-change `kotoba-packager-root.macho`: `1c95379508efade22b0504c63fec01e0a6212d1b64fc74497862c3b7e42231ea`
- Apple clang 17.0.0 (`issachar-lan`): `61e77a2d557f8677a9da3b403c054c8b6e2d2ba5f6389bce100b55b65977df2e`
- rustc 1.95.0 (`b829b733131d4e1673eeebd1f34d06ae1e9ff4977b051313cf42e2a9e79ecf1c`)

## Reproduction

```console
B="docs/benchmarks/ordinary-compile-t2-20261221"
(cd "$B" && shasum -a 256 -c SHA256SUMS)
node "$B/bench-1062.mts" --amu="$POST_AMU" --mode=compile --kind=chain --sizes=1,128,1024,4096 --reps=24 --compilers=amu --out=opt2-chain.json
node "$B/bench-1062.mts" --amu="$POST_AMU" --mode=compile --kind=fanout --sizes=1,128,1024,4096 --reps=24 --compilers=amu --out=opt2-fanout.json
```
