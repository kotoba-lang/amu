#!/usr/bin/env python3
"""Part 1 small test programs for reviewing vector-assoc! old-name checks (KOTOBA-1085).

Usage:
  python3 docs/evidence/kotoba-1085-refuse-review-20261225/cases.py --compiler AMU [--fs35]
"""
import argparse
import os
import pathlib
import subprocess
import tempfile

CASES = [
    ("id_alias_before", "BREAKS", """(ns t (:export [main]))
(defn- id [v :vector-i64] :vector-i64 v)
(defn main [] :i64
  (let [a [1 2 3] b (id a) c (vector-assoc! b 0 9)]
    (+ (vector-at a 0) (vector-at c 0))))"""),
    ("id_alias_after", "BREAKS", """(ns t (:export [main]))
(defn- id [v :vector-i64] :vector-i64 v)
(defn main [] :i64
  (let [a [1 2 3] b (vector-assoc! a 0 9) c (id b)]
    (+ (vector-at a 0) (vector-at c 0))))"""),
    ("id_use_old", "BREAKS", """(ns t (:export [main]))
(defn- id [v :vector-i64] :vector-i64 v)
(defn main [] :i64
  (let [a [1 2 3] b (vector-assoc! a 0 9)]
    (+ (vector-at (id a) 0) (vector-at b 0))))"""),
    ("pick_two_args", "BREAKS", """(ns t (:export [main]))
(defn- pick [flag :bool a :vector-i64 b :vector-i64] :vector-i64 (if flag a b))
(defn main [] :i64
  (let [a [1 2 3] b [4 5 6] p (pick true a b) c (vector-assoc! p 0 9)]
    (+ (vector-at a 0) (vector-at c 0))))"""),
    ("set0_wrapper", "BREAKS", """(ns t (:export [main]))
(defn- set0! [v :vector-i64] :vector-i64 (vector-assoc! v 0 9))
(defn main [] :i64
  (let [a [1 2 3] b (set0! a)]
    (+ (vector-at a 0) (vector-at b 0))))"""),
    ("set0_wrapper_transitive", "BREAKS", """(ns t (:export [main]))
(defn- set0! [v :vector-i64] :vector-i64 (vector-assoc! v 0 9))
(defn- set0b! [v :vector-i64] :vector-i64 (set0! v))
(defn main [] :i64
  (let [a [1 2 3] b (set0b! a)]
    (+ (vector-at a 0) (vector-at b 0))))"""),
    ("set0_wrapper_discard", "VALID", """(ns t (:export [main]))
(defn- set0! [v :vector-i64] :vector-i64 (do (vector-assoc! v 0 9) v))
(defn main [] :i64
  (let [a [1 2 3] b (set0! a)]
    (+ (vector-at a 0) (vector-at b 0))))"""),
    ("set0_wrapped_in_id", "BREAKS", """(ns t (:export [main]))
(defn- id [v :vector-i64] :vector-i64 v)
(defn- set0! [v :vector-i64] :vector-i64 (id (vector-assoc! v 0 9)))
(defn main [] :i64
  (let [a [1 2 3] b (set0! a)]
    (+ (vector-at a 0) (vector-at b 0))))"""),
    ("set0_after_id", "BREAKS", """(ns t (:export [main]))
(defn- id [v :vector-i64] :vector-i64 v)
(defn- set0! [v :vector-i64] :vector-i64 (vector-assoc! (id v) 0 9))
(defn main [] :i64
  (let [a [1 2 3] b (set0! a)]
    (+ (vector-at a 0) (vector-at b 0))))"""),
    ("if_mut_or_old_both_used", "BREAKS", """(ns t (:export [main]))
(defn- f [flag :bool] :i64
  (let [v [1 2 3] w (if flag (vector-assoc! v 0 9) v)]
    (+ (vector-at v 0) (vector-at w 0))))
(defn main [] :i64 (f true))"""),
    ("if_mut_or_new_both_used", "BREAKS", """(ns t (:export [main]))
(defn- f [flag :bool] :i64
  (let [v [1 2 3] w (if flag (vector-assoc! v 0 9) [4 5 6])]
    (+ (vector-at v 0) (vector-at w 0))))
(defn main [] :i64 (f true))"""),
    ("if_path_sensitive_valid", "VALID", """(ns t (:export [main]))
(defn- f [flag :bool] :i64
  (let [v [1 2 3] w (if flag (vector-assoc! v 0 9) v)]
    (if flag (vector-at w 0) (vector-at v 0))))
(defn main [] :i64 (f true))"""),
    ("if_disjoint_arms_valid", "VALID", """(ns t (:export [main]))
(defn- f [flag :bool] :i64
  (let [v [1 2 3]]
    (if flag (vector-at (vector-assoc! v 0 9) 0) (vector-at v 0))))
(defn main [] :i64 (f true))"""),
    ("if_select_then_mut", "BREAKS", """(ns t (:export [main]))
(defn- f [flag :bool] :i64
  (let [v1 [1 2 3] v2 [4 5 6] a (if flag v1 v2) b (vector-assoc! a 0 9)]
    (+ (vector-at v1 0) (vector-at b 0))))
(defn main [] :i64 (f true))"""),
    ("if_mut_in_cond", "BREAKS", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3]]
    (if (= (vector-at (vector-assoc! v 0 9) 0) 9) (vector-at v 0) 0)))"""),
    ("if_mut_in_then_use_after_no_let", "BREAKS", """(ns t (:export [main]))
