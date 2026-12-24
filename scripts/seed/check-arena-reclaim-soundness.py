#!/usr/bin/env python3
"""Differential + poison-mode fuzz harness for KOTOBA-1071 auto arena reclaim.

Generates random small Kotoba programs covering pairs, records, strings, vectors,
vector-assoc!, if/cond joins, arithmetic on handles, helper call chains, loops
(int-only, int->pair, pair, vector, string, nested), and atoms.
Compiles every program with both BASE (no pass) and NEW (with pass), runs NEW
both normally and with KEXE_ARENA_POISON=1, and asserts identical (rc, stdout).
"""
import argparse
import os
import random
import re
import subprocess
import tempfile
from pathlib import Path

def gen_ce2_chain300() -> str:
    b_cnt, s_cnt = 5, 60
    lines = ["(ns t (:export [main]))", f"(defn main [] :i64 (f{b_cnt * s_cnt - 1} 7))"]
    for b in reversed(range(b_cnt)):
        for k in range(b * s_cnt, b * s_cnt + s_cnt):
            call = "7" if k == 0 else f"(f{k - 1} n)"
            lines.append(f'(defn- f{k} [n :i64] :i64 (+ (string-length (string-concat "a" "bc")) {call}))')
    return "\n".join(lines) + "\n"


