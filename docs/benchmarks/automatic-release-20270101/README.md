# Automatic arena release (KOTOBA-1071), 2027-01-01

Measurements for automatic five-counter frame-mark arena release (`lw-ar-*`), deferred non-mutating tail-return rewriting (`lw-ar-br-ret`), `KOTOBA-1086` mutable map `w1` summary fix, Linux `--format public` `xs-on?` parity, `xa-movc` (`aarch64-linux` code size), `drv-c4` `(kb-sha-hw)` guard, Rule 32 `MM-TOK-CAP 1,097,728 -> 1,130,496` + `MM-OUT-CAP 11,796,480 -> 11,534,336` rebalance, and `KEXE_ARENA_POISON=1` (relocated to `G+856` / `0x758(%r9)`) clobber verification on top of `origin/main` `1ebb9af93` (PRs `#2063`, `#2062`, `#2064`, and `#2067`; paired real-project runs used `b7f92b071`, and paired Embench / self-compile baseline / `--against` runs used `963366c7c` before `#2062`/`#2064`/`#2067` merged). Design rationale: [`docs/adr/0435-automatic-release-of-memory.md`](../../adr/0435-automatic-release-of-memory.md). Design score: [`design-decision.json`](design-decision.json). Raw JSON: [`raw-summary.json`](raw-summary.json).

## Summary

- **Apple M4 (`refactor-suite`, `ksl-manifest`, `syntax-conv`, 24 alternating reps vs `clang -O2`):**
  - `refactor-suite`: `48.23 MB -> 1.72 MB` (**28.0x smaller RSS**, below C `1.83 MB`), `16.155 -> 14.387 ms` (**2.106x C**, `1.123x` faster than base).
  - `ksl-manifest`: `48.31 MB -> 1.47 MB` (**32.9x smaller RSS**, matches C `1.47 MB`), `31.989 -> 30.786 ms` (**3.693x C**, `1.039x` faster than base).
  - `syntax-conv`: `1.62 MB -> 1.50 MB`, `3.321 -> 3.347 ms` (**1.034x C**).
- **Linux x86-64 (`taskset -c 9`, 24 alternating reps vs `clang -O2`, baseline `b7f92b071`):**
  - `refactor-suite`: `48.02 MB -> 4.31 MB` (**11.1x smaller RSS**), `54.223 -> 27.542 ms` (**7.946x C**, `1.969x` faster, `1,034.7M -> 585.4M` insns, `3,104 -> 35` minor faults, `KEXE_ARENA_POISON=1` PASS, all live `KEXE_ARENA_USE` counters `0`).
  - `ksl-manifest`: `49.67 MB -> 4.05 MB` (**12.3x smaller RSS**), `298.623 -> 85.782 ms` (**17.003x C**, `3.481x` faster, `6,652.9M -> 1,878.3M` insns, `6,629 -> 22` minor faults, `KEXE_ARENA_POISON=1` PASS, all live counters `0`).
  - `syntax-conv`: `4.05 MB -> 4.05 MB`, `0.960 -> 0.985 ms` (`2.99M -> 2.14M` insns, `KEXE_ARENA_POISON=1` PASS, all live counters `0`).
- **Compiler self-compile (`seed/FULL-MANIFEST`, 64 modules, Linux x86-64 `1ebb9af93`-merged vs `963366c7c`):**
  - Peak RSS: `678.83 MB (695,120 KB) -> 403.52 MB (413,200 KB) F1 / 405.00 MB (414,720 KB) F2 / 405.01 MB (414,728 KB) F3` (**-40.6% / -40.3% / -40.3%**).
  - Wall/user/sys time: `2.35 s (1.88 s user, 0.41 s sys) -> 3.38 s F1 (3.34 s user, 0.03 s sys) / 3.26 s F2 (3.23 s user, 0.02 s sys) / 3.25 s F3 (3.21 s user, 0.03 s sys)` (measured on `gad@gad`).
  - Fixed point: `amu-new == exact-f1 == exact-f2 == exact-f3` (`a00c109db86d77c9c9520afe9a5ca0bc0e50b9b2efadc2157e36227861a15b3d`, `8,915,320 B`).
  - Mac fixed-point container (`F1 == F2`): `6c91be09807f54925a4e479a8d75d5a776ca04df709bf3b6fe778bd480e56fc1`.
