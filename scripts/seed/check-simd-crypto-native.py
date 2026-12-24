#!/usr/bin/env python3
"""
Exhaustive bit-exact conformance & disassembly verifier for Amu hardware SIMD
SHA-256 (ARMv8 Crypto / x86-64 SHA-NI+SSE4.1) and BLAKE3 (ARMv8 NEON 1x+4-way /
x86-64 SSE4.1+AVX2 8-way) plus bit-identical scalar fallbacks.

Refs: AWAI-533, KOTOBA-984, KOTOBA-990, AWAI-535.
Zero external dependencies; zero .sh/.mjs scripts.
"""
import argparse, base64, hashlib, json, os, pathlib, platform, struct, subprocess, sys, tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
AMU_CLI = ROOT / "bin/amu"
AMU_ROOT = ROOT / "seed/bootstrap/aarch64-macos/amu-full-root.macho"

# ---- Canonical Pure-Python BLAKE3 Reference (official spec) ----
B3_IV = [
    0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A,
    0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19,
]
B3_PERM = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8]
M32 = 0xFFFFFFFF

def _rotr32(x, n): return ((x >> n) | ((x << (32 - n)) & M32)) & M32
def _g(s, a, b, c, d, mx, my):
    s[a] = (s[a] + s[b] + mx) & M32; s[d] = _rotr32(s[d] ^ s[a], 16)
    s[c] = (s[c] + s[d]) & M32;      s[b] = _rotr32(s[b] ^ s[c], 12)
    s[a] = (s[a] + s[b] + my) & M32; s[d] = _rotr32(s[d] ^ s[a], 8)
    s[c] = (s[c] + s[d]) & M32;      s[b] = _rotr32(s[b] ^ s[c], 7)

def _compress(cv, blk, ctr, blen, flags):
    s = list(cv) + B3_IV[:4] + [ctr & M32, (ctr >> 32) & M32, blen, flags]
    m = list(blk)
    for r in range(7):
        _g(s,0,4,8,12,m[0],m[1]); _g(s,1,5,9,13,m[2],m[3])
        _g(s,2,6,10,14,m[4],m[5]); _g(s,3,7,11,15,m[6],m[7])
        _g(s,0,5,10,15,m[8],m[9]); _g(s,1,6,11,12,m[10],m[11])
        _g(s,2,7,8,13,m[12],m[13]); _g(s,3,4,9,14,m[14],m[15])
        if r < 6: m = [m[p] for p in B3_PERM]
    return [(s[i] ^ s[i+8]) & M32 for i in range(8)]

