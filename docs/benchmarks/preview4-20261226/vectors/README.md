# `v0.1.0-preview.4` Vector & Ownership Benchmarks (`KOTOBA-1084` / `KOTOBA-1085` part 2) · 2026-12-26

Measured on a quiet Apple M4 Mac mini (10 cores, 16 GiB RAM, macOS, load average `2.09` before run) with `Apple clang 17.0.0` (`-O2`), `rustc 1.98.0 (88d9e12ae 2026-08-18) (Homebrew)` (`-O`), `v0.1.0-preview.3` (`b4f8ed564`, `amu-full-root.macho` SHA-256 `0907de9d…`, `packager-root.macho` SHA-256 `2b7b23f2…`), and `p4` (`c45b19955`, `KOTOBA-1084` + `KOTOBA-1085` part 2 merged into `kotoba-preview-4`).

Method: 2 warmup runs per binary, then **24 rotating rounds** (`/usr/bin/time -l`, order rotated each round so no variant holds a fixed position). Every run verified exact expected stdout. Raw per-run data: [`raw/vectors-m4.json`](raw/vectors-m4.json). Harness: [`bench_vectors_p4.py`](bench_vectors_p4.py).

## 1. Median Wall Time and Peak RSS (Apple M4, 24 rotating rounds)

| Program | Expected | C (`clang -O2`) | Rust (`rustc -O`) | `preview.3` (`b4f8ed564`) | `p4` (`c45b19955`) | `p4 / C` | `p4 / Rust` | `p4 / preview.3` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `refactor_suite` | `995581707` | 5.896 ms / 1.78 MiB | 6.300 ms / 2.12 MiB | 92.224 ms / 950.34 MiB | **14.420 ms / 47.25 MiB** | 2.45× | 2.29× | 0.156× (-84.36% wall, -95.03% RSS) |
| `binary_heap_10k` | `479874` | 3.141 ms / 1.48 MiB | 3.285 ms / 1.64 MiB | 33.661 ms / 382.98 MiB | **3.694 ms / 1.62 MiB** | 1.18× | 1.12× | 0.110× (-89.03% wall, -99.58% RSS) |
| `sieve_10m` | `664579` | 57.104 ms / 77.64 MiB | 57.538 ms / 77.78 MiB | 65.656 ms / 77.61 MiB | **65.556 ms / 77.61 MiB** | 1.15× | 1.14× | 0.998× |
| `one_user_heap` | `5506223971` | 7.206 ms / 2.17 MiB | 8.659 ms / 2.33 MiB | stopped (`rc=120`) | **11.141 ms / 4.38 MiB** | 1.55× | 1.29× | — |
| `one_user_queue` | `7530113091` | 2.875 ms / 2.33 MiB | 3.035 ms / 2.48 MiB | stopped (`rc=120`) | **3.446 ms / 4.98 MiB** | 1.20× | 1.14× | — |
| `one_user_stack` | `510168411` | 4.019 ms / 5.73 MiB | 4.569 ms / 5.89 MiB | stopped (`rc=120`) | **7.145 ms / 10.48 MiB** | 1.78× | 1.56× | — |
| `scope_conj_outer_loop_300k` | `300599999` | — | — | 156.048 ms / 1.34 MiB | 227.934 ms / 1.38 MiB | — | — | 1.461× (+46.07% wall, +2.99% RSS) |

Notes:
- All `sieve_10m` implementations use 64-bit integer elements (`int64_t` / `i64` / `:vector-i64`) to match element width.
- On `preview.3`, `one_user_heap`, `one_user_queue`, and `one_user_stack` stop with `rc=120` (macOS out-of-arena/stop handler).
- Binary sizes on `p4`: `refactor_suite` 133,168 B (vs C 51,152 B, Rust 470,576 B); standalone programs 67,504 B (vs C 33,504–33,552 B, Rust 434,480–434,800 B).

## 2. `scope_conj_outer_loop_300k` Regression Diagnosis (`156.048 → 227.934 ms`)

In `scope_conj_outer_loop_300k`, an outer vector `a` of length `1,000` is appended once per round inside `(arena-scope (count (conj a i)))` for `300,000` rounds.
- Only **one copy** of `1,000` words occurs per round (constant RSS: `1.38 MiB`).
- Because `conj` slow path (`seed/macos-fs2-runtime-packager.kotoba` lines 3618–3619) reserves `cap = max(4, 2 * need) = 2,002` words (advancing `items_used` at `ctx+16024` by `2,002`), the `arena-scope` leave loop (`scope-words`, line 344: `str xzr, [x10], #8`) zeroes **all `2,002` words** on every round, including the **`1,001` never-written reserved tail words `[fill .. end)`** (`300.3M` extra zero-stores).

Diagnostic verification on Apple M1 Max (12 reps, [`raw/scope-diag.json`](raw/scope-diag.json)), comparing `pre` (`root`), `p4` (`2x` reserve), and a diagnostic mutant of `p4` with `cap = need` (no unused reserve):

| Variant | `1-conj/scope` (`count (conj a i)`) | `2-conj/scope` (`count (conj (conj a i) i)`) |
| --- | ---: | ---: |
| `pre (root)` | 287.00 ms | 671.91 ms (2 copies) |
| `p4 (2x-res)` | 446.44 ms | 490.93 ms (1 copy, zeroes 2,002 words) |
| `p4 (no-res mutant)` | 302.35 ms | 328.49 ms (1 copy, zeroes 1,002 words) |

Not changed in `c45b19955` while review is in progress. Follow-up fix options: skip zeroing never-written region tails `[fill .. end)` on `arena-scope` exit, and/or zero two words per iteration (`stp xzr, xzr, [x10], #16`) in `scope-words`.

## 3. Reproduction

```sh
python3 docs/benchmarks/preview4-20261226/vectors/bench_vectors_p4.py
```

Raw checksums: [`SHA256SUMS`](SHA256SUMS).
