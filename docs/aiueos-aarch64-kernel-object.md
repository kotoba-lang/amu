# AIUEOS AArch64 Kernel Object ABI (`aarch64-aiueos-kernel-v1`)

Track 1 (`KOTOBA-1047`, epic `KOTOBA-1045`). Extends the adopted Amu selfhost compiler
lineage (`seed/74-x86_64-aiueos-object.kotoba`, `seed/78-full-entry.kotoba`,
`seed/73-x86-linux-entry.kotoba`) with a native AArch64 ELF64 relocatable kernel object
emitter and SMP memory-barrier intrinsics, while preserving 100% byte identity of the
18-module adopted core (`seed/MANIFEST`) and all existing `x86_64-aiueos-kernel-v1`
fixtures.

## Command Interface

```text
AMU compile SOURCE.kotoba --target aarch64-aiueos-kernel-v1 [--artifact object] --output NEW.o [--fuel POSITIVE_BUDGET]
```

- `--artifact` is optional and defaults to `object`. Any other value (including
  `--artifact image`) is refused fail-closed with `E7100` (exit 2).
- `--fuel` is optional and defaults to `1000000` (positive integer in `1..9007199254740991`).
- Existing `--output` paths, unknown flags, invalid fuel, or unsupported targets are
  refused without writing output.
- On success, stdout reports:
  `{:ok true, :target :aarch64-aiueos-kernel-v1, :format :elf64-rel, :text-bytes N, :bytes M}`.

## ELF64 `ET_REL` / `EM_AARCH64` Layout

| Field | Value |
|---|---|
| `e_ident` | ELF64, little-endian, version 1, System V (`7f 45 4c 46 02 01 01 00 ...`) |
| `e_type` | `1` (`ET_REL`) |
| `e_machine` | `183` (`EM_AARCH64`) |
| `e_phnum` / `e_phoff` | `0` / `0` (no program headers) |
| `e_shoff` / `e_shnum` / `e_shstrndx` | `64` / `7` / `6` |

Sections (exact 7-section set, matching `x86_64-aiueos-kernel-v1`):

| Index | Name | Type | Flags | Alignment | Contents |
|---:|---|---|---|---|---|
| 0 | `""` | `SHT_NULL` (0) | `0` | 0 | Null header |
| 1 | `.text` | `SHT_PROGBITS` (1) | `SHF_ALLOC \| SHF_EXECINSTR` (6) | 16 | Export shims back-to-back, then compiled local functions |
| 2 | `.data` | `SHT_PROGBITS` (1) | `SHF_WRITE \| SHF_ALLOC` (3) | 8 | Private 80-byte context (`[8..15]` = initial fuel; rest zero) |
| 3 | `.rela.text` | `SHT_RELA` (4) | `SHF_INFO_LINK` (0x40) | 8 | 2 entries per export (`sh_link=4`, `sh_info=1`, `entsize=24`) |
| 4 | `.symtab` | `SHT_SYMTAB` (2) | `0` | 8 | Null, local `context`, then `1..8` global exports (`sh_link=5`, `sh_info=2`) |
| 5 | `.strtab` | `SHT_STRTAB` (3) | `0` | 1 | NUL-terminated export names and `context` |
| 6 | `.shstrtab` | `SHT_STRTAB` (3) | `0` | 1 | Section names (50 bytes) |