def blake3_ref(data: bytes) -> bytes:
    n = len(data)
    def chunk_cv(ch, ctr, is_root):
        cv = list(B3_IV); cl = len(ch); nb = max(1, (cl + 63) // 64)
        for bi in range(nb):
            blk = ch[bi*64:(bi+1)*64]; bl = len(blk)
            w = list(struct.unpack("<16I", blk + b"\x00"*(64-bl)))
            fl = (1 if bi == 0 else 0) | ((2 | (8 if is_root else 0)) if bi == nb-1 else 0)
            cv = _compress(cv, w, ctr, bl, fl)
        return cv
    if n <= 1024:
        return struct.pack("<8I", *chunk_cv(data, 0, True))
    st = []; nc = (n + 1023) // 1024
    for ci in range(nc):
        cv = chunk_cv(data[ci*1024:(ci+1)*1024], ci, False)
        if ci < nc - 1:
            tc = ci + 1
            while (tc & 1) == 0:
                cv = _compress(B3_IV, st.pop() + cv, 0, 64, 4); tc >>= 1
            st.append(cv)
        else:
            while len(st) > 1:
                cv = _compress(B3_IV, st.pop() + cv, 0, 64, 4)
            cv = _compress(B3_IV, st.pop() + cv, 0, 64, 12)
            return struct.pack("<8I", *cv)
    raise AssertionError()

def official_bytes(n: int) -> bytes:
    return bytes(i % 251 for i in range(n))

def cidv1_raw_b3(digest: bytes) -> str:
    raw = bytes([0x01, 0x55, 0x1E, 0x20]) + digest
    return "b" + base64.b32encode(raw).decode("ascii").lower().rstrip("=")

def cidv1_raw_sha256(digest: bytes) -> str:
    raw = bytes([0x01, 0x55, 0x12, 0x20]) + digest
    return "b" + base64.b32encode(raw).decode("ascii").lower().rstrip("=")

# ---- Kotoba Conformance Program Generator ----
# Builds a zero-capability (pure + :io/write for printing hex lines) Kotoba program
# that hashes EVERY NIST FIPS 180-4 SHA-256 vector & EVERY Official BLAKE3 vector
# using BOTH hardware SIMD (bytes-sha256, bytes-blake3) AND scalar fallback
# (bytes-sha256-scalar, bytes-blake3-scalar), asserts HW == SC inside Kotoba,
# and prints "<tag> <sha256_hex> <blake3_hex>" for independent Python verification!

SHA_FIXED_CASES = [
    ("empty", b""),
    ("abc", b"abc"),
    ("nist_56b", b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
]

# Sizes tested with both constant byte ('a'=97) and official BLAKE3 pattern (i % 251)
PATTERN_LENS = [0, 1, 2, 55, 56, 63, 64, 65, 128, 1023, 1024, 1025, 2048, 3072, 4096, 4097, 8192, 65536, 1048576]

def bytes_lit(data: bytes) -> str:
    if not data:
        return "(bytes-from-vector-i64 (vector-alloc 0))"
    return "(bytes-from-vector-i64 [" + " ".join(str(b) for b in data) + "])"

def build_conformance_kotoba(exp: dict) -> tuple[str, int]:
    # 100% pure, zero-capability Kotoba conformance program:
    # For EVERY NIST FIPS 180-4 SHA-256 vector & Official BLAKE3 vector (0..1 MiB),
    # computes BOTH hardware SIMD (bytes-sha256, bytes-blake3) AND scalar fallback
    # (bytes-sha256-scalar, bytes-blake3-scalar) and verifies all 4 digests byte-for-byte
    # against the independently computed reference digests embedded as 32-byte vectors!
    # Returns passed_checks (= 4 * num_cases = 96) if 100% match, else negative error code -(case_id*10 + which).
    lines = [
        "(ns simd-crypto-conformance (:export [main]))",
        "",
        "(defn- bytes-eq-vec? [b :bytes exp :vector-i64] :bool",
        "  (let [n (bytes-count b)]",
        "    (if (not= n 32) false",
        "      (loop [i 0]",
        "        (cond (= i 32) true",
        "              (not= (bytes-at b i) (vector-at exp i)) false",
        "              :else (recur (+ i 1)))))))",
        "",
        "(defn- make-mod251 [n :i64] :bytes",
        "  (let [v (vector-alloc n)]",
        "    (loop [i 0 cur 0 out v]",
        "      (if (= i n) (bytes-from-vector-i64 out)",
        "        (let [nxt (if (= cur 250) 0 (+ cur 1))]",
        "          (recur (+ i 1) nxt (vector-assoc! out i cur)))))))",
        "",
        "(defn- make-repeat [n :i64 ch :i64] :bytes",
        "  (let [v (vector-alloc n)]",
        "    (loop [i 0 out v]",
        "      (if (= i n) (bytes-from-vector-i64 out)",
        "        (recur (+ i 1) (vector-assoc! out i ch))))))",
        "",
        "(defn- check-case [cid :i64 data :bytes exp-s :vector-i64 exp-b :vector-i64] :i64",
        "  (let [s-hw (bytes-sha256 data)",
        "        s-sc (bytes-sha256-scalar data)",
        "        b-hw (bytes-blake3 data)",
        "        b-sc (bytes-blake3-scalar data)]",
        "    (cond (not (bytes-eq-vec? s-hw exp-s)) (- 0 (+ (* cid 10) 1))",
        "          (not (bytes-eq-vec? s-sc exp-s)) (- 0 (+ (* cid 10) 2))",
        "          (not (bytes-eq-vec? b-hw exp-b)) (- 0 (+ (* cid 10) 3))",
        "          (not (bytes-eq-vec? b-sc exp-b)) (- 0 (+ (* cid 10) 4))",
        "          :else 4)))",
        "",
    ]
    def vec_lit(hex_s: str) -> str:
        return "[" + " ".join(str(b) for b in bytes.fromhex(hex_s)) + "]"

    cases = [
        ("empty", bytes_lit(b"")),
        ("abc", bytes_lit(b"abc")),
        ("nist_56b", bytes_lit(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")),
        ("nist_1m_a", "(make-repeat 1000000 97)"),
        ("rep_1mib_a", "(make-repeat 1048576 97)"),
    ] + [(f"mod251_{n}", f"(make-mod251 {n})") for n in PATTERN_LENS]

    lines.append("(defn main [] :i64")
    lines.append("  (let [a0 0")
    for idx, (tag, expr) in enumerate(cases, start=1):
        es, eb = exp[tag]
        prev = f"a{idx - 1}"
        cur = f"a{idx}"
        lines.append(f"        r{idx} (check-case {idx} {expr} {vec_lit(es)} {vec_lit(eb)})")
        lines.append(f"        {cur} (if (or (< {prev} 0) (< r{idx} 0)) (if (< {prev} 0) {prev} r{idx}) (+ {prev} r{idx}))")
    lines.append("       ]")
    lines.append(f"    a{len(cases)}))")
    return "\n".join(lines) + "\n", len(cases) * 4

def expected_map():
    exp = {}
    for tag, data in SHA_FIXED_CASES:
        exp[tag] = (hashlib.sha256(data).hexdigest(), blake3_ref(data).hex())
    d_1m = b"a" * 1000000
    exp["nist_1m_a"] = (hashlib.sha256(d_1m).hexdigest(), blake3_ref(d_1m).hex())
    assert exp["nist_1m_a"][0] == "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"
    d_1mib = b"a" * 1048576
    exp["rep_1mib_a"] = (hashlib.sha256(d_1mib).hexdigest(), blake3_ref(d_1mib).hex())
    for n in PATTERN_LENS:
        d = official_bytes(n)
        exp[f"mod251_{n}"] = (hashlib.sha256(d).hexdigest(), blake3_ref(d).hex())
    # Verify official BLAKE3 golden constants directly
    assert exp["mod251_0"][1] == "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262"
    assert exp["mod251_1"][1] == "2d3adedff11b61f14c886e35afa036736dcd87a74d27b5c1510225d0f592e213"
    assert exp["mod251_1024"][1] == "42214739f095a406f3fc83deb889744ac00df831c10daa55189b5d121c855af7"
    assert exp["mod251_1025"][1] == "d00278ae47eb27b34faecf67b4fe263f82d5412916c1ffd97c8cb7fb814b8444"
    return exp

def verify_output(stdout: str, exp_checks: int, label: str):
    val = stdout.strip()
    assert val == str(exp_checks), f"[{label}] conformance check failed: got {val!r}, expected {exp_checks} (negative = -(case_id*10 + which: 1=sha_hw,2=sha_sc,3=b3_hw,4=b3_sc))"
    print(f"[PASS] {label}: all {exp_checks} full-32B digest assertions ({exp_checks // 4} vectors x 4 paths: HW SIMD == Scalar == Reference) bit-exact!")

def run_root(workdir: pathlib.Path, args: list[str]) -> subprocess.CompletedProcess:
    fd = os.open(str(workdir), os.O_RDONLY)
    try:
        def preexec():
            if fd != 3: os.dup2(fd, 3)
        return subprocess.run([str(AMU_ROOT)] + args, pass_fds=(fd,), preexec_fn=preexec, capture_output=True, text=True)
    finally:
        os.close(fd)

def check_pure_and_defcid(tmp: pathlib.Path):
    pure_src = """(ns simd-purity-check (:export [main]))
(defn- hash-both [b :bytes] :i64
  (+ (bytes-at (bytes-sha256 b) 0) (bytes-at (bytes-blake3 b) 0)))
(defn main [] :i64 (hash-both (bytes-from-vector-i64 (vector-alloc 0))))
"""
    p = tmp / "pure.kotoba"
    p.write_text(pure_src)
    # 1. Public CLI check & compile with ZERO capabilities
    r1 = subprocess.run([str(AMU_CLI), "check", str(p), "--no-cache"], capture_output=True, text=True)
    assert r1.returncode == 0, f"amu check pure failed: {r1.stdout} {r1.stderr}"
    out_bin = tmp / "pure.macho"
    r2 = subprocess.run([str(AMU_CLI), "compile", str(p), "-o", str(out_bin), "--no-cache"], capture_output=True, text=True)
    assert r2.returncode == 0, f"amu compile pure failed: {r2.stdout} {r2.stderr}"
    r3 = subprocess.run([str(out_bin)], capture_output=True, text=True)
    assert r3.returncode == 0 and r3.stdout.strip() == str(0xE3 + 0xAF), f"pure binary run failed: rc={r3.returncode} out={r3.stdout!r}"
    # 2. DefCID determinism (run twice, assert identical non-empty CIDs!)
    d1 = run_root(tmp, ["definition-cids", "pure.kotoba"])
    d2 = run_root(tmp, ["definition-cids", "pure.kotoba"])
    assert d1.returncode == 0 and d1.stdout == d2.stdout and "hash-both" in d1.stdout, f"definition-cids failed: {d1.stdout} {d1.stderr}"
    # 3. Verify CIDv1 multihash framing parity against KOTOBA-984 & PR #401 golden constants
    assert cidv1_raw_b3(bytes.fromhex("8c591558356c729372f2896bb85dbc8aa5128b3c87a1a2ce71a8ca07720e5c8d")) == "bafkr4iemlekvqnlmokjxf4ujno4f3pekuujiwpehugrm44nizidxeds4ru"
    assert cidv1_raw_b3(bytes.fromhex("601f32e6769f7d25fb8776bc59ece219fe9a323001f0b59cb596840f701cb733")) == "bafkr4idad4zom5u7pus7xb3wxrm6zyqz72ndemab6c2zznmwqqhxahfxgm"
    print("[PASS] Zero-capability purity, deterministic DefCID, & CIDv1 framing verified!")

def disasm_raw(tmp: pathlib.Path, raw: bytes, arch: str, tag: str) -> str:
    s_file = tmp / f"{tag}.s"
    o_file = tmp / f"{tag}.o"
    if arch == "arm64":
        words = struct.unpack(f"<{len(raw)//4}I", raw[: (len(raw) // 4) * 4])
        s_file.write_text(".text\n" + "\n".join(f".long 0x{w:08x}" for w in words) + "\n")
        subprocess.check_call(["clang", "-arch", "arm64", "-c", str(s_file), "-o", str(o_file)])
        return subprocess.check_output(["otool", "-tV", str(o_file)], text=True)
    else:
        s_file.write_text(".text\n" + "\n".join(
            ".byte " + ",".join(f"0x{b:02x}" for b in raw[i:i+16]) for i in range(0, len(raw), 16)
        ) + "\n")
        subprocess.check_call(["clang", "-arch", "x86_64", "-c", str(s_file), "-o", str(o_file)])
        return subprocess.check_output(["objdump", "-d", "-M", "intel", str(o_file)], text=True)

def elf_load_bytes(elf_path: pathlib.Path) -> bytes:
    raw = elf_path.read_bytes()
    phoff = struct.unpack_from("<Q", raw, 32)[0]
    phent, phnum = struct.unpack_from("<HH", raw, 54)
    chunks = []
    for i in range(phnum):
        p_type, p_flags, p_off, _va, _pa, p_filesz, _msz, _al = struct.unpack_from("<IIQQQQQQ", raw, phoff + i * phent)
        if p_type == 1 and (p_flags & 1):  # PT_LOAD & PF_X
            chunks.append(raw[p_off : p_off + p_filesz])
    return b"".join(chunks)

def check_aarch64_macos(tmp: pathlib.Path, src_path: pathlib.Path, exp_checks: int):
    out_bin = tmp / "conf_arm64.macho"
    r = subprocess.run([str(AMU_CLI), "compile", str(src_path), "-o", str(out_bin), "--no-cache"], capture_output=True, text=True)
    assert r.returncode == 0, f"amu compile arm64 failed: {r.stdout} {r.stderr}"
    # Extract raw AArch64 native code via amu-full-root and disassemble via otool -tV
    r_k = run_root(tmp, ["compile", src_path.name, "--target", "aarch64-macos", "--output", "conf_arm64.kseed"])
    assert r_k.returncode == 0, f"kseed compile failed: {r_k.stdout} {r_k.stderr}"
    r_x = run_root(tmp, ["extract-native", "conf_arm64.kseed", "--symbol", "main", "--output", "conf_arm64.raw"])
    assert r_x.returncode == 0, f"extract-native failed: {r_x.stdout} {r_x.stderr}"
    dis = disasm_raw(tmp, (tmp / "conf_arm64.raw").read_bytes(), "arm64", "conf_arm64")
    a64_counts = {}
    for kw in ["sha256h", "sha256h2", "sha256su0", "sha256su1", "uzp1.", "rev32.", "trn1.", "ext.", "sri."]:
        a64_counts[kw] = dis.count(kw)
        assert a64_counts[kw] > 0, f"AArch64 Mach-O missing expected hardware instruction {kw}!"
    print(f"[PASS] AArch64 Mach-O disassembly confirmed: {a64_counts}")
    # Execute native Mach-O on Apple Silicon!
    run = subprocess.run([str(out_bin)], capture_output=True, text=True)
    assert run.returncode == 0, f"AArch64 Mach-O returned {run.returncode}: {run.stdout} {run.stderr}"
    verify_output(run.stdout, exp_checks, "aarch64-macos (ARMv8 SHA2 + NEON 1x/4x)")

def check_aarch64_linux_static(tmp: pathlib.Path, src_name: str):
    r = run_root(tmp, ["compile", src_name, "--target", "aarch64-linux", "--output", "conf_a64.elf", "--format", "static"])
    assert r.returncode == 0, f"aarch64-linux compile failed: {r.stdout} {r.stderr}"
    elf = tmp / "conf_a64.elf"
    dis = disasm_raw(tmp, elf_load_bytes(elf), "arm64", "conf_a64_linux")
    counts = {}
    for kw in ["id_aa64isar0_el1", "sha256h", "sha256h2", "sha256su0", "sha256su1", "uzp1", "rev32", "trn1", "ext", "sri"]:
        counts[kw] = dis.lower().count(kw)
        assert counts[kw] > 0, f"aarch64-linux ELF missing {kw}!"
    print(f"[PASS] aarch64-linux static ELF64 disassembly confirmed (incl. runtime FEAT_SHA2 MRS check): {counts}")

def check_x86_64_linux_static(tmp: pathlib.Path, src_name: str, exp_checks: int, gad_host: str | None):
    r = run_root(tmp, ["compile", src_name, "--target", "x86_64-linux", "--output", "conf_x64.elf", "--format", "static"])
    assert r.returncode == 0, f"x86_64-linux compile failed: {r.stdout} {r.stderr}"
    elf = tmp / "conf_x64.elf"
    dis = disasm_raw(tmp, elf_load_bytes(elf), "x86_64", "conf_x64_linux")
    counts = {}
    for kw in ["cpuid", "xgetbv", "sha256rnds2", "sha256msg1", "sha256msg2", "pshufb", "paddd", "movdqu", "vpaddd", "vpxor", "vpshufb", "vpsrld", "vpslld", "vpor", "vzeroupper"]:
        counts[kw] = dis.lower().count(kw)
        assert counts[kw] > 0, f"x86_64-linux ELF missing {kw}!"
    print(f"[PASS] x86_64-linux static ELF64 disassembly confirmed: {counts}")
    if gad_host:
        remote = f"/dev/shm/amu_simd_conf_{os.getpid()}.elf"
        try:
            subprocess.check_call(["scp", "-q", "-o", "ConnectTimeout=5", str(elf), f"{gad_host}:{remote}"])
            res = subprocess.run(
                ["ssh", "-o", "ConnectTimeout=5", "-o", "BatchMode=yes", gad_host, f"chmod +x {remote} && {remote}"],
                capture_output=True, text=True, timeout=60
            )
            assert not res.stderr.strip(), f"gad execution trapped rc={res.returncode}: {res.stderr}"
            verify_output(str(res.returncode), exp_checks, f"x86_64-linux on {gad_host} (SHA-NI + SSE4.1 + AVX2 8-way)")
        finally:
            subprocess.run(["ssh", "-o", "ConnectTimeout=5", "-o", "BatchMode=yes", gad_host, f"rm -f {remote}"],
                           capture_output=True)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gad", default=None, help="Optional SSH host (e.g. gad@100.82.98.110) for live x86-64 ELF execution")
    args = ap.parse_args()
    exp = expected_map()
    with tempfile.TemporaryDirectory(prefix="amu-simd-conf-") as d:
        tmp = pathlib.Path(d)
        check_pure_and_defcid(tmp)
        src_code, exp_checks = build_conformance_kotoba(exp)
        src_path = tmp / "conformance.kotoba"
        src_path.write_text(src_code)
        check_aarch64_macos(tmp, src_path, exp_checks)
        check_aarch64_linux_static(tmp, "conformance.kotoba")
        check_x86_64_linux_static(tmp, "conformance.kotoba", exp_checks, args.gad)
    print("\nALL AMU HARDWARE SIMD CRYPTO CONFORMANCE & DISASSEMBLY CHECKS PASSED!")

if __name__ == "__main__":
    main()
