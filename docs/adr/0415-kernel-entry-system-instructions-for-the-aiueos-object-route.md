# ADR-0415: the aiueos object route emits the kernel-entry system instructions, bounded (KOTOBA-1045)

- Status: **implemented, slice 1** (seed/74, `scripts/seed/check-aiueos-object-sysinsn.cljc`).
- Date: 2026-12-18
- Tracking: KOTOBA-1045, gap node `amu-x86-system-insns` (kotoba-lang `docs/stack-maturity-osdk/gap-toc.mts`).
- Follows: ADR 0390 (CR4 / XCR0, ids 24..27), ADR 0399 (MSR / port input, ids 32..34), ADR 0410 (atomics, ids 47..50).
- Leaves unchanged: ADR 0400 (the literal output-port allowlist). Changing that list is an owner decision.

## Context

The AIUEOS M3 kernel in kotoba (`m3-zygote-art-kernel-link/m3_entry.S`) is pure Kotoba except for its entry
assembly. That file says what the object route cannot emit:
- a 32-bit PVH entry with its ELF note;
- page tables with CR3, CR0 and `lgdt` writes and the far jump to long mode;
- the IDT and `lidt`;
- COM1 and debug-exit port output (ADR 0400).

The gap ontology's `os-asm-free-entry` node waits on `amu-x86-system-insns`.

seed/86's kernel runtime can write CR0 and CR3 with any value. As with CR4 in ADR 0390, an object must not get
that. Each bound that can be checked at compile time is checked there, and the rest is checked at run time before
the write.

## Decision

Five stubs follow the atomics, as ids 51..55. They are an opt-in block: appended only to a source that names one
of them, after every earlier block, so the ids stay positional. Every other object keeps its bytes, including
ADR 0390's extended-state object and the 512-byte width object.

| stub | sequence (after the operand loads) | bound |
|---|---|---|
| `kernel-lidt [base limit]` | `test rax,rax; jnz +2; ud2; sub rsp,16; mov [rsp],cx; mov [rsp+2],rax; lidt [rsp]; add rsp,16; xor eax,eax` | E7107: `limit` is a literal, `limit + 1` a multiple of 16 (one gate), at most 4096 (256 gates). Run time: `base` non-null. |
| `kernel-lgdt [base limit]` | the same with `lgdt [rsp]` | E7107: `limit` is a literal, `limit + 1` a multiple of 8, at most 65536. Run time: `base` non-null. |
| `kernel-write-cr3 [pml4]` | `test rax,rax; jz T; test eax,0xfff; jnz T; mov rdx,rax; shr rdx,52; jnz T; mov cr3,rax; jmp +2; T: ud2` | Run time: non-null, 4 KiB-aligned with PWT, PCD and the PCID bits clear (low 12 bits zero), below 2^52. Returns the value. |
| `kernel-cr0-set-bits [mask]` | `mov rax,cr0; or rax,rcx; mov cr0,rax` | E7107: a non-zero literal within MP (1<<1), NE (1<<5) and WP (1<<16). Returns the new CR0. |
| `kernel-cr0-clear-bits [mask]` | `not rcx; mov rax,cr0; and rax,rcx; mov cr0,rax` | E7107: a non-zero literal within EM (1<<2) and TS (1<<3). Returns the new CR0. |

- **Pseudo-descriptor.** The 10-byte `lidt` / `lgdt` operand is built below the frame. The object never names
  memory for it, so the instruction reads only the base and the limit it was given.
- **PE and PG are in neither set.** An object runs in long mode, and clearing either would leave it. Setting them
  is the 32-bit entry's job (slice 2).
- **Literal masks.** The two CR0 writes take literal masks, like CR4's. The exact pair the M3 entry needs is
  admitted: set MP and WP, clear EM (SSE).
- **`lgdt` alone.** `lgdt` does not reload a segment register. An object that loads a GDT with different
  selectors needs a far return, which this slice does not emit.

## Not in this slice (slice 2)

- `.code32`: a 32-bit function body.
- The PVH `XEN_ELFNOTE_PHYS32_ENTRY` note.
- The far jump into long mode and the segment reloads.
- The exception stubs. The IDT gates are plain stores that the existing 4 KiB window tier can write.

The COM1 and debug-exit ports stay outside the ADR 0400 list; that is an owner decision.

## Evidence

`scripts/seed/check-aiueos-object-sysinsn.cljc`, wired into `mac-selfhost-aiueos.yml` after the CR4 check:
- It finds each of the five sequences exactly once in one object.
- It checks that the width object is unchanged and records the extended-state object's digest.
- It refuses nine sources with E7107, and writes nothing for them:
  - an IDT limit that is not 16n - 1, or one above 4095;
  - a GDT limit that is not 8n - 1;
  - a limit that is a parameter;
  - CR0 set masks with PG or PE;
  - a CR0 clear mask with WP;
  - a mask that is a parameter;
  - a zero mask.

GNU objdump on gad decodes the five bodies as in the table. All three CR3 run-time branches reach the one `ud2`.

These have not been executed in ring 0 yet. The run-time bounds will run under QEMU/KVM with the assembly-free
entry (`os-asm-free-entry`).
