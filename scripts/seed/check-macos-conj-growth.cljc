;; KOTOBA-1084 / amu#2010: macOS vector-conj append fast path, region doubling,
;; persistent branching, and arena-scope cleanup.
;; Run: basilisp run -p scripts/seed scripts/seed/check-macos-conj-growth.cljc -- --output DIR
(ns check-macos-conj-growth
  (:require [basilisp.string :as str]
            [gate-util :as u]
            [macos-image :as image]
            [macos-native-lib :as mac]
            [macos-scope-build :as sb])
  (:import pathlib re resource sys))

(def CASES
  [["vec-i64-20k"
    "(ns v20 (:export [main]))
(defn- build [n :i64] :vector-i64
  (loop [i 0 v []] (if (= i n) v (recur (+ i 1) (conj v i)))))
(defn main [] :i64
  (let [v (build 20000) c (count v)]
    (if (and (= c 20000) (= (nth v 0) 0) (= (nth v 10000) 10000) (= (nth v 19999) 19999)) 0 1)))"
    false]
   ["vec-i64-1m"
    "(ns v1m (:export [main]))
(defn- build [n :i64] :vector-i64
  (loop [i 0 v []] (if (= i n) v (recur (+ i 1) (conj v i)))))
(defn main [] :i64
  (let [v (build 1000000) c (count v)]
    (if (and (= c 1000000) (= (nth v 0) 0) (= (nth v 500000) 500000) (= (nth v 999999) 999999)) 0 1)))"
    true]
   ["list-str-1m"
    "(ns ls1m (:export [main]))
(defn- build [n :i64] [:list :string]
  (loop [i 0 v (typed-list-new [:list :string])]
    (if (= i n) v (recur (+ i 1) (typed-list-conj [:list :string] v (if (= (rem i 2) 0) \"e\" \"o\"))))))
(defn main [] :i64
  (let [v (build 1000000) c (count v)]
    (if (and (= c 1000000)
             (string=? (typed-list-nth [:list :string] v 0) \"e\")
             (string=? (typed-list-nth [:list :string] v 500001) \"o\")
             (string=? (typed-list-nth [:list :string] v 999999) \"o\")) 0 1)))"
    false]
   ["fork-and-branches"
    "(ns fb (:export [main]))
(defn main [] :i64
  (let [v [10 20]
        a (conj v 1) b (conj v 2) c (conj v 3)
        _ (vector-alloc 17)
        d (conj v 4) e (conj v 5)
        f (conj d 6) g (conj d 7) h (conj d 8)]
    (if (and (= (vector-at a 2) 1) (= (vector-at b 2) 2) (= (vector-at c 2) 3)
             (= (vector-at d 2) 4) (= (vector-at e 2) 5)
             (= (vector-at f 3) 6) (= (vector-at g 3) 7) (= (vector-at h 3) 8)
             (= (vector-count v) 2)) 0 1)))"
    false]
   ["region-edges"
    "(ns re (:export [main]))
(defn main [] :i64
  (let [v0 [1 2]
        _ (vector-alloc 5)
        v1 (conj v0 3) f1 (conj v0 9)
        v2 (conj v1 4) v3 (conj v2 5) v4 (conj v3 6)
        f5 (conj v3 8) f6 (conj v4 7) v5 (conj v4 99)]
    (if (and (= (vector-at v1 2) 3) (= (vector-at f1 2) 9)
             (= (vector-at v3 4) 5) (= (vector-at f5 5) 8)
             (= (vector-at v4 5) 6) (= (vector-at f6 6) 7)
             (= (vector-at v5 6) 99) (= (vector-count v5) 7)) 0 1)))"
    false]
   ["fork-lists"
    "(ns fl (:export [main]))
(defn main [] :i64
  (let [v (typed-list-conj [:list :string] (typed-list-conj [:list :string] (typed-list-new [:list :string]) \"a\") \"b\")
        x (typed-list-conj [:list :string] v \"x\")
        y (typed-list-conj [:list :string] v \"y\")]
    (if (and (string=? (typed-list-nth [:list :string] x 2) \"x\")
             (string=? (typed-list-nth [:list :string] y 2) \"y\")
             (= (count v) 2)) 0 1)))"
    false]
   ["scope-and-conj"
    "(ns sc (:export [main]))
(defn main [] :i64
  (let [outer (conj [10 20] 30)
        _ (vector-alloc 3)
        outer2 (conj outer 40)
        r (arena-scope
            (let [in1 (conj outer2 50)
                  _ (vector-alloc 2)
                  in2 (conj in1 60)
                  fr (conj [1] 2)]
              (+ (vector-at in2 5) (vector-at fr 1))))
        o3 (conj outer2 70)
        o4 (conj outer2 80)
        ru (conj (vector-alloc 1) 99)]
    (if (and (= r 62) (= (vector-count outer2) 4)
             (= (vector-at o3 4) 70) (= (vector-at o4 4) 80)
             (= (vector-at ru 1) 99)) 0 1)))"
    false]
   ["holder-record-list-closure"
    "(ns hrlc (:export [main]))
(defrecord Box [v :vector-i64])
(defn- ext-via-fn [f [:fn [[:vector-i64 :i64] :i64]] v :vector-i64 x :i64] :i64 (f v x))
(defn main [] :i64
  (let [base [1 2]
        bx (->Box base)
        bl (typed-list-conj [:list :vector-i64] (typed-list-new [:list :vector-i64]) base)
        r1 (conj (:v bx) 10)
        r2 (conj (:v bx) 20)
        l1 (conj (typed-list-nth [:list :vector-i64] bl 0) 30)
        l2 (conj (typed-list-nth [:list :vector-i64] bl 0) 40)
        c1 (ext-via-fn (fn [v x] (vector-at (conj v x) 2)) base 99)
        c2 (ext-via-fn (fn [v x] (vector-at (conj v x) 2)) (:v bx) 50)]
    (if (and (= (vector-count base) 2)
             (= (vector-count (:v bx)) 2)
             (= (vector-at r1 2) 10) (= (vector-at r2 2) 20)
             (= (vector-at l1 2) 30) (= (vector-at l2 2) 40)
             (= c1 99) (= c2 50)) 0 1)))"
    false]
   ["assoc-mut-after-conj"
    "(ns amac (:export [main]))
(defn main [] :i64
  (let [v [1 2 3]
        _ (vector-alloc 1)
        v1 (conj v 4)
        v2 (vector-assoc! v1 0 99)
        v3 (conj v1 5)
        v4 (conj v2 6)
        v5 (conj v 7)]
    (if (and (= (vector-at v3 0) 99) (= (vector-at v3 4) 5)
             (= (vector-at v4 4) 6) (= (vector-at v5 0) 1) (= (vector-at v5 3) 7)
             (= (vector-count v) 3) (= (vector-count v1) 4)) 0 1)))"
    false]
   ["scope-conj-outer-loop-300k"
    "(ns scol (:export [main]))
(defn main [] :i64
  (let [v (vector-alloc 1000)
        r (loop [i 0 a v s 0]
            (if (>= i 300000) (+ s (vector-at a 0))
              (let [t (arena-scope (count (conj a i)))]
                (recur (+ i 1) (vector-assoc! a 0 i) (+ s t)))))]
    (if (= r 300599999) 0 1)))"
    true]])

(defn main [output]
  (when-not (mac/available?) (mac/fail "Apple Silicon native host required"))
  (let [[compiler packager] (image/root-images)
        _ (mac/verify-macho compiler)
        _ (mac/verify-macho packager)
        _ (.mkdir output ** :parents false :mode 0700 :exist_ok false)
        runs (.joinpath output "runs")
        _ (.mkdir runs ** :mode 0700)]
    (doseq [[name src check-rss?] CASES]
      (let [img (sb/build compiler packager runs name src "main")]
        (if check-rss?
          (let [r (mac/process ["/usr/bin/time" "-l" img] :cwd runs :timeout 120)
                err (.decode (.-stderr r) "utf-8" "replace")
                m (re/search "(\\d+)\\s+maximum resident set size" err)
                rss (if m (python/int (.group m 1)) -1)]
            (when-not (zero? (.-returncode r)) (mac/fail (str name " exited " (.-returncode r) ": " err)))
            (when (or (<= rss 0) (>= rss 104857600)) (mac/fail (str name " rss out of range: " rss " bytes")))
            (println (str name ": exit 0 rss=" rss " bytes")))
          (do
            (mac/native-run img runs [] :expected 0)
            (println (str name ": exit 0"))))))
    (println "PASS_MAC_CONJ_GROWTH")))

(defn -main [& args]
  (main (.resolve (pathlib/Path (or (u/opt args "--output") (sys/exit "--output is required"))))))

(when (some #(or (= % "check-macos-conj-growth.cljc") (str/ends-with? % "/check-macos-conj-growth.cljc")) sys/argv)
  (apply -main *command-line-args*))
