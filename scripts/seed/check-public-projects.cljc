;; The public `amu` command on programs made of several files: check, compile and run with --source-path and
;; --source-lock (KOTOBA-1081). One case table for macOS arm64 and Linux x86_64. Where the two systems still
;; answer differently, the case names both answers, so a change on either side fails here.
;; Hosted tooling: it writes the fixtures and compares what the native command answers; Amu does every check.
;; Run: basilisp run -p scripts/seed scripts/seed/check-public-projects.cljc -- --amu FILE --output NEW_DIR
(ns check-public-projects
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import os pathlib platform shutil signal subprocess sys time))

(def lib "(ns my.util (:export [f]))\n(defn f [n :i64] :i64 (+ n 1))\n")
(defn app [ns-name extra body]
  (str "(ns " ns-name " (:require [my.util :as u]) (:export [main])" extra ")\n(defn main [] :i64\n  " body ")\n"))
(def args-body "(+ (u/f 0) (string-length (typed-cap-call :cli/args :string :string \"\")))")
(def fs-body "(+ (u/f 0) (string-length (typed-cap-call :fs/app-data :string :string \"x\")))")
(def sources
  {"lib/my/util.kotoba" lib
   "two/my/util.kotoba" lib
   "sum.kotoba" (app "sum" "" "(u/f 41)")
   "args.kotoba" (app "args" "" args-body)
   "declared.kotoba" (app "declared" " (:capabilities #{:cli/args})" args-body)
   "fs.kotoba" (app "fs" "" fs-body)
   "x" "hello"
   "bad.kotoba" (app "bad" "" "(u/nope 1)")
   "missing.kotoba" (str/replace (app "missing" "" "(u/f 1)") "my.util" "my.gone")
   "main-arg.kotoba" (str/replace (app "main-arg" "" "(u/f x)") "(defn main []" "(defn main [x :i64]")
   "main-string.kotoba" (str/replace (app "main-string" "" "(if (= (u/f 0) 1) \"a\" \"b\")") "[] :i64" "[] :string")
   "main-none.kotoba" (str/replace (app "main-none" "" "(u/f 1)") "main" "other")
   ;; a plain file with the name of a folder: the module cannot be below it
   "plain/my" "x"
   "pipe/my/note" "x"
   "spin.kotoba" (app "spin" "" "(loop [i (u/f 0)] (if (< i 0) i (recur (+ i 1))))")
   "one.kotoba" "(ns one (:export [main]))\n(defn main [] :i64 7)\n"
   "src/one.kotoba" "(ns one (:export [main]))\n(defn main [] :i64 8)\n"
   ;; a stop, a missing permission and a line of output inside a library
   "lib/my/stops.kotoba" (str "(ns my.stops (:export [at half ask say]))\n(defn at [n :i64] :i64 (vector-at [1 2 3] n))\n(defn half [n :i64] :i64 (quot 8 n))\n"
                              "(defn ask [n :i64] :i64 (+ n (perform :clock/now 0)))\n(defn say [n :i64] :i64 (println \"library\" n))\n")
   "stop-at.kotoba" (str/replace (app "stop-at" "" "(u/at 7)") "my.util" "my.stops")
   "stop-half.kotoba" (str/replace (app "stop-half" "" "(u/half (u/at 0))") "my.util" "my.stops")
   "stop-zero.kotoba" (str/replace (app "stop-zero" "" "(u/half (- (u/at 0) 1))") "my.util" "my.stops")
   "stop-ask.kotoba" (str/replace (app "stop-ask" "" "(u/ask 7)") "my.util" "my.stops")
   "say.kotoba" (str/replace (app "say" "" "(u/say 7)") "my.util" "my.stops")
   ;; ways to write the ns form
   "ns-comment.kotoba" (str ";; (ns old (:require [my.gone :as g]) (:export [main]))\n" (app "ns-comment" "" "(u/f 41)"))
   "ns-docstring.kotoba" "(ns ns-docstring\n  \"Uses (:require [my.gone :as g]) and (ns x.\"\n  (:require [my.util :as u])\n  (:export [main]))\n(defn main [] :i64 (u/f 41))\n"
   "ns-two.kotoba" "(ns ns-two\n  (:require [my.stops :as s])\n  (:export [main])\n  (:require [my.util :as u]))\n(defn main [] :i64 (+ (s/at 0) (u/f 40)))\n"
   "ns-break.kotoba" (str/replace (app "ns-break" "" "(u/f 41)") "(ns " "(ns\n  ")
   "ns-tab.kotoba" (str/replace (app "ns-tab" "" "(u/f 41)") "(ns " "(ns\t")
   "ns-spaces.kotoba" "\n( ns ; the name\n ns-spaces, ( :require\n [ my.util\n :as u ] ) ( :export [main] ) )\n(defn main [] :i64 (u/f 41))\n"
   "ns-conditional.kotoba" "(ns ns-conditional (:require #?(:clj [my.gone :as u] :kotoba [my.util :as u])) (:export [main]))\n(defn main [] :i64 (u/f 41))\n"
   "ns-metadata.kotoba" "(ns ^{:doc \"an example\"} ns-metadata (:require [my.util :as u]) (:export [main]))\n(defn main [] :i64 (u/f 41))\n"
   "ns-none.kotoba" ";; (ns none (:export [main]))\n(defn main [] :i64 42)\n"
   "no-main.kotoba" (str/replace (app "no-main" "" "(u/f 1)") "defn main" "defn other")
   "no-main-one.kotoba" "(ns no-main-one (:export [main]))\n(defn other [] :i64 7)\n"
   "no-other.kotoba" (str/replace (app "no-other" "" "(u/f 1)") "[main]" "[main gone]")
   ;; a name of the language (KOTOBA-1076) that a library defines, or that is the short name of a library
   "lib/my/own.kotoba" "(ns my.own (:export [min println even? inc first]))\n(defn min [a :i64 b :i64] :i64 (+ (* 10 a) b))\n(defn println [a :i64] :i64 (* 3 a))\n(defn even? [a :i64] :i64 (+ a 5))\n(defn inc [a :i64] :i64 (* a 100))\n(defn first [a :i64] :i64 (- a 1))\n"
   "own-refer.kotoba" "(ns own-refer (:require [my.own :refer [min println even? inc first]]) (:export [main]))\n(defn main [] :i64\n  (+ (min 1 2) (+ (println 5) (+ (even? 6) (+ (inc 7) (first 9))))))\n"
   "own-alias.kotoba" "(ns own-alias (:require [my.own :as min]) (:export [main]))\n(defn main [] :i64\n  (+ (min/min 1 2) (+ (min/println 5) (min 9 4 3))))\n"})

