#!/usr/bin/env python3
"""Route B2 for the kusanagi engine's kernels (ADR 0375; kusanagi amu-spirv-engine-abi): tools/gpu_kernels_v2.kotoba's
kir2-eng-* kernels with the engine's buffer ABI (0 W weight bytes, 1 A f32 arena, 2 P = 16 u32 fields a..q, the
same fields as the engine's Metal kernels mvq / mv2 / mv_bf16, rms1, swiglu, embq and argmax), built in the image's
own process and dispatched through tools/b2/93-engine-dispatch.kotoba on the device the ICD gives. GPU hosts only
(gad: RADV on the Radeon 8060S, GFX1151).

  check-b2-engine-kernels.py cpu --compiler F.elf --output OUT        (any x86_64 Linux: the CI job b2-route)
  check-b2-engine-kernels.py gpu --compiler F.elf --model M.gguf --model-sha256 HEX --output OUT [--reps N]   (gad)

Both modes build the unit (MANIFEST without 90-vk-probe, then 92-dispatch and 93-engine-dispatch, then the KIR v2
builder without its ns lines) with --format b2 and run `image modules`, which writes every engine kernel's SPIR-V
without Vulkan; each module's bytes must equal MODULES below (the modules gpu mode ran on RADV), and spirv-val
(--target-env vulkan1.1) must accept them where it is installed. gpu mode then runs:

Two plans, each one command buffer of dispatches with compute-to-compute barriers between them:
* kernels: synthetic tensors (fixed seed) for every dtype the engine's matvec takes (Q8_0, Q4_K, Q5_K, Q6_K, BF16):
  mv of 67 rows of 512, mv2 (two tokens, field h), mv with flag e = 2 (adds into y), emb with the token as field b
  and as the u32 word at e; rms1 (two tokens, field b), swiglu (two tokens), argmax (a tie, and the remap of an
  index >= i to index - i + j);
* model: real tensors of the GGUF read in place (W is the tensor data from the GGUF's data offset through
  blk.0.ssm_out.weight, so P.a is the tensor's own offset): token_embd (Q6_K) emb of one token, blk.0's attn_norm
  rms1, attn_qkv (Q5_K), attn_gate (Q4_K), ssm_alpha and ssm_beta (Q8_0), ssm_out (Q5_K, adding into a copy of the
  embedding), post_attention_norm rms1, ffn_gate and ffn_up (Q4_K), swiglu, ffn_down (Q6_K, adding into another
  copy), output_norm rms1, the tied output matvec over all 248320 rows of token_embd (Q6_K) and argmax. This is a
  slice of kernels on the model's tensors with the model's shapes; blk.0 (a Gated DeltaNet layer) is run as the engine
  runs it at position 0 (dnf with zero recurrent and conv state, its output into ssm_out), the FFN and the head follow
  it, but layers 1 .. 31 are not run (the full model is kusanagi's s-vulkan check).
* qkr, attd and dnf (synthetic, in the kernels plan): two tokens at positions 5 and 6 (qkr: q/k norm, RoPE, the cache
  rows), two tokens seeing 38 and 39 cached positions (attd), and one DeltaNet step of 32 value heads with random
  state (dnf: y, the state written and the conv state written).
* mm and dnfn (synthetic, in the kernels plan): the batched prompt kernels. mm (ids 21 .. 24, Q8_0 / Q4_K / Q5_K /
  Q6_K) is mv for up to 16 tokens in one dispatch (field d the token count, x and y of token j at j times field h; a
  workgroup per 16 rows, each weight block decoded once for every token): 16 tokens, and 5 tokens with e = 2 (adds
  into y). dnfn (id 26) is dnf for field o tokens in one dispatch (token stride field n, the recurrent state in
  registers across the tokens): 3 tokens against the f64 reference, and bitwise against the same 3 tokens through dnf
  one dispatch per token.

Oracle: an f64 reference here (GGUF's dequantization of each dtype, then the kernel's arithmetic) on the same inputs
the GPU read; every stage is checked against the GPU's own input to it (the arena after the run), all rows where a
stage has at most 130, else 128 rows from a fixed seed plus the first and last; argmax over all of the GPU's logits.
Bounds: matvec |gpu - ref| <= 1e-4 sum|w x| + 1e-6, emb 1e-6 |ref| + 1e-7, rms1 and swiglu 2e-5 |ref| + 1e-6.

Bench: the model plan is submitted --reps more times (CLOCK_MONOTONIC in the image around vkQueueSubmit ..
vkQueueWaitIdle), and a plan of the output matvec alone; plans "batched" time mv for 1 and 16 tokens against mm for
16 (ffn_gate's shape, Q4_K, and ffn_down's, Q6_K) and dnf for 16 tokens against dnfn and attd; the raw per-run
nanoseconds go to OUT/bench.json.
"""
import argparse
import hashlib
import json
import os
import platform
import random
import statistics
import struct
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
B2 = ROOT / "tools/b2"
NS = "(ns g (:export [main]))\n"
# spirv_to_wgsl: 93-engine-dispatch's `image wgsl` (ADR 0379) translates the same modules
KERNEL_MODULES = ["tools/spirv_encode.kotoba", "tools/gpu_kernel_kir2.kotoba", "tools/gpu_kernels_v2.kotoba", "tools/spirv_to_wgsl.kotoba"]
PROGRAM = ["tools/b2/92-dispatch.kotoba", "tools/b2/93-engine-dispatch.kotoba"]
ICD_JSON = "/usr/share/vulkan/icd.d/radeon_icd.json"
LIBVULKAN = ["/usr/lib/x86_64-linux-gnu/libvulkan.so.1", "/lib/x86_64-linux-gnu/libvulkan.so.1"]
# engine kernel ids (kusanagi engine/src/kusanagi/engine/kernels.kotoba)
MV = {8: 0, 12: 1, 13: 2, 14: 3, 30: 18}
MV2 = {8: 14, 12: 15, 13: 16, 14: 17, 30: 19}
EMB = {8: 4, 12: 5, 13: 6, 14: 7}
MM = {8: 21, 12: 22, 13: 23, 14: 24}
RMS1, SWIGLU, DNF, QKR, ATTD, ARGMAX, DNFN = 8, 9, 10, 11, 12, 13, 26
SPAN = {8: (32, 34), 12: (256, 144), 13: (256, 176), 14: (256, 210), 30: (1, 2)}  # values, bytes per block
EPS = struct.unpack("<I", struct.pack("<f", 1e-6))[0]


