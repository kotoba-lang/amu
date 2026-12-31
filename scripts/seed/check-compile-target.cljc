;; `amu compile ENTRY ... --target T` on macOS arm64 and Linux x86_64 (KOTOBA-1089). One case table for both systems:
;; - the target of this system gives the same bytes as no --target, in every way to write the command
;; - x86_64-linux and wasm32-wasi: the bytes are written to DIR/programs; --same-as DIR compares them with the other system's
;; - what cannot be compiled is refused in one sentence, and nothing is written
;; - the option may stand before the file name and may be written --target=T; the cache options and --source-lock go with it
;; - with --engine NAME=COMMAND (repeatable) every Wasm program is run by COMMAND FILE.wasm ARG... --repeat times and must
;;   answer as the native program does. On Linux x86_64 the native programs run too.
;; Run: basilisp run -p scripts/seed scripts/seed/check-compile-target.cljc -- --amu FILE --output NEW_DIR
;;        [--same-as DIR] [--engine NAME=COMMAND]... [--repeat N]
(ns check-compile-target
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import [concurrent.futures :as futures] os pathlib platform shlex shutil sys))

(def say "(defn- say [s :string] :i64 (string-length (typed-cap-call :io/write :string :string (string-concat s \"\\n\"))))\n")
(defn- one [text] (str "(ns p (:export [main]))\n" say text "\n"))
(def P ["--source-path" "."])
;; [name files form arguments [exit stdout stderr]]
(def programs
  [["hello" {"p.kotoba" (one "(defn main [] :i64 (let [w (say \"hello\")] 42))")} [] [] [0 "hello\n42\n" ""]]
   ;; many short writes and a deep loop
   ["loop" {"p.kotoba" (one (str "(defn- dec-text [n :i64] :string (if (< n 10) (string-substring \"0123456789\" n (+ n 1)) (string-concat (dec-text (quot n 10)) (dec-text (rem n 10)))))\n"
                                 "(defn main [] :i64 (loop [i 0 t 0] (if (= i 2000) t (let [w (if (= 0 (rem i 4)) (say (dec-text i)) 0)] (recur (+ i 1) (+ t i))))))"))}
    [] [] [0 (str (apply str (map (fn [i] (str (* 4 i) "\n")) (range 500))) "1999000\n") ""]]
   ["strings" {"p.kotoba" (one (str "(defn main [] :i64 (let [s \"k\u00f6toba \u8a00\u8449 \\u2603\" a (say s) b (say (string-substring s 0 3)) c (say (if (string=? (string-concat \"a\" \"b\") \"ab\") \"same\" \"other\"))\n"
                                    "  d (say (loop [i 0 t \"\"] (if (= i 300) t (recur (+ i 1) (string-concat t \"\u8449\")))))] (+ (* 1000 (string-index-of s \"\u8449\")) (string-length s))))"))}
    [] [] [0 (str "k\u00f6toba \u8a00\u8449 \u2603\nk\u00f6\nsame\n" (apply str (repeat 300 "\u8449")) "\n11018\n") ""]]
   ["vectors" {"p.kotoba" (one (str "(defn- twice [x :i64] :i64 (* x 2))\n"
                                    "(defn main [] :i64 (let [v (map (fn [x] (twice x)) [1 2 3 4]) w (filter (fn [x] (> x 2)) v) big (loop [i 0 a (vector-alloc 1000)] (if (= i 1000) a (recur (+ i 1) (vector-assoc! a i (* i i)))))]\n"
                                    "  (+ (* 1000000 (reduce + 0 w)) (vector-at big 999))))"))}
    [] [] [0 "18998001\n" ""]]
   ["arguments" {"p.kotoba" (one (str "(defn main [] :i64 (let [a (say (typed-cap-call :cli/args :string :string \"\")) b (say (typed-cap-call :cli/args :string :string \"1\"))\n"
                                      "  e (typed-cap-call :io/write-error :string :string \"to stderr\\n\")] -7))"))}
    [] ["one" "zw\u00f6lf"] [0 "2\nzw\u00f6lf\n-7\n" "to stderr\n"]]
   ["project" {"p.kotoba" (str "(ns p (:require [lib.math :as m :refer [twice]] [lib.text :as t]) (:export [main]))\n" say
                               "(defn main [] :i64 (let [a (say (t/greet \"w\u00f6rld\")) b (say (t/kw :alpha/beta)) c (say (t/kw :gamma))]\n"
                               "  (+ (m/apply-twice (fn [v] (+ v 3)) 10) (+ (m/apply-twice (fn [v] (twice v)) 3) (m/last-square 5)))))\n")
               "lib/math.kotoba" (str "(ns lib.math (:export [twice apply-twice last-square]))\n(defn twice [x :i64] :i64 (* 2 x))\n"
                                      "(defn apply-twice [f [:fn [[:i64] :i64]] x :i64] :i64 (f (f x)))\n"
                                      "(defn last-square [n :i64] :i64 (reduce (fn [a b] (if (> a b) a b)) 0 (map (fn [x] (* x n)) [1 2 3 4 5])))\n")
               "lib/text.kotoba" (str "(ns lib.text (:require [lib.math :as m]) (:export [greet kw]))\n(defn greet [s :string] :string (if (= (m/twice 2) 4) (string-concat \"hello, \" s) \"\"))\n"
                                      "(defn kw [k :keyword] :string (document-edn-print (document-keyword k)))\n")}
    P [] [0 "hello, w\u00f6rld\n:alpha/beta\n:gamma\n53\n" ""]]])

