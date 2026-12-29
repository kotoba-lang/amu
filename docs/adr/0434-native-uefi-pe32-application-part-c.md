# ADR-0434: native multi-module PE32+ EFI loader on x86_64-aiueos-uefi-v1 (KOTOBA-1045, part C)

- Status: **accepted** (2026-12-29).
- Date: 2026-12-29
- Tracking: KOTOBA-1045 / KOTOBA-1088, gap node `amu-x86-uefi-pe32-application` (part C of three).
- Follows: ADR 0291 (two-arity `efi-main`), ADR 0299 / 0318 / 0334 (UEFI intrinsics, regions, literals), ADR 0400 (literal output-port allowlist, unchanged), ADR 0427 (part A), ADR 0433 (part B, `amu#2053`, `1b18b5aa7`).

## Context

Part A (`amu#1976`, ADR 0427) landed single-file `--target x86_64-aiueos-uefi-v1` with firmware calls and PE32+ emission. Part B (`amu#2053`, ADR 0433) added `kernel-jump-to`, `kernel-scratch-region`, `kernel-uefi-alloc-region`, `ucs2` / `guid` / `bytes-literal` / `bytes-literal-length`, and `kernel-function-address`. To compile and boot the multi-module Kotoba UEFI loader (`kotoba-lang/kotoba` `aiueos.uefi.{console,elf,memory,fs,exit,integrity}` + `aiueos.lib.sha256-stream`) natively, `--target x86_64-aiueos-uefi-v1` also needs locked `--source-path` / `--source-lock` project compilation and whole-project cross-module region, read-only literal, and port checking.

## What changed

All compiler changes live in `seed/74-x86_64-aiueos-object.kotoba`, `seed/78-full-entry.kotoba`, `seed/85-aiueos-project.kotoba`, and `seed/87-aiueos-regions.kotoba`. Zero edits were made to `seed/MANIFEST`, `seed/MEMORY-MAP`, `seed/00-ns-static.kotoba`, `seed/70-x86_64-linux.kotoba`, or ADR 0400.

- **CLI routing (`seed/78-full-entry.kotoba`)**:
  - `full-value-flag?` admits `--source-path`, `--source-lock`, `--source-lock-sha256`, `--shown-cwd`, and `--shown-paths` on `x86_64-aiueos-uefi-v1`.
  - `seed-main` routes `x86_64-aiueos-uefi-v1` to `kp-command` when `--source-path` or `--source-lock` is present, keeping single-file builds on `xo-command`.
- **Project driver and PE32+ packaging (`seed/85-aiueos-project.kotoba`)**:
  - `kp-uefi?` keeps `--source-lock` mandatory (`E6015` when absent, tampered, or `--unpinned`), accepts omitted or `application` `--artifact` (refusing other values with `E7100`), and allows `--shown-cwd` / `--shown-paths`.
  - `kp-module-h` appends `xk-uefi-lib` instead of `km-lib` + `xk-memory-lib`, accounts for `XK-INTR-UEFI` when locating `stub0`, runs `xo-kfa-walk` after `nm-run` and before `ck-run-h` (refusing imported stubs with `E7109`), sets `XU-UEFI-FLAG = 1`, scans with `XK-INTR-UEFI`, and lowers via `lw-run-raw`.
  - `kp-emit-module` calls `xo-efi-prepare` on module `0` (two-arity scalar `efi-main`, clearing other root exports), runs `xo-check-fns-n ... true`, `xo-refuse-externs`, `xo-check-sir-o`, `xk-scan-count`, `xk-uefi-prep`, and `xk-uefi-kfa-lower`. During `xg-code`, `xg-get 4` is temporarily switched from `2` to `0` (restored to `2` immediately after) so `seed/70`'s `OP-STR` emits RIP-relative `leaq` into the module's own `.text` literal pool instead of calling `xr-str` (`*0x38(%rdi)`), without modifying `seed/70-x86_64-linux.kotoba`. `xo-kpool` runs before `xg-fix 1` so every module's literals stay RIP-relative inside its linked chunk.
  - `kp-efi-image` writes the 39-byte `efi-main` entry stub (padded with `0xCC` to byte `77`), copies linked module bytes `77..size`, and delegates to `xo-efi-project`.
