#!/usr/bin/env python3
"""Check KOTOBA-1098 E2104 hints for option arguments and empty [] with conj.

Usage:
  python3 scripts/seed/check-e2104-hints.py [--compiler AMU] [--fs35]
"""
import argparse
import os
import pathlib
import subprocess
import sys
import tempfile


CASES = [
    # (name, code, expected_rc, must_contain, must_not_contain)
    (
        "plus_parse_long",
        '(ns t (:export [main]))\n(defn main [] :i64 (let [total 0 line "42"] (+ total (parse-long line))))\n',
        1,
        ["E2104", "parse-long gives an option, because the text may not be a number: write (if-let [n (parse-long line)] ... ...) or (option-or (parse-long line) 0)"],
        ["f64-add"],
    ),
    (
        "plus_parse_long_first",
        '(ns t (:export [main]))\n(defn main [] :i64 (let [total 0 line "42"] (+ (parse-long line) total)))\n',
        1,
        ["E2104", "parse-long gives an option, because the text may not be a number: write (if-let [n (parse-long line)] ... ...) or (option-or (parse-long line) 0)"],
        ["f64-add"],
    ),
    (
        "plus_read_line",
        '(ns t (:export [main]))\n(defn main [] :i64 (let [total 0] (+ total (read-line))))\n',
        1,
        ["E2104", 'read-line gives an option, because there may be no value: write (if-let [x (read-line)] ... ...) or (option-or (read-line) "")'],
        ["f64-add"],
    ),
    (
        "plus_document_get",
        '(ns t (:export [main]))\n(defn main [] :i64 (let [total 0 d (document-map :a (document-i64 1))] (+ total (get d :a))))\n',
        1,
        ["E2104", "get gives an option, because there may be no value: write (if-let [x (get d :a)] ... ...) or (option-or (get d :a) default)"],
        ["f64-add"],
    ),
    (
        "plus_first_opt_list",
        '(ns t (:export [main]))\n(defn main [] :i64 (let [total 0 xs (typed-list-new [:list [:option :i64]] (option-some-of [:option :i64] 1))] (+ total (first xs))))\n',
        1,
        ["E2104", "first gives an option, because there may be no value: write (if-let [x (first xs)] ... ...) or (option-or (first xs) 0)"],
        ["f64-add"],
    ),
    (
        "plus_var_holding_opt",
        '(ns t (:export [main]))\n(defn main [] :i64 (let [total 0 n (parse-long "42")] (+ total n)))\n',
        1,
        ["E2104", "n has an option type, because there may be no value: write (if-let [x n] ... ...) or (option-or n 0)"],
        ["f64-add"],
    ),
    (
        "lt_parse_long",
        '(ns t (:export [main]))\n(defn main [] :i64 (if (< 0 (parse-long "42")) 1 0))\n',
        1,
        ["E2104", 'parse-long gives an option, because the text may not be a number: write (if-let [n (parse-long "42")] ... ...) or (option-or (parse-long "42") 0)'],
        ["f64-add"],
    ),
    (
        "plus_user_opt_fn",
        '(ns t (:export [main]))\n(defn- lookup [k :i64] [:option :i64] (option-some-of [:option :i64] k))\n(defn main [] :i64 (+ 1 (lookup 5)))\n',
        1,
        ["E2104", "lookup gives an option, because there may be no value: write (if-let [x (lookup 5)] ... ...) or (option-or (lookup 5) 0)"],
        ["f64-add"],
    ),
    (
        "plus_parse_long_fixed_if_let",
        '(ns t (:export [main]))\n(defn main [] :i64 (let [total 0 line "42"] (if-let [n (parse-long line)] (+ total n) total)))\n',
        0,
        ["ok"],
        ["E2104"],
    ),
    (
        "plus_parse_long_fixed_option_or",
        '(ns t (:export [main]))\n(defn main [] :i64 (let [total 0 line "42"] (+ total (option-or (parse-long line) 0))))\n',
        0,
        ["ok"],
        ["E2104"],
    ),
    (
        "neg_plus_f64",
        '(ns t (:export [main]))\n(defn main [] :i64 (let [a 1 b 2.0] (+ a b)))\n',
        1,
        ["E2104", "f64-add"],
        ["gives an option", "has an option type"],
    ),
    (
        "neg_plus_string",
        '(ns t (:export [main]))\n(defn main [] :i64 (let [a 1 s "hi"] (+ a s)))\n',
        1,
        ["E2104", "f64-add"],
        ["gives an option", "has an option type"],
    ),
    (
        "loop_empty_vec_string",
        '(ns t (:export [main]))\n(defn main [] :i64 (loop [lines [] i 0] (if (= i 1) 0 (let [line "hi"] (recur (conj lines line) (+ i 1))))))\n',
        1,
        ["E2104", "[] holds whole numbers. An empty list of texts is (typed-list-new [:list :string])"],
        ["parameter without a type"],
    ),
    (
        "let_empty_vec_string",
        '(ns t (:export [main]))\n(defn main [] :i64 (let [lines [] line "hi" xs (conj lines line)] (count xs)))\n',
        1,
        ["E2104", "[] holds whole numbers. An empty list of texts is (typed-list-new [:list :string])"],
        ["parameter without a type"],
    ),
    (
        "direct_empty_vec_string",
        '(ns t (:export [main]))\n(defn main [] :i64 (count (conj [] "hi")))\n',
        1,
        ["E2104", "[] holds whole numbers. An empty list of texts is (typed-list-new [:list :string])"],
        ["parameter without a type"],
    ),
    (
        "loop_empty_vec_bool",
        '(ns t (:export [main]))\n(defn main [] :i64 (loop [flags [] i 0] (if (= i 1) 0 (recur (conj flags true) (+ i 1)))))\n',
        1,
        ["E2104", "[] holds whole numbers. An empty list of :bool is (typed-list-new [:list :bool])"],
        ["parameter without a type"],
    ),
    (
        "loop_empty_vec_f64",
        '(ns t (:export [main]))\n(defn main [] :i64 (loop [xs [] i 0] (if (= i 1) 0 (recur (conj xs 1.5) (+ i 1)))))\n',
        1,
        ["E2104", "[] holds whole numbers. An empty list of :f64 is (typed-list-new [:list :f64])"],
        ["parameter without a type"],
    ),
    (
        "loop_empty_vec_opt_string",
        '(ns t (:export [main]))\n(defn main [] :i64 (loop [lines [] i 0] (if (= i 1) 0 (recur (conj lines (read-line)) (+ i 1)))))\n',
        1,
        ["E2104", "[] holds whole numbers. An empty list of [:option :string] is (typed-list-new [:list [:option :string]])"],
        ["parameter without a type"],
    ),
    (
        "loop_typed_list_string_ok",
        '(ns t (:export [main]))\n(defn main [] :i64 (loop [lines (typed-list-new [:list :string]) i 0] (if (= i 1) (count lines) (recur (conj lines "hi") (+ i 1)))))\n',
        0,
        ["ok"],
        ["E2104"],
    ),
    (
        "neg_nonempty_vec_conj_string",
        '(ns t (:export [main]))\n(defn main [] :i64 (let [xs [1 2 3] s "hi"] (count (conj xs s))))\n',
        1,
        ["E2104", "parameter without a type"],
        ["[] holds whole numbers"],
    ),
    (
        "neg_param_vec_conj_string",
        '(ns t (:export [main]))\n(defn- f [xs :vector-i64] :i64 (count (conj xs "hi")))\n(defn main [] :i64 (f [1 2]))\n',
        1,
        ["E2104", "parameter without a type"],
        ["[] holds whole numbers"],
    ),
    (
        "neg_shadowed_nonempty_vec",
        '(ns t (:export [main]))\n(defn main [] :i64 (let [lines []] (let [lines [1 2 3]] (count (conj lines "hi")))))\n',
        1,
        ["E2104", "parameter without a type"],
        ["[] holds whole numbers"],
    ),
]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--compiler", default=None)
    ap.add_argument("--fs35", action="store_true", help="invoke an fs35-runtime compiler with KEXE_CAP_RESOURCES_35")
    args = ap.parse_args()
    compiler = args.compiler or str(pathlib.Path(__file__).resolve().parents[2] / "bin/x86_64-linux/amu")

    failed = 0
    with tempfile.TemporaryDirectory() as d:
        for name, code, want_rc, must, must_not in CASES:
            p = pathlib.Path(d) / f"{name}.kotoba"
            p.write_text(code)
            env = dict(os.environ)
            if args.fs35:
                env["KEXE_CAP_RESOURCES_35"] = d
                env["KEXE_CAP_GRANTS"] = "35,37,38,39"
                target = p.name
            else:
                target = str(p)
            r = subprocess.run([compiler, "check", target], cwd=d, env=env, capture_output=True, text=True)
            out = r.stdout + r.stderr
            ok = (
                r.returncode == want_rc
                and all(s in out for s in must)
                and all(s not in out for s in must_not)
            )
            if not ok:
                failed += 1
                print(f"FAIL {name}: rc={r.returncode} (want {want_rc})\n  out={out.strip()}")
    if failed:
        print(f"FAILED {failed}/{len(CASES)}")
        return 1
    print(f"PASS {len(CASES)}/{len(CASES)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
