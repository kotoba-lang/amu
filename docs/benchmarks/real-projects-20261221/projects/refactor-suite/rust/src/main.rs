mod cst;
mod syntax_conv;
mod test_conv;

#[inline]
fn hash_step(h: i64, b: i64) -> i64 {
    (h * 131 + b) & 2147483647
}

fn hash_str(mut h: i64, s: &str) -> i64 {
    for &b in s.as_bytes() {
        h = hash_step(h, b as i64);
    }
    h
}

fn hash_tok_count(h: i64, s: &str) -> i64 {
    let r = cst::read(s);
    if r[0] == 0 {
        hash_step(h, cst::tok_count(&r) as i64)
    } else {
        hash_step(h, 99)
    }
}

fn run_once(mut h: i64) -> i64 {
    let s1 = "(map #(+ % 1) xs)";
    let s2 = "(a #(b #?(:clj % :default %2)))";
    let s3 = "[1 #_2 #_#_3 4 5]";
    let s4 = "(f #?(:clj 1 :kotoba 3 :default 2))";
    let s5 = "[a #?@(:default [b c]) d]";
    let s6 = "(ns a.b)\n(f ::x {::y 1} 'z)";
    let s7 = "(f #_(dead 1) #?(:default #(inc %)))";
    let t1 = "(ns a.b-test\n  (:require [kotoba.test :refer [deftest is]]\n            [a.b :as b]))\n(deftest one (is (= 1 (b/f 1))) (is (b/ok? 2)))\n(deftest two (is (b/ok? 1)))\n";
    let t2 = "(ns n\n  (:require [clojure.test :refer [deftest is testing]]))\n(deftest a\n  (testing \"x\" (is (= 1 1)) (is (= 2 2) \"msg\"))\n  (let [v 3] (is (= v 3)) (is (pos? v))))\n";
    let t3 = "(ns e (:export [main]) (:require [kotoba.test :refer [deftest is]]))\n(deftest a (println 1) (is (= 1 1)))\n";
    let t4 = "(ns d (:require [kotoba.test :refer [deftest is]]))\n(deftest t1 (is true))(deftest t2 (is true))(deftest t3 (is true))(deftest t4 (is true))(deftest t5 (is true))(deftest t6 (is true))(deftest t7 (is true))(deftest t8 (is true))(deftest t9 (is true))(deftest t10 (is true))(deftest t11 (is true))\n";
    let t5 = "(ns r (:require [kotoba.test :refer [deftest is]]))\n(deftest a (doseq [x [1 2]] (is (pos? x))))\n";
    h = hash_str(h, &syntax_conv::convert(s1));
    h = hash_str(h, &syntax_conv::convert(s2));
    h = hash_str(h, &syntax_conv::convert(s3));
    h = hash_str(h, &syntax_conv::convert(s4));
    h = hash_str(h, &syntax_conv::convert(s5));
    h = hash_str(h, &syntax_conv::convert(s6));
    h = hash_str(h, &syntax_conv::convert(s7));
    h = hash_str(h, &test_conv::convert(t1));
    h = hash_str(h, &test_conv::convert(t2));
    h = hash_str(h, &test_conv::convert(t3));
    h = hash_str(h, &test_conv::convert(t4));
    h = hash_str(h, &test_conv::convert(t5));
    h = hash_tok_count(h, s7);
    hash_tok_count(h, t1)
}

fn main() {
    let mut h = 17i64;
    for _ in 0..150 {
        h = run_once(h);
    }
    println!("{}", h);
}