- **Static profile Rule 32 rebalance (`MM-TOK-CAP 1,097,728 -> 1,130,496`, `MM-OUT-CAP 11,796,480 -> 11,534,336`, `MM-WORDS = 33,390,592 < 2^25`, `163,840` words free):**
  - Keeps `#2067`'s `MM-SIR-CAP = 720,896` and `MM-NODE-CAP = 917,504`; `xa-movc` enables returning `MM-OUT-CAP` to `11,534,336` (`kir-execution-compiler + 64` `aarch64-linux` is `9,902,296 B`, `1,632,040 B` below `MM-OUT-CAP`).
  - Rule 32 evaluator (`owner-gates-policy.mts` `2026-12-18.4`, PR `#2066`, sole open capacity-raise PR): `agent-autonomous-execute`, `requiresOwner: false`, digest `d6262384e0a986154f10262c14b742a4f0b9d9f7def39fcb5da774e21da73c94` (`2027-01-01T01:39:39.440Z`).
  - Measured `kir-execution-compiler` headroom (`1ebb9af93`-merged, pre-repin gate): `TOK [86,835, 86,893)` (floor `65,536`), `NODE [85,956, 86,015)` (floor `65,536`), `FN [1,504, 1,520)` (floor `256`).

## Real-project comparison

| Platform | Project | C (ms / MB) | Base (ms / MB) | New (ms / MB) | New / C | Speedup vs Base |
|---|---|--:|--:|--:|--:|--:|
| Apple M4 | `refactor-suite` | 6.832 / 1.83 | 16.155 / 48.23 | **14.387 / 1.72** | 2.106x | 1.123x |
| Apple M4 | `ksl-manifest` | 8.337 / 1.47 | 31.989 / 48.31 | **30.786 / 1.47** | 3.693x | 1.039x |
| Apple M4 | `syntax-conv` | 3.237 / 1.45 | 3.321 / 1.62 | **3.347 / 1.50** | 1.034x | 0.992x |
| Linux x86-64 | `refactor-suite` | 3.466 / 1.56 | 54.223 / 48.02 | **27.542 / 4.31** | 7.946x | 1.969x |
| Linux x86-64 | `ksl-manifest` | 5.045 / 1.61 | 298.623 / 49.67 | **85.782 / 4.05** | 17.003x | 3.481x |
| Linux x86-64 | `syntax-conv` | 0.843 / 1.61 | 0.960 / 4.05 | **0.985 / 4.05** | 1.168x | 0.975x |

## Why Linux `refactor-suite` is still > 5x Clang `-O2` (and next step)

Linux `perf record` sampling (pre-merge `b7f92b071` run on `refactor-suite-new`, `587.7M` insns; merged `#2063`+`KOTOBA-1071` is `585.4M` insns) shows:
- **~27% of cycles** in compiled guest code (~2.3x C, matching Apple M4).
- **~73% of cycles** in Kotoba-compiled static runtime helpers:
  - `~29.5%` in `kxrt-conj` / `kxrt-vector-alloc` / `kxrt-vnew` (`305,250` `conj-region` + `14,400` `conj-copy` calls miss `xg-conj-inline`, which only handles `id=0`).
  - `~38.1%` in out-of-line `pair-new`/`pair-first`/`pair-second`, byte-loop `kxrt-copy`/`equal`/`concat`/`substring`, and `kxrt-slot-*` trampolines.

**Next step (separate follow-up PR):** extend `xg-conj-inline` in `seed/70-x86_64-linux.kotoba` to inline the common `id>0` `conj-region` fast path and inline pair/word-copy string helpers. That directly targets the 73% runtime share without coupling codegen changes to arena lifetime safety.

## 19-kernel Embench parity

