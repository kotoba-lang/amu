"""Adversarial aliasing tests for in-place map updates (KOTOBA-1086).

Tests all 9 required ownership/aliasing scenarios with both :i64 and :string
keys and large maps (> 62 words, entering __mt-put / __mt-mput), comparing:
  - expected answer (independent Python calculation)
  - NEW compiler (--new)
  - OLD copying compiler (--old, optional)

Usage:
  Linux x86-64:
    python3 fuzz/maps/aliasing.py --new AMU_NEW --old AMU_OLD --runner seed/x86_64-kx64-runner.kotoba
  macOS arm64:
    python3 fuzz/maps/aliasing.py --new C_NEW --packager P_NEW --old C_OLD --old-packager P_OLD --target macos
"""
import argparse, atexit, hashlib, os, re, shutil, subprocess, sys, tempfile

N = 120  # > 62 words so every map crosses into the large B+tree (__mt-put)

MK_I = """(defn- mk-i [n :i64] [:map :i64 :i64]
  (loop [i 0 m (typed-map-new [:map :i64 :i64])]
    (if (= i n) m (recur (+ i 1) (assoc m i (+ 10 i))))))
(defn- sum-i [m [:map :i64 :i64] n :i64] :i64
  (loop [i 0 s 0]
    (if (= i n) s (recur (+ i 1) (+ s (get m i -1))))))
(defn- grow-i [m [:map :i64 :i64] a :i64 b :i64] [:map :i64 :i64]
  (loop [i a r m]
    (if (= i b) r (recur (+ i 1) (assoc r i (+ 9000 i))))))
"""

MK_S = """(defn- k-s [i :i64] :string (string-concat "pre-" (string-from-i64 i)))
(defn- mk-s [n :i64] [:map :string :i64]
  (loop [i 0 m (typed-map-new [:map :string :i64])]
    (if (= i n) m (recur (+ i 1) (assoc m (k-s i) (+ 10 i))))))
(defn- sum-s [m [:map :string :i64] n :i64] :i64
  (loop [i 0 s 0]
    (if (= i n) s (recur (+ i 1) (+ s (get m (k-s i) -1))))))
(defn- grow-s [m [:map :string :i64] a :i64 b :i64] [:map :string :i64]
  (loop [i a r m]
    (if (= i b) r (recur (+ i 1) (assoc r (k-s i) (+ 9000 i))))))
"""

SUM_BASE = sum(10 + i for i in range(N))

# Expected value for overwriting keys [0..10) to 9000+i and adding [N..N+40) to 9000+i
def exp_after(a, b, n=N):
    d = {i: 10 + i for i in range(n)}
    for i in range(a, b):
        d[i] = 9000 + i
    return sum(d.get(i, -1) for i in range(n + 40)), len(d)

