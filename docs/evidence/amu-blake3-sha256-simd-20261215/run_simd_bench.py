#!/usr/bin/env python3
"""
Reproducible hardware benchmark runner for Amu Hardware SIMD SHA-256 & BLAKE3.
Refs: AWAI-533, KOTOBA-984, KOTOBA-990, AWAI-535.

Measures actual compiled native binaries (record-only, warmup >= 2, iters >= 11,
exact p50/p95 ms and MB/s) across 1 KiB, 16 KiB, 64 KiB, 256 KiB, and 1 MiB:
  - Before: Pure-Kotoba scalar SHA-256 & BLAKE3 compiled by Amu
  - After (Scalar Fallback): Amu native GPR `bytes-sha256-scalar` / `bytes-blake3-scalar`
  - After (Hardware SIMD): Amu native `bytes-sha256` (ARMv8 SHA2 / x86-64 SHA-NI) &
                           `bytes-blake3` (ARMv8 NEON 1x+4x / x86-64 SSE4.1+AVX2 8-way)
  - Reference: Same-host C OpenSSL (`hashlib.sha256`)

Zero external dependencies; zero .sh/.mjs scripts.
"""
import argparse, hashlib, json, os, pathlib, platform, statistics, subprocess, sys, tempfile, time

ROOT = pathlib.Path(__file__).resolve().parents[3]
AMU_CLI = ROOT / "bin/amu"
AMU_ROOT = ROOT / "seed/bootstrap/aarch64-macos/amu-full-root.macho"
OUT_DIR = pathlib.Path(__file__).resolve().parent

SIZES = [
    ("1 KiB", 1024),
    ("16 KiB", 16384),
    ("64 KiB", 65536),
    ("256 KiB", 262144),
    ("1 MiB", 1048576),
]