BASE_CASES = {
    "a1": """(ns t (:export [main]))
(defn- mk [a :i64 b :i64] :i64 (pair a b))
(defn main [] :i64
  (let [h (mk 11 22) k (mk 33 44)]
    (+ (* 1000 (pair-first h)) (pair-second k))))
""",
    "a2": """(ns t (:export [main]))
(defn- mk [a b] (pair a b))
(defn main [] :i64
  (let [h (mk 11 22) k (mk 33 44)]
    (+ (* 1000 (pair-first h)) (pair-second k))))
""",
    "c1": """(ns t (:export [main]))
(defn main [] :i64
  (loop [i 0 h (pair 0 0)]
    (if (= i 10) (+ (* 100 (pair-first h)) (pair-first (pair-second h)))
      (recur (+ i 1) (pair (+ i 1) h)))))
""",
    "c2": """(ns t (:export [main]))
(defn- sum-list [h :i64 n :i64] :i64
  (loop [h h n n acc 0] (if (= n 0) acc (recur (pair-second h) (- n 1) (+ acc (pair-first h))))))
(defn- build [n :i64] :i64
  (loop [i 0 h 0] (if (= i n) h (recur (+ i 1) (pair i h)))))
(defn main [] :i64 (sum-list (build 100) 100))
""",
    "c3": """(ns t (:export [main]))
(defn- tail [p :i64] :i64 (pair-second p))
(defn- inner [a :i64] :i64 (tail (pair 1 (pair a 9))))
(defn main [] :i64 (let [x (inner 5) y (inner 6)] (+ (* 100 (pair-first x)) (pair-first y))))
""",
    "c4": """(ns t (:export [main]))
(defn- count-pairs [n :i64] :i64
  (let [p (pair n (pair n n))] (+ (pair-first p) (pair-first (pair-second p)))))
(defn main [] :i64 (loop [i 0 acc 0] (if (= i 1000) acc (recur (+ i 1) (+ acc (count-pairs i))))))
""",
    "c5": """(ns t (:export [main]))
(defn- put [v :vector-i64 a :i64] :vector-i64 (vector-conj v (pair a a)))
(defn- first-pair [n :i64] :i64 (vector-at (put (put [] n) (+ n 1)) 1))
(defn main [] :i64 (let [x (first-pair 5) y (first-pair 50)] (+ (* 1000 (pair-first x)) (pair-first y))))
""",
    "arith_pair_add": """(ns t (:export [main]))
(defn- sneak [a :i64 b :i64] :i64 (+ (pair a b) 0))
(defn main [] :i64
  (let [h (sneak 17 29) k (sneak 31 43)]
    (+ (* 100 (pair-first h)) (pair-second k))))
""",
    "arith_pair_xor": """(ns t (:export [main]))
(defn- sneak [a :i64 b :i64] :i64 (bit-xor (pair a b) 0))
(defn main [] :i64
  (let [h (sneak 7 13) k (sneak 19 23)]
    (+ (* 100 (pair-first h)) (pair-second k))))
""",
    "id_pair": """(ns t (:export [main]))
(defn- id [x :i64] :i64 x)
(defn- wrap [a :i64 b :i64] :i64 (id (pair a b)))
(defn main [] :i64
  (let [h (wrap 3 4) k (wrap 5 6)]
    (+ (* 100 (pair-first h)) (pair-second k))))
""",
    "if_join_pair": """(ns t (:export [main]))
(defn- pick [c :bool a :i64 b :i64] :i64 (if c (pair a b) 0))
(defn main [] :i64
  (let [h (pick true 12 34) k (pick true 56 78)]
    (+ (* 100 (pair-first h)) (pair-second k))))
""",
    "pick_param_mask": """(ns t (:export [main]))
(defn- fst [a :i64 b :i64] :i64 (let [t (string-length (string-concat "a" "b"))] a))
(defn main [] :i64
  (let [p1 (fst (pair 11 22) 99)
        p2 (fst (pair 33 44) 88)]
    (+ (* 100 (pair-first p1)) (pair-second p2))))
""",
    "vec_assoc_bang_escape": """(ns t (:export [main]))
(defn- store-pair [v :vector-i64 a :i64] :i64
  (let [z (vector-assoc! v 0 (pair a (+ a 1)))] 0))
(defn main [] :i64
  (let [v (vector-alloc 2)
        z1 (store-pair v 41)
        p1 (vector-at v 0)
        z2 (let [q (pair 99 100)] (pair-first q))]
    (+ (* 100 (pair-first p1)) (pair-second p1))))
""",
    "vec_assoc_bang_in_loop": """(ns t (:export [main]))
(defn main [] :i64
  (let [v (vector-alloc 4)]
    (let [z (loop [i 0]
              (if (= i 4) 0
                (let [z1 (vector-assoc! v i (pair (+ i 10) (+ i 20)))]
                  (recur (+ i 1)))))]
      (let [p (vector-at v 2)]
        (+ (* 100 (pair-first p)) (pair-second p))))))
""",
    "record_ret_unannot": """(ns t (:export [main]))
(defrecord Pt [x :i64 y :i64])
(defn- mk [x y] (->Pt x y))
(defn- sx [p] :i64 (:x p))
(defn main [] :i64
  (let [a (mk 11 22) b (mk 33 44)]
    (+ (* 100 (sx a)) (:y b))))
""",
    "record_in_loop": """(ns t (:export [main]))
(defrecord Pt [x :i64 y :i64])
(defn main [] :i64
  (loop [i 0 p (->Pt 1 2)]
    (if (= i 20) (+ (* 100 (:x p)) (:y p))
      (recur (+ i 1) (->Pt (+ (:x p) 1) (+ (:y p) 2))))))
""",
    "atom_pair": """(ns t (:export [main]))
(defn- make-atom-pair [n :i64] :i64
  (let [a (atom 0)]
    (let [z (reset! a (pair n (+ n 1)))]
      @a)))
(defn main [] :i64
  (let [p (make-atom-pair 15) q (make-atom-pair 25)]
    (+ (* 100 (pair-first p)) (pair-second q))))
""",
    "cond_join_pair": """(ns t (:export [main]))
(defn- f [n :i64] :i64
  (cond (= n 0) 0 (= n 1) (pair 10 20) :else (pair n (+ n 5))))
(defn main [] :i64
  (let [p (f 1) q (f 7)]
    (+ (* 100 (pair-first p)) (pair-second q))))
""",
    "swap_pair_loop": """(ns t (:export [main]))
(defn main [] :i64
  (loop [i 0 a (pair 1 2) b (pair 3 4)]
    (if (= i 10) (+ (* 1000 (pair-first a)) (pair-second b))
      (recur (+ i 1) b (pair (+ (pair-first a) 1) (+ (pair-second b) 1))))))
""",
    "string_temp_scalar_loop": """(ns t (:export [main]))
(defn main [] :i64
  (loop [i 0 acc 0]
    (if (= i 500) acc
      (let [s (string-concat "ab" "cde")]
        (recur (+ i 1) (+ acc (string-code-point-at s 1)))))))
""",
    "vector_temp_scalar_loop": """(ns t (:export [main]))
(defn main [] :i64
  (loop [i 0 acc 0]
    (if (= i 500) acc
      (let [v (vector-conj (vector-conj [] i) (+ i 1))]
        (recur (+ i 1) (+ acc (vector-count v)))))))
""",
    "ce1_keyword": """(ns t (:export [main]))
(defn main [] :i64 (string-length (keyword-name (keyword-from-string "ab"))))
""",
    "ce2_chain300": gen_ce2_chain300(),
    "ce3_exp_scope_256": """(ns t (:export [main]))
(defn- leaf [n :i64] :i64 (string-length (string-concat "ab" "cde")))
(defn- depth [n :i64] :i64 (if (= n 0) (leaf n) (arena-scope (depth (- n 1)))))
(defn main [] :i64 (depth 256))
""",
    "ce4_str": """(ns t (:export [main]))
(defn- digits [s :string] :i64
  (loop [i 0 acc 0] (if (= i (string-length s)) acc
    (recur (+ i 1) (+ (* acc 10) (- (string-code-point-at s i) 48))))))
(defn- save [a :i64 b :i64] :i64 (digits (str (pair a b))))
(defn main [] :i64
  (let [h (save 11 22) k (save 33 44)] (+ (* 1000 (pair-first h)) (pair-second k))))
""",
    "ce4_bytes": """(ns t (:export [main]))
(defn- save [a :i64 b :i64] :i64 (bytes-at (bytes-from-vector-i64 [(pair a b)]) 0))
(defn main [] :i64
  (let [h (save 11 22) k (save 33 44)] (+ (* 1000 (pair-first h)) (pair-second k))))
""",
    "ce4_bytes_indirect": """(ns t (:export [main]))
(defn- box [x :i64] :vector-i64 [x])
(defn- save [a :i64 b :i64] :i64 (bytes-at (bytes-from-vector-i64 (box (pair a b))) 0))
(defn main [] :i64
  (let [h (save 11 22) k (save 33 44)] (+ (* 1000 (pair-first h)) (pair-second k))))
""",
    "ce4_utf8_indirect": """(ns t (:export [main]))
(defn- box [x :i64] :vector-i64 [x])
(defn- save [a :i64 b :i64] :i64 (string-code-point-at (string-from-utf8 (bytes-from-vector-i64 (box (pair a b)))) 0))
(defn main [] :i64
  (let [h (save 11 22) k (save 33 44)] (+ (* 1000 (pair-first h)) (pair-second k))))
""",
    "ce4_valloc": """(ns t (:export [main]))
(defn- save [a :i64 b :i64] :i64 (vector-count (vector-alloc (pair a b))))
(defn main [] :i64
  (let [h (save 11 22) k (save 33 44)] (+ (* 1000 (pair-first h)) (pair-second k))))
""",
    "ce4_same": """(ns t (:export [main]))
(defn- same [h :i64] :i64 (loop [i 0] (if (= i h) i (recur (+ i 1)))))
(defn- save [a :i64 b :i64] :i64 (same (pair a b)))
(defn main [] :i64
  (let [h (save 11 22) k (save 33 44)] (+ (* 1000 (pair-first h)) (pair-second k))))
""",
    "ce_handle_num": """(ns t (:export [main]))
(defn- tmp [n :i64] :i64 (pair-second (pair n n)))
(defn- noise [n :i64] :i64 (string-length (string-concat "ab" "cde")))
(defn main [] :i64 (let [x (noise 5)] (pair 1 2)))
""",
}