- **Whole-project UEFI region/RO/port checking (`seed/74-x86_64-aiueos-object.kotoba`, `seed/87-aiueos-regions.kotoba`)**:
  - `xk-intr` keeps all `0..68` UEFI/window/port intrinsics visible during `kg-check` (`cell 201 = 1`) when `XU-UEFI-FLAG = 1`, preserving ADR 0400 `E7107` refusal on `0xe9` / `0xf4` across all modules while leaving kernel projects on `XK-WINDOW-N = 4`.
  - `xo-check-sir-o` admits `OP-STR` when `XU-UEFI-FLAG = 1` (keeping `RT-STRING-LENGTH-VIA` object-only), and `xo-type-k` class `1` admits `TY-STR` on private functions and `xk-uefi-lib` stubs when `XU-UEFI-FLAG = 1` (keeping floats refused and exports scalar).
  - `xo-check-fns-n` skips the kernel `main`/ISR export check when `XU-UEFI-FLAG = 1` (root `efi-main` is validated by `xo-efi-prepare`; non-root exports are link interfaces only).
  - `xk-uefi-arity` provides exact param arities for ids `0..68`; `KG-UFIRST = KG-XFIRST + XK-INTR-UEFI` (`179`) is stored in `G` cell `2` via `kg-new-u`.
  - `kg-note` marks root `efi-main` as `FF-EXPORT = 2` (so `[image-handle system-table]` are never treated as memory regions) and copies `OP-STR` byte lengths (`LF-TOK`) into `G`'s `IF-C`; `xk-region` reads `IF-C` when `xk-project-proof?` is true.
  - `kg-contract-round` enforces monotone lattices on UEFI projects: fixed-extent `0 < RW(cap) < RO(cap)` and paired `0 < 1 (RW) < 2 (RO)`, so mixing a writable scratch region and a read-only literal into the same helper parameter promotes the parameter to RO and refuses stores with `E7106`.
  - `xk-extent-ok?` permits a paired length parameter when the closed-project solver proved the matching fixed/paired contract, while `xk-extent-constant` never turns UEFI capacities into `[2^32, 2^33)` constants (preventing spurious `E7108`).
  - `xo-efi-pack` factors PE32+ emission shared between single-file `xo-efi` (byte-identical) and multi-module `xo-efi-project`.

## Real `kotoba-lang/kotoba` loader modules verification

Tested against the seven **completely unmodified** `kotoba-lang/kotoba` loader modules (`aiueos.uefi.{console,elf,memory,fs,exit,integrity}` and `aiueos.lib.sha256-stream`) with KSL1 `--source-lock` and `--source-lock-sha256`:

- Unmodified `uefi/loader-probe.kotoba` + 7 unmodified library modules: **refused with `E7107`** (detail `3315`, ports `0xe9` / `0xf4`, ADR 0400 untouched; no file written).
- Port-stripped `loader-probe-np.kotoba` + 7 unmodified library modules: **compiled cleanly** (`rc=0`, `136,192 B` PE32+ EFI application).

## Committed example & acceptance (`gad`, QEMU 8.2.2, OVMF 2024.02, KVM)

`examples/aiueos-uefi-loader/` commits the seven unmodified library modules under `lib/`, `kernel.kotoba` (compiled with `--target x86_64-aiueos-kernel-v1 --artifact image --fuel 32768`, `110,872 B`, header SHA-256 `2750ab8e079a2f13978992639971437de20d728e381c6b953b73264c4041acdc`), and `loader.kotoba` (zero `0xe9` / `0xf4` ports, compiled to `BOOTX64.EFI` `132,608 B` with zero `callq *0x38(%rdi)`).

Booted as `EFI/BOOT/BOOTX64.EFI` with `\EFI\AIUEOS\KERNEL.ELF` on a FAT drive on `gad`:

```text
AIUEOS LOADER
entry  0000000000101000
verdict 0 2 5 24 23 41
page 1
window 0 4 3 6 7
digest 0 4
esp 0 0 3 0 0 0
boot 1 1 0 110872 110872 1052672 1081344 1052672 1081344
map 0 6384 48
parked 1
```

No `xstat` refusal line appeared (confirming `ExitBootServices` returned `EFI_SUCCESS` after refreshing the memory map), and `kernel-jump-to (kernel-function-address shutdown) system-table` invoked `RuntimeServices->ResetSystem(EfiResetShutdown, 0, 0, 0)`, exiting QEMU with status **`0`**.

## Tests & mutants

`scripts/seed/amu-uefi-application.test.mts` (`2/2` passed, Part B + Part C):

- Compiles `examples/aiueos-uefi-loader/kernel.kotoba` (`110,872 B`) and `loader.kotoba` with KSL1 lock (`PE32+`, subsystem `10`, entry `0x1000`, zero `callq *0x38(%rdi)`).
- Verifies 13 multi-module negative controls (no file written): `E6015` (missing lock, bad digest, `--unpinned`), `E7100` (`--artifact dll`), `E7107` (port `0xe9`), `E7102` (no `efi-main`, 1-arg `efi-main`), `E7106` (`xmod-ro-write`, `xmod-ro-mixed-write`, `xmod-oob`, `xmod-unrooted`, `xmod-efi-main-handle-pair`), and `E7109` (`kfa-import`).
- Boots `BOOTX64.EFI` + `KERNEL.ELF` live on `gad` OVMF KVM, asserting every serial verdict line, zero `xstat`, and exit status `0`.
- Single-file Part B regression (`examples/aiueos-uefi-scratch-firmware.kotoba`): `34,304 B`, passed live boot.