;; big/: a program of 256 files (the entry, 15 files it names, 240 files they name) and a library of exactly 1 MiB
(def big
  (let [sum (fn [names] (reduce (fn [e n] (str "(+ (" n "/f 1) " e ")")) "0" names))
        module (fn [name names body] (str "(ns " name (if (seq names) (str " (:require " (str/join " " (map (fn [n] (str "[" n " :as " n "]")) names)) ")") "") " (:export [" (if (= name "many") "main" "f") "]))\n" body "\n"))
        leaves (fn [i] (mapv (fn [k] (str "l" (+ (* 16 i) k))) (range 16)))
        hubs (mapv (fn [i] (str "h" i)) (range 15))
        head "(ns full (:export [f]))\n(defn f [x :i64] :i64 (+ x 1))\n; "]
    (merge {"many.kotoba" (module "many" hubs (str "(defn main [] :i64 " (sum hubs) ")"))
            "full-app.kotoba" "(ns full-app (:require [full :as b]) (:export [main]))\n(defn main [] :i64 (b/f 41))\n"
            "big/full.kotoba" (str head (str/join "" (repeat (- 1048576 (count head) 1) "x")) "\n")}
           (into {} (mapcat (fn [i] (cons [(str "big/h" i ".kotoba") (module (str "h" i) (leaves i) (str "(defn f [x :i64] :i64 " (sum (leaves i)) ")"))]
                                          (map (fn [n] [(str "big/" n ".kotoba") (module n [] "(defn f [x :i64] :i64 x)")]) (leaves i))))
                            (range 15))))))