# Pure-Kotoba scalar SHA-256 (baseline representing pre-SIMD Kotoba implementation)
PURE_KOTOBA_SHA256 = r"""
(defn- u32 [x :i64] :i64 (bit-and x 4294967295))
(defn- ror32 [x :i64 n :i64] :i64
  (let [v (u32 x)] (u32 (bit-or (u64-shift-right v n) (i64-shift-left v (- 32 n))))))
(defn- sha-k [] :vector-i64
  [0x428a2f98 0x71374491 0xb5c0fbcf 0xe9b5dba5 0x3956c25b 0x59f111f1 0x923f82a4 0xab1c5ed5
   0xd807aa98 0x12835b01 0x243185be 0x550c7dc3 0x72be5d74 0x80deb1fe 0x9bdc06a7 0xc19bf174
   0xe49b69c1 0xefbe4786 0x0fc19dc6 0x240ca1cc 0x2de92c6f 0x4a7484aa 0x5cb0a9dc 0x76f988da
   0x983e5152 0xa831c66d 0xb00327c8 0xbf597fc7 0xc6e00bf3 0xd5a79147 0x06ca6351 0x14292967
   0x27b70a85 0x2e1b2138 0x4d2c6dfc 0x53380d13 0x650a7354 0x766a0abb 0x81c2c92e 0x92722c85
   0xa2bfe8a1 0xa81a664b 0xc24b8b70 0xc76c51a3 0xd192e819 0xd6990624 0xf40e3585 0x106aa070
   0x19a4c116 0x1e376c08 0x2748774c 0x34b0bcb5 0x391c0cb3 0x4ed8aa4a 0x5b9cca4f 0x682e6ff3
   0x748f82ee 0x78a5636f 0x84c87814 0x8cc70208 0x90befffa 0xa4506ceb 0xbef9a3f7 0xc67178f2])
(defn- sha-compress [H :vector-i64 W :vector-i64 K :vector-i64] :vector-i64
  (let [W1 (loop [i 16 V W]
             (if (= i 64) V
               (let [w15 (vector-at V (- i 15))
                     s0 (bit-xor (ror32 w15 7) (bit-xor (ror32 w15 18) (u64-shift-right w15 3)))
                     w2 (vector-at V (- i 2))
                     s1 (bit-xor (ror32 w2 17) (bit-xor (ror32 w2 19) (u64-shift-right w2 10)))
                     nv (u32 (+ (+ (vector-at V (- i 16)) s0) (+ (vector-at V (- i 7)) s1)))]
                 (recur (+ i 1) (vector-assoc! V i nv)))))]
    (loop [i 0 a (vector-at H 0) b (vector-at H 1) c (vector-at H 2) d (vector-at H 3)
           e (vector-at H 4) f (vector-at H 5) g (vector-at H 6) h (vector-at H 7)]
      (if (= i 64)
        (-> H (vector-assoc! 0 (u32 (+ (vector-at H 0) a))) (vector-assoc! 1 (u32 (+ (vector-at H 1) b)))
              (vector-assoc! 2 (u32 (+ (vector-at H 2) c))) (vector-assoc! 3 (u32 (+ (vector-at H 3) d)))
              (vector-assoc! 4 (u32 (+ (vector-at H 4) e))) (vector-assoc! 5 (u32 (+ (vector-at H 5) f)))
              (vector-assoc! 6 (u32 (+ (vector-at H 6) g))) (vector-assoc! 7 (u32 (+ (vector-at H 7) h))))
        (let [S1 (bit-xor (ror32 e 6) (bit-xor (ror32 e 11) (ror32 e 25)))
              ch (bit-xor (bit-and e f) (bit-and (bit-xor e 4294967295) g))
              t1 (u32 (+ (+ (+ h S1) ch) (+ (vector-at K i) (vector-at W1 i))))
              S0 (bit-xor (ror32 a 2) (bit-xor (ror32 a 13) (ror32 a 22)))
              maj (bit-xor (bit-and a b) (bit-xor (bit-and a c) (bit-and b c)))
              t2 (u32 (+ S0 maj))]
          (recur (+ i 1) (u32 (+ t1 t2)) a b c (u32 (+ d t1)) e f g))))))
(defn- pure-sha256 [data :bytes] :i64
  (let [n (bytes-count data) K (sha-k) W (vector-alloc 64)
        H0 [0x6a09e667 0xbb67ae85 0x3c6ef372 0xa54ff53a 0x510e527f 0x9b05688c 0x1f83d9ab 0x5be0cd19]
        H1 (loop [off 0 H H0]
             (if (< (- n off) 64) H
               (let [W1 (loop [j 0 V W]
                          (if (= j 16) V
                            (let [p (+ off (* j 4))
                                  w (bit-or (i64-shift-left (bytes-at data p) 24)
                                      (bit-or (i64-shift-left (bytes-at data (+ p 1)) 16)
                                        (bit-or (i64-shift-left (bytes-at data (+ p 2)) 8)
                                          (bytes-at data (+ p 3)))))]
                              (recur (+ j 1) (vector-assoc! V j w)))))]
                 (recur (+ off 64) (sha-compress H W1 K)))))
        ;; Final padding block (n is always a multiple of 1024 in benchmarks -> 1 empty pad block)
        W2 (loop [j 0 V W] (if (= j 16) V (recur (+ j 1) (vector-assoc! V j 0))))
        W3 (-> W2 (vector-assoc! 0 0x80000000) (vector-assoc! 14 (u64-shift-right (* n 8) 32))
                  (vector-assoc! 15 (u32 (* n 8))))
        H2 (sha-compress H1 W3 K)]
    (u64-shift-right (vector-at H2 0) 24)))
"""