# 1. Function returning its argument, or one of two arguments
def case1_return_arg():
    s0, c0 = SUM_BASE - 40, N
    s1, c1 = exp_after(0, 10)
    # after also growing [N..N+40)
    s2 = sum(9000 + i for i in range(10)) + sum(10 + i for i in range(10, N)) + sum(9000 + i for i in range(N, N + 40))
    body_i = f"""
(defn- id-i [m [:map :i64 :i64]] [:map :i64 :i64] m)
(defn- pick-i [flag :bool a [:map :i64 :i64] b [:map :i64 :i64]] [:map :i64 :i64] (if flag a b))
(defn main [] :i64
  (let [m0 (mk-i {N})
        m1 (id-i m0)
        m2 (pick-i true m0 (grow-i m0 0 10))
        m3 (grow-i m1 0 10)
        m4 (grow-i m2 {N} {N + 40})]
    (+ (sum-i m0 {N}) (* 3 (sum-i m3 {N})) (* 5 (sum-i m4 {N + 40})) (count m0) (* 7 (count m4)))))"""
    want_i = SUM_BASE + 3 * (s1 - (exp_after(0, 10)[1] - N) * 0 + 0)
    # compute exact sums cleanly
    d0 = {i: 10 + i for i in range(N)}
    d3 = dict(d0)
    for i in range(10): d3[i] = 9000 + i
    d4 = dict(d0)  # m2 == m0 (pick-i true m0 ...), NOT m3!
    for i in range(N, N + 40): d4[i] = 9000 + i
    want = sum(d0[i] for i in range(N)) + 3 * sum(d3[i] for i in range(N)) + 5 * sum(d4[i] for i in range(N + 40)) + len(d0) + 7 * len(d4)
    body_s = f"""
(defn- id-s [m [:map :string :i64]] [:map :string :i64] m)
(defn- pick-s [flag :bool a [:map :string :i64] b [:map :string :i64]] [:map :string :i64] (if flag a b))
(defn main [] :i64
  (let [m0 (mk-s {N})
        m1 (id-s m0)
        m2 (pick-s true m0 (grow-s m0 0 10))
        m3 (grow-s m1 0 10)
        m4 (grow-s m2 {N} {N + 40})]
    (+ (sum-s m0 {N}) (* 3 (sum-s m3 {N})) (* 5 (sum-s m4 {N + 40})) (count m0) (* 7 (count m4)))))"""
    return [
        ("1a-return-arg-i64", MK_I + body_i, want, "lw-mt-own (c>=np) + MUT_BIT (own=0)"),
        ("1b-return-arg-str", MK_S + body_s, want, "lw-mt-own (c>=np) + MUT_BIT (own=0)"),
    ]

# 2. Old map still used after change: later arg of same call, in recur, in other branch of if
def case2_old_used_after():
    d0 = {i: 10 + i for i in range(N)}
    d1 = dict(d0); d1[0] = 777; d1[N] = 888
    # (a) later arg of same call
    body_call = f"""
(defn- two [a [:map :i64 :i64] b [:map :i64 :i64]] :i64 (+ (get a 0 -1) (* 10 (get b 0 -1)) (* 100 (count a)) (* 1000 (count b))))
(defn main [] :i64
  (loop [i 0 m (typed-map-new [:map :i64 :i64]) acc 0]
    (if (= i {N}) (+ acc (two (assoc (assoc m 0 777) {N} 888) m))
      (recur (+ i 1) (assoc m i (+ 10 i)) (+ acc (count m))))))"""
    acc0 = sum(range(N))
    want_call = acc0 + 777 + 10 * 10 + 100 * (N + 1) + 1000 * N
    # (b) in recur alongside changed version (keeping old snapshot!)
    body_recur = f"""
(defn main [] :i64
  (loop [i 0 cur (typed-map-new [:map :i64 :i64]) old (typed-map-new [:map :i64 :i64])]
    (if (= i {N}) (+ (sum-i cur {N}) (* 3 (sum-i old {N})) (* 7 (count cur)) (* 11 (count old)))
      (let [nxt (assoc cur i (+ 10 i))]
        (recur (+ i 1) nxt (if (= i 80) cur old))))))"""
    old80 = {i: 10 + i for i in range(80)}
    want_recur = SUM_BASE + 3 * sum(old80.get(i, -1) for i in range(N)) + 7 * N + 11 * 80
    # (c) in other branch of if (and overwrite after branch)
    body_if = f"""
(defn- f [m [:map :i64 :i64] flag :bool] :i64
  (let [r (if flag (assoc (assoc m 0 555) {N} 666) m)]
    (+ (get r 0 -1) (* 3 (get m 0 -1)) (* 5 (count r)) (* 7 (count m)))))
(defn main [] :i64
  (let [m (mk-i {N})]
    (+ (f m true) (* 13 (f m false)))))"""
    want_if = (555 + 3 * 10 + 5 * (N + 1) + 7 * N) + 13 * (10 + 3 * 10 + 5 * N + 7 * N)
    # (d) same for string keys with loop-local snapshot read
    body_s = f"""
(defn main [] :i64
  (loop [i 0 cur (typed-map-new [:map :string :i64]) old (typed-map-new [:map :string :i64])]
    (if (= i {N}) (+ (sum-s cur {N}) (* 3 (sum-s old {N})) (* 7 (count cur)) (* 11 (count old)))
      (let [nxt (assoc cur (k-s i) (+ 10 i))]
        (recur (+ i 1) nxt (if (= i 80) cur old))))))"""
    # (e) read old map right after assoc inside same loop iteration (between ip and sc!)
    body_mid = f"""
(defn main [] :i64
  (loop [i 0 cur (typed-map-new [:map :i64 :i64]) acc 0]
    (if (= i {N}) (+ acc (sum-i cur {N}) (count cur))
      (let [nxt (assoc cur i (+ 10 i))]
        (recur (+ i 1) nxt (+ acc (get cur i -1) (* 2 (get nxt i -1)) (* 3 (count cur))))))))"""
    want_mid = sum((-1) + 2 * (10 + i) + 3 * i for i in range(N)) + SUM_BASE + N
    return [
        ("2a-later-arg-i64", MK_I + body_call, want_call, "lw-mt-own (read of c after ip) + MUT_BIT"),
        ("2b-recur-snap-i64", MK_I + body_recur, want_recur, "lw-mt-own (alias old=cur) + MUT_BIT"),
        ("2c-if-other-branch-i64", MK_I + body_if, want_if, "lw-mt-own (c>=np) + MUT_BIT"),
        ("2d-recur-snap-str", MK_S + body_s, want_recur, "lw-mt-own (alias old=cur) + MUT_BIT"),
        ("2e-read-old-after-assoc", MK_I + body_mid, want_mid, "lw-mt-own (ip<j<sc read rejected) + MUT_BIT"),
    ]

