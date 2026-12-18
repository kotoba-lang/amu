# ADR-0418: a closed PVH entry artifact for the x86_64 kernel object route (KOTOBA-1045, ADR 0415 slice 2)

- Status: **accepted** (2026-12-18). The shape was decided by DesignDecision score under `design-decision-policy.mts`
  (kotoba-lang `gap-toc.mts`, `kotoba-1045-amu-x86-pvh-entry-shape`). No option tied, and `routeGate` returned no
  owner route.
- Date: 2026-12-18
- Tracking: KOTOBA-1045, gap node `amu-x86-system-insns`. It completes ADR 0415's slice 2.
- Leaves unchanged: the kernel object ABI (seven sections, one export), ADR 0400's output-port list, and every object
  the route already emits.

## Context

The AIUEOS M3 kernel boots from `m3_entry.S` (kotoba
`lib/kotoba.aiueos/os/aiueos/m3-zygote-art-kernel-link`). After ADR 0415 slice 1, that file still held four things
the route could not emit:

1. The PVH `XEN_ELFNOTE_PHYS32_ENTRY` note, and a 32-bit entry (`.code32`).
2. The 4 KiB W^X page tables, built before paging is on.
3. `lgdt` of a 64-bit GDT, the far jump into long mode, and the segment reloads.
4. The exception stubs and the COM1 / debug-exit ports.

## Decision

| option | total |
|---|---|
| **closed entry artifact** | **124** |
| a 1 GiB RWX identity map, with W^X left to a later Kotoba CR3 switch | 116 |
| a general 32-bit code generator for Kotoba function bodies | 111 |
| leave open | 110 |

`compile SRC --target x86_64-aiueos-kernel-v1 --artifact pvh-entry --output NEW` emits one ELF64 ET_REL, separate
from the kernel object:

- **Sections.** Exactly `.text`, `.note.Xen`, `.bss`, `.rela.text`, `.rela.note.Xen`, `.symtab`, `.strtab` and
  `.shstrtab`.
- **`.text`** is 349 fixed bytes.
  - **The 32-bit body:**
    - executes `cli` and `cld`, and sets the stack;
    - refuses a kernel that ends above 2 MiB or starts below 1 MiB (`ud2`);
    - clears five page tables;
    - maps, with 4 KiB pages: `[text)` present, read-only and executable; `[rodata)` read-only and NX;
      `[data, bss_end)` writable and NX;
    - links PDPT[3] to the empty device PD `aiueos_pvh_pd_mmio`;
    - loads CR3, then sets CR4.PAE, EFER.LME and NXE, and CR0.PG, WP and PE;
    - loads its own three-entry GDT and far-jumps to the 64-bit tail. The accessed bits are preset, so no descriptor
      is written under WP.
  - **The 64-bit tail:**
    - reloads the data segments and sets the stack;
    - enables SSE: CR0.MP set and EM clear, CR4.OSFXSR and OSXMMEXCPT;
    - calls the source's export, then halts.
- **`.note.Xen`** points at `aiueos_pvh_entry32`.
- **`.bss`** holds the five tables and a 16 KiB stack (36864 bytes, 4 KiB aligned).
- **Bounds.** They come from six linker-script symbols: `aiueos_entry_text_start`, `aiueos_entry_text_end`,
  `aiueos_entry_rodata_start`, `aiueos_entry_rodata_end`, `aiueos_entry_data_start` and `aiueos_entry_bss_end`.
- **The export.** The source must have exactly one `(:export [name])`, naming a defn written `(defn name [] ...)`.
  The source is also built as a kernel object, so its own refusals apply.
  - Otherwise the compile fails with the new error **E7114** and writes nothing.
  - `--artifact pvh-entry` with `--dwarf`, or for `x86_64-windows`, is refused with E7100.
- **What stays in `m3_entry.S`.** Only the exception stubs and the two ports. The ports are outside ADR 0400's list,
  and that is an owner decision.

## Evidence

**`scripts/seed/check-aiueos-pvh-entry.cljc`** (in `mac-selfhost-aiueos.yml`, Mac):
- The section set is exactly the list above.
- `.text` and `.note.Xen` are byte-identical to hosted clang's (`-target x86_64-none-elf`, observer only) for the
  reference source the script carries.
- All 27 relocations resolve to the same address expressions. Clang's R_X86_64_32S on the two SIB displacements is
  read as R_X86_64_32; GNU as emits 32 for them, and in the 32-bit body both name the same address below 2 GiB.
- The global symbols, the `.bss` size and the alignments are equal.
- Five refusals: four E7114 (no export, two exports, an export with a parameter, an export not written `[]`) and
  `--dwarf` (E7100).
- The one-export kernel object keeps its pinned bytes.

**`scripts/seed/check-aiueos-pvh-entry-boot.cljc`** (gad, Linux): links the entry with the kernel object of the
same source at 1 MiB. Under QEMU, KVM and TCG:
- The export's 1234567 is in RAX when the CPU halts.
- CR0 has PG, WP and PE; EFER has LME, LMA and NXE.
- `info tlb` shows the text page read-only and executable, the data and bss pages writable and NX, and nothing
  mapped below 1 MiB.
- A kernel whose bss ends above 2 MiB, and a text bound below 1 MiB, each stop at the entry's one `ud2`: the first
  exception is #UD at entry+0xf7.
- Receipt: `docs/qualification/kotoba1045-x86-pvh-entry-20261218.json`.

## Consequences

- `os-asm-free-entry` can replace the PVH note, the 32-bit entry, the page tables, `lgdt` and the far jump in
  `m3_entry.S` with this artifact. It still waits on ADR 0400 (the ports) and on the exception stubs.
- The kernel must fit in [1 MiB, 2 MiB), the range `m3_entry.S` maps today. A larger kernel is refused at boot,
  not silently mapped.
