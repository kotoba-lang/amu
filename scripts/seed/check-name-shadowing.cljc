;; A name the program gives itself wins over the names people write first (KOTOBA-1076, KOTOBA-1080).
;;
;; One table: every new name in every place where a program can bind a name. The word N of a place is replaced by the
;; name and by a word that nobody has taken (own-word); both programs must print the same number. So the place needs no
;; expected answer, and a new name needs one entry in `names`. A place that itself uses the name, such as (-> 4 N), is left out.
;; Compiling and running is amu's alone; this script writes the files and compares text.
;; Run (repo root): basilisp run -p scripts/seed scripts/seed/check-name-shadowing.cljc -- [--amu bin/amu] [--only NAME,..]
(ns check-name-shadowing
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import [concurrent.futures :as futures] pathlib re shutil subprocess sys tempfile))

(def own-word "qqz")
(def names
  ["println" "print" "for" "even?" "odd?" "abs" "last" "reverse" "concat" "take" "drop" "range" "sort" "first" "second"
   "rest" "empty?" "vec" "mapv" "filterv" "string-split" "string-trim" "string-starts-with?" "string-ends-with?"
   "string-join" "min" "max" "==" "inc" "dec" "not=" "zero?" "pos?" "neg?" "str" "cons" "merge" "update"
   ;; forms of the language that are rewritten by their name
   "-" "->" "->>" "as->" "cond->" "cond->>" "when" "when-not" "if-not" "case" "condp" "dotimes" "doseq" "assert" "swap!"
   "if-let" "when-let" "if-some" "when-some"])

