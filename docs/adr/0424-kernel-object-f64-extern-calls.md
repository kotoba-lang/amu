# ADR-0424: :f64 extern calls on the x86_64 kernel object route (KOTOBA-1045)

- Status: **accepted** (2026-12-19). Each open design choice was decided by score under `design-decision-policy.mts`,
  and the highest total was implemented. No choice tied, and `routeGate` returned no owner route.
- Date: 2026-12-19
- Tracking: KOTOBA-1045. It closes gap node `amu-x86-kernel-f64-extern-call` (kotoba-lang
  `docs/stack-maturity-osdk/gap-toc.mts`). The node is a prerequisite of `os-x86-kernel-codegen`.
- Follows: ADR 0421 (`:f64` exports on the kernel object route), ADR 0383 (System V argument order of an extern call)
  and ADR 0380 (`extern-*` declarations).

## Context

On amu c8da87e3 a kernel object could not call an `extern-*` declaration typed `:f64`:
`(defn- extern-f [x :f64] :f64 0.0)` was refused E7102 on `x86_64-aiueos-kernel-v1`. ADR 0421 gave an `:f64` export a
System V wrapper, but inside the all-Kotoba kernel only assembly could call such an export.

The kernel worker scored who calls the export `o1_tsc_ns` in the kernel, and the score tied at 122:

- (A) about six lines in `m3_entry.S`;
- (B) a new amu node first, so the Kotoba harness calls the export without assembly.

The owner chose B on item 1172 (2026-12-19).

## Decisions

The weights are the canonical design-default weights; the deciding agent did not set them. Each choice's gain is
the item gain of the node (it holds `os-x86-kernel-codegen`). The scores and their evidence are recorded in gap-toc.

| choice | decided | total | others | left open |
|---|---|---|---|---|
| the `:f64` extern ABI | System V: each `:f64` argument in the next `xmm`, each other argument in the register of its integer position, the result from `xmm0` | 126 | the bit pattern in a general register 117 | 110 |
| integer arguments past six beside an `:f64` one | refused (E7102), so no stack argument is passed beside an `xmm` one | 126 | System V stack classification 122 | 110 |
| where a float extern is admitted | the x86_64 elf64-rel object, `:f64` only | 126 | every object mode, `:f32` and aarch64 too 117 | 110 |

## What changed

### `seed/74-x86_64-aiueos-object.kotoba`

- **Types.** On the object routes an `extern-*` declaration is its own type class (`xo-cls` 3). It may take and return
  `:f64`, as an explicit export may since ADR 0421. `:f32` and `:string` stay refused: E7102.
- **Call** (`xk-extern-call`, `xk-extern-regs`). For an extern with an `:f64` parameter or result:
  - each `:f64` argument is loaded from its slot into the next `xmm` register (`movq xmmK, [rbp+disp32]`);
  - each other argument goes to the System V register of its integer position, which skips the floats:
    `rdi rsi rdx rcx r8 r9`;
  - after the call and the context restore, an `:f64` result moves from `xmm0` to `rax` (`movq rax, xmm0`) and is
    saved like any call result.
  - An extern without `:f64` gets the bytes it always got. An object with an eight-integer extern keeps sha256
    `7f960ede…`, the same as the pinned root on main d2048c13.
- **Refusals** (`xo-refuse-fl-externs`), all E7102 with nothing written:
  - on the elf64-rel object, an `:f64` extern with more than six integer parameters;
  - on the `shared` (ET_DYN) mode, and on the aarch64 object and `shared` modes, any `:f64` extern;
  - the `pe32` / `dll` mode refuses every extern, as before.

## Measurements

The candidate compiler was built on Mac (F1=F2=F3 container 4227b478). Objects were linked on gad with `cc` into a C
harness that defines the externs with `double` prototypes.

| export | extern it calls | expected | result |
|---|---|---|---|
| `elapsed(41)` | `double o1_tsc_ns(void)` returns 2000.0; the export adds 1 when it exceeds 1000.5 | 42 | 42 |
| `scale(5)`, `scale(4)` | `double fscale(double x, long k)` = x·k / 2; 1 when it equals 7.5 | 1, 0 | 1, 0 |
| `mix(2, 3)` | `long fmix(long a, double x, long b, double y, long c)` | 22337 | 22337 |
| `s6g(7)` | `double h6(long ×6, double x, double y)`; 1 when it equals 747.5 | 1 | 1 |

- **Disassembly.** `fmix` gets `a` in `rdi`, `x` in `xmm0`, `b` in `rsi`, `y` in `xmm1` and `c` in `rdx`. Each
  extern site is a `call rel32` with an `R_X86_64_PLT32` relocation, as before.
- **Refusals**, with nothing written:
  - seven integer parameters beside an `:f64` one;
  - an `:f32` extern;
  - an `:f64` extern on x86 `shared`, aarch64 `object` and aarch64 `shared`.
- **Mutants.** Each was built as a full compiler and run against the new wave7 test, and each was killed:
  - no result `movq`;
  - the integer position not skipping the floats;
  - the integer limit raised to 7;
  - the aarch64 refusal dropped.
- **Tests.** The wave7 suite (`calls an extern-* taking or returning :f64 …`) checks:
  - the relocations;
  - the argument registers;
  - the result move after the `:f64` calls, and no result move for `fmix`;
  - the byte identity of an extern without `:f64`;
  - the five refusals.

  It fails on the pinned root of main d2048c13.

## Boundary

- Not a kernel image or boot claim. No object here ran in a kernel; execution is the gad C harness above. The kernel
  lane calls `o1_tsc_ns` through this path in its own PR.
- `:f32` externs, stack arguments beside `xmm` ones, and float externs on the `shared`, `pe32` and aarch64 modes stay
  refused. Variadic callees are not supported: `al` is not set.

## Safety bar (2026-12-19)

- Repin: on main d2048c13, PASS_ALL_PINS_FIXED_POINT after 1 round, then PASS_ALL_PINS_CURRENT. No capacity changed, so
  rule 32 was not invoked.
- The six Mac safety checks pass: boundaries, cross-module, determinism, omitted, vector-bounds and
  vector-write-bounds.
- F1=F2=F3:
  - Mac: container 4227b478, root ff9fab1b;
  - gad x86_64: three equal generations 5fae416a.
- Table headroom on gad: TOK 137760, NODE 129007, FN 1335 (the lower of the two largest builds).
- The amu-s3 (Android 17 VM dlopen) and amu-s5 (DWARF / DefCID cache produce and consume) live receipts were resealed
  on gad 5fae416a.
- Receipt: `docs/qualification/kotoba1045-f64-extern-f1-f2-f3-fixedpoint-20261219.json`.
