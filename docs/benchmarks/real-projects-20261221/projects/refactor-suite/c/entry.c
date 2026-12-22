#include "cst.h"
#include "syntax_conv.h"
#include "test_conv.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int64_t hash_step(int64_t h, int64_t b) {
    return (h * 131 + b) & 2147483647LL;
}

static int64_t hash_str_owned(int64_t h, char *s) {
    const uint8_t *p = (const uint8_t *)s;
    size_t n = strlen(s);
    for (size_t i = 0; i < n; i++) h = hash_step(h, (int64_t)p[i]);
    free(s);
    return h;
}

static int64_t hash_tok_count(int64_t h, const char *s) {
    VecI64 r = cst_read(s, strlen(s));
    int64_t res = r.data[0] == 0 ? hash_step(h, cst_tok_count(&r)) : hash_step(h, 99);
    vec_i64_free(&r);
    return res;
}

static int64_t run_once(int64_t h) {
    const char *s1 = "(map #(+ % 1) xs)";
    const char *s2 = "(a #(b #?(:clj % :default %2)))";
    const char *s3 = "[1 #_2 #_#_3 4 5]";
    const char *s4 = "(f #?(:clj 1 :kotoba 3 :default 2))";
    const char *s5 = "[a #?@(:default [b c]) d]";
    const char *s6 = "(ns a.b)\n(f ::x {::y 1} 'z)";
    const char *s7 = "(f #_(dead 1) #?(:default #(inc %)))";
    const char *t1 = "(ns a.b-test\n  (:require [kotoba.test :refer [deftest is]]\n            [a.b :as b]))\n(deftest one (is (= 1 (b/f 1))) (is (b/ok? 2)))\n(deftest two (is (b/ok? 1)))\n";
    const char *t2 = "(ns n\n  (:require [clojure.test :refer [deftest is testing]]))\n(deftest a\n  (testing \"x\" (is (= 1 1)) (is (= 2 2) \"msg\"))\n  (let [v 3] (is (= v 3)) (is (pos? v))))\n";
    const char *t3 = "(ns e (:export [main]) (:require [kotoba.test :refer [deftest is]]))\n(deftest a (println 1) (is (= 1 1)))\n";
    const char *t4 = "(ns d (:require [kotoba.test :refer [deftest is]]))\n(deftest t1 (is true))(deftest t2 (is true))(deftest t3 (is true))(deftest t4 (is true))(deftest t5 (is true))(deftest t6 (is true))(deftest t7 (is true))(deftest t8 (is true))(deftest t9 (is true))(deftest t10 (is true))(deftest t11 (is true))\n";
    const char *t5 = "(ns r (:require [kotoba.test :refer [deftest is]]))\n(deftest a (doseq [x [1 2]] (is (pos? x))))\n";
    h = hash_str_owned(h, syntax_conv_convert(s1));
    h = hash_str_owned(h, syntax_conv_convert(s2));
    h = hash_str_owned(h, syntax_conv_convert(s3));
    h = hash_str_owned(h, syntax_conv_convert(s4));
    h = hash_str_owned(h, syntax_conv_convert(s5));
    h = hash_str_owned(h, syntax_conv_convert(s6));
    h = hash_str_owned(h, syntax_conv_convert(s7));
    h = hash_str_owned(h, test_conv_convert(t1));
    h = hash_str_owned(h, test_conv_convert(t2));
    h = hash_str_owned(h, test_conv_convert(t3));
    h = hash_str_owned(h, test_conv_convert(t4));
    h = hash_str_owned(h, test_conv_convert(t5));
    h = hash_tok_count(h, s7);
    return hash_tok_count(h, t1);
}

int main(void) {
    int64_t h = 17;
    for (int i = 0; i < 150; i++) h = run_once(h);
    printf("%lld\n", (long long)h);
    return 0;
}