(def f1 "[:fn [[:i64] :i64]]")
(def f2 "[:fn [[:i64 :i64] :i64]]")
(def f3 "[:fn [[:i64 :i64 :i64] :i64]]")
(defn main-of [body] (str "(defn main [] :i64 " body ")"))
(def places
  {"parameter-call-1" (str "(defn- f [N " f1 "] :i64 (N 4))\n" (main-of "(f (fn [a] (+ a 10)))"))
   "parameter-call-2" (str "(defn- f [N " f2 "] :i64 (N 4 5))\n" (main-of "(f (fn [a b] (+ (* a 10) b)))"))
   "parameter-call-3" (str "(defn- f [N " f3 "] :i64 (N 4 5 6))\n" (main-of "(f (fn [a b c] (+ (* a 100) (+ (* b 10) c))))"))
   "parameter-call-bool" (str "(defn- f [N [:fn [[:i64] :bool]]] :i64 (if (N 4) 1 2))\n" (main-of "(+ (f (fn [a] (< a 1))) (* 10 (f (fn [a] (> a 1)))))"))
   "parameter-call-bool-2" (str "(defn- f [N [:fn [[:i64 :i64] :bool]]] :i64 (if (N 4 5) 1 2))\n" (main-of "(+ (f (fn [a b] (< a b))) (* 10 (f (fn [a b] (> a b)))))"))
   "parameter-value" (str "(defn- f [N :i64] :i64 (+ N (* N 2)))\n" (main-of "(f 7)"))
   "parameter-text" (str "(defn- f [N :string] :i64 (string-length N))\n" (main-of "(f \"abc\")"))
   "parameter-vector" (str "(defn- f [N :vector-i64] :i64 (vector-at N 1))\n" (main-of "(f [7 8 9])"))
   "parameter-argument" (str "(defn- g [x " f1 "] :i64 (x 1))\n(defn- f [N " f1 "] :i64 (g N))\n" (main-of "(f (fn [a] (+ a 5)))"))
   "parameter-reduce" (str "(defn- f [N " f2 "] :i64 (reduce N 1 [1 2 3]))\n" (main-of "(f (fn [a b] (+ (* a 3) b)))"))
   "parameter-map" (str "(defn- f [N " f1 "] :i64 (reduce + 0 (map N [1 2 3])))\n" (main-of "(f (fn [a] (* a 4)))"))
   "parameter-in-fn" (str "(defn- f [N " f2 "] :i64 (reduce + 0 (map (fn [x] (N x 2)) [1 2 3])))\n" (main-of "(f (fn [a b] (- (* a 5) b)))"))
   "parameter-of-one-function" (str "(defn- f [N :i64] :i64 (+ N 1))\n(defn- g [x :i64] :i64 (* x 2))\n" (main-of "(+ (f 1) (g 5))"))
   "fn-parameter" (main-of "(reduce + 0 (map (fn [N] (* N 3)) [1 2 3]))")
   "fn-parameters" (main-of "(reduce (fn [N x] (+ (* N 2) x)) 0 [1 2 3])")
   "let-value" (main-of "(let [N 3] (+ N (* 2 N)))")
   "let-again" (main-of "(let [N 3] (let [N (+ N 1)] (* N 2)))")
   "let-fn-1" (main-of "(let [N (fn [a] (+ a 10))] (N 4))")
   "let-fn-2" (main-of "(let [N (fn [a b] (+ (* a 10) b))] (N 4 5))")
   "let-fn-3" (main-of "(let [N (fn [a b c] (+ (* a 100) (+ (* b 10) c)))] (N 4 5 6))")
   "let-after" (str "(defn- N [a :i64] :i64 (+ a 1))\n" (main-of "(let [y (N 1) N (fn [a] (* a 10))] (N y))"))
   "thread" (str "(defn- f [N " f1 "] :i64 (-> 4 N (N)))\n" (main-of "(f (fn [a] (* a 10)))"))
   "thread-2" (str "(defn- f [N " f2 "] :i64 (-> 4 (N 5)))\n" (main-of "(f (fn [a b] (- (* a 10) b)))"))
   "thread-last" (str "(defn- f [N " f2 "] :i64 (->> 4 (N 5)))\n" (main-of "(f (fn [a b] (- (* a 10) b)))"))
   "clauses" (str "(defn- f ([N " f1 "] :i64 (N 4)) ([N " f1 " b :i64] :i64 (N b)))\n" (main-of "(+ (f (fn [a] (+ a 10))) (f (fn [a] (* a 10)) 5))"))
   "let-inside" (str "(defn- f [x :i64] :i64 (if (> x 1) (let [N (+ x 1)] (+ N x)) 0))\n" (main-of "(f 5)"))
   "let-pattern" (main-of "(let [[N b] [4 5]] (+ (* N 10) b))")
   "let-pattern-rest" (main-of "(let [[a & N] [4 5 6]] (+ a (vector-at N 1)))")
   "let-pattern-keys" (main-of "(let [{:keys [N]} {:N 6}] (+ N 1))")
   "loop-variable" (main-of "(loop [N 0 s 0] (if (< N 4) (recur (+ N 1) (+ s N)) (+ (* 100 N) s)))")
   "loop-second" (main-of "(loop [i 0 N 1] (if (< i 4) (recur (+ i 1) (* N 2)) N))")
   "dotimes" (main-of "(let [v (vector-alloc 4)] (dotimes [N 4] (vector-assoc! v N (* N 2))) (vector-at v 3))")
   "doseq" (main-of "(let [v (vector-alloc 4)] (doseq [N [1 2 3]] (vector-assoc! v N (* N 2))) (+ (vector-at v 3) (vector-at v 1)))")
   "function-1" (str "(defn- N [a :i64] :i64 (+ a 10))\n" (main-of "(N 4)"))
   "function-2" (str "(defn- N [a :i64 b :i64] :i64 (+ (* a 10) b))\n" (main-of "(N 4 5)"))
   "function-3" (str "(defn- N [a :i64 b :i64 c :i64] :i64 (+ (* a 100) (+ (* b 10) c)))\n" (main-of "(N 4 5 6)"))
   "function-public" (str "(defn N [a :i64] :i64 (+ a 10))\n" (main-of "(N 4)"))
   "function-below" (str (main-of "(N 4)") "\n(defn- N [a :i64] :i64 (+ a 10))")
   "function-bool" (str "(defn- N [a :i64] :bool (< a 1))\n" (main-of "(+ (if (N 4) 1 2) (if (N 0) 10 20))"))
   "function-recursive" (str "(defn- N [a :i64] :i64 (if (< a 1) 0 (+ a (N (- a 1)))))\n" (main-of "(N 4)"))
   "function-map" (str "(defn- N [a :i64] :i64 (* a 4))\n" (main-of "(reduce + 0 (map N [1 2 3]))"))
   "function-reduce" (str "(defn- N [a :i64 b :i64] :i64 (+ (* a 3) b))\n" (main-of "(reduce N 1 [1 2 3])"))
   "function-clauses" (str "(defn- N ([a :i64] :i64 (N a 2)) ([a :i64 b :i64] :i64 (* a b)))\n" (main-of "(N 4)"))
   "function-text" (str "(defn- N [a :string] :i64 (* 2 (string-length a)))\n" (main-of "(N \"abc\")"))
   "function-vector" (str "(defn- N [a :vector-i64] :i64 (vector-at a 1))\n" (main-of "(N [4 5 6])"))
   "constant" (str "(def N 7)\n" (main-of "(+ N 1)"))
   "record-field" (str "(defrecord P [N :i64 other :i64])\n(defn- f [p [:ref :t/P]] :i64 (+ (:N p) (* 10 (:other p))))\n" (main-of "(f (->P 4 5))"))
   "record-field-assoc" (str "(defrecord P [N :i64])\n(defn- f [p [:ref :t/P]] :i64 (:N (assoc p :N 9)))\n" (main-of "(f (->P 4))"))
   "map-key" (main-of "(let [m {:N 5}] (get m :N))")})