(def entry "src/x86_project/entry.kotoba")
(def P ["--source-path" "lib"])
(def L ["--source-lock" "k.ksl"])
;; the file as the user named it, on both systems
(def named-error "bad.kotoba:3:4: E6004 ")
;; amu goes on to the next folder only when the file does not exist
(defn unreadable [dir] (str dir "/my/util.kotoba cannot be read as a file (it is a link, a folder or a pipe, or you may not read it); put the file itself there or remove it"))
(def twice "EPATH module my.util is found under more than one --source-path")
(def files-stop "program stopped: it asked for :fs/app-data, which is not allowed\n")
;; [name arguments exit stdout stderr]; stdout is exact, stderr is a part of the text (nil: empty).
;; A map gives the answer per system. A sixth value is the TMPDIR of the case, a seventh the folder it starts in.
(def cases
  [["check" ["check" entry "--source-path" "src"] 0 "ok\n" nil]
   ;; three files that also use SHA-256 and BLAKE3 from the entry and from two libraries
   ["run" ["run" entry "--source-path" "src"] 0 "42\n" nil]
   ["two-roots" ["run" "sum.kotoba" "--source-path" "src" "--source-path" "lib"] 0 "42\n" nil]
   ["compile" ["compile" entry "--source-path" "src"] 0 :any nil]
   ["compile-output" (concat ["compile" "sum.kotoba"] P ["-o" "sum-out"]) 0 :any nil]
   ["existing-output" (concat ["compile" "sum.kotoba"] P ["-o" "sum-out"]) 1 "" "EOUTPUT"]
   ["arguments" (concat ["run" "args.kotoba"] P ["--" "ab" "cde"]) 0 :any nil]
   ["declared" (concat ["run" "declared.kotoba"] P ["--" "ab" "cde"]) 0 :any nil]
   ;; a program gets no files, declared or not
   ["no-files" (concat ["run" "fs.kotoba"] P) 126 "" files-stop]
   ["library-stop" (concat ["run" "stop-at.kotoba"] P) 120 "" "program stopped: position outside a vector, list or string\n"]
   ["library-no-stop" (concat ["run" "stop-half.kotoba"] P) 0 "8\n" nil]
   ["library-division" (concat ["run" "stop-zero.kotoba"] P) 120 "" "program stopped: division by zero\n"]
   ["library-permission" (concat ["run" "stop-ask.kotoba"] P) 126 "" "program stopped: it asked for :clock/now, which is not allowed\n"]
   ["library-permission-check" (concat ["check" "stop-ask.kotoba"] P) 0 "ok\n:clock/now is used in lib/my/stops.kotoba, line 4. amu run does not grant it.\n" nil]
   ["library-println" (concat ["run" "say.kotoba"] P) 0 "library 7\n0\n" nil]
   ["library-println-list" (concat ["check" "say.kotoba"] P ["--capabilities"]) 0 ":clock/now lib/my/stops.kotoba:4:30\n:io/write lib/my/stops.kotoba:5:26\n" nil]
   ["own-refer" (concat ["run" "own-refer.kotoba"] P) 0 "746\n" nil]
   ["own-alias" (concat ["run" "own-alias.kotoba"] P) 0 "30\n" nil]
   ["256-files-check" ["check" "many.kotoba" "--source-path" "big"] 0 "ok\n" nil]
   ["256-files-run" ["run" "many.kotoba" "--source-path" "big"] 0 "240\n" nil]
   ["256-files-compile" ["compile" "many.kotoba" "--source-path" "big" "-o" "many-out"] 0 :any nil]
   ["full-library-run" ["run" "full-app.kotoba" "--source-path" "big"] 0 "42\n" nil]
   ["full-library-compile" ["compile" "full-app.kotoba" "--source-path" "big" "-o" "full-out"] 0 :any nil]
   ["type-error" (concat ["check" "bad.kotoba"] P) 1 "" named-error]
   ["run-type-error" (concat ["run" "bad.kotoba"] P) 1 "" named-error]
   ["missing-module" (concat ["run" "missing.kotoba"] P) 1 "" "E6002 required module my.gone is missing"]
   ["module-twice" ["check" "sum.kotoba" "--source-path" "lib" "--source-path" "two"] 1 "" twice]
   ["no-such-root" ["check" "sum.kotoba" "--source-path" "none"] 1 "" "amu: EPATH --source-path none does not exist\n"]
   ["no-such-entry" (concat ["check" "none.kotoba"] P) 1 "" "amu: EINPUT none.kotoba does not exist\n"]
   ["lock-check" (concat ["check" "sum.kotoba"] L) 0 "ok\n" nil]
   ["lock-run" (concat ["run" "sum.kotoba"] L) 0 "42\n" nil]
   ["lock-run-arguments" (concat ["run" "sum.kotoba"] L ["--" "zz"]) 0 "42\n" nil]
   ["lock-compile" (concat ["compile" "sum.kotoba"] L ["-o" "sum-locked"]) 0 :any nil]
   ["lock-changed-file" ["run" "sum.kotoba" "--source-lock" "changed.ksl"] 1 "" {"macos" "EINPUT" "linux" "E6015"}]
   ["lock-missing" ["run" "sum.kotoba" "--source-lock" "none.ksl"] 1 "" {"macos" "EINPUT" "linux" "E6015"}]
   ["linked-root" ["check" "sum.kotoba" "--source-path" "lib-link"] 0 "ok\n" nil]
   ["linked-entry" (concat ["check" "sum-link.kotoba"] P) 1 "" "amu: EINPUT sum-link.kotoba is a link; give the file it points to\n"]
   ["linked-folder" ["run" "sum.kotoba" "--source-path" "abs-link"] 0 "42\n" nil]
   ["linked-folder-twice" ["run" "sum.kotoba" "--source-path" "abs-link" "--source-path" "two"] 1 "" twice]
   ["linked-folder-lock" ["run" "sum.kotoba" "--source-lock" "abs.ksl"] 0 "42\n" nil]
   ["relative-folder" ["run" "sum.kotoba" "--source-path" "rel-link"] 0 "42\n" nil]
   ["relative-folder-twice" ["run" "sum.kotoba" "--source-path" "rel-link" "--source-path" "two"] 1 "" twice]
   ["linked-module" ["check" "sum.kotoba" "--source-path" "file-link"] 1 "" (unreadable "file-link")]
   ["linked-module-first" ["run" "sum.kotoba" "--source-path" "file-link" "--source-path" "two"] 1 "" (unreadable "file-link")]
   ["linked-module-last" ["run" "sum.kotoba" "--source-path" "two" "--source-path" "file-link"] 1 "" (unreadable "file-link")]
   ["folder-module" ["run" "sum.kotoba" "--source-path" "folder" "--source-path" "two"] 1 "" (unreadable "folder")]
   ["pipe-module" ["run" "sum.kotoba" "--source-path" "pipe" "--source-path" "two"] 1 "" (unreadable "pipe")]
   ["below-a-file" ["run" "sum.kotoba" "--source-path" "plain" "--source-path" "lib"] 0 "42\n" nil]
   ["folder-entry" (concat ["run" "folder.kotoba"] P) 1 "" "EINPUT"]
   ["folder-one-file" ["run" "folder.kotoba"] 1 "" "EINPUT"]
   ["sixteen-roots" (concat ["check" "sum.kotoba"] P (apply concat (repeat 15 ["--source-path" "tmp"]))) 0 "ok\n" nil]
   ["seventeen-roots" (concat ["check" "sum.kotoba"] P (apply concat (repeat 16 ["--source-path" "none"]))) 2 "" "(up to 16)"]
   ["line-break" ["check" "sum.kotoba" "--source-path" "line\nbreak"] 1 "" "amu: EPATH a path of this program has a line break"]
   ;; .. and . in every path, also behind a link to a folder; the seventh value is the folder amu is started in
   ["up-run" ["run" "../sum.kotoba" "--source-path" "../lib"] 0 "42\n" nil nil "src"]
   ["up-check" ["check" ".././sum.kotoba" "--source-path" "../src/../lib/."] 0 "ok\n" nil nil "src"]
   ["up-compile" ["compile" "../sum.kotoba" "--source-path" "../lib" "-o" "../src/../up-out"] 0 :any nil nil "src"]
   ["up-wasm" ["compile" "../sum.kotoba" "--source-path" "../lib" "--target" "wasm32-wasi" "-o" "../up-out.wasm"] 0 :any nil nil "src"]
   ["up-one-file" ["run" "../one.kotoba"] 0 "7\n" nil nil "src"]
   ["up-one-file-compile" ["compile" "../one.kotoba" "-o" "../src/../up-one"] 0 :any nil nil "src"]
   ["up-behind-a-link" ["run" "sum.kotoba" "--source-path" "deep-link/../../lib"] 0 "42\n" nil]
   ["up-lock" ["run" "../sum.kotoba" "--source-lock" "../k.ksl"] 0 "42\n" nil nil "src"]
   ;; what is still refused names the path and the reason
   ["up-no-folder" ["run" "../sum.kotoba" "--source-path" "../none"] 1 "" "amu: EPATH --source-path ../none does not exist\n" nil "src"]
   ["file-as-folder" ["run" "sum.kotoba" "--source-path" "one.kotoba"] 1 "" "amu: EPATH --source-path one.kotoba is not a folder\n"]
   ["empty-path" ["run" "sum.kotoba" "--source-path" ""] 2 "" "amu: the value of --source-path is empty\n"]
   ["up-output-folder" ["compile" "../one.kotoba" "-o" "../none/x"] 1 "" "amu: EOUTPUT cannot create ../none/x: its folder does not exist or cannot be opened\n" nil "src"]
   ["up-output-taken" (concat ["compile" "sum.kotoba"] P ["-o" "lib/../one.kotoba"]) 1 "" "amu: EOUTPUT cannot create lib/../one.kotoba: that name is taken (existing files are preserved)\n"]
   ;; deep-link is a link to src/x86_project, so deep-link/.. is src: src/one.kotoba gives 8, one.kotoba gives 7
   ["link-run" ["run" "deep-link/../one.kotoba"] 0 "8\n" nil]
   ["link-check" ["check" "deep-link/../one.kotoba"] 0 "ok\n" nil]
   ["link-compile" ["compile" "deep-link/../one.kotoba" "-o" "deep-link/../link-one"] 0 :any nil]
   ["link-output" ["compile" "one.kotoba" "-o" "deep-link/link-two"] 0 :any nil]
   ["link-missing" ["run" "deep-link/../sum.kotoba"] 1 "" "amu: EINPUT deep-link/../sum.kotoba does not exist\n"]
   ["output-slash" ["compile" "one.kotoba" "-o" "new/"] 1 "" "amu: EOUTPUT cannot create new/: the name of a file cannot end in / or /.\n"]
   ["output-slash-dot" (concat ["compile" "sum.kotoba"] P ["-o" "new/."]) 1 "" "amu: EOUTPUT cannot create new/.: the name of a file cannot end in / or /.\n"]
   ["output-long" ["compile" "one.kotoba" "-o" (str/join "" (repeat 300 "x"))] 1 "" "x: the name is too long\n"]
   ["output-long-project" (concat ["compile" "sum.kotoba"] P ["-o" (str/join "" (repeat 300 "x"))]) 1 "" "x: the name is too long\n"]
   ["not-text" ["run" "not-text.kotoba"] 1 "" "amu: EINPUT not-text.kotoba is not Kotoba source: "]
   ["not-text-folder" (concat ["check" "not-text.kotoba"] P) 1 "" "amu: EINPUT not-text.kotoba is not Kotoba source: "]
   ["empty-file" ["check" "empty.kotoba"] 1 "" "amu: EINPUT empty.kotoba is not Kotoba source: "]
   ;; macOS keeps its work files in /private/tmp
   ["no-tmpdir" (concat ["run" "sum.kotoba"] P) {"macos" 0 "linux" 70} {"macos" "42\n" "linux" ""} {"macos" nil "linux" "none; set TMPDIR to a folder that exists"} "none"]
   ["no-tmpdir-one-file" ["run" "one.kotoba"] {"macos" 0 "linux" 70} {"macos" "7\n" "linux" ""} {"macos" nil "linux" "none; set TMPDIR to a folder that exists"} "none"]
   ["dot-paths" ["check" "./sum.kotoba" "--source-path" "./lib/"] 0 "ok\n" nil]
   ["dot-paths-lock" ["run" ".//sum.kotoba" "--source-lock" "./k.ksl"] 0 "42\n" nil]
   ["main-argument" (concat ["run" "main-arg.kotoba"] P) 1 "" "EABI 'main' must take 0 arguments (found 1)"]
   ["main-string" (concat ["run" "main-string.kotoba"] P) 1 "" "EABI 'main' must return :i64 (found :string)"]
   ["main-string-compile" (concat ["compile" "main-string.kotoba"] P ["-o" "main-string"]) 1 "" "EABI 'main' must return :i64 (found :string)"]
   ["main-missing" (concat ["run" "main-none.kotoba"] P) 1 "" "EABI no 'main' function found"]
   ["one-file" ["run" "one.kotoba"] 0 "7\n" nil]
   ["one-file-arguments" ["run" "one.kotoba" "--" "x"] 0 "7\n" nil]
   ;; --runtime-profile: programs says below what each one prints and exits with
   ["profile-program" (concat ["compile" "sum.kotoba"] P ["--runtime-profile" "amu-program" "-o" "p-program"]) 0 :any nil]
   ["profile-command" (concat ["compile" "sum.kotoba"] P ["--runtime-profile" "amu-command" "-o" "p-command"]) 0 :any nil]
   ["profile-command-lock" (concat ["compile" "sum.kotoba"] L ["--runtime-profile" "amu-command" "-o" "p-locked"]) 0 :any nil]
   ["profile-program-files" (concat ["compile" "fs.kotoba"] P ["--runtime-profile" "amu-program-fs35" "-o" "p-fs"]) 0 :any nil]
   ["profile-command-files" (concat ["compile" "fs.kotoba"] P ["--runtime-profile" "amu-command-fs35" "-o" "p-command-fs"]) 0 :any nil]
   ["profile-one-file" ["compile" "one.kotoba" "--runtime-profile" "amu-command" "-o" "p-one"] 0 :any nil]
   ["profile-metal" ["compile" "one.kotoba" "--runtime-profile" "amu-program-metal" "-o" "p-metal"] {"macos" 0 "linux" 1} :any
    {"macos" nil "linux" "amu: ETARGET this runtime profile needs macOS"}]
   ["profile-llm" ["compile" "one.kotoba" "--runtime-profile" "amu-program-llm-v1" "-o" "p-llm"] {"macos" 0 "linux" 1} :any
    {"macos" nil "linux" "amu: ETARGET this runtime profile needs macOS"}]
   ["profile-resident" ["compile" "one.kotoba" "--runtime-profile" "amu-program-resident-v1" "-o" "p-resident"] {"macos" 0 "linux" 1} :any
    {"macos" nil "linux" "amu: ETARGET this runtime profile needs macOS"}]
   ["profile-unknown" ["compile" "one.kotoba" "--runtime-profile" "amu-other" "-o" "p-other"] 2 "" "usage: amu check"]
   ["profile-no-value" ["compile" "one.kotoba" "--runtime-profile"] 2 "" "amu: --runtime-profile needs a value after it\n"]
   ;; the ns form is found by reading, not by looking for its text
   ["ns-after-comment" (concat ["run" "ns-comment.kotoba"] P) 0 "42\n" nil]
   ["ns-docstring" (concat ["run" "ns-docstring.kotoba"] P) 0 "42\n" nil]
   ["ns-two-requires" (concat ["run" "ns-two.kotoba"] P) 0 "42\n" nil]
   ["ns-line-break" (concat ["run" "ns-break.kotoba"] P) 0 "42\n" nil]
   ["ns-tab" (concat ["run" "ns-tab.kotoba"] P) 0 "42\n" nil]
   ["ns-spaces" (concat ["run" "ns-spaces.kotoba"] P) 0 "42\n" nil]
   ["ns-conditional" (concat ["run" "ns-conditional.kotoba"] P) 0 "42\n" nil]
   ["ns-metadata" (concat ["run" "ns-metadata.kotoba"] P) 0 "42\n" nil]
   ["ns-none" (concat ["run" "ns-none.kotoba"] P) 1 "" "ELOCK cannot read the entry namespace"]
   ["no-main" (concat ["run" "no-main.kotoba"] P) 1 "" "no-main.kotoba:1:50: E2005 export of undefined function 'main': the program has no main; add for example (defn main [] :i64 42)\n"]
   ["no-main-check" (concat ["check" "no-main.kotoba"] P) 1 "" "add for example (defn main [] :i64 42)\n"]
   ["no-main-compile" (concat ["compile" "no-main.kotoba"] P ["-o" "no-main"]) 1 "" "add for example (defn main [] :i64 42)\n"]
   ["no-main-wasm" (concat ["compile" "no-main.kotoba"] P ["-o" "no-main" "--target" "wasm32-wasi"]) 1 "" "no-main.kotoba:1:50: E2005 export of undefined function 'main': the program has no main; add"]
   ["no-main-one-file" ["run" "no-main-one.kotoba"] 1 "" "add for example (defn main [] :i64 42)\n"]
   ["no-other-export" (concat ["check" "no-other.kotoba"] P) 1 "" "no-other.kotoba:1:56: E2005 export of undefined function 'gone'\n"]
   ;; options in any place before --
   ["options-first" ["run" "--source-path" "lib" "sum.kotoba"] 0 "42\n" nil]
   ["options-first-arguments" ["run" "--no-cache" "--source-path" "lib" "sum.kotoba" "--" "--no-cache" "-o"] 0 "42\n" nil]
   ["options-lock-first" ["check" "--source-lock" "k.ksl" "sum.kotoba"] 0 "ok\n" nil]
   ["options-output-first" ["compile" "-o" "any-1" "sum.kotoba" "--source-path" "lib"] 0 :any nil]
   ["options-output-between" ["compile" "sum.kotoba" "-o" "any-2" "--no-cache" "--runtime-profile" "amu-command" "--source-path" "lib"] 0 :any nil]
   ["options-target-between" ["compile" "sum.kotoba" "--no-cache" "--target" "wasm32-wasi" "-o" "any-3" "--source-path" "lib"] 0 "compiled any-3\n" nil]
   ["options-list" (concat ["check" "--capabilities" "say.kotoba"] P) 0 ":clock/now lib/my/stops.kotoba:4:30\n:io/write lib/my/stops.kotoba:5:26\n" nil]
   ["options-list-no-cache" (concat ["check" "say.kotoba" "--capabilities" "--no-cache"] P) 0 ":clock/now lib/my/stops.kotoba:4:30\n:io/write lib/my/stops.kotoba:5:26\n" nil]
   ["options-list-one-file" ["check" "one.kotoba" "--no-cache" "--capabilities"] 0 "" nil]
   ["options-list-cache-stats" ["check" "one.kotoba" "--capabilities" "--cache-stats" "--no-cache"] 0 :any nil]
   ["options-one-file" ["run" "--no-cache" "one.kotoba"] 0 "7\n" nil]
   ["options-two-files" ["run" "one.kotoba" "sum.kotoba"] 2 "" "amu: write -- before the arguments of the program: amu run one.kotoba -- sum.kotoba"]
   ["options-unknown" ["run" "--no-such" "one.kotoba"] 2 "" "amu: --no-such is not an option of amu run"]
   ["options-unknown-after" ["run" "one.kotoba" "--no-such"] 2 "" "amu: --no-such is not an option of amu run"]
   ["options-no-value" ["compile" "one.kotoba" "-o"] 2 "" "amu: -o needs a value after it\n"]
   ["options-twice" ["compile" "-o" "any-4" "one.kotoba" "-o" "any-5"] 2 "" "usage: amu check"]
   ["profile-run" ["run" "one.kotoba" "--runtime-profile" "amu-command"] 2 "" "usage: amu check"]
   ["no-root-value" ["run" "one.kotoba" "--source-path"] 2 "" "amu: --source-path needs a value after it\n"]])

