#!/usr/bin/env python3
"""Independent ELF64 EM_AARCH64 machine-code & relocation gate for aarch64-aiueos-kernel-v1.

KOTOBA-1047. Compiles single-export, multi-export, AAPCS64 6..8-parameter, bounded window
(u8/u16/u32/u64 + subregion at 512B/4KiB/16KiB), and AArch64 SMP barrier fixtures with the
selfbuilt native Amu compiler, plus x86_64 kernel-mfence and byte-identity controls.

Independently parses ELF64 ET_REL / EM_AARCH64 (183) headers, sections, symbols, and
R_AARCH64_* relocations, and decodes emitted AArch64 instruction words to verify:
  - DMB ISH (0xD5033BBF), DSB SY (0xD5033F9F), ISB (0xD5033FDF), BRK #0 (0xD4200000);
  - per-export AAPCS64 shims (ADRP+ADD relocations R_AARCH64_ADR_PREL_PG_HI21=275 and
    R_AARCH64_ADD_ABS_LO12_NC=277 against local 80-byte `context`, fuel replenishment,
    stack spill of x5..x7 before x7 is loaded with `context`);
  - bounded u8/u16/u32/u64 window checks and subregion checks trapping to BRK #0 before
    any memory load/store on null base, misaligned index, or out-of-bounds access;
  - negative refusals: >8 exports (E7102), 0 exports (E7102), unrooted base / free length /
    internal export call (E7106), tier-exceeding literal subregion (E7108), invalid window
    width (E2101), barrier arity (E2103), unsupported --artifact / flags / targets / fuel.

This script stages inputs and verifies emitted bytes; Amu performs every compile and refusal.
"""

import argparse
import hashlib
import json
import os
import pathlib
import platform
import shutil
import struct
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
FUEL = 1024
EM_AARCH64 = 183
ET_REL = 1
R_AARCH64_ADR_PREL_PG_HI21 = 275
R_AARCH64_ADD_ABS_LO12_NC = 277

# Exact AArch64 instruction words verified against ARMv8-A / Arm ARM.
INSN_DMB_ISH = 0xD5033BBF
INSN_DSB_SY = 0xD5033F9F
INSN_ISB = 0xD5033FDF
INSN_BRK_0 = 0xD4200000
INSN_STP_FP_LR_PRE = 0xA9BF7BFD
INSN_MOV_FP_SP = 0x910003FD
INSN_LDP_FP_LR_POST = 0xA8C17BFD
INSN_RET = 0xD65F03C0
INSN_ADRP_X7_0 = 0x90000007
INSN_ADD_X7_X7_0 = 0x910000E7
INSN_STR_X16_X7_8 = 0xF90004F0
INSN_B_PLUS_2 = 0x14000002
INSN_MOVZ_X9_0 = 0xD2800009

LOAD_INSNS = {
    0x386B6929: ("load", 1),   # ldrb w9, [x9, x11]
    0x786B6929: ("load", 2),   # ldrh w9, [x9, x11]
    0xB86B6929: ("load", 4),   # ldr  w9, [x9, x11]
    0xF86B6929: ("load", 8),   # ldr  x9, [x9, x11]
}
STORE_INSNS = {
    0x382B692C: ("store", 1),  # strb w12, [x9, x11]
    0x782B692C: ("store", 2),  # strh w12, [x9, x11]
    0xB82B692C: ("store", 4),  # str  w12, [x9, x11]
    0xF82B692C: ("store", 8),  # str  x12, [x9, x11]
}
ACCESS_INSNS = {**LOAD_INSNS, **STORE_INSNS}
TST_MASKS = {
    0xF240017F: 1,  # tst x11, #1 (u16)
    0xF240057F: 3,  # tst x11, #3 (u32)
    0xF240097F: 7,  # tst x11, #7 (u64)
}

# Pinned x86_64 single-export digest (from check-aiueos-object-exports / aiueos_object_lib).
X86_ONE_SOURCE = "(ns one (:export [f]))\n(defn f [x :i64] :i64 (+ x 1))\n"
X86_ONE_SHA256 = "4d68de1d09d2404b9df5bfabed223ae8b084962e26acee44f73a519e78122af7"


def fail(msg: str) -> None:
    raise AssertionError(msg)