(defn- f [flag :bool] :i64
  (let [v [1 2 3]]
    (+ (vector-at (if flag (vector-assoc! v 0 9) v) 0) (vector-at v 0))))
(defn main [] :i64 (f true))"""),
    ("if_branch_var_stale_temp", "VALID", """(ns t (:export [main]))
(defn- f [flag :bool] :i64
  (let [v [1 2 3] w (if flag (vector-assoc! v 0 9) v)]
    (vector-at w 0)))
(defn main [] :i64 (f true))"""),
    ("loop_good_replace", "VALID", """(ns t (:export [main]))
(defn main [] :i64
  (loop [i 0 v [1 2 3]]
    (if (= i 3) (vector-at v 0)
      (recur (+ i 1) (vector-assoc! v 0 i)))))"""),
    ("loop_bad_prev_cur_recur", "BREAKS", """(ns t (:export [main]))
(defn main [] :i64
  (loop [i 0 prev [0 0 0] cur [1 2 3]]
    (if (= i 2) (+ (vector-at prev 0) (vector-at cur 0))
      (recur (+ i 1) cur (vector-assoc! cur 0 i)))))"""),
    ("loop_bad_mut_then_old_in_recur", "BREAKS", """(ns t (:export [main]))
(defn main [] :i64
  (loop [i 0 prev [0 0 0] cur [1 2 3]]
    (if (= i 2) (+ (vector-at prev 0) (vector-at cur 0))
      (recur (+ i 1) (vector-assoc! cur 0 i) cur))))"""),
    ("loop_good_discard", "VALID", """(ns t (:export [main]))
