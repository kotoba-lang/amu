;; KOTOBA-1071: CI memory-reclamation and soundness regression guard.
;; 1) Compiles refactor-suite and ksl-manifest with bin/amu and fails if peak RSS
;;    exceeds their bounded ceilings (100 MiB for refactor-suite, 16 MiB for
;;    ksl-manifest) or if stdout diverges from expected values.
;; 2) Compiles and runs the 7 handle-escape / value-origin regression programs
;;    (a1, a2, c1, c2, c3, c4, c5) where :i64 values carry heap pair handles.
;; Run: basilisp run -p scripts/seed scripts/seed/check-arena-reclaim.cljc -- --output DIR
(ns check-arena-reclaim
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import pathlib re subprocess sys))

(def cases
  [["refactor-suite"
    "docs/benchmarks/real-projects-20261221/projects/refactor-suite"
    "kotoba/refactor_suite/entry.kotoba"
    "995581707"
    (* 100 1024 1024)]
   ["ksl-manifest"
    "docs/benchmarks/real-projects-20261221/projects/ksl-manifest"
    "kotoba/ksl_bench/entry.kotoba"
    "941310477"
    (* 16 1024 1024)]])

(def soundness-cases
  [["a1"
    "(ns t (:export [main]))\n(defn- mk [a :i64 b :i64] :i64 (pair a b))\n(defn main [] :i64\n  (let [h (mk 11 22) k (mk 33 44)]\n    (+ (* 1000 (pair-first h)) (pair-second k))))\n"
    "11044"]
   ["a2"
    "(ns t (:export [main]))\n(defn- mk [a b] (pair a b))\n(defn main [] :i64\n  (let [h (mk 11 22) k (mk 33 44)]\n    (+ (* 1000 (pair-first h)) (pair-second k))))\n"
    "11044"]
   ["c1"
    "(ns t (:export [main]))\n(defn main [] :i64\n  (loop [i 0 h (pair 0 0)]\n    (if (= i 10) (+ (* 100 (pair-first h)) (pair-first (pair-second h)))\n      (recur (+ i 1) (pair (+ i 1) h)))))\n"
    "1009"]
   ["c2"
    "(ns t (:export [main]))\n(defn- sum-list [h :i64 n :i64] :i64\n  (loop [h h n n acc 0] (if (= n 0) acc (recur (pair-second h) (- n 1) (+ acc (pair-first h))))))\n(defn- build [n :i64] :i64\n  (loop [i 0 h 0] (if (= i n) h (recur (+ i 1) (pair i h)))))\n(defn main [] :i64 (sum-list (build 100) 100))\n"
    "4950"]
   ["c3"
    "(ns t (:export [main]))\n(defn- tail [p :i64] :i64 (pair-second p))\n(defn- inner [a :i64] :i64 (tail (pair 1 (pair a 9))))\n(defn main [] :i64 (let [x (inner 5) y (inner 6)] (+ (* 100 (pair-first x)) (pair-first y))))\n"
    "506"]
   ["c4"
    "(ns t (:export [main]))\n(defn- count-pairs [n :i64] :i64\n  (let [p (pair n (pair n n))] (+ (pair-first p) (pair-first (pair-second p)))))\n(defn main [] :i64 (loop [i 0 acc 0] (if (= i 1000) acc (recur (+ i 1) (+ acc (count-pairs i))))))\n"
    "999000"]
   ["c5"
    "(ns t (:export [main]))\n(defn- put [v :vector-i64 a :i64] :vector-i64 (vector-conj v (pair a a)))\n(defn- first-pair [n :i64] :i64 (vector-at (put (put [] n) (+ n 1)) 1))\n(defn main [] :i64 (let [x (first-pair 5) y (first-pair 50)] (+ (* 1000 (pair-first x)) (pair-first y))))\n"
    "6051"]])

(defn parse-rss [stderr]
  (let [m (re/search "(\\d+)\\s+maximum resident set size" stderr)]
    (if m (python/int (.group m 1)) -1)))

(defn main [amu output]
  (.mkdir output ** :parents true :exist_ok true)
  (doseq [[name proj-rel entry-rel expected ceiling] cases]
    (let [proj-dir (.joinpath u/root proj-rel)
          out-bin (.joinpath output name)
          comp (subprocess/run (python/list [(str amu) "compile" entry-rel "--source-path" "kotoba" "-o" (str out-bin) "--no-cache"])
                               ** :cwd (str proj-dir) :capture_output true :text true)]
      (when (not= (.-returncode comp) 0)
        (println (str "FAIL compile " name ": rc=" (.-returncode comp)))
        (println (.-stderr comp))
        (sys/exit 1))
      (let [r (subprocess/run (python/list ["/usr/bin/time" "-l" (str out-bin)])
                              ** :capture_output true :text true)
            out (.strip (.-stdout r))
            rss (parse-rss (.-stderr r))]
        (when (not= (.-returncode r) 0)
          (println (str "FAIL run " name ": rc=" (.-returncode r)))
          (sys/exit 1))
        (when (not= out expected)
          (println (str "FAIL output " name ": got=" out " expected=" expected))
          (sys/exit 1))
        (when (or (< rss 0) (> rss ceiling))
          (println (str "FAIL rss " name ": maxRss=" rss " ceiling=" ceiling))
          (sys/exit 1))
        (println (str "PASS " name ": out=" out " maxRssBytes=" rss " ceiling=" ceiling))
        (.flush sys/stdout))))
  (let [sdir (.joinpath output "soundness")]
    (.mkdir sdir ** :parents true :exist_ok true)
    (doseq [[name src expected] soundness-cases]
      (let [sp (.joinpath sdir (str name ".kotoba"))
            out-bin (.joinpath sdir name)]
        (.write_text sp src ** :encoding "utf-8")
        (let [comp (subprocess/run (python/list [(str amu) "compile" (str sp) "-o" (str out-bin) "--no-cache"])
                                   ** :capture_output true :text true)]
          (when (not= (.-returncode comp) 0)
            (println (str "FAIL compile soundness " name ": rc=" (.-returncode comp)))
            (println (.-stderr comp))
            (sys/exit 1)))
        (let [r (subprocess/run (python/list [(str out-bin)])
                                ** :capture_output true :text true)
              out (.strip (.-stdout r))]
          (when (not= (.-returncode r) 0)
            (println (str "FAIL run soundness " name ": rc=" (.-returncode r)))
            (sys/exit 1))
          (when (not= out expected)
            (println (str "FAIL output soundness " name ": got=" out " expected=" expected))
            (sys/exit 1))
          (println (str "PASS soundness " name ": out=" out))
          (.flush sys/stdout)))))
  (println "PASS_ARENA_RECLAIM_RSS_GUARD"))

(defn -main [& args]
  (let [amu (.resolve (pathlib/Path (or (u/opt args "--amu") (str (.joinpath u/root "bin/amu")))))
        out (.resolve (pathlib/Path (or (u/opt args "--output") (sys/exit "--output is required"))))]
    (main amu out)))

(when (some #(or (= % "check-arena-reclaim.cljc") (str/ends-with? % "/check-arena-reclaim.cljc")) sys/argv)
  (apply -main *command-line-args*))