;; [program exit stdout stderr folder?]: a compiled program is a normal file that needs no compiler, lock or setting.
;; Only an fs35 profile can read files, and only inside the folder it is given: macOS takes it as open
;; descriptor 3 and a request names it "/", Linux takes it as KEXE_CAP_RESOURCES_35 and a request is a path of
;; the host. A program without a folder stops (without a sentence yet, ADR 0430).
(def programs
  [["entry" 0 "42\n"] ["sum-out" 0 "42\n"] ["many-out" 0 "240\n"] ["full-out" 0 "42\n"] ["up-out" 0 "42\n"] ["up-one" 0 "7\n"] ["src/link-one" 0 "8\n"] ["src/x86_project/link-two" 0 "7\n"] ["sum-locked" 0 "42\n"]
   ["p-program" 0 "42\n"] ["p-command" 42 ""] ["p-locked" 42 ""] ["p-one" 7 ""] ["any-1" 0 "42\n"] ["any-2" 42 ""]
   ["p-fs" 0 "6\n" "" true] ["p-command-fs" 6 "" "" true]
   ["p-fs" {"macos" -5 "linux" 120} "" {"macos" "" "linux" "KEXE_TRAP {:kind :signal :signal :SIGILL}\n"}]])

(defn on [system v] (if (map? v) (get v system) v))