# engine kernel id -> the module (bytes, sha256) of tools/gpu_kernels_v2.kotoba's kir2-eng-* kernels
MODULES = {
    0: dict(bytes=27528, sha256="25a675e2bc17ac6e98f3a7c5a187b9f6b6e230e86e86e059230748d4ac3cd9e0"),  # mv Q8_0
    1: dict(bytes=27528, sha256="c829f873e10031b642192690c5d0f71750980f0325ef86e0aeb3f140ae816e11"),  # mv Q4_K
    2: dict(bytes=27528, sha256="7355b12e8a6535c3381be1e421a4c9de67fc56c851f303c1536aa3647981802e"),  # mv Q5_K
    3: dict(bytes=27544, sha256="f577fd0a8252cc2ff3fd6a5ecc6cc94424b6d82183a7231f188a81ba7a4c8ede"),  # mv Q6_K
    4: dict(bytes=95040, sha256="4e301091787b35598538788183189b01f8521da8e2796c50e918aac2e0b49c3b"),  # emb Q8_0
    5: dict(bytes=95040, sha256="ce1d5249c497fd01852b094d173351b3b5c2caa966c8de2e32db4773ebf1cbb6"),  # emb Q4_K
    6: dict(bytes=95040, sha256="2255aca10723c302beffd113e11af4369d83fa5d493357264af3835c2d166dfe"),  # emb Q5_K
    7: dict(bytes=95056, sha256="ec9340cf3b551931984fa95f68b6dc03b9aff7cc627b959312c8a6f4260c19a9"),  # emb Q6_K
    8: dict(bytes=3520, sha256="7bd7538228eff7ebddcb9a7428cf8404b8d3329c8abe5dd86f4ea3da55f0a8b7"),  # rms1
    9: dict(bytes=2116, sha256="83990d51f46caf8b75ba6d6a8ecff2301e7ef9b7c5f8aa097db496ac74fdbc73"),  # swiglu
    10: dict(bytes=10468, sha256="fb3573e9e932cefae00dda1284e9f12ddf39f9b4baf1f9a9c5b418b453cad60c"),  # dnf
    11: dict(bytes=4452, sha256="386ff22a8218b397af5e4f67b931f052a8c0e0e79b5ea6c6d5d930f39a5e5e57"),  # qkr
    12: dict(bytes=5528, sha256="39797dabfe8d9b6bbe09b0ffbf2b8c56845788904481107c7a9fcdb98df00655"),  # attd
    13: dict(bytes=3908, sha256="8420a720945fdb1e3e4ada2112706a5e34622fcbf7d13b01fd1a90b1a929e53e"),  # argmax
    18: dict(bytes=27528, sha256="92de6cc7b8ecf6da1ccedbfb6cd407b87efacad4092f6d6f7210885d2b05419a"),  # mv BF16
    21: dict(bytes=32608, sha256="70c71f432ce43aeef10c4fa647827b420c7d9055152c3aa4bdf73c4ea812fc06"),  # mm Q8_0
    22: dict(bytes=39728, sha256="ff09000419b2665054732e808b86709d5a7fe40b55e3e53d9801c0aa6157e1a2"),  # mm Q4_K
    23: dict(bytes=41904, sha256="867b7ab057f31943deb4c03a299f70308f4e960eb3a46d4fd15f4a6f686157f5"),  # mm Q5_K
    24: dict(bytes=38928, sha256="a3c7e1ee93c4e086efeecf7aa286bb1ed5878dcbd5e906afa649272ab9c10f02"),  # mm Q6_K
    26: dict(bytes=87960, sha256="362c9363bed69537bff8d94f4d07d94caab68b613252927b3690e106f1037d8f"),  # dnfn
}


def pin(path):
    h, n = hashlib.sha256(), 0
    with open(path, "rb") as f:
        while b := f.read(1 << 24):
            h.update(b)
            n += len(b)
    return dict(bytes=n, sha256=h.hexdigest())


# ---- GGUF (read-only) ----
def gguf_tensors(path):
    def rd(f, fmt):
        return struct.unpack("<" + fmt, f.read(struct.calcsize("<" + fmt)))

    def rstr(f):
        n, = rd(f, "Q")
        return f.read(n).decode("utf-8", "replace")
    size = {0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8}

    def skip(f, t):
        if t == 8:
            rstr(f)
        elif t == 9:
            et, n = rd(f, "IQ")
            for _ in range(n):
                skip(f, et)
        else:
            f.read(size[t])
    with open(path, "rb") as f:
        magic, ver, nt, nkv = rd(f, "4sIQQ")
        assert magic == b"GGUF" and ver == 3, (magic, ver)
        align = 32
        for _ in range(nkv):
            k = rstr(f)
            t, = rd(f, "I")
            if k == "general.alignment":
                align, = rd(f, "I")
            else:
                skip(f, t)
        ts = {}
        for _ in range(nt):
            name = rstr(f)
            nd, = rd(f, "I")
            dims = rd(f, "Q" * nd)
            t, off = rd(f, "IQ")
            ts[name] = dict(dims=dims, type=t, offset=off)
        data = (f.tell() + align - 1) // align * align
    return data, ts


def row_bytes(tt, cols):
    if tt == 0:
        return 4 * cols
    v, b = SPAN[tt]
    return cols // v * b


# ---- dequantization (GGUF's block layouts, f64) ----
def f16(b, o):
    return struct.unpack_from("<e", b, o)[0]


def k4_scale_min(q, j):
    if j < 4:
        return q[j] & 63, q[j + 4] & 63
    return (q[j + 4] & 15) | ((q[j - 4] >> 6) << 4), (q[j + 4] >> 4) | ((q[j] >> 6) << 4)


