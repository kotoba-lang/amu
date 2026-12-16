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

## Wave 5B Extensions: `PT_TLS`, Symbol Versioning, DWARF v4 & `.eh_frame`

### 1. Thread-Local Storage (`PT_TLS`, `.tdata`, `.tbss`)
- When input `ET_REL` contains `SHF_TLS` sections (`.tdata` / `.tbss`) or `options.tls` is supplied, `emitElf64EtDyn` emits a non-executable `PT_TLS` (`0x7`, `PF_R`) program header (`phnum = 8`) with `.tdata` placed inside `PT_LOAD` #2 (`PF_R | PF_W`) after `.data` and `.tbss` accounted for in `p_memsz >= p_filesz`.
- Enforced fail-closed invariants (`EELF_INVALID_TLS` / `EELF_WX_VIOLATION`):
  - `p_memsz >= p_filesz`
  - Power-of-two `p_align >= 1` and `p_offset % p_align === p_vaddr % p_align`
  - `STT_TLS` dynamic symbols record exact offsets relative to the TLS template start
  - Initial-Exec TLS relocations:
    - `EM_X86_64`: `R_X86_64_GOTTPOFF` (`22`) -> RELRO `.got` slot + dynamic `R_X86_64_TPOFF64` (`18`) in `.rela.dyn`
    - `EM_AARCH64`: `R_AARCH64_TLSIE_ADR_GOTTPREL_PAGE21` (`541`) / `R_AARCH64_TLSIE_LD64_GOTTPREL_LO12_NC` (`542`) -> RELRO `.got` slot + dynamic `R_AARCH64_TLS_TPREL` (`1030`) in `.rela.dyn`

### 2. ELF Symbol Versioning & Multi-Module `.so` Resolution
- Optional `symbolVersioning` emits `.gnu.version` (`SHT_GNU_VERSYM` / `DT_VERSYM`), `.gnu.version_d` (`SHT_GNU_VERDEF` / `DT_VERDEF` / `DT_VERDEFNUM`), and `.gnu.version_r` (`SHT_GNU_VERNEED` / `DT_VERNEED` / `DT_VERNEEDNUM`) inside `PT_LOAD` #0 (`PF_R`), with `VER_FLG_BASE` on index `1` (`DT_SONAME`) and versioned export/import bindings verified against `sysvHash` (`EELF_INVALID_VERSIONING`).
- `resolveMultiModuleEtDynGraph` verifies multi-`.so` dependency graphs fail-closed across `DT_NEEDED`, `.dynsym`, `.gnu.version_d`, and `.gnu.version_r`, refusing version mismatches and unresolved internal imports.

### 3. DWARF v4 (`.debug_info` / `.debug_abbrev`) & `.eh_frame` Unwind Frames
- `emitEhFrame: true` emits a PIC `.eh_frame` section in `PT_LOAD` #0 (`PF_R`) with CIE (`version=1`, augmentation `"zR"`, `DW_EH_PE_pcrel | DW_EH_PE_sdata4` = `0x1b`, zero relocations), per-function FDEs covering every exported `STT_FUNC`, and a 4-byte zero terminator.
- `emitDwarf` emits DWARF v4 non-alloc `.debug_abbrev` and `.debug_info` sections (`DW_TAG_compile_unit`, `DW_TAG_subprogram`, `DW_TAG_variable`) for both `ET_DYN` and `ET_REL` (`attachDwarfAndEhFrameToEtRel`), independently verified with macOS `/usr/bin/objdump --dwarf=frames`, `/usr/bin/dwarfdump --verify` (`No errors`), and Linux GNU `readelf -W -S -l -V -d -r -wi -wf`.

## Live Android 17 Bionic `/system/bin/linker64` Execution Receipt (`gad` Cuttlefish)

- Verifier: `tools/verify-bionic-linker64-live.mts` (`--mode live-gad-cuttlefish`, offline CI mode `--mode dry-run`)
- Sealed receipt: `docs/qualification/bionic-linker64-live-20261215.json` (`2026-12-15T05:37:14.566Z`)
- Device identity guard (fail-closed): `gad` Cuttlefish serial `127.0.0.1:6520`, `ro.product.device = vsoc_x86_64_only`, `ro.build.version.release = 17`
- Native compiler: `seed/bootstrap/aarch64-macos/amu-full-root.macho` (`sha256: febbf19f438ebde5800ef5e30ce0b4f6e5563fe1cd5c12f2525043990fc856b2`), target `x86_64-aiueos-kernel-v1`
- Artifacts:
  - Input `ET_REL`: `2,534` bytes (`sha256: 2ebac6a9524324b333ada744192bcbb2bd316338f44956e49c454b8716f1f78c`)
  - Emitted `libamu_x64_bionic.so` (with `PT_TLS`, `AMU_BIONIC_1.0` versioning, `.eh_frame`, DWARF v4, `R_X86_64_JUMP_SLOT` to `libc.so` `llabs`): `14,168` bytes (`sha256: 252f952b2da0a45e8a04b523f1fee0092161b40b41093ea07f328661348b3e5a`)
  - Android NDK 27 host probe (`x86_64-linux-android35-clang -ldl`): `8,600` bytes (`sha256: fcb7c2d41ddbded1734bd664a6bacf2231685cfb819a27ad9966d03a933e7216`)