(defn write-fixtures [d system]
  (doseq [[name text] (merge big (if (= system "macos") (assoc sources "fs.kotoba" (str/replace (get sources "fs.kotoba") "\"x\"" "\"/x\"")) sources))]
    (let [p (pathlib/Path d name)] (.mkdir (.-parent p) ** :parents true :exist_ok true) (.write_text p text)))
  (.mkdir (pathlib/Path d "src/x86_project") ** :parents true)
  (doseq [p (python/list (.glob (pathlib/Path u/root "seed/tests/x86-project") "*.kotoba"))]
    (shutil/copy2 p (pathlib/Path d "src/x86_project" (.-name p))))
  (.mkdir (pathlib/Path d "tmp"))
  (.mkdir (pathlib/Path d "file-link/my") ** :parents true)
  (os/symlink "lib" (pathlib/Path d "lib-link"))
  (os/symlink "src/x86_project" (pathlib/Path d "deep-link"))
  (.write_bytes (pathlib/Path d "not-text.kotoba") (python/bytes [255 254]))
  (.write_text (pathlib/Path d "empty.kotoba") "")
  (os/symlink "sum.kotoba" (pathlib/Path d "sum-link.kotoba"))
  (os/symlink (pathlib/Path d "lib/my/util.kotoba") (pathlib/Path d "file-link/my/util.kotoba"))
  (doseq [n ["abs-link" "rel-link"]] (.mkdir (pathlib/Path d n)))
  (os/symlink (pathlib/Path d "two/my") (pathlib/Path d "abs-link/my"))
  (os/symlink "../two/my" (pathlib/Path d "rel-link/my"))
  (doseq [n ["folder/my/util.kotoba" "folder.kotoba"]] (.mkdir (pathlib/Path d n) ** :parents true))
  (os/mkfifo (pathlib/Path d "pipe/my/util.kotoba"))
  (let [files [["my.util" (pathlib/Path d "lib/my/util.kotoba")] ["sum" (pathlib/Path d "sum.kotoba")]]
        linked [["my.util" (pathlib/Path d "abs-link/my/util.kotoba")] (second files)]
        lock (fn [files digest] (str "KSL2\nentry " (second (second files)) "\n"
                               (apply str (for [[n p] files] (str "module " n " " p "\n")))
                               (apply str (for [[_ p] files] (str "file " (digest p) " " p "\n")))))]
    (.write_text (pathlib/Path d "k.ksl") (lock files (fn [p] (u/sha256-hex (.read_bytes p)))))
    (.write_text (pathlib/Path d "abs.ksl") (lock linked (fn [p] (u/sha256-hex (.read_bytes p)))))
    (.write_text (pathlib/Path d "changed.ksl") (lock files (fn [_] (apply str (repeat 64 "0")))))))