# Expected stdout for named regression cases (used in both --base and self-poison CI mode).
EXPECTED_OUT = {
    "a1": "11044",
    "a2": "11044",
    "c1": "1009",
    "c2": "4950",
    "c3": "506",
    "c4": "999000",
    "c5": "6051",
    "ce1_keyword": "2",
    "ce2_chain300": "907",
    "ce3_exp_scope_256": "5",
    "ce4_str": "11044",
    "ce4_bytes": "11044",
    "ce4_bytes_indirect": "11044",
    "ce4_utf8_indirect": "11044",
    "ce4_valloc": "11044",
    "ce4_same": "11044",
    # Handle integer IDs are unspecified/opaque; with reclamation enabled the slot is reused.
}

OPAQUE_HANDLE_CASES = {"ce_handle_num"}

def check_g_slots(repo_root: Path) -> None:
    rt_files = [
        repo_root / "seed/72-linux-fs2.kotoba",
        repo_root / "seed/73-keyword-intern.kotoba",
        repo_root / "seed/76-x86_64-static-rt.kotoba",
        repo_root / "seed/77-aarch64-static-rt.kotoba",
        repo_root / "seed/82-wasm32-rt.kotoba",
    ]
    poison_vals = {}
    used_slots: dict[int, set[str]] = {}
    for p in rt_files:
        text = p.read_text()
        m = re.search(r"\(def\s+KXRT-G-POISON\s+(\d+)\)", text)
        if m:
            poison_vals[p.name] = int(m.group(1))
        for m2 in re.finditer(r"\(kxrt-g[ls]\s+(\d+)\b", text):
            slot = int(m2.group(1))
            used_slots.setdefault(slot, set()).add(p.name)
    if not poison_vals:
        raise AssertionError("KXRT-G-POISON definition not found")
    vals = set(poison_vals.values())
    if len(vals) != 1:
        raise AssertionError(f"KXRT-G-POISON mismatch across files: {poison_vals}")
    pslot = next(iter(vals))
    if not (0 <= pslot < 8192) or (pslot % 8 != 0):
        raise AssertionError(f"KXRT-G-POISON={pslot} must be 8-byte aligned and in [0, 8192)")
    conflicts = {s: sorted(fs) for s, fs in used_slots.items() if abs(s - pslot) < 8}
    if conflicts:
        raise AssertionError(f"KXRT-G-POISON={pslot} overlaps existing G+ slot(s): {conflicts}")
    print(f"PASS static G+ slot check: KXRT-G-POISON={pslot} disjoint from {len(used_slots)} slots", flush=True)