The initial draft PR `#1991` approach mutated `OP-BR` to `OP-RET` in place inside `lw-ar-tail!`, breaking AArch64 pattern matchers in `seed/41-a64gen.kotoba` (`+21.7%` M4 geomean regression; `nettle-sha256` `2.654x` slower). Deferring the rewrite via `lw-ar-br-ret` restored full parity on both architectures.

Apple M4 geomean (`new / base`, 7 alternating reps): **`0.9937x`**.
Linux x86-64 `perf stat -e instructions` (`new / 963366c7c`): **`0.99776x .. 1.00087x`** across all 19 kernels.

| Kernel | M4 base (ms) | M4 new (ms) | M4 ratio | Linux `963366c7c` insns | Linux new insns | Linux insn ratio |
|---|--:|--:|--:|--:|--:|--:|
| `aha-mont64` | 62.123 | 60.494 | 0.9738x | 2,162,172,199 | 2,157,345,597 | 0.99777x |
| `crc32` | 86.891 | 86.714 | 0.9980x | 2,407,298,480 | 2,407,553,666 | 1.00011x |
| `depthconv` | 68.229 | 68.415 | 1.0027x | 30,127,185,592 | 30,126,656,643 | 0.99998x |
| `edn` | 34.129 | 33.019 | 0.9675x | 11,756,228,374 | 11,756,012,944 | 0.99998x |
| `huffbench` | 103.555 | 103.590 | 1.0003x | 14,465,853,308 | 14,465,988,801 | 1.00001x |
| `matmult-int` | 24.088 | 24.155 | 1.0028x | 33,178,829,480 | 33,177,493,948 | 0.99996x |
| `md5sum` | 54.083 | 54.069 | 0.9997x | 11,032,451,400 | 11,031,889,582 | 0.99995x |
| `nettle-aes` | 46.580 | 46.582 | 1.0001x | 17,530,015,846 | 17,529,699,342 | 0.99998x |
| `nettle-sha256` | 65.992 | 66.212 | 1.0033x | 14,329,657,717 | 14,329,588,372 | 1.00000x |
| `nsichneu` | 44.104 | 44.060 | 0.9990x | 27,951,069,588 | 27,950,099,671 | 0.99997x |
| `picojpeg` | 32.686 | 32.630 | 0.9983x | 19,289,228,839 | 19,288,456,509 | 0.99996x |
| `qrduino` | 56.159 | 56.496 | 1.0060x | 13,693,069,986 | 13,704,949,730 | 1.00087x |
| `sglib-combined` | 58.067 | 57.901 | 0.9971x | 6,067,452,818 | 6,067,022,250 | 0.99993x |
| `slre` | 34.914 | 33.152 | 0.9495x | 10,699,218,419 | 10,675,203,749 | 0.99776x |
| `statemate` | 37.150 | 36.975 | 0.9953x | 19,699,291,132 | 19,697,817,771 | 0.99993x |
| `tarfind` | 35.555 | 35.887 | 1.0093x | 11,101,935,681 | 11,102,148,699 | 1.00002x |
| `ud` | 78.787 | 80.366 | 1.0201x | 22,708,516,533 | 22,708,509,098 | 1.00000x |
| `wikisort` | 58.381 | 58.062 | 0.9945x | 22,040,648,036 | 22,038,831,399 | 0.99992x |
| `xgboost` | 64.385 | 62.225 | 0.9664x | 5,287,264,648 | 5,287,147,951 | 0.99998x |

## Lifetime safety, poison mode, and differential fuzzing

- **`KEXE_ARENA_POISON=1` slow-path proof (`xr_all5`):**
  - Final `1ebb9af93`-merged (`G+856` / `0x758(%r9)`, non-root `gad@gad` with `perf_event_paranoid=4`): `rc=48`, 5-rep median `14.284 ms` normal vs `16.875 ms` poison.
  - Pre-`#2064` `c65bee190`-merged (`G+832`, root `perf stat`): `220,765,239 -> 293,868,074` insns (`+73,102,835` insns inside `kxrt-slot-256`, `rc=48`).
