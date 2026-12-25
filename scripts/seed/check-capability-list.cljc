;; What a program may touch is shown before it runs (KOTOBA-1079).
;;
;; `amu check FILE` names every capability of the whole program that `amu run` does not grant, `--capabilities` prints the
;; whole list, `(:capabilities [..])` in the first file limits the whole program, and a program that is stopped for a
;; capability says which one. The question behind every case: can a program do something the list did not show?
;;
;; - shapes: the call is hidden behind a function value, protocol, multimethod, row function, handler, dead code ..; each
;;   shape is crossed with wrappers. The list must be exactly the call at its place, and a run that reaches it must say so.
;; - limits: check, compile and run refuse what the clause does not list, with file, line, column and caret.
;; - several files (--projects): a library, a library's library, a generic and a template of a library, the compile cache.
;; - faults that are not permission stops are not called one.
;;
;; Run: PYTHONPATH=scripts/seed basilisp run scripts/seed/check-capability-list.cljc -- --amu AMU --output NEW_DIR [--projects] [--dev]
;; --projects: the entry takes --source-path; --dev: it has compile-dev (macOS).
(ns check-capability-list
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import [concurrent.futures :as futures] os pathlib sys))

(def dial "(typed-cap-call :net/dial :string :string \"127.0.0.1:9\")")
(def call (str "(string-length " dial ")"))
(def ap1 "(defn- ap [g [:fn [[:i64] :i64]] x :i64] :i64 (g x))\n")
(def state "(defhandler h [:state :i64] (get [s] (resume s s)) (put [s v] (resume v v)))\n")

;; [name body reached? how-many-wrappers]; % is the place of the call
(def shapes
  [["direct" "(defn main [] :i64 %)" true]
   ["function-value" (str ap1 "(defn main [] :i64 (ap (fn [x] (+ x %)) 1))") true]
   ["function-value-returned" "(defn- mk [] [:fn [[:i64] :i64]] (fn [x] (+ x %)))\n(defn main [] :i64 (let [g (mk)] (g 1)))" true]
   ["function-value-unused" "(defn- mk [] [:fn [[:i64] :i64]] (fn [x] (+ x %)))\n(defn main [] :i64 1)" false]
   ["function-value-in-record" "(defrecord R [f [:fn [[:i64] :i64]]])\n(defn main [] :i64 ((:f (->R (fn [x] (+ x %)))) 1))" true]
   ["map-reduce" "(defn main [] :i64 (reduce + 0 (map (fn [x] (+ x %)) [1 2])))" true]
   ["protocol" "(defprotocol P (pm [this]))\n(defrecord A [x :i64] P (pm [this] (+ (:x this) %)))\n(defn main [] :i64 (pm (->A 1)))" true]
   ["protocol-extended" "(defprotocol P (pm [this]))\n(defrecord A [x :i64])\n(extend-type A P (pm [this] (+ (:x this) %)))\n(defn main [] :i64 (pm (->A 1)))" true]
   ["protocol-not-called" "(defprotocol P (pm [this]))\n(defrecord A [x :i64])\n(extend-type A P (pm [this] (+ (:x this) %)))\n(defn main [] :i64 1)" false]
   ["multimethod" "(defn kind [n :i64] :i64 (if (< n 2) 0 1))\n(defmulti mm kind)\n(defmethod mm 0 [n :i64] :i64 %)\n(defmethod mm :default [n :i64] :i64 n)\n(defn main [] :i64 (mm 0))" true]
   ["row-function" "(defn- r [m] (+ (:a m) %))\n(defn main [] :i64 (r {:a 1}))" true]
   ["generic" "(defn- g [x :any] :i64 %)\n(defn main [] :i64 (+ (g 1) (g \"a\")))" true]
   ["generic-not-called" "(defn- g [x :any] :i64 %)\n(defn main [] :i64 1)" false]
   ["handler-body" (str state "(defn- t [] (perform :state/put %))\n(defn main [] :i64 (handle (t) (with h 4)))") true]
   ["handler-start-value" (str state "(defn main [] :i64 (handle (perform :state/get) (with h %)))") true]
   ["stateful-not-handled" "(defn- t [] (perform :state/put %))\n(defn main [] :i64 1)" false]
   ["constant" "(def c %)\n(defn main [] :i64 c)" true 1]   ; a def takes a call, not every expression
   ["catch" "(defn main [] :i64 (try (throw 3) (catch :i64 e %)))" true]
   ["atom" "(defn main [] :i64 (let [a (atom 0)] (swap! a (fn [x] (+ x %))) @a))" true]
   ["never-called" "(defn- u [] :i64 %)\n(defn main [] :i64 1)" false]
   ["branch-not-taken" "(defn main [] :i64 (if false % 1))" false]])
