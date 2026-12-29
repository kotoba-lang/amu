"""preview.4 vectors benchmark harness (Apple M4): C (clang -O2), Rust (rustc -O), preview.3, p4 (c45b19955).

Runs 24 alternating rounds (after 2 warmups per binary) with /usr/bin/time -l.
Saves raw per-run JSON to /private/tmp/amu-p4-bench/results.json.
"""
import hashlib, json, os, platform, re, shutil, statistics, struct, subprocess, sys, time
from pathlib import Path

BASE = Path("/private/tmp/amu-p4-bench")
P3_CC = BASE / "preview3/amu-full-p3.macho"
P3_PK = BASE / "preview3/packager-p3.macho"
P3_CLI = BASE / "preview3/amu-cli-p3.macho"
P4_CC = BASE / "p4/amu-full-p4.macho"
P4_PK = BASE / "p4/packager-p4.macho"
PROJ = BASE / "proj/refactor-suite"
RUSTC = "/opt/homebrew/bin/rustc"
CLANG = "/usr/bin/clang"
WORK = BASE / "work"
WORK.mkdir(parents=True, exist_ok=True)
REPS = 24

def native_run(exe, cwd, args, timeout=180):
    fd = os.open(str(cwd), os.O_RDONLY | os.O_DIRECTORY)
    saved = None
    try:
        if fd != 3:
            try: saved = os.dup(3)
            except OSError: pass
            os.dup2(fd, 3)
        return subprocess.run([str(exe)] + list(args), cwd=str(cwd),
                              env={"PATH": "/usr/bin:/bin", "LANG": "C", "TMPDIR": str(cwd)},
                              capture_output=True, text=True, timeout=timeout, pass_fds=(3,))
    finally:
        if fd != 3:
            if saved is None: os.close(3)
            else: os.dup2(saved, 3); os.close(saved)
        os.close(fd)

def sign(src, dst):
    shutil.copy2(src, dst)
    subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", "--timestamp=none", str(dst)], check=True, capture_output=True)
    os.chmod(dst, 0o755)

def build_kotoba(cc, pk, name, code, mode="amu-program"):
    d = WORK / name
    if d.exists(): shutil.rmtree(d)
    d.mkdir(parents=True)
    kt = d / "p.kotoba"
    kt.write_text(code)
    r = native_run(cc, d, ["compile", "p.kotoba", "--target", "aarch64-macos", "--output", "p.kseed"])
    assert r.returncode == 0, f"compile {name}: {r.stderr[-300:]}"
    r = native_run(cc, d, ["extract-native", "p.kseed", "--symbol", "main", "--output", "p.raw"])
    assert r.returncode == 0, f"extract {name}: {r.stderr[-300:]}"
    off = re.search(r":offset (\d+),", r.stdout).group(1)
    r = native_run(pk, d, ["p-u.macho", "p.raw", mode, off, "p.kotoba"])
    assert r.returncode == 0, f"pack {name}: {r.stderr[-300:]}"
    exe = d / "p.macho"
    sign(d / "p-u.macho", exe)
    return exe

def build_kotoba_multimodule(cc, pk, name, proj_dir, entry_rel):
    d = WORK / name
    if d.exists(): shutil.rmtree(d)
    d.mkdir(parents=True)
    src_dir = d / "src"
    shutil.copytree(proj_dir, src_dir)
    virt = "/src"
    files = sorted(src_dir.rglob("*.kotoba"))
    entries = []
    for p in files:
        rel = p.relative_to(src_dir).as_posix()
        h = hashlib.sha256(p.read_bytes()).hexdigest()
        entries.append(f"file {h} {virt}/{rel}\n")
    lock_text = f"KSL1\nentry {virt}/{entry_rel}\nroot {virt}\n" + "".join(entries)
    (d / "p.ksl").write_text(lock_text)
    lsha = hashlib.sha256(lock_text.encode()).hexdigest()
    r = native_run(cc, d, ["compile", f"{virt}/{entry_rel}", "--target", "aarch64-macos", "--output", "p.kseed",
                           "--source-path", virt, "--source-lock", "p.ksl", "--source-lock-sha256", lsha])
    assert r.returncode == 0, f"compile mm {name}: {r.stderr[-400:]}"
    r = native_run(cc, d, ["extract-native", "p.kseed", "--symbol", "main", "--output", "p.raw"])
    assert r.returncode == 0, f"extract mm {name}: {r.stderr[-300:]}"
    off = re.search(r":offset (\d+),", r.stdout).group(1)
    r = native_run(pk, d, ["p-u.macho", "p.raw", "amu-program", off, f"src/{entry_rel}"])
    assert r.returncode == 0, f"pack mm {name}: {r.stderr[-300:]}"
    exe = d / "p.macho"
    sign(d / "p-u.macho", exe)
    return exe