Five Part C mutants were built as F1 Mac compilers and tested; all five were killed:

| mutant | mutation | result |
|---|---|---|
| `M1_link_delta` | `kp-copy-link` `delta (- target (+ at 6))` | killed (`gad` OVMF KVM timeout, `QEMU_RC=124`) |
| `M2_drop_kpool` | remove `(cond-> u? (xo-kpool))` in `kp-emit-module` | killed (`E7103 detail 2` in `console.kotoba`) |
| `M3_drop_ro` | `is-ro false` in `kg-contract-round` | killed (`xmod-ro-mixed-write` compiled `rc=0`) |
| `M4_efi_export1` | `FF-EXPORT=1` instead of `2` on `efi-main` in `kg-note` | killed (`xmod-efi-main-handle-pair` compiled `rc=0`) |
| `M5_drop_u_guard` | remove `XU-UEFI-FLAG` guard in `xk-intr` | killed (`kernel-out-u8 233 75` compiled `rc=0`) |

## Safety bar (2026-12-29)

- Repin: branched from `origin/main` `1b18b5aa7` (`amu#2053`, part B); `repin-all-pins.cljc` reached `PASS_ALL_PINS_FIXED_POINT` after 1 round, `repin-all-pins.cljc --check` passed `PASS_ALL_PINS_CURRENT`, `PASS_SEED_MANIFESTS 6 lists`, `PASS_ORDINARY_MACOS_CLI 191 native observations`, `PASS_PUBLIC_MACOS_PRODUCT`. No static capacity raised; rule 32 not invoked.
- The 6 Mac safety checks passed (`boundaries`, `cross-module`, `determinism`, `omitted`, `vector-bounds`, `vector-write-bounds`).
- Table headroom (`check-token-headroom-native.cljc`, Mac root):
  - `aarch64-linux`: `kir-execution-compiler` `TOK 72542`, `NODE 71816`, `FN 1795`; `definition-graph-whole-producer` `TOK 73004`, `NODE 72273`, `FN 1797`.
  - `x86_64-linux`: `kir-execution-compiler` `TOK 72364`, `NODE 71640`, `FN 1795`; `definition-graph-whole-producer` `TOK 72826`, `NODE 72097`, `FN 1797`.
- `F1=F2=F3`:
  - Mac `aarch64-macos`: container `a4eac4fe68ee4368`, unsigned matching F1/F2/F3, signed `3e058abd604684e6` (63 modules, unity `9d8b645c9894519d`, `5,079,349 B`).
  - `gad` `x86_64-linux`: three equal generations `2da975b4b0a70d07` (`7,594,528 B`), matching checked-in `bin/amu-linux-x86_64`.
  - `aarch64-linux-static-root.elf`: `b32235362e522a48` (`5,145,768 B`).
- Live receipts resealed on `gad` `2da975b4b0a70d07`:
  - `amu-s3`: `PASS_ET_DYN_MULTIMOD_TLS_LIVE ec20d5b50e2db9c1 [1000000, 2000000, 3000000]`
  - `amu-s5`: `PASS_DWARF_UNWIND_DEFCID_CACHE produce` and `consume` on `2da975b4b0a70d07`
- Receipt: `docs/qualification/kotoba1045-uefi-part-c-f1-f2-f3-fixedpoint-20261229.json` (supersedes Part B receipt as current pin binding).
- Node test suites: `amu-uefi-application` `2/2` passed; wave1, wave6, wasm32-{float,matrix,retry-reuse,wasi} `93/93` passed; wave7 Deliverables 4, 5 (`s3`), and 6 (`s5`) `5/5` passed.

## Boundary

- Parts A, B, and C complete `amu-x86-uefi-pe32-application`.
- Physical-device qualification (KOTOBA-296) is separate from QEMU / OVMF boot.
- ADR 0400 remains held (`requiresOwner: true`), so `kotoba-lang/kotoba` `uefi/loader-probe.kotoba` (`0xe9` / `0xf4`) stays refused with `E7107`.
- Remaining `KOTOBA-1088` items outside `amu-x86-uefi-pe32-application` (audited 2026-12-29): `:document` return `E2104` on `network_bootstrap.kotoba:152` and `live.kotoba:120`; `E7106` on `qwen35-{tokenize,detokenize,vocab-index-build}` (detail `8`/`57`/`48`; `browser-frame2` and `browser-ime` pass); `kotoba` pin bump blocked on `aosp_avb2_ab.kotoba` `E7102` (`__nm-even`, `sir=0`).
