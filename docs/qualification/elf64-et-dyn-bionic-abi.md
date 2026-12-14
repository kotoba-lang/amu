# ELF64 `ET_DYN` / PIC / PLT / GOT ABI Foundation (Android Bionic `linker64` & `aiueos`)

Scope: `KOTOBA-1045`, `KOTOBA-1047`.
Implementation: `tools/elf64-et-dyn-emitter.mts`
Verification suite: `tools/elf64-et-dyn-emitter.test.mts` (`node --test tools/elf64-et-dyn-emitter.test.mts`)

## Overview

`tools/elf64-et-dyn-emitter.mts` consumes real native Amu-compiled ELF64 `ET_REL` (`.o`) objects from both `--target aarch64-aiueos-kernel-v1` (`EM_AARCH64 = 183`) and `--target x86_64-aiueos-kernel-v1` (`EM_X86_64 = 62`) and links them into strict W^X, full-RELRO, zero-`DT_TEXTREL` ELF64 `ET_DYN` shared objects (`.so`) and PIE modules compatible with Android Bionic `linker64` and `aiueos`.

## Program Header & Segment Invariants

Every emitted `ET_DYN` image uses identity-mapped virtual/file offsets (`p_vaddr == p_offset`) across 7 program headers with page-aligned `PT_LOAD` segments (`0x4000` / 16 KiB default on `EM_AARCH64` for Android 15+/16+/17 16 KB page compatibility; `0x1000` / 4 KiB default on `EM_X86_64`; configurable via `--page-size`):

| Index | Type | Flags | Alignment | Contents & Invariants |
|---:|---|---|---:|---|
| 0 | `PT_PHDR` (`0x6`) | `PF_R` (`4`) | `8` | Program header table at `0x40` (`7 * 56 = 0x188` bytes) |
| 1 | `PT_LOAD` #0 (`0x1`) | `PF_R` (`4`) | `pageSize` | ELF64 header, PHDRs, `.hash`, `.gnu.hash`, `.dynsym`, `.dynstr`, `.rela.dyn`, `.rela.plt`, `.rodata` |
| 2 | `PT_LOAD` #1 (`0x1`) | `PF_R \| PF_X` (`5`) | `pageSize` | `.plt` (16-byte aligned), `.text` (16-byte aligned); strictly non-writable |
| 3 | `PT_LOAD` #2 (`0x1`) | `PF_R \| PF_W` (`6`) | `pageSize` | RELRO region (`.dynamic`, `.got`, `.got.plt`) padded to `pageSize`, followed by RW `.data` and `SHT_NOBITS` `.bss` (`p_memsz >= p_filesz`); strictly non-executable |
| 4 | `PT_DYNAMIC` (`0x2`) | `PF_R \| PF_W` (`6`) | `8` | `.dynamic` table inside `PT_LOAD` #2 RELRO prefix |
| 5 | `PT_GNU_RELRO` (`0x6474e552`) | `PF_R` (`4`) | `1` | `[seg2Start, relroEnd)` (`relroEnd % pageSize == 0`), covering `.dynamic`, `.got`, and `.got.plt` without overlapping writable `.data` |
| 6 | `PT_GNU_STACK` (`0x6474e551`) | `PF_R \| PF_W` (`6`) | `16` | Non-executable stack (`PF_X` forbidden) |

Hard invariants enforced fail-closed by `verifyElf64EtDyn`:
- Zero `PF_W | PF_X` segments or sections (`EELF_WX_VIOLATION`).
- Zero `DT_TEXTREL` entries, zero `DF_TEXTREL` flags, and zero dynamic relocations whose `r_offset` overlaps a non-writable or executable segment (`EELF_TEXTREL_FORBIDDEN`).
- Non-empty `DT_SONAME` (`EELF_MISSING_SONAME`), valid `PT_DYNAMIC` (`EELF_MISSING_PT_DYNAMIC`), and full-RELRO coverage of `.dynamic`, `.got`, and `.got.plt` under `BIND_NOW` (`EELF_MISSING_RELRO`).

## `.dynamic` Table & Hash Lookup Contract