- Live `/system/bin/linker64` execution assertions (ALL PASS):
  - `dlopen(".../libamu_x64_bionic.so", RTLD_NOW | RTLD_LOCAL)` succeeded with `dlerror() == null`
  - `add1(41) == 42`, `mul2(6, 7) == 42`, `sum6(1, 2, 3, 4, 5, 6) == 21`
  - Stateful writable `.data` outside `PT_GNU_RELRO`: `bump_ticks(10) == 10`, `bump_ticks(32) == 42`, `*amu_ticks == 42`
  - Live PLT/GOT call into Android 17 Bionic `libc.so` `llabs`: `bionic_abs(-1337) == 1337`
  - `/proc/self/maps` confirmed 4 segments (`r--p`, `r-xp`, RELRO `r--p`, `rw-p`), `rwxViolations = 0`, `linker64Mapped = true`
  - `dlclose(handle) == 0`, GNU `readelf -W -S -l -V -d -r -wi -wf` verified on `gad`, `/data/local/tmp/amu-bionic-verify` cleaned up and confirmed removed.

## Wave 6 Extensions: Multi-Module `DT_NEEDED` + `DT_VERNEED` + General-Dynamic `PT_TLS` (`__tls_get_addr`) Live Execution

- **General-Dynamic TLS (`R_X86_64_DTPMOD64` / `R_X86_64_DTPOFF64`)**:
  - `options.tls.gdI64Accessors` emits 16-byte `tls_index` pairs in RELRO `.got` (`R_X86_64_DTPMOD64` = `16`, `R_X86_64_DTPOFF64` = `17`), links `__tls_get_addr` via `.plt` / `.got.plt` (`R_X86_64_JUMP_SLOT` from `libc.so`), and synthesizes PIC 24-byte `x86_64` getter/adder stubs (`<name>_get`, `<name>_add`) covered by `.dynsym`, `DT_VERDEF`, `.eh_frame`, and DWARF v4.
  - `verifyElf64EtDyn` validates `R_X86_64_DTPMOD64`/`R_X86_64_DTPOFF64` (and `R_AARCH64_TLS_DTPMOD`/`R_AARCH64_TLS_DTPREL`) against writable segments and `STT_TLS` + `PT_TLS` invariants (`EELF_INVALID_TLS`), and verifies every `.gnu.version_r` dependency library appears in `DT_NEEDED` (`EELF_INVALID_VERSIONING`).