(defn run-in [d argv env]
  (subprocess/run (python/list (map str argv)) ** :cwd d :env env :capture_output true :text true :timeout 120))

(defn run-program [d system [p exit out err folder?]]
  (let [fd (when folder? (os/open d os/O_RDONLY))
        setup (when folder? (fn [] (os/dup2 fd 3 ** :inheritable true)))
        r (try (subprocess/run (python/list [(str (pathlib/Path d p))]) ** :cwd d :capture_output true :text true :timeout 120
                               :env (if folder? (u/pydict "KEXE_CAP_RESOURCES_35" (str d)) (u/pydict))
                               :pass_fds (python/tuple (if folder? [3] [])) :preexec_fn setup)
               (catch python/FileNotFoundError _ nil)
               (finally (when fd (os/close fd))))
        got (when r [(.-returncode r) (.-stdout r) (.-stderr r)])
        ok (= got [(on system exit) out (or (on system err) "")])
        problems (if ok [] [(if got (pr-str got) "not built")])]
    (println (if ok "ok  " "FAIL") "program" p (str/join problems))
    {"name" (str "program " p (when folder? " with a folder")) "problems" problems}))

;; the files that compile wrote have the mode of a new file of the user: other users can read them, and start the programs
(defn check-modes [d]
  (let [mode (fn [f] (python/oct (bit-and 4095 (.-st_mode (os/stat (pathlib/Path d f))))))
        got (mapv mode ["sum-out" "sum-locked" "p-one" "any-3"])
        problems (when (not= got ["0o755" "0o755" "0o755" "0o644"]) [(str got)])]
    (println (if problems "FAIL" "ok  ") "modes" (str/join problems))
    {"name" "modes" "problems" (vec problems)}))