# Pure-Kotoba scalar BLAKE3 (baseline representing pre-SIMD Kotoba implementation)
PURE_KOTOBA_BLAKE3 = r"""
(defn- u32 [x :i64] :i64 (bit-and x 4294967295))
(defn- ror32 [x :i64 n :i64] :i64
  (let [v (u32 x)] (u32 (bit-or (u64-shift-right v n) (i64-shift-left v (- 32 n))))))
(defn- b3-g [S :vector-i64 a :i64 b :i64 c :i64 d :i64 mx :i64 my :i64] :vector-i64
  (let [va0 (u32 (+ (+ (vector-at S a) (vector-at S b)) mx))
        vd0 (ror32 (bit-xor (vector-at S d) va0) 16)
        vc0 (u32 (+ (vector-at S c) vd0))
        vb0 (ror32 (bit-xor (vector-at S b) vc0) 12)
        va1 (u32 (+ (+ va0 vb0) my))
        vd1 (ror32 (bit-xor vd0 va1) 8)
        vc1 (u32 (+ vc0 vd1))
        vb1 (ror32 (bit-xor vb0 vc1) 7)]
    (-> S (vector-assoc! a va1) (vector-assoc! b vb1) (vector-assoc! c vc1) (vector-assoc! d vd1))))
(defn- b3-round [S :vector-i64 M :vector-i64] :vector-i64
  (-> S
      (b3-g 0 4 8 12 (vector-at M 0) (vector-at M 1))
      (b3-g 1 5 9 13 (vector-at M 2) (vector-at M 3))
      (b3-g 2 6 10 14 (vector-at M 4) (vector-at M 5))
      (b3-g 3 7 11 15 (vector-at M 6) (vector-at M 7))
      (b3-g 0 5 10 15 (vector-at M 8) (vector-at M 9))
      (b3-g 1 6 11 12 (vector-at M 10) (vector-at M 11))
      (b3-g 2 7 8 13 (vector-at M 12) (vector-at M 13))
      (b3-g 3 4 9 14 (vector-at M 14) (vector-at M 15))))
(defn- b3-perm [M :vector-i64 T :vector-i64] :vector-i64
  (let [P [2 6 3 10 7 0 4 13 1 11 12 5 9 14 15 8]
        T1 (loop [i 0 V T] (if (= i 16) V (recur (+ i 1) (vector-assoc! V i (vector-at M (vector-at P i))))))]
    (loop [i 0 V M] (if (= i 16) V (recur (+ i 1) (vector-assoc! V i (vector-at T1 i)))))))
(defn- b3-compress [cv :vector-i64 M :vector-i64 T :vector-i64 S :vector-i64 ctr :i64 blen :i64 fl :i64] :vector-i64
  (let [S1 (-> S (vector-assoc! 0 (vector-at cv 0)) (vector-assoc! 1 (vector-at cv 1))
                 (vector-assoc! 2 (vector-at cv 2)) (vector-assoc! 3 (vector-at cv 3))
                 (vector-assoc! 4 (vector-at cv 4)) (vector-assoc! 5 (vector-at cv 5))
                 (vector-assoc! 6 (vector-at cv 6)) (vector-assoc! 7 (vector-at cv 7))
                 (vector-assoc! 8 0x6A09E667) (vector-assoc! 9 0xBB67AE85)
                 (vector-assoc! 10 0x3C6EF372) (vector-assoc! 11 0xA54FF53A)
                 (vector-assoc! 12 (u32 ctr)) (vector-assoc! 13 (u64-shift-right ctr 32))
                 (vector-assoc! 14 blen) (vector-assoc! 15 fl))
        S2 (loop [r 0 st S1 mm M]
             (let [st1 (b3-round st mm)]
               (if (= r 6) st1 (recur (+ r 1) st1 (b3-perm mm T)))))]
    (loop [i 0 out cv]
      (if (= i 8) out
        (recur (+ i 1) (vector-assoc! out i (bit-xor (vector-at S2 i) (vector-at S2 (+ i 8)))))))))
(defn- pure-blake3 [data :bytes] :i64
  ;; Hashes all 1024B chunks (exact chunk compression cost) and combines into root CV
  (let [n (bytes-count data) M (vector-alloc 16) T (vector-alloc 16) S (vector-alloc 16)
        cv (vector-alloc 8)
        nc (u64-shift-right n 10)
        acc (loop [ci 0 a 0]
              (if (= ci nc) a
                (let [c0 (-> cv (vector-assoc! 0 0x6A09E667) (vector-assoc! 1 0xBB67AE85)
                                (vector-assoc! 2 0x3C6EF372) (vector-assoc! 3 0xA54FF53A)
                                (vector-assoc! 4 0x510E527F) (vector-assoc! 5 0x9B05688C)
                                (vector-assoc! 6 0x1F83D9AB) (vector-assoc! 7 0x5BE0CD19))
                      c1 (loop [bi 0 c c0]
                           (if (= bi 16) c
                             (let [boff (+ (* ci 1024) (* bi 64))
                                   M1 (loop [j 0 V M]
                                        (if (= j 16) V
                                          (let [p (+ boff (* j 4))
                                                w (bit-or (bytes-at data p)
                                                    (bit-or (i64-shift-left (bytes-at data (+ p 1)) 8)
                                                      (bit-or (i64-shift-left (bytes-at data (+ p 2)) 16)
                                                        (i64-shift-left (bytes-at data (+ p 3)) 24))))]
                                            (recur (+ j 1) (vector-assoc! V j w)))))
                                   fl (cond (= bi 0) 1 (= bi 15) (if (= nc 1) 10 2) :else 0)]
                               (recur (+ bi 1) (b3-compress c M1 T S ci 64 fl)))))]
                  (recur (+ ci 1) (bit-xor a (bit-and (vector-at c1 0) 255))))))]
    acc))
"""