def build_c(name, code):
    d = WORK / name
    if d.exists(): shutil.rmtree(d)
    d.mkdir(parents=True)
    src = d / "p.c"
    src.write_text(code)
    exe = d / "p"
    subprocess.run([CLANG, "-O2", str(src), "-o", str(exe)], check=True)
    return exe

def build_rs(name, code):
    d = WORK / name
    if d.exists(): shutil.rmtree(d)
    d.mkdir(parents=True)
    src = d / "p.rs"
    src.write_text(code)
    exe = d / "p"
    subprocess.run([RUSTC, "-O", str(src), "-o", str(exe)], check=True)
    return exe

def time_l(exe, timeout=60):
    t0 = time.perf_counter_ns()
    try:
        r = subprocess.run(["/usr/bin/time", "-l", str(exe)], capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return "timeout", "", -1, -1, -1
    ms = (time.perf_counter_ns() - t0) / 1e6
    m_rss = re.search(r"(\d+)\s+maximum resident set size", r.stderr)
    m_rec = re.search(r"(\d+)\s+page reclaims", r.stderr)
    return r.returncode, r.stdout.strip(), ms, (int(m_rss.group(1)) if m_rss else -1), (int(m_rec.group(1)) if m_rec else -1)

def bench_group(label, bins, want, reps=REPS):
    active = {}
    stopped = {}
    for k, exe in bins.items():
        r0 = time_l(exe)
        if r0[0] != 0 or r0[1] != want:
            print(f"  {label} [{k}]: STOPPED/MISMATCH rc={r0[0]} out={r0[1]!r} (want {want})", flush=True)
            stopped[k] = {"rc": r0[0], "stdout": r0[1], "bytes": exe.stat().st_size}
            continue
        r1 = time_l(exe)
        assert r1[0] == 0 and r1[1] == want
        active[k] = exe
    labels = list(active.keys())
    runs = {k: [] for k in labels}
    for rep in range(reps):
        # Rotate order evenly across rounds so no variant gets a fixed position advantage.
        rot = rep % len(labels)
        order = labels[rot:] + labels[:rot]
        for k in order:
            rc, out, ms, rss, rec = time_l(active[k])
            assert rc == 0 and out == want, f"{label}[{k}] rep {rep}: rc={rc} out={out!r}"
            runs[k].append({"rep": rep, "wall_ms": round(ms, 3), "max_rss_bytes": rss, "page_reclaims": rec})
    summary = {}
    print(f"=== {label} (want={want}, {reps} rotating reps) ===", flush=True)
    for k in labels:
        ws = [x["wall_ms"] for x in runs[k]]
        rs = [x["max_rss_bytes"] for x in runs[k]]
        rc = [x["page_reclaims"] for x in runs[k]]
        s = {
            "median_ms": round(statistics.median(ws), 3),
            "min_ms": round(min(ws), 3),
            "max_ms": round(max(ws), 3),
            "p90_ms": round(sorted(ws)[int(0.9 * (len(ws) - 1))], 3),
            "median_rss_bytes": int(statistics.median(rs)),
            "median_reclaims": int(statistics.median(rc)),
            "binary_bytes": active[k].stat().st_size,
        }
        summary[k] = s
        print(f"  {k:10s}: med {s['median_ms']:7.3f} ms (min {s['min_ms']:6.3f}, max {s['max_ms']:6.3f}) | rss {s['median_rss_bytes']/1048576:7.2f} MiB | rec {s['median_reclaims']:6d} | {s['binary_bytes']} B", flush=True)
    for k, st in stopped.items():
        summary[k] = {"stopped": st}
    return {"expected": want, "reps": reps, "summary": summary, "runs": runs, "stopped": stopped}

# ---- Sources ----
K_BINARY_HEAP_10K = """(ns bheap (:export [main]))
(defn- sift-up [h :vector-i64 i :i64] :i64
  (loop [k i]
    (if (= k 0) 0
      (let [p (quot (- k 1) 2)
            vk (vector-at h k)
            vp (vector-at h p)]
        (if (< vk vp)
          (let [_ (vector-assoc! h k vp)
                _ (vector-assoc! h p vk)]
            (recur p))
          0)))))
(defn- sift-down [h :vector-i64 n :i64] :i64
  (loop [k 0]
    (let [l (+ (* 2 k) 1) r (+ l 1)]
      (if (>= l n) 0
        (let [vl (vector-at h l)
              best (if (and (< r n) (< (vector-at h r) vl)) r l)
              vb (vector-at h best)
              vk (vector-at h k)]
          (if (< vb vk)
            (let [_ (vector-assoc! h k vb)
                  _ (vector-assoc! h best vk)]
              (recur best))
            0))))))
(defn main [] :i64
  (let [n 10000
        h (loop [i 0 a []]
            (if (= i n) a
              (let [x (rem (+ (* i 48271) 12345) 100003)
                    a2 (conj a x)
                    _ (sift-up a2 i)]
                (recur (+ i 1) a2))))]
    (loop [m n s 0]
      (if (= m 0) s
        (let [top (vector-at h 0)
              last (vector-at h (- m 1))
              _ (vector-assoc! h 0 last)
              _ (sift-down h (- m 1))]
          (recur (- m 1) (+ s (rem top 97))))))))
"""

C_BINARY_HEAP_10K = r"""#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
static void sift_up(int64_t *h, int64_t i) {
  int64_t k = i;
  while (k != 0) {
    int64_t p = (k - 1) / 2;
    int64_t vk = h[k], vp = h[p];
    if (vk < vp) { h[k] = vp; h[p] = vk; k = p; } else break;
  }
}
static void sift_down(int64_t *h, int64_t n) {
  int64_t k = 0;
  for (;;) {
    int64_t l = 2 * k + 1, r = l + 1;
    if (l >= n) break;
    int64_t vl = h[l];
    int64_t best = (r < n && h[r] < vl) ? r : l;
    int64_t vb = h[best], vk = h[k];
    if (vb < vk) { h[k] = vb; h[best] = vk; k = best; } else break;
  }
}
int main(void) {
  int64_t n = 10000, cap = 0, len = 0;
  int64_t *h = NULL;
  for (int64_t i = 0; i < n; i++) {
    int64_t x = (i * 48271 + 12345) % 100003;
    if (len == cap) { cap = cap ? cap * 2 : 4; h = realloc(h, (size_t)cap * sizeof(int64_t)); }
    h[len++] = x;
    sift_up(h, i);
  }
  int64_t s = 0;
  for (int64_t m = n; m > 0; m--) {
    int64_t top = h[0], last = h[m - 1];
    h[0] = last;
    sift_down(h, m - 1);
    s += top % 97;
  }
  free(h);
  printf("%lld\n", (long long)s);
  return 0;
}
"""

RS_BINARY_HEAP_10K = r"""fn sift_up(h: &mut [i64], mut k: usize) {
    while k != 0 {
        let p = (k - 1) / 2;
        if h[k] < h[p] { h.swap(k, p); k = p; } else { break; }
    }
}
fn sift_down(h: &mut [i64], n: usize) {
    let mut k = 0;
    loop {
        let l = 2 * k + 1;
        let r = l + 1;
        if l >= n { break; }
        let best = if r < n && h[r] < h[l] { r } else { l };
        if h[best] < h[k] { h.swap(k, best); k = best; } else { break; }
    }
}
fn main() {
    let n: i64 = 10000;
    let mut h: Vec<i64> = Vec::new();
    for i in 0..n {
        let x = (i * 48271 + 12345) % 100003;
        h.push(x);
        sift_up(&mut h, i as usize);
    }
    let mut s: i64 = 0;
    let mut m = n as usize;
    while m > 0 {
        let top = h[0];
        let last = h[m - 1];
        h[0] = last;
        sift_down(&mut h, m - 1);
        s += top % 97;
        m -= 1;
    }
    println!("{}", s);
}
"""

K_SIEVE_10M = """(ns sieve (:export [main]))
(defn- mark [v :vector-i64 p :i64 n :i64] :i64
  (loop [j (* p p)]
    (if (>= j n) 0
      (let [_ (vector-assoc! v j 1)]
        (recur (+ j p))))))
(defn main [] :i64
  (let [n 10000000
        v (vector-alloc n)
        _ (loop [p 2]
            (if (> (* p p) n) 0
              (let [_ (if (= (vector-at v p) 0) (mark v p n) 0)]
                (recur (+ p 1)))))]
    (loop [i 2 c 0]
      (if (= i n) c
        (recur (+ i 1) (+ c (if (= (vector-at v i) 0) 1 0)))))))
"""

C_SIEVE_10M = r"""#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
static void mark(int64_t *v, int64_t p, int64_t n) {
  for (int64_t j = p * p; j < n; j += p) v[j] = 1;
}
int main(void) {
  int64_t n = 10000000;
  int64_t *v = calloc((size_t)n, sizeof(int64_t));
  for (int64_t p = 2; p * p <= n; p++) if (v[p] == 0) mark(v, p, n);
  int64_t c = 0;
  for (int64_t i = 2; i < n; i++) if (v[i] == 0) c++;
  free(v);
  printf("%lld\n", (long long)c);
  return 0;
}
"""

RS_SIEVE_10M = r"""fn mark(v: &mut [i64], p: usize, n: usize) {
    let mut j = p * p;
    while j < n { v[j] = 1; j += p; }
}
fn main() {
    let n: usize = 10_000_000;
    let mut v = vec![0i64; n];
    let mut p: usize = 2;
    while p * p <= n {
        if v[p] == 0 { mark(&mut v, p, n); }
        p += 1;
    }
    let mut c: i64 = 0;
    for i in 2..n { if v[i] == 0 { c += 1; } }
    println!("{}", c);
}
"""

K_ONE_USER_HEAP = """(ns u (:export [main]))
(defn- swap [h :vector-i64 i :i64 j :i64] :vector-i64
  (let [a (vector-at h i) b (vector-at h j)] (vector-assoc! (vector-assoc! h i b) j a)))
(defn- up [h :vector-i64 i :i64] :vector-i64
  (if (= i 1) h (let [p (quot i 2)] (if (< (vector-at h i) (vector-at h p)) (up (swap h i p) p) h))))
(defn- least [h :vector-i64 i :i64 n :i64] :i64
  (let [l (* 2 i) r (+ l 1)
        m (if (and (<= l n) (< (vector-at h l) (vector-at h i))) l i)]
    (if (and (<= r n) (< (vector-at h r) (vector-at h m))) r m)))
(defn- down [h :vector-i64 i :i64 n :i64] :vector-i64
  (let [m (least h i n)] (if (= m i) h (down (swap h i m) m n))))
(defn- push [h :vector-i64 x :i64] :vector-i64
  (let [n (+ (vector-at h 0) 1)
        g (if (< n (vector-count h)) (vector-assoc! h n x) (vector-conj h x))]
    (up (vector-assoc! g 0 n) n)))
(defn- top [h :vector-i64] :i64 (vector-at h 1))
(defn- pop1 [h :vector-i64] :vector-i64
  (let [n (vector-at h 0) g (vector-assoc! (swap h 1 n) 0 (- n 1))] (down g 1 (- n 1))))
(defn- fill [h :vector-i64 i :i64 n :i64 x :i64] :vector-i64
  (if (= i n) h (recur (push h (rem x 1000003)) (+ i 1) n (rem (+ (* x 1103515245) 12345) 2147483648))))
(defn main [] :i64
  (loop [h (fill (vector-conj (vector-i64) 0) 0 100000 42) i 0 last 0 s 0]
    (if (= i 100000) (+ (* s 10) (if (= (vector-at h 0) 0) 1 0))
      (let [t (top h)] (recur (pop1 h) (+ i 1) t (if (< t last) -1000000 (rem (+ (* s 31) t) 1000000007)))))))
"""

C_ONE_USER_HEAP = r"""#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
typedef struct { int64_t *d; int64_t len, cap; } Vec;
static void vpush(Vec *v, int64_t x) {
  if (v->len == v->cap) { v->cap = v->cap ? v->cap * 2 : 4; v->d = realloc(v->d, (size_t)v->cap * sizeof(int64_t)); }
  v->d[v->len++] = x;
}
static void vswap(Vec *v, int64_t i, int64_t j) { int64_t a = v->d[i], b = v->d[j]; v->d[i] = b; v->d[j] = a; }
static void up(Vec *v, int64_t i) {
  while (i != 1) { int64_t p = i / 2; if (v->d[i] < v->d[p]) { vswap(v, i, p); i = p; } else break; }
}
static void down(Vec *v, int64_t i, int64_t n) {
  for (;;) {
    int64_t l = 2 * i, r = l + 1;
    int64_t m = (l <= n && v->d[l] < v->d[i]) ? l : i;
    if (r <= n && v->d[r] < v->d[m]) m = r;
    if (m == i) break;
    vswap(v, i, m); i = m;
  }
}
int main(void) {
  Vec h = {NULL, 0, 0};
  vpush(&h, 0);
  int64_t x = 42;
  for (int64_t i = 0; i < 100000; i++) {
    int64_t n = h.d[0] + 1;
    if (n < h.len) h.d[n] = x % 1000003; else vpush(&h, x % 1000003);
    h.d[0] = n;
    up(&h, n);
    x = (x * 1103515245LL + 12345LL) % 2147483648LL;
  }
  int64_t last = 0, s = 0;
  for (int64_t i = 0; i < 100000; i++) {
    int64_t t = h.d[1];
    int64_t n = h.d[0];
    vswap(&h, 1, n);
    h.d[0] = n - 1;
    down(&h, 1, n - 1);
    s = (t < last) ? -1000000 : ((s * 31 + t) % 1000000007LL);
    last = t;
  }
  int64_t out = s * 10 + (h.d[0] == 0 ? 1 : 0);
  free(h.d);
  printf("%lld\n", (long long)out);
  return 0;
}
"""

RS_ONE_USER_HEAP = r"""fn vswap(h: &mut [i64], i: usize, j: usize) { h.swap(i, j); }
fn up(h: &mut [i64], mut i: usize) {
    while i != 1 {
        let p = i / 2;
        if h[i] < h[p] { vswap(h, i, p); i = p; } else { break; }
    }
}
fn down(h: &mut [i64], mut i: usize, n: usize) {
    loop {
        let l = 2 * i;
        let r = l + 1;
        let mut m = if l <= n && h[l] < h[i] { l } else { i };
        if r <= n && h[r] < h[m] { m = r; }
        if m == i { break; }
        vswap(h, i, m);
        i = m;
    }
}
fn main() {
    let mut h: Vec<i64> = vec![0];
    let mut x: i64 = 42;
    for _ in 0..100_000 {
        let n = (h[0] + 1) as usize;
        let v = x % 1_000_003;
        if n < h.len() { h[n] = v; } else { h.push(v); }
        h[0] = n as i64;
        up(&mut h, n);
        x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
    }
    let mut last: i64 = 0;
    let mut s: i64 = 0;
    for _ in 0..100_000 {
        let t = h[1];
        let n = h[0] as usize;
        vswap(&mut h, 1, n);
        h[0] = (n - 1) as i64;
        down(&mut h, 1, n - 1);
        s = if t < last { -1_000_000 } else { (s * 31 + t) % 1_000_000_007 };
        last = t;
    }
    println!("{}", s * 10 + if h[0] == 0 { 1 } else { 0 });
}
"""

K_ONE_USER_QUEUE = """(ns u (:export [main]))
(defn- put [q :vector-i64 x :i64] :vector-i64 (vector-conj q x))
(defn- first1 [q :vector-i64] :i64 (vector-at q (vector-at q 0)))
(defn- take1 [q :vector-i64] :vector-i64 (vector-assoc! q 0 (+ 1 (vector-at q 0))))
(defn- size [q :vector-i64] :i64 (- (vector-count q) (vector-at q 0)))
(defn main [] :i64
  (loop [q (vector-conj (vector-i64) 1) i 0 a 0]
    (if (= i 60000) (+ (* a 10) (if (= (size q) 60000) 1 0))
      (let [r (put (put q i) (+ i 7)) x (first1 r)] (recur (take1 r) (+ i 1) (rem (+ (* a 7) x) 1000000007))))))
"""

C_ONE_USER_QUEUE = r"""#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
int main(void) {
  int64_t cap = 4, len = 1;
  int64_t *q = malloc((size_t)cap * sizeof(int64_t));
  q[0] = 1;
  int64_t a = 0;
  for (int64_t i = 0; i < 60000; i++) {
    if (len + 2 > cap) { cap *= 2; q = realloc(q, (size_t)cap * sizeof(int64_t)); }
    q[len++] = i;
    q[len++] = i + 7;
    int64_t x = q[q[0]];
    q[0] += 1;
    a = (a * 7 + x) % 1000000007LL;
  }
  int64_t out = a * 10 + ((len - q[0]) == 60000 ? 1 : 0);
  free(q);
  printf("%lld\n", (long long)out);
  return 0;
}
"""

RS_ONE_USER_QUEUE = r"""fn main() {
    let mut q: Vec<i64> = vec![1];
    let mut a: i64 = 0;
    for i in 0..60_000i64 {
        q.push(i);
        q.push(i + 7);
        let head = q[0] as usize;
        let x = q[head];
        q[0] = (head + 1) as i64;
        a = (a * 7 + x) % 1_000_000_007;
    }
    let size = (q.len() as i64) - q[0];
    println!("{}", a * 10 + if size == 60_000 { 1 } else { 0 });
}
"""

K_ONE_USER_STACK = """(ns u (:export [main]))
(defn- push [s :vector-i64 x :i64] :vector-i64
  (let [n (+ (vector-at s 0) 1) t (if (< n (vector-count s)) (vector-assoc! s n x) (vector-conj s x))] (vector-assoc! t 0 n)))
(defn- peek1 [s :vector-i64] :i64 (vector-at s (vector-at s 0)))
(defn- pop1 [s :vector-i64] :vector-i64 (vector-assoc! s 0 (- (vector-at s 0) 1)))
(defn- height [s :vector-i64] :i64 (vector-at s 0))
(defn main [] :i64
  (let [s (loop [s (vector-conj (vector-i64) 0) i 0] (if (= i 300000) s (recur (pop1 (push (push s i) (* 2 i))) (+ i 1))))]
    (loop [s s a 0] (if (= (height s) 0) a (let [x (peek1 s)] (recur (pop1 s) (rem (+ (* a 7) x) 1000000007)))))))
"""

C_ONE_USER_STACK = r"""#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
typedef struct { int64_t *d; int64_t len, cap; } Vec;
static void vpush(Vec *v, int64_t x) {
  int64_t n = v->d[0] + 1;
  if (n < v->len) v->d[n] = x;
  else {
    if (v->len == v->cap) { v->cap = v->cap ? v->cap * 2 : 4; v->d = realloc(v->d, (size_t)v->cap * sizeof(int64_t)); }
    v->d[v->len++] = x;
  }
  v->d[0] = n;
}
int main(void) {
  Vec s = {malloc(4 * sizeof(int64_t)), 1, 4};
  s.d[0] = 0;
  for (int64_t i = 0; i < 300000; i++) { vpush(&s, i); vpush(&s, 2 * i); s.d[0] -= 1; }
  int64_t a = 0;
  while (s.d[0] != 0) { int64_t x = s.d[s.d[0]]; s.d[0] -= 1; a = (a * 7 + x) % 1000000007LL; }
  free(s.d);
  printf("%lld\n", (long long)a);
  return 0;
}
"""

RS_ONE_USER_STACK = r"""fn push(s: &mut Vec<i64>, x: i64) {
    let n = (s[0] + 1) as usize;
    if n < s.len() { s[n] = x; } else { s.push(x); }
    s[0] = n as i64;
}
fn main() {
    let mut s: Vec<i64> = vec![0];
    for i in 0..300_000i64 {
        push(&mut s, i);
        push(&mut s, 2 * i);
        s[0] -= 1;
    }
    let mut a: i64 = 0;
    while s[0] != 0 {
        let top = s[0] as usize;
        let x = s[top];
        s[0] = (top - 1) as i64;
        a = (a * 7 + x) % 1_000_000_007;
    }
    println!("{}", a);
}
"""

K_SCOPE_OUTER_300K = """(ns scol (:export [main]))
(defn main [] :i64
  (let [v (vector-alloc 1000)]
    (loop [i 0 a v s 0]
      (if (>= i 300000) (+ s (vector-at a 0))
        (let [t (arena-scope (count (conj a i)))]
          (recur (+ i 1) (vector-assoc! a 0 i) (+ s t)))))))
"""

def main():
    meta = {
        "cpu": subprocess.check_output(["/usr/sbin/sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip(),
        "memory_bytes": int(subprocess.check_output(["/usr/sbin/sysctl", "-n", "hw.memsize"], text=True).strip()),
        "os": platform.platform(),
        "clang": subprocess.check_output([CLANG, "--version"], text=True).splitlines()[0],
        "rustc": subprocess.check_output([RUSTC, "--version"], text=True).strip(),
        "load_before": subprocess.check_output(["/usr/bin/uptime"], text=True).strip(),
        "preview3_compiler_sha256": hashlib.sha256(P3_CC.read_bytes()).hexdigest(),
        "preview3_packager_sha256": hashlib.sha256(P3_PK.read_bytes()).hexdigest(),
        "p4_commit": "c45b199553d56a825a61de5988d4991bf19e69bb",
        "p4_compiler_sha256": hashlib.sha256(P4_CC.read_bytes()).hexdigest(),
        "p4_packager_sha256": hashlib.sha256(P4_PK.read_bytes()).hexdigest(),
        "reps": REPS,
    }
    results = {"meta": meta, "programs": {}}

    # 1. refactor-suite (C, Rust, preview.3, p4)
    rs_c_dir = WORK / "rs_c"
    if rs_c_dir.exists(): shutil.rmtree(rs_c_dir)
    shutil.copytree(PROJ / "c", rs_c_dir)
    rs_c = rs_c_dir / "refactor-suite-c"
    c_srcs = sorted(str(p) for p in rs_c_dir.glob("*.c"))
    subprocess.run([CLANG, "-O2", *c_srcs, "-o", str(rs_c)], check=True)

    rs_rs_dir = WORK / "rs_rs"
    if rs_rs_dir.exists(): shutil.rmtree(rs_rs_dir)
    shutil.copytree(PROJ / "rust", rs_rs_dir)
    rs_rs = rs_rs_dir / "refactor-suite-rs"
    subprocess.run([RUSTC, "--edition=2021", "-O", str(rs_rs_dir / "src/main.rs"), "-o", str(rs_rs)], check=True)

    rs_p3 = build_kotoba_multimodule(P3_CC, P3_PK, "rs_p3", PROJ / "kotoba", "refactor_suite/entry.kotoba")
    rs_p4 = build_kotoba_multimodule(P4_CC, P4_PK, "rs_p4", PROJ / "kotoba", "refactor_suite/entry.kotoba")
    results["programs"]["refactor_suite"] = bench_group("refactor_suite", {"clang_o2": rs_c, "rustc_o": rs_rs, "preview3": rs_p3, "p4": rs_p4}, "995581707")

    # 2-6. Standalone acceptance programs (C, Rust, preview.3, p4)
    for name, want, ksrc, csrc, rssrc in [
        ("binary_heap_10k", "479874", K_BINARY_HEAP_10K, C_BINARY_HEAP_10K, RS_BINARY_HEAP_10K),
        ("sieve_10m", "664579", K_SIEVE_10M, C_SIEVE_10M, RS_SIEVE_10M),
        ("one_user_heap", "5506223971", K_ONE_USER_HEAP, C_ONE_USER_HEAP, RS_ONE_USER_HEAP),
        ("one_user_queue", "7530113091", K_ONE_USER_QUEUE, C_ONE_USER_QUEUE, RS_ONE_USER_QUEUE),
        ("one_user_stack", "510168411", K_ONE_USER_STACK, C_ONE_USER_STACK, RS_ONE_USER_STACK),
    ]:
        bins = {
            "clang_o2": build_c(f"{name}_c", csrc),
            "rustc_o": build_rs(f"{name}_rs", rssrc),
            "preview3": build_kotoba(P3_CC, P3_PK, f"{name}_p3", ksrc),
            "p4": build_kotoba(P4_CC, P4_PK, f"{name}_p4", ksrc),
        }
        results["programs"][name] = bench_group(name, bins, want)

    # 7. scope_conj_outer_loop_300k (preview.3 vs p4)
    sc_p3 = build_kotoba(P3_CC, P3_PK, "scope_outer_p3", K_SCOPE_OUTER_300K)
    sc_p4 = build_kotoba(P4_CC, P4_PK, "scope_outer_p4", K_SCOPE_OUTER_300K)
    results["programs"]["scope_conj_outer_loop_300k"] = bench_group("scope_conj_outer_loop_300k", {"preview3": sc_p3, "p4": sc_p4}, "300599999")

    meta["load_after"] = subprocess.check_output(["/usr/bin/uptime"], text=True).strip()
    out_file = BASE / "results.json"
    out_file.write_text(json.dumps(results, indent=2) + "\n")
    print("SAVED", out_file, flush=True)

if __name__ == "__main__":
    main()