Emitted `.dynamic` tags (terminated by `DT_NULL`):
- `DT_NEEDED` (`1`), `DT_SONAME` (`14`)
- Both SysV `DT_HASH` (`4`) and GNU `DT_GNU_HASH` (`0x6ffffef5`) with `.dynsym` ordered `[STN_UNDEF, imports..., exports sorted by gnuHash(name) % nbuckets]` so both hash algorithms resolve every exported symbol in `O(1)` average probes
- `DT_STRTAB` (`5`), `DT_STRSZ` (`10`), `DT_SYMTAB` (`6`), `DT_SYMENT` (`11` = `24`)
- `DT_PLTGOT` (`3`)
- `DT_RELA` (`7`), `DT_RELASZ` (`8`), `DT_RELAENT` (`9` = `24`), `DT_RELACOUNT` (`0x6ffffff9` = exact leading `RELATIVE` count)
- When PLT imports exist: `DT_JMPREL` (`23`), `DT_PLTRELSZ` (`2`), `DT_PLTREL` (`20` = `DT_RELA`)
- `DT_FLAGS` (`30` = `DF_BIND_NOW`), `DT_FLAGS_1` (`0x6ffffffb` = `DF_1_NOW`, or `DF_1_NOW | DF_1_PIE` in `--pie` mode)

## Relocation Matrix (Link-Time PIC & Load-Time Dynamic)

### `EM_AARCH64` (`183`)
- **Link-time `.text` PIC patching** (resolved at emit time, zero text relocations):
  - `R_AARCH64_ADR_PREL_PG_HI21` (`275`): `Page4K(S + A) - Page4K(P)` (signed 21-bit range check)
  - `R_AARCH64_ADD_ABS_LO12_NC` (`277`): `(S + A) & 0xFFF`
  - `R_AARCH64_CALL26` (`283`) / `R_AARCH64_JUMP26` (`282`): `(L + A - P) >> 2` (4-byte alignment & signed 26-bit range check)
  - `R_AARCH64_ADR_GOT_PAGE` (`311`) / `R_AARCH64_LD64_GOT_LO12_NC` (`312`): PC-relative GOT slot addressing
  - `R_AARCH64_PREL32` (`261`): signed 32-bit PC-relative offset
- **Load-time dynamic relocations** (strictly targeting writable `.got` / `.got.plt` / `.data`):
  - `R_AARCH64_RELATIVE` (`1027`): base-relative `.got[0]` module context anchor and defined `.data` pointers (`B + A`)
  - `R_AARCH64_GLOB_DAT` (`1025`): `.got` external symbol bindings
  - `R_AARCH64_JUMP_SLOT` (`1026`): `.got.plt[3 + i]` bindings for 16-byte AAELF64 PLT stubs (`adrp x16; ldr x17, [x16, #:lo12:slot]; add x16, x16, #:lo12:slot; br x17`)

### `EM_X86_64` (`62`)
- **Link-time `.text` PIC patching** (resolved at emit time, zero text relocations):
  - `R_X86_64_PC32` (`2`): `S + A - P` for defined `.data` / `.bss` / `.rodata` targets (signed 32-bit range check)
  - `R_X86_64_PLT32` (`4`): `L + A - P` patching Amu `extern-*` `call rel32` (`0xe8`) sites to exact `<sym@plt>` stubs
  - `R_X86_64_GOTPCREL` (`9`) / `R_X86_64_GOTPCRELX` (`41`) / `R_X86_64_REX_GOTPCRELX` (`42`): RIP-relative `.got` slot addressing
- **Load-time dynamic relocations**:
  - `R_X86_64_RELATIVE` (`8`): base-relative `.got[0]` context anchor and defined `.data` pointers (`B + A`)
  - `R_X86_64_GLOB_DAT` (`6`): `.got` external symbol bindings
  - `R_X86_64_JUMP_SLOT` (`7`): `.got.plt[3 + i]` bindings for 16-byte System V AMD64 PLT stubs (`jmpq *slot(%rip); pushq $i; jmpq PLT[0]`)

## Verified `.so` Receipts (2026-12-15, Mac arm64 Native Amu Compiler)

- Native compiler: `seed/bootstrap/aarch64-macos/amu-full-root.macho` (SHA-256 `9f5ca8ae69de557aab8d28a6aa2b8d4c65cb270469181f49132426ab4bc97d26`)
- Independent external inspector: Xcode `/usr/bin/objdump` (`llvm-objdump`, `-p -h -T -R -d -j .plt`)

### 1. AArch64 (`libamu_a64_bionic.so`, 16 KiB Android page alignment)
- Input `.o` (`a64dyn.o`, `--target aarch64-aiueos-kernel-v1`, 4 exports `add1`/`mul2`/`sum6`/`barrier_ok`): `1,629` bytes, SHA-256 `d804b99b91a274c08aaadb6ce1bc61627925ecf748cb91335a45554cba09e7de`
- Output `.so`: `50,232` bytes, SHA-256 `0d195cca61a07af07f773d5a1ce87ff4791f555dfa17d5d121d38855a2251bed`
- `PT_LOAD` segments (`align = 0x4000`):
  - `PF_R`: `0x0000 .. 0x0398`
  - `PF_R | PF_X`: `0x4000 .. 0x4294` (`.plt` at `0x4000`, `.text` at `0x4030`)
  - `PF_R | PF_W`: `0x8000 .. 0xc050` (`PT_GNU_RELRO` `0x8000 .. 0xc000`, `.data` at `0xc000`)
