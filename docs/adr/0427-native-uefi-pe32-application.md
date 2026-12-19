# ADR-0427: native PE32+ EFI application on x86_64-aiueos-uefi-v1 (KOTOBA-1045, part A)

- Status: **accepted** (2026-12-19). Each open design choice was decided by score under `design-decision-policy.mts`,
  and the highest total was implemented. No choice tied, and `routeGate` returned no owner route.
- Date: 2026-12-19
- Tracking: KOTOBA-1045, gap node `amu-x86-uefi-pe32-application` (part A of three). The node stays open.
- Follows: ADR 0291 (two-arity `efi-main`), ADR 0299 / 0318 / 0334 (the nbb route's UEFI intrinsics), ADR 0347 (the
  UEFI application stayed on the nbb route), ADR 0400 (the literal output-port allowlist).

## Context

Before this change, the native seed had no UEFI application target. `compile --target x86_64-aiueos-uefi-v1` failed
with E1. The only PE32+ it wrote was an `x86_64-windows` DLL. The Kotoba UEFI loader modules
(`os/aiueos/kotoba/aiueos/uefi`) compiled only on the retired nbb route, so `os-uefi-pe32-boot` waited on this node
(gap-toc decision `kotoba-1045-os-uefi-loader-route`).

## Decisions

The weights are the canonical design-default weights; the deciding agent did not set them. The scores and their
evidence are recorded in gap-toc.

| choice | decided | total | others | left open |
|---|---|---|---|---|
| how the node lands | three PRs, each booted on OVMF: A target, writer and firmware calls; B jump-to, regions and literals; C multi-module and the loader probe | 122 | one PR 116 | 110 |
| where the entry parks ImageHandle / SystemTable | context words +0x40 / +0x48 (zero and unread on the object route) | 126 | two new data cells 125; pass the table as a parameter and drop `kernel-system-table` 119 | 110 |
| the acceptance boot | a new module that reports through the firmware's ConOut | 126 | amend the ADR 0400 allowlist for ports 0xe9 / 0xf4 (owner gate, held) 120 | 110 |

## What changed

The target is routed in `seed/78-full-entry.kotoba` and `seed/macos-cli.kotoba`. The rest is in
`seed/74-x86_64-aiueos-object.kotoba`:

- `--target x86_64-aiueos-uefi-v1` takes `--artifact application` (the default) and writes a PE32+ image (mode 3,
  `xo-efi`). The image has `.text`, `.data` and one empty `.reloc` block, subsystem 10 (EFI application),
  characteristics 0x22, DllCharacteristics 0x160 and image base 0x400000. Code reaches data only RIP-relative, so
  the image loads at any address.
- The entry is a 39-byte stub after the code. It parks rcx (ImageHandle) and rdx (SystemTable) at context +0x40 and
  +0x48. It keeps rdi and rsi, which are callee-saved on the Microsoft x64 convention. It moves the two arguments to
  rdi and rsi and calls the shim of the `efi-main` export, which loads the context, replenishes the fuel and calls
  `efi-main`. rax goes back to the firmware as the EFI_STATUS.
- The module must export a two-parameter `efi-main`. Otherwise the compile refuses with E7102.
- Intrinsic ids 56 to 60 are appended only on this target (`xk-uefi-lib`). Any other target refuses them with
  E7109.
  - `kernel-system-table []` reads context +0x48.
  - `kernel-load-ptr [p o]` is an unchecked 64-bit read of p+o.
  - `kernel-uefi-call2 / 4 / 6 [obj off a ...]` call the function pointer at obj+off on the Microsoft x64
    convention. The arguments go in rcx, rdx, r8 and r9, then on the stack above 32 bytes of shadow space. The call
    saves r9 (the context) and keeps rsp 16-byte aligned. It answers rax.
- The ADR 0400 output-port allowlist is unchanged. `examples/aiueos-uefi-console.kotoba` (ADR 0291) writes markers
  to ports 0xe9 and 0xf4, so the native route refuses it with E7107. `examples/aiueos-uefi-firmware.kotoba`
  reports through the firmware instead.