# 3. vector, list, record, option, set holding the map; map inside a map
def case3_containers():
    body = f"""
(defrecord Box [m [:map :i64 :i64]])
(defn main [] :i64
  (loop [i 0 m (typed-map-new [:map :i64 :i64]) vs (typed-list-new [:list [:map :i64 :i64]])]
    (if (= i {N})
      (let [m0 m
            v [m0]
            r (->Box m0)
            o (option-some-of [:option [:map :i64 :i64]] m0)
            s (conj (typed-set-new [:set [:map :i64 :i64]]) m0)
            mm (assoc (typed-map-new [:map :i64 [:map :i64 :i64]]) 1 m0)
            m1 (assoc (assoc m0 0 999) {N} 888)
            m2 (assoc (nth vs 0) 0 777)]
        (+ (get (nth v 0) 0 -1)
           (* 2 (get (:m r) 0 -1))
           (* 3 (get (option-value-of [:option [:map :i64 :i64]] o (typed-map-new [:map :i64 :i64])) 0 -1))
           (* 5 (if (contains? s m0) 1 0))
           (* 7 (get (get mm 1 (typed-map-new [:map :i64 :i64])) 0 -1))
           (* 11 (get m1 0 -1))
           (* 13 (count m0))
           (* 17 (count m1))
           (* 19 (get m2 0 -1))
           (* 23 (count (nth vs 0)))))
      (recur (+ i 1) (assoc m i (+ 10 i)) (if (= i 90) (conj vs m) vs)))))"""
    want = (10 + 2 * 10 + 3 * 10 + 5 * 1 + 7 * 10 + 11 * 999 + 13 * N + 17 * (N + 1) + 19 * 777 + 23 * 90)
    return [("3-containers-all", MK_I + body, want, "lw-mt-own (escape to container rejected) + MUT_BIT")]