def extract_defn(text: str, name: str) -> str:
    m = re.search(rf"\(defn-\s+{re.escape(name)}(?=\s|\[)", text)
    if not m:
        raise AssertionError(f"function {name} not found in seed/30-lower.kotoba")
    start = m.start()
    depth = 0
    i = start
    n = len(text)
    while i < n:
        c = text[i]
        if c == ";":
            while i < n and text[i] != "\n":
                i += 1
            continue
        if c == '"':
            i += 1
            while i < n and text[i] != '"':
                if text[i] == "\\":
                    i += 1
                i += 1
        elif c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
        i += 1
    raise AssertionError(f"unclosed defn {name}")


def check_opcode_coverage(repo_root: Path) -> None:
    ns_text = (repo_root / "seed/00-ns-static.kotoba").read_text()
    ops = sorted({m.group(1) for m in re.finditer(r"\(def\s+(OP-[A-Z0-9]+)\s+\d+\)", ns_text)} - {"OP-COUNT"})
    if len(ops) < 20:
        raise AssertionError(f"unexpectedly few OP-* definitions: {ops}")
    lower_text = (repo_root / "seed/30-lower.kotoba").read_text()
    ctrl_body = extract_defn(lower_text, "lw-ar-ctrl-op?")
    boundary_ops = {"OP-FN", "OP-END"}
    forbidden_ops = {"OP-CAP", "OP-CALLI", "OP-FADDR", "OP-RES2", "OP-RET2"}
    for fn_name, include_ctrl, allow_missing in [
        ("lw-ar-scan-fn", False, boundary_ops),
        ("lw-ar-taint-fn", False, boundary_ops | forbidden_ops),
        ("lw-ar-run", True, set()),
    ]:
        body = extract_defn(lower_text, fn_name)
        hay = body + ("\n" + ctrl_body if include_ctrl else "")
        missing = [op for op in ops if op not in allow_missing and not re.search(rf"\b{re.escape(op)}\b", hay)]
        if missing:
            raise AssertionError(f"{fn_name} missing explicit classification for opcode(s): {missing}")
    print(f"PASS static opcode coverage: {len(ops)} OP-* ops classified in scan/taint/run", flush=True)