## Acceptance (gad, QEMU 8.2.2, OVMF 2024.02-2ubuntu0.10 OVMF_CODE_4M, KVM)

`examples/aiueos-uefi-firmware.kotoba`, compiled by the native route, ran as `EFI/BOOT/BOOTX64.EFI` from a FAT
drive. It prints SystemTable->FirmwareVendor through ConOut->OutputString once for each check that holds. There are
six checks:

1. the entry passed ImageHandle through;
2. the entry passed SystemTable through;
3. `kernel-load-ptr` reads the signature "IBI SYST" at SystemTable+0;
4. ConOut is not null;
5. `kernel-uefi-call2` called ConOut->SetAttribute and got EFI_SUCCESS back;
6. after two firmware calls, `kernel-system-table` still answers the parked pointer.

It then calls RuntimeServices->ResetSystem(EfiResetShutdown) through `kernel-uefi-call4`.

Observed: the serial log shows "Ubuntu distribution of EDK II" six times after `BdsDxe: starting Boot0001`, and
QEMU exits with status 0 well before its 60-second timeout.

## Tests

`scripts/seed/amu-wave7-engineering.test.mts`, "writes a PE32+ EFI application ...":

- checks the PE headers, the stub bytes and the disassembly of a firmware call (push r9, a 0x38 frame,
  `call *%rax`) and of the fifth and sixth `kernel-uefi-call6` arguments at [rsp+0x20] / [rsp+0x28];
- checks six refusals, and that none of them writes a file: E7109 on the kernel and Windows targets, E7102 with no
  efi-main and with a one-parameter efi-main, E7100 for `--artifact dll`, and E7107 for the console example;
- boots the image on gad when gad is reachable.

Mutants: see the safety bar below.

## Boundary

- This is part A. `kernel-jump-to`, `kernel-scratch-region`, `kernel-alloc-region` and the `ucs2` / `guid` /
  `bytes-literal` forms are part B. Multi-module builds and the loader-probe boot are part C.
- `kernel-uefi-call6` is checked by its bytes only. No firmware call in part A takes five or six arguments with an
  observable effect.
- This is a QEMU / OVMF boot. It is not physical-device qualification (KOTOBA-296).

## Safety bar (2026-12-19)

- Repin: merged main 319956a8 (amu#1975), PASS_ALL_PINS_FIXED_POINT after 1 round, then PASS_ALL_PINS_CURRENT.
  No capacity changed, so rule 32 was not invoked.
- The six Mac safety checks pass. The wave1 (7/7), wave6 (4/4), wave7 (23/23, with gad required) and wasm32 (55/55, 7/7)
  suites pass.
- F1=F2=F3:
  - Mac: container a534f35b, root f5bd2776;
  - gad x86_64: three equal generations ceec6e7e, equal to the checked-in `bin/amu-linux-x86_64`.
- Table headroom on gad: TOK 135521, NODE 127241, FN 1322 (the lower of the two largest builds).
- The amu-s3 (Android 17 VM dlopen) and amu-s5 (DWARF / DefCID cache produce and consume) live receipts were resealed
  on gad ceec6e7e.
- Receipt: `docs/qualification/kotoba1045-uefi-app-f1-f2-f3-fixedpoint-20261219.json`.

Mutants. Each was built as a Mac compiler, then compiled the firmware example. All five were killed:

| mutant | boot on gad OVMF | test |
|---|---|---|
| M1 the entry parks rdx at +0x40 | 5 vendor prints (check 6 fails) | killed |
| M2 a firmware call does not save r9 | 6 prints, exit 0: this OVMF leaves r9 intact | killed by the disassembly check |
| M3 rcx and rdx swapped in a firmware call | no print, QEMU timeout | killed |
| M4 kernel-load-ptr scales the offset by 2 | no print, KVM emulation failure, timeout | killed |
| M5 a firmware call with rsp misaligned by 8 | 6 prints, exit 0 | killed by the disassembly check |

M2 and M5 show that the boot alone does not catch every ABI fault. The byte check in the test is what holds them.
