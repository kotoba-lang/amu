#!/usr/bin/env python3
"""Check the minimal intra-function vector-assoc! old-name refusal (E3005, KOTOBA-1085).

Usage:
  python3 scripts/seed/check-vector-old-names.py [--compiler AMU] [--fs35]
"""
import argparse
import os
import pathlib
import subprocess
import sys
import tempfile

CASES = [
    # --- Must refuse (E3005) ---
    ("let_bound_and_read", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (vector-assoc! v 0 9)]
    (+ (vector-at v 0) (vector-at w 0))))""", True),
    ("nested_call_right_sibling", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3]]
    (+ (vector-at (vector-assoc! v 0 9) 0) (vector-at v 0))))""", True),
    ("recur_right_sibling", """(ns t (:export [main]))
(defn main [] :i64
  (loop [i 0 prev [0 0 0] cur [1 2 3]]
    (if (= i 2) (+ (vector-at prev 0) (vector-at cur 0))
      (recur (+ i 1) (vector-assoc! cur 0 i) cur))))""", True),
    ("if_mut_both_paths_read", """(ns t (:export [main]))
(defn- f [flag :bool] :i64
  (let [v [1 2 3] w (if flag (vector-assoc! v 0 9) v)]
    (+ (vector-at v 0) (vector-at w 0))))
(defn main [] :i64 (f true))""", True),
    ("nested_vector_assoc_bang", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (vector-assoc! (vector-assoc! v 0 9) 1 8)]
    (+ (vector-at v 0) (vector-at w 0))))""", True),
    ("copy_old_after_mut", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (vector-assoc! v 0 9) u v]
    (+ (vector-at u 0) (vector-at w 0))))""", True),
    ("param_mut_and_read", """(ns t (:export [main]))
(defn- f [v :vector-i64] :i64
  (let [w (vector-assoc! v 0 9)]
    (+ (vector-at v 0) (vector-at w 0))))
(defn main [] :i64 (f [1 2 3]))""", True),
    ("seed_vectors_shared_0_ignored", """(ns t (:export [main]))
(def seed-vectors-shared 0)
(defn main [] :i64
  (let [v [1 2 3] w (vector-assoc! v 0 9)]
    (+ (vector-at v 0) (vector-at w 0))))""", True),
    # --- Must accept (ok) ---
    ("discarded_in_do", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3]]
    (do (vector-assoc! v 0 9) (vector-at v 0))))""", False),
    ("discarded_by_underscore", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] _ (vector-assoc! v 0 9)]
    (vector-at v 0)))""", False),
    ("discarded_unused_binder", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (vector-assoc! v 0 9)]
    (vector-at v 0)))""", False),
    ("discarded_if_in_do", """(ns t (:export [main]))
(defn- f [flag :bool] :i64
  (let [v [1 2 3]]
    (do (if flag (vector-assoc! v 0 9) v) (vector-at v 0))))
(defn main [] :i64 (f true))""", False),
    ("use_new_name_only", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (vector-assoc! v 0 9)]
    (vector-at w 0)))""", False),
    ("vector_assoc_copies", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (vector-assoc v 0 9)]
    (+ (vector-at v 0) (vector-at w 0))))""", False),
    ("vector_count_only", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (vector-assoc! v 0 9)]
    (+ (vector-count v) (vector-at w 0))))""", False),
    ("shadowed_by_inner_let", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3]]
    (let [v (vector-assoc! v 0 9)]
      (vector-at v 0))))""", False),
    ("loop_good_replace", """(ns t (:export [main]))
(defn main [] :i64
  (loop [i 0 v [1 2 3]]
    (if (= i 3) (vector-at v 0)
      (recur (+ i 1) (vector-assoc! v 0 i)))))""", False),
    ("recur_left_sibling_only", """(ns t (:export [main]))
(defn main [] :i64
  (loop [i 0 prev [0 0 0] cur [1 2 3]]
    (if (= i 2) (+ (vector-at prev 0) (vector-at cur 0))
      (recur (+ i 1) cur (vector-assoc! cur 0 i)))))""", False),
    ("read_old_before_mut", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3]]
    (+ (vector-at v 0) (vector-at (vector-assoc! v 0 9) 0))))""", False),
    ("only_one_branch_reads_old", """(ns t (:export [main]))
(defn- f [flag :bool] :i64
  (let [v [1 2 3] w (if flag (vector-assoc! v 0 9) v)]
    (if flag (vector-at w 0) (vector-at v 0))))
(defn main [] :i64 (f true))""", False),
    ("first_library_call_ok", """(ns t (:export [main]))
(defn main [] :i64 (first [1 2]))""", False),
    ("conj_before_mut_ok", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (conj v 4) z (vector-assoc! w 0 9)]
    (+ (vector-at v 0) (vector-at z 0))))""", False),
]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--compiler", default=None)
    ap.add_argument("--fs35", action="store_true")
    args = ap.parse_args()
    compiler = args.compiler or str(pathlib.Path(__file__).resolve().parents[2] / "bin/x86_64-linux/amu")

    failed = 0
    with tempfile.TemporaryDirectory() as d:
        for name, code, expect_refuse in CASES:
            p = pathlib.Path(d) / f"{name}.kotoba"
            p.write_text(code + "\n")
            env = dict(os.environ)
            if args.fs35:
                env["KEXE_CAP_RESOURCES_35"] = d
                env["KEXE_CAP_GRANTS"] = "35,37,38,39"
                target = p.name
            else:
                target = str(p)
            r = subprocess.run([compiler, "check", target], cwd=d, env=env, capture_output=True, text=True)
            out = r.stdout + r.stderr
            if expect_refuse:
                ok = (
                    r.returncode == 1
                    and "E3005" in out
                    and "after it was changed in place at line " in out
                    and "go on with the answer, or use vector-assoc, which copies" in out
                )
            else:
                ok = r.returncode == 0 and "E3005" not in out
            if not ok:
                failed += 1
                print(f"FAIL {name}: rc={r.returncode} expect_refuse={expect_refuse}\n  out={out.strip()}")
    if failed:
        print(f"FAILED {failed}/{len(CASES)}")
        return 1
    print(f"PASS {len(CASES)}/{len(CASES)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
