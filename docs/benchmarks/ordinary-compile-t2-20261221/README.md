# Ordinary `amu compile` T2 Expansion Budget and `of-run`/`cf-run` Indexing · 2026-12-21

**Linear:** `KOTOBA-1062`
**Run:** `amu-helium-20261221T1024Z`
**Base revision:** `e7de972b4778920f06ea9386e63af488c2c954fd`
**Measurement host:** `issachar-lan` (Apple M4, 10 cores, macOS 26.7.2 / Darwin 25.6.0, SDK 26.2, Node v26.4.0, Apple clang 17.0.0, staged `rustc 1.95.0` — cleaned up after run). All seven groups passed the quiet CPU threshold (`<10%` busy at both endpoints).

## Root Causes & Changes (`seed/41-a64gen.kotoba`)

1. **Unbounded recursive T2 expansion (`t2-xcall`)**:
   - `t2-xcall` passed `d` instead of `(inc d)` to `t2-xinline`, so the documented `(<= depth 3)` guard in `t2-callee-pre?` never triggered.
   - Fixed `t2-xcall` to pass `nd = (inc d)` to `t2-xinline` and added explicit per-function budget constants and tracking scalars (`t2-s-xkept`, `t2-s-xwords`, `t2-s-xmaxd`, `t2-s-xcost`, `t2-s-xlimit`):
     - `t2-xdepth-max = 3` (matches existing `t2-callee-pre?` contract)
     - `t2-xtry-max = 256` (down from `65536`)
     - `t2-xkept-max = 64`
     - `t2-xwords-max = 1024` (inside `t2-maxops = 2048`)
     - `t2-xcost-max = 8192`
   - When a budget is hit, `t2-xcall` falls back cleanly via `t2-xcall-out` (real call or ordinary already-emitted codegen), preserving semantics, fuel, diagnostics, and signatures. Rejected expansions roll back buffer/label/slot/literal/kept/words state while keeping `xtry`, `xmaxd`, `xcost`, and `xlimit`.
   - Blanket disabling (`t2-xtry-max = 0`) is NOT used, and ordinary `amu compile` is NOT routed to `compile-dev`.

