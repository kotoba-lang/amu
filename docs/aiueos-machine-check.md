# AIUEOS machine-check handler (KOTOBA-1028)

AIUEOS v3 kernels can install a fixed handler for the x86 Machine Check
exception (#MC, vector 18). It reports which machine-check bank the CPU flagged
and the bank's status, address and miscellaneous registers. This is what
identifies the faulty hardware unit (for example a DRAM channel, a cache, or
the bus/interconnect): the meaning of a bank number and of the status error
code is model specific and is decoded off-line from the vendor's documentation.

## Kernel interface

`(kernel-machine-check-handler-address)` is a v3-only kernel intrinsic (KM 108)
with no operand. It returns the address of the fixed handler emitted by
`iv-machine-check` in `seed/88-aiueos-interrupt-abi.kotoba`. v1/v2 kernels keep
their 104-intrinsic trailer and refuse the name (E2101).

It is not a ValueRuntime, user-context, PCI or owned-page root: `uv-used?`,
`kp-pci?` and `kp-needs-owned?` exclude it, so a plain kernel image that installs
it keeps its ordinary layout.

The kernel installs it itself:

1. Write an interrupt gate (type `0x8E`, selector `kernel-read-cs`) for vector
   18 into its IDT and load it with `kernel-load-idt`.
2. Enable reporting: if `IA32_MCG_CAP` (`0x179`) bit 8 (`MCG_CTL_P`) is set,
   write all ones to `IA32_MCG_CTL` (`0x17B`); write all ones to each
   `IA32_MCi_CTL` (`0x400 + 4i`, `i < MCG_CAP[7:0]`).
3. Set `CR4.MCE` (bit 6) with `kernel-read-cr4` / `kernel-write-cr4`.

Without `CR4.MCE` the processor shuts down on a machine check instead of
delivering #MC.

## Report

The handler disables interrupts, reads the faulting RIP from the exception
frame and the architectural MCA MSRs, and writes one line to the debug port
`0xe9`:

```
MC P=<rip> G=<IA32_MCG_STATUS> [B=<bank> S=<IA32_MCi_STATUS> [A=<IA32_MCi_ADDR>] [M=<IA32_MCi_MISC>]]...
```

Values are 16 lowercase hex digits. Only banks whose `STATUS.VAL` (bit 63) is
set are listed (at most 32, from `MCG_CAP[7:0]`); `A=` appears only with
`ADDRV` (bit 58) and `M=` only with `MISCV` (bit 59). It then writes `0x1e` to
isa-debug-exit (`0xf4`, QEMU exit status 61) and halts in a `hlt` loop.

It does not reset the platform and does not clear any bank, so `MCi_STATUS`
remains for a later reader (for example after a warm reset, which preserves
the banks on most processors). It never returns to the interrupted code: there
is no recovery path (`MCG_STATUS.RIPV` restart) and no corrected-error (CMCI)
polling. Port `0xe9` is a QEMU/Bochs debug console; real hardware needs a
separate transport (for example the netlog/debug-link records).

## Bytes

The 299 bytes are position independent and need no fixups: every jump and
`lea` is relative within the block. They were assembled once with Apple clang
(`-target x86_64-unknown-none`) from the listing below; the build itself only
emits the hex string in `seed/88`. `r11` carries the emitter's return address,
so the handler uses no stack beyond reading the exception frame.

```asm
mc:
        cli
        mov r10, [rsp]              # faulting RIP (#MC pushes no error code)
        mov dx, 0xe9
        mov al, 'M'
        out dx, al
        mov al, 'C'
        out dx, al
        mov bl, 'P'
        mov r8, r10
        lea r11, [rip + 1f]
        jmp emit
1:      mov ecx, 0x17a              # IA32_MCG_STATUS
        rdmsr
        shl rdx, 32
        or rax, rdx
        mov r8, rax
        mov bl, 'G'
        lea r11, [rip + 2f]
        jmp emit
2:      mov ecx, 0x179              # IA32_MCG_CAP: bank count in bits 7:0
        rdmsr
        movzx r12d, al
        cmp r12d, 32
        jbe 3f
        mov r12d, 32
3:      xor r13d, r13d
bank:   cmp r13d, r12d
        jae done
        lea ecx, [r13*4 + 0x401]    # IA32_MCi_STATUS
        rdmsr
        shl rdx, 32
        or rax, rdx
        test rax, rax               # VAL (bit 63)
        jns next
        mov r14, rax
        mov bl, 'B'
        mov r8, r13
        lea r11, [rip + 4f]
        jmp emit
4:      mov bl, 'S'
        mov r8, r14
        lea r11, [rip + 5f]
        jmp emit
5:      bt r14, 58                  # ADDRV
        jnc 6f
        lea ecx, [r13*4 + 0x402]    # IA32_MCi_ADDR
        rdmsr
        shl rdx, 32
        or rax, rdx
        mov r8, rax
        mov bl, 'A'
        lea r11, [rip + 6f]
        jmp emit
6:      bt r14, 59                  # MISCV
        jnc next
        lea ecx, [r13*4 + 0x403]    # IA32_MCi_MISC
        rdmsr
        shl rdx, 32
        or rax, rdx
        mov r8, rax
        mov bl, 'M'
        lea r11, [rip + next]
        jmp emit
next:   inc r13d
        jmp bank
emit:   mov dx, 0xe9                # " <tag>=<16 hex digits>", returns through r11
        mov al, ' '
        out dx, al
        mov al, bl
        out dx, al
        mov al, '='
        out dx, al
        mov ecx, 16
7:      rol r8, 4
        mov eax, r8d
        and eax, 15
        cmp al, 10
        jb 8f
        add al, 39
8:      add al, 48
        out dx, al
        dec ecx
        jnz 7b
        jmp r11
done:   mov dx, 0xe9
        mov al, 10
        out dx, al
        mov eax, 0x1e               # isa-debug-exit code for #MC
        mov dx, 0xf4
        out dx, eax
stop:   hlt                         # f4 eb fd, appended in seed/88
        jmp stop
```

## Evidence

Local run, 2026-12-07, Mac arm64, QEMU 11.1.3 TCG `-cpu max`, OVMF. The
compiler was rebuilt from this source by the pinned Mac root (F1 = F2
container). The probe kernel installed the gate as above and was given an
injected machine check through QMP `human-monitor-command`
`mce 0 <bank> <status> 0x5 0x12345000 0x86`.

| Case | Result |
| --- | --- |
| bank 1, status `0xbe0000000000009f` (VAL UC EN MISCV ADDRV PCC) | `MC P=0000000000102081 G=0000000000000005 B=0000000000000001 S=be0000000000009f A=0000000012345000 M=0000000000000086`, exit 61 |
| bank 2, status `0xb000000000000135` (no ADDRV/MISCV) | `MC P=0000000000102081 G=0000000000000005 B=0000000000000002 S=b000000000000135`, exit 61 |
| vector-18 gate not present (control) | no `MC` line; `v=12` then triple fault |
| same probe compiled for `x86_64-aiueos-kernel-v2` (control) | E2101, the name is not an intrinsic |

This is QEMU emulation, not physical hardware qualification, and it is not a
native CDCI or release gate.