def dequant_row(tt, b, o, cols):
    out = []
    if tt == 0:
        return list(struct.unpack_from(f"<{cols}f", b, o))
    if tt == 30:
        return [struct.unpack("<f", struct.pack("<I", v << 16))[0] for v in struct.unpack_from(f"<{cols}H", b, o)]
    nv, nb = SPAN[tt]
    for k in range(cols // nv):
        bl = o + k * nb
        if tt == 8:
            d = f16(b, bl)
            out += [d * v for v in struct.unpack_from("<32b", b, bl + 2)]
        elif tt in (12, 13):
            d, dm = f16(b, bl), f16(b, bl + 2)
            sc = b[bl + 4: bl + 16]
            qh = b[bl + 16: bl + 48] if tt == 13 else None
            qs = b[bl + (48 if tt == 13 else 16): bl + (48 if tt == 13 else 16) + 128]
            for c in range(4):
                s1, m1 = k4_scale_min(sc, 2 * c)
                s2, m2 = k4_scale_min(sc, 2 * c + 1)
                q = qs[32 * c: 32 * c + 32]
                lo = [x & 15 for x in q]
                hi = [x >> 4 for x in q]
                if qh is not None:
                    lo = [v + (16 if qh[l] & (1 << (2 * c)) else 0) for l, v in enumerate(lo)]
                    hi = [v + (16 if qh[l] & (2 << (2 * c)) else 0) for l, v in enumerate(hi)]
                out += [d * s1 * v - dm * m1 for v in lo]
                out += [d * s2 * v - dm * m2 for v in hi]
        else:  # Q6_K
            ql, qh = b[bl: bl + 128], b[bl + 128: bl + 192]
            sc = struct.unpack_from("<16b", b, bl + 192)
            d = f16(b, bl + 208)
            for h in range(2):
                y = [0.0] * 128
                for l in range(32):
                    a, c, e = ql[64 * h + l], ql[64 * h + l + 32], qh[32 * h + l]
                    i = l // 16
                    y[l] = d * sc[8 * h + i] * (((a & 15) | ((e & 3) << 4)) - 32)
                    y[l + 32] = d * sc[8 * h + i + 2] * (((c & 15) | (((e >> 2) & 3) << 4)) - 32)
                    y[l + 64] = d * sc[8 * h + i + 4] * (((a >> 4) | (((e >> 4) & 3) << 4)) - 32)
                    y[l + 96] = d * sc[8 * h + i + 6] * (((c >> 4) | (((e >> 6) & 3) << 4)) - 32)
                out += y
    return out


def synth_tensor(rng, tt, rows, cols):
    """rows of random blocks with finite, small scales (fp16 d fields overwritten)"""
    nv, nb = SPAN[tt]
    if tt == 30:
        return b"".join(struct.pack("<H", struct.unpack("<I", struct.pack("<f", rng.uniform(-1, 1)))[0] >> 16) for _ in range(rows * cols))
    out = bytearray()
    for _ in range(rows * cols // nv):
        blk = bytearray(rng.getrandbits(8) for _ in range(nb))
        if tt == 8:
            struct.pack_into("<e", blk, 0, rng.uniform(0.002, 0.01))
        elif tt in (12, 13):
            struct.pack_into("<ee", blk, 0, rng.uniform(0.001, 0.004), rng.uniform(0.001, 0.004))
        else:
            struct.pack_into("<e", blk, 208, rng.uniform(0.0005, 0.002))
        out += blk
    return bytes(out)


# ---- the arena and the plan ----
class Plan:
    def __init__(self):
        self.recs, self.size = [], 0

    def alloc(self, n):
        o = self.size
        self.size += (n + 63) // 64 * 64
        return o

    def add(self, kid, gx, gy, **p):
        f = [p.get(c, 0) for c in "abcdefghijklmnoq"]
        self.recs.append([kid, gx, gy, 1] + f)

    def bytes(self):
        return struct.pack("<I", len(self.recs)) + b"".join(struct.pack("<20I", *r) for r in self.recs)


def f32s(a, o, n):
    return list(struct.unpack_from(f"<{n}f", a, 4 * o))


def u32(a, o):
    return struct.unpack_from("<I", a, 4 * o)[0]


class Checks:
    def __init__(self):
        self.stages = {}

    def mv(self, name, W, wo, tt, rows, cols, x, y, base=None, sample=None):
        """y[r] = W[r] . x (+ base[r]) for the rows checked"""
        rb = row_bytes(tt, cols)
        rs = list(range(rows)) if rows <= 130 else sorted(set([0, rows - 1] + sample.sample(range(rows), 128)))
        worst = 0.0
        for r in rs:
            w = dequant_row(tt, W, wo + r * rb, cols)
            ref = sum(a * b for a, b in zip(w, x)) + (base[r] if base else 0.0)
            mag = sum(abs(a * b) for a, b in zip(w, x)) + (abs(base[r]) if base else 0.0)
            e = abs(y[r] - ref) / (1e-4 * mag + 1e-6)
            assert e <= 1.0, (name, r, y[r], ref, mag)
            worst = max(worst, e)
        self.stages[name] = dict(rows_checked=len(rs), of=rows, cols=cols, dtype=tt, worst_ratio_to_bound=round(worst, 6))

    def ew(self, name, got, ref, rel, ab=None):
        worst = 0.0
        ab = (1e-7 if rel < 1e-5 else 1e-6) if ab is None else ab
        for g, r in zip(got, ref):
            e = abs(g - r) / (rel * abs(r) + ab)
            assert e <= 1.0, (name, g, r)
            worst = max(worst, e)
        self.stages[name] = dict(values_checked=len(ref), worst_ratio_to_bound=round(worst, 6))


def rms_ref(x, w):
    r = 1.0 / (sum(v * v for v in x) / len(x) + 1e-6) ** 0.5
    return [v * r * ww for v, ww in zip(x, w)]


def silu_mul(g, u):
    import math
    return [a / (1.0 + math.exp(-a)) * b for a, b in zip(g, u)]


def sigm(x):
    import math
    return 1.0 / (1.0 + math.exp(-x))


def qkr_ref(A, W, p, ty):
    """the q heads after qkr, and the k and v cache rows it stores: (q {head: 256}, k {head: 256}, v {head: 256})"""
    import math
    a, b, c, d, e, f = p["a"], p["b"], p["c"], p["d"], p["e"], p["f"]
    base, eps = struct.unpack("<f", struct.pack("<I", p["i"]))[0], struct.unpack("<f", struct.pack("<I", p["j"]))[0]
    pos, to = c + ty, ty * p["k"]
    q, k, v = {}, {}, {}
    for hd in range(20):
        isk = hd >= 16
        h = hd - 16 if isk else hd
        xo = e + to + h * 256 if isk else d + to + h * 512
        x = f32s(A, xo, 256)
        w = list(struct.unpack_from("<256f", W, b if isk else a))
        r = 1.0 / math.sqrt(sum(t * t for t in x) / 256 + eps)
        y = [t * r * u for t, u in zip(x, w)]
        for l in range(32):
            ang = pos * base ** (-(2 * l) / 64)
            cs, sn = math.cos(ang), math.sin(ang)
            u0, u1 = y[l], y[l + 32]
            y[l], y[l + 32] = u0 * cs - u1 * sn, u0 * sn + u1 * cs
        if isk:
            k[h], v[h] = y, f32s(A, f + to + h * 256, 256)
        else:
            q[h] = y
    return q, k, v


def attd_ref(A, p, ty):
    """the 16 heads' outputs of attd for token ty"""
    import math
    to, n = ty * p["b"], p["c"] + ty
    out = {}
    for h in range(16):
        kh, qo = h // 4, p["d"] + to + h * 512
        q = f32s(A, qo, 256)
        sc = [sum(x * y for x, y in zip(q, f32s(A, p["g"] + s * 1024 + kh * 256, 256))) / 16 for s in range(n)]
        m = max(sc)
        e = [math.exp(x - m) for x in sc]
        z = sum(e)
        V = [f32s(A, p["h"] + s * 1024 + kh * 256, 256) for s in range(n)]
        gate = f32s(A, qo + 256, 256)
        out[h] = [sum(e[s] * V[s][t] for s in range(n)) / z * sigm(gate[t]) for t in range(256)]
    return out


def dnf_ref(A, W, p, S0=None, C0=None, to=0):
    """dnf: (y [32 x 128], the state written [32 x 128 x 128], the conv state written {channel: 3 values}); S0 / C0 the
    state and the conv state to start from (else read at e and g), to the token's offset in the d, j and l regions"""
    import math
    eps = struct.unpack("<f", struct.pack("<I", p["k"]))[0]
    wf = lambda off, n: list(struct.unpack_from(f"<{n}f", W, off))
    ssa, dtb, nw = wf(p["a"], 32), wf(p["b"], 32), wf(p["i"], 128)
    y_all, st_all, conv = [], [], {}
    for hv in range(32):
        hk = hv % 16
        vals = []
        for part in range(3):
            row = []
            for i in range(128):
                ch = hk * 128 + i if part == 0 else (2048 + hk * 128 + i if part == 1 else 4096 + hv * 128 + i)
                w = wf(p["c"] + 16 * ch, 4)
                s0, s1, s2 = C0[ch] if C0 is not None else f32s(A, p["g"] + 3 * ch, 3)
                x = f32s(A, p["l"] + to + ch, 1)[0]
                o = w[0] * s0 + w[1] * s1 + w[2] * s2 + w[3] * x
                conv[ch] = [s1, s2, x]
                row.append(o * sigm(o))
            vals.append(row)
        tq, tk, tv = vals
        rq = 1.0 / math.sqrt(sum(t * t for t in tq) / 128 + 1e-6) / 128
        rk = 1.0 / math.sqrt(sum(t * t for t in tk) / 128 + 1e-6) / math.sqrt(128)
        q, k = [t * rq for t in tq], [t * rk for t in tk]
        al = f32s(A, p["d"] + to + hv, 1)[0] + dtb[hv]
        sp = al if al > 20 else math.log(1 + math.exp(al))
        g = math.exp(ssa[hv] * sp)
        beta = sigm(f32s(A, p["d"] + to + 32 + hv, 1)[0])
        S = S0[hv * 16384:(hv + 1) * 16384] if S0 is not None else f32s(A, p["e"] + hv * 16384, 16384)
        y = []
        for dv in range(128):
            srow = [S[dv * 128 + i] * g for i in range(128)]
            kvm = sum(a * b for a, b in zip(srow, k))
            delta = (tv[dv] - kvm) * beta
            srow = [a + b * delta for a, b in zip(srow, k)]
            st_all += srow
            y.append(sum(a * b for a, b in zip(srow, q)))
        r = 1.0 / math.sqrt(sum(t * t for t in y) / 128 + eps)
        z = f32s(A, p["j"] + to + hv * 128, 128)
        y_all += [y[t] * r * nw[t] * z[t] * sigm(z[t]) for t in range(128)]
    return y_all, st_all, conv


def argmax_ref(v, i=0, j=0):
    best = max(range(len(v)), key=lambda k: (v[k], -k))
    return best - i + j if i > 0 and best >= i else best


# ---- the kernels plan (synthetic) ----
def kernels_plan(rng):
    W, P, A0, want = bytearray(), Plan(), {}, []
    R, C, H = 67, 512, 1024
    wofs = {}
    for tt in (8, 12, 13, 14, 30):
        wofs[tt] = len(W)
        W += synth_tensor(rng, tt, R, C)
        while len(W) % 64:
            W.append(0)
    wn = len(W)
    W += struct.pack("<1000f", *[rng.uniform(0.5, 1.5) for _ in range(1000)])
    regions = {}
    for tt in (8, 12, 13, 14, 30):
        x0, y0 = P.alloc(C), P.alloc(R)
        x1, y1 = P.alloc(2 * H), P.alloc(2 * H)
        y2 = P.alloc(R)
        A0[x0] = [rng.uniform(-1, 1) for _ in range(C)]
        A0[x1] = [rng.uniform(-1, 1) for _ in range(C)]
        A0[x1 + H] = [rng.uniform(-1, 1) for _ in range(C)]
        A0[y2] = [rng.uniform(-1, 1) for _ in range(R)]
        P.add(MV[tt], R, 1, a=wofs[tt], b=R, c=C, f=x0, g=y0)
        P.add(MV2[tt], R, 2, a=wofs[tt], b=R, c=C, f=x1, g=y1, h=H)
        P.add(MV[tt], R, 1, a=wofs[tt], b=R, c=C, e=2, f=x0, g=y2)
        regions[tt] = dict(x0=x0, y0=y0, x1=x1, y1=y1, y2=y2)
        if tt in EMB:
            e0, e1, tw = P.alloc(C), P.alloc(C), P.alloc(1)
            A0[tw] = [struct.unpack("<f", struct.pack("<I", 61))[0]]
            P.add(EMB[tt], C // 256, 1, a=wofs[tt], b=5, c=C, g=e0)
            P.add(EMB[tt], C // 256, 1, a=wofs[tt], b=0, c=C, d=1, e=tw, g=e1)
            regions[tt].update(e0=e0, e1=e1)
    # rms1: n 1000 (not a multiple of 256), two tokens 1024 apart
    rx, ry = P.alloc(2048), P.alloc(2048)
    A0[rx] = [rng.uniform(-2, 2) for _ in range(1000)]
    A0[rx + 1024] = [rng.uniform(-0.01, 0.01) for _ in range(1000)]
    P.add(RMS1, 1, 2, a=wn, b=1024, c=1000, f=rx, g=ry, h=EPS)
    # swiglu: 3000 values, two tokens 3072 apart
    sf, se, sg = P.alloc(6144), P.alloc(6144), P.alloc(6144)
    for t in range(2):
        A0[sf + 3072 * t] = [rng.uniform(-6, 6) for _ in range(3000)]
        A0[se + 3072 * t] = [rng.uniform(-2, 2) for _ in range(3000)]
    P.add(SWIGLU, (3000 + 63) // 64, 2, b=3072, c=3000, e=se, f=sf, g=sg)
    # argmax: 50000 logits, token 0 with a tie (first index wins), token 1's best past i = 40000 (-> best - i + j)
    lg, lo, ll = P.alloc(100000), P.alloc(2), P.alloc(8)
    l0 = [rng.uniform(-10, 10) for _ in range(50000)]
    l0[777] = l0[31337] = 25.0
    l1 = [rng.uniform(-10, 10) for _ in range(50000)]
    l1[45678] = 30.0
    A0[lg], A0[lg + 50000] = l0, l1
    P.add(ARGMAX, 1, 2, b=50000, c=50000, e=3, f=lg, g=lo, h=ll, i=40000, j=7)
    # qkr: two tokens (stride 16384) at positions 5 and 6; q heads 16 x 512, k and v 4 x 256; caches 8 x 1024
    TS = 16384
    qn, kn = len(W), len(W) + 1024
    W += struct.pack("<256f", *[rng.uniform(0.5, 1.5) for _ in range(256)]) + struct.pack("<256f", *[rng.uniform(0.5, 1.5) for _ in range(256)])
    qq, qkc, qvc = P.alloc(2 * TS), P.alloc(8 * 1024), P.alloc(8 * 1024)
    qk_in = {}
    for t in range(2):
        A0[qq + t * TS] = [rng.uniform(-3, 3) for _ in range(8192)]
        A0[qq + t * TS + 8192] = [rng.uniform(-3, 3) for _ in range(1024)]
        A0[qq + t * TS + 9216] = [rng.uniform(-3, 3) for _ in range(1024)]
    BASE = struct.unpack("<I", struct.pack("<f", 1e7))[0]
    qkp = dict(a=qn, b=kn, c=5, d=qq, e=qq + 8192, f=qq + 9216, g=qkc, h=qvc, i=BASE, j=EPS, k=TS)
    P.add(QKR, 20, 2, **qkp)
    # attd: two tokens (stride 16384) seeing 38 and 39 positions of a 40-row cache
    aq, ao, akc, avc = P.alloc(2 * TS), P.alloc(2 * TS), P.alloc(40 * 1024), P.alloc(40 * 1024)
    for t in range(2):
        A0[aq + t * TS] = [rng.uniform(-1, 1) for _ in range(8192)]
    A0[akc] = [rng.uniform(-1, 1) for _ in range(40 * 1024)]
    A0[avc] = [rng.uniform(-1, 1) for _ in range(40 * 1024)]
    atp = dict(b=TS, c=38, d=aq, f=ao, g=akc, h=avc)
    P.add(ATTD, 16, 2, **atp)
    # dnf: one token, 32 value heads
    dsa, ddt, dcw, dnw = len(W), len(W) + 128, len(W) + 256, len(W) + 256 + 131072
    W += struct.pack("<32f", *[-__import__("math").exp(rng.uniform(-1, 1)) for _ in range(32)])
    W += struct.pack("<32f", *[rng.uniform(-1, 1) for _ in range(32)])
    W += struct.pack("<32768f", *[rng.uniform(-0.5, 0.5) for _ in range(32768)])
    W += struct.pack("<128f", *[rng.uniform(0.5, 1.5) for _ in range(128)])
    dab, dst, dy, dcr, dcw2, dz, dl, dsw = (P.alloc(64), P.alloc(524288), P.alloc(4096), P.alloc(8192 * 3), P.alloc(8192 * 3),
                                            P.alloc(4096), P.alloc(8192), P.alloc(524288))
    A0[dab] = [rng.uniform(-2, 2) for _ in range(64)]
    A0[dst] = [rng.uniform(-0.1, 0.1) for _ in range(524288)]
    A0[dcr] = [rng.uniform(-1, 1) for _ in range(8192 * 3)]
    A0[dz] = [rng.uniform(-2, 2) for _ in range(4096)]
    A0[dl] = [rng.uniform(-1, 1) for _ in range(8192)]
    dnp = dict(a=dsa, b=ddt, c=dcw, d=dab, e=dst, f=dy, g=dcr, h=dcw2, i=dnw, j=dz, k=EPS, l=dl, m=dsw)
    P.add(DNF, 32, 1, **dnp)
    # mm: 16 tokens (stride H), token 0's x mv's x0; then 5 tokens adding into y (flag e = 2)
    for tt in (8, 12, 13, 14):
        g = regions[tt]
        xm, ym, ya = P.alloc(16 * H), P.alloc(16 * H), P.alloc(5 * H)
        A0[xm] = list(A0[g["x0"]])
        for t in range(1, 16):
            A0[xm + t * H] = [rng.uniform(-1, 1) for _ in range(C)]
        for t in range(5):
            A0[ya + t * H] = [rng.uniform(-1, 1) for _ in range(R)]
        P.add(MM[tt], (R + 15) // 16, 1, a=wofs[tt], b=R, c=C, d=16, f=xm, g=ym, h=H)
        P.add(MM[tt], (R + 15) // 16, 1, a=wofs[tt], b=R, c=C, d=5, e=2, f=xm, g=ya, h=H)
        g.update(xm=xm, ym=ym, ya=ya)
    # dnfn: 3 tokens (stride DS) from dnf's weights and a fresh state, and the same 3 tokens through dnf one after
    # another (state and conv state carried through regions s0 .. s3, c0 .. c3), for a bit-for-bit comparison
    DS, NT = 20480, 3
    nb = P.alloc(NT * DS)
    for t in range(NT):
        A0[nb + t * DS] = [rng.uniform(-2, 2) for _ in range(64)]
        A0[nb + t * DS + 4160] = [rng.uniform(-2, 2) for _ in range(4096)]
        A0[nb + t * DS + 8256] = [rng.uniform(-1, 1) for _ in range(8192)]
    ns = [P.alloc(524288) for _ in range(NT + 1)]
    nc = [P.alloc(8192 * 3) for _ in range(NT + 1)]
    A0[ns[0]] = [rng.uniform(-0.1, 0.1) for _ in range(524288)]
    A0[nc[0]] = [rng.uniform(-1, 1) for _ in range(8192 * 3)]
    nsw, ncw = P.alloc(524288), P.alloc(8192 * 3)
    ny_seq = P.alloc(NT * DS)
    dnnp = dict(a=dsa, b=ddt, c=dcw, d=nb, e=ns[0], f=nb + 64, g=nc[0], h=ncw, i=dnw, j=nb + 4160, k=EPS, l=nb + 8256, m=nsw, n=DS, o=NT)
    P.add(DNFN, 32, 1, **dnnp)
    seqp = []
    for t in range(NT):
        q = dict(a=dsa, b=ddt, c=dcw, d=nb + t * DS, e=ns[t], f=ny_seq + t * DS, g=nc[t], h=nc[t + 1], i=dnw, j=nb + 4160 + t * DS, k=EPS,
                 l=nb + 8256 + t * DS, m=ns[t + 1])
        P.add(DNF, 32, 1, **q)
        seqp.append(q)
    A = bytearray(4 * P.size)
    for o, v in A0.items():
        struct.pack_into(f"<{len(v)}f", A, 4 * o, *v)
    return bytes(W), P, bytes(A), dict(R=R, C=C, H=H, wofs=wofs, wn=wn, regions=regions, rms=(rx, ry), swiglu=(sf, se, sg),
                                       argmax=(lg, lo, ll, l0, l1), qkr=qkp, attd=atp, dnf=dnp,
                                       dnfn=dict(p=dnnp, seq=seqp, ns=ns, nc=nc, ny_seq=ny_seq, DS=DS, NT=NT))


def kernels_check(W, A0, A, m):
    ck, rng = Checks(), random.Random(7)
    R, C, H = m["R"], m["C"], m["H"]
    for tt, g in m["regions"].items():
        wo = m["wofs"][tt]
        ck.mv(f"mv/{tt}", W, wo, tt, R, C, f32s(A, g["x0"], C), f32s(A, g["y0"], R), sample=rng)
        for t in range(2):
            ck.mv(f"mv2/{tt}/token{t}", W, wo, tt, R, C, f32s(A, g["x1"] + t * H, C), f32s(A, g["y1"] + t * H, R), sample=rng)
        ck.mv(f"mv-add/{tt}", W, wo, tt, R, C, f32s(A, g["x0"], C), f32s(A, g["y2"], R), base=f32s(A0, g["y2"], R), sample=rng)
        if "e0" in g:
            rb = row_bytes(tt, C)
            ck.ew(f"emb/{tt}/b", f32s(A, g["e0"], C), dequant_row(tt, W, wo + 5 * rb, C), 1e-6)
            ck.ew(f"emb/{tt}/word", f32s(A, g["e1"], C), dequant_row(tt, W, wo + 61 * rb, C), 1e-6)
    rx, ry = m["rms"]
    w = list(struct.unpack_from("<1000f", W, m["wn"]))
    for t in range(2):
        ck.ew(f"rms1/token{t}", f32s(A, ry + 1024 * t, 1000), rms_ref(f32s(A, rx + 1024 * t, 1000), w), 2e-5)
    sf, se, sg = m["swiglu"]
    for t in range(2):
        ck.ew(f"swiglu/token{t}", f32s(A, sg + 3072 * t, 3000), silu_mul(f32s(A, sf + 3072 * t, 3000), f32s(A, se + 3072 * t, 3000)), 2e-5)
    lg, lo, ll, l0, l1 = m["argmax"]
    got = [u32(A, lo), u32(A, lo + 1)]
    want = [argmax_ref(f32s(A, lg, 50000), 40000, 7), argmax_ref(f32s(A, lg + 50000, 50000), 40000, 7)]
    assert got == want == [777, 45678 - 40000 + 7], (got, want)
    assert [u32(A, ll + 3), u32(A, ll + 4)] == got, "argmax's second word"
    ck.stages["argmax"] = dict(tokens=2, got=got, tie_first_index=777, remapped=got[1])
    check_qkr(ck, "qkr", W, A0, A, m["qkr"], 2)
    check_attd(ck, "attd", A, m["attd"], 2)
    check_dnf(ck, "dnf", W, A0, A, m["dnf"])
    for tt, g in m["regions"].items():
        if tt not in MM:
            continue
        wo = m["wofs"][tt]
        for t in range(16):
            ck.mv(f"mm/{tt}/token{t}", W, wo, tt, R, C, f32s(A, g["xm"] + t * H, C), f32s(A, g["ym"] + t * H, R), sample=rng)
        for t in range(5):
            ck.mv(f"mm-add/{tt}/token{t}", W, wo, tt, R, C, f32s(A, g["xm"] + t * H, C), f32s(A, g["ya"] + t * H, R), base=f32s(A0, g["ya"] + t * H, R), sample=rng)
    check_dnfn(ck, "dnfn", W, A0, A, m["dnfn"])
    return ck.stages


def check_qkr(ck, name, W, A0, A, p, tokens):
    for t in range(tokens):
        q, k, v = qkr_ref(A0, W, p, t)
        pos, to = p["c"] + t, t * p["k"]
        ck.ew(f"{name}/q/token{t}", sum((f32s(A, p["d"] + to + h * 512, 256) for h in range(16)), []), sum((q[h] for h in range(16)), []), 1e-4, 1e-5)
        ck.ew(f"{name}/k-cache/token{t}", f32s(A, p["g"] + pos * 1024, 1024), sum((k[h] for h in range(4)), []), 1e-4, 1e-5)
        ck.ew(f"{name}/v-cache/token{t}", f32s(A, p["h"] + pos * 1024, 1024), sum((v[h] for h in range(4)), []), 0.0, 1e-30)


def check_attd(ck, name, A, p, tokens):
    for t in range(tokens):
        ref = attd_ref(A, p, t)
        ck.ew(f"{name}/token{t}", f32s(A, p["f"] + t * p["b"], 4096), sum((ref[h] for h in range(16)), []), 1e-4, 1e-6)


def check_dnf(ck, name, W, A0, A, p):
    y, st, conv = dnf_ref(A0, W, p)
    ck.ew(f"{name}/y", f32s(A, p["f"], 4096), y, 1e-3, 1e-5)
    ck.ew(f"{name}/state", f32s(A, p["m"], 524288), st, 1e-4, 1e-6)
    got = [v for ch in sorted(conv) for v in f32s(A, p["h"] + 3 * ch, 3)]
    ck.ew(f"{name}/conv-state", got, [v for ch in sorted(conv) for v in conv[ch]], 0.0, 1e-30)


def check_dnfn(ck, name, W, A0, A, d):
    """dnfn against the f64 dnf reference carried through its tokens, and bit for bit against dnf run token by token"""
    p, DS, NT = d["p"], d["DS"], d["NT"]
    S, C = f32s(A0, p["e"], 524288), {ch: f32s(A0, p["g"] + 3 * ch, 3) for ch in range(8192)}
    for t in range(NT):
        y, S, conv = dnf_ref(A0, W, p, S, C, t * DS)
        C = {**C, **conv}
        ck.ew(f"{name}/y/token{t}", f32s(A, p["f"] + t * DS, 4096), y, 1e-3, 1e-5)
    ck.ew(f"{name}/state", f32s(A, p["m"], 524288), S, 1e-4, 1e-6)
    # the conv state written: q and k channels by value heads below 16 (all of them), v channels
    ck.ew(f"{name}/conv-state", f32s(A, p["h"], 8192 * 3), [v for ch in range(8192) for v in C[ch]], 0.0, 1e-30)
    bits = lambda o, n: A[4 * o: 4 * (o + n)]
    eq = dict(y=all(bits(p["f"] + t * DS, 4096) == bits(d["ny_seq"] + t * DS, 4096) for t in range(NT)),
              state=bits(p["m"], 524288) == bits(d["ns"][NT], 524288), conv=bits(p["h"], 8192 * 3) == bits(d["nc"][NT], 8192 * 3))
    assert all(eq.values()), (name, "differs from dnf token by token", eq)
    ck.stages[f"{name}/equals-dnf-token-by-token-bits"] = dict(tokens=NT, **eq)


# ---- the model plan (real tensors) ----
TOKEN = 9419


def model_plan(ts, logits_only=False):
    P = Plan()
    t = lambda n: ts[n]["offset"]
    D, FF, V, QKV, GATE, SSI = 2560, 9216, ts["token_embd.weight"]["dims"][1], 8192, 4096, 4096
    tw = P.alloc(1)
    X0, X1, X2 = P.alloc(D), P.alloc(D), P.alloc(D)
    XN, Q, G, AL = P.alloc(D), P.alloc(QKV), P.alloc(GATE), P.alloc(64)
    BE = AL + 32
    XN2, FG, FU, S, XO = P.alloc(D), P.alloc(FF), P.alloc(FF), P.alloc(FF), P.alloc(D)
    LOG, OW, LW = P.alloc(V), P.alloc(1), P.alloc(1)
    Y, S0, S1, C0, C1 = P.alloc(4096), P.alloc(524288), P.alloc(524288), P.alloc(8192 * 3), P.alloc(8192 * 3)
    L = dict(D=D, FF=FF, V=V, tw=tw, X0=X0, X1=X1, X2=X2, XN=XN, Q=Q, G=G, AL=AL, BE=BE, XN2=XN2, FG=FG, FU=FU, S=S, XO=XO,
             LOG=LOG, OW=OW, LW=LW, Y=Y, S0=S0, S1=S1, C0=C0, C1=C1)
    if logits_only:
        P.add(MV[14], V, 1, a=t("token_embd.weight"), b=V, c=D, f=XO, g=LOG)
        return P, L
    for X in (X0, X1, X2):
        P.add(EMB[14], D // 256, 1, a=t("token_embd.weight"), c=D, d=1, e=tw, g=X)
    P.add(RMS1, 1, 1, a=t("blk.0.attn_norm.weight"), c=D, f=X0, g=XN, h=EPS)
    P.add(MV[13], QKV, 1, a=t("blk.0.attn_qkv.weight"), b=QKV, c=D, f=XN, g=Q)
    P.add(MV[12], GATE, 1, a=t("blk.0.attn_gate.weight"), b=GATE, c=D, f=XN, g=G)
    P.add(MV[8], 32, 1, a=t("blk.0.ssm_alpha.weight"), b=32, c=D, f=XN, g=AL)
    P.add(MV[8], 32, 1, a=t("blk.0.ssm_beta.weight"), b=32, c=D, f=XN, g=BE)
    # the layer's Gated DeltaNet at position 0 (zero recurrent and conv state), as the engine's qwen35 encodes it
    P.add(DNF, 32, 1, a=t("blk.0.ssm_a"), b=t("blk.0.ssm_dt.bias"), c=t("blk.0.ssm_conv1d.weight"), d=AL, e=S0, f=Y, g=C0, h=C1,
          i=t("blk.0.ssm_norm.weight"), j=G, k=EPS, l=Q, m=S1)
    P.add(MV[13], D, 1, a=t("blk.0.ssm_out.weight"), b=D, c=SSI, e=2, f=Y, g=X1)
    P.add(RMS1, 1, 1, a=t("blk.0.post_attention_norm.weight"), c=D, f=X1, g=XN2, h=EPS)
    P.add(MV[12], FF, 1, a=t("blk.0.ffn_gate.weight"), b=FF, c=D, f=XN2, g=FG)
    P.add(MV[12], FF, 1, a=t("blk.0.ffn_up.weight"), b=FF, c=D, f=XN2, g=FU)
    P.add(SWIGLU, FF // 64, 1, c=FF, e=FU, f=FG, g=S)
    P.add(MV[14], D, 1, a=t("blk.0.ffn_down.weight"), b=D, c=FF, e=2, f=S, g=X2)
    P.add(RMS1, 1, 1, a=t("output_norm.weight"), c=D, f=X2, g=XO, h=EPS)
    P.add(MV[14], V, 1, a=t("token_embd.weight"), b=V, c=D, f=XO, g=LOG)
    P.add(ARGMAX, 1, 1, c=V, f=LOG, g=OW, h=LW)
    return P, L


def batched_plans(ts):
    """timing plans of one prompt pass's kernels on blk.0's tensors (shapes of the model; the arena is zero): the
    16 tokens of a pass through ffn_gate (Q4_K 9216 x 2560) as mv over 16 workgroups y (the weights read per token)
    and as mm (read once), one token's mv, the Gated DeltaNet of 16 tokens as 16 dnf dispatches and as one dnfn, and
    attd of 16 tokens at positions 32 .. 47"""
    t = lambda n: ts[n]["offset"]
    D, FF, N, H = 2560, 9216, 16, 9216
    plans = {}
    for name in ("mv-1", "mv-16", "mm-16", "mm-16-down", "dnf-16", "dnfn-16", "attd-16"):
        P = Plan()
        X, Y = P.alloc(N * H), P.alloc(N * H)
        if name == "mv-1":
            P.add(MV[12], FF, 1, a=t("blk.0.ffn_gate.weight"), b=FF, c=D, f=X, g=Y, h=H)
        elif name == "mv-16":
            P.add(MV[12], FF, N, a=t("blk.0.ffn_gate.weight"), b=FF, c=D, f=X, g=Y, h=H)
        elif name == "mm-16":
            P.add(MM[12], FF // 16, 1, a=t("blk.0.ffn_gate.weight"), b=FF, c=D, d=N, f=X, g=Y, h=H)
        elif name == "mm-16-down":
            P.add(MM[14], D // 16, 1, a=t("blk.0.ffn_down.weight"), b=D, c=FF, d=N, e=2, f=X, g=Y, h=H)
        elif name.startswith("dnf"):
            DS = 20480
            nb, S0, S1, C0, C1 = P.alloc(N * DS), P.alloc(524288), P.alloc(524288), P.alloc(8192 * 3), P.alloc(8192 * 3)
            q = dict(a=t("blk.0.ssm_a"), b=t("blk.0.ssm_dt.bias"), c=t("blk.0.ssm_conv1d.weight"), i=t("blk.0.ssm_norm.weight"), k=EPS)
            if name == "dnfn-16":
                P.add(DNFN, 32, 1, d=nb, e=S0, f=nb + 64, g=C0, h=C1, j=nb + 4160, l=nb + 8256, m=S1, n=DS, o=N, **q)
            else:
                for j in range(N):
                    o = j * DS
                    P.add(DNF, 32, 1, d=nb + o, e=S0 if j % 2 == 0 else S1, f=nb + 64 + o, g=C0 if j % 2 == 0 else C1, h=C1 if j % 2 == 0 else C0,
                          j=nb + 4160 + o, l=nb + 8256 + o, m=S1 if j % 2 == 0 else S0, **q)
        else:
            Qr, O, KC, VC = P.alloc(N * 16384), P.alloc(N * 16384), P.alloc(64 * 1024), P.alloc(64 * 1024)
            P.add(ATTD, 16, N, b=16384, c=33, d=Qr, f=O, g=KC, h=VC)
        plans[name] = P
    return plans


def model_check(W, ts, A, L):
    ck, rng = Checks(), random.Random(11)
    t = lambda n: ts[n]["offset"]
    D, FF, V = L["D"], L["FF"], L["V"]
    emb = dequant_row(14, W, t("token_embd.weight") + TOKEN * row_bytes(14, D), D)
    for k in ("X0",):
        ck.ew("emb/token_embd", f32s(A, L[k], D), emb, 1e-6)
    x0 = f32s(A, L["X0"], D)
    w = lambda n, c: dequant_row(0, W, t(n), c)
    ck.ew("rms1/attn_norm", f32s(A, L["XN"], D), rms_ref(x0, w("blk.0.attn_norm.weight", D)), 2e-5)
    xn = f32s(A, L["XN"], D)
    ck.mv("mv/attn_qkv", W, t("blk.0.attn_qkv.weight"), 13, 8192, D, xn, f32s(A, L["Q"], 8192), sample=rng)
    ck.mv("mv/attn_gate", W, t("blk.0.attn_gate.weight"), 12, 4096, D, xn, f32s(A, L["G"], 4096), sample=rng)
    ck.mv("mv/ssm_alpha", W, t("blk.0.ssm_alpha.weight"), 8, 32, D, xn, f32s(A, L["AL"], 32), sample=rng)
    ck.mv("mv/ssm_beta", W, t("blk.0.ssm_beta.weight"), 8, 32, D, xn, f32s(A, L["BE"], 32), sample=rng)
    pd = dict(a=t("blk.0.ssm_a"), b=t("blk.0.ssm_dt.bias"), c=t("blk.0.ssm_conv1d.weight"), d=L["AL"], e=L["S0"], f=L["Y"], g=L["C0"],
              h=L["C1"], i=t("blk.0.ssm_norm.weight"), j=L["G"], k=EPS, l=L["Q"], m=L["S1"])
    check_dnf(ck, "dnf/blk.0", W, A, A, pd)
    ck.mv("mv-add/ssm_out", W, t("blk.0.ssm_out.weight"), 13, D, 4096, f32s(A, L["Y"], 4096), f32s(A, L["X1"], D), base=x0, sample=rng)
    x1 = f32s(A, L["X1"], D)
    ck.ew("rms1/post_attention_norm", f32s(A, L["XN2"], D), rms_ref(x1, w("blk.0.post_attention_norm.weight", D)), 2e-5)
    xn2 = f32s(A, L["XN2"], D)
    ck.mv("mv/ffn_gate", W, t("blk.0.ffn_gate.weight"), 12, FF, D, xn2, f32s(A, L["FG"], FF), sample=rng)
    ck.mv("mv/ffn_up", W, t("blk.0.ffn_up.weight"), 12, FF, D, xn2, f32s(A, L["FU"], FF), sample=rng)
    ck.ew("swiglu/ffn", f32s(A, L["S"], FF), silu_mul(f32s(A, L["FG"], FF), f32s(A, L["FU"], FF)), 2e-5)
    ck.mv("mv-add/ffn_down", W, t("blk.0.ffn_down.weight"), 14, D, FF, f32s(A, L["S"], FF), f32s(A, L["X2"], D), base=x0, sample=rng)
    x2 = f32s(A, L["X2"], D)
    ck.ew("rms1/output_norm", f32s(A, L["XO"], D), rms_ref(x2, w("output_norm.weight", D)), 2e-5)
    xo = f32s(A, L["XO"], D)
    logits = f32s(A, L["LOG"], V)
    ck.mv("mv/output", W, t("token_embd.weight"), 14, V, D, xo, logits, sample=rng)
    best = argmax_ref(logits)
    got = u32(A, L["OW"])
    assert got == best == u32(A, L["LW"]), (got, best)
    # the argmax row's logit against the reference too
    ck.mv("mv/output-argmax-row", W, t("token_embd.weight") + best * row_bytes(14, D), 14, 1, D, xo, [logits[best]], sample=rng)
    ck.stages["argmax/output"] = dict(token_in=TOKEN, token_out=got, logits=V)
    return ck.stages


def build(compiler, art):
    producer = art / "compiler.elf"
    producer.write_bytes(compiler.read_bytes())
    producer.chmod(0o755)
    files = [l.replace("@ARCH@", "x86_64") for l in (B2 / "MANIFEST").read_text().splitlines() if l and not l.startswith("#")]
    files = [f for f in files if not f.endswith("90-vk-probe.kotoba")] + PROGRAM
    parts = [(ROOT / f).read_text() + "\n" for f in files]
    for m in KERNEL_MODULES:
        first, rest = (ROOT / m).read_text().split("\n", 1)
        assert first.startswith("(ns "), (m, first)
        parts.append(rest + "\n")
    src, img = art / "b2-engine.kotoba", art / "b2-engine.elf"
    src.write_text(NS + "".join(parts))
    z = subprocess.run([str(producer), "compile", str(src), "--target", "x86_64-linux", "--output", str(img), "--format", "b2"],
                       cwd=art, env={"PATH": "/usr/bin:/bin", "KEXE_CAP_RESOURCES_35": str(art)}, capture_output=True, timeout=1800)
    assert z.returncode == 0 and not z.stderr and b":format :b2" in z.stdout, (z.returncode, z.stderr[-400:])
    img.chmod(0o755)
    return {f: pin(ROOT / f) for f in files + KERNEL_MODULES}, img


def run(img, libvulkan, d, plan, w_file, w_off, w_len, a_bytes, reps, env):
    d.mkdir(parents=True)
    (d / "plan.bin").write_bytes(plan.bytes())
    (d / "a.bin").write_bytes(a_bytes)
    args = [str(img), libvulkan, str(d / "plan.bin"), str(w_file), str(w_off), str(w_len), str(d / "a.bin"), str(d / "out.bin"), str(reps)]
    r = subprocess.run(args, env=env, capture_output=True, timeout=1800)
    (d / "stdout").write_bytes(r.stdout)
    (d / "stderr").write_bytes(r.stderr)
    lines = r.stdout.decode().splitlines()
    assert r.returncode == 0 and "engine dispatch done" in lines, (r.returncode, r.stdout[-400:], r.stderr[-400:])
    runs = [int(l.split()[2]) for l in lines if l.startswith("run ")]
    dev = next(l[7:] for l in lines if l.startswith("device "))
    return (d / "out.bin").read_bytes(), runs, dev


def summary(ns):
    return dict(runs=len(ns), median_ns=int(statistics.median(ns)), min_ns=min(ns), max_ns=max(ns))


def modules(img, out):
    d = out / "modules"
    d.mkdir()
    r = subprocess.run([str(img), "modules", str(d)], env={"PATH": "/usr/bin:/bin"}, capture_output=True, timeout=600)
    assert r.returncode == 0 and b"engine modules done" in r.stdout, (r.returncode, r.stdout[-300:], r.stderr[-300:])
    got = {int(p.stem[4:]): pin(p) for p in sorted(d.glob("eng-*.spv"))}
    val = None
    if subprocess.run(["sh", "-c", "command -v spirv-val"], capture_output=True).returncode == 0:
        for k, p in sorted((int(p.stem[4:]), p) for p in d.glob("eng-*.spv")):
            z = subprocess.run(["spirv-val", "--target-env", "vulkan1.1", str(p)], capture_output=True, timeout=120)
            assert z.returncode == 0, (k, z.stderr[-300:])
        val = "spirv-val --target-env vulkan1.1: all accepted"
    assert {k: v["sha256"] for k, v in got.items()} == {k: v["sha256"] for k, v in MODULES.items()}, ("the modules differ from MODULES", got)
    return {str(k): v for k, v in got.items()}, val


def main(a):
    assert platform.system() == "Linux" and platform.machine() == "x86_64", "an x86_64 Linux host"
    out = a.output
    out.mkdir(parents=True, exist_ok=False)
    art = out / "artifacts"
    art.mkdir()
    sources, img = build(a.compiler, art)
    mods, val = modules(img, out)
    if a.mode == "cpu":
        report = dict(status="PASS_B2_ENGINE_MODULES", compiler=pin(a.compiler), image=pin(img), sources=sources, modules=mods, spirv_val=val)
        (out / "b2-engine-kernels.json").write_text(json.dumps(report, indent=1) + "\n")
        print(report["status"], len(mods), "modules", val or "(no spirv-val on this host)")
        return
    libvulkan = next(p for p in LIBVULKAN if os.path.exists(p))
    env = {k: v for k, v in os.environ.items() if not k.startswith(("VK_", "MESA_", "LD_", "RADV_", "AMD_"))}
    env.update(VK_DRIVER_FILES=ICD_JSON, MESA_SHADER_CACHE_DISABLE="true")
    # kernels: synthetic
    W, P, A0, m = kernels_plan(random.Random(20261216))
    (art / "kernels-w.bin").write_bytes(W)
    A, _, dev = run(img, libvulkan, out / "kernels", P, art / "kernels-w.bin", 0, len(W), A0, 0, env)
    kst = kernels_check(W, A0, A, m)
    print("kernels: PASS", len(kst), "stages")
    # model: real tensors, read in place
    model_pin = pin(a.model)
    assert model_pin["sha256"] == a.model_sha256, ("the model is not the pinned one", model_pin["sha256"])
    data, ts = gguf_tensors(a.model)
    last = ts["blk.0.ssm_out.weight"]
    w_len = last["offset"] + row_bytes(last["type"], last["dims"][0]) * last["dims"][1]
    with open(a.model, "rb") as f:
        f.seek(data)
        Wm = f.read(w_len)
    Pm, L = model_plan(ts)
    A0m = bytearray(4 * Pm.size)
    struct.pack_into("<I", A0m, 4 * L["tw"], TOKEN)
    Am, runs, dev2 = run(img, libvulkan, out / "model", Pm, a.model, data, w_len, bytes(A0m), a.reps, env)
    mst = model_check(Wm, ts, Am, L)
    print("model: PASS", len(mst), "stages, token", TOKEN, "->", mst["argmax/output"]["token_out"])
    # bench: the output matvec alone, its input the model run's output_norm
    Po, Lo = model_plan(ts, logits_only=True)
    A0o = bytearray(4 * Po.size)
    A0o[4 * Lo["XO"]: 4 * (Lo["XO"] + Lo["D"])] = Am[4 * L["XO"]: 4 * (L["XO"] + L["D"])]
    Ao, runs_o, _ = run(img, libvulkan, out / "output-mv", Po, a.model, data, w_len, bytes(A0o), a.reps, env)
    assert Ao[4 * Lo["LOG"]: 4 * (Lo["LOG"] + Lo["V"])] == Am[4 * L["LOG"]: 4 * (L["LOG"] + L["V"])], "the output matvec alone gave other logits"
    out_bytes = ts["token_embd.weight"]["dims"][1] * row_bytes(14, 2560)
    bench = dict(device=dev, environment=dict(VK_DRIVER_FILES=ICD_JSON, MESA_SHADER_CACHE_DISABLE="true"),
                 method="CLOCK_MONOTONIC in the image around vkQueueSubmit .. vkQueueWaitIdle of one command buffer; run 0 (the checked run) is excluded",
                 model_plan=dict(dispatches=len(Pm.recs), weight_bytes_bound=w_len, **summary(runs[1:]), raw_ns=runs),
                 output_mv=dict(dispatches=1, rows=Lo["V"], cols=2560, dtype="Q6_K", weight_bytes_read=out_bytes, **summary(runs_o[1:]),
                                weight_gb_per_s_at_median=round(out_bytes / statistics.median(runs_o[1:]), 3), raw_ns=runs_o))
    # the batched prompt pass's kernels, timed alone
    bb = {}
    for name, Pb in batched_plans(ts).items():
        _, rb, _ = run(img, libvulkan, out / f"batched-{name}", Pb, a.model, data, w_len, bytes(4 * Pb.size), a.reps, env)
        bb[name] = dict(dispatches=len(Pb.recs), **summary(rb[1:]), raw_ns=rb)
    bench["batched"] = dict(note="one command buffer per plan; ffn_gate is blk.0.ffn_gate.weight (Q4_K, 9216 x 2560); the arena is zero", **bb)
    (out / "bench.json").write_text(json.dumps(bench, indent=1) + "\n")
    report = dict(status="PASS_B2_ENGINE_KERNELS", device=dev, compiler=pin(a.compiler), image=pin(img), sources=sources, modules=mods, spirv_val=val,
                  model=dict(name=a.model.name, **model_pin, data_offset=data, w_bytes=w_len, token_in=TOKEN),
                  kernels=kst, model_slice=mst, bench=dict(model_plan_median_ns=bench["model_plan"]["median_ns"],
                                                           output_mv_median_ns=bench["output_mv"]["median_ns"]))
    (out / "b2-engine-kernels.json").write_text(json.dumps(report, indent=1) + "\n")
    print("batched:", {k: v["median_ns"] for k, v in bb.items()})
    print(report["status"], dev, "model plan median", bench["model_plan"]["median_ns"], "ns; output mv median", bench["output_mv"]["median_ns"], "ns")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("mode", choices=["cpu", "gpu"])
    ap.add_argument("--compiler", type=Path, required=True)
    ap.add_argument("--model", type=Path)
    ap.add_argument("--model-sha256")
    ap.add_argument("--output", type=Path, required=True)
    ap.add_argument("--reps", type=int, default=20)
    a = ap.parse_args()
    assert a.mode == "cpu" or (a.model and a.model_sha256), "gpu mode needs --model and --model-sha256"
    a.compiler, a.output = a.compiler.resolve(), a.output.resolve()
    a.model = a.model.resolve() if a.model else None
    main(a)