def gen_random_program(rng: random.Random, idx: int) -> str:
    kind = rng.choice([
        "pair_fn", "pair_loop", "int_to_pair_loop", "vec_pair",
        "vec_mut", "arith_pair", "rec_chain", "str_loop", "nested_loop",
        "mixed_branch", "helper_chain", "multi_pair_swap",
    ])
    n = rng.randint(2, 25)
    a = rng.randint(1, 50)
    b = rng.randint(1, 50)
    if kind == "pair_fn":
        depth = rng.randint(1, 3)
        body = f"(pair {a} {b})"
        if depth >= 2:
            body = f"(pair {body} (pair x y))"
        if depth == 3:
            body = f"(pair-first {body})"
        use = "(pair-first h)"
        if depth == 2:
            use = "(+ (pair-first (pair-first h)) (pair-second (pair-second h)))"
        elif depth == 3:
            use = "(+ (pair-first h) (pair-second h))"
        ret_expr = f"(+ {body} 0)" if rng.random() < 0.5 else body
        return f"""(ns fuzz{idx} (:export [main]))
(defn- mk [x :i64 y :i64] :i64 {ret_expr})
(defn main [] :i64
  (let [h (mk {a} {b}) k (mk {b+1} {a+2})
        noise (let [p (pair 77 88)] (+ (pair-first p) (pair-second p)))]
    (+ noise (+ (* 10 {use}) (let [h k] {use})))))
"""
    if kind == "pair_loop":
        return f"""(ns fuzz{idx} (:export [main]))
(defn main [] :i64
  (loop [i 0 h (pair {a} {b}) acc 0]
    (if (= i {n}) (+ acc (+ (pair-first h) (pair-second h)))
      (let [t (pair (+ i {a}) (+ (pair-first h) 1))
            s (string-concat "x" "y")]
        (recur (+ i 1) t (+ acc (string-code-point-at s 0)))))))
"""
    if kind == "int_to_pair_loop":
        return f"""(ns fuzz{idx} (:export [main]))
(defn- build [k :i64] :i64
  (loop [i 0 h 0]
    (if (= i k) h (recur (+ i 1) (pair (+ i {a}) h)))))
(defn- walk [h :i64 k :i64] :i64
  (loop [p h i 0 acc 0]
    (if (= i k) acc (recur (pair-second p) (+ i 1) (+ acc (pair-first p))))))
(defn main [] :i64
  (let [l1 (build {n}) l2 (build {n+1})]
    (+ (walk l1 {n}) (walk l2 {n+1}))))
"""
    if kind == "vec_pair":
        return f"""(ns fuzz{idx} (:export [main]))
(defn- mkv [k :i64] :vector-i64
  (loop [i 0 v []]
    (if (= i k) v (recur (+ i 1) (vector-conj v (pair (+ i {a}) (+ i {b})))))))
(defn- getp [v :vector-i64 i :i64] :i64 (vector-at v i))
(defn main [] :i64
  (let [v1 (mkv {n}) v2 (mkv {n+1})
        p1 (getp v1 {rng.randint(0, n-1)})
        p2 (getp v2 {rng.randint(0, n)})]
    (+ (pair-first p1) (+ (pair-second p1) (+ (pair-first p2) (pair-second p2))))))
"""
    if kind == "vec_mut":
        sz = rng.randint(2, 6)
        pos = rng.randint(0, sz - 1)
        return f"""(ns fuzz{idx} (:export [main]))
(defn- fill [v :vector-i64 k :i64] :i64
  (loop [i 0]
    (if (= i k) 0
      (let [z (vector-assoc! v i (pair (+ i {a}) (+ i {b})))]
        (recur (+ i 1))))))
(defn main [] :i64
  (let [v (vector-alloc {sz})
        z (fill v {sz})
        q (pair 99 101)
        p (vector-at v {pos})]
    (+ (pair-first p) (+ (pair-second p) (pair-first q)))))
"""
    if kind == "arith_pair":
        op = rng.choice(["+", "-", "bit-xor", "bit-or"])
        return f"""(ns fuzz{idx} (:export [main]))
(defn- hide [x :i64 y :i64] :i64 ({op} (pair x y) 0))
(defn- unhide [h :i64] :i64 (pair-first h))
(defn main [] :i64
  (let [h1 (hide {a} {b}) h2 (hide {a+3} {b+4})
        s (string-concat "hello" "world")]
    (+ (string-code-point-at s 0) (+ (* 10 (unhide h1)) (pair-second h2)))))
"""
    if kind == "rec_chain":
        return f"""(ns fuzz{idx} (:export [main]))
(defrecord A [x :i64 y :i64])
(defn- mkA [x y] (->A x y))
(defn- mkB [p :i64 q :i64] :i64 (pair p q))
(defn- id [z :i64] :i64 z)
(defn main [] :i64
  (let [r1 (mkA {a} {b})
        r2 (mkA {a+5} {b+6})
        p (id (mkB (:x r1) (:y r2)))]
    (+ (pair-first p) (pair-second p))))
"""
    if kind == "str_loop":
        return f"""(ns fuzz{idx} (:export [main]))
(defn- str-work [k :i64] :i64
  (loop [i 0 acc 0]
    (if (= i k) acc
      (let [s (string-concat "foo" "bar")
            sub (string-substring s 1 4)]
        (recur (+ i 1) (+ acc (+ (string-code-point-at sub 0) (string-length sub))))))))
(defn main [] :i64 (str-work {n * 10}))
"""
    if kind == "nested_loop":
        return f"""(ns fuzz{idx} (:export [main]))
(defn main [] :i64
  (loop [i 0 acc 0]
    (if (= i {min(n, 8)}) acc
      (let [inner (loop [j 0 h (pair i 0)]
                    (if (= j 4) h
                      (recur (+ j 1) (pair (+ (pair-first h) j) (+ (pair-second h) 1)))))]
        (recur (+ i 1) (+ acc (+ (pair-first inner) (pair-second inner))))))))
"""
    if kind == "mixed_branch":
        return f"""(ns fuzz{idx} (:export [main]))
(defn- branch [c :i64 x :i64] :i64
  (cond (= c 0) 0 (= c 1) (pair x (+ x 1)) :else (pair (+ x 2) (+ x 3))))
(defn main [] :i64
  (let [p1 (branch 1 {a}) p2 (branch 2 {b})
        t (vector-conj [] 9)]
    (+ (vector-count t) (+ (pair-first p1) (pair-second p2)))))
"""
    if kind == "helper_chain":
        return f"""(ns fuzz{idx} (:export [main]))
(defn- h1 [x :i64] :i64 (pair x (+ x 1)))
(defn- h2 [x :i64] :i64 (let [p (h1 x)] (pair (pair-second p) p)))
(defn- h3 [x :i64] :i64 (pair-second (h2 x)))
(defn main [] :i64
  (let [p1 (h3 {a}) p2 (h3 {b})]
    (+ (* 10 (pair-first p1)) (pair-second p2))))
"""
    return f"""(ns fuzz{idx} (:export [main]))
(defn main [] :i64
  (loop [i 0 p (pair {a} {b}) q (pair {b} {a})]
    (if (= i {n}) (+ (* 100 (pair-first p)) (pair-second q))
      (recur (+ i 1) q (pair (+ (pair-first p) i) (pair-second p))))))
"""