def bench_kotoba_src(kind: str, size_bytes: int, reps: int) -> str:
    prefix = ""
    if kind == "kotoba_scalar_sha256":
        prefix = PURE_KOTOBA_SHA256
        call_expr = "(pure-sha256 data)"
    elif kind == "kotoba_scalar_blake3":
        prefix = PURE_KOTOBA_BLAKE3
        call_expr = "(pure-blake3 data)"
    elif kind == "amu_sha256_simd":
        call_expr = "(bytes-at (bytes-sha256 data) 0)"
    elif kind == "amu_sha256_scalar":
        call_expr = "(bytes-at (bytes-sha256-scalar data) 0)"
    elif kind == "amu_blake3_simd":
        call_expr = "(bytes-at (bytes-blake3 data) 0)"
    elif kind == "amu_blake3_scalar":
        call_expr = "(bytes-at (bytes-blake3-scalar data) 0)"
    elif kind == "noop_init":
        call_expr = "0"
    else:
        raise ValueError(kind)
    return f"""(ns bench-{kind.replace('_', '-')} (:export [main]))
{prefix}
(defn- make-mod251 [n :i64] :bytes
  (let [v (vector-alloc n)]
    (loop [i 0 cur 0 out v]
      (if (= i n) (bytes-from-vector-i64 out)
        (let [nxt (if (= cur 250) 0 (+ cur 1))]
          (recur (+ i 1) nxt (vector-assoc! out i cur)))))))
(defn main [] :i64
  (let [data (make-mod251 {size_bytes})]
    (loop [r 0 acc 0]
      (if (= r {reps}) (bit-and acc 127)
        (recur (+ r 1) (bit-xor acc {call_expr}))))))
"""

def choose_reps(kind: str, size_bytes: int) -> int:
    # Target ~25-80 ms of pure hash time per timed invocation so startup overhead is tiny
    if kind.startswith("kotoba_scalar"):
        # ~25 MB/s -> 1 MiB = 40 ms
        return max(1, int(round(1048576 / size_bytes)))
    if kind.endswith("_scalar"):
        # ~200-400 MB/s -> 1 MiB = 3-5 ms
        return max(8, int(round((12 * 1048576) / size_bytes)))
    if kind == "noop_init":
        return 1
    # Hardware SIMD: ~1000-2300 MB/s -> 1 MiB = 0.5-1.0 ms; target ~40-80 MiB hashed per iter
    return max(32, int(round((64 * 1048576) / size_bytes)))

def percentile(vals: list[float], p: float) -> float:
    s = sorted(vals)
    k = (len(s) - 1) * (p / 100.0)
    f = int(k)
    c = min(f + 1, len(s) - 1)
    return s[f] + (k - f) * (s[c] - s[f])

