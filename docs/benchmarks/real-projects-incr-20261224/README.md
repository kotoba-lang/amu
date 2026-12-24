# Per-module `KSEEDO1` incremental reuse benchmark (`zebulun-lan`, 24 reps) · 2026-12-24

**PR 1 benchmark** for `KOTOBA-1064` (parent `KOTOBA-988`) on **`zebulun-lan`** (Apple M4, 10 cores, 16 GiB RAM, Apple Clang `17.0.0 (clang-1700.6.4.2)`).

Previous benchmark directories (`docs/benchmarks/real-projects-post-20261221/` and `docs/benchmarks/real-projects-20261221/`) are preserved untouched.

## Binaries & environment

| Field | Value |
| --- | --- |
| Machine | `zebulun-lan` (Apple M4, 10 cores, 16 GiB RAM) |
| Compiler (pre) | `amu-cli.macho` from `a4c3bed6b` (`seed/bootstrap/aarch64-macos/amu-cli.macho`) |
| Compiler (post, candidate `CLI5`) | `amu-cli.macho` SHA-256 `400a13575a1eca504c39285680569018285e29f4b5c085f044e397e8ccb2d6b6` (`F1D` SHA-256 `630f1d6f9482b9a3eb3af94d921d8bc12942af4178c0b9d0e366c0190502ebcf`) |
| C toolchain | Apple Clang `17.0.0 (clang-1700.6.4.2)` via `/usr/bin/make` (split `.c -> .o` + link) |
| Rust reference | `rustc 1.95.0` / Cargo incremental from `docs/benchmarks/real-projects-post-20261221/README.md` (same `zebulun-lan` machine; not re-run in this batch because `rustc` is not installed on `zebulun-lan` directly) |
| Load before / after | `[1.87, 1.96, 1.86]` → `[2.89, 2.52, 2.14]` |
| CPU busy before / after | `4.16%` → **`10.34%`** (note: trailing endpoint was `0.34%` over the `10%` quietness target; all raw samples retained unmodified in [`raw/summary.json`](raw/summary.json)) |
| Trials | `24` measured reps + `2` warmup per cell |

## Parity & regression gates

- **`release-cli-suite` (19/19):** byte-identical to `origin/main` `a4c3bed6b` (`0` diffs).
- **`bench/embench/ports` (19/19):** byte-identical raw `.kseed` to `origin/main` `a4c3bed6b` (`0` diffs, `0` skipped).
- **Byte-for-byte parity (incremental vs fresh `--no-cache`):** **`16 / 16` cells × `24` reps = `384 / 384` byte-identical (`byteIdenticalToFresh = true`).**
- **Standalone `--emit-module` + `link` on macOS:** fixed (`rc=0`, previously `SIGTRAP` `rc=-5`). Links byte-identically to in-process incremental `KSEEDO1` (`144` B == `144` B).
- **Tamper / forgery / domain isolation tests on `.kmod`:**
  - Flip payload 1 bit → rebuilt (`tc=2 reused=59`, byte-identical)
  - Forged `compiler` SHA-256 → rebuilt (`tc=2 reused=59`, byte-identical)
  - Forged `target` (`wasm32`) → rebuilt (`tc=2 reused=59`, byte-identical)
  - Forged `inline` metadata → rebuilt (`tc=2 reused=59`, byte-identical)
  - Truncated `.kmod` (80 B) → rebuilt (`tc=2 reused=59`, byte-identical)
  - Domain isolation (`ci` vs `user`) → `tc=61 reused=0` (zero cross-domain reuse)
  - Cache directory permissions: `0700` dirs, `0600` `.kpc`/`.kmod` files, `0` leftover `tmp-*` files.

## Combined comparison table (p50 / p95 ms, `tc` = typechecked, `ru` = reused)

Includes: (1) 1-module edits (body-only and public signature change), (2) byte-equality vs fresh, (3) slow cases (no-op unchanged, 1–2 modules, cold first build).