def sha256_file(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def default_compiler() -> pathlib.Path:
    sysname = platform.system()
    mach = platform.machine()
    if sysname == "Darwin" and mach in ("arm64", "aarch64"):
        return ROOT / "seed/bootstrap/aarch64-macos/amu-full-root.macho"
    if sysname == "Linux" and mach in ("aarch64", "arm64"):
        return ROOT / "seed/bootstrap/aarch64-linux-static-root.elf"
    if sysname == "Linux" and mach in ("x86_64", "amd64"):
        return ROOT / "bin/amu-linux-x86_64"
    fail(f"no default native Amu compiler for {sysname}/{mach}; pass --compiler")
    raise AssertionError("unreachable")


def is_macho(path: pathlib.Path) -> bool:
    return path.read_bytes()[:4] == b"\xcf\xfa\xed\xfe"


def run_compiler(
    compiler: pathlib.Path, workdir: pathlib.Path, args: list[str]
) -> subprocess.CompletedProcess:
    if is_macho(compiler):
        fd = os.open(workdir, os.O_RDONLY | os.O_DIRECTORY)
        saved = None
        relocated = fd != 3
        try:
            if relocated:
                try:
                    saved = os.dup(3)
                except OSError:
                    saved = None
                os.dup2(fd, 3)
            env = {
                "PATH": "/usr/bin:/bin",
                "LANG": "C",
                "TMPDIR": str(workdir),
                "TMP": str(workdir),
                "TEMP": str(workdir),
            }
            return subprocess.run(
                [str(compiler), *args],
                cwd=workdir,
                env=env,
                pass_fds=(3,),
                capture_output=True,
                timeout=300,
            )
        finally:
            if relocated:
                if saved is None:
                    os.close(3)
                else:
                    os.dup2(saved, 3)
                    os.close(saved)
            os.close(fd)
    env = {
        "PATH": "/nonexistent",
        "KEXE_ALLOW": "35,37,38,39",
        "KEXE_CAP_RESOURCES_35": str(workdir),
        "KEXE_STACK_BYTES": "8388608",
    }
    return subprocess.run(
        [str(compiler), *args],
        cwd=workdir,
        env=env,
        capture_output=True,
        timeout=300,
    )


def compile_fixture(
    compiler: pathlib.Path,
    workdir: pathlib.Path,
    name: str,
    source: str,
    target: str = "aarch64-aiueos-kernel-v1",
    extra_args: list[str] | None = None,
    fuel: int | None = FUEL,
    expected_rc: int | None = 0,
) -> tuple[subprocess.CompletedProcess, pathlib.Path]:
    src = workdir / f"{name}.kotoba"
    obj = workdir / f"{name}.o"
    src.write_text(source, encoding="utf-8")
    args = ["compile", src.name, "--target", target]
    if extra_args:
        args.extend(extra_args)
    args.extend(["--output", obj.name])
    if fuel is not None:
        args.extend(["--fuel", str(fuel)])
    res = run_compiler(compiler, workdir, args)
    if expected_rc is not None and res.returncode != expected_rc:
        msg = (res.stdout + res.stderr).decode("utf-8", "replace")
        fail(f"{name}: rc={res.returncode}, want {expected_rc}: {msg}")
    if expected_rc == 0 and res.stderr:
        fail(f"{name}: unexpected stderr: {res.stderr.decode('utf-8', 'replace')}")
    return res, obj


def parse_elf64_aarch64(path: pathlib.Path) -> dict:
    blob = path.read_bytes()
    if len(blob) < 64:
        fail(f"{path.name}: truncated ELF header ({len(blob)} bytes)")
    if blob[:16] != bytes.fromhex("7f454c46020101000000000000000000"):
        fail(f"{path.name}: invalid ELF64 LE SysV e_ident")
    (
        e_type,
        e_machine,
        e_version,
        e_entry,
        e_phoff,
        e_shoff,
        e_flags,
        e_ehsize,
        e_phentsize,
        e_phnum,
        e_shentsize,
        e_shnum,
        e_shstrndx,
    ) = struct.unpack_from("<HHIQQQIHHHHHH", blob, 16)
    if e_type != ET_REL:
        fail(f"{path.name}: e_type={e_type}, want {ET_REL} (ET_REL)")
    if e_machine != EM_AARCH64:
        fail(f"{path.name}: e_machine={e_machine}, want {EM_AARCH64} (EM_AARCH64)")
    if e_version != 1 or e_entry != 0 or e_phoff != 0 or e_phnum != 0:
        fail(f"{path.name}: unexpected header version/entry/phdr fields")
    if e_ehsize != 64 or e_shentsize != 64 or e_shnum != 7 or e_shstrndx != 6:
        fail(f"{path.name}: unexpected shdr layout shnum={e_shnum} shstrndx={e_shstrndx}")

    secs = []
    for i in range(e_shnum):
        secs.append(struct.unpack_from("<IIQQQQIIQQ", blob, e_shoff + 64 * i))
    shstr_hdr = secs[e_shstrndx]
    shstr = blob[shstr_hdr[4] : shstr_hdr[4] + shstr_hdr[5]]

    def cstr(tab: bytes, off: int) -> str:
        end = tab.index(0, off)
        return tab[off:end].decode("utf-8")

    by_name = {}
    for idx, hdr in enumerate(secs):
        by_name[cstr(shstr, hdr[0])] = (idx, hdr)

    expected_secs = {"", ".text", ".data", ".rela.text", ".symtab", ".strtab", ".shstrtab"}
    if set(by_name.keys()) != expected_secs:
        fail(f"{path.name}: sections={sorted(by_name.keys())}, want {sorted(expected_secs)}")

    def sec_bytes(name: str) -> bytes:
        _, h = by_name[name]
        return blob[h[4] : h[4] + h[5]]

    text = sec_bytes(".text")
    data = sec_bytes(".data")
    reladata = sec_bytes(".rela.text")
    symdata = sec_bytes(".symtab")
    strtab = sec_bytes(".strtab")

    if len(text) % 4 != 0:
        fail(f"{path.name}: .text length {len(text)} is not a multiple of 4")
    if by_name[".data"][1][4] % 8 != 0:
        fail(f"{path.name}: .data file offset {by_name['.data'][1][4]} not 8-byte aligned")
    if len(data) != 80:
        fail(f"{path.name}: .data size {len(data)}, want 80")

    symbols = []
    for off in range(0, len(symdata), 24):
        st_name, st_info, st_other, st_shndx, st_value, st_size = struct.unpack_from(
            "<IBBHQQ", symdata, off
        )
        symbols.append((cstr(strtab, st_name), st_info, st_shndx, st_value, st_size))

    relas = []
    for off in range(0, len(reladata), 24):
        r_offset, r_info, r_addend = struct.unpack_from("<QQq", reladata, off)
        relas.append((r_offset, r_info >> 32, r_info & 0xFFFFFFFF, r_addend))

    words = list(struct.unpack(f"<{len(text) // 4}I", text))
    return {
        "e_type": e_type,
        "e_machine": e_machine,
        "sections": by_name,
        "text": text,
        "words": words,
        "data": data,
        "symbols": symbols,
        "sym_info": by_name[".symtab"][1][7],
        "relas": relas,
        "bytes": len(blob),
    }


def decode_bl_target(word_idx: int, word: int) -> int:
    if (word & 0xFC000000) != 0x94000000:
        fail(f"word {word_idx}: 0x{word:08x} is not BL")
    imm26 = word & 0x03FFFFFF
    if imm26 & (1 << 25):
        imm26 -= 1 << 26
    return word_idx + imm26


def decode_mov64(words: list[int], idx: int, reg: int) -> int:
    w0, w1, w2, w3 = words[idx : idx + 4]
    if (w0 & 0xFFE0001F) != (0xD2800000 | reg):
        fail(f"movz x{reg} mismatch at word {idx}: 0x{w0:08x}")
    if (w1 & 0xFFE0001F) != (0xF2A00000 | reg):
        fail(f"movk lsl#16 x{reg} mismatch at word {idx + 1}: 0x{w1:08x}")
    if (w2 & 0xFFE0001F) != (0xF2C00000 | reg):
        fail(f"movk lsl#32 x{reg} mismatch at word {idx + 2}: 0x{w2:08x}")
    if (w3 & 0xFFE0001F) != (0xF2E00000 | reg):
        fail(f"movk lsl#48 x{reg} mismatch at word {idx + 3}: 0x{w3:08x}")
    return (
        ((w0 >> 5) & 0xFFFF)
        | (((w1 >> 5) & 0xFFFF) << 16)
        | (((w2 >> 5) & 0xFFFF) << 32)
        | (((w3 >> 5) & 0xFFFF) << 48)
    )


def decode_cmp_imm(word: int, rn: int) -> int | None:
    if (word & 0xFF8003FF) != (0xF100001F | (rn << 5)):
        return None
    shift = (word >> 22) & 1
    imm12 = (word >> 10) & 0xFFF
    return imm12 << (12 if shift else 0)


def decode_bcond(word: int) -> tuple[int, int] | None:
    if (word & 0xFF000010) != 0x54000000:
        return None
    cond = word & 0xF
    imm19 = (word >> 5) & 0x7FFFF
    if imm19 & (1 << 18):
        imm19 -= 1 << 19
    return cond, imm19


def decode_cbz(word: int) -> tuple[int, int] | None:
    if (word & 0xFF000000) != 0xB4000000:
        return None
    rt = word & 0x1F
    imm19 = (word >> 5) & 0x7FFFF
    if imm19 & (1 << 18):
        imm19 -= 1 << 19
    return rt, imm19


def verify_shim(
    obj: dict,
    sym_name: str,
    nparams: int,
    start_byte: int,
    rela_pair: list[tuple[int, int, int, int]],
    fuel: int = FUEL,
) -> tuple[int, int]:
    """Verify one per-export AAPCS64 shim and its two R_AARCH64 relocations."""
    words = obj["words"]
    w0 = start_byte // 4
    if nparams <= 5:
        expected_len = 48
        adrp_rel = 8
        if words[w0] != INSN_STP_FP_LR_PRE or words[w0 + 1] != INSN_MOV_FP_SP:
            fail(f"{sym_name}: short shim prologue mismatch")
        pos = w0 + 2
    else:
        frame = 16 + (((8 * (nparams - 5)) + 15) & -16)
        fp = (frame - 16) // 8
        expected_len = 4 * (14 + (nparams - 5))
        adrp_rel = 12 + 4 * (nparams - 5)
        if words[w0] != (0xD10003FF | (frame << 10)):
            fail(f"{sym_name}: long shim sub sp mismatch: 0x{words[w0]:08x}")
        if words[w0 + 1] != (0xA9007BFD | (fp << 15)):
            fail(f"{sym_name}: long shim stp fp/lr mismatch: 0x{words[w0 + 1]:08x}")
        if words[w0 + 2] != (0x910003FD | ((frame - 16) << 10)):
            fail(f"{sym_name}: long shim add fp mismatch: 0x{words[w0 + 2]:08x}")
        pos = w0 + 3
        for j in range(5, nparams):
            want_str = 0xF90003E0 | ((j - 5) << 10) | j
            if words[pos] != want_str:
                fail(f"{sym_name}: long shim arg spill x{j} mismatch: 0x{words[pos]:08x}")
            pos += 1

    if words[pos] != INSN_ADRP_X7_0:
        fail(f"{sym_name}: missing adrp x7, #0 at word {pos}: 0x{words[pos]:08x}")
    if words[pos + 1] != INSN_ADD_X7_X7_0:
        fail(f"{sym_name}: missing add x7, x7, #0 at word {pos + 1}: 0x{words[pos + 1]:08x}")

    r0, r1 = rela_pair
    if r0 != (start_byte + adrp_rel, 1, R_AARCH64_ADR_PREL_PG_HI21, 0):
        fail(f"{sym_name}: bad ADRP relocation {r0}")
    if r1 != (start_byte + adrp_rel + 4, 1, R_AARCH64_ADD_ABS_LO12_NC, 0):
        fail(f"{sym_name}: bad ADD relocation {r1}")

    got_fuel = decode_mov64(words, pos + 2, 16)
    if got_fuel != fuel:
        fail(f"{sym_name}: shim fuel={got_fuel}, want {fuel}")
    if words[pos + 6] != INSN_STR_X16_X7_8:
        fail(f"{sym_name}: missing str x16, [x7, #8]")
    bl_target = decode_bl_target(pos + 7, words[pos + 7])
    if bl_target < 0 or bl_target >= len(words) or words[bl_target] != INSN_STP_FP_LR_PRE:
        fail(f"{sym_name}: BL target word {bl_target} does not land on function prologue")
    if nparams <= 5:
        if words[pos + 8] != INSN_LDP_FP_LR_POST or words[pos + 9] != INSN_RET:
            fail(f"{sym_name}: short shim epilogue mismatch")
    else:
        frame = 16 + (((8 * (nparams - 5)) + 15) & -16)
        fp = (frame - 16) // 8
        if words[pos + 8] != (0xA9407BFD | (fp << 15)):
            fail(f"{sym_name}: long shim ldp mismatch")
        if words[pos + 9] != (0x910003FF | (frame << 10)):
            fail(f"{sym_name}: long shim add sp mismatch")
        if words[pos + 10] != INSN_RET:
            fail(f"{sym_name}: long shim ret mismatch")
    return expected_len, bl_target


def verify_exports_table(obj: dict, exports: list[tuple[str, int]], fuel: int = FUEL) -> list[int]:
    """Verify .data context, .symtab entries, shims, and .rela.text pairs."""
    data_fuel = struct.unpack_from("<Q", obj["data"], 8)[0]
    if data_fuel != fuel or obj["data"][:8] != bytes(8) or obj["data"][16:] != bytes(64):
        fail(f".data context malformed: fuel={data_fuel}")
    if obj["sym_info"] != 2:
        fail(f".symtab sh_info={obj['sym_info']}, want 2")
    syms = obj["symbols"]
    want_names = ["", "context", *[n for n, _ in exports]]
    if [s[0] for s in syms] != want_names:
        fail(f"symbols={[s[0] for s in syms]}, want {want_names}")
    ctx = syms[1]
    if ctx[1:] != (0x01, 2, 0, 80):
        fail(f"context symbol malformed: {ctx}")
    if len(obj["relas"]) != 2 * len(exports):
        fail(f"relocation count={len(obj['relas'])}, want {2 * len(exports)}")

    offset = 0
    targets = []
    for idx, (name, nparams) in enumerate(exports):
        sym = syms[2 + idx]
        shim_len, bl_target = verify_shim(
            obj, name, nparams, offset, obj["relas"][2 * idx : 2 * idx + 2], fuel
        )
        if sym != (name, 0x12, 1, offset, shim_len):
            fail(f"export {name} sym={sym}, want {(name, 0x12, 1, offset, shim_len)}")
        targets.append(bl_target)
        offset += shim_len
    return targets


def decode_windows(words: list[int]) -> list[dict]:
    """Scan .text for bounded AArch64 window checks and verify every branch lands on BRK #0."""
    found = []
    i = 0
    n = len(words)
    while i + 7 < n:
        bound = decode_cmp_imm(words[i], 10)
        if bound not in (512, 4096, 16384):
            i += 1
            continue
        b_hi = decode_bcond(words[i + 1])
        cbz = decode_cbz(words[i + 2])
        cmp_idx = words[i + 3] == 0xEB0A017F  # cmp x11, x10
        b_hs = decode_bcond(words[i + 4])
        if not (b_hi and b_hi[0] == 8 and cbz and cbz[0] == 9 and cmp_idx and b_hs and b_hs[0] == 2):
            i += 1
            continue

        trap_targets = [
            (i + 1) + b_hi[1],
            (i + 2) + cbz[1],
            (i + 4) + b_hs[1],
        ]
        pos = i + 5
        checked_width = 1
        if words[pos] == 0xCB0B014D:  # sub x13, x10, x11
            w_imm = decode_cmp_imm(words[pos + 1], 13)
            b_lo = decode_bcond(words[pos + 2])
            mask = TST_MASKS.get(words[pos + 3])
            b_ne = decode_bcond(words[pos + 4])
            if w_imm not in (2, 4, 8):
                fail(f"window at word {i}: invalid width imm {w_imm}")
            if not (b_lo and b_lo[0] == 3):
                fail(f"window at word {i}: missing b.lo")
            if mask != w_imm - 1:
                fail(f"window at word {i}: alignment mask {mask} != {w_imm - 1}")
            if not (b_ne and b_ne[0] == 1):
                fail(f"window at word {i}: missing b.ne after tst")
            trap_targets.append((pos + 2) + b_lo[1])
            trap_targets.append((pos + 4) + b_ne[1])
            checked_width = w_imm
            pos += 5

        access = ACCESS_INSNS.get(words[pos])
        if access is None:
            fail(f"window at word {i}: unexpected access word 0x{words[pos]:08x}")
        kind, width = access
        if width != checked_width:
            fail(f"window at word {i}: checked width {checked_width} != access width {width}")
        if words[pos + 1] != INSN_B_PLUS_2:
            fail(f"window at word {i}: missing b +2 before brk #0")
        trap_word = pos + 2
        if words[trap_word] != INSN_BRK_0:
            fail(f"window at word {i}: missing brk #0 at word {trap_word}")
        if any(t != trap_word for t in trap_targets):
            fail(f"window at word {i}: branch targets {trap_targets} do not all land on brk #0 at {trap_word}")
        found.append({"word": i, "kind": kind, "width": width, "bound": bound, "trapWord": trap_word})
        i = trap_word + 1
    return found


def decode_subregions(words: list[int]) -> list[dict]:
    """Verify kernel-subregion sequences trap to brk #0 on null/overflow before add x9, x9, x11."""
    found = []
    for i in range(len(words) - 8):
        cbz = decode_cbz(words[i])
        if not (cbz and cbz[0] == 9 and cbz[1] == 8):
            continue
        if words[i + 1] != 0xEB0A017F:  # cmp x11, x10
            continue
        b1 = decode_bcond(words[i + 2])
        if not (b1 == (8, 6) and words[i + 3] == 0xCB0B014D):  # b.hi +6; sub x13, x10, x11
            continue
        if words[i + 4] != 0xEB0D019F:  # cmp x12, x13
            continue
        b2 = decode_bcond(words[i + 5])
        if not (b2 == (8, 3) and words[i + 6] == 0x8B0B0129):  # b.hi +3; add x9, x9, x11
            continue
        if words[i + 7] != INSN_B_PLUS_2 or words[i + 8] != INSN_BRK_0:
            fail(f"subregion at word {i}: missing b +2; brk #0")
        found.append({"word": i, "trapWord": i + 8})
    return found


def check_no_callee_saved_clobber(words: list[int]) -> None:
    """Confirm no instruction in .text touches x19..x28 (basic AAPCS64 sanity)."""
    for idx, w in enumerate(words):
        # Check common data-processing/load Rd in bits [4:0] for non-branch instructions
        op0 = (w >> 25) & 0xF
        if op0 in (0b1000, 0b1001, 0b0101, 0b1101):
            # Exclude CMP/CMN/TST (Rd=31) and stores
            rd = w & 0x1F
            if 19 <= rd <= 28:
                fail(f"word {idx} (0x{w:08x}) writes callee-saved register x{rd}")


def run_all(compiler: pathlib.Path, outdir: pathlib.Path) -> dict:
    outdir.mkdir(parents=True, exist_ok=True)
    report: dict = {"compiler": str(compiler), "compilerSha256": sha256_file(compiler)}

    # 1. Single export
    one_src = "(ns a64one (:export [f]))\n(defn f [x :i64] :i64 (+ x 1))\n"
    res, one_obj = compile_fixture(compiler, outdir, "one", one_src)
    stdout = res.stdout.decode("utf-8", "replace")
    if ":target :aarch64-aiueos-kernel-v1" not in stdout or ":format :elf64-rel" not in stdout:
        fail(f"unexpected compile stdout: {stdout}")
    one = parse_elf64_aarch64(one_obj)
    verify_exports_table(one, [("f", 1)])
    check_no_callee_saved_clobber(one["words"])
    report["oneExport"] = {
        "sha256": sha256_file(one_obj),
        "bytes": one["bytes"],
        "textBytes": len(one["text"]),
    }

    # 2. Multi-export (2 exports, 8 exports max, plus 6-param / 8-param / mixed AAPCS64 shims)
    two_src = (
        "(ns a64two (:export [f g]))\n"
        "(defn f [x :i64] :i64 (+ x 1))\n"
        "(defn g [x :i64 y :i64] :i64 (* x y))\n"
    )
    _, two_obj = compile_fixture(compiler, outdir, "two", two_src, extra_args=["--artifact", "object"])
    two = parse_elf64_aarch64(two_obj)
    t2 = verify_exports_table(two, [("f", 1), ("g", 2)])
    if len(set(t2)) != 2:
        fail("two-export shims did not target distinct bodies")
    report["twoExports"] = {"sha256": sha256_file(two_obj), "bytes": two["bytes"], "relocs": len(two["relas"])}

    eight_exp_src = (
        "(ns a64eight (:export [f0 f1 f2 f3 f4 f5 f6 f7]))\n"
        + "".join(f"(defn f{i} [x :i64] :i64 (+ x {i}))\n" for i in range(8))
    )
    _, eight_exp_obj = compile_fixture(compiler, outdir, "eight-exports", eight_exp_src)
    eight_exp = parse_elf64_aarch64(eight_exp_obj)
    t8 = verify_exports_table(eight_exp, [(f"f{i}", 1) for i in range(8)])
    if len(set(t8)) != 8:
        fail("eight-export shims did not target 8 distinct bodies")
    report["eightExports"] = {"sha256": sha256_file(eight_exp_obj), "exports": 8, "relocs": len(eight_exp["relas"])}

    def params_src(ns: str, n: int) -> str:
        ps = " ".join(f"a{i} :i64" for i in range(n))
        body = "(+ " + " ".join(f"(* a{i} {i + 1})" for i in range(n)) + ")"
        return f"(ns {ns} (:export [f]))\n(defn f [{ps}] :i64 {body})\n"

    for label, n in [("sixParams", 6), ("eightParams", 8)]:
        _, p_obj = compile_fixture(compiler, outdir, label, params_src(label, n))
        p_elf = parse_elf64_aarch64(p_obj)
        verify_exports_table(p_elf, [("f", n)])
        check_no_callee_saved_clobber(p_elf["words"])
        report[label] = {"sha256": sha256_file(p_obj), "shimBytes": p_elf["symbols"][2][4]}

    mixed_src = (
        "(ns a64mixed (:export [f g]))\n"
        "(defn f [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64 a6 :i64 a7 :i64] :i64 (+ a0 a7))\n"
        "(defn g [x :i64 y :i64] :i64 (+ x y))\n"
    )
    _, mix_obj = compile_fixture(compiler, outdir, "mixed", mixed_src)
    mix = parse_elf64_aarch64(mix_obj)
    verify_exports_table(mix, [("f", 8), ("g", 2)])
    report["mixedParams"] = {"sha256": sha256_file(mix_obj), "relocs": len(mix["relas"])}

    # 3. Bounded window accesses (u8/u16/u32/u64 loads + stores at 512B, 4KiB, 16KiB + subregion)
    win512_src = (
        "(ns a64w512 (:export [ld8 st8 ld16 st16 ld32 st32 ld64 st64]))\n"
        "(defn ld8 [b :i64 n :i64 i :i64] :i64 (kernel-load-u8 b n i))\n"
        "(defn st8 [b :i64 n :i64 i :i64 v :i64] :i64 (kernel-store-u8 b n i v))\n"
        "(defn ld16 [b :i64 n :i64 i :i64] :i64 (kernel-load-u16 b n i))\n"
        "(defn st16 [b :i64 n :i64 i :i64 v :i64] :i64 (kernel-store-u16 b n i v))\n"
        "(defn ld32 [b :i64 n :i64 i :i64] :i64 (kernel-load-u32 b n i))\n"
        "(defn st32 [b :i64 n :i64 i :i64 v :i64] :i64 (kernel-store-u32 b n i v))\n"
        "(defn ld64 [b :i64 n :i64 i :i64] :i64 (kernel-load-u64 b n i))\n"
        "(defn st64 [b :i64 n :i64 i :i64 v :i64] :i64 (kernel-store-u64 b n i v))\n"
    )
    _, w512_obj = compile_fixture(compiler, outdir, "win512", win512_src)
    w512 = parse_elf64_aarch64(w512_obj)
    verify_exports_table(
        w512,
        [("ld8", 3), ("st8", 4), ("ld16", 3), ("st16", 4), ("ld32", 3), ("st32", 4), ("ld64", 3), ("st64", 4)],
    )
    w512_found = decode_windows(w512["words"])
    want_w512 = [
        ("load", 1, 512), ("store", 1, 512),
        ("load", 2, 512), ("store", 2, 512),
        ("load", 4, 512), ("store", 4, 512),
        ("load", 8, 512), ("store", 8, 512),
    ]
    got_w512 = [(w["kind"], w["width"], w["bound"]) for w in w512_found]
    if got_w512 != want_w512:
        fail(f"win512 decoded={got_w512}, want {want_w512}")
    report["windows512"] = {"sha256": sha256_file(w512_obj), "count": len(w512_found)}

    win_tiers_src = (
        "(ns a64tiers (:export [w4k w16k sub]))\n"
        "(defn w4k [b :i64 n :i64 i :i64 v :i64] :i64 (+ (kernel-load-u16-4k b n i) (kernel-store-u64-4k b n i v)))\n"
        "(defn w16k [b :i64 n :i64 i :i64 v :i64] :i64 (+ (kernel-load-u32-16k b n i) (kernel-store-u8-16k b n i v)))\n"
        "(defn sub [b :i64 n :i64] :i64 (let [s (kernel-subregion b n 16 64)] (kernel-load-u32 s 64 0)))\n"
    )
    _, wt_obj = compile_fixture(compiler, outdir, "win-tiers", win_tiers_src)
    wt = parse_elf64_aarch64(wt_obj)
    verify_exports_table(wt, [("w4k", 4), ("w16k", 4), ("sub", 2)])
    wt_found = decode_windows(wt["words"])
    got_wt = [(w["kind"], w["width"], w["bound"]) for w in wt_found]
    want_wt = [
        ("load", 2, 4096), ("store", 8, 4096),
        ("load", 4, 16384), ("store", 1, 16384),
        ("load", 4, 512),
    ]
    if got_wt != want_wt:
        fail(f"win-tiers decoded={got_wt}, want {want_wt}")
    subs = decode_subregions(wt["words"])
    if len(subs) != 1:
        fail(f"subregion count={len(subs)}, want 1")
    report["windowsTiersAndSubregion"] = {"sha256": sha256_file(wt_obj), "windows": len(wt_found), "subregions": len(subs)}

    # 4. AArch64 SMP Barriers: DMB ISH, DSB SY, ISB + ordering inside window driver
    barrier_src = (
        "(ns a64bar (:export [dmb dsb isb drv]))\n"
        "(defn dmb [] :i64 (kernel-dmb-ish))\n"
        "(defn dsb [] :i64 (kernel-dsb-sy))\n"
        "(defn isb [] :i64 (kernel-isb))\n"
        "(defn drv [b :i64 n :i64 v :i64] :i64\n"
        "  (let [a (kernel-store-u32 b n 0 v)\n"
        "        b1 (kernel-dmb-ish)\n"
        "        c (kernel-store-u8 b n 4 1)\n"
        "        b2 (kernel-dsb-sy)\n"
        "        b3 (kernel-isb)\n"
        "        d (kernel-load-u64 b n 8)]\n"
        "    (+ a (+ b1 (+ c (+ b2 (+ b3 d)))))))\n"
    )
    _, bar_obj = compile_fixture(compiler, outdir, "barriers", barrier_src)
    bar = parse_elf64_aarch64(bar_obj)
    verify_exports_table(bar, [("dmb", 0), ("dsb", 0), ("isb", 0), ("drv", 3)])
    ws = bar["words"]
    dmb_pos = [i for i, w in enumerate(ws) if w == INSN_DMB_ISH]
    dsb_pos = [i for i, w in enumerate(ws) if w == INSN_DSB_SY]
    isb_pos = [i for i, w in enumerate(ws) if w == INSN_ISB]
    if len(dmb_pos) != 2 or len(dsb_pos) != 2 or len(isb_pos) != 2:
        fail(f"barrier counts mismatch: dmb={dmb_pos} dsb={dsb_pos} isb={isb_pos}")
    for p in dmb_pos + dsb_pos + isb_pos:
        if ws[p + 1] != INSN_MOVZ_X9_0:
            fail(f"barrier at word {p} not followed by movz x9, #0 (got 0x{ws[p + 1]:08x})")
    if not (dmb_pos[0] < dsb_pos[0] < isb_pos[0]):
        fail(f"standalone barrier order wrong: {dmb_pos[0]}, {dsb_pos[0]}, {isb_pos[0]}")
    drv_wins = decode_windows(ws)
    if [(w["kind"], w["width"]) for w in drv_wins] != [("store", 4), ("store", 1), ("load", 8)]:
        fail(f"driver windows mismatch: {drv_wins}")
    if not (drv_wins[0]["word"] < dmb_pos[1] < drv_wins[1]["word"] < dsb_pos[1] < isb_pos[1] < drv_wins[2]["word"]):
        fail("driver barrier ordering violated")
    report["barriers"] = {
        "sha256": sha256_file(bar_obj),
        "dmbIsh": len(dmb_pos),
        "dsbSy": len(dsb_pos),
        "isb": len(isb_pos),
        "driverOrder": "store32 -> dmb-ish -> store8 -> dsb-sy -> isb -> load64",
    }

    # 5. x86_64 kernel-mfence + byte-identity check
    x86_mfence_src = "(ns x86mf (:export [mf]))\n(defn mf [] :i64 (kernel-mfence))\n"
    _, x86_mf_obj = compile_fixture(
        compiler, outdir, "x86-mfence", x86_mfence_src, target="x86_64-aiueos-kernel-v1"
    )
    x86_mf_bytes = x86_mf_obj.read_bytes()
    if bytes.fromhex("0faef031c0") not in x86_mf_bytes:
        fail("x86_64 kernel-mfence did not emit mfence; xor eax,eax (0f ae f0 31 c0)")
    _, x86_one_obj = compile_fixture(
        compiler, outdir, "x86-one", X86_ONE_SOURCE, target="x86_64-aiueos-kernel-v1"
    )
    x86_one_sha = sha256_file(x86_one_obj)
    if x86_one_sha != X86_ONE_SHA256:
        fail(f"x86_64 one-export byte identity regressed: {x86_one_sha} != {X86_ONE_SHA256}")
    report["x86MfenceAndByteIdentity"] = {
        "mfenceSha256": sha256_file(x86_mf_obj),
        "x86OneSha256": x86_one_sha,
    }

    # 5b. KOTOBA-1047 E7102 relief: 6..8-parameter private helpers, f32-min/f32-max, and bitwise shifts
    priv_src = (
        "(ns a64priv8 (:export [call_p6 call_p7 call_p8 win_p8 f32_priv8]))\n"
        "(defn- h6 [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64] :i64 (+ a0 a5))\n"
        "(defn- h7 [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64 a6 :i64] :i64 (+ a0 (+ a5 a6)))\n"
        "(defn- h8 [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64 a6 :i64 a7 :i64] :i64 (+ a0 (+ a5 (+ a6 a7))))\n"
        "(defn- wh8 [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 idx :i64 b :i64 n :i64] :i64 (+ a0 (kernel-load-u32 b n idx)))\n"
        "(defn- fh8 [a0 :f32 a1 :f32 a2 :f32 a3 :f32 a4 :f32 a5 :f32 a6 :f32 a7 :f32] :f32\n"
        "  (f32-max (f32-min a0 a1) (f32-max (f32-min a2 a3) (f32-max (f32-min a4 a5) (f32-min a6 a7)))))\n"
        "(defn call_p6 [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64] :i64 (h6 a0 a1 a2 a3 a4 a5))\n"
        "(defn call_p7 [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64 a6 :i64] :i64 (h7 a0 a1 a2 a3 a4 a5 a6))\n"
        "(defn call_p8 [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64 a6 :i64 a7 :i64] :i64 (h8 a0 a1 a2 a3 a4 a5 a6 a7))\n"
        "(defn win_p8 [b :i64 n :i64 idx :i64 k :i64] :i64 (wh8 k 1 2 3 4 idx b n))\n"
        "(defn f32_priv8 [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64 a6 :i64 a7 :i64] :i64\n"
        "  (f32-to-bits (fh8 (f32-from-bits a0) (f32-from-bits a1) (f32-from-bits a2) (f32-from-bits a3)\n"
        "                    (f32-from-bits a4) (f32-from-bits a5) (f32-from-bits a6) (f32-from-bits a7))))\n"
    )
    _, priv_obj = compile_fixture(compiler, outdir, "priv678", priv_src)
    priv_elf = parse_elf64_aarch64(priv_obj)
    verify_exports_table(priv_elf, [("call_p6", 6), ("call_p7", 7), ("call_p8", 8), ("win_p8", 4), ("f32_priv8", 8)])
    check_no_callee_saved_clobber(priv_elf["words"])
    pws = priv_elf["words"]
    # Verify ao-call 6..16-param sequences: sub sp,#S; (ldr x16,[sp,#...]; str x16,[sp,#k*8])*; bl; add sp,#S
    ao_calls = []
    for idx in range(len(pws) - 6):
        sz = ((pws[idx] >> 10) & 0xFFF) if (pws[idx] & 0xFFC003FF) == 0xD10003FF else 0
        if sz < 16 or (sz & 15): continue
        j, k = idx + 1, 0
        while j + 1 < len(pws) and (pws[j] & 0xFFC003FF) == 0xF94003F0 and pws[j + 1] == (0xF90003F0 | (k << 10)):
            k, j = k + 1, j + 2
        if k and sz == ((8 * k + 15) & -16) and j + 1 < len(pws) and (pws[j] & 0xFC000000) == 0x94000000 and pws[j + 1] == (0x910003FF | (sz << 10)):
            ao_calls.append(5 + k)
    if sorted(ao_calls) != [6, 7, 8, 8, 8]:
        fail(f"priv678 ao-call arities={ao_calls}, want [6, 7, 8, 8, 8]")
    # Verify fmin s0, s0, s1 (0x1E215800) and fmax s0, s0, s1 (0x1E214800) emitted for f32-min / f32-max
    if pws.count(0x1E215800) != 4 or pws.count(0x1E214800) != 3:
        fail(f"priv678 fmin/fmax counts mismatch: fmin={pws.count(0x1E215800)} fmax={pws.count(0x1E214800)}")
    report["privateHelpers678AndF32MinMax"] = {
        "sha256": sha256_file(priv_obj),
        "callArities": ao_calls,
        "fminS0": pws.count(0x1E215800),
        "fmaxS0": pws.count(0x1E214800),
    }

    # Bitwise shifts on both AArch64 (lslv/lsrv/asrv) and x86_64 (shl/shr/sar)
    shift_src = (
        "(ns sh (:export [shl ushr sshr]))\n"
        "(defn shl [x :i64 n :i64] :i64 (i64-shift-left x n))\n"
        "(defn ushr [x :i64 n :i64] :i64 (u64-shift-right x n))\n"
        "(defn sshr [x :i64 n :i64] :i64 (i64-shift-right x n))\n"
    )
    _, a64_sh_obj = compile_fixture(compiler, outdir, "a64-shifts", shift_src)
    a64_sh = parse_elf64_aarch64(a64_sh_obj)
    verify_exports_table(a64_sh, [("shl", 2), ("ushr", 2), ("sshr", 2)])
    shws = a64_sh["words"]
    if shws.count(0x9ACA2129) != 1 or shws.count(0x9ACA2529) != 1 or shws.count(0x9ACA2929) != 1:
        fail(f"a64 shift insns mismatch: lslv={shws.count(0x9ACA2129)} lsrv={shws.count(0x9ACA2529)} asrv={shws.count(0x9ACA2929)}")
    _, x86_sh_obj = compile_fixture(compiler, outdir, "x86-shifts", shift_src, target="x86_64-aiueos-kernel-v1")
    x86_sh_bytes = x86_sh_obj.read_bytes()
    for label, seq in [("shl", "48d3e0"), ("shr", "48d3e8"), ("sar", "48d3f8")]:
        if bytes.fromhex(seq) not in x86_sh_bytes:
            fail(f"x86_64 shifts missing {label} ({seq})")
    report["bitwiseShifts"] = {
        "a64Sha256": sha256_file(a64_sh_obj),
        "x86Sha256": sha256_file(x86_sh_obj),
    }

    # 6. Negative refusal checks
    nine_exports = (
        "(ns a64nine (:export [f0 f1 f2 f3 f4 f5 f6 f7 f8]))\n"
        + "".join(f"(defn f{i} [x :i64] :i64 (+ x {i}))\n" for i in range(9))
    )
    refusals = [
        ("nine-exports", nine_exports, "E7102", 1),
        ("zero-exports", "(ns a64zero)\n(defn- f [x :i64] :i64 x)\n", "E7102", 1),
        (
            "private-nine-params",
            "(ns p9priv (:export [f]))\n"
            "(defn- g [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64 a6 :i64 a7 :i64 a8 :i64] :i64 (+ a0 a8))\n"
            "(defn f [x :i64] :i64 (g x x x x x x x x x))\n",
            "E7102",
            1,
        ),
        (
            "f64-min-refused",
            "(ns badf64min (:export [f]))\n"
            "(defn f [x :i64] :i64 (f64-to-bits (f64-min (f64-from-bits x) (f64-from-bits x))))\n",
            "E7101",
            1,
        ),
        (
            "clojure-bit-shift-left-refused",
            "(ns badsh (:export [f]))\n"
            "(defn f [x :i64 n :i64] :i64 (bit-shift-left x n))\n",
            "E2101",
            1,
        ),
        (
            "nine-params",
            "(ns p9 (:export [f]))\n(defn f [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64 a6 :i64 a7 :i64 a8 :i64] :i64 a0)\n",
            "E2108",
            1,
        ),
        (
            "unrooted-base-u8",
            "(ns bad1 (:export [f]))\n(defn f [b :i64 n :i64 i :i64] :i64 (kernel-load-u8 (+ b 1) n i))\n",
            "E7106",
            1,
        ),
        (
            "unrooted-base-u64",
            "(ns bad2 (:export [f]))\n(defn f [b :i64 n :i64 i :i64 v :i64] :i64 (kernel-store-u64 (+ b 8) n i v))\n",
            "E7106",
            1,
        ),
        (
            "free-length-u16",
            "(ns bad3 (:export [f]))\n(defn f [b :i64 n :i64 i :i64 v :i64] :i64 (kernel-store-u16 b 16 i v))\n",
            "E7106",
            1,
        ),
        (
            "internal-export-call",
            "(ns bad4 (:export [f g]))\n(defn f [b :i64 n :i64] :i64 (kernel-load-u32 b n 0))\n"
            "(defn g [x :i64] :i64 (f x 4))\n",
            "E7106",
            1,
        ),
        (
            "tier-exceeded-literal",
            "(ns bad5 (:export [f]))\n(defn f [b :i64 n :i64] :i64 (let [s (kernel-subregion b n 0 1024)] (kernel-load-u32 s 1024 0)))\n",
            "E7108",
            1,
        ),
        (
            "invalid-window-width",
            "(ns bad6 (:export [f]))\n(defn f [b :i64 n :i64 i :i64] :i64 (kernel-load-u128 b n i))\n",
            "E2101",
            1,
        ),
        (
            "barrier-bad-arity",
            "(ns bad7 (:export [f]))\n(defn f [] :i64 (kernel-dmb-ish 1))\n",
            "E2103",
            1,
        ),
    ]
    refused_report = {}
    for name, src, code, rc in refusals:
        r, o = compile_fixture(compiler, outdir, f"ref-{name}", src, expected_rc=rc)
        msg = (r.stdout + r.stderr).decode("utf-8", "replace")
        if code not in msg or o.exists():
            fail(f"refusal {name}: want {code} and no output, got exists={o.exists()} msg={msg}")
        refused_report[name] = f"refused {code}"

    # CLI / flag / target refusals
    cli_refusals = [
        ("unsupported-artifact-image", ["compile", "one.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--artifact", "image", "--output", "bad-img.o"], "E7100", 2, "bad-img.o"),
        ("invalid-fuel-zero", ["compile", "one.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--output", "bad-fuel.o", "--fuel", "0"], "E7100", 2, "bad-fuel.o"),
        ("unsupported-flag", ["compile", "one.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--bogus", "1", "--output", "bad-flag.o"], "E1", 2, "bad-flag.o"),
        ("unsupported-target", ["compile", "one.kotoba", "--target", "aarch64-aiueos-kernel-v99", "--output", "bad-tgt.o"], "E2", 1, "bad-tgt.o"),
        ("existing-output", ["compile", "one.kotoba", "--target", "aarch64-aiueos-kernel-v1", "--output", "one.o"], "E7100", 2, None),
    ]
    for name, args, code, rc, forbidden in cli_refusals:
        r = run_compiler(compiler, outdir, args)
        msg = (r.stdout + r.stderr).decode("utf-8", "replace")
        if r.returncode != rc or code not in msg:
            fail(f"cli refusal {name}: rc={r.returncode} want {rc}, code={code}, msg={msg}")
        if forbidden and (outdir / forbidden).exists():
            fail(f"cli refusal {name}: wrote {forbidden}")
        refused_report[name] = f"refused {code} (exit {rc})"

    report["refusals"] = refused_report
    (outdir / "report.json").write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return report


def main() -> int:
    ap = argparse.ArgumentParser(description="Verify aarch64-aiueos-kernel-v1 ELF64 ET_REL objects.")
    ap.add_argument("--compiler", type=pathlib.Path, default=None, help="Path to native Amu compiler")
    ap.add_argument("--output", type=pathlib.Path, default=None, help="Output directory for fixtures and report.json")
    args = ap.parse_args()
    compiler = (args.compiler or default_compiler()).resolve()
    if not compiler.is_file():
        fail(f"compiler not found: {compiler}")

    cleanup = False
    if args.output is not None:
        outdir = args.output.resolve()
    else:
        outdir = pathlib.Path(tempfile.mkdtemp(prefix="amu-a64-obj-"))
        cleanup = True
    try:
        report = run_all(compiler, outdir)
        print("PASS_AIUEOS_AARCH64_OBJECT " + json.dumps(report, sort_keys=True))
        return 0
    finally:
        if cleanup:
            shutil.rmtree(outdir, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
