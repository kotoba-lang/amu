;; Small tools (KOTOBA-1073): a program that reads standard input or a file, prints, and ends with an exit code. One table
;; for macOS (Apple silicon) and Linux x86-64: every step runs a program twice, by `amu run` and compiled, and both must
;; give the same exit code, output and sentence. Compiling and running is amu's alone; this script writes files and
;; compares text. The programs are in seed/tests/small-tools.
;; Run (repo root): basilisp run -p scripts/seed scripts/seed/check-small-tools.cljc -- [--amu bin/amu] [--only NAME]
(ns check-small-tools
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import [concurrent.futures :as futures] atexit fcntl operator os pathlib platform re resource shutil signal subprocess sys tempfile threading time))

(def sources (pathlib/Path u/root "seed/tests/small-tools"))
(def mac? (= "Darwin" (platform/system)))
(def limit (* 64 1024 1024))
(def text "a\r\n\nété\nlast")
(def words "one two\nthree\tfour  five\n\n été, 日本語 x 🙂 end\nno newline at the end")

;; ---- the folder of a step ----
(defn fixture [d]
  (let [p (fn [& names] (apply pathlib/Path d names))
        put (fn [path s] (.write_bytes path (.encode s "utf-8")))]
    (.mkdir (p "d/sub") ** :parents true)
    (.mkdir (p "other"))
    (put (p "d/a.txt") "hello\n") (.chmod (p "d/a.txt") 416) (put (p "d/sub/b") "bb") (put (p "d/sp ace") "sp")
    (put (p "out.txt") "secret") (put (p "other/x") "xx") (put (p "words.txt") words) (put (p "empty.txt") "")
    (.write_bytes (p "d/bad") #b "\xff\xfe") (.write_bytes (p "d/cut") #b "ok\xc3")
    (os/mkfifo (p "d/fifo"))
    (.touch (p "d/big")) (os/truncate (p "d/big") (inc limit))
    (.touch (p "d/full")) (os/truncate (p "d/full") limit)
    (os/symlink "../out.txt" (p "d/leak")) (os/symlink "sub" (p "d/linked")) (os/symlink "d" (p "dl")) (os/symlink "d/a.txt" (p "al"))
    (os/symlink "../new-outside" (p "d/dangling"))))

(defn need [what path] (str "program stopped: it asked to " what " " path ", which is not allowed. To allow it, add --allow-" what " " path "\n"))
;; the same for a program that was started without such an option
(defn need-first [what path] (str "program stopped: it asked to " what " " path ", which is not allowed. To allow it, start it with --allow-" what " " path " -- before its arguments\n"))
(defn need-front [what path] (str "program stopped: it asked to " what " " path ", which is not allowed. Its arguments contain an option that belongs in front of them. Write --allow-" what " " path " -- before its arguments\n"))
(defn stop [& s] (str "program stopped: " (apply str s) "\n"))
(defn linked [option path] (str " is reached through a link, and links are only followed when they are allowed by name. To allow it, add " option " " path))
(def dots " has .. after a folder name. Write the path without it")
(def too-large " is larger than 64 MiB, the most that can be read at once. Read it in pieces with read-part")
(def R ["--allow-read" "d"])
(def W ["--allow-write" "d"])

;; [name program options arguments code out err {:in text, :after {path text-or-nil}}]
(def steps
  (concat
   ;; what was not allowed: 126, the name, and the option that allows it
   [["nothing allowed" "tool" [] ["read" "d/a.txt"] 126 "" (need-first "read" "d/a.txt")]
    ["another file" "tool" R ["read" "out.txt"] 126 "" (need "read" "out.txt")]
    ["reading does not allow writing" "tool" R ["write" "d/n" "x"] 126 "" (need "write" "d/n") {:after {"d/n" nil}}]
    ["writing does not allow reading" "tool" W ["read" "d/a.txt"] 126 "" (need "read" "d/a.txt")]
    ["nothing allowed to write" "tool" [] ["write" "d/n" "x"] 126 "" (need-first "write" "d/n") {:after {"d/n" nil}}]
    ["one file allows no other" "tool" ["--allow-read" "d/a.txt"] ["read" "d/sub/b"] 126 "" (need "read" "d/sub/b")]
    ["a name that begins the same" "tool" R ["read" "dx"] 126 "" (need "read" "dx")]
    ["the folder above" "tool" R ["read" "../x"] 126 "" (stop "it asked to read ../x, which is outside what was allowed. To allow it, add --allow-read ../x")]
    ["dots" "tool" R ["read" "d/../out.txt"] 126 "" (stop "d/../out.txt" dots)]
    ["dots when writing" "tool" W ["write" "d/../out.txt" "x"] 126 "" (stop "d/../out.txt" dots) {:after {"out.txt" "secret"}}]
    ["a link that leads out" "tool" R ["read" "d/leak"] 126 "" (stop "d/leak" (linked "--allow-read" "d/leak"))]
    ["writing through a link" "tool" W ["write" "d/leak" "x"] 126 "" (stop "d/leak" (linked "--allow-write" "d/leak")) {:after {"out.txt" "secret"}}]
    ["adding through a link" "tool" W ["append" "d/leak" "x"] 126 "" (stop "d/leak" (linked "--allow-write" "d/leak")) {:after {"out.txt" "secret"}}]
    ["a link to nothing yet" "tool" W ["append" "d/dangling" "x"] 126 "" (stop "d/dangling" (linked "--allow-write" "d/dangling")) {:after {"new-outside" nil}}]
    ["a linked folder inside" "tool" R ["read" "d/linked/b"] 126 "" (stop "d/linked/b" (linked "--allow-read" "d/linked/b"))]
    ["another name of the allowed folder" "tool" R ["read" "dl/a.txt"] 126 "" (need "read" "dl/a.txt")]
    ["options after -- are arguments" "tool" [] ["read" "--allow-read" "d/a.txt"] 126 "" (need-front "read" "--allow-read")]
    ["an option behind the arguments" "tool" [] ["read" "d/a.txt" "--allow-read=d/a.txt"] 126 "" (need-front "read" "d/a.txt")]
    ["the option with =" "tool" ["--allow-read=d/a.txt"] ["read" "d/a.txt"] 0 "hello\n" ""]
    ["the options with =, more than one" "tool" ["--allow-read=d" "--allow-read" "out.txt"] ["read" "out.txt"] 0 "secret" ""]
    ["a name to be typed again" "tool" R ["read" "q'x y"] 126 "" (stop "it asked to read 'q'\\''x y', which is not allowed. To allow it, add --allow-read 'q'\\''x y'")]
    ["control characters are not printed" "tool" R ["read" "d/\u001b[31m"] 1 "" (stop "'d/?[31m' does not exist")]
    ["another capability" "network" [] [] 126 "" (stop "it asked for :net/dial, which is not allowed")]]
   ;; what is allowed
   [["a file in the folder" "tool" R ["read" "d/a.txt"] 0 "hello\n" ""]
    ["a file below it" "tool" R ["read" "d/sub/b"] 0 "bb" ""]
    ["the same file written differently" "tool" R ["read" "./d//a.txt"] 0 "hello\n" ""]
    ["one file" "tool" ["--allow-read" "d/a.txt"] ["read" "d/a.txt"] 0 "hello\n" ""]
    ["a space in the name" "tool" R ["read" "d/sp ace"] 0 "sp" ""]
    ["the person allows a link" "tool" ["--allow-read" "al"] ["read" "al"] 0 "hello\n" ""]
    ["a folder and a link in it" "tool" ["--allow-read" "d" "--allow-read" "d/leak"] ["read" "d/leak"] 0 "secret" ""]
    ["the same, the other way round" "tool" ["--allow-read" "d/leak" "--allow-read" "d"] ["read" "d/leak"] 0 "secret" ""]
    ["the person allows a linked folder" "tool" ["--allow-read" "dl"] ["read" "dl/a.txt"] 0 "hello\n" ""]
    ["this folder" "tool" ["--allow-read" "."] ["read" "out.txt"] 0 "secret" ""]
    ["two options" "tool" ["--allow-read" "other" "--allow-read" "d"] ["read" "d/a.txt"] 0 "hello\n" ""]
    ["a new file" "tool" W ["write" "d/n" "new"] 0 "0\n" "" {:after {"d/n" "new"}}]
    ["an existing file" "tool" W ["write" "d/a.txt" "changed"] 0 "0\n" "" {:after {"d/a.txt" "changed"} :mode {"d/a.txt" 416}}]
    ["at the end" "tool" W ["append" "d/a.txt" "more"] 0 "0\n" "" {:after {"d/a.txt" "hello\nmore"}}]
    ["at the end of a new file" "tool" W ["append" "d/n" "more"] 0 "0\n" "" {:after {"d/n" "more"}}]
    ["one file to write" "tool" ["--allow-write" "out.txt"] ["write" "out.txt" "x"] 0 "0\n" "" {:after {"out.txt" "x"}}]
    ["one new file to write" "tool" ["--allow-write" "new"] ["write" "new" "x"] 0 "0\n" "" {:after {"new" "x"}}]
    ["exactly the limit" "tool" R ["try-read" "d/full"] 0 (str "ok " (apply str (repeat 8 "\u0000")) "...") ""]]
   ;; what a program has written is what it reads next, however the file was allowed
   (vec (for [[name options] [["folder" ["--allow-read" "d" "--allow-write" "d"]]
                              ["file and folder" ["--allow-read" "d" "--allow-read" "d/a.txt" "--allow-write" "d"]]
                              ["file read, folder written" ["--allow-write" "." "--allow-read" "d/a.txt"]]
                              ["folder read, file written" ["--allow-write" "d/a.txt" "--allow-read" "d"]]
                              ["file" ["--allow-write" "d/a.txt" "--allow-read" "d/a.txt"]]
                              ["file below a folder below" ["--allow-write" "." "--allow-write" "d" "--allow-read" "d/a.txt"]]]]
          [(str "written and read again: " name) "tool" options ["again" "d/a.txt" "new"] 0 "hello\n0\nnewlast\n" "" {:after {"d/a.txt" "last"}}]))
   ;; what goes wrong with a file: 1, and one sentence
   [["not there" "tool" R ["read" "d/none"] 1 "" (stop "d/none does not exist")]
    ["a folder" "tool" R ["read" "d/sub"] 1 "" (stop "d/sub is a directory, not a file")]
    ["not UTF-8" "tool" R ["read" "d/bad"] 1 "" (stop "d/bad is not UTF-8 text")]
    ["a character cut off" "tool" R ["read" "d/cut"] 1 "" (stop "d/cut is not UTF-8 text")]
    ["not a regular file" "tool" R ["read" "d/fifo"] 1 "" (stop "d/fifo is not a regular file")]
    ["not a regular file to write" "tool" W ["append" "d/fifo" "x"] 1 "" (stop "d/fifo is not a regular file")]
    ["too large" "tool" R ["read" "d/big"] 1 "" (stop "d/big" too-large)]
    ["no name" "tool" R ["read" ""] 1 "" (stop "the name of the file is empty")]
    ["writing a folder" "tool" W ["write" "d/sub" "x"] 1 "" (stop "d/sub is a directory, not a file")]
    ["no folder to write to" "tool" W ["write" "d/zz/q" "x"] 1 "" (stop "the folder of d/zz/q does not exist")]]
   ;; the same as a value
   [["value" "tool" R ["try-read" "d/a.txt"] 0 "ok hello\n" ""]
    ["value: not there" "tool" R ["try-read" "d/none"] 3 "error d/none does not exist\n" ""]
    ["value: not allowed" "tool" [] ["try-read" "d/none"] 3 "error it asked to read d/none, which is not allowed. To allow it, start it with --allow-read d/none -- before its arguments\n" ""]
    ["value: written" "tool" W ["try-write" "d/n" "x"] 0 "ok 0\n" "" {:after {"d/n" "x"}}]
    ["value: not written" "tool" W ["try-write" "d/leak" "x"] 3 (str "error d/leak" (linked "--allow-write" "d/leak") "\n") "" {:after {"out.txt" "secret"}}]]
   ;; parts
   [["part" "tool" R ["part" "d/a.txt" "1" "3"] 0 "ell" ""]
    ["part after the end" "tool" R ["part" "d/a.txt" "99" "3"] 0 "" ""]
    ["part of a character" "tool" ["--allow-read" "words.txt"] ["part" "words.txt" "28" "1"] 1 "" nil]
    ["part before the start" "tool" R ["part" "d/a.txt" "-1" "3"] 1 "" (stop "read-part needs an offset of 0 or more and a count of 1 or more")]]
   ;; standard input
   [["all of it" "tool" [] ["all"] 0 text "" {:in text}]
    ["empty" "tool" [] ["all"] 0 "" ""]
    ["lines" "tool" [] ["lines"] 0 "[a]\n[]\n[été]\n[last]\n4\n" "" {:in text}]
    ["no lines" "tool" [] ["lines"] 0 "0\n" ""]
    ["one empty line" "tool" [] ["lines"] 0 "[]\n1\n" "" {:in "\n"}]
    ["pieces keep characters whole" "tool" [] ["pieces" "3"] 0 "[a\r\n]\n[\né]\n[té]\n[\nla]\n[st]\n5\n" "" {:in text}]
    ["a line, then the rest" "tool" [] ["line-then-all"] 0 "[a]\n\nété\nlast" "" {:in text}]
    ["input that is not UTF-8" "tool" [] ["all"] 1 "" (stop "the input is not UTF-8 text") {:in #b "a\xffb"}]
    ;; string-code-point-at is read in line for an ASCII byte (KOTOBA-1096): every character, and places that are none
    ["the character at place 0" "tool" [] ["points" "0"] 0 "769339 866914\n97\n" "" {:in "aé\n日本 🙂z"}]
    ["the character at place 1" "tool" [] ["points" "1"] 0 "769339 866914\n233\n" "" {:in "aé\n日本 🙂z"}]
    ["the character at place 3" "tool" [] ["points" "3"] 0 "769339 866914\n10\n" "" {:in "aé\n日本 🙂z"}]
    ["the character at place 15" "tool" [] ["points" "15"] 0 "769339 866914\n122\n" "" {:in "aé\n日本 🙂z"}]
    ["the character at place 2" "tool" [] ["points" "2"] 120 "769339 866914\n" nil {:in "aé\n日本 🙂z"}]
    ["the character at place 16" "tool" [] ["points" "16"] 120 "769339 866914\n" nil {:in "aé\n日本 🙂z"}]
    ["the character at place -1" "tool" [] ["points" "-1"] 120 "769339 866914\n" nil {:in "aé\n日本 🙂z"}]
    ["a piece of nothing" "tool" [] ["pieces" "0"] 0 "0\n" "" {:in text}]
    ["a piece of less than nothing" "tool" [] ["pieces" "-1"] 1 "" (stop "read-input needs a count of 0 or more") {:in text}]]
   ;; a command
   [["both outputs" "tool" [] ["errors"] 5 "to stdout\n" "to stderr 1\n"]
    ["code 0" "tool" [] ["exit" "0"] 0 "" ""] ["code 1" "tool" [] ["exit" "1"] 1 "" ""] ["code 124" "tool" [] ["exit" "124"] 124 "" ""]
    ["code 132" "tool" [] ["exit" "132"] 132 "" ""] ["code 141" "tool" [] ["exit" "141"] 141 "" ""] ["code 255" "tool" [] ["exit" "255"] 255 "" ""]
    ["code above 255" "tool" [] ["exit" "256"] 255 "" ""] ["code below 0" "tool" [] ["exit" "-1"] 255 "" ""]
    ["arguments" "tool" R ["args" "é x" ""] 0 "3\n[é x][]\n" ""]
    ["arguments like options" "tool" R ["args" "--allow-read" "--"] 0 "3\n[--allow-read][--]\n" ""]
    ["its own names" "own-names" [] [] 0 "8 3 5\n" ""]]
   ;; the options themselves
   [["allowing what is not there" "tool" ["--allow-read" "none"] ["exit" "0"] 2 "" (stop "--allow-read names none, which does not exist")]
    ["allowing a FIFO" "tool" ["--allow-read" "d/fifo"] ["exit" "0"] 2 "" (stop "--allow-read names d/fifo, which is neither a file nor a directory")]
    ["allowing a new file nowhere" "tool" ["--allow-write" "zz/n"] ["exit" "0"] 2 "" (stop "--allow-write names zz/n, which does not exist")]]))

;; the same count as wc for a text, by standard input and by file
(def counted {"words" words "empty" "" "one-line" "x\n" "no-end" "x" "spaces" " \t \n\n  \n" "crlf" "a b\r\nc\r\n"
              "long" (str (apply str (repeat 20000 "the quick brown fox été 日本語\n")) "end")})

(defn run [argv & {:keys [cwd in timeout] :or {in "" timeout 60}}]
  (let [r (subprocess/run (python/list (map str argv)) ** :cwd (str cwd) :input (if (string? in) (.encode in "utf-8") in)
                          :capture_output true :timeout timeout :env (python/dict {"PATH" "/nonexistent" "LANG" "C"}))]
    [(.-returncode r) (.decode (.-stdout r) "utf-8" "replace") (.decode (.-stderr r) "utf-8" "replace")]))

(defn pmap* [f xs]
  (let [pool (futures/ThreadPoolExecutor ** :max_workers (min 6 (or (os/cpu-count) 2)))]
    (try (vec (.map pool f (python/list xs))) (finally (.shutdown pool)))))

(defn same-out? [want got]
  (if (.endswith want "...") (.startswith got (subs want 0 (- (count want) 3))) (= want got)))

;; on Linux two lines for machines come before the sentence about another capability (docs/static-not-granted.md)
(defn same-err? [want got]
  (or (= want got) (and (not mac?) (str/starts-with? want "program stopped: it asked for :") (.endswith got (str "\n" want)))))

(defn run-step [amu bin work [n [name program options args code out err more]]]
  (vec (for [how (if (and mac? (= program "network")) ["run"] ["run" "compiled"])]
         (let [d (.joinpath work (str n "-" how))
               _ (.mkdir d)
               _ (fixture d)
               argv (concat (if (= how "run") [amu "run" (.joinpath sources (str program ".kotoba"))] [(.joinpath bin program)]) options ["--"] args)
               [c o e] (run argv :cwd d :in (get more :in ""))
               left (sort (map str (os/listdir (.joinpath d "d"))))
               files (every? (fn [[f want]]
                               (let [p (.joinpath d f)]
                                 (if (nil? want) (not (or (.exists p) (.is_symlink p))) (and (.exists p) (= want (.decode (.read_bytes p) "utf-8"))))))
                             (get more :after {}))
               modes (every? (fn [[f m]] (= m (bit-and 511 (.-st_mode (.stat (.joinpath d f)))))) (get more :mode {}))
               clean (not (some #(.startswith % ".") left))
               ok (and (= c code) (same-out? out o) (or (nil? err) (same-err? err e)) files modes clean)]
           (shutil/rmtree d)
           {:name (str name " (" how ")") :ok ok :got (str "exit " c " " (pr-str (subs o 0 (min 300 (count o)))) " " (pr-str e) " files " files " modes " modes " in d " (pr-str left))}))))

(defn result [name ok got] {:name name :ok (boolean ok) :got (pr-str got)})

(defn wc-counts [f]
  (vec (.split (.decode (.-stdout (subprocess/run (python/list ["/usr/bin/wc" "-l" "-w" "-c"]) ** :stdin (python/open f "rb") :capture_output true
                                                  :env (python/dict {"LC_ALL" (if mac? "en_US.UTF-8" "C.UTF-8")})))))))

(defn count-steps [amu bin work]
  (let [d (.joinpath work "wc") src (.joinpath sources "wc.kotoba")]
    (.mkdir d)
    (apply concat
      (pmap* (fn [[name s]]
               (let [f (.joinpath d (str name ".txt")) _ (.write_bytes f (.encode s "utf-8")) want (str (str/join " " (wc-counts f)) "\n")]
                 (for [[how argv in] [["run, input" [amu "run" src] s] ["compiled, input" [(.joinpath bin "wc")] s]
                                      ["run, file" [amu "run" src "--allow-read" (.-name f) "--" (.-name f)] ""]
                                      ["compiled, file" [(.joinpath bin "wc") "--allow-read" "." "--" (.-name f)] ""]]]
                   (let [r (run argv :cwd d :in in)] (result (str "wc " name " " how) (= r [0 want ""]) [r want])))))
             (vec counted)))))

;; the tools a person would use, examples/tools: [name tool arguments standard-input expected]; {F} is allowed for reading
(def example-table
  (let [csv "a,\"b \"\"x\"\"\",c\r\n1,\"2,5\",-0.5\r\n\r\n\"3\",,\"1.25\"\r\n4,x,\r\n"
        words "The cat, the DOG; the cat's Éclair éclair\n"]
    [["tally input" "tally" [] "one two\nthree\n" [0 "2 3 14\n" ""]]
     ["tally words" "tally" ["-w"] "one two\nthree" [0 "3\n" ""]]
     ["tally nothing" "tally" [] "" [0 "0 0 0\n" ""]]
     ["tally files" "tally" ["{F}/a" "{F}/none" "{F}/b"] "" [1 "1 1 2 {F}/a\n0 2 7 {F}/b\n1 3 9 total\n" "tally: {F}/none does not exist\n"]]
     ["tally lines of a file" "tally" ["-l" "{F}/a"] "" [0 "1 {F}/a\n" ""]]
     ["csvsum" "csvsum" ["a"] csv [0 "8\n" ""]]
     ["csvsum decimals" "csvsum" ["c"] csv [0 "0.75\n" ""]]
     ["csvsum negative" "csvsum" ["n"] "n\n-0.25\n-1\n" [0 "-1.25\n" ""]]
     ["csvsum large" "csvsum" ["n"] "n\n9000000000000\n9000000000000\n" [1 "" "csvsum: line 3: the sum is too large\n"]]
     ["csvsum large negative" "csvsum" ["n"] "n\n-9000000000000\n-9000000000000\n" [1 "" "csvsum: line 3: the sum is too large\n"]]
     ["csvsum sign" "csvsum" ["n"] "n\n1\n-\n" [1 "" "csvsum: line 3: \"-\" is not a number\n"]]
     ["csvsum point" "csvsum" ["n"] "n\n.5\n.\n" [1 "" "csvsum: line 3: \".\" is not a number\n"]]
     ["csvsum quoted name" "csvsum" ["b \"x\""] csv [1 "" "csvsum: line 2: \"2,5\" is not a number\n"]]
     ["csvsum no column" "csvsum" ["z"] csv [1 "" "csvsum: there is no column z\n"]]
     ["csvsum nothing" "csvsum" ["z"] "" [1 "" "csvsum: there is no column z\n"]]
     ["csvsum usage" "csvsum" [] "" [2 "" "usage: csvsum COLUMN [FILE]\n"]]
     ["csvsum file" "csvsum" ["x" "{F}/c"] "" [0 "3.5\n" ""]]
     ["top" "top" [] words [0 "3 the\n1 cat\n1 cat's\n1 dog\n1 Éclair\n1 éclair\n" ""]]
     ["top 1" "top" ["1" "{F}/b"] "" [0 "1 bcd\n" ""]]
     ["top nothing" "top" ["3"] "" [0 "" ""]]
     ["top usage" "top" ["none"] "" [2 "" "usage: top [HOW-MANY [FILE]]\n"]]]))
(defn example-steps [amu bin work]
  (let [d (.joinpath work "examples") _ (.mkdir d) there (fn [x] (str/replace x "{F}" (str d)))
        src (fn [t] (pathlib/Path u/root "examples/tools" (str t ".kotoba")))
        _ (doseq [[f text] {"a" "x\n" "b" "yz\tbcd " "c" "y,x\n1,3\n2,.5\n"}] (.write_text (.joinpath d f) text))
        built (vec (for [t ["tally" "csvsum" "top"]] (result (str "compile " t) (= 0 (first (run [amu "compile" (src t) "-o" (.joinpath bin t)] :cwd d))) t)))
        steps (for [step example-table how ["run" "compiled"]] [step how])]
    (concat built
            (pmap* (fn [[[name tool args in [code out err]] how]]
                     (let [got (run (concat (if (= how "run") [amu "run" (src tool)] [(.joinpath bin tool)]) ["--allow-read" d "--"] (map there args)) :cwd d :in (.encode in "utf-8"))]
                       (result (str name " (" how ")") (= got [code (there out) (there err)]) got)))
                   steps))))

;; what is said before a program starts, and by check and compile
(defn command-steps [amu bin work]
  (let [d (.joinpath work "commands") system (if mac? "macOS" "Linux")
        src (fn [n] (str (.joinpath sources (str n ".kotoba"))))
        file (fn [n s] (.write_text (.joinpath d n) s) n)
        _ (.mkdir d)
        slow (fn [name ok-fn argv] (let [t (time/time) r (run argv :cwd d)] (result name (ok-fn r (- (time/time) t)) r)))
        waits (fn [name argv]
                (let [p (subprocess/Popen (python/list (map str argv)) ** :cwd (str d) :stdin subprocess/PIPE :stdout subprocess/PIPE :stderr subprocess/PIPE)
                      _ (time/sleep 6.5) [o e] (.communicate p #b "late\n")]
                  (result name (and (= 0 (.-returncode p)) (= o #b "late\n")) [(.-returncode p) (str o) (str e)])))
        early (fn [name argv]
                (let [p (subprocess/Popen (python/list (map str argv)) ** :cwd (str d) :stdin subprocess/PIPE :stdout subprocess/PIPE :stderr subprocess/PIPE)
                      _ (.close (.-stdout p))
                      _ (try (do (.write (.-stdin p) (operator/mul #b "x\n" 200000)) (.close (.-stdin p))) (catch python/BrokenPipeError _ nil))
                      c (.wait p ** :timeout 60) e (.read (.-stderr p))]
                  (result name (and (= e #b "") (contains? #{141 -13 0} c)) [c (str e)])))
        over (fn [name argv] (slow name (fn [[c o e] t] (and (= c 124) (= o "") (= e (stop "it used 1 second of processor time. To allow more, add --time-limit 60")) (< t 30))) argv))
        lack (file "lack.kotoba" "(ns lack (:export [main]))\n(defn main [] :i64 (string-length (typed-cap-call :env/read :string :string \"x\")))\n")
        both (file "clause.kotoba" "(ns clause (:command run))\n(defn main [] :i64 1)\n")
        ;; a standard input or output that is closed when the program starts must not become the granted file
        closed (fn [name fd argv ok-fn]
                 (let [w (.joinpath d (str "closed-" fd "-" (hash argv))) _ (.mkdir w) f (.joinpath w "f") _ (.write_text f "kept")
                       r (subprocess/run (python/list (map str argv)) ** :cwd (str w) :preexec_fn (fn [] (os/close fd))
                                         :stdin (when-not (= fd 0) subprocess/DEVNULL) :stdout (when-not (= fd 1) subprocess/PIPE)
                                         :stderr (when-not (= fd 2) subprocess/PIPE) :timeout 60)]
                   (result name (and (= "kept" (.read_text f)) (ok-fn r)) [(.-returncode r) (str (.-stdout r)) (str (.-stderr r)) (.read_text f)])))
        ;; what is allowed for the file names of a tool is nothing for the older capability of one folder, and it has no folder here
        apart (fn [name options args]
                (let [w (.joinpath d (str "apart-" (hash name))) _ (.mkdir (.joinpath w "d") ** :parents true)
                      _ (.write_text (.joinpath w "d/a") "kept") _ (.write_text (.joinpath w "secret") "hidden")
                      r (run (concat [(.joinpath d "folder")] options ["--"] args) :cwd w)
                      after [(.read_text (.joinpath w "d/a")) (.read_text (.joinpath w "secret")) (sort (map str (os/listdir (.joinpath w "d"))))]]
                  (result name (and (= after ["kept" "hidden" ["a"]]) (not (str/includes? (second r) "kept")) (not (str/includes? (second r) "hidden"))) [r after])))
        ;; a pipe that never waits (O_NONBLOCK): the tool waits itself, without using the processor. late: what comes in after a second
        unready (fn [name late]
                  (let [[r w] (os/pipe) end (if late r w) _ (fcntl/fcntl end fcntl/F_SETFL (bit-or (fcntl/fcntl end fcntl/F_GETFL) os/O_NONBLOCK))
                        in (operator/mul #b "0123456789abcde\n" 100000)
                        p (subprocess/Popen (python/list [(str (.joinpath bin "tool")) "all"]) ** :stdin (if late r subprocess/PIPE) :stdout (if late subprocess/PIPE w) :stderr subprocess/PIPE)
                        _ (os/close end)
                        writer (threading/Thread ** :target (fn [] (when late (time/sleep 1)) (if late (do (os/write w late) (os/close w)) (do (.write (.-stdin p) in) (.close (.-stdin p))))))
                        _ (.start writer) _ (time/sleep 1)
                        out (.read (if late (.-stdout p) (python/open r "rb"))) e (.read (.-stderr p)) c (.wait p ** :timeout 60)]
                    (.join writer)
                    (result name (and (= 0 c) (= e #b "") (= out (or late in))) [c (count out) (str e)])))
        group (fn [name before after]
                (let [w (.joinpath d (str "group" before)) _ (.mkdir w) f (.joinpath w "f") _ (.write_text f "old")
                      other (if (= 0 (os/geteuid)) 12345 (first (remove #(= % (.-st_gid (.stat f))) (os/getgroups))))
                      _ (when other (os/chown (str f) -1 other)) _ (.chmod f before)
                      r (run [(.joinpath bin "tool") "--allow-write" "." "--" "write" "f" "new"] :cwd w)
                      st (.stat f) mode (bit-and 511 (.-st_mode st))]
                  (result name (and (= 0 (first r)) (= "new" (.read_text f)) (= mode (if (or (nil? other) (= other (.-st_gid st))) before after))) [r mode other (.-st_gid st)])))
        files-from-cache
        (fn [name form]
          (if-not mac? (result name true nil)
            (let [c (.joinpath d (str "cache" (count form))) _ (.mkdir c ** :mode 448)
                  go (fn [& more] (run (concat [amu "run" (src "tool")] form more) :cwd d))
                  one (fn [] [(go "--allow-read" "clause.kotoba" "--cache-dir" c "--" "read" "clause.kotoba") (go "--cache-dir" c "--" "read" "clause.kotoba") (go "--cache-dir" c "--" "exit" "7")])
                  first-time (one) again (one)
                  ;; a program in the cache that is not the one that was built is replaced, not started
                  images (vec (.rglob c "*.macho")) _ (doseq [f images] (.chmod f 448) (.write_bytes f (.read_bytes (pathlib/Path "/usr/bin/true"))))
                  changed (one)
                  ;; as after a copy or a restore: the right program, but nobody may start it
                  _ (doseq [f images] (.chmod f 384)) not-startable (one)]
              (result name (and (= first-time again changed not-startable) (= [0 126 7] (mapv first again)) (seq images)) [first-time again changed not-startable (count images)]))))
        ;; as an ordinary user: the superuser may raise a limit of the system again
        limited (fn [name which n argv expected]
                  (let [_ (.write_text (.joinpath d "small.txt") "small")
                        r (subprocess/run (python/list (map str argv)) ** :cwd (str d) :stdin subprocess/DEVNULL :capture_output true :timeout 60
                                          :preexec_fn (fn [] (resource/setrlimit which (python/tuple [n n])) (when (= 0 (os/geteuid)) (os/setuid 65534))))
                        got [(.-returncode r) (.decode (.-stdout r)) (.decode (.-stderr r))]]
                    (result name (= got expected) [got expected])))
        _ (run [amu "compile" (src "folder") "--runtime-profile" "amu-command-fs35" "-o" "folder"] :cwd d)
        want (fn [name argv expected] (let [r (run argv :cwd d)] (result name (and (= (take 2 r) (take 2 expected)) (same-err? (nth expected 2) (nth r 2))) [r expected])))
        starts (fn [name argv code part] (let [r (run argv :cwd d)] (result name (and (= code (first r)) (= "" (second r)) (str/includes? (nth r 2) part)) [r part])))
        number "amu: --time-limit needs a whole number of seconds from 1 to 86400\n"]
    (pmap* (fn [f] (f))
      [#(waits "waiting for input is not stopped (run)" [amu "run" (src "tool") "--" "all"])
       #(waits "waiting for input is not stopped (compiled)" [(.joinpath bin "tool") "all"])
       #(over "a loop without an end" [amu "run" (src "tool") "--time-limit" "1" "--" "forever"])
       #(early "nobody reads the output (run)" [amu "run" (src "tool") "--" "lines"])
       #(early "nobody reads the output (compiled)" [(.joinpath bin "tool") "lines"])
       #(closed "closed output" 1 [(.joinpath bin "tool") "--allow-write" "f" "--" "errors"] (fn [r] (= 5 (.-returncode r))))
       #(closed "closed output (run)" 1 [amu "run" (src "tool") "--allow-write" "f" "--" "errors"] (fn [_] true))
       #(if mac? (result "compile with a closed output" true nil) (closed "compile with a closed output" 1 [amu "compile" (src "plain") "-o" "made"]
                (fn [r] (let [made (first (python/list (.glob d "closed-1-*/made")))]
                          (and (= 0 (.-returncode r)) made (= 0 (.-returncode (subprocess/run (python/list [(str made)]) ** :capture_output true))))))))
       #(closed "closed error output" 2 [(.joinpath bin "tool") "--allow-write" "f" "--" "read" "nope"] (fn [r] (= 126 (.-returncode r))))
       #(closed "closed input" 0 [(.joinpath bin "tool") "--allow-read" "f" "--" "all"] (fn [r] (and (= 0 (.-returncode r)) (= #b "" (.-stdout r)))))
       #(limited "the system allows less time" resource/RLIMIT_CPU 1 [amu "run" (src "tool") "--time-limit" "100" "--" "forever"]
                 [124 "" (stop "it used all the processor time that the system allows here (ulimit -t)")])
       #(limited "the system allows less time, enough" resource/RLIMIT_CPU 3 [amu "run" (src "tool") "--" "exit" "7"] [7 "" ""])
       #(limited "the system allows few open files" resource/RLIMIT_NOFILE (if mac? 14 3) [(.joinpath bin "tool") "--allow-read" "." "--" "read" "small.txt"]
                 [2 "" (stop "--allow-read names ., which cannot be opened: the system allows this program too few open files (ulimit -n)")])
       #(unready "output to a slow reader that does not wait" nil)
       #(unready "input that is not there yet" #b "late\n")
       #(group "a replaced file gives its new group no more than everybody" 436 420)
       #(group "nor the members of its old group more than they had" 388 384)
       #(if mac? (result "a full disk" true nil)
          (with-open [f (python/open "/dev/full" "w")]
            (let [r (subprocess/run (python/list [(str (.joinpath bin "tool")) "errors"]) ** :stdout f :stderr subprocess/PIPE :stdin subprocess/DEVNULL :timeout 60)]
              (result "a full disk" (and (= 1 (.-returncode r)) (.endswith (.decode (.-stderr r)) (stop "its output cannot be written: the disk is full"))) [(.-returncode r) (str (.-stderr r))]))))
       #(result "the tool with one folder exists" (.exists (.joinpath d "folder")) nil)
       #(apart "reading allows no writing by folder" ["--allow-read" "d"] ["/aWRITE_SEPEVIL"])
       #(apart "reading allows no new name by folder" ["--allow-read" "d"] ["/aRENAME_SEP/moved"])
       #(apart "writing allows no reading by folder" ["--allow-write" "d"] ["/a"])
       #(apart "a new file does not open its folder" ["--allow-write" "new"] ["/secret" "new"])
       #(apart "nor for writing" ["--allow-write" "new"] ["/secretWRITE_SEPEVIL" "new"])
       #(want "not a time" [amu "run" (src "tool") "--time-limit" "x"] [2 "" number])
       #(want "no time" [amu "run" (src "tool") "--time-limit" "0"] [2 "" number])
       #(want "too much time" [amu "run" (src "tool") "--time-limit" "86401"] [2 "" number])
       #(want "an option without a path" [amu "run" (src "tool") "--allow-read"] [2 "" "amu: --allow-read needs a value after it\n"])
       ;; -- always ends the options and is never the value of one: what follows it is for the program, in every command
       #(let [w (.joinpath d "ends") _ (.mkdir w) after ["--allow-write=." "--" "write" "new" "x"] t (src "tool") none (fn [o] [2 "" (str "amu: " o " needs a value after it\n")])
              empty-value (fn [o] [2 "" (str "amu: the value of " o " is empty\n")])
              dashes (fn [o w] [2 "" (str "amu: " o " needs a value, but the next word is " w ". Write ./" w " for a file of that name\n")])
              run-options ["--allow-read" "--allow-write" "--time-limit" "--source-path" "--source-lock" "--runtime-profile" "--target" "--cache-dir" "--cache-domain"]
              options ["--source-path" "--source-lock" "--runtime-profile" "-o" "--output" "--target" "--cache-dir" "--cache-domain"]
              tests (vec (concat
                      (mapcat (fn [o] [[(concat ["run" t o "--"] after) (none o)] [(concat ["run" o "--"] after) (none o)] [["run" t "--allow-read" "." o] (none o)]
                                       [["run" t o "" "--" "exit" "0"] (empty-value o)]]) run-options)
                      (mapcat (fn [c] (mapcat (fn [o] [[[c t o "--"] (none o)] [[c t o] (none o)] [[c o "" t] (empty-value o)]]) options)) ["check" "compile"])
                      (for [o ["--allow-read" "--allow-write" "--time-limit"]] [["run" t (str o "=") "--" "exit" "0"] (empty-value o)])
                      [[["compile" t "--target="] (empty-value "--target")]
                       ;; an option is no value of another one: some are taken out before the others are read
                       [(concat ["run" t "--time-limit" "9" "--allow-write" "--"] after) (none "--allow-write")]]
                      (for [o run-options between [["--no-cache"] ["--cache-stats"] ["--cache-dir" "c"] ["--target" "x86_64-linux"] ["--allow-write"]] front [true false] more [after ["--allow-write" "." "--" "write" "new" "x"]]]
                        [(concat ["run"] (when-not front [t]) [o] between (when front [t]) ["--"] more) (dashes o (first between))])))
              got (pmap* (fn [[args expected]] [args (run (cons amu args) :cwd w) expected]) tests)
              wrong (vec (remove (fn [[_ a b]] (= a b)) got))]
          (result "-- always ends the options" (and (empty? wrong) (= [] (vec (os/listdir w)))) [(take 5 wrong) (os/listdir w)]))
       #(let [w (.joinpath d "ends2") _ (.mkdir w) tool (.joinpath bin "tool")
              got (vec (for [o ["--allow-read" "--allow-write"] v [["--" "--allow-write=."] ["" "--allow-write=."] ["--allow-write" "."] ["--allow-write=."] ["" ] []]]
                         [(run (concat [tool o] v ["--" "write" "new" "x"]) :cwd w) [2 "" (stop (str o " needs a path after it"))]]))
              ;; without a value the word -- that ends the line is never one either
              got (remove (fn [[a b]] (= a b)) got)]
          (result "compiled: -- always ends the options" (and (empty? got) (= [] (vec (os/listdir w)))) [(vec got) (os/listdir w)]))
       ;; a file of that name can be written in two other ways
       #(let [w (.joinpath d "ends3") _ (.mkdir w)
              got (vec (for [[k argv] (map-indexed vector [[amu "run" (src "tool") "--allow-write" "./--"] [amu "run" (src "tool") "--allow-write=--"] [(.joinpath bin "tool") "--allow-write" "./--"] [(.joinpath bin "tool") "--allow-write=--"]])]
                         [(run (concat argv ["--" "write" "./--" (str k)]) :cwd w) (.read_text (.joinpath w "--"))]))]
          (result "a file with the name --" (= got (vec (for [k (range 4)] [[0 "0\n" ""] (str k)]))) got))
       #(want "compiled: an option without a path" [(.joinpath bin "tool") "--allow-read"] [2 "" (stop "--allow-read needs a path after it")])
       #(want "compiled: options without --" [(.joinpath bin "tool") "--allow-read" "." "exit" "0"]
              [2 "" (stop "exit is neither --allow-read nor --allow-write. Write -- before the arguments of the program")])
       #(want "compiled: a word that is almost an option" [(.joinpath bin "tool") "--allow-reed" "x" "--"]
              [2 "" (stop "--allow-reed is not an option. The options are --allow-read PATH and --allow-write PATH, and what follows -- is for the program")])
       #(want "compiled: = without a path" [(.joinpath bin "tool") "--allow-read=" "--"] [2 "" (stop "--allow-read needs a path after it")])
       #(want "a file name without --" [amu "run" (src "tool") "--allow-read" "d" "words.txt"]
              [2 "" (str "amu: write -- before the arguments of the program: amu run " (src "tool") " --allow-read d -- words.txt\n")])
       #(want "a word that is almost an option" [amu "run" (src "tool") "--allow-reed" "x" "--"]
              [2 "" "amu: --allow-reed is not an option of amu run, which has --allow-read, --allow-write and --time-limit. Write -- before the arguments of the program\n"])
       #(want "the time with =" [amu "run" (src "tool") "--time-limit=0" "--" "exit" "7"] [2 "" number])
       #(let [_ (.write_text (.joinpath d "order.txt") "hello\n")]
          (want "options before the file" [amu "run" "--time-limit=9" "--allow-read" "order.txt" (src "tool") "--" "read" "order.txt"] [0 "hello\n" ""]))
       #(let [_ (.write_text (.joinpath d "order2.txt") "hello\n")]
          (want "a cache option among them" [amu "run" "--allow-read" "order2.txt" "--no-cache" (src "tool") "--time-limit" "9" "--" "read" "order2.txt"] [0 "hello\n" ""]))
       #(want "all options with =" [amu "run" (src "tool") "--time-limit=9" "--allow-read=." "--" "exit" "7"] [7 "" ""])
       #(want "a plain program keeps its arguments" [amu "run" (src "plain") "--allow-read" "." "--" "--allow-read" "x"] [0 "2 --allow-read\n300\n" ""])
       ;; as many arguments as *.txt can give, and a long one
       #(let [many (fn [n] (map (fn [i] (str "a file with a long name, number " i ".txt")) (range n))) long (apply str (repeat 20000 "é"))
              got (vec (for [n [61 300 5000 15000]] (run (concat [amu "run" (src "plain") "--"] (many n)) :cwd d)))
              tool (run (concat [amu "run" (src "tool") "--time-limit" "20" "--" "exit" "7"] (many 5000)) :cwd d)
              one (run [amu "run" (src "plain") "--" long] :cwd d)]
          (result "many arguments and a long one" (and (= got (vec (for [n [61 300 5000 15000]] [0 (str n " " (first (many 1)) "\n300\n") ""]))) (= tool [7 "" ""]) (= one [0 (str "1 " long "\n300\n") ""]))
                  [(map (fn [r] (map (fn [x] (if (string? x) (subs x 0 (min 200 (count x))) x)) r)) (conj got tool one))]))
       #(if-not mac? (result "too many arguments" true nil)
          (want "too many arguments" (concat [amu "run" (src "plain") "--"] (repeat 16000 "x"))
                [2 "" "amu: amu run takes up to 16000 words; this command has 16003. A compiled program takes more\n"]))
       #(want "a plain compiled program keeps its arguments" [(.joinpath bin "plain") "--allow-read" "x"] [0 "2 --allow-read\n300\n" ""])
       ;; letters of more than one byte at the places where an option name could end
       #(let [n1 "日本語テスト.kotoba" n2 "aaaaaaaaaaaé.kotoba" n3 "aaaaaaaaé.kotoba" text (.read_text (.joinpath sources "plain.kotoba"))]
          (.write_text (.joinpath d n1) text) (.write_text (.joinpath d n2) text) (.write_text (.joinpath d n3) text)
          (let [got (vec (concat (for [n [n1 n2 n3]] (run [amu "run" n "--" n] :cwd d))
                                 [(run [amu "check" n1] :cwd d) (run [amu "run" n1 "--allow-readé" "x"] :cwd d) (run [amu "run" n1 "--time-limité=3"] :cwd d)
                                  (run [amu "run" n1 "日本語テスト"] :cwd d)
                                  (vec (take 1 (run [amu "compile" n3 "-o" "aaaaaaaaé"] :cwd d))) (vec (take 1 (run [amu "compile" n3 "--target" "aaaé" "-o" "z"] :cwd d)))]))
                strange (fn [w] [2 "" (str "amu: " w " is not an option of amu run, which has --allow-read, --allow-write and --time-limit. Write -- before the arguments of the program\n")])]
            (result "file names and arguments outside ASCII"
                    (= got [[0 (str "1 " n1 "\n300\n") ""] [0 (str "1 " n2 "\n300\n") ""] [0 (str "1 " n3 "\n300\n") ""] [0 "ok\n" ""] (strange "--allow-readé") (strange "--time-limité=3")
                            [2 "" (str "amu: write -- before the arguments of the program: amu run " n1 " -- 日本語テスト\n")]
                            [0] [1]]) got)))
       ;; the second run takes the program from the cache of the macOS command: the same permissions and exit codes
       #(files-from-cache "from the cache" [])
       #(files-from-cache "from the cache, by --source-path" ["--source-path" (str sources)])
       #(want "check says what it needs" [amu "check" (src "wc")]
              [0 (str "ok\n:fs/read is used in " (src "wc") ", line 8. amu run allows it for the paths you give with --allow-read.\n") ""])
       #(want "check --capabilities" [amu "check" (src "wc") "--capabilities"]
              [0 (apply str (for [[c at] [[":cli/args" "7:14"] [":fs/read" "8:46"] [":io/read" "8:33"] [":io/write" "12:14"]]] (str c " " (src "wc") ":" at "\n"))) ""])
       #(starts "the clause names another function" [amu "check" both] 1 "E2010 (:command run): a command always starts with its function main; write (:command main)")
       #(want "what the system does not have" [amu "compile" lack "-o" "lack"]
              [1 "" (str "amu: this program asks for :env/read, which a compiled program cannot have on " system "\n")])
       ;; a Wasm program has no exit code and no files yet: the build says so and writes nothing
       #(let [r (run [amu "compile" (src "wc") "--target" "wasm32-wasi" "-o" "wc.wasm"] :cwd d)]
          (result "a command for Wasm" (and (= r [1 "" "amu: ETARGET a program with (:command main) cannot be compiled to Wasm yet, because its exit code would be lost\n"])
                                            (not (.exists (.joinpath d "wc.wasm")))) r))
       #(want "and when it is run" [amu "run" lack] [126 "" (stop "it asked for :env/read, which is not allowed")])])))

(defn -main [& args]
  (let [amu (.resolve (pathlib/Path (or (u/opt args "--amu") "bin/amu")))
        only (u/opt args "--only")
        work (.resolve (pathlib/Path (tempfile/mkdtemp ** :prefix "amu-small-tools-")))
        ;; the folder goes away after an abort as well
        _ (atexit/register (fn [] (shutil/rmtree work ** :ignore_errors true)))
        _ (signal/signal signal/SIGTERM (fn [_ _] (sys/exit 143)))
        _ (.chmod work 493)
        bin (.joinpath work "bin")
        _ (.mkdir bin)
        chosen (filterv #(or (nil? only) (= only (first (second %)))) (map-indexed vector steps))
        programs ["wc" "tool" "plain" "own-names" "network"]
        built (pmap* (fn [p] (run [amu "compile" (.joinpath sources (str p ".kotoba")) "-o" (.joinpath bin p)] :cwd work)) programs)
        ;; a compiled program that asks for the network cannot be made on macOS
        made (map (fn [p r] (result (str "compile " p) (if (and mac? (= p "network"))
                                                       (= r [1 "" "amu: this program asks for :net/dial, which a compiled program cannot have on macOS\n"])
                                                       (= 0 (first r))) r)) programs built)
        _ (doseq [p programs] ; a program that could not be compiled fails its steps, it does not end the check
            (when-not (.exists (.joinpath bin p))
              (.write_text (.joinpath bin p) "#!/bin/false\n") (.chmod (.joinpath bin p) 448)))
        table (apply concat (pmap* (fn [s] (run-step amu bin work s)) chosen))
        results (vec (concat made table (when (nil? only) (concat (count-steps amu bin work) (command-steps amu bin work) (example-steps amu bin work)))))
        bad (remove :ok results)
        wc-source (.read_text (.joinpath sources "wc.kotoba"))]
    (shutil/rmtree work ** :ignore_errors true)
    (u/chk (seq chosen) "no step has this name")
    (u/chk (and (< (count (.splitlines wc-source)) 30) (not (str/includes? wc-source "cap-call"))) "wc.kotoba is no longer a short program with ordinary names")
    (doseq [{:keys [name got]} bad] (println "FAIL" name) (println " " got))
    (println (count (filter :ok results)) "of" (count results) "steps")
    (when (seq bad) (sys/exit 1))
    (println "PASS_SMALL_TOOLS")))

(when (some #(or (= % "check-small-tools.cljc") (str/ends-with? % "/check-small-tools.cljc")) sys/argv)
  (apply -main *command-line-args*))