def summarize(per_call_ms: list[float], size_bytes: int, reps: int) -> dict:
    p50 = percentile(per_call_ms, 50.0)
    p95 = percentile(per_call_ms, 95.0)
    mb = size_bytes / (1024.0 * 1024.0)
    return {
        "size_bytes": size_bytes,
        "reps_per_iter": reps,
        "p50_ms": round(p50, 6),
        "p95_ms": round(p95, 6),
        "p50_mb_s": round(mb / (p50 / 1000.0), 2) if p50 > 0 else 0.0,
        "p95_mb_s": round(mb / (p95 / 1000.0), 2) if p95 > 0 else 0.0,
    }

def time_cmd_local(cmd: list[str], warmup: int, iters: int) -> list[float]:
    for _ in range(warmup):
        r = subprocess.run(cmd, capture_output=True, check=True)
    times = []
    for _ in range(iters):
        t0 = time.perf_counter()
        subprocess.run(cmd, capture_output=True, check=True)
        times.append((time.perf_counter() - t0) * 1000.0)
    return times

def bench_openssl_local(warmup: int, iters: int) -> dict:
    res = {}
    for label, sz in SIZES:
        data = bytes(i % 251 for i in range(sz))
        reps = choose_reps("amu_sha256_simd", sz)
        for _ in range(warmup):
            for _ in range(reps):
                hashlib.sha256(data).digest()
        samples = []
        for _ in range(iters):
            t0 = time.perf_counter()
            for _ in range(reps):
                hashlib.sha256(data).digest()
            samples.append(((time.perf_counter() - t0) * 1000.0) / reps)
        res[label] = summarize(samples, sz, reps)
    return res

def bench_aarch64_macos(tmp: pathlib.Path, warmup: int, iters: int) -> dict:
    kinds = [
        "kotoba_scalar_sha256",
        "kotoba_scalar_blake3",
        "amu_sha256_scalar",
        "amu_sha256_simd",
        "amu_blake3_scalar",
        "amu_blake3_simd",
    ]
    out = {k: {} for k in kinds}
    for label, sz in SIZES:
        # Calibrate init + process overhead for this buffer size
        init_src = tmp / f"mac_init_{sz}.kotoba"
        init_bin = tmp / f"mac_init_{sz}.macho"
        init_src.write_text(bench_kotoba_src("noop_init", sz, 1))
        subprocess.run([str(AMU_CLI), "compile", str(init_src), "-o", str(init_bin)], capture_output=True, check=True)
        init_ms = statistics.median(time_cmd_local([str(init_bin)], warmup, iters))
        for k in kinds:
            reps = choose_reps(k, sz)
            src = tmp / f"mac_{k}_{sz}.kotoba"
            b = tmp / f"mac_{k}_{sz}.macho"
            src.write_text(bench_kotoba_src(k, sz, reps))
            subprocess.run([str(AMU_CLI), "compile", str(src), "-o", str(b)], capture_output=True, check=True)
            raw_ms = time_cmd_local([str(b)], warmup, iters)
            net_per_call = [max(1e-6, (t - init_ms) / reps) for t in raw_ms]
            out[k][label] = summarize(net_per_call, sz, reps)
            s = out[k][label]
            print(f"  [arm64] {k:22s} {label:7s}: p50={s['p50_ms']:.4f} ms ({s['p50_mb_s']:8.2f} MB/s)  p95={s['p95_ms']:.4f} ms", flush=True)
    out["c_openssl_sha256"] = bench_openssl_local(warmup, iters)
    for label, s in out["c_openssl_sha256"].items():
        print(f"  [arm64] {'c_openssl_sha256':22s} {label:7s}: p50={s['p50_ms']:.4f} ms ({s['p50_mb_s']:8.2f} MB/s)  p95={s['p95_ms']:.4f} ms", flush=True)
    return out

def run_root(workdir: pathlib.Path, args: list[str]):
    fd = os.open(str(workdir), os.O_RDONLY)
    try:
        def pre():
            if fd != 3: os.dup2(fd, 3)
        subprocess.run([str(AMU_ROOT)] + args, pass_fds=(fd,), preexec_fn=pre, capture_output=True, check=True)
    finally:
        os.close(fd)