- **`KOTOBA-1078` `fuzz/differential/last_check.py`:** `PASS 71 of 71, 10 compilers broken on purpose` (`1ebb9af93`-merged).
- **Negative UAF traps (`KEXE_ARENA_POISON=1`, `G+856`):** `uaf_neg_pair` and `uaf_neg_pair_raw` both trap `SIGILL` (`rc=120`).
- **Budget controls (`KEXE_ARENA_POISON=1`, `G+856`):** `native-static-unscoped-budget.kotoba` and `native-profile-region-bound.kotoba` (`vectors=4194304`, `regions=1398101`) trap `:vector-table-exhausted` (`rc=120`).
- **Embench `--no-crypto-hw` & `cids` (`1ebb9af93`-merged):** `19/19` extracted payloads exact match vs `seed/bench/registry-arm.kotoba`; `definition-cids seed/tests/native-profile-region-bound.kotoba` `SCANNED 3/3` (`check`, `main`, `__kotoba_loop_1`); `large-vectors-v1` exact `KEXE_ARENA_USE`: `regions=4194304`, `reserved-words=16777216`, `vectors=12582916`, `vector-items=33554437`.
- **`macos-code` differential fuzzing (`qemu-aarch64-static`, `1ebb9af93`-merged):** `PASS 193 agreed, 0 did not, 9 s` (`cases` `33 ok / 121 not-run-here`, `general` `80/80`, `vector` `80/80`).
- **Linux x86-64 differential fuzzing with `--poison` (final `1ebb9af93`-merged tree, `1,085 / 1,085` agreed, `0` wrong, `0` UAF):**
  - `cases` single: `154 / 154` (3 s)
  - `cases` `--project`: `131 / 131` (`23` unsplittable skipped, 3 s)
  - 4 modes (`general,vector,shared,mapfree` × 200): `800 / 800` (12 s)
- **Linux x86-64 differential fuzzing with `--poison` (pre-`#2064` `c65bee190`-merged tree, `6,485 / 6,485` agreed, `0` wrong, `0` UAF):**
  - `cases` single `154 / 154` (6 s), `cases` `--project` `131 / 131` (`23` skipped, 3 s), 10 single-file modes × 500 `5,000 / 5,000` (76 s), 4 project modes × 300 `1,200 / 1,200` (21 s).
- **Linux x86-64 differential fuzzing with `--poison` (pre-`#2062` merged `#2063` + `KOTOBA-1071`, `8,977 / 8,977` agreed, `0` wrong, `0` UAF):**
  - `cases` single `154 / 154` (1 s), `cases` `--project` `131 / 131` (`23` skipped, 1 s), 10 single-file modes x 500 `5,000 / 5,000` (38 s), 4 project modes x 300 `1,200 / 1,200` (10 s), `--against 963366c7c` (`escape,carry,hide,nopair,depth` x 500) `2,492 / 2,492` (`8` both-refused skipped, 42 s).
- **macOS ARM64 differential fuzzing (`pre-merge b7f92b071` tree, `3,308 / 3,308` unique agreed, `0` wrong):**
  - `cases` single `154 / 154`, `cases` `--project` `131 / 131`, `general,vector,trap` `877 / 877` (`23` not-run at 600 s), `diamond..mapfree` x 150 `1,050 / 1,050`, `--project` `shared..lines` x 100 `400 / 400`, `--against` base `696 / 696` (`4` skipped, `50` not-run at 1200 s).
- **Local checks:** 6 Rule 32 macOS safety checks (`boundaries`, `cross-module`, `determinism`, `omitted`, `vector-bounds`, `vector-write-bounds`), `PASS_X86_BC_SAFETY`, `PASS_MACOS_IMPORT_STUB_FACTS`, `PASS_MAC_ARENA_SCOPE`, `PASS_SEED_MANIFESTS 6 lists`, `PASS_ORDINARY_MACOS_CLI 191 native observations`, `PASS_PUBLIC_MACOS_PRODUCT`, `PASS_ALL_PINS_FIXED_POINT`, `PASS_ALL_PINS_CURRENT`, `gen-static-ns` byte-identical + negative controls.