;; a file that compile writes has the mode of any other new file: 0777 (a program) or 0666 (Wasm) without the bits of umask
(defn check-umask [amu d env]
  (let [forms [["one.kotoba"] (concat ["sum.kotoba"] P) ["one.kotoba" "--runtime-profile" "amu-command"]]
        got (vec (for [m [0 2 23 63] [k form] (map-indexed vector forms) wasm (if (= k 2) [false] [false true])]
                   (let [out (str "umask-" m "-" k (when wasm ".wasm"))
                         r (subprocess/run (python/list (map str (concat [amu "compile"] form (when wasm ["--target" "wasm32-wasi"]) ["-o" out]))) ** :cwd (str d) :env env :timeout 300
                                           :stdin subprocess/DEVNULL :capture_output true :preexec_fn (fn [] (os/umask m)))
                         f (pathlib/Path d out)]
                     [out (if (= 0 (.-returncode r)) (bit-and 4095 (.-st_mode (os/stat f))) (str (.-stderr r))) (bit-and (if wasm 438 511) (- 511 m))])))
        problems (vec (map str (remove (fn [[_ a b]] (= a b)) got)))]
    (println (if (seq problems) "FAIL" "ok  ") "modes by umask" (str/join "; " problems))
    {"name" "modes by umask" "problems" problems}))

(defn check-case [amu d system env [name args exit out err tmp from]]
  (let [r (run-in (if from (pathlib/Path d from) d) (concat [amu] args) (if tmp (python/dict env ** :TMPDIR (str (pathlib/Path d tmp))) env))
        out (on system out) err (on system err)
        problems (concat (when (not= (.-returncode r) (on system exit)) [(str "exit " (.-returncode r) ", expected " (on system exit))])
                         (when (and (not= out :any) (not= (.-stdout r) out)) [(str "stdout " (pr-str (.-stdout r)))])
                         (cond (nil? err) (when (not= (.-stderr r) "") [(str "stderr " (pr-str (.-stderr r)))])
                               (not (str/includes? (.-stderr r) err)) [(str "stderr " (pr-str (.-stderr r)) ", expected " err)]))]
    (println (if (seq problems) "FAIL" "ok  ") name (str/join "; " problems))
    {"name" name "problems" (vec problems) "exit" (.-returncode r) "stdout" (.-stdout r)}))

;; Ctrl-C while amu compiles (its work folder is there) and while the program runs: nothing stays in TMPDIR.
;; Only on Linux: macOS keeps its work folder in /private/tmp (check-stop).
(defn check-interrupt [amu d env phase]
  (let [tmp (pathlib/Path d "tmp")
        p (subprocess/Popen (python/list (map str (concat [amu "run" "spin.kotoba"] P))) ** :cwd d :env env :start_new_session true
                            :stdout subprocess/DEVNULL :stderr subprocess/DEVNULL)
        used? (fn [] (pos? (count (os/listdir tmp))))
        wait (fn [want] (loop [n 0] (cond (= (used?) want) true (or (> n 20000) (.poll p)) false :else (do (time/sleep 0.001) (recur (inc n))))))
        reached (and (wait true) (or (= phase "compile") (wait false)))
        _ (time/sleep 0.02)
        running (nil? (.poll p))
        _ (when running (os/killpg (.-pid p) signal/SIGINT))
        code (.wait p ** :timeout 60)
        left (vec (os/listdir tmp))
        problems (concat (when-not (and reached running) ["the program was not running"]) (when (= code 0) ["exit 0"]) (when (seq left) [(str "left " left)]))]
    (println (if (seq problems) "FAIL" "ok  ") "interrupt" phase (str/join "; " problems))
    {"name" (str "interrupt " phase) "problems" (vec problems)}))

;; macOS: a signal that reaches amu alone goes on to the program or to the compiler it has started. amu ends after it, with
;; 128 + the signal and without a word, and its private folder is gone.
(defn check-stop [amu d env phase sig]
  (let [text (fn [& args] (str/trim (.-stdout (subprocess/run (python/list args) ** :capture_output true :text true))))
        p (subprocess/Popen (python/list (map str (concat [amu "run" "spin.kotoba" "--no-cache" "--time-limit" "60"] P))) ** :cwd d :env env :start_new_session true
                            :stdout subprocess/PIPE :stderr subprocess/PIPE)
        child (fn [] (first (str/split-lines (text "/usr/bin/pgrep" "-P" (str (.-pid p))))))
        program? (fn [c] (str/starts-with? (text "/bin/ps" "-o" "args=" "-p" c) "amu-program"))
        place (fn [c] (first (keep (fn [l] (when (str/starts-with? l "n") (subs l 1))) (str/split-lines (text "/usr/sbin/lsof" "-a" "-p" c "-d" "cwd" "-Fn")))))
        ;; a step of the compilation can end before its folder is read: then the next one is taken
        [c folder] (loop [n 0]
                     (let [c (child) f (when (and (seq c) (or (= phase "compile") (program? c))) (place c))]
                       (cond (and f (str/starts-with? f "/private/tmp/amu-")) [c f] (or (> n 1000) (.poll p)) [nil nil] :else (do (time/sleep 0.01) (recur (inc n))))))
        _ (when (nil? (.poll p)) (os/kill (.-pid p) sig))
        [out err] (vec (.communicate p ** :timeout 60))
        problems (concat (when-not folder ["not running"])
                         (when (not= [(+ 128 sig) "" ""] [(.-returncode p) (.decode out) (.decode err)]) [(str [(.-returncode p) (.decode out) (.decode err)])])
                         (when (and c (seq (text "/bin/ps" "-o" "pid=" "-p" c))) ["the program goes on"])
                         (when (and folder (.exists (pathlib/Path folder))) [(str "left " folder)]))
        name (str "stop " phase " " sig)]
    (println (if (seq problems) "FAIL" "ok  ") name (str/join "; " problems))
    {"name" name "problems" (vec problems)}))