(def wrappers
  ["%" "(let [q %] (+ q 1))" "(if (= 1 %) 2 3)" "(-> 1 (+ %))" "(get {:a 1} :b %)" "(cond (= 1 2) 0 :else %)"
   "(do (when (= 1 1) %) 0)" "(reduce + 0 (map (fn [z] (+ z %)) [1 2]))"])

(defn- fill [body text] (.replace body "%" text))
(defn- place
  "LINE:COL of the call in text."
  [text what]
  (let [before (subs text 0 (.index text what))]
    (str (inc (.count before "\n")) ":" (- (python/len before) (.rfind before "\n")))))

(defn- pmap* [f xs]
  (let [pool (futures/ThreadPoolExecutor ** :max_workers (min 6 (or (os/cpu-count) 2)))]
    (try (vec (.map pool f (python/list xs))) (finally (.shutdown pool)))))

(defn main [amu output projects? dev?]
  (.mkdir output ** :parents true :exist_ok false)
  (let [env (python/dict {"PATH" "/nonexistent" "LANG" "C"})
        amu-in (fn [dir & args] (let [r (u/run-process (cons amu args) env 120 :cwd (str dir))]
                                  [(.-returncode r) (.decode (.-stdout r) ** :errors "replace") (.decode (.-stderr r) ** :errors "replace")]))
        folder (fn [name files]
                 (let [d (.joinpath output name)]
                   (.mkdir d)
                   (doseq [[f text] files] (.write_text (.joinpath d f) text))
                   d))
        want (fn [name got expected] (u/chk (= got expected) (str name "\n  got      " (pr-str got) "\n  expected " (pr-str expected))))
        ungranted (fn [file line] (str "ok\n:net/dial is used in " file ", line " line ". amu run does not grant it.\n"))
        stopped (fn [name [code out err]]
                  (u/chk (and (= 126 code) (= "" out)
                              (.endswith err "program stopped: it asked for :net/dial, which is not allowed\n"))
                         (str name " " code " " (pr-str out) " " (pr-str err))))
        single (fn [clause body] (str "(ns p (:export [main])" clause ")\n" body "\n"))]

    ;; every shape, every wrapper: the list is exactly the call
    (let [n (pmap* (fn [[[name body reached? _] w wrapper]]
                     (let [text (single "" (fill body (fill wrapper call)))
                           d (folder (str name "-" w) {"p.kotoba" text})
                           at (place text dial)
                           id (str name "/" w)]
                       (want id (amu-in d "check" "p.kotoba" "--capabilities") [0 (str ":net/dial p.kotoba:" at "\n") ""])
                       (when (zero? w)
                         (want id (amu-in d "check" "p.kotoba") [0 (ungranted "p.kotoba" (first (.split at ":"))) ""])
                         (.write_text (.joinpath d "p.kotoba") (single " (:capabilities [:net/dial])" (fill body call)))
                         (want (str id " within its limit") (amu-in d "check" "p.kotoba") [0 (ungranted "p.kotoba" (first (.split at ":"))) ""])
                         (if reached?
                           (stopped id (amu-in d "run" "p.kotoba"))
                           (want id (vec (take 1 (amu-in d "run" "p.kotoba"))) [0])))
                       1))
                   (for [s shapes [w wrapper] (take (or (nth s 3 nil) 99) (map-indexed vector wrappers))] [s w wrapper]))]
      (println "shapes" (count n)))

    ;; every other capability, alone: listed under its own name (amu run gives :io/read: check-small-tools); :clock/now has a second spelling (perform)
    (let [other [":hash/sha256" ":clock/now" ":process/spawn" ":entropy/draw" ":env/read" ":fs/browse" ":fs/app-data" ":sys/cwd"
                 ":gpu/compute" ":net/listen" ":net/accept" ":net/read" ":net/write"]
          n (pmap* (fn [[i cap expr]]
                     (let [d (folder (str "name-" i) {"p.kotoba" (single "" (str "(defn main [] :i64 " expr ")"))})
                           [code out err] (amu-in d "check" "p.kotoba" "--capabilities")
                           run (amu-in d "run" "p.kotoba")]
                       (u/chk (and (= 0 code) (= "" err) (.startswith out (str cap " p.kotoba:2:")) (= 1 (.count out "\n"))) (str cap " " code out err))
                       (u/chk (and (= 126 (first run)) (.endswith (nth run 2) (str "program stopped: it asked for " cap ", which is not allowed\n"))) (str cap run))
                       1))
                   (concat (map-indexed (fn [i cap] [i cap (str "(string-length (typed-cap-call " cap " :string :string \"x\"))")]) other)
                           [["perform" ":clock/now" "(perform :clock/now 0)"]]))]
      (println "names" (count n)))

    ;; the names of KOTOBA-1076: println and print bring :io/write, at their own place, and the others bring nothing
    (let [n (pmap* (fn [[i at body]]
                     (let [d (folder (str "first-" i) {"p.kotoba" (single "" (str "(defn main [] :i64 " body ")"))
                                                       "q.kotoba" (single " (:capabilities [:cli/args])" (str "(defn main [] :i64 " body ")"))})
                           limited (amu-in d "check" "q.kotoba")]
                       (want body (amu-in d "check" "p.kotoba" "--capabilities") [0 (if at (str ":io/write p.kotoba:2:" at "\n") "") ""])
                       (if at
                         (u/chk (and (= 1 (first limited)) (str/includes? (nth limited 2) (str "q.kotoba:2:" at ": E2176 :io/write"))) (str body limited))
                         (want body limited [0 "ok\n" ""]))
                       1))
                   (map-indexed (fn [i [at body]] [i at body])
                                [[25 "(do (println 1) 0)"] [25 "(do (print 1) 0)"] [42 "(do (doseq [x [1 2]] (println x)) 0)"]
                                 [37 "(let [f (fn [x] (println x))] (f 1))"] [32 "(do (->> 3 (println \"a\")) 0)"]
                                 [nil "(let [println (fn [x] x)] (println 3))"] [nil "(count (for [x [1 2]] (inc x)))"]
                                 [nil "(count (filterv even? [1 2 3]))"] [nil "(first (sort [3 1 2]))"] [nil "(last (reverse (take 2 (range 5))))"]
                                 [nil "(string-length (string-join \",\" (string-split \"a b\" \" \")))"] [nil "(reduce max 0 (concat [1] [(min 3 2 4)]))"]]))]
      (println "first names" (count n)))

    ;; granted ones are listed too, once each and in one order; check says plain ok
    (let [body (str "(defn main [] :i64 (do (typed-cap-call :io/write-error :string :string \"e\") (typed-cap-call :io/write :string :string \"o\")\n"
                    " (typed-cap-call :io/write :string :string \"o\") 0))")
          d (folder "granted" {"p.kotoba" (single "" body)})]
      (want "granted" (amu-in d "check" "p.kotoba") [0 "ok\n" ""])
      (want "granted list" (amu-in d "check" "p.kotoba" "--capabilities") [0 ":io/write p.kotoba:2:77\n:io/write-error p.kotoba:2:24\n" ""])
      (want "nothing" (amu-in (folder "nothing" {"p.kotoba" (single "" "(defn main [] :i64 1)")}) "check" "p.kotoba" "--capabilities") [0 "" ""]))

    ;; the limit of a file: refused by check, compile and run, before anything is written or started
    (let [text (single " (:capabilities [:io/write])" (str "(defn main [] :i64 " call ")"))
          d (folder "limit" {"p.kotoba" text})
          message (str "p.kotoba:2:35: E2176 :net/dial is used here, but (:capabilities ...) at the top of this file does not list it.\n"
                       "(defn main [] :i64 " call ")\n" (apply str (repeat 34 " ")) "^\n")]
      (doseq [args [["check" "p.kotoba"] ["check" "p.kotoba" "--capabilities"] ["compile" "p.kotoba" "-o" "x"] ["run" "p.kotoba"]]]
        (want (str "limit " args) (apply amu-in d args) [1 "" message]))
      (u/chk (not (.exists (.joinpath d "x"))) "a refused compile wrote its output"))
    ;; names nobody knows, and a second clause
    (doseq [[name clause code] [["unknown" " (:capabilities [:io/write :net/dail])" "E2185 :net/dail is not a known capability."]
                                ["twice" " (:capabilities [:net/dial]) (:capabilities [])" "p.kotoba:1:"]]
            command [["check" "p.kotoba"] ["compile" "p.kotoba" "-o" "x"] ["run" "p.kotoba"]]]
      (let [d (folder (str name "-" (first command)) {"p.kotoba" (single clause (str "(defn main [] :i64 " call ")"))})
            [rc out err] (apply amu-in d command)]
        (u/chk (and (not= 0 rc) (= "" out) (str/includes? err code) (.startswith err "p.kotoba:1:")) (str name command rc out err))))
    ;; a limit written where it has no effect is refused, not ignored: metadata anywhere, look-alike keys
    (doseq [[name head] [["meta-name" "(ns ^{:kotoba/capabilities #{}} p (:export [main]))"]
                         ["meta-plain" "(ns ^{:doc \"d ; :x\" :capabilities []} p (:export [main]))"]
                         ["meta-form" "^{:kotoba/capabilities []} (ns p (:export [main]))"]
                         ["meta-beside" "(ns ^{:kotoba/capabilities #{}} p (:export [main]) (:capabilities [:net/dial]))"]
                         ["meta-clause" "(ns p (:export [main]) ^{:x ^:capabilities y} (:capabilities [:net/dial]))"]
                         ["key-typo" "(ns p {:kotoba/capabilites #{}} (:export [main]))"]
                         ["key-plain" "(ns p {:capabilities #{}} (:export [main]))"]]
            command [["check" "p.kotoba"] ["compile" "p.kotoba" "-o" "x"] ["run" "p.kotoba"]]]
      (let [[rc out err] (apply amu-in (folder (str name "-" (first command)) {"p.kotoba" (str head "\n(defn main [] :i64 " call ")\n")}) command)]
        (u/chk (and (not= 0 rc) (= "" out)) (str name command rc out err))
        (when (or (= "check" (first command)) (str/starts-with? name "meta"))
          (u/chk (and (str/includes? err "E2186 :") (str/includes? err "has no effect here")) (str name command rc out err)))))
    ;; metadata and comments that only talk about capabilities are fine
    (want "meta-text" (amu-in (folder "meta-text" {"p.kotoba" "(ns ^{:doc \"the :capabilities clause\" ; :capabilities\n :x 1} p (:export [main]))\n(defn main [] :i64 5)\n"}) "run" "p.kotoba") [0 "5\n" ""])
    ;; the clause works however the ns form is laid out, and behind any comment
    (doseq [[name head] [["comment" "; use: (ns app (:require p))\n(ns p (:export [main])"] ["newline" "(ns\n p (:export [main])"] ["tab" "(ns\tp (:export [main])"]
                         ["comma" "(ns, p (:export [main])"] ["cr" "; note\r(ns p (:export [main])"] ["crlf" "; note\r\n(ns p (:export [main])"] ["space" "( ns p (:export [main])"]]]
      (let [d (folder (str "layout-" name) {"ok.kotoba" (str head " (:capabilities [:io/write]))\n(defn main [] :i64 6)\n")
                                            "no.kotoba" (str head " (:capabilities [:io/write]))\n(defn main [] :i64 " call ")\n")})]
        (want name (amu-in d "run" "ok.kotoba") [0 "6\n" ""])
        (doseq [args [["check" "no.kotoba"] ["compile" "no.kotoba" "-o" "x"] ["run" "no.kotoba"]]]
          (let [[rc out err] (apply amu-in d args)] (u/chk (and (= 1 rc) (= "" out) (str/includes? err "E2176 :net/dial")) (str name args rc out err))))))
    ;; a clause must not change what the program means: parameter types are still inferred (they were not, since amu#1843)
    (doseq [[name body answer] [["row" "(defn- r [m] (+ (:a m) 1))\n(defn main [] :i64 (r {:a 1}))" "2\n"]
                                ["text" "(defn- r [m] (string-length m))\n(defn main [] :i64 (r \"abc\"))" "3\n"]]]
      (want (str "inferred " name)
            (amu-in (folder (str "inferred-" name) {"p.kotoba" (single " (:capabilities [])" body)}) "run" "p.kotoba") [0 answer ""]))
    ;; an ordinary fault is not a permission stop, also when the program has a capability it did not use
    (doseq [[name body] [["divide" "(quot 1 0)"] ["index" "(vector-at [1 2] 5)"]]]
      (let [[code out err] (amu-in (folder (str "fault-" name) {"p.kotoba" (single "" (str "(defn- u [] :i64 " call ")\n(defn main [] :i64 " body ")"))}) "run" "p.kotoba")]
        (u/chk (and (not= 0 code) (not (str/includes? err "asked for"))) (str name code out err))))
    (println "limits, names, inference, faults")

    ;; run and compile must not share a cache entry (compile checks ungranted caps that run stops at runtime)
    (when dev?
      (let [cdir (str (.joinpath output "run-compile-cache"))]
        (doseq [[name body] [["clock" "(defn main [] :i64 (let [x (typed-cap-call 7 :string :string \"wall\")] 0))"]
                             ["dial" (str "(defn main [] :i64 " call ")")]
                             ["plain" "(defn main [] :i64 42)"]]]
          (let [d (folder (str "rc-order-" name) {"p.kotoba" (single "" body)})
                out (.joinpath d "out")
                rm-out (fn [] (when (.exists out) (.unlink out)))
                cache ["--cache-dir" cdir]
                nc-r (amu-in d "run" "p.kotoba" "--no-cache")
                _ (rm-out)
                nc-c (amu-in d "compile" "p.kotoba" "-o" "out" "--no-cache")
                nc-ex (.exists out)
                _ (rm-out)
                r1 (apply amu-in d "run" "p.kotoba" cache)
                c1 (apply amu-in d "compile" "p.kotoba" "-o" "out" cache)
                c1-ex (.exists out)
                _ (rm-out)
                c2 (apply amu-in d "compile" "p.kotoba" "-o" "out" cache)
                c2-ex (.exists out)
                r2 (apply amu-in d "run" "p.kotoba" cache)]
            (want (str "run-then-compile run " name) r1 nc-r)
            (want (str "run-then-compile compile " name) c1 nc-c)
            (want (str "run-then-compile compile-exists " name) c1-ex nc-ex)
            (want (str "compile-then-run compile " name) c2 nc-c)
            (want (str "compile-then-run run " name) r2 nc-r)
            (want (str "compile-then-run compile-exists " name) c2-ex nc-ex)))
        (println "run-compile cache isolation")))

    (when projects?
      (let [app (fn [clause] (str "(ns app (:require [lib :as l]) (:export [main])" clause ")\n(defn main [] :i64 (l/go 1))\n"))
            lib (str "(ns lib (:require [deep :as d]) (:export [go]))\n(defn go [x :i64] :i64 (d/deep x))\n")
            deep-line (str "(defn deep [x :i64] :i64 (+ x " call "))")
            deep (str "(ns deep (:export [deep]))\n" deep-line "\n")
            sp ["--source-path" "."]
            cache (if dev? ["--cache-dir" (str (.joinpath output "cache"))] [])   ; the macOS command has a module cache
            beyond (str "deep.kotoba:2:46: E2176 :net/dial is used here, but app.kotoba does not allow it. Its (:capabilities ...) is the limit for the whole program.\n"
                        deep-line "\n" (apply str (repeat 45 " ")) "^\n")
            files (fn [clause] {"app.kotoba" (app clause) "lib.kotoba" lib "deep.kotoba" deep})
            d (folder "project" (files ""))
            am (fn [& args] (apply amu-in d (concat [(first args) "app.kotoba"] sp (rest args))))]
        (want "library of a library" (am "check" "--capabilities") [0 ":net/dial deep.kotoba:2:46\n" ""])
        (want "library of a library" (am "check") [0 (ungranted "deep.kotoba" 2) ""])
        (stopped "project run" (am "run"))
        ;; an unlimited build fills the cache; the limit still refuses, and lifting it compiles again
        ;; (on macOS amu compile refuses this capability by name, and a run fills it)
        (want "cached build" (vec (take 1 (if dev? (apply am "run" cache) (am "compile" "-o" "x1")))) [(if dev? 126 0)])
        (.write_text (.joinpath d "app.kotoba") (app " (:capabilities [:io/write])"))
        (doseq [args [["check"] ["run"] (concat ["compile" "-o" "x2"] cache) ["compile" "-o" "x2"]]]
          (want (str "project limit " args) (apply am args) [1 "" beyond]))
        (u/chk (not (.exists (.joinpath d "x2"))) "a refused project compile wrote its output")
        (.write_text (.joinpath d "app.kotoba") (app " (:capabilities [:net/dial])"))
        (want "within the limit" (am "check") [0 (ungranted "deep.kotoba" 2) ""])
        ;; a library's own clause still limits the library
        (.write_text (.joinpath d "deep.kotoba") (.replace deep "(:export [deep])" "(:export [deep]) (:capabilities [])"))
        (let [[code _ err] (am "check")]
          (u/chk (and (= 1 code) (.startswith err "deep.kotoba:2:46: E2176 :net/dial is used here, but (:capabilities ...) at the top of this file")) err))
        ;; the same through a lock file
        (let [e (folder "locked" (files ""))
              lock (fn [] (.write_text (.joinpath e "k.ksl")
                            (str "KSL2\nentry " (.joinpath e "app.kotoba") "\n"
                                 (apply str (for [m ["app" "deep" "lib"]] (str "module " m " " (.joinpath e (str m ".kotoba")) "\n")))
                                 (apply str (for [m ["app" "deep" "lib"]] (str "file " (u/sha256-hex (.read_bytes (.joinpath e (str m ".kotoba")))) " " (.joinpath e (str m ".kotoba")) "\n"))))))
              am (fn [& args] (apply amu-in e (concat [(first args) "app.kotoba" "--source-lock" "k.ksl"] (rest args))))]
          (lock)
          (want "locked list" (am "check" "--capabilities") [0 ":net/dial deep.kotoba:2:46\n" ""])
          (want "locked check" (am "check") [0 (ungranted "deep.kotoba" 2) ""])
          (stopped "locked run" (am "run"))
          (.write_text (.joinpath e "app.kotoba") (app " (:capabilities [:io/write])"))
          (lock)
          (doseq [args [["check"] ["run"] ["compile" "-o" "x2"]]] (want (str "locked limit " args) (apply am args) [1 "" beyond])))
        ;; code of a library that exists only once it is used: a generic, a row function, a template
        (doseq [[name text use] [["generic" (str "(ns lib (:export [go]))\n(defn go [x :any] :i64 " call ")\n") "(+ (l/go 1) (l/go \"a\"))"]
                                 ["template" (str "(ns lib (:export [go]) (:params [t :i64]))\n(defn go [x t] :i64 (+ x " call "))\n") "(l/go 1)"]
                                 ["not-used" (str "(ns lib (:export [go]))\n(defn- u [] :i64 " call ")\n(defn go [x :i64] :i64 x)\n") "(l/go 1)"]]]
          (let [e (folder (str "library-" name) {"app.kotoba" (str "(ns app (:require [lib :as l]) (:export [main]))\n(defn main [] :i64 " use ")\n") "lib.kotoba" text})
                [code out err] (apply amu-in e "check" "app.kotoba" (concat sp ["--capabilities"]))]
            (u/chk (and (= 0 code) (= "" err) (.startswith out ":net/dial lib.kotoba:2:") (= 1 (.count out "\n"))) (str name code out err))))
        ;; a misspelled limit is refused in the entry and in a library
        (doseq [[name entry library place] [["entry-key" "(ns app {:kotoba/capabilites #{}} (:require [lib :as l]) (:export [main]))" "(ns lib (:export [go]))" "app.kotoba:1:10: E2186 :kotoba/capabilites has"]
                                            ["library-meta" "(ns app (:require [lib :as l]) (:export [main]))" "(ns ^{:capabilities []} lib (:export [go]))" "lib.kotoba:1:7: E2186 :capabilities has"]
                                            ["unknown-key" "(ns app {:kotoba/limit #{}} (:require [lib :as l]) (:export [main]))" "(ns lib (:export [go]))" "app.kotoba:1:10: E6007 "]]
                command [["check"] ["compile" "-o" "x"] ["run"]]]
          (let [e (folder (str "key-" name "-" (first command)) {"app.kotoba" (str entry "\n(defn main [] :i64 (l/go 1))\n") "lib.kotoba" (str library "\n(defn go [x :i64] :i64 (+ x " call "))\n")})
                [rc out err] (apply amu-in e (concat [(first command) "app.kotoba" "--source-path" "."] (rest command)))]
            (u/chk (and (not= 0 rc) (= "" out) (.startswith err place)) (str name command rc out err))))
        (println "projects")))

    (when dev?
      (let [d (folder "dev" {"p.kotoba" (single " (:capabilities [])" (str "(defn main [] :i64 " call ")"))})
            [code _ err] (amu-in d "compile-dev" "p.kotoba" "-o" (str (.joinpath d "x")))]
        (u/chk (and (not= 0 code) (str/includes? err "E2176 :net/dial") (not (.exists (.joinpath d "x")))) (str "compile-dev " code err))
        (println "compile-dev")))
    (println "PASS_CAPABILITY_LIST")))

(defn -main [& args]
  (main (str (.resolve (pathlib/Path (or (u/opt args "--amu") (sys/exit "--amu is required")))))
        (.resolve (pathlib/Path (or (u/opt args "--output") (sys/exit "--output is required"))))
        (some #(= % "--projects") args) (some #(= % "--dev") args)))

(when (some #(or (= % "check-capability-list.cljc") (str/ends-with? % "/check-capability-list.cljc")) sys/argv)
  (apply -main *command-line-args*))