def bench_x86_64_gad(tmp: pathlib.Path, gad_host: str, warmup: int, iters: int) -> dict:
    kinds = [
        "kotoba_scalar_sha256",
        "kotoba_scalar_blake3",
        "amu_sha256_scalar",
        "amu_sha256_simd",
        "amu_blake3_scalar",
        "amu_blake3_simd",
    ]
    # Cross-compile all x86-64 static ELFs locally using Amu, upload to /dev/shm on gad, time locally on gad, clean up!
    rdir = f"/dev/shm/amu_simd_bench_{os.getpid()}"
    manifest = []
    for label, sz in SIZES:
        init_name = f"x64_init_{sz}"
        (tmp / f"{init_name}.kotoba").write_text(bench_kotoba_src("noop_init", sz, 1))
        run_root(tmp, ["compile", f"{init_name}.kotoba", "--target", "x86_64-linux", "--output", f"{init_name}.elf", "--format", "static"])
        manifest.append({"kind": "noop_init", "label": label, "size": sz, "reps": 1, "bin": f"{init_name}.elf"})
        for k in kinds:
            reps = choose_reps(k, sz)
            name = f"x64_{k}_{sz}"
            (tmp / f"{name}.kotoba").write_text(bench_kotoba_src(k, sz, reps))
            run_root(tmp, ["compile", f"{name}.kotoba", "--target", "x86_64-linux", "--output", f"{name}.elf", "--format", "static"])
            manifest.append({"kind": k, "label": label, "size": sz, "reps": reps, "bin": f"{name}.elf"})

    remote_runner = tmp / "gad_timer.py"
    remote_runner.write_text(f"""import hashlib, json, os, statistics, subprocess, sys, time
rdir = sys.argv[1]
warmup = {warmup}
iters = {iters}
manifest = json.loads(open(os.path.join(rdir, "manifest.json")).read())
def pct(v, p):
    s = sorted(v); k = (len(s)-1)*(p/100.0); f = int(k); c = min(f+1, len(s)-1)
    return s[f] + (k-f)*(s[c]-s[f])
def time_bin(p):
    for _ in range(warmup):
        r = subprocess.run([p], capture_output=True)
        assert not r.stderr, f"trap in {{p}}: {{r.stderr}}"
    ts = []
    for _ in range(iters):
        t0 = time.perf_counter()
        subprocess.run([p], capture_output=True)
        ts.append((time.perf_counter() - t0) * 1000.0)
    return ts
init_ms = {{}}
out = {{}}
for item in manifest:
    p = os.path.join(rdir, item["bin"])
    os.chmod(p, 0o755)
    ts = time_bin(p)
    if item["kind"] == "noop_init":
        init_ms[item["label"]] = statistics.median(ts)
    else:
        base = init_ms[item["label"]]
        reps = item["reps"]
        sz = item["size"]
        net = [max(1e-6, (t - base) / reps) for t in ts]
        p50, p95 = pct(net, 50.0), pct(net, 95.0)
        mb = sz / (1024.0 * 1024.0)
        out.setdefault(item["kind"], {{}})[item["label"]] = {{
            "size_bytes": sz, "reps_per_iter": reps,
            "p50_ms": round(p50, 6), "p95_ms": round(p95, 6),
            "p50_mb_s": round(mb / (p50 / 1000.0), 2),
            "p95_mb_s": round(mb / (p95 / 1000.0), 2),
        }}
out["c_openssl_sha256"] = {{}}
for label, sz in {json.dumps(SIZES)}:
    data = bytes(i % 251 for i in range(sz))
    reps = max(32, int(round((64 * 1048576) / sz)))
    for _ in range(warmup):
        for _ in range(reps): hashlib.sha256(data).digest()
    samples = []
    for _ in range(iters):
        t0 = time.perf_counter()
        for _ in range(reps): hashlib.sha256(data).digest()
        samples.append(((time.perf_counter() - t0) * 1000.0) / reps)
    p50, p95 = pct(samples, 50.0), pct(samples, 95.0)
    mb = sz / (1024.0 * 1024.0)
    out["c_openssl_sha256"][label] = {{
        "size_bytes": sz, "reps_per_iter": reps,
        "p50_ms": round(p50, 6), "p95_ms": round(p95, 6),
        "p50_mb_s": round(mb / (p50 / 1000.0), 2),
        "p95_mb_s": round(mb / (p95 / 1000.0), 2),
    }}
cpu = ""
for l in open("/proc/cpuinfo"):
    if l.startswith("model name"):
        cpu = l.split(":", 1)[1].strip(); break
print(json.dumps({{"cpu": cpu, "results": out}}))
""")
    (tmp / "manifest.json").write_text(json.dumps(manifest))

    try:
        subprocess.check_call(["ssh", "-o", "BatchMode=yes", gad_host, f"mkdir -p {rdir}"])
        files = [str(tmp / item["bin"]) for item in manifest] + [str(tmp / "manifest.json"), str(remote_runner)]
        subprocess.check_call(["scp", "-q"] + files + [f"{gad_host}:{rdir}/"])
        res = subprocess.run(
            ["ssh", "-o", "BatchMode=yes", gad_host, f"python3 {rdir}/gad_timer.py {rdir}"],
            capture_output=True, text=True, check=True, timeout=300
        )
        parsed = json.loads(res.stdout)
        for k, table in parsed["results"].items():
            for label, s in table.items():
                print(f"  [x86_64] {k:22s} {label:7s}: p50={s['p50_ms']:.4f} ms ({s['p50_mb_s']:8.2f} MB/s)  p95={s['p95_ms']:.4f} ms", flush=True)
        return parsed
    finally:
        subprocess.run(["ssh", "-o", "BatchMode=yes", gad_host, f"rm -rf {rdir}"], capture_output=True)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--warmup", type=int, default=3)
    ap.add_argument("--iters", type=int, default=15)
    ap.add_argument("--gad", default=None, help="SSH host for x86-64 hardware benchmarking (e.g. gad@100.82.98.110)")
    ap.add_argument("--out", default=str(OUT_DIR / "results.json"))
    args = ap.parse_args()
    assert args.warmup >= 2 and args.iters >= 11, "AWAI-535 requires warmup >= 2 and iters >= 11"

    cpu_mac = subprocess.check_output(["sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip()
    git_head = subprocess.check_output(["git", "-C", str(ROOT), "rev-parse", "HEAD"], text=True).strip()
    payload = {
        "schema": "amu-simd-crypto-bench-v1",
        "date": "2026-12-15",
        "refs": ["AWAI-533", "KOTOBA-984", "KOTOBA-990", "AWAI-535"],
        "git_head": git_head,
        "protocol": {"mode": "record-only", "warmup": args.warmup, "iters": args.iters, "sizes": [s[0] for s in SIZES]},
        "hosts": {},
    }
    with tempfile.TemporaryDirectory(prefix="amu-simd-bench-") as d:
        tmp = pathlib.Path(d)
        print(f"=== Benchmarking AArch64 macOS ({cpu_mac}) ===", flush=True)
        payload["hosts"]["aarch64-macos"] = {
            "cpu": cpu_mac,
            "os": f"{platform.system()} {platform.release()} ({platform.machine()})",
            "results": bench_aarch64_macos(tmp, args.warmup, args.iters),
        }
        if args.gad:
            print(f"\n=== Benchmarking x86-64 Linux ({args.gad}) ===", flush=True)
            gad_data = bench_x86_64_gad(tmp, args.gad, args.warmup, args.iters)
            payload["hosts"]["x86_64-linux"] = {
                "host": args.gad,
                "cpu": gad_data["cpu"],
                "os": "Linux x86_64 (static ELF64)",
                "results": gad_data["results"],
            }
    out_path = pathlib.Path(args.out)
    out_path.write_text(json.dumps(payload, indent=2) + "\n")
    print(f"\nWrote {out_path}")

if __name__ == "__main__":
    main()
