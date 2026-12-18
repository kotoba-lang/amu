# ADR-0416: a closed list of AArch64 system registers for the aarch64 kernel object route (KOTOBA-1045)

- Status: **accepted** (owner decision 2026-12-18, Orca item 1172). Implemented in seed/74 and checked by
  `scripts/seed/check-aiueos-a64-sysreg.cljc`.
- Date: 2026-12-18
- Tracking: KOTOBA-1045. It unblocks gap node `os-aarch64-smp-kernel` and, after it, `os-uefi-pe32-boot`,
  `os-cfree-pmm-vmm` and `os-smp-sched-syscall` (kotoba-lang `docs/stack-maturity-osdk/gap-toc.mts`).
- Follows: ADR 0399 (the closed MSR and input-port list on x86_64), ADR 0400 (the closed output-port list), ADR 0410
  (the AArch64 SMP atomics, ids 28..31 of this route).
- Leaves unchanged: ADR 0400's literal output-port allowlist.

## Context

The AIUEOS aarch64 kernel (kotoba `lib/kotoba.aiueos/os/aiueos/aarch64`: `kentry.S`, `kernel.c`,
`a64_boot_mmu_wx.kotoba`, `a64_el0_sched_gic.kotoba`) programs the MMU, the exception vectors, the generic timer and
the GICv3 CPU interface through system registers. The `aarch64-aiueos-kernel-v1` object route could not emit `MRS` or
`MSR`, so that code stayed in assembly and C.

A system-register write can turn off the MMU, move the vector table or hand EL0 a kernel address. As with the x86_64
MSR list (ADR 0399), an object must name the register it touches at compile time, and only registers on a closed list
are admitted.

## Decision

Two stubs follow the atomics as ids 32..33 of the aarch64 route. They are an opt-in block: appended only to a source
that names one of them, after the atomics, so the ids stay positional. Every other object keeps its bytes.

| stub | sequence | result |
|---|---|---|
| `kernel-sysreg-read [reg]` | `mrs x9, <reg>` | the register's value |
| `kernel-sysreg-write [reg value]` | `msr <reg>, x9` (x9 holds `value`) | 0 |

- **The operand.** `reg` is an integer literal: the register's Linux `sys_reg()` value,
  `op0<<19 | op1<<16 | CRn<<12 | CRm<<8 | op2<<5`. Those are the operand bits of `MRS` (`0xD5200000 | reg | Rt`) and
  `MSR` (`0xD5000000 | reg | Rt`).
- **The check.** At compile time the literal must be on the list below for that direction. Otherwise the compile
  fails with the new error **E7113** and writes nothing. That covers:
  - a computed or parameter register;
  - any register not on the list, including every EL2 and EL3 register;
  - a write of a read-only entry, or a read of a write-only entry.
- **Only the relocatable object.** A system register in the aarch64 ET_DYN shared artifact or the arm64-ios dylib is
  refused with E7113.
- **No value bounds.** The written value is the kernel's own (page-table bases, vector base, timer deadlines). It is
  not bounded beyond the CPU's own checks. Barriers stay explicit: a caller follows an MMU or vector write with
  `kernel-isb` (id 27).

## The list

The list is **closed**: these 23 registers, in these directions, and no others. Adding a register or a direction is an
owner decision. The capacity rule (`evaluateCompilerStaticCapacityRaise`) does not cover it.

