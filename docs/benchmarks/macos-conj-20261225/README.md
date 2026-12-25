# macOS `vector-conj` in-place append & region doubling (`KOTOBA-1084`, `amu#2010`) · 2026-12-25

Measured on an isolated Apple M4 Mac mini (10 cores, 16 GiB RAM, macOS) using a locally built `packager-1084.macho` compiled from the exact `seed/macos-fs2-runtime-packager.kotoba` change in this branch (before final pin regeneration in KOTOBA-1079). `rustc` was not installed on this measurement host, so the side-by-side comparison shows Apple Clang `-O2`.

## 1. Issue `#2010` repro: 20,000 / 100,000 / 1,000,000 appends on macOS

Before this change (`v0.1.0-preview.2` baseline recorded in [`amu#2010`](https://github.com/kotoba-lang/amu/issues/2010)):
- 16,000 elements (`:vector-i64`): 978 MB
- 20,000 elements (`:vector-i64`): stops with signal 5 (exit 133)

After this change (`packager-1084.macho`, Apple M4, warm launch followed by `/usr/bin/time -l`):

| Case | Elements | Result | Peak RSS (MB) | Wall (ms) |
| --- | ---: | ---: | ---: | ---: |
| `:vector-i64` | 20,000 | 20000 | 1.85 | 13.63 |
| `:vector-i64` | 100,000 | 100000 | 3.75 | 11.76 |
| `:vector-i64` | 1,000,000 | 1000000 | **25.38** | **27.13** |
| `[:list :string]` (alternating literals) | 1,000,000 | 1000000 | 42.40 | 20.06 |
| `[:list :string]` (`string-concat` per item) | 1,000,000 | 1000000 | 78.43 | 24.63 |
| `[:list [:ref :lrec/Item]]` (`defrecord` per item) | 1,000,000 | 1000000 | 59.42 | 21.78 |

(Note: the first run of `vec_i64_1m` before adding the warmup launch took 1,558 ms due to ad-hoc codesign/AMFI first-launch scanning; steady-state wall time across 24 runs is ~15–27 ms.)

## 2. Real multi-module projects (24 alternating reps, `/usr/bin/time -l`, Apple M4)

Same `rs.raw` / `p.raw` packed with `origin/main` `kotoba-packager-root.macho` (`pre`) vs `packager-1084.macho` (`post`), alternating execution order across 24 reps after 2 warmups per binary. All `pre`/`post` runs printed exact matching output.

| Project | Pre median ms | Post median ms | Post / Pre | Pre RSS (MB) | Post RSS (MB) | Pre / Post reclaims | Clang `-O2` ms / RSS | Binary B (pre → post) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `refactor-suite` | 97.303 | **14.281** | **0.147× (6.81× faster)** | 996.49 | **49.53** | 60,982 → 3,184 | 6.163 ms / 1.84 MB | 116,752 → 116,768 |
| `ksl-manifest` | 39.455 | 38.822 | 0.984× | 53.28 | 49.38 | 3,413 → 3,175 | 6.489 ms / 1.49 MB | 100,336 → 100,336 |
| `syntax-conv` | 2.551 | 2.563 | 1.005× | 1.87 | 1.56 | 275 → 256 | 2.532 ms / 1.51 MB | 83,920 → 83,920 |

After this change, `refactor-suite` drops from **15.8×** Clang `-O2` wall time to **2.32×** Clang `-O2` wall time, and peak RSS drops by **95.03%** (from 996.49 MB to 49.53 MB). `syntax-conv` stayed effectively flat (+0.012 ms, -0.31 MB RSS).

## 3. Correctness & differential checks

- Shared-vector branching, intervening allocations, exact/±1 region edges, functions/loops, lists, `arena-scope` (enter/leave/nested/top-of-arena), `vector-assoc!` after `conj`, empty vector, record/list/closure holders: **12/12 PASS**.
- `seed/tests/native-arena-scope.kotoba` (`main`, `deep-main` 256, `overflow-main` 257 → exit 70, `unscoped-main` → signal 5): **4/4 PASS**.
- Differential random fuzz (seeds `1084..6083`, `conj` / 2- and 3-way forks / `vector-assoc` / `vector-alloc` / loops / `arena-scope` vs independent Python oracle):
  - macOS ARM64 (`packager-1084.macho`): **5,000 / 5,000 PASS** (2,500 + 2,500 shards)
  - Linux x86_64 (`amu-linux-x86_64`, exact same seeds): **5,000 / 5,000 PASS**

Raw data: [`raw/`](raw/). Checksums: [`SHA256SUMS`](SHA256SUMS). Script: [`bench_refactor.py`](bench_refactor.py).
