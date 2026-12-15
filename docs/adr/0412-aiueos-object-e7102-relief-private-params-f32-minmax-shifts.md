# ADR-0412 -- AIUEOS kernel object E7102 relief: 8-param private helpers, `f32-min`/`f32-max`, and bitwise shift audit (KOTOBA-1047)

- Status: **implemented** (`seed/70-x86_64-linux.kotoba`, `seed/74-x86_64-aiueos-object.kotoba`, `scripts/seed/check-aiueos-object-exports.cljc`, `scripts/seed/check-aiueos-object-f32.cljc`, `scripts/seed/check-aiueos-aarch64-object.py`).
- Date: 2026-12-15
- Tracking: `KOTOBA-1047`, `KOTOBA-1045` (Kotoba Labs).
- Amends: ADR-0384 (exports up to 8 parameters), ADR-0391 (scalar SSE floats on the aiueos object route).

## Context

Track 1 AIUEOS kernel and inference modules (`x86_64-aiueos-kernel-v1` and `aarch64-aiueos-kernel-v1` object routes) hit two avoidable compiler refusals plus one recurring naming/opcode question:

1. **Private helper parameter cap (`E7102`)**: ADR-0384 raised explicit exports and `extern-*` declarations to 8 parameters, but left private helpers (`defn-`) capped at 5 in `xo-check-fns-n`, forcing kernel/inference helpers that pass rooted window pairs `(base, len)` alongside scalars to repack arguments or duplicate code.
2. **`f32-min` / `f32-max` (`E7101`)**: ADR-0391 left `f32-min`/`f32-max` refused on the object route because bare SSE `minss`/`maxss` select the second operand on NaN or `±0.0`, disagreeing with AArch64 `fmin`/`fmax`. However, `seed/70-x86_64-linux.kotoba` already implements `xg-fl-minmax` (IEEE 754-2019 `minimum`/`maximum` via `ucomiss` + `cmova`/`cmovb` + `or`/`and` + quiet-NaN propagation), and `seed/80-aarch64-linux.kotoba` already emits `fmin`/`fmax` in `xa-bin-op`.
3. **Bitwise shifts (`i64-shift-left`, `u64-shift-right`, `i64-shift-right`)**: Several AIUEOS notes cited "zero `bit-shift-left`" on object routes; an explicit audit is needed to separate canonical Kotoba opcodes from Clojure spellings.

## Decision

### 1. Private helper parameter limit raised from 5 to 8 on object routes

- **Admission (`seed/74-x86_64-aiueos-object.kotoba`, `xo-check-fns-n`)**: When `multi` is true (`xo-build` for `x86_64-aiueos-kernel-v1` object and `ao-build` for `aarch64-aiueos-kernel-v1` object), private functions (`defn-` and non-exported `defn`) are admitted up to `XO-EXT-MAX-ARGS` (`8`) parameters. Above 8 remains refused with `E7102`. Non-object routes (`--artifact image`, `x86_64-aiueos-user-v1..v5`, `x86_64-linux` scalar) remain capped at 5; `x86_64-linux-static` / `aarch64-linux-static` (profile 1) remain unchanged at 16.
- **x86_64 calling convention (`seed/70-x86_64-linux.kotoba`, `xg-one`)**: Profile 0 (`xg-get M 4 = 0`) does not reserve a static outgoing-argument area in `xg-frame`, preserving byte-identity for all existing objects. On an internal `OP-CALL` with `c > 5` (so `c` in `6..8`), the caller allocates a 16-byte-aligned 32-byte outgoing slot below `rsp` (`sub rsp, 32` / `48 83 ec 20`), loads args `0..4` into `rdi, rsi, rdx, rcx, r8` and args `5..c-1` into `[rsp+0..16]` (reading temps relative to `rbp`), restores context `r9` from `[rbp-8]`, emits `call`, and frees `add rsp, 32` (`48 83 c4 20`). Callee `xg-params` reads `[rbp+16..32]`. Tail calls remain guarded by `c <= 5`.
- **AArch64 calling convention (`seed/74-x86_64-aiueos-object.kotoba`, `ao-call`)**: On `c <= 5`, `ao-one` delegates unchanged to `xa-call`. On `c` in `6..8`, `ao-call` loads temps `0..4` into `x0..x4`, temps `5..c-1` into caller-saved `x14..x16`, and context into `x7` from the caller frame (`sp` unchanged), then emits `sub sp, sp, #32` (`0xD10083FF`), stores `x14..x(8+c)` to `[sp, #0..16]`, emits `bl`, frees `add sp, sp, #32` (`0x910083FF`), reloads `x7`, and stores `x0`. Callee `xa-params` reads `[x29, #16..32]`. No callee-saved registers (`x19..x28`) are touched.
- **Rooted-base proofs**: `XK-REGION-STRIDE` is 16, so `xk-object-param-region` proves rooted `(base, len)` window pairs in any parameter slot `1..8` (including stack-passed slots `7..8`).

### 2. `f32-min` and `f32-max` admitted on both object routes