- **Sealed Multi-Module Live Receipt**: `docs/qualification/bionic-linker64-multimod-20261216.json` (`2026-12-16T01:12:00.501Z`, `hardwareValidationSignoff: 0`)
  - Device identity guard (fail-closed): `gad` Cuttlefish serial `127.0.0.1:6520`, `ro.product.device = vsoc_x86_64_only`, `ro.build.version.release = 17`
  - Native compiler: `seed/bootstrap/aarch64-macos/amu-full-root.macho` (`sha256: fbf858b061529465c8e2b512ebef2ebf2fbf01fd2aae174102070b4ac13e88d0`), target `x86_64-aiueos-kernel-v1`
  - Emitted DSOs:
    - `libamu_math.so` (`14,208` bytes, `sha256: 9f03e2d3698e918c1c00c5e8757b042dcc66bec8b6fb834f4818a3d7cc7e1f5d`, `DT_NEEDED: ["libc.so"]`, `DT_VERDEF: AMU_MATH_1.0`, `PT_TLS` `amu_tls_acc` initialized to `100` + `amu_tls_acc_get` / `amu_tls_acc_add` via `__tls_get_addr`, `wxViolations: 0`, `textRelocations: 0`)
    - `libamu_app.so` (`14,088` bytes, `sha256: 32e6267989bbf078443c6a9027268981e04530361de9daf77748186bab702a45`, `DT_NEEDED: ["libamu_math.so", "libc.so"]`, `DT_VERDEF: AMU_APP_1.0`, `DT_VERNEED: libamu_math.so@AMU_MATH_1.0`, `libc.so` `llabs` via `R_X86_64_JUMP_SLOT`, `wxViolations: 0`, `textRelocations: 0`)
    - Android NDK 27 host multi-thread probe (`x86_64-linux-android35-clang -ldl`): `12,128` bytes (`sha256: 875464e2315fd9661c74a746b124dc310ab3597a4b55437565fee6a193be7b1e`)
  - Live `/system/bin/linker64` execution assertions (`LD_LIBRARY_PATH=/data/local/tmp/amu-bionic-multimod`, ALL PASS):
    - `dlopen("libamu_app.so", RTLD_NOW | RTLD_LOCAL)` succeeded (`dlerror == null`), recursively loading `libamu_math.so`, checking `DT_VERNEED` `AMU_MATH_1.0`, and resolving `libc.so` `llabs` + `__tls_get_addr`
    - Cross-DSO call & shared cell: `app_compute(13, 3) == 42`, `app_abs_diff(100, 1437) == 1337`, `app_bump_shared(17) == 17`, `app_bump_shared(25) == 42`
    - Live multi-thread `PT_TLS` isolation (`pthread_create` + `pthread_join`): main `100 -> 107 -> 112`, thread A `100 -> 1100 -> 1123`, thread B `100 -> 50 -> 42`, main after join `== 112`
    - `/proc/self/maps` confirmed 4 W^X segments (`r--p`, `r-xp`, RELRO `r--p`, `rw-p`) for BOTH `libamu_app.so` and `libamu_math.so` (`rwxViolations = 0`, `linker64Mapped = true`)
    - Live fail-closed negative controls on Cuttlefish `linker64`: `libamu_app_badver.so` (`AMU_MATH_9.9`) and `libamu_app_missingdep.so` (`libamu_nonexistent_dep.so`) both refused `dlopen` with non-empty `dlerror()`
    - GNU `readelf -W -S -l -V -d -r -wi -wf` verified on `gad` for both DSOs; `/data/local/tmp/amu-bionic-multimod` cleaned up and confirmed absent.

## Verification Boundary & Remaining `ET_DYN` Runtime Loader Tasks

- **Verified here**: host-side ELF64 `ET_DYN` emission from real native Amu `ET_REL` objects (both `EM_AARCH64` and `EM_X86_64`), `PT_TLS` (Initial-Exec and General-Dynamic `__tls_get_addr`), ELF symbol versioning + multi-module `.so` resolution, DWARF v4 + `.eh_frame`, independent fail-closed TypeScript verification (20/20 `elf64-et-dyn-emitter` tests + 4/4 `verify-bionic-linker64-live` tests), external `llvm-objdump` / `dwarfdump --verify` / Linux GNU `readelf -W` inspection, and **live Android 17 Bionic `/system/bin/linker64` single- and multi-module `x86_64` execution on `gad` Cuttlefish** (`docs/qualification/bionic-linker64-live-20261215.json`, `docs/qualification/bionic-linker64-multimod-20261216.json`, `hardwareValidationSignoff: 0`).
- **Remaining follow-up tasks (not claimed here; `native-product.json` and ADR-0410 M104 historical observations remain strictly uninflated)**:
  1. **Live AArch64 Android Bionic `linker64` execution**: run equivalent `dlopen`/`dlsym` probe on an ARM64 Android 17 `Awai OS` Cuttlefish guest (once ARM64 KVM guest target is scheduled alongside `x86_64`).
  2. **Native AArch64 `extern-*` & `cell-name-*` support in `seed/74-x86_64-aiueos-object.kotoba`**: extend `aarch64-aiueos-kernel-v1` to emit `R_AARCH64_CALL26` for `extern-*` calls and `GLOBAL OBJECT` symbols for `cell-name-*` cells (matching `x86_64-aiueos-kernel-v1`).
  3. **Selfhost Kotoba `ET_DYN` emitter integration**: port the `ET_DYN` emitter algorithm from `tools/elf64-et-dyn-emitter.mts` into canonical `.kotoba` under `seed/` with full Mac/Linux selfhost fixed-point (`F1 == F2`) and derived pin regeneration.
  4. **`DT_INIT_ARRAY` / `DT_FINI_ARRAY` & multi-`.o` object merging**: add constructor/destructor arrays and multi-object static section merging into a single `.so` for full Android NDK / JNI shared-library workloads.