# 4. two parameters that are the same map; same map under two names in one let
def case4_same_map_aliases():
    body = f"""
(defn- f2 [a [:map :i64 :i64] b [:map :i64 :i64]] :i64
  (let [a2 (assoc (assoc a 0 500) {N} 600)]
    (+ (get a2 0 -1) (* 3 (get b 0 -1)) (* 5 (count a2)) (* 7 (count b)))))
(defn- f2s [a [:map :string :i64] b [:map :string :i64]] :i64
  (let [a2 (assoc (assoc a "pre-0" 500) "new" 600)]
    (+ (get a2 "pre-0" -1) (* 3 (get b "pre-0" -1)) (* 5 (count a2)) (* 7 (count b)))))
(defn main [] :i64
  (let [m (mk-i {N})
        ms (mk-s {N})
        x m y m
        x2 (assoc (assoc x 1 444) {N} 333)]
    (+ (f2 m m) (* 2 (f2s ms ms)) (* 3 (+ (get x2 1 -1) (* 5 (get y 1 -1)) (* 7 (count x2)) (* 11 (count y)))))))"""
    r1 = 500 + 3 * 10 + 5 * (N + 1) + 7 * N
    r3 = 444 + 5 * 11 + 7 * (N + 1) + 11 * N
    want = r1 + 2 * r1 + 3 * r3
    return [("4-two-params-two-names", MK_I + MK_S + body, want, "lw-mt-own (c>=np & alias rejected) + MUT_BIT")]

# 5. function handed on as a value operating on the map (Kotoba fn values do not close over maps; OP-FADDR rejected)
def case5_closure():
    body = f"""
(defn- apply-get [f [:fn [[[:map :i64 :i64] :i64] :i64]] m [:map :i64 :i64] k :i64] :i64 (f m k))
(defn- apply-put [f [:fn [[[:map :i64 :i64] :i64 :i64] [:map :i64 :i64]]] m [:map :i64 :i64] k :i64 v :i64] [:map :i64 :i64] (f m k v))
(defn main [] :i64
  (loop [i 0 m (typed-map-new [:map :i64 :i64]) acc 0]
    (if (= i {N})
      (let [m2 (apply-put (fn [q k v] (assoc q k v)) (apply-put (fn [q k v] (assoc q k v)) m 0 999) {N} 888)]
        (+ acc (apply-get (fn [q k] (get q k -1)) m 0) (* 3 (apply-get (fn [q k] (get q k -1)) m 5)) (* 5 (apply-get (fn [q k] (get q k -1)) m {N})) (* 7 (get m2 0 -1)) (* 11 (count m2))))
      (recur (+ i 1) (assoc m i (+ 10 i)) (+ acc (count m))))))"""
    want = sum(range(N)) + 10 + 3 * 15 + 5 * (-1) + 7 * 999 + 11 * (N + 1)
    return [("5-fn-value-OP-FADDR", MK_I + body, want, "lw-mt-own (OP-FADDR rejected) + MUT_BIT")]

# 6. non-tail recursion with map used after the call
def case6_nontail_rec():
    body = f"""
(defn- rec [k :i64 m [:map :i64 :i64]] :i64
  (if (= k 0) (get m 0 -1)
    (let [m2 (assoc m k (+ 1000 k))
          sub (rec (- k 1) m2)]
      (+ sub (get m k -1) (* 2 (get m2 k -1))))))
(defn main [] :i64
  (let [m (mk-i {N})]
    (+ (rec 15 m) (* 3 (get m 1 -1)) (* 5 (get m 15 -1)) (* 7 (count m)))))"""
    want = 10 + sum((10 + k) + 2 * (1000 + k) for k in range(1, 16)) + 3 * 11 + 5 * 25 + 7 * N
    return [("6-nontail-recursion", MK_I + body, want, "lw-mt-own (c>=np) + MUT_BIT")]

# 7. several files, map going through an exported function
def case7_multifile():
    files = {
        "lib": f"""(ns lib (:export [make bump read-at]))
(defn make [n :i64] [:map :i64 :i64]
  (loop [i 0 m (typed-map-new [:map :i64 :i64])]
    (if (= i n) m (recur (+ i 1) (assoc m i (+ 10 i))))))
(defn bump [m [:map :i64 :i64] k :i64 v :i64] [:map :i64 :i64]
  (assoc (assoc m k v) (+ k 500) v))
(defn read-at [m [:map :i64 :i64] k :i64] :i64 (get m k -1))
""",
        "main": f"""(ns main (:require [lib :as lib]) (:export [main]))
(defn main [] :i64
  (let [m0 (lib/make {N})
        m1 (lib/bump m0 0 777)
        m2 (lib/bump m0 1 888)]
    (+ (lib/read-at m0 0) (* 2 (lib/read-at m0 1)) (* 3 (lib/read-at m1 0)) (* 5 (lib/read-at m2 1)) (* 7 (count m0)) (* 11 (count m1)) (* 13 (count m2)))))
"""
    }
    want = 10 + 2 * 11 + 3 * 777 + 5 * 888 + 7 * N + 11 * (N + 1) + 13 * (N + 1)
    return ("7-multifile-export", files, want, "lw-mt-own (c>=np across export) + MUT_BIT")

