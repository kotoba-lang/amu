# ADR-0433: native PE32+ EFI application on x86_64-aiueos-uefi-v1 (KOTOBA-1045, part B)

- Status: **accepted** (2026-12-29).
- Date: 2026-12-29
- Tracking: KOTOBA-1045 / KOTOBA-1088, gap node `amu-x86-uefi-pe32-application` (part B of three). Part C remains open.
- Follows: ADR 0291 (two-arity `efi-main`), ADR 0299 / 0318 / 0334 (the nbb route's UEFI intrinsics, scratch/alloc regions, and literal forms), ADR 0400 (the literal output-port allowlist, unchanged), ADR 0427 (part A).

## Context

Part A (`amu#1976`, ADR 0427) added `--target x86_64-aiueos-uefi-v1` with `kernel-system-table`, `kernel-load-ptr`, and `kernel-uefi-call2/4/6`. Compiling the Kotoba UEFI loader modules still requires:

- `kernel-jump-to` (tail transfer to an entry pointer with `efi-main`'s argument),
- `kernel-scratch-region` (16 KiB writable scratch buffer in `.data`),
- `kernel-uefi-alloc-region` (Microsoft x64 `BootServices->AllocatePages` wrapper returning an owned RW region of `pages * 4096` bytes, or `0` on non-zero `EFI_STATUS`),
- `ucs2`, `guid`, `bytes-literal`, and `bytes-literal-length` (compile-time read-only pool entries and length constant),
- `kernel-function-address` (compile-time function pointer for same-module `defn`/`defn-` targets).

At the same time, `origin/main` (`bf3a44ef3`) had only ~125–187 `NODE` entries of headroom on `--format host-entry` under `MM-NODE-CAP = 851968`, and open non-draft PR `#2050` was raising `MM-NODE-CAP`. Under owner rule 32, this PR does **not** raise any static table capacity; instead, `seed/74-x86_64-aiueos-object.kotoba` was compacted to fit both part B and headroom cleanly while staying byte-identical on every non-UEFI route.

## What changed

All compiler changes live in `seed/74-x86_64-aiueos-object.kotoba` (zero edits to `seed/MANIFEST`, `seed/MEMORY-MAP`, `seed/00-ns-static.kotoba`, or ADR 0400):

- **PE32+ `.data` scratch region**: `xo-efi` unconditionally allocates `dsize = 96 + 16384 = 16480` bytes (`SizeOfRawData = 16896`). `kernel-scratch-region` (id 62) emits `leaq 0x60(%r9), %rax` with region tag `XK-UEFI-RW + 16384`.
- **`kernel-uefi-alloc-region` (id 63)**: calls `*(bs + off)` on Microsoft x64 with `type` in `rcx`, `memory-type` in `rdx`, literal `pages` (`1..2^40`) in `r8`, and `&out` (`rsp + 0x20`) in `r9`, initializing `out` from `hint` before the call. On non-zero `EFI_STATUS`, `cmovneq` zeroes the returned address. Its tracked region is `XK-UEFI-RW + pages * 4096`.
- **`kernel-jump-to` (id 61)**: null-guards the target (`testq %rax, %rax; jne +2; ud2`), restores `%r9` from `-0x8(%rbp)`, tears down the frame (`leave`), and tail-jumps (`jmpq *%rax`) so control never returns to the caller.
- **Compile-time literal pool (`ucs2` id 64, `guid` id 65, `bytes-literal` id 66, `bytes-literal-length` id 67)**:
  - `xk-uefi-prep` validates literal-only inputs, UTF-8 validity (invalid UTF-8 refused with lexer `E1007`), GUID 8-4-4-4-12 hex format, and even-length hex bytes (`E7109` on failure).
  - `xo-kpool` appends NUL-terminated UTF-16LE (including surrogate pairs for code points `>= U+10000`), mixed-endian 16-byte GUIDs, and raw hex bytes as read-only (`XK-UEFI-RO + XK-UEFI-RW + len`) regions; stores through them or any derived subregion/helper fail with `E7106`.
  - `bytes-literal-length` folds to an `OP-CONST` byte count at compile time.
- **`kernel-function-address` (id 68)**: `xo-kfa-walk` runs after `nm-run` and before `ck-run-h`, honoring lexical shadowing (`defn`/`defn-`, `fn`, `let`, `loop`, `dotimes`, `doseq`, `when-let`, `if-let`, `when-some`, `if-some`), rewriting only unshadowed same-module `defn`/`defn-` references to `OP-FADDR` and refusing non-symbols, locals, `def`s, stubs, missing names, and wrong arities with `E7109`.
- **`efi-main` parameter guard**: during `xk-check`, `efi-main` is temporarily marked `FF-EXPORT = 2` so its `[image-handle system-table]` parameters are not treated as memory regions.
- **Node compaction of `seed/74-x86_64-aiueos-object.kotoba`**: reduced from 35,855 raw nodes (`origin/main`) to 33,451 raw nodes (`-2,404` nodes vs `origin/main`; `host-entry` headroom >= 194 dummy functions / ~2,134 raw nodes at `MM-NODE-CAP = 851968`) via structural helpers (`xo-e?`, `xo-ok?`, `xo-fn`, `xo-sn`, `xo-on`, `xo-b2`, `xo-b3`, `xo-nz`, `xo-va`, `xo-pe-sh`, `xo-arg-flag?`, `xo-clash-all?`, `xk-has-any`, `xo-kfa-sym`, `xo-kfa-sh?`), `xk-check-at` / `xk-region` / `xk-lib-tier` / `xo-et-dyn` / `xo-build-m` / `ao-build` factoring, and `iv-hex` on constant x86_64/AArch64 instruction runs.
- **ADR 0400 unchanged**: `examples/aiueos-uefi-literals.kotoba` and `examples/aiueos-uefi-scratch.kotoba` (ports `0xe9`/`0xf4`) stay refused with `E7107`. `examples/aiueos-uefi-scratch-firmware.kotoba` reports through ConOut and shuts down through `RuntimeServices->ResetSystem`.

## Byte-for-byte non-UEFI equivalence proof

Compared `orig-root.macho` (`bf3a44ef3`, SHA-256 `9e0f0545a4cc403d7412fff635afa3166e78210d32f5d082d98db8aabbed5846`) against the compacted part B Mac root across all 11 non-UEFI routes:

| artifact | bytes | SHA-256 (prefix, identical on `orig` and `compact`) |
|---|---|---|
| `x86_64-aiueos-kernel-v1` `--artifact object` (all tiers/atomics/fences/SIMD/MSR/CR/IDT/GDT/ports/externs/f64/cells/arrays/MMIO/records) | 23520 | `875c9d359bee1322` |
| `x86_64-aiueos-kernel-v1` `--artifact pvh-entry` | 2216 | `f4a0f19c54718e80` |
| `x86_64-aiueos-kernel-v1` `--artifact shared` (plain) | 13456 | `385882249c9ed066` |
| `x86_64-aiueos-kernel-v1` `--artifact shared --dwarf` | 14256 | `1f7ad4d37819336f` |
| `x86_64-aiueos-kernel-v1` `--artifact shared` (`--soname`/`--needed`/`--system-needed`/TLS/`--dwarf`) | 14960 | `d7e51dffcd46ead7` |
| `x86_64-aiueos-kernel-v1` `--artifact image` | 110872 | `8991579c57a632d2` |
| `x86_64-windows` `--artifact dll` | 4096 | `e639de0ca03e2afb` |
| `aarch64-aiueos-kernel-v1` `--artifact object` | 3170 | `c30d2451e16c1f9b` |
| `aarch64-aiueos-kernel-v1` `--artifact shared` | 13656 | `4af2ce2f92e6ea50` |
| `aarch64-aiueos-kernel-v1` `--artifact shared --dwarf` | 13936 | `bfd141a1d31a7ffd` |
| `arm64-ios` `--artifact dylib` | 32800 | `5829ba04047a9f6e` |

## Acceptance (`gad`, QEMU 8.2.2, OVMF 2024.02, KVM)

`examples/aiueos-uefi-scratch-firmware.kotoba` compiled with `--target x86_64-aiueos-uefi-v1` (34,304 B, `.data` `VirtualSize = 16480`, `SizeOfRawData = 16896`) booted as `EFI/BOOT/BOOTX64.EFI` on `gad`:

- Serial output after `BdsDxe: starting Boot0001`: `AIUEOS\r\nUGLWOZRAPMFDHJ\r\n`
- QEMU exit status: `0` (via `kernel-jump-to (kernel-function-address finish) system-table` calling `ResetSystem(EfiResetShutdown)`)

## Tests & mutants

`scripts/seed/amu-uefi-application.test.mts` ("supports kernel-jump-to, scratch/alloc regions, ucs2/guid/bytes-literal, and kernel-function-address on x86_64-aiueos-uefi-v1 (ADR 0433, KOTOBA-1045 part B)"):

- Compiles `sf.efi`, port-stripped `lit-np.efi` and `scr-np.efi`, 4-byte UTF-8 surrogate pair `emoji.efi`, and `mix-tag.efi`.
- Verifies `.data` sizes, UTF-16LE NUL-terminated pool bytes, mixed-endian GUID bytes, raw hex bytes, and independent `LF-POOL` entries for identical literals.
- Verifies disassembly for `kernel-scratch-region`, `kernel-uefi-alloc-region` (including hint store into `0x20(%rsp)` and `cmovneq` zeroing), and `kernel-jump-to` tail jump.
- Verifies 24 negative controls (`E7109`/`E7106`, no file written), including `kfa-when-let`, plus `E7107` on unmodified `aiueos-uefi-{literals,scratch}.kotoba`.
- Boots `sf.efi` on `gad` OVMF KVM when `gad` is reachable.

Six mutants were built and run against the static checks and `gad` OVMF KVM boot; all six were killed:

| mutant | static checks failed | boot on `gad` OVMF | result |
|---|---|---|---|
| `M1_guid_be` | `guid` | `rc=0`, `AIUEOS\r\nULWZRAMFDHJ` (G/O/P dropped) | killed |
| `M2_scratch_mov` | `scratch_lea` | timeout (`#UD` after `UGLWOZ`) | killed |
| `M3_alloc_cmove` | `alloc_cmovne` | timeout (`#UD` after `UGLWOZRAPM`) | killed |
| `M4_alloc_nohint` | hint-store regex (tightened post-run; verified statically) | `rc=0`, `AIUEOS\r\nUGLWOZRAPMFDJ` (`H` dropped) | killed |
| `M5_jump_call` | `jump_tail` | `rc=0`, `AIUEOS\r\nUGLWOZRAPMFDHJ` (never returns) | killed |
| `M6_ucs2_ascii` | `ucs2` | `rc=0`, garbled UTF-16 output | killed |

## Safety bar (2026-12-29)

- Repin: fast-forwarded `origin/main` `cac604cad` (`amu#2050`, `v0.1.0-preview.5`, zero file overlap), then merged `origin/main` `ed253c46a` (`amu#2033`, `KOTOBA-1078`, zero conflicts in `seed/74` or tests; derived pins regenerated); `repin-all-pins.cljc` reached `PASS_ALL_PINS_FIXED_POINT` after 1 round, `repin-all-pins.cljc --check` passed `PASS_ALL_PINS_CURRENT`, `PASS_SEED_MANIFESTS 6 lists`, `PASS_ORDINARY_MACOS_CLI 191 native observations`, `PASS_PUBLIC_MACOS_PRODUCT`. No static capacity raised in this PR; rule 32 not invoked.
- The 6 Mac safety checks passed (`boundaries`, `cross-module`, `determinism`, `omitted`, `vector-bounds`, `vector-write-bounds`).
- Table headroom (`check-token-headroom-native.cljc`, Mac root):
  - `aarch64-linux`: `kir-execution-compiler` `TOK 74181`, `NODE 73439`, `FN 1804`; `definition-graph-whole-producer` `TOK 74643`, `NODE 73896`, `FN 1806`.
  - `x86_64-linux`: `kir-execution-compiler` `TOK 74003`, `NODE 73262`, `FN 1804`; `definition-graph-whole-producer` `TOK 74465`, `NODE 73720`, `FN 1806`.
  - Pre-merge `host-entry` headroom at `MM-NODE-CAP = 851968`: `>= 194` dummy functions (`~2,134` raw nodes).
- `F1=F2=F3` (post-`ed253c46a` merge):
  - Mac `aarch64-macos`: container `bf6a034afcbd5dcc`, unsigned `f7f891115c6b8998`, signed `cd8b77cd4c7d7b4d` (63 modules, unity `8c866c486ebe94b4`, 5,072,229 B).
  - `gad` `x86_64-linux`: three equal generations `5c9d2c2c5cb3e5f6` (7,589,992 B), matching checked-in `bin/amu-linux-x86_64`.
  - `aarch64-linux-static-root.elf`: `5cc7407155aaf861` (5,137,576 B).
- Live receipts resealed on `gad` `5c9d2c2c5cb3e5f6`:
  - `amu-s3`: `PASS_ET_DYN_MULTIMOD_TLS_LIVE ec20d5b50e2db9c1 [1000000, 2000000, 3000000]`
  - `amu-s5`: `PASS_DWARF_UNWIND_DEFCID_CACHE produce` and `consume` on `5c9d2c2c5cb3e5f6`
- Receipt: `docs/qualification/kotoba1045-uefi-part-b-f1-f2-f3-fixedpoint-20261229.json`.
- `evidence.py check`: passed (`19568 files, 127.3 MB` pre-merge; re-verified after `ed253c46a` merge).
- Node test suites: wave1, wave6, wasm32-{float,matrix,retry-reuse,wasi} `93/93` passed; Part B (`scripts/seed/amu-uefi-application.test.mts`) `1/1` passed; wave7 Deliverables 4, 5 (`s3`), and 6 (`s5`) `5/5` passed (`amu#2033` resolved the earlier `199` vs `211` Lean theorem failure; two unrelated pre-existing failures on `origin/main` remain untouched: `cache-store` absent from `seed/macos-cli.kotoba` and `<wr>` codegen change from `#2050`).

## Boundary

- This is part B. Multi-module `--source-path` builds and the loader probe are part C (ADR 0434).
- Physical-device qualification (KOTOBA-296) is separate from QEMU / OVMF boot.
- ADR 0400 remains held (`requiresOwner: true`).