(defn main [] :i64
  (loop [i 0 v [1 2 3]]
    (if (= i 3) (vector-at v 0)
      (do (vector-assoc! v 0 i) (recur (+ i 1) v)))))"""),
    ("loop_bad_alias_across_iter", "BREAKS", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3]]
    (loop [i 0 w v]
      (if (= i 2) (+ (vector-at v 0) (vector-at w 0))
        (recur (+ i 1) (vector-assoc! w 0 i))))))"""),
    ("loop_good_mut_in_branch_recur", "VALID", """(ns t (:export [main]))
(defn main [] :i64
  (loop [i 0 v [1 2 3]]
    (if (= i 3) (vector-at v 0)
      (if (= i 1)
        (let [w (vector-assoc! v 0 9)] (recur (+ i 1) w))
        (recur (+ i 1) v)))))"""),
    ("let_two_names_mut_b", "BREAKS", """(ns t (:export [main]))
(defn main [] :i64
  (let [a [1 2 3] b a c (vector-assoc! b 0 9)]
    (+ (vector-at a 0) (vector-at c 0))))"""),
    ("let_two_names_mut_a", "BREAKS", """(ns t (:export [main]))
(defn main [] :i64
  (let [a [1 2 3] b a c (vector-assoc! a 0 9)]
    (+ (vector-at b 0) (vector-at c 0))))"""),
    ("let_two_names_discard", "VALID", """(ns t (:export [main]))
(defn main [] :i64
  (let [a [1 2 3] b a]
    (vector-assoc! a 0 9)
    (vector-at b 0)))"""),
    ("call_temp_before_mut", "BREAKS", """(ns t (:export [main]))
(defn- g [a :vector-i64 b :vector-i64] :i64 (+ (vector-at a 0) (vector-at b 0)))
(defn main [] :i64
  (let [v [1 2 3]]
    (g v (vector-assoc! v 0 9))))"""),
    ("call_aliased_params", "BREAKS", """(ns t (:export [main]))
(defn- g [a :vector-i64 b :vector-i64] :i64
  (let [w (vector-assoc! a 0 9)]
    (+ (vector-at b 0) (vector-at w 0))))
(defn main [] :i64
  (let [v [1 2 3]]
    (g v v)))"""),
    ("let_copy_old_after_mut", "BREAKS", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (vector-assoc! v 0 9) u v]
    (+ (vector-at u 0) (vector-at w 0))))"""),
    ("let_count_old_valid", "VALID", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (vector-assoc! v 0 9)]
    (+ (vector-count v) (vector-at w 0))))"""),
    ("let_count_new_only", "VALID", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (vector-assoc! v 0 9)]
    (+ (vector-at v 0) (vector-count w))))"""),
    ("let_nested_mut", "BREAKS", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (vector-assoc! (vector-assoc! v 0 9) 1 8)]
    (+ (vector-at v 0) (vector-at w 0))))"""),
    ("let_conj_before_mut_valid", "VALID", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (conj v 4) z (vector-assoc! w 0 9)]
    (+ (vector-at v 0) (vector-at z 0))))"""),
    ("let_drop_before_mut_valid", "VALID", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (vector-drop v 1) z (vector-assoc! w 0 9)]
    (+ (vector-at v 0) (vector-at z 0))))"""),
    ("def_seed_vectors_shared_0", "BREAKS", """(ns t (:export [main]))
(def seed-vectors-shared 0)
(defn main [] :i64
  (let [v [1 2 3] w (vector-assoc! v 0 9)]
    (+ (vector-at v 0) (vector-at w 0))))"""),
    ("let_plus_mut_and_old", "BREAKS", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3]]
    (+ (vector-at (vector-assoc! v 0 9) 0) (vector-at v 0))))"""),
    ("let_read_old_before_mut_valid", "VALID", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3]]
    (+ (vector-at v 0) (vector-at (vector-assoc! v 0 9) 0))))"""),
    ("let_discard_direct", "VALID", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3]]
    (vector-assoc! v 0 9)
    (vector-at v 0)))"""),
    ("let_discard_via_ignore_binding", "VALID", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] _ (vector-assoc! v 0 9)]
    (vector-at v 0)))"""),
    ("in_record_mut_field", "BREAKS", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] r {:x v} w (vector-assoc! (:x r) 0 9)]
    (+ (vector-at v 0) (vector-at w 0))))"""),
    ("in_record_read_field_after", "BREAKS", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] r {:x v} w (vector-assoc! v 0 9)]
    (+ (vector-at (:x r) 0) (vector-at w 0))))"""),
    ("in_defrecord_mut_field", "BREAKS", """(ns t (:export [main]))
(defrecord Box [x :vector-i64])
(defn main [] :i64
  (let [v [1 2 3] r (->Box v) w (vector-assoc! (:x r) 0 9)]
    (+ (vector-at v 0) (vector-at w 0))))"""),
    ("in_list_typed_read_after", "BREAKS", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] r (typed-list-new [:list :vector-i64] v) w (vector-assoc! v 0 9)]
    (+ (vector-at (typed-list-nth [:list :vector-i64] r 0) 0) (vector-at w 0))))"""),
    ("in_option_mut", "BREAKS", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] o (option-some-of [:option :vector-i64] v) w (vector-assoc! v 0 9)]
    (if-some [u o] (+ (vector-at u 0) (vector-at w 0)) 0)))"""),
    ("fn_value_inline_typed", "BREAKS", """(ns t (:export [main]))
(defn- apply1 [f [:fn [[:vector-i64] :vector-i64]] v :vector-i64] :vector-i64 (f v))
(defn main [] :i64
  (let [v [1 2 3] w (apply1 (fn [x] (vector-assoc! x 0 9)) v)]
    (+ (vector-at v 0) (vector-at w 0))))"""),
    ("rec_non_tail_bad", "BREAKS", """(ns t (:export [main]))
(defn- f [v :vector-i64 n :i64] :vector-i64
  (if (= n 0) (vector-assoc! v 0 9)
    (let [w (f v (- n 1))]
      (if (> (vector-at v 0) 0) w w))))
(defn main [] :i64 (vector-at (f [1 2 3] 2) 0))"""),
    ("vec_lit_two_direct_elems", "BREAKS", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] p (typed-list-new [:list :vector-i64] v (vector-assoc! v 0 9))]
    (+ (vector-at (typed-list-nth [:list :vector-i64] p 0) 0)
       (vector-at (typed-list-nth [:list :vector-i64] p 1) 0))))"""),
    ("issue2011_ex1", "BREAKS", """(ns alias (:export [main]))