`.data` is always placed on an 8-byte file offset boundary (4 bytes of zero padding are
inserted between `.text` and `.data` when `.text` has an odd number of 4-byte
instructions; `.text`'s `sh_size` records the exact instruction byte count).

## Symbol Table & Relocations

- Symbol `0`: null symbol.
- Symbol `1`: `context` (`STB_LOCAL | STT_OBJECT` = `0x01`, `shndx = 2`, `value = 0`,
  `size = 80`). Keeping `context` local prevents collisions when linking multiple kernel
  objects into one kernel image.
- Symbols `2 .. cnt+1` (`1 <= cnt <= 8`): each public export in definition order
  (`STB_GLOBAL | STT_FUNC` = `0x12`, `shndx = 1`, `value = shim_offset`,
  `size = shim_bytes`). More than 8 exports or 0 exports are refused with `E7102`.

Each export shim emits two PC-relative AAELF64 relocations against symbol `1`
(`context`) with `r_addend = 0`:

| Relocation Type | Value | Instruction Patched | Semantics |
|---|---:|---|---|
| `R_AARCH64_ADR_PREL_PG_HI21` | `275` | `adrp x7, #0` (`0x90000007`) | `Page(S + A) - Page(P)` |
| `R_AARCH64_ADD_ABS_LO12_NC` | `277` | `add x7, x7, #0` (`0x910000E7`) | `(S + A) & 0xFFF` |

All internal branches (`B`, `BL`, `CBZ`, `CBNZ`) are resolved in-compile. No undefined
external symbols are emitted on this route.

## AAPCS64 Calling Convention & Export Shims

- External callers invoke exported symbols using standard AAPCS64: integer/pointer
  arguments `0..7` in `x0..x7`, 64-bit return value in `x0`, 16-byte stack alignment.
- Generated code uses only caller-saved/scratch registers (`x0..x17`), `x29`, `x30`,
  and `sp` (plus `d0..d1`/`s0..s1` with saved/restored `FPCR`/`FPSR` for private float
  helpers); callee-saved registers `x19..x28` are never modified.
- Internal Kotoba functions receive parameters `0..4` in `x0..x4`, parameters `5..7` at
  `[x29 + 16 + 8*(j - 5)]`, and the private `context` pointer in `x7`.

### Short Shim (`0..5` parameters, 48 bytes)

```asm
stp  x29, x30, [sp, #-16]!        ; 0xA9BF7BFD
mov  x29, sp                      ; 0x910003FD
adrp x7, context                  ; 0x90000007  (+ R_AARCH64_ADR_PREL_PG_HI21 @ +8)
add  x7, x7, :lo12:context        ; 0x910000E7  (+ R_AARCH64_ADD_ABS_LO12_NC  @ +12)
movz/movk x16, #fuel              ; 4 words (64-bit fuel immediate)
str  x16, [x7, #8]                ; 0xF90004F0  (replenish per-call fuel)
bl   entry                        ; patched in-compile
ldp  x29, x30, [sp], #16          ; 0xA8C17BFD
ret                               ; 0xD65F03C0
```

### Long Shim (`6..8` parameters, `60`/`64`/`68` bytes)

Allocates a 16-byte-aligned frame `F = 16 + align16(8*(n - 5))`, saves `x29`/`x30` at
`[sp, #(F-16)]`, spills `x5..x(n-1)` to `[sp, #8*(j-5)]` **before** `adrp x7, context`
overwrites `x7` (preserving argument 7), replenishes `[x7, #8]`, calls `entry`, restores
`x29`/`x30` and `sp`, and returns.

## Bounded Window Operations (`u8` / `u16` / `u32` / `u64` + `kernel-subregion`)

Supported across three length tiers:

- 512-byte tier: `kernel-load-u{8,16,32,64}`, `kernel-store-u{8,16,32,64}`
- 4 KiB tier: `kernel-load-u{8,16,32,64}-4k`, `kernel-store-u{8,16,32,64}-4k`
- 16 KiB tier: `kernel-load-u{8,16,32,64}-16k`, `kernel-store-u{8,16,32,64}-16k`
- Subregion narrowing: `kernel-subregion [base length offset sublen]`

### Compile-Time Admission

Every window access obeys the rooted-base and paired-length rules (`E7106` otherwise):

- The base must originate from an unmodified export parameter paired with its adjacent
  length parameter, a private helper parameter similarly rooted at every call site, or a
  validated `kernel-subregion` result.
- Direct calls to exported functions from inside the object are refused (`E7106`).
- A literal region length above the intrinsic's tier maximum is refused (`E7108`).

### Runtime Guard Sequence (`brk #0` Before Touching Memory)

Every guard is unsigned and branches directly to `brk #0` (`0xD4200000`) before the
memory access executes (`x9 = base`, `x10 = length`, `x11 = index`, `x12 = value` for
stores, `x13 = scratch`):

1. `cmp x10, #bound` ; `b.hi trap` (`length <= bound`)
2. `cbz x9, trap` (`base != 0`)
3. `cmp x11, x10` ; `b.hs trap` (`index < length`)
4. For `width > 1` (`u16`, `u32`, `u64`):
   - `sub x13, x10, x11` ; `cmp x13, #width` ; `b.lo trap` (`length - index >= width`, no wrap)
   - `tst x11, #(width - 1)` ; `b.ne trap` (natural alignment check)
5. Memory access at `[x9, x11]`:
   - Loads (zero-extended into `x9`): `ldrb w9` (`0x386B6929`), `ldrh w9` (`0x786B6929`),
     `ldr w9` (`0xB86B6929`), `ldr x9` (`0xF86B6929`)
   - Stores (returning original `x12`): `strb w12` (`0x382B692C`), `strh w12` (`0x782B692C`),
     `str w12` (`0xB82B692C`), `str x12` (`0xF82B692C`)
6. `b +2` (skips trap) ; `trap: brk #0` (`0xD4200000`)

## SMP Memory-Barrier Intrinsics

### AArch64 (`aarch64-aiueos-kernel-v1`)

| Intrinsic | Signature | Emitted Machine Code | Semantics |
|---|---|---|---|
| `kernel-dmb-ish` | `[] :i64` | `dmb ish` (`0xD5033BBF`); `mov x9, #0` (`0xD2800009`) | Inner Shareable full data memory barrier; returns `0` |
| `kernel-dsb-sy` | `[] :i64` | `dsb sy` (`0xD5033F9F`); `mov x9, #0` (`0xD2800009`) | Full-system data synchronization barrier; returns `0` |
| `kernel-isb` | `[] :i64` | `isb` (`0xD5033FDF`); `mov x9, #0` (`0xD2800009`) | Instruction synchronization barrier; returns `0` |

### x86_64 (`x86_64-aiueos-kernel-v1`)

- `kernel-mfence [] :i64` emits `mfence; xor eax, eax` (`0f ae f0 31 c0`), returning `0`.
- Appended strictly as an opt-in stub block when the source calls `(kernel-mfence`,
  leaving all other `x86_64-aiueos-kernel-v1` objects byte-identical (including pinned
  `one-export`, 512B/4KiB/16KiB window, outport, and `kernel-fence-*` objects).

## Negative Refusal Matrix

Verified fail-closed (non-zero exit, diagnostic code emitted, no output object written):

| Control | Expected Code | Exit |
|---|---|---:|
| >8 exports (9 exports) | `E7102` | 1 |
| 0 exports | `E7102` | 1 |
| Private function with 6 parameters | `E7102` | 1 |
| Export with 9 parameters | `E2108` | 1 |
| Unrooted base (`(+ b 1)`, `(+ b 8)`) | `E7106` | 1 |
| Free/mismatched window length (`16`) | `E7106` | 1 |
| Internal call to exported function | `E7106` | 1 |
| Literal subregion length above tier maximum (`1024 > 512`) | `E7108` | 1 |
| Invalid window width (`kernel-load-u128`) | `E2101` | 1 |
| Barrier called with argument (`(kernel-dmb-ish 1)`) | `E2103` | 1 |
| Unsupported `--artifact image` | `E7100` | 2 |
| Invalid `--fuel 0` | `E7100` | 2 |
| Existing output overwrite | `E7100` | 2 |
| Unsupported flag (`--bogus`) | `E1` | 2 |
| Unsupported target (`aarch64-aiueos-kernel-v99`) | `E2` | 1 |

## Verification Scope & Boundary

- **Verified here**: native Amu selfhost fixed-point compilation (`F1 == F2`), independent
  ELF64 `EM_AARCH64` parsing (`scripts/seed/check-aiueos-aarch64-object.py`), AArch64
  instruction decoding (`DMB ISH`, `DSB SY`, `ISB`, `BRK #0`, load/store widths, guard
  branch targets, AAPCS64 shims, `R_AARCH64_*` relocations), `llvm-objdump -dr`
  disassembly inspection, all 16 negative refusal controls, and byte-identity regression
  checks across existing `x86_64-aiueos-kernel-v1` gates (`check-aiueos-object-exports`,
  `check-aiueos-object-windows`, `check-aiueos-object-windows16`,
  `check-aiueos-object-windows4k`, `check-aiueos-object-fence`,
  `check-aiueos-kernel-tier-maximum`).
- **Not claimed here**: linking into an AArch64 EL1 kernel image or executing emitted
  objects under QEMU/KVM or physical ARM64 EL1 hardware. That runtime/boot qualification
  is tracked separately in the AIUEOS kernel integration tracks under `KOTOBA-1045`.

## Measured Verification Outputs (Mac arm64 Selfhost Fixed Point)

- Full unity (`seed/FULL-MANIFEST`, 61 modules): `4,154,301` bytes, SHA-256 `9e7703590e949a40f7c700db287fbd57c06f0845d9885ab40771ff4b73c45059`
- Mac arm64 fixed-point container (`F1 == F2`): SHA-256 `60049921b177b7bbbae1b691065b2df36f2afd1bc373c344ee54865910ad1752`
- Signed Mac arm64 compiler (`seed/bootstrap/aarch64-macos/amu-full-root.macho`): SHA-256 `0e449e317fa5b16c88755ba792476999f08622d05e6c7da6d3795b9cd7ad20aa`
- Cross-built AArch64 Linux static root (`seed/bootstrap/aarch64-linux-static-root.elf`): SHA-256 `31d02e13d697aaa0aa7e4ea84762f5147fbcd520bf2ec9421d40211fef26cad9`
- `python3 scripts/seed/check-aiueos-aarch64-object.py`: `PASS_AIUEOS_AARCH64_OBJECT`
  - Single export: 901 bytes (`128` `.text` bytes), SHA-256 `d710bd0170d39382cce70b3ebd795c1cb54beee248f5a15e25b010842aa84181`
  - Two exports: 1,095 bytes, 4 relocations, SHA-256 `fddf1ea67c1f8cf84bf1a1e570cc6f32add050e7e2b1d3db1e318782432b00a3`
  - Eight exports: 16 relocations, SHA-256 `761e4b16dd15e03ef22e99a21f917743b076c4adaf1e65f583297bc9cd8f5c75`
  - 6-param / 8-param shims: 60 bytes / 68 bytes
  - Bounded 512B windows (8 ops): SHA-256 `269c2f25710a3e08521dc53616f4bec10f231e1b370ba368e7256aed0017b36e`
  - 4KiB / 16KiB windows + subregion (5 windows, 1 subregion): SHA-256 `62009b9a2677ff6859d57bac5c5be95a8cd2d272ddeae9f6961dc11f396764cb`
  - Barriers (`DMB ISH`, `DSB SY`, `ISB` + driver order): SHA-256 `14c1de7fcc189ee8feb7aa90a28db414516d66c861fa06063f3e8061e15498fd`
  - `x86_64` `kernel-mfence`: SHA-256 `9a2148f8df5214544b9d091a53aa952b014049c5443d1eb20386dcde445f1163`
  - `x86_64` single-export byte identity preserved: `4d68de1d09d2404b9df5bfabed223ae8b084962e26acee44f73a519e78122af7`
  - All 16 negative refusal controls passed
- Adopted core fixed-point (`check-macos-core-adoption.cljc`): `PASS_MAC_CORE_ADOPTION_FIXED_POINT` (`8bba3887176b0e2b7132c919dc056b114119c27fef97adae92d54fcb657eb26d`)
- Table headroom (`check-token-headroom-native.cljc`): `PASS_NATIVE_TABLE_HEADROOM` (`kir-execution-compiler`: TOK 217,476 / NODE 126,827 / FN 503; `definition-graph-whole-producer`: TOK 217,938 / NODE 127,202 / FN 505)
- Derived & CDCI pins (`repin-all-pins.cljc --check`, `check-public-macos-product.cljc`): `DESCRIPTORS_CURRENT`, `PASS_ALL_PINS_CURRENT`, `PASS_PUBLIC_MACOS_PRODUCT`