(defn answer [amu file]
  (let [r (subprocess/run (python/list [(str amu) "run" (str file)]) ** :capture_output true :encoding "utf-8" :errors "replace" :timeout 120)]
    {:code (.-returncode r) :out (.-stdout r) :err (.-stderr r)}))

(defn run-case [amu dir place word]
  (let [f (.joinpath dir (str place "-" (re/sub "\\W" (fn [m] (str "x" (python/ord (.group m 0)))) word) ".kotoba"))]
    (.write_text f (str "(ns t (:export [main]))\n" (re/sub "\\bN\\b" (fn [_] word) (get places place)) "\n") ** :encoding "utf-8")
    (assoc (answer amu f) :place place :word word)))

(defn -main [& args]
  (let [amu (.resolve (pathlib/Path (or (u/opt args "--amu") "bin/amu")))
        only (u/opt args "--only")
        words (if only (vec (.split only ",")) names)
        dir (pathlib/Path (tempfile/mkdtemp ** :prefix "amu-shadow-"))
        pool (futures/ThreadPoolExecutor 6)
        run-all (fn [cases] (vec (.map pool (fn [c] (run-case amu dir (first c) (second c))) (python/list cases))))
        own (run-all (for [p (sort (keys places))] [p own-word]))
        want (into {} (map (juxt :place identity) own))
        good (filterv #(zero? (:code %)) own)
        uses? (fn [p w] (re/search (str "(?<![^\\s()\\[\\]])" (re/escape w) "(?![^\\s()\\[\\]])") (get places p)))
        ;; a program cannot define an operator such as - at the top: E2001, with file and line
        operator? (fn [p w] (and (= w "-") (re/search "\\(defn?-? N\\b" (get places p))))
        got (run-all (for [w words {p :place} good :when (not (or (uses? p w) (operator? p w)))] [p w]))
        bad (remove #(and (zero? (:code %)) (= (:out %) (:out (get want (:place %))))) got)]
    (u/chk (seq words) "no name")
    (doseq [{:keys [place code out err]} own]
      (when-not (zero? code) (println "FAIL the place itself:" place code out (.replace err (str dir "/") ""))))
    (doseq [{:keys [place word code out err]} bad]
      (println "FAIL" word "as" place ": exit" code (.strip out) "instead of" (.strip (:out (get want place))) (first (.splitlines (str (.replace err (str dir "/") "") "\n")))))
    (println (- (count got) (count bad)) "of" (count got) "programs;" (count words) "names in up to" (count good) "places")
    (shutil/rmtree dir)
    (when (or (seq bad) (not= (count good) (count places))) (sys/exit 1))
    (println "PASS_NAME_SHADOWING")))

(when (some #(or (= % "check-name-shadowing.cljc") (str/ends-with? % "/check-name-shadowing.cljc")) sys/argv)
  (apply -main *command-line-args*))