def run_one(name, src, base_amu, new_amu, td: Path):
    sp = td / f"{name}.kotoba"
    sp.write_text(src)
    n_elf = td / f"{name}.new.elf"
    env = {**os.environ, "KEXE_CAP_RESOURCES_35": str(td)}
    cn = subprocess.run([str(new_amu), "compile", str(sp), "--target", "x86_64-linux", "--output", str(n_elf), "--format", "static"],
                        env=env, capture_output=True, text=True)
    if base_amu is None:
        if cn.returncode != 0:
            if name in EXPECTED_OUT:
                return "fail", f"new compile failed ({cn.returncode}): {cn.stderr}"
            return "skip", f"compile failed ({cn.returncode})"
        n_elf.chmod(0o755)
        rn = subprocess.run([str(n_elf)], capture_output=True, text=True, timeout=15)
        rp = subprocess.run([str(n_elf)], env={**os.environ, "KEXE_ARENA_POISON": "1"}, capture_output=True, text=True, timeout=15)
        if name in EXPECTED_OUT:
            exp_rc = int(EXPECTED_OUT[name]) & 255
            if rn.returncode != exp_rc or rn.stdout != "":
                return "fail", f"expected rc={exp_rc} out='', got rc={rn.returncode} out={rn.stdout!r} err={rn.stderr.strip()!r}"
        if (rn.returncode, rn.stdout) != (rp.returncode, rp.stdout):
            return "fail", f"POISON mismatch: normal=({rn.returncode}, {rn.stdout!r}) poison=({rp.returncode}, {rp.stdout!r}, {rp.stderr.strip()!r})"
        return "pass", f"rc={rn.returncode}"
    b_elf = td / f"{name}.base.elf"
    cb = subprocess.run([str(base_amu), "compile", str(sp), "--target", "x86_64-linux", "--output", str(b_elf), "--format", "static"],
                        env=env, capture_output=True, text=True)
    if cb.returncode != 0 or cn.returncode != 0:
        if cb.returncode != 0 and cn.returncode != 0:
            return "skip", "both compile failed"
        return "fail", f"compile mismatch base={cb.returncode} new={cn.returncode}\n  base={cb.stderr}\n  new={cn.stderr}"
    b_elf.chmod(0o755)
    n_elf.chmod(0o755)
    rb = subprocess.run([str(b_elf)], capture_output=True, text=True, timeout=15)
    rn = subprocess.run([str(n_elf)], capture_output=True, text=True, timeout=15)
    rp = subprocess.run([str(n_elf)], env={**os.environ, "KEXE_ARENA_POISON": "1"}, capture_output=True, text=True, timeout=15)
    if name in OPAQUE_HANDLE_CASES:
        if (rn.returncode, rn.stdout) != (rp.returncode, rp.stdout):
            return "fail", f"opaque handle case failed: new=({rn.returncode}, {rn.stdout!r}) poison=({rp.returncode}, {rp.stdout!r})"
        return "pass", f"opaque base=({rb.returncode}, {rb.stdout.strip()}) new=({rn.returncode}, {rn.stdout.strip()})"
    if (rb.returncode, rb.stdout) != (rn.returncode, rn.stdout):
        return "fail", f"runtime mismatch: base=({rb.returncode}, {rb.stdout!r}) new=({rn.returncode}, {rn.stdout!r}, {rn.stderr.strip()!r})"
    if (rb.returncode, rb.stdout) != (rp.returncode, rp.stdout):
        return "fail", f"POISON mismatch: base=({rb.returncode}, {rb.stdout!r}) poison=({rp.returncode}, {rp.stdout!r}, {rp.stderr.strip()!r})"
    return "pass", f"rc={rb.returncode}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", type=Path, default=None)
    ap.add_argument("--new", type=Path, required=True)
    ap.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parents[2])
    ap.add_argument("--count", type=int, default=600)
    ap.add_argument("--seed", type=int, default=1071)
    ap.add_argument("--skip-static", action="store_true")
    args = ap.parse_args()

    if not args.skip_static:
        check_g_slots(args.repo_root)
        check_opcode_coverage(args.repo_root)

    rng = random.Random(args.seed)
    passed = failed = skipped = 0
    with tempfile.TemporaryDirectory() as td_s:
        td = Path(td_s)
        for name, src in BASE_CASES.items():
            st, msg = run_one(name, src, args.base, args.new, td)
            if st == "pass":
                passed += 1
            elif st == "skip":
                skipped += 1
            else:
                failed += 1
                print(f"FAIL {name}: {msg}", flush=True)
        for i in range(args.count):
            name = f"fuzz_{i:04d}"
            src = gen_random_program(rng, i)
            st, msg = run_one(name, src, args.base, args.new, td)
            if st == "pass":
                passed += 1
            elif st == "skip":
                skipped += 1
            else:
                failed += 1
                print(f"FAIL {name}: {msg}", flush=True)
    print(f"SUMMARY: passed={passed} failed={failed} skipped={skipped} total={passed+failed+skipped}")
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