| register | op0, op1, CRn, CRm, op2 | `sys_reg` | admitted | used for |
|---|---|---|---|---|
| `SCTLR_EL1` | 3, 0, 1, 0, 0 | `0x181000` | MRS and MSR | MMU and W^X: enable the MMU and caches, set WXN |
| `TCR_EL1` | 3, 0, 2, 0, 2 | `0x182040` | MSR | MMU: translation control |
| `MAIR_EL1` | 3, 0, 10, 2, 0 | `0x18a200` | MSR | MMU: memory attributes |
| `TTBR0_EL1` | 3, 0, 2, 0, 0 | `0x182000` | MRS and MSR | MMU: lower-half table base (read back on a context switch) |
| `TTBR1_EL1` | 3, 0, 2, 0, 1 | `0x182020` | MSR | MMU: upper-half table base |
| `VBAR_EL1` | 3, 0, 12, 0, 0 | `0x18c000` | MSR | exceptions: vector table base |
| `ESR_EL1` | 3, 0, 5, 2, 0 | `0x185200` | MRS | exceptions: syndrome (EL0 SVC and faults) |
| `FAR_EL1` | 3, 0, 6, 0, 0 | `0x186000` | MRS | exceptions: fault address |
| `ELR_EL1` | 3, 0, 4, 0, 1 | `0x184020` | MRS and MSR | exceptions: return address (saved and restored) |
| `SPSR_EL1` | 3, 0, 4, 0, 0 | `0x184000` | MRS and MSR | exceptions: saved state (saved and restored) |
| `SP_EL0` | 3, 0, 4, 1, 0 | `0x184100` | MRS and MSR | EL0 stack pointer (saved and restored) |
| `DAIF` | 3, 3, 4, 2, 1 | `0x1b4220` | MRS and MSR | interrupt masking |
| `CNTFRQ_EL0` | 3, 3, 14, 0, 0 | `0x1be000` | MRS | timer: frequency |
| `CNTVCT_EL0` | 3, 3, 14, 0, 2 | `0x1be040` | MRS | timer: virtual count |
| `CNTV_CTL_EL0` | 3, 3, 14, 3, 1 | `0x1be320` | MRS and MSR | timer: virtual timer control |
| `CNTV_CVAL_EL0` | 3, 3, 14, 3, 2 | `0x1be340` | MSR | timer: virtual timer compare value |
| `ICC_SRE_EL1` | 3, 0, 12, 12, 5 | `0x18cca0` | MRS and MSR | GICv3: system-register interface enable |
| `ICC_PMR_EL1` | 3, 0, 4, 6, 0 | `0x184600` | MSR | GICv3: priority mask |
| `ICC_IGRPEN1_EL1` | 3, 0, 12, 12, 7 | `0x18cce0` | MSR | GICv3: group 1 enable |
| `ICC_IAR1_EL1` | 3, 0, 12, 12, 0 | `0x18cc00` | MRS | GICv3: acknowledge an interrupt |
| `ICC_EOIR1_EL1` | 3, 0, 12, 12, 1 | `0x18cc20` | MSR | GICv3: end of interrupt |
| `MPIDR_EL1` | 3, 0, 0, 0, 5 | `0x1800a0` | MRS | SMP: core id |
| `TPIDR_EL1` | 3, 0, 13, 0, 4 | `0x18d080` | MRS and MSR | SMP: per-CPU pointer |

Fifteen registers are readable and seventeen writable; nine of them both ways.

Left out:
- `HCR_EL2`, `SPSR_EL2` and `ELR_EL2`. They are needed only for the EL2-to-EL1 drop on a UEFI or physical boot. QEMU
  virt and HVF enter at EL1. Adding them is a separate owner decision.

## Evidence

`scripts/seed/check-aiueos-a64-sysreg.cljc`, wired into `mac-selfhost-aiueos.yml` after the system-instruction check:
- **Encodings.** Every admitted register and direction compiles. Each `MRS` / `MSR` word appears exactly once in its
  object and is byte-identical to the word a reference assembler gives (hosted clang, `-target aarch64-none-elf`).
- **Refusals.** It refuses seven sources with E7113 and writes nothing for them:
  - `HCR_EL2`, read and written;
  - `CPACR_EL1`, which is not on the list;
  - a write of `MPIDR_EL1`;
  - a read of `VBAR_EL1`;
  - a parameter register;
  - a system register in the shared artifact.
- **The list itself.** The lists in seed/74 and the table above equal the script's 23 entries. A copy of the seed list
  widened by one register fails that comparison, so a widening is caught.

These have not been executed at EL1 yet. A QEMU run belongs with `os-aarch64-smp-kernel`.
