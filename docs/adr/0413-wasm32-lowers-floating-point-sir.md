# ADR-0413 -- The wasm32 emitters lower floating-point SIR

- Status: **implemented** (seed/81 `xw-fbin`, `xw-fcmp`, `xw-fun`, `xw-f2i`; `scripts/seed/wasm32-float.test.mts`).
- Date: 2026-12-16
- Requested by: kotoba-lang/kusanagi step `amu-wasm-float` (fact `f-amu-wasm-float`): the inference engine is
  f32/f64 Kotoba, and its WASI and browser builds (`s-wasm-wasi`, `s-wasm-browser`) need Amu's Wasm output to
  carry floating point.

## Context

Both wasm32 routes of seed/81 refused the FLOAT rung of SIR (r6j: `BOP-F64-*`, `BOP-F32-*`, `CC-F64-*`,
`CC-F32-*`, `UOP-F64-*`, `UOP-F32-*` and the six conversions) with E7101:

- `--target wasm32` (standalone, 0 imports): the admission loop refused any float sub-op (detail = the SIR op);
- `--target wasm32-browser` (with the seed/82 runtime): `xw-check-float` refused it (detail = the sub-op).

The SIR contract (seed/SIR) already fixes the semantics, and Wasm has an instruction for each operation, so the
refusal was a missing lowering, not a missing design.

## Decision

seed/81 lowers float SIR in place, as 41-a64gen does: a temp holds an f64 as its 64-bit pattern and an f32 as its
32-bit pattern sign-extended (HEADS R6C/R6F).

| SIR | Wasm |
| --- | --- |
| operand (f64) | `local.get`, `f64.reinterpret_i64` |
| operand (f32) | `local.get`, `i32.wrap_i64`, `f32.reinterpret_i32` |
| result (f64) | `i64.reinterpret_f64`, `local.set` |
| result (f32) | `i32.reinterpret_f32`, `i64.extend_i32_s`, `local.set` (41-a64gen's `fmov w` + `sxtw`) |
| add sub mul div min max | `f64.add` .. `f64.max`, `f32.add` .. `f32.max` |
| eq lt le gt ge | `f64.eq` `f64.lt` `f64.le` `f64.gt` `f64.ge` (and f32), then `i64.extend_i32_u` |
| unordered | `(x != x) or (y != y)` |
| neg abs sqrt | `f64.neg` `f64.abs` `f64.sqrt` (and f32) |
| i64 -> f64 / f32 | `f64.convert_i64_s` / `f32.convert_i64_s` (round to nearest even) |
| f64 -> f32, f32 -> f64 | `f32.demote_f64`, `f64.promote_f32` |
| f64 / f32 -> i64 | guard `-2^63 <= x < 2^63`, else the SIR trap; then `i64.trunc_sat_f64_s` / `i64.trunc_sat_f32_s` |

The conversion to i64 keeps ADR 0398 / JUN-846: NaN, ±Inf and every |x| >= 2^63 other than -2^63 trap. The guard
calls the runtime's trap handler (SIGTRAP, as `OP-TRAP`) instead of relying on Wasm's own trapping truncation, so the
wasm32-browser runtime still writes its trap lines and report; in the standalone module the trap is `unreachable`.

The standalone route also admits `:f64` and `:f32` parameters and results on private functions. Exported functions
keep `:i64` / `:bool`, so a JS caller still sees a BigInt.

The JS ESM emitter (seed/81-js-esm) is unchanged: it keeps `xw-check-float` and refuses float SIR.

## What differs from native

Wasm does not fix the payload of a NaN result, so a NaN may carry other bits than aarch64's default NaN. Every
other result is bit-identical. The test counts every NaN result as one value.

## Verification

`scripts/seed/wasm32-float.test.mts` builds one program per operation: every binary operation and compare over a
19 x 19 grid of edge values (±0, ±1, fractions, ±1e308, ±Inf, NaN, the smallest subnormal, ±2^63, 1e19, f32 max,
1e-40; the f32 grid is the same values rounded once), every unary operation and conversion over the grid, and i64 ->
float over the i64 edges. Each program folds its results into an FNV-1a hash. The native build is the reference:
`bin/amu run` on aarch64-macos, and an x86_64-linux ELF from `bin/x86_64-linux/amu` on Linux. The wasm32 build must
give the same hash, under wasmtime on the Mac and under Node's WebAssembly on Linux. The 16 trapping conversions must
trap on both sides. A mutant (f64-lt replaced by f64-gt) must change the hash. On the Mac the test also builds and
validates each program with `--target wasm32-browser`. The Linux variant runs in Amu's Awai CI (`.awai/ci.json`,
job `wasm32`).

*Superseded by ADR 0429 (KOTOBA-1080): x86_64-linux now traps as well.* On x86_64-linux the native reference differed in one place that predates this ADR: the x86_64-linux static route
(seed/70) saturates `f64-to-i64-truncating` (NaN gives 0, out-of-range values give INT64_MIN / INT64_MAX), where
aarch64 traps (JUN-846) and x86_64-linux traps for `f32-to-i64-truncating`. The test records that value as a
diagnostic and still requires the wasm32 build to trap. Aligning seed/70 with JUN-846 is left to its own change.

The first run of this test caught a wrong lowering: the unsigned `trunc_sat` sub-opcodes (0x07, 0x05) in place of
the signed ones (0x06, 0x04).

## Not decided here

A WASI host interface for wasm32 (kusanagi step `amu-wasm-wasi`) and a wasm32 project linker (E7107) remain open.