(defn- set-first! [v :vector-i64] :vector-i64 (vector-assoc! v 0 7))
(defn main [] :i64
  (let [v [1 2 3] w (conj v 4) x (set-first! v)]
    (+ (* 100 (nth v 0)) (* 10 (nth w 0)) (nth x 0))))"""),
    ("issue2011_comment_ex", "VALID", """(ns app (:export [main]))
(defn main [] :i64
  (let [v [1 2 3] w (conj v 4) z (vector-assoc! w 0 99)]
    (vector-at v 0)))"""),
    ("let_branch_rebind_diff_vec", "VALID", """(ns t (:export [main]))
(defn- f [flag :bool] :i64
  (let [v [1 2 3] w (vector-assoc! v 0 9) u (if flag v [4 5 6])]
    (vector-at w 0)))
(defn main [] :i64 (f true))"""),
    ("let_branch_discard_vs_use", "VALID", """(ns t (:export [main]))
(defn- f [flag :bool] :i64
  (let [v [1 2 3] w (if flag (let [x (vector-assoc! v 0 9)] x) [4 5 6])]
    (if flag (vector-at w 0) (vector-at v 0))))
(defn main [] :i64 (f true))"""),
    ("shadow_let_nested_valid", "VALID", """(ns t (:export [main]))
(defn main [] :i64
  (let [v [1 2 3]]
    (let [v (vector-assoc! v 0 9)]
      (vector-at v 0))))"""),
    ("first_only_valid", "VALID", """(ns t (:export [main]))
(defn main [] :i64 (first [1 2]))"""),
]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--compiler", default=None)
    ap.add_argument("--fs35", action="store_true")
    args = ap.parse_args()
    compiler = args.compiler or str(pathlib.Path(__file__).resolve().parents[3] / "bin/x86_64-linux/amu")

    false_pos = 0
    with tempfile.TemporaryDirectory() as d:
        for name, kind, code in CASES:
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
            out = (r.stdout + r.stderr).strip().replace("\n", " | ")
            st = "E3005" if "E3005" in out else ("OK" if r.returncode == 0 else f"ERR({r.returncode})")
            tag = ""
            if kind == "VALID" and st == "E3005":
                false_pos += 1
                tag = " <-- FALSE-POS"
            elif kind == "BREAKS" and st == "OK":
                tag = " (not caught)"
            print(f"{name:34s} {kind:7s} {st:7s}{tag} :: {out[:160]}")
    print(f"TOTAL={len(CASES)} FALSE_POS={false_pos}")
    return 1 if false_pos else 0


if __name__ == "__main__":
    raise SystemExit(main())