| Project | Scenario | Post Amu incr (p50 / p95) | `tc` / `ru` | Byte-eq | Pre Amu (`a4c3bed6b`) | Fresh `--no-cache` | Split C `-O0` (`make`) | Split C `-O2` (`make`) | Cargo inc (ref `post-20261221`) | Note |
| --- | --- | ---: | ---: | :---: | ---: | ---: | ---: | ---: | ---: | --- |
| `syntax-conv` (2m) | clean (cold) | 89.92 / 96.29 | 2 / 0 | ✅ | 76.32 | 75.07 | 69.46 | 131.39 | 154.60 | **Slow**: cold `.kmod` store adds +13.6 ms vs pre; beats C `-O2` |
| `syntax-conv` (2m) | noop | 24.67 / 27.23 | 0 / 0 | ✅ | 24.21 | 74.73 | 5.91 | 5.97 | 18.30 | **Slow**: `mc-pinned?` SHA-256 on unexecuted binaries (~21 ms) |
| `syntax-conv` (2m) | leaf (body) | 69.73 / 71.85 | 1 / 1 | ✅ | 75.52 | 74.27 | 24.59 | 46.27 | 125.25 | -5.8 ms vs pre; trails split C `-O0`/`-O2`; beats Cargo ref |
| `syntax-conv` (2m) | caller | 68.64 / 71.15 | 1 / 1 | ✅ | 76.09 | 74.14 | 27.01 | 67.09 | 107.88 | -7.5 ms vs pre; trails split C `-O0` |
| `refactor-suite` (4m) | clean (cold) | 121.22 / 133.36 | 4 / 0 | ✅ | 98.72 | 97.31 | 109.11 | 232.66 | 166.11 | **Slow**: cold `.kmod` store adds +22.5 ms vs pre; beats C `-O2` |
| `refactor-suite` (4m) | noop | 25.09 / 27.03 | 0 / 0 | ✅ | 24.82 | 96.58 | 6.11 | 6.03 | 8.31 | **Slow**: `mc-pinned?` SHA-256 on unexecuted binaries |
| `refactor-suite` (4m) | leaf (body) | **76.39 / 87.69** | 1 / 3 | ✅ | 98.85 | 97.20 | 25.00 | 46.52 | 101.49 | **-22.5 ms (1.29×) vs pre**; beats Cargo ref; trails split C |
| `refactor-suite` (4m) | caller | **74.40 / 81.37** | 1 / 3 | ✅ | 99.04 | 97.08 | 27.55 | 81.91 | 101.92 | **-24.6 ms (1.33×) vs pre**; beats C `-O2` & Cargo ref |
| `ksl-manifest` (5m) | clean (cold) | 98.99 / 111.88 | 5 / 0 | ✅ | 83.70 | 82.77 | 118.03 | 175.63 | 143.71 | **Slow**: cold adds +15.3 ms vs pre; beats C `-O0`, `-O2`, Cargo ref |
| `ksl-manifest` (5m) | noop | 24.97 / 26.86 | 0 / 0 | ✅ | 25.01 | 82.53 | 6.02 | 6.08 | 8.54 | **Slow**: `mc-pinned?` SHA-256 on unexecuted binaries |
| `ksl-manifest` (5m) | leaf (body) | **64.81 / 74.88** | 1 / 4 | ✅ | 83.63 | 82.36 | 21.44 | 31.65 | 94.86 | **-18.8 ms (1.29×) vs pre**; beats Cargo ref; trails split C |
| `ksl-manifest` (5m) | caller | **62.41 / 70.83** | 1 / 4 | ✅ | 84.17 | 82.82 | 23.68 | 29.96 | 95.36 | **-21.8 ms (1.35×) vs pre**; beats Cargo ref; trails split C |
| `p61` (61m chain) | clean (cold) | 338.94 / 366.95 | 61 / 0 | ✅ | 291.18 | 292.08 | — | — | — | **Slow**: cold `.kmod` store adds +47.8 ms vs pre |
| `p61` (61m chain) | noop | **29.06 / 30.99** | 0 / 0 | ✅ | 28.62 | 288.72 | — | — | — | `< 50 ms` (`KOTOBA-988` exit gate maintained) |
| `p61` (61m chain) | leaf (body) | **100.96 / 114.59** | **1 / 60** | ✅ | 290.33 | 290.28 | — | — | — | **-189.4 ms (2.88×) vs pre** |
| `p61` (61m chain) | leaf (sig change) | **102.83 / 110.67** | **2 / 59** | ✅ | 290.46 | 287.70 | — | — | — | **-187.6 ms (2.82×) vs pre**; cascades only to `m01` |

## Honest gaps remaining for follow-up PRs

1. **No-op warm hit (`24.67–25.09 ms` vs split C `make` `5.91–6.11 ms` / Cargo `8.31–18.30 ms`)**: dominated by `mc-pinned?` HW SHA-256 over unexecuted `amu-full-root.macho` (4.35 MB) and `kotoba-packager-root.macho` (264 KB).
2. **Small-project leaf edits (`64.81–76.39 ms` vs split C `-O0` `21.44–25.00 ms`)**: still pays `~21 ms` `mc-pinned?` + `extract-native` + `packager` + `codesign` + `pj-discover` `sh-bytes` software SHA-256 on every file.
3. **Cold first build overhead (`+13.6 to +47.8 ms` vs pre)**: caused by emitting/writing `.kmod` `KPC1` files and `mods.kci` on cold cache miss.
4. **Unoptimized multi-module (`compile-dev --source-path` / `--source-lock`)**: not in PR 1 (next PR after PR 1 merges).
5. **Full 33-cell `harness-post.mts` rerun with staged `rustc 1.95.0`**: deferred to after PR 1/2/3 land with all three improvements combined, to avoid overwriting baseline assumptions mid-series.

## Integrity

Checksums of all files in this directory are recorded in [`SHA256SUMS`](SHA256SUMS).
