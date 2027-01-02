"""Regression tests for fuzz/differential/a64box.py vector helpers (incl. slot 26 / +208 assoc_in_place)."""
import pathlib
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import a64box  # noqa: E402


def _call_slot26_code(index_imm, value_imm):
    """ARM64 stub: alloc(x7, 3) -> v; assoc_in_place(x7, v, index_imm, value_imm) -> v2;
    fail (exit 1) if v2 != v; return at(x7, v, index_imm) in x0.
    Uses movz/movn encoding for small signed immediates.
    """
    def mov_imm(rd, val):
        if val >= 0:
            return 0xD2800000 | ((val & 0xFFFF) << 5) | rd
        return 0x92800000 | (((~val) & 0xFFFF) << 5) | rd

    return struct.pack(
        "<21I",
        0xA9BE7BFD,  # stp x29, x30, [sp, #-32]!
        0xF9000BF3,  # str x19, [sp, #16]
        0xAA0703E0,  # mov x0, x7
        0xD2800061,  # mov x1, #3
        0xF9406410,  # ldr x16, [x0, #200] (slot 25: alloc)
        0xD63F0200,  # blr x16
        0xAA0003F3,  # mov x19, x0
        0xAA0703E0,  # mov x0, x7
        0xAA1303E1,  # mov x1, x19
        mov_imm(2, index_imm),
        mov_imm(3, value_imm),
        0xF9406810,  # ldr x16, [x0, #208] (slot 26: assoc_in_place)
        0xD63F0200,  # blr x16
        0xEB13001F,  # cmp x0, x19 (must return same handle in place)
        0x54000040,  # b.eq +8
        0xD4200020,  # brk #1
        0xAA0703E0,  # mov x0, x7
        0xAA1303E1,  # mov x1, x19
        mov_imm(2, index_imm),
        0xF9405810,  # ldr x16, [x0, #176] (slot 22: at)
        0xD63F0200,  # blr x16
    ) + struct.pack("<3I", 0xF9400BF3, 0xA8C27BFD, 0xD65F03C0)


class A64BoxTests(unittest.TestCase):
    def test_helper_layout_and_slot26_wired(self):
        words = a64box.START + a64box.HELPERS
        self.assertLessEqual(len(words) * 4, a64box.ROOM)
        self.assertEqual(a64box.ASSOC_IN_PLACE, 276)
        self.assertEqual(a64box.HELPERS[-1], 0xD65F03C0)  # ret
        elf_bytes = a64box.elf(struct.pack("<I", 0xD65F03C0), 0, 1000)
        # ctx starts right after page-aligned text
        at = 4096
        end = at + a64box.ROOM + 4 + (-(a64box.ROOM + 4)) % 4096
        ctx26 = struct.unpack_from("<Q", elf_bytes, end + 26 * 8)[0]
        ctx_none = struct.unpack_from("<Q", elf_bytes, end + 0 * 8)[0]
        self.assertNotEqual(ctx26, ctx_none)
        self.assertEqual(ctx26, a64box.CODE + at + a64box.ASSOC_IN_PLACE)

    @unittest.skipUnless(shutil.which("qemu-aarch64-static"), "qemu-aarch64-static unavailable")
    def test_assoc_in_place_mutates_and_traps_oob(self):
        with tempfile.TemporaryDirectory() as td:
            def run_case(name, idx, val):
                p = pathlib.Path(td) / name
                p.write_bytes(a64box.elf(_call_slot26_code(idx, val), 0, 1000))
                p.chmod(0o755)
                return subprocess.run(["qemu-aarch64-static", str(p)], capture_output=True, timeout=10)

            ok = run_case("ok", 1, 77)
            self.assertEqual(ok.returncode, 0, ok.stderr)
            result, _fuel = struct.unpack("<2q", ok.stdout)
            self.assertEqual(result, 77)

            neg = run_case("oob_neg", -1, 99)
            self.assertEqual(neg.returncode, -5)  # SIGTRAP from brk #0

            hi = run_case("oob_hi", 3, 99)
            self.assertEqual(hi.returncode, -5)  # SIGTRAP from brk #0


if __name__ == "__main__":
    unittest.main()