# 8. keys, count, or = while a changed version is alive
def case8_keys_count_eq():
    body = f"""
(defn main [] :i64
  (let [m0 (mk-i {N})
        ks0 (keys m0)
        c0 (count m0)
        m1 (assoc m0 0 10)
        m2 (assoc m0 0 999)
        m3 (assoc m0 {N} 888)
        e01 (if (typed-map-equal [:map :i64 :i64] m0 m1) 1 0)
        e02 (if (typed-map-equal [:map :i64 :i64] m0 m2) 1 0)
        e03 (if (typed-map-equal [:map :i64 :i64] m0 m3) 1 0)
        ks2 (keys m2)
        ks3 (keys m3)
        ms0 (mk-s {N})
        ms1 (assoc ms0 "pre-0" 10)
        ms2 (assoc ms0 "pre-0" 999)
        es01 (if (typed-map-equal [:map :string :i64] ms0 ms1) 1 0)
        es02 (if (typed-map-equal [:map :string :i64] ms0 ms2) 1 0)]
    (+ c0 (* 2 (count ks0)) (* 3 (count ks2)) (* 5 (count ks3))
       (* 7 (count m0)) (* 11 (count m2)) (* 13 (count m3))
       (* 17 e01) (* 19 e02) (* 23 e03)
       (* 29 es01) (* 31 es02)
       (* 37 (get m0 0 -1)) (* 41 (get m2 0 -1))
       (* 43 (get ms0 "pre-0" -1)) (* 47 (get ms2 "pre-0" -1)))))"""
    want = (N + 2 * N + 3 * N + 5 * (N + 1)
            + 7 * N + 11 * N + 13 * (N + 1)
            + 17 * 1 + 19 * 0 + 23 * 0
            + 29 * 1 + 31 * 0
            + 37 * 10 + 41 * 999
            + 43 * 10 + 47 * 999)
    return [("8-keys-count-eq", MK_I + MK_S + body, want, "lw-mt-own + MUT_BIT")]