- **Admission (`seed/74-x86_64-aiueos-object.kotoba`, `xo-float-sir?`)**: `OP-BIN` range for `f32` is extended from `BOP-F32-ADD..BOP-F32-DIV` to `BOP-F32-ADD..BOP-F32-MAX` (`24..29`).
- **Code generation**:
  - `x86_64-aiueos-kernel-v1` (`seed/70-x86_64-linux.kotoba`, `xg-fbin`): emits `xg-load` + `movd xmm0/xmm1` + `xg-fl-minmax` (IEEE 754-2019 `minimum`/`maximum`: ordered comparison via `ucomiss` + `cmova`/`cmovb`; equal values `or` for min / `and` for max so `-0.0 < +0.0` in both operand orders; unordered propagates a quiet NaN with bit 22 set; final `movsxd rax, eax` keeps sign-extended 32-bit carrier). Emits zero bare `minss`/`maxss`.
  - `aarch64-aiueos-kernel-v1` (`seed/80-aarch64-linux.kotoba`, `xa-bin-op`): emits `fmin s0, s0, s1` (`0x1E215800`) and `fmax s0, s0, s1` (`0x1E214800`) inside `xa-fp-begin`/`xa-fp-end`, followed by `sxtw x9, w9`.
- **Refusal boundaries preserved**: `f64-min`, `f64-max`, and `f64-to-i64-truncating` remain refused (`E7101`); float-typed exports remain refused (`E2104`/`E7102`); `x86_64-aiueos-kernel-v1 --artifact image` still refuses `f32-min`/`f32-max` (`E7101`).

### 3. Bitwise shift opcode audit (no core changes required)

| Surface head | Status on both kernel object routes | x86_64 emission | AArch64 emission | Notes |
|---|---|---|---|---|
| `i64-shift-left` | **Admitted** (`BOP-SHL = 8`) | `shl rax, cl` (`48 d3 e0`) | `lslv x9, x9, x10` (`0x9ACA2129`) | Shift count masked mod 64 |
| `u64-shift-right` | **Admitted** (`BOP-USHR = 9`) | `shr rax, cl` (`48 d3 e8`) | `lsrv x9, x9, x10` (`0x9ACA2529`) | Logical shift right, mod 64 |
| `i64-shift-right` | **Admitted** (`BOP-SSHR = 10`) | `sar rax, cl` (`48 d3 f8`) | `asrv x9, x9, x10` (`0x9ACA2929`) | Arithmetic shift right, mod 64 |
| `i32-shift-left` / `i32-shift-right` | **Admitted** (literal count `0..31`) | lowered via `HD-SHL`/`HD-SSHR` | lowered via `HD-SHL`/`HD-SSHR` | Non-literal or out-of-range count refused `E2101` |
| `bit-shift-left` / `bit-shift-right` / `unsigned-bit-shift-right` | **Refused (`E2101`)** | — | — | Clojure/CLJK aliases; not canonical `.kotoba` heads in `seed/20-names.kotoba` |

## Verification (2026-12-15, Mac arm64)

- **Mac arm64 selfhost fixed point (`F1 == F2`)**:
  - `F1 == F2` container SHA-256: `d9a8a0e3bc3c5123dd6e63a15d1f7818a638a419dba247c84875695d9f32c6f0`
  - `PASS_MAC_NATIVE_USER_TARGET_SELFHOST a4c9232290f5c172de67411a20bd292ad703865ce69f2fdb66136140508376f8`
  - `PASS_MAC_CORE_ADOPTION_FIXED_POINT 3ca3d4235646ce0d70a10cd13111d8f86f73df669d444f4a5f0795d8e05fb2b3 5b0e152e353cf2b407aae69b543534a80a8d69f856412165e42283a9b6675f50` (adopted `seed/MANIFEST` core untouched)
  - `PASS_PUBLIC_MACOS_PRODUCT` (135 native observations), `PASS_ALL_PINS_FIXED_POINT` (1 round), `PASS_ALL_PINS_CURRENT`
- **Byte-identity preserved**:
  - `x86_64` `oneExport`: `4d68de1d09d2404b9df5bfabed223ae8b084962e26acee44f73a519e78122af7` (1255 bytes, unchanged)
  - `aarch64` `oneExport`: `d710bd0170d39382cce70b3ebd795c1cb54beee248f5a15e25b010842aa84181` (901 bytes, unchanged)
  - `x86_64` `fops`: `d079b9d45c526f4e36831610a02ead9f19c0e85c30b4f0ec7468911554e4fe56` (unchanged)
  - `x86_64` `widthsUnchanged`: `a8ac4f073c599331986dbf50e9fd59dccbca14dc6bc89ef053918e47f1991738` (unchanged)
- **Object gates**: `PASS_AIUEOS_AARCH64_OBJECT` and all 22 `scripts/seed/check-aiueos-object-*.cljc` gates passed.
- **Cross-ISA hardware execution**: 397 cases (6/7/8-param private helpers, `8->7->6` chains, 8-param rooted window helper, 8-param `:f32` helper, 256 `f32-min`/`f32-max` special pairs including `±0.0`/`±Inf`/denormals/`qNaN`/`sNaN`, and 135 shift cases) executed natively on Apple Silicon arm64 and under Rosetta `x86_64` with 0 unexpected differences (all 4 `(qNaN, sNaN)` pairs returned quiet NaN on both ISAs).
- **Table headroom (`PASS_NATIVE_TABLE_HEADROOM`)**:
  - `kir-execution-compiler`: `TOK` 214,046 (floor 65,536), `NODE` 124,143 (floor 65,536), `FN` 476 (floor 256)
  - `definition-graph-whole-producer`: `TOK` 214,508 (floor 65,536), `NODE` 124,518 (floor 65,536), `FN` 478 (floor 256)
