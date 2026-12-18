# ADR-0421: :string values and :f64 exports on the x86_64 kernel object route (KOTOBA-1045)

- Status: **accepted** (2026-12-18). Each open design choice was decided by score under `design-decision-policy.mts`,
  and the highest total was implemented. No choice tied, and `routeGate` returned no owner route.
- Date: 2026-12-18
- Tracking: KOTOBA-1045. It closes gap node `amu-x86-kernel-object-string-f64-export` (kotoba-lang
  `docs/stack-maturity-osdk/gap-toc.mts`, added by kotoba-lang#1004). That node is the only prerequisite of
  `os-x86-kernel-codegen`.
- Follows: ADR 0391 (floats on the object route) and ADR 0384 (object exports).

## Context

The Kotoba worker probed amu 4ebbe9a7 (kotoba-lang `docs/evidence/kotoba-1045-x86-kernel-object-string-f64-20261218`).
On the `x86_64-aiueos-kernel-v1` object route:

- A private function that returned or took `:string` was refused E7102.
- A string literal was refused E7101 (SIR `OP-STR`).
- An `:f64`-typed export was refused. Two paths led there:
  - An implicit export typed `:f64` never became an export, so the object had none and was refused E7102.
  - An explicit `(:export [f])` failed the shared checker with E2104.

`:f64` and `:f32` private helpers already compiled. The object has no runtime and no heap, so the runtime's string pair
(`RT-PAIR-NEW`) is not available.

## Decisions

The weights are the canonical design-default weights; the deciding agent did not set them. Each choice's gain is
the measured maturity gain of the node. The scores and their evidence are recorded in gap-toc.

| choice | decided | total | others | left open |
|---|---|---|---|---|
| how a kernel object holds a `:string` | one word: the address of the literal's `[length u64][bytes]` in read-only `.text` | 125 | two words (pointer, length) 118; runtime pairs in a kernel arena 113 | 110 |
| the `:f64` export ABI | System V: `xmm0..` in, `xmm0` out, through the export wrapper | 126 | the bit pattern in a general register 117 | 110 |
| which exports may be `:f64` | explicit `(:export [..])` names only | 126 | implicit exports too 117 | 110 |
| string operations | `string-length` only | 126 | `string-length` and `string=?` 125 | 110 |

## What changed

### `seed/74-x86_64-aiueos-object.kotoba`

This file covers the object routes `--artifact object`, `shared` and `pe32`.

- **Types.**
  - A private function may take and return `:string`, as well as `:f64` / `:f32` as before (`xo-type-k`).
  - An explicit export of at most five parameters may take and return `:f64`.
  - `:string` never crosses an export: E7102.
- **SIR.** `xo-check-sir-o` admits a string literal (`OP-STR`) and `string-length` (RT slot 72, one argument). Every
  other string operation stays E7101, including the ones that allocate (`string-concat`, `string-substring`).
  - Only `xo-build` and `xo-build-m` use it.
  - The image, user and receipt routes keep `xo-check-sir`, which still refuses both.
- **Literal pool.** When the object uses a string, `xo-kpool` lays each literal out after the code in `.text`:
  8-aligned, a u64 length, then the bytes. `LF-POOL` names the length word.
  - An object without a string literal is unchanged byte for byte. The pinned one-export object keeps
    `4d68de1d…`.
- **Export wrapper** (`xo-shim`, `xo-shim-table`). For an export with an `:f64` parameter or result, the wrapper first
  moves each integer parameter from its System V register to the register of its position.
  - It moves them from the last position down, because a source index never exceeds its target.
  - It then moves each `:f64` parameter from its `xmm` register by `movq`.
  - After the call it moves `rax` to `xmm0` by `movq`.
  - Exports without `:f64` keep their bytes.
- The `shared` (ET_DYN) and `pe32` modes refuse an `:f64` export with E7102. The wrapper is qualified on the
  elf64-rel object only.

### `seed/70-x86_64-linux.kotoba`

- On profile 0 (the object route):
  - a literal is `lea rax, [rip + literal]`;
  - `string-length` is `mov rax, [t]; mov rax, [rax]`.
- Other profiles keep the runtime calls.
- Every other profile-0 route refuses both ops before code generation, so their code is unchanged.

### `seed/21-check.kotoba`

- An explicit export other than `main` may take and return `:f64` (`ck-xparams-f64?`, `ck-f64-export-ok?`).
- `main` keeps its contract on every route: `main` typed `:f64` stays E2104. That is the expectation of the
  `x86-float` refusal fixtures.
- Implicit exports (`ck-exportable`) are unchanged, so no existing program changes its export set.
- A backend without an `:f64` export ABI refuses it:
  - `wasm32-wasi` E7102 (`xw-sa-type`);
  - the kernel `shared` and `pe32` modes E7102.
- `aarch64-macos` runs an explicit `:f64` export called from `main` (exit 42, below).

## Measurements

The candidate compiler was built on Mac (F1=F2=F3 container f59fbd65). Objects were linked on gad with `cc` into a C
harness that declares the exports as `long` / `double`.

| export | call | expected | result |
|---|---|---|---|
| `klen` (two private `:string` functions, `string-length`) | `klen(0)`, `klen(1)` | 403, 1203 | 403, 1203 |
| `strp` (a `:string` parameter) | `strp(0)` | 5 | 5 |
| `utf` (`string-length "héllo"`) | `utf(0)` | the native Linux route's value | 6 (the static x86_64-linux build of the same literal also gives 6) |
| `dbl [x :f64] :f64` | `dbl(1.25)` | 2.5 | 2.5 |
| `mixed [a :i64 x :f64 b :i64 y :f64] :f64` | `mixed(10, 1.5, 4, 2.0)` | 9.0 | 9.0 |

- **Evidence probes.** `pstr` and `pstrp` now compile. `pf64x` compiles when it names its export
  (`(:export [probe-f64x])`); a source without an `:export` clause keeps its implicit exports.
- **Refusals,** with nothing written:
  - a `:string` export (E7102);
  - `string-concat` (E7101);
  - a six-parameter `:f64` export (E7102);
  - an `:f32` export (E2104);
  - an `:f64` export on `--artifact shared` (E7102).
- **aarch64-macos.** `(:export [main dbl])` with `dbl` typed `:f64` runs: exit 42.
- **Tests.**
  - The wave7 suite checks the wrapper moves, the literal LEA and load, the `[length][bytes]` pool and the refusals.
  - `check-aiueos-object-f32` now expects a six-parameter `:f64` export to be refused, in place of the `:f64` result
    it admitted before.

## Boundary

- Not a kernel image or boot claim. No object here ran in a kernel; execution is the gad C harness above.
- `:f32` exports, `:string` exports, string operations other than `string-length`, and `:f64` exports on the
  `shared` and `pe32` modes stay refused.

## Safety bar (2026-12-18)

- Repin: merge of origin/main 3f4ab7b1, PASS_ALL_PINS_FIXED_POINT after 2 rounds, then PASS_ALL_PINS_CURRENT. No
  capacity changed, so rule 32 was not invoked.
- The six Mac safety checks pass.
- 29 Mac object-route checks pass against the candidate, including:
  - `check-aiueos-object-exports`, `-f32` and `-pvh-entry`;
  - the a64 sysreg and f2i checks.
- F1=F2=F3:
  - Mac root bcf994d2, container 6f1063c2;
  - gad x86_64 eac31e03, three equal generations.
- Table headroom on gad, kir-execution-compiler: TOK 138524, NODE 129604, FN 1344.
- The amu-s3 and amu-s5 live receipts were resealed on gad against eac31e03.
- Receipt: `docs/qualification/kotoba1045-kernel-str-f64-f1-f2-f3-fixedpoint-20261218.json`.