;; amu is killed (SIGKILL reaches amu alone) while the program runs: the program ends too, because nobody keeps its time limit.
(defn check-killed [amu d env]
  (let [tmp (pathlib/Path d "tmp")
        p (subprocess/Popen (python/list (map str (concat [amu "run" "spin.kotoba"] P))) ** :cwd d :env env :start_new_session true
                            :stdout subprocess/DEVNULL :stderr subprocess/DEVNULL)
        used? (fn [] (pos? (count (os/listdir tmp))))
        wait (fn [n0 done?] (loop [n 0] (cond (done?) true (> n n0) false :else (do (time/sleep 0.001) (recur (inc n))))))
        reached (and (wait 20000 used?) (wait 20000 (fn [] (not (used?)))))
        _ (time/sleep 0.02)
        running (nil? (.poll p))
        _ (when running (os/kill (.-pid p) signal/SIGKILL))
        _ (.wait p ** :timeout 60)
        gone (wait 2000 (fn [] (try (do (os/killpg (.-pid p) 0) false) (catch python/ProcessLookupError _ true))))
        _ (when-not gone (os/killpg (.-pid p) signal/SIGKILL))
        problems (concat (when-not (and reached running) ["the program was not running"]) (when-not gone ["the program still runs"]))]
    (println (if (seq problems) "FAIL" "ok  ") "killed" (str/join "; " problems))
    {"name" "killed" "problems" (vec problems)}))

;; A file that cannot be written whole (here: larger than the limit for files, 32 KiB, as on a full disk): one sentence, no file.
(defn check-cut-off [amu d env]
  (let [run (fn [cmd] (subprocess/run (python/list (concat ["/bin/sh" "-c" "trap '' XFSZ; ulimit -f 64; exec \"$@\"" "sh" (str amu)] cmd)) ** :cwd d :env env :capture_output true :timeout 60))
        rows (for [cmd [["compile" "one.kotoba" "-o" "cut"] (concat ["compile" "sum.kotoba"] P ["-o" "cut"]) ["run" "one.kotoba"]]]
               (let [r (run cmd)] [(.-returncode r) (.decode (.-stdout r)) (.decode (.-stderr r)) (.exists (pathlib/Path d "cut"))]))
        want [1 "" "amu: EOUTPUT cannot write the whole file; the disk may be full\n" false]
        problems (vec (for [r rows :when (not= r want)] (pr-str r)))]
    (println (if (seq problems) "FAIL" "ok  ") "cut-off" (str/join "; " problems))
    {"name" "cut-off" "problems" problems}))

(defn -main [& args]
  (let [amu (.resolve (pathlib/Path (or (u/opt args "--amu") (sys/exit "--amu is required"))))
        d (.resolve (pathlib/Path (or (u/opt args "--output") (sys/exit "--output is required"))))
        system (get {["Darwin" "arm64"] "macos" ["Linux" "x86_64"] "linux"} [(platform/system) (platform/machine)])
        _ (when-not system (sys/exit "macOS arm64 or Linux x86_64 is required"))
        _ (.mkdir d ** :parents true :mode 0700 :exist_ok false)
        _ (os/umask 18)
        _ (write-fixtures d system)
        env (u/pydict "PATH" "/nonexistent" "HOME" (str d) "TMPDIR" (str (pathlib/Path d "tmp")))
        results (mapv (partial check-case amu d system env) cases)
        interrupts (if (= system "linux") (conj (mapv (partial check-interrupt amu d env) ["compile" "run"]) (check-killed amu d env) (check-cut-off amu d env)) (vec (for [phase ["compile" "run"] sig [15 2 1]] (check-stop amu d env phase sig))))
        programs (into (conj interrupts (check-modes d) (check-umask amu d env)) (mapv (partial run-program d system) programs))
        left (python/sorted (map str (os/listdir (pathlib/Path d "tmp"))))
        failed (filterv #(seq (get % "problems")) (concat results programs))]
    (.write_text (pathlib/Path d "public-projects.json")
                 (u/json-dump (u/to-py {"schema" "amu.public-projects.v1" "system" system "amu" (str (u/sha256-hex (.read_bytes amu)))
                                        "results" (concat results programs)})))
    (when (or (seq failed) (seq left))
      (sys/exit (str "FAIL " (count failed) " of " (+ (count results) (count programs)) " cases; left in the temporary folder: " (vec left))))
    (println "PASS_PUBLIC_PROJECTS" system (+ (count results) (count programs)) "cases")))

(when (some #(or (= % "check-public-projects.cljc") (str/ends-with? % "/check-public-projects.cljc")) sys/argv)
  (apply -main *command-line-args*))