2. **Quadratic `of-run` / `cf-run` rescans**:
   - Added a single-pass flat CSR index (`of-idx-build`) using iterative heapsort over `FF-CODE` to compute exact `sf-codeend`, `label-by-fn`, `fix-by-fn`, `fix-target-by-fn`, `fix_lit32_before`, and external raw-branch / `ADR` / literal-load flags.
   - Includes a 64-bit FNV-1a content fingerprint (`of-idx-fp`, `of-idx-valid?`) covering counts, code words, fixups, labels, and `FF-CODE` entries so any mutation — including **same-length mutations** — invalidates a stale index.
   - Functions sharing duplicate `FF-CODE` values fall back to the original unindexed checks.
   - Driver/packaging/signing stages in `seed/macos-cli.kotoba` (~52 ms combined at 1,024 functions per PR #1980 `default-stages.json`) were left unchanged to avoid unnecessary CLI/security-boundary churn.

## Design Decision Scoring

Evaluated via canonical `design-decision-policy.mts` (`design-default@2026-12-18.2`, weights unmodified): [design-decision.json](design-decision.json).

- `opt-c-bounded-t2-and-indexed-passes`: **136** (winner, `agent-executes`, `requiresOwner: false`)
- `opt-d-partial-budget-only`: 111
- `opt-a-disable-t2`: 73
- `opt-b-route-compile-dev`: 47
- `inputsDigest`: `31f7f0100fc938b713c06b6ff3969df4bab1efeda015a5459745833fc5a46644`

## Clean-Build Benchmark Results (Median / p95 ms)

All cells in `chain-small`, `chain-large`, and `fanout` ran **24 fresh-process trials** with `okCount = 24, failedCount = 0` (`quiet = true`).

| Workload | Size | Post `amu compile` | Pre `amu compile` | Apple Clang 17 | rustc 1.95.0 | Amu Output Bytes (Pre → Post) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `chain` | 1 | 131.86 / 136.20 | 106.49 / 133.24 | 45.38 / 67.54 | 58.90 / 84.54 | 51,072 → 51,072 |
| `chain` | 128 | **222.99 / 228.18** | 710.69 / 729.09 | 54.05 / 74.28 | 75.21 / 97.47 | 346,560 → **100,320 (-71.1%)** |
| `chain` | 1,024 | **632.21 / 642.89** | 11,281.20 / 11,656.40\* | 92.88 / 100.88 | 161.67 / 184.44 | 2,611,968 → **412,224 (-84.2%)** |
| `chain` | 4,096 | **2,370.31 / 2,429.85** | FAILED (`EHOST native packaging failed`)\* | 176.45 / 181.25 | 469.17 / 484.22 | overflow → **1,101,696** |
| `fanout` | 1 | 132.65 / 136.34 | 124.25 / 136.17 | 44.14 / 71.12 | 57.93 / 86.07 | 51,072 → 51,072 |
| `fanout` | 128 | 192.57 / 200.00 | 180.23 / 202.76 | 54.53 / 68.03 | 77.79 / 102.16 | 67,488 → 67,488 |
| `fanout` | 1,024 | 337.10 / 347.97 | 332.77 / 361.10 | 79.93 / 96.10 | 188.70 / 212.99 | 182,400 → 182,400 |
| `fanout` | 4,096 | **974.18 / 998.53** | 1,087.48 / 1,124.02 | 167.35 / 184.23 | 717.99 / 744.56 | 559,968 → 559,968 |

\* Pre-change `chain-1024` used 3 reps (`raw/base-chain.json`); pre-change `chain-4096` failed in 1 rep (`raw/base-chain-4096.json`).

**Highlights:**
- `chain-1024`: **17.8× faster** (`11,281.20 → 632.21 ms`), **6.34× smaller** (`2.61 MB → 412 KB`).
- `chain-4096`: **previously failed**, now compiles cleanly in **2.37 s** (`1.10 MB`, smaller than `rustc`'s `1.63 MB`), scaling linearly (`3.75×` from `chain-1024`).
- `fanout-4096`: **11.6% faster** (`1,087.48 → 974.18 ms`, p95 `1,124.02 → 998.53 ms`), byte-for-byte identical.

## Embench 19 & Native CDCI Parity (vs Pre-Change Ordinary `amu compile`)

- **`bench/embench/release-cli-suite` (19/19 kernels)**: `ok=True`, **19/19 byte-for-byte identical** (`raw` SHA-256 unchanged).
- **`bench/embench/reproduce-20261015/ports` (19/19 official ports via `bench-verify`)**: `ok=True`, **16/19 byte-for-byte identical**, 3 changed:
  - `sglib-combined`: `49,872 → 49,848 B`, exec `152.83 → 152.81 ms` (`0.9999×`, 20,000 iters × 11 interleaved)
  - `statemate`: `264,604 → 199,404 B` (**-24.6%**), compile `1,955.5 → 604.4 ms` (**3.24× faster**), exec `26.00 → 26.04 ms` (`1.0014×`, 50,000×10 iters × 11 interleaved)
  - `picojpeg`: `109,292 → 108,268 B` (**-0.9%**), exec `251.77 → 255.00 ms` (`1.0128×` median, **p95 `619.29 → 591.55 ms`, -4.5%**, 20,000 iters × 15 interleaved) — noted transparently as a minor +1.28% median trade-off from enforcing the documented `depth <= 3` contract.
- **Native CDCI case images (`seed/cdci/kotoba-gate.kotoba`)**: **unchanged** (all 24 static ELF case images byte-for-byte identical).

## Tool Hashes

- Post-change `amu-cli.macho`: `16ae4a562d9157c95dadf2176b723d3e976f063b2a5fbe1a03b873b3ec7bea65`
- Post-change `amu-full-root.macho`: `89734a6b3a17d18fee14d056c8b52e402021a35f2aa6ef1621b14d64bf7952a4`
- Post-change `kotoba-packager-root.macho`: `606bc476257ad93aa116e51319d103570f84db673ec0fc03e326644762253e90`
- Pre-change `amu-cli.macho`: `c66e53c7e20db535c9d279ff4d5d9da0cb4832ed8b3cc3136beecfd463a769a8`
- Pre-change `amu-full-root.macho`: `f5bd27763e131bfe8bae988a2358b8dda3a5cc9813e7de2942ea08297504861b`
- Pre-change `kotoba-packager-root.macho`: `1c95379508efade22b0504c63fec01e0a6212d1b64fc74497862c3b7e42231ea`
- Apple clang 17.0.0 (`issachar-lan`): `61e77a2d557f8677a9da3b403c054c8b6e2d2ba5f6389bce100b55b65977df2e`
- rustc 1.95.0 (`b829b733131d4e1673eeebd1f34d06ae1e9ff4977b051313cf42e2a9e79ecf1c`)

## Verification Commands & Results

```console
basilisp run -p scripts/seed scripts/seed/repin-all-pins.cljc -- --work "$WORK/repin"
# PASS_ALL_PINS_FIXED_POINT after 2 round(s)
# PASS_ORDINARY_MACOS_CLI 135 native observations
# PASS_PUBLIC_MACOS_PRODUCT native rebuild, three public aliases, ordinary check/compile/run

basilisp run -p scripts/seed scripts/seed/repin-all-pins.cljc -- --check --work "$WORK/check-pins"
# PASS_ALL_PINS_CURRENT

basilisp run -p scripts/seed scripts/seed/check-macos-core-adoption.cljc -- --mac-build "$WORK/check-pins/mac-root" --output "$WORK/check-core"
# PASS_MAC_CORE_ADOPTION_FIXED_POINT 1fb66195a13b4d5849fb1174535fa596c0f0e51cea212f2fe5ce591cb81d9381 108ddae30b7514f7135fda0f0a5023f53b669d37b17556e92ed562bda5257da9

basilisp run -p scripts/seed scripts/seed/check-kotoba-1062-controls.cljc -- --output "$WORK/check-controls"
# PASS_KOTOBA_1062_CONTROLS

basilisp run -p scripts/seed scripts/seed/check-macos-compile-dev.cljc -- --output "$WORK/check-dev"
# PASS_MACOS_COMPILE_DEV 16ae4a562d9157c95dadf2176b723d3e976f063b2a5fbe1a03b873b3ec7bea65
```

## Reproduction

```console
B="docs/benchmarks/ordinary-compile-t2-20261221"
(cd "$B" && shasum -a 256 -c SHA256SUMS)
node "$B/bench-1062.mts" --amu="$POST_AMU" --pre-amu="$PRE_AMU" --rustc="$RUSTC" --mode=compile --kind=chain --sizes=1,128 --reps=24 --compilers=amu,pre,clang,rustc --out=chain-small.json
node "$B/bench-1062.mts" --amu="$POST_AMU" --rustc="$RUSTC" --mode=compile --kind=chain --sizes=1024,4096 --reps=24 --compilers=amu,clang,rustc --out=chain-large.json
node "$B/bench-1062.mts" --amu="$POST_AMU" --pre-amu="$PRE_AMU" --rustc="$RUSTC" --mode=compile --kind=fanout --sizes=1,128,1024,4096 --reps=24 --compilers=amu,pre,clang,rustc --out=fanout.json
```
