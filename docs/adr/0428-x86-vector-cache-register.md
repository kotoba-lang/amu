# ADR-0428: register-resident vector cache pointer on the x86_64 backend (KOTOBA-1045 amu-s4 lever 4)

- Status: **accepted** (2026-12-22). Each open design choice was decided by score under `design-decision-policy.mts`,
  and the highest total was implemented. No choice tied, and `routeGate` returned no owner route.
- Date: 2026-12-22
- Tracking: KOTOBA-1045, gap node `amu-s4-opt-regalloc-release-cli-qual` (lever 4). The node stays open.
- Follows: ADR 0422 (lever 1), ADR 0423 (lever 2) and ADR 0426 (lever 3). ADR 0427 is the native UEFI PE32+
  application (`docs/adr/0427-native-uefi-pe32-application.md`); this ADR takes the next free number 0428.

## Context

On the x86_64 backend a cached `vector-at` keeps the vector's item pointer and length in stack slots
(`[rbp+cp]`, `[rbp+cp-8]`). Every item load therefore first loads the pointer into rax
(`mov (%rax,%rax,8), %rax` after loading the base from the frame). In a hot leaf loop the pointer is loop
invariant, so holding it in a callee-saved register removes one load per element. Lever 3 (ADR 0426) deferred
this register cache because a register needs a change to the local allocator.

## Decisions

The weights are the canonical design-default weights; the deciding agent did not set them. The scores and their
evidence are recorded in gap-toc.

| choice | decided | total | others | left open |
|---|---|---|---|---|
| lever 4 scope | register-resident cache pointer now | recorded in gap-toc | stack-slot cache only | retained register cache as lever 4 scope |

## What changed

`seed/70-x86_64-linux.kotoba`:

- Each cached vector's item pointer competes for a callee-saved register with the weight of its cached
  `vector-at` sites (`xg-loop-w`, `xg-vc-lget`, `xg-vc-reg`). A leaf function may take rbx or r12..r15 for the
  pointer; the save word sits below the cache words (`xg-save-disp`, `xg-vc-saves`) and the frame grows by one
  word per register cache. The frame slot stays written, so the slow path and any non-register access still
  read the same pointer from `[rbp+cp]`.
- The cache fill (`xg-vcache-fill`) and slow path (`xg-vcache-slow`) also write the pointer into the assigned
  register (`xg-mov-rr`), so a register base always holds the validated item pointer.
- An r13 base has no mod-00 form (the `101` r/m field there means disp32 without a base), so the item load uses
  mod 01 with disp8 0 when the base is r13.
- A non-leaf function keeps treating r12..r15 as callee-saved across calls by not taking them for the pointer,
  and a pointer register that collides with a local's register is refused (`freg` check).

## Tests

`scripts/seed/amu-wave7-engineering.test.mts`, "holds a cached vector's item pointer in a register on x86_64
without changing values (ADR 0428, KOTOBA-1045 amu-s4)": compiles loops that sum, dot, call a helper inside the
loop, store through `vector-assoc!`, and hold five locals so the pointer takes r13. It asserts an item load whose
base is a register other than rax in each shape, disassembles the r13 disp8 form, and runs the ELFs on gad:
the combined program returns 2428920663082047196 and an out-of-range index still traps with 120 once the cache
is filled.

Mutants to kill the test: assigning the pointer to rax, skipping the r13 disp8 byte, or filling the slot without
the register copy each make one of the shape assertions fail.

## Boundary

- This is a measurement on shared, busy hosts. It is not an official Embench score and not a ranking.
- The stack slot stays written beside the register, so a non-leaf or non-register access keeps reading the
  same pointer from `[rbp+cp]`; the register is an allocation choice, not a second cache.

## Safety bar (2026-12-22)

- Merge `origin/main` (`ef296d333`, amu#1986, carrying ADR 0427) into `kotoba-1045-s4-lever4`, then
  `PASS_ALL_PINS_FIXED_POINT` after 3 rounds on Mac arm64. No capacity changed, so rule 32 was not invoked.
- The six Mac safety checks pass (boundary slice, module capability, pure repeatability, omitted capability,
  vector read boundary, vector write boundary), and table headroom passes: TOK 128381, NODE 121675,
  FN 1276 on the kir-execution kernel (Mac root, aarch64-linux target).
- F1=F2=F3:
  - Mac: container `ecb00e20`, root `3bce4a28`;
  - gad x86_64: three equal generations `c5372225` (observe-full-native-fixedpoint, single execve each).
- The wave7 suite's lever shapes pass on gad (ADR 0428 register cache, ADR 0426 rotation, vcache stress).
  The remaining wave7 failures bind the current F1=F2=F3 receipt and the amu-s3/amu-s5 live receipts to the
  checked-in x86_64 compiler, and the DefCID cache-store case refuses `/tmp` cache directories on this host
  (`ECACHE insecure cache directory refused`) identically on `origin/main`; the first three are resealed here
  and the cache-directory refusal is pre-existing on main.
- The amu-s3 (Android 17 VM dlopen) and amu-s5 (DWARF / DefCID cache produce and consume) live receipts were
  resealed on gad `c5372225`; their emitted modules are byte-identical to the previous bindings.
- Receipt: `docs/qualification/kotoba1045-s4-lever4-f1-f2-f3-fixedpoint-20261222.json`.