- Dynamic relocations:
  - `0x8140` `R_AARCH64_RELATIVE` (`*ABS* + 0xc000`, `.got[0]` -> `.data` context)
  - `0x8148` `R_AARCH64_GLOB_DAT` (`__stack_chk_guard`)
  - `0x8168` `R_AARCH64_JUMP_SLOT` (`__android_log_print`, `<__android_log_print@plt>` at `0x4020`)
- Exported `.dynsym` entries verified via both `DT_HASH` and `DT_GNU_HASH`: `add1@0x4030`, `mul2@0x4060`, `sum6@0x4090`, `barrier_ok@0x40cc`

### 2. x86_64 (`libamu_x64_bionic.so`, live Amu `extern-*` PLT calls + `cell-name-*` data export)
- Input `.o` (`x64dyn.o`, `--target x86_64-aiueos-kernel-v1`, exports `entry_a`/`entry_b`/`amu_ticks`, externs `bionic_sink`/`bionic_log`): `1,981` bytes, SHA-256 `dcabe8ff0ddf675bf20435ad92f73ea3ee682003f96cec997c620ff101612a1e`
- Output `.so`: `13,376` bytes, SHA-256 `7c8768fc9bfd9ef92197be271712f9951812aef67110b7406142a4c8239a5499`
- `PT_LOAD` segments (`align = 0x1000`):
  - `PF_R`: `0x0000 .. 0x03b0`
  - `PF_R | PF_X`: `0x1000 .. 0x13f1` (`.plt` at `0x1000`, `.text` at `0x1030`)
  - `PF_R | PF_W`: `0x2000 .. 0x3058` (`PT_GNU_RELRO` `0x2000 .. 0x3000`, `.data` at `0x3000`)
- Dynamic relocations:
  - `0x2140` `R_X86_64_RELATIVE` (`*ABS* + 0x3000`, `.got[0]` -> `.data` context)
  - `0x2148` `R_X86_64_GLOB_DAT` (`__stack_chk_guard`)
  - `0x2168` `R_X86_64_JUMP_SLOT` (`bionic_sink`, `<bionic_sink@plt>` at `0x1010`)
  - `0x2170` `R_X86_64_JUMP_SLOT` (`bionic_log`, `<bionic_log@plt>` at `0x1020`)
- Exported `.dynsym` entries verified via both `DT_HASH` and `DT_GNU_HASH`: `entry_a@0x1030`, `entry_b@0x104d`, `amu_ticks@0x3050` (`STT_OBJECT`)

## Verification Boundary & Remaining `ET_DYN` Runtime Loader Tasks

- **Verified here**: host-side ELF64 `ET_DYN` emission from real native Amu `ET_REL` objects (both `EM_AARCH64` and `EM_X86_64`), independent TypeScript ELF64 fail-closed verification (15/15 passing tests including W^X, `DT_TEXTREL`, `DT_SONAME`, `PT_DYNAMIC`, `PT_GNU_RELRO`, malformed inputs, and relocation overflow refusals), and external `llvm-objdump` structural/disassembly confirmation.
- **Remaining follow-up tasks (not claimed here)**:
  1. **Live Android Bionic `linker64` execution (`Awai OS` Cuttlefish / Android 17 VM)**: `dlopen("libamu_a64_bionic.so", RTLD_NOW)` + `dlsym` invocation of `add1`/`mul2`/`sum6` and live PLT call into Bionic `libc.so` / `liblog.so` inside `awai-vm-android` on bare-metal KVM `gad`.
  2. **Native AArch64 `extern-*` & `cell-name-*` support in `seed/74-x86_64-aiueos-object.kotoba`**: extend `aarch64-aiueos-kernel-v1` to emit `R_AARCH64_CALL26` for `extern-*` calls and `GLOBAL OBJECT` symbols for `cell-name-*` cells (matching `x86_64-aiueos-kernel-v1`).
  3. **Selfhost Kotoba `ET_DYN` emitter integration**: port the `ET_DYN` emitter algorithm from `tools/elf64-et-dyn-emitter.mts` into canonical `.kotoba` under `seed/` with full Mac/Linux selfhost fixed-point (`F1 == F2`) and derived pin regeneration.
  4. **DT_INIT_ARRAY / DT_FINI_ARRAY / TLS (`PT_TLS`) / multi-`.o` linking**: add multi-object section merging, constructor arrays, and thread-local storage descriptors for full Android NDK / JNI shared-library workloads.