(def native "x86_64-linux")
(def wasm "wasm32-wasi")
(def no-main "amu: EABI no 'main' function found (add (defn main [] :i64 42))\n")
(def no-require "amu: EABI single-file compile/run does not support :require (use --source-path or --source-lock)\n")
(defn exists [o] (str "amu: EOUTPUT cannot create " o ": that name is taken (existing files are preserved)\n"))
(defn no-folder [o] (str "amu: EOUTPUT cannot create " o ": its folder does not exist or cannot be opened\n"))
(def fs-line "(defn main [] :i64 (string-length (typed-cap-call :fs/app-data :string :string \"x\")))")
(def net-line "(defn go [] :i64 (string-length (typed-cap-call :net/dial :string :string \"x\")))")

(defn- pmap* [f xs]
  (let [pool (futures/ThreadPoolExecutor ** :max_workers (min 4 (or (os/cpu-count) 2)))]
    (try (vec (.map pool f (python/list xs))) (finally (.shutdown pool)))))

(defn main [amu output same-as engines repeats]
  (.mkdir output ** :parents true :exist_ok false)
  (let [mac? (= "Darwin" (platform/system))
        host (if mac? "aarch64-macos" native)
        env (python/dict {"PATH" "/nonexistent" "LANG" "C" "HOME" (str output)})
        run (fn [args dir env] (let [r (u/run-process args env 120 :cwd (str dir))]
                                 [(.-returncode r) (.decode (.-stdout r) ** :errors "replace") (.decode (.-stderr r) ** :errors "replace")]))
        amu-in (fn [dir & args] (run (cons amu args) dir env))
        kept (.joinpath output "programs")
        folder (fn [name files]
                 (let [d (.joinpath output name)]
                   (doseq [[f text] files] (.mkdir (.-parent (.joinpath d f)) ** :parents true :exist_ok true) (.write_text (.joinpath d f) text ** :encoding "utf-8"))
                   d))
        want (fn [name got expected] (u/chk (= got expected) (str name "\n  got      " (pr-str got) "\n  expected " (pr-str expected))))
        bytes-of (fn [d f] (.read_bytes (.joinpath d f)))]
    (.mkdir kept)
    ;; every program for both targets, in the usual ways to write the command
    (pmap* (fn [[name files form args answer]]
             (let [d (folder name files)
                   c (fn [& more] (apply amu-in d (concat ["compile" "p.kotoba"] form more)))
                   ok (fn [f & more] (want (str name " " (pr-str more)) (update (apply c more) 1 (fn [s] (.replace s (str d "/") ""))) [0 (str "compiled " f "\n") ""]))]
               (ok "plain" "-o" "plain")
               (ok "p" "--target" host)
               (u/chk (= (bytes-of d "plain") (bytes-of d "p")) (str name ": --target " host " changes the program"))
               (.unlink (.joinpath d "p"))
               (ok "p" "--target" native)
               (ok "p.wasm" "--target" wasm)
               (ok "a" "--target" native "-o" "a")
               (ok "b" "--output" "b" "--target" native)
               (ok "a.wasm" "--target" wasm "--output" "a.wasm")
               (ok "b.wasm" "-o" "b.wasm" "--target" wasm)
               (doseq [f ["a" "b"] [end first-one] [["" "p"] [".wasm" "p.wasm"]]]
                 (u/chk (= (bytes-of d (str f end)) (bytes-of d first-one)) (str name ": the same command gave other bytes")))
               (u/chk (= (python/bytes [0 97 115 109]) (python/bytes (take 4 (bytes-of d "p.wasm")))) (str name ": not a Wasm file"))
               (want (str name " again") (c "--target" wasm) [1 "" (exists "p.wasm")])
               (u/chk (os/access (.joinpath d "p") os/X_OK) (str name ": the native program cannot be started"))
               (shutil/copy (.joinpath d "p") (.joinpath kept (str name ".elf")))
               (shutil/copy (.joinpath d "p.wasm") (.joinpath kept (str name ".wasm")))
               (when (not mac?) (want (str name " native") (run (cons (.joinpath d "p") args) d env) answer))
               (doseq [[engine command] engines _ (range repeats)]
                 (want (str name " " engine) (run (concat command [(.joinpath d "p.wasm")] args) d (python/dict os/environ)) answer))))
           programs)
    (println "programs" (count programs) "targets" 2 "engines" (vec (map first engines)))
    (when same-as
      (let [names (sort (map #(.-name %) (python/list (.iterdir kept))))]
        (u/chk (= names (sort (map #(.-name %) (python/list (.iterdir same-as))))) "the two systems wrote other programs")
        (doseq [n names] (u/chk (= (bytes-of kept n) (bytes-of same-as n)) (str n " differs between macOS and Linux")))
        (println "same bytes as the other system" (count names))))
    ;; other ways to write the same command give the same bytes
    (let [d (.joinpath output "project")
          files (map (fn [[m f]] [m (.joinpath d f)]) [["lib.math" "lib/math.kotoba"] ["lib.text" "lib/text.kotoba"] ["p" "p.kotoba"]])
          words (fn [f args] (want (pr-str args) (update (apply amu-in d "compile" args) 1 (fn [s] (.replace s (str d "/") ""))) [0 (str "compiled " f "\n") ""]))]
      (.write_text (.joinpath d "p.ksl")
                   (str "KSL2\nentry " (second (last files)) "\n" (apply str (for [[m f] files] (str "module " m " " f "\n")))
                        (apply str (for [[_ f] files] (str "file " (u/sha256-hex (.read_bytes f)) " " f "\n")))))
      (pmap* (fn [[n t first-one]]
               (doseq [[i args] (map-indexed vector [["p.kotoba" "--source-lock" "p.ksl" "--target" t "-o" :f]
                                                     ["p.kotoba" "--target" t "--source-lock" "p.ksl" "-o" :f]
                                                     ["--target" t "p.kotoba" "--source-lock" "p.ksl" "--output" :f]
                                                     ["--target" t "p.kotoba" "--source-path" "." "-o" :f]
                                                     [(str "--target=" t) "p.kotoba" "--source-path" "." "-o" :f]
                                                     ["p.kotoba" "--source-path" "." (str "--target=" t) "-o" :f]
                                                     ["p.kotoba" "--source-path" "." "-o" :f (str "--target=" t)]])]
                 (let [f (str n i)] (words f (map (fn [a] (if (= a :f) f a)) args))
                   (u/chk (= (bytes-of d f) (bytes-of d first-one)) (str (pr-str args) " gives other bytes")))))
             [["way-native" native "p"] ["way-wasm" wasm "p.wasm"] ["way-host" host "plain"]]))
    (let [d (.joinpath output "hello")]
      (doseq [[i more] (map-indexed vector [["--no-cache"] ["--cache-stats"] ["--cache-dir" "store"] ["--cache-dir" "store" "--cache-domain" "ci" "--no-cache"]])
              [t first-one] [[native "p"] [wasm "p.wasm"]]]
        (when (not (and mac? (= t host)))
          (let [f (str "cache-" i (.-suffix (pathlib/Path first-one)))
                r (apply amu-in d "compile" "p.kotoba" "--target" t "-o" f more)]
            (if (and (not mac?) (= more ["--cache-stats"]))
              (u/chk (and (= (nth r 0) 0) (= (nth r 2) "") (.startswith (.replace (nth r 1) (str d "/") "") (str "compiled " f " cache=")))
                     (str more t " got " (pr-str r)))
              (want (str more t) r [0 (str "compiled " f "\n") ""]))
            (u/chk (= (bytes-of d f) (bytes-of d first-one)) (str more " gives other bytes"))))))
    ;; a program that stops: what it printed before is there, and the exit code says that it stopped
    (let [d (folder "stops" {"p.kotoba" (one "(defn- f [x :i64] :i64 (quot 10 x))\n(defn main [] :i64 (let [w (say \"before\")] (f 0)))")})]
      (want "stops" (vec (take 1 (amu-in d "compile" "p.kotoba" "--target" wasm))) [0])
      (doseq [[engine command] engines]
        (let [[code out _] (run (concat command [(.joinpath d "p.wasm")]) d (python/dict os/environ))]
          (want (str "stops " engine) [code out] [120 "before\n"]))))
    ;; amu#2026: a too deep recursion ends the program in the engine; what it printed before is there. The recursion can go
    ;; through functions that are defined later, and through a function value that another module calls
    (doseq [[name files] [["deep" {"p.kotoba" (one "(defn- f [n :i64] :i64 (+ 1 (f (+ n 1))))\n(defn main [] :i64 (let [w (say \"before\")] (f 0)))")}]
                          ["deep-later" {"p.kotoba" (one "(defn main [] :i64 (let [w (say \"before\")] (f 0)))\n(defn- f [n :i64] :i64 (+ 1 (g n)))\n(defn- g [n :i64] :i64 (+ 1 (f n)))")}]
                          ["deep-value" {"p.kotoba" (str "(ns p (:require [lib :as l]) (:export [main]))\n" say "(defn- f [n :i64] :i64 (+ 1 (l/call (fn [x] (f x)) (+ n 1))))\n"
                                                         "(defn main [] :i64 (let [w (say \"before\")] (f 0)))\n")
                                         "lib.kotoba" "(ns lib (:export [call]))\n(defn call [f [:fn [[:i64] :i64]] x :i64] :i64 (+ 1 (f x)))\n"}]]]
      (let [d (folder name files)]
        (want name (update (amu-in d "compile" "p.kotoba" "--source-path" "." "--target" wasm) 1 (fn [s] (.replace s (str d "/") ""))) [0 "compiled p.wasm\n" ""])
        (doseq [[engine command] engines]
          (let [[code out err] (run (concat command [(.joinpath d "p.wasm")]) d (python/dict os/environ))]
            (u/chk (and (not= 0 code) (= out "before\n") (or (not (.startswith engine "node")) (= [120 "program stopped: recursion too deep\n"] [code err])))
                   (str name " " engine " " (pr-str code out err)))))))
    ;; amu#2025: an environment and arguments of more than a megabyte, for the program and for the compiler (Linux)
    (when (not mac?)
      (let [d (.joinpath output "arguments") many (python/dict (map (fn [i] [(str "V" i) (apply str (repeat 90 "x"))]) (range 8000)))
            args (concat ["a" "b"] (repeat 5 (apply str (repeat 100000 "y"))) (repeat 5000 "z")) answer [0 "5007\nb\n-7\n" "to stderr\n"]]
        (want "large environment" (run (cons (.joinpath d "p") args) d many) answer)
        (want "large environment, small stack" (run (cons (.joinpath d "p") args) d (python/dict (assoc (into {} (.items many)) "KEXE_STACK_BYTES" "65536"))) answer)
        (want "amu run, large environment" (run (concat [amu "run" "p.kotoba" "--"] args) d many) answer)
        (want "amu compile, large environment" (run [amu "compile" "p.kotoba" "-o" "large"] d many) [0 "compiled large\n" ""])
        (u/chk (= (bytes-of d "large") (bytes-of d "p")) "a large environment changes the program")))
    ;; what a Wasm program cannot have is refused when compiling, wherever it is; a native program is compiled as before
    (let [fs (folder "fs" {"p.kotoba" (str "(ns p (:export [main]))\n" fs-line "\n")})
          lib (folder "fs-library" {"p.kotoba" "(ns p (:require [lib :as l]) (:export [main]))\n(defn main [] :i64 (l/go))\n" "lib.kotoba" (str "(ns lib (:export [go]))\n" net-line "\n")})
          sentence (fn [cap] (str " is used here, but a Wasm program cannot have it. It can have :io/write, :cli/args and :io/write-error.\n"))]
      (want "permission" (amu-in fs "compile" "p.kotoba" "--target" wasm)
            [1 "" (str "p.kotoba:2:35: E2176 :fs/app-data" (sentence "") fs-line "\n" (apply str (repeat 34 " ")) "^\n")])
      (want "permission native" (vec (take 1 (amu-in fs "compile" "p.kotoba" "--target" native))) [0])
      (want "permission of a library" (amu-in lib "compile" "p.kotoba" "--source-path" "." "--target" wasm)
            [1 "" (str "lib.kotoba:2:33: E2176 :net/dial" (sentence "") net-line "\n" (apply str (repeat 32 " ")) "^\n")]))
    ;; one sentence for everything else that does not work, with exit 1; usage with exit 2
    (let [d (folder "refused" {"p.kotoba" (one "(defn main [] :i64 42)") "nomain.kotoba" "(ns p (:export [f]))\n(defn f [] :i64 1)\n"
                               "requires.kotoba" "(ns p (:require [lib :as l]) (:export [main]))\n(defn main [] :i64 (l/go))\n"})
          works (if mac? "amu on macOS compiles for aarch64-macos, x86_64-linux and wasm32-wasi" "amu on Linux compiles for x86_64-linux and wasm32-wasi")
          before (count (vec (python/list (.iterdir d))))]
      (doseq [t (concat ["aarch64-linux" "x86_64-macos" "wasi"] (if mac? [] ["aarch64-macos"]))]
        (want t (amu-in d "compile" "p.kotoba" "--target" t) [1 "" (str "amu: ETARGET cannot compile for " t "; " works "\n")])
        (want t (amu-in d "compile" (str "--target=" t) "p.kotoba") [1 "" (str "amu: ETARGET cannot compile for " t "; " works "\n")]))
      ;; a short name is not read as another target
      (doseq [t ["wasm" "wasm32" "wasm32-browser"]]
        (want t (amu-in d "compile" "p.kotoba" "--target" t "-o" "x") [1 "" (str "amu: ETARGET cannot compile for " t "; did you mean wasm32-wasi?\n")]))
      ;; check and run have no target
      (doseq [args [["check" "p.kotoba" "--target" wasm] ["check" (str "--target=" wasm) "p.kotoba"] ["run" "p.kotoba" "--target" native] ["run" "p.kotoba" (str "--target=" native) "--" "x"]]]
        (want (pr-str args) (apply amu-in d args) [1 "" "amu: ETARGET only compile takes --target; leave it out with check and run\n"]))
      (want "an argument of the program" (amu-in d "run" "p.kotoba" "--" "--target" wasm) [0 "42\n" ""])
      ;; no folder for the output
      (doseq [t [[] ["--target" host] ["--target" native] ["--target" wasm]] files [[] ["--source-path" "."]] o ["no/such/folder/x" "p.kotoba/x"]]
        (want (pr-str t files o) (apply amu-in d "compile" "p.kotoba" (concat files t ["-o" o])) [1 "" (no-folder o)]))
      (doseq [t [native wasm]]
        (want "no main" (amu-in d "compile" "nomain.kotoba" "--target" t) [1 "" no-main])
        (want "require" (amu-in d "compile" "requires.kotoba" "--target" t) [1 "" no-require]))
      (want "profile" (amu-in d "compile" "p.kotoba" "--runtime-profile" "amu-command" "--target" wasm)
            [1 "" "amu: ETARGET this runtime profile is for a native program; leave --runtime-profile out with --target wasm32-wasi\n"])
      (doseq [more [["--target"] ["--target="] ["--target" wasm "--target" wasm] [(str "--target=" wasm) (str "--target=" wasm)] ["--target" wasm "--no-such-flag"] ["--target" wasm "-o"]]]
        (let [[code out err] (apply amu-in d "compile" "p.kotoba" more)]
          (u/chk (and (= 2 code) (= "" out) (.startswith err (case (first more) "--target=" "amu: the value of --target is empty\n" (case (last more) ("--target" "-o") (str "amu: " (last more) " needs a value after it\n") "amu: usage: "))))
                 (str more code out err))))
      (u/chk (= before (count (vec (python/list (.iterdir d))))) "a refused compile wrote a file"))
    (println "OK compile --target on" host)))

(defn- all-opts [args flag] (vec (map second (filter #(= flag (first %)) (partition 2 1 args)))))
(when (some #(str/ends-with? % "check-compile-target.cljc") sys/argv)
  (let [args (vec *command-line-args*) same (u/opt args "--same-as")]
    (main (str (.resolve (pathlib/Path (u/opt args "--amu")))) (.resolve (pathlib/Path (u/opt args "--output"))) (when same (pathlib/Path same))
          (vec (map (fn [e] (let [[n c] (.split e "=" 1)] [n (vec (shlex/split c))])) (all-opts args "--engine")))
          (python/int (or (u/opt args "--repeat") "1")))))