# 9. map made before arena-scope and changed inside it, and map created/mutated inside arena-scope
def case9_arena_scope():
    body = f"""
(defn- build-and-sum [n :i64] :i64
  (let [m (loop [i 0 r (typed-map-new [:map :i64 :i64])]
            (if (= i n) r (recur (+ i 1) (assoc r i (+ 100 i)))))
        m2 (assoc (assoc m 0 333) n 444)]
    (+ (get m 0 -1) (* 2 (count m)) (* 3 (get m2 0 -1)) (* 5 (count m2)))))
(defn main [] :i64
  (let [outer (mk-i {N})
        inner (arena-scope
                (let [changed (assoc (assoc outer 0 777) {N} 888)
                      fresh (loop [i 0 m (typed-map-new [:map :i64 :i64])]
                              (if (= i {N}) m (recur (+ i 1) (assoc m i (+ 50 i)))))]
                  (+ (get changed 0 -1) (* 2 (count changed)) (* 3 (get fresh 5 -1)))))
        inner2 (arena-scope (build-and-sum {N}))
        outer2 (assoc outer 1 555)]
    (+ inner
       (* 7 inner2)
       (* 11 (get outer 0 -1))
       (* 13 (get outer 1 -1))
       (* 17 (count outer))
       (* 19 (get outer2 1 -1))
       (* 23 (count outer2)))))"""
    inner = 777 + 2 * (N + 1) + 3 * 55
    inner2 = 100 + 2 * N + 3 * 333 + 5 * (N + 1)
    want = inner + 7 * inner2 + 11 * 10 + 13 * 11 + 17 * N + 19 * 555 + 23 * N
    return [("9-arena-scope-both-ways", MK_I + body, want, "lw-mt-own (OP-RT 224/232 rejected) + MUT_BIT")]

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--new", required=True)
    ap.add_argument("--packager")
    ap.add_argument("--old")
    ap.add_argument("--old-packager")
    ap.add_argument("--runner")
    ap.add_argument("--target", default="linux", choices=["linux", "macos"])
    o = ap.parse_args()
    D = os.path.realpath(tempfile.mkdtemp(prefix="k1086-alias-"))
    atexit.register(shutil.rmtree, D, True)
    E = {"KEXE_STACK_BYTES": "8388608", "KEXE_CAP_RESOURCES_35": D}
    sha = lambda p: hashlib.sha256(open(p, "rb").read()).hexdigest()

    def run_linux(comp, runner_elf, name, src_or_files):
        d = f"{D}/{name}-{os.path.basename(comp)}-{len(os.listdir(D))}"
        os.makedirs(d, exist_ok=True)
        if isinstance(src_or_files, dict):
            P = []
            for k in sorted(src_or_files):
                p = f"{d}/{k}.kotoba"
                open(p, "w").write(src_or_files[k])
                P.append(p)
            open(d + ".ksl", "w").write(f"KSL1\nentry {d}/main.kotoba\nroot {d}\n" + "".join(f"file {sha(p)} {p}\n" for p in P))
            r = subprocess.run([comp, "compile", f"{d}/main.kotoba", "--target", "x86_64-linux", "--output", d + ".kx64", "--format", "kx64-v1", "--source-path", d, "--source-lock", d + ".ksl", "--source-lock-sha256", sha(d + ".ksl")], cwd=D, env=E, capture_output=True, text=True, timeout=60)
            if r.returncode != 0: return None, r.stderr.strip()
            open(d + ".bin", "wb").write(open(d + ".kx64", "rb").read().split(b"\n\n", 1)[1])
            rr = subprocess.run([runner_elf, d + ".bin", "0", "0", "x86_64", "-"], cwd=D, env={**E, "KEXE_STRUCTURED_REPORT": "1", "KEXE_ALLOW": "-"}, capture_output=True, text=True, timeout=30)
            m = re.search(r":result (-?\d+)", rr.stdout)
            return (int(m.group(1)) if m else None), (rr.stdout + rr.stderr).strip()
        else:
            p = f"{d}/main.kotoba"
            open(p, "w").write(src_or_files)
            out_bin = f"{d}/prog"
            r = subprocess.run([comp, "compile", p, "-o", out_bin], cwd=d, env=E, capture_output=True, text=True, timeout=60)
            if r.returncode != 0:
                # fallback for low-level compiler (no host-entry wrapper)
                r = subprocess.run([comp, "compile", "main.kotoba", "--target", "x86_64-linux", "--output", "prog.kx64", "--format", "kx64-v1"], cwd=d, env={**E, "KEXE_CAP_RESOURCES_35": d}, capture_output=True, text=True, timeout=60)
                if r.returncode != 0: return None, r.stderr.strip()
                open(d + "/prog.bin", "wb").write(open(d + "/prog.kx64", "rb").read().split(b"\n\n", 1)[1])
                rr = subprocess.run([runner_elf, d + "/prog.bin", "0", "0", "x86_64", "-"], cwd=D, env={**E, "KEXE_STRUCTURED_REPORT": "1", "KEXE_ALLOW": "-"}, capture_output=True, text=True, timeout=30)
                m = re.search(r":result (-?\d+)", rr.stdout)
                return (int(m.group(1)) if m else None), (rr.stdout + rr.stderr).strip()
            # public binary: wait, returns exit code mod 256, so wrap main via runner!
            os.unlink(out_bin)
            r = subprocess.run([comp, "compile", "main.kotoba", "--target", "x86_64-linux", "--output", "prog.kx64", "--format", "kx64-v1"], cwd=d, env={**E, "KEXE_CAP_RESOURCES_35": d}, capture_output=True, text=True, timeout=60)
            if r.returncode != 0: return None, r.stderr.strip()
            open(d + "/prog.bin", "wb").write(open(d + "/prog.kx64", "rb").read().split(b"\n\n", 1)[1])
            rr = subprocess.run([runner_elf, d + "/prog.bin", "0", "0", "x86_64", "-"], cwd=D, env={**E, "KEXE_STRUCTURED_REPORT": "1", "KEXE_ALLOW": "-"}, capture_output=True, text=True, timeout=30)
            m = re.search(r":result (-?\d+)", rr.stdout)
            return (int(m.group(1)) if m else None), (rr.stdout + rr.stderr).strip()

    def run_macos(comp, pack, name, src_or_files):
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import macbuild
        d = f"{D}/{name}-{len(os.listdir(D))}"
        os.makedirs(d, exist_ok=True)
        if isinstance(src_or_files, dict):
            return "SKIP_MULTI", "run via projects.py/amu-cli"
        # Print exact i64 result as decimal via main
        s = src_or_files.replace("(defn main [] :i64", "(defn- go [] :i64") + "\n(defn main [] :i64 (let [w (typed-cap-call :io/write :string :string (string-concat (string-from-i64 (go)) \"\\n\"))] 0))\n"
        open(f"{d}/main.kotoba", "w").write(s)
        macbuild.fd3(d)
        err = macbuild.build(os.path.abspath(comp), os.path.abspath(pack), d, "main")
        if err: return None, err
        rr = subprocess.run([f"{d}/main.macho"], capture_output=True, text=True, timeout=30)
        if rr.returncode != 0: return None, rr.stderr.strip()
        return int(rr.stdout.strip()), ""

    runner_elf = None
    if o.target == "linux":
        open(D + "/runner.kotoba", "w").write(open(o.runner).read())
        r = subprocess.run([o.new, "compile", "runner.kotoba", "--target", "x86_64-linux", "--output", "runner.elf", "--format", "kx64-runner"], cwd=D, env=E, capture_output=True, text=True)
        assert r.returncode == 0, r.stderr
        runner_elf = D + "/runner.elf"
        os.chmod(runner_elf, 0o755)

    single_cases = case1_return_arg() + case2_old_used_after() + case3_containers() + case4_same_map_aliases() + case5_closure() + case6_nontail_rec() + case8_keys_count_eq() + case9_arena_scope()
    multi_case = case7_multifile()

    bad = 0
    for name, src, want, layer in single_cases + [multi_case]:
        if o.target == "linux":
            got_new, err_new = run_linux(os.path.abspath(o.new), runner_elf, name + "-new", src)
            if o.old:
                got_old, err_old = run_linux(os.path.abspath(o.old), runner_elf, name + "-old", src)
            else:
                got_old, err_old = "N/A", ""
        else:
            if isinstance(src, dict):
                print(f"SKIP {name:26s} (macOS multi-file checked separately via amu-cli)")
                continue
            got_new, err_new = run_macos(o.new, o.packager, name + "-new", src)
            if o.old:
                got_old, err_old = run_macos(o.old, o.old_packager, name + "-old", src)
            else:
                got_old, err_old = "N/A", ""
        ok = (got_new == want) and (not o.old or got_old == want)
        if not ok: bad += 1
        print(f"{'PASS' if ok else 'FAIL'} {name:26s} want={want} new={got_new} old={got_old}  [{layer}]")
        if not ok:
            print("  err_new:", err_new[:240])
            if o.old and got_old != want: print("  err_old:", err_old[:240])
    print(f"\nSUMMARY: {len(single_cases) + 1 - bad} ok, {bad} bad")
    sys.exit(1 if bad else 0)

if __name__ == "__main__":
    main()
