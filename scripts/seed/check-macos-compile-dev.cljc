;; Host-only observer. Run on Apple Silicon with a fresh output directory.
;; basilisp run -p scripts/seed scripts/seed/check-macos-compile-dev.cljc -- --output DIR
(ns check-macos-compile-dev
  (:require [basilisp.string :as str] [gate-util :as u])
  (:import pathlib shutil subprocess sys))

(def cli (.resolve (.joinpath u/root "bin/amu")))
(defn run [dir args status]
  (let [p (subprocess/run (python/list (map str args)) ** :cwd dir
                           :env (python/dict {"PATH" "/nonexistent"})
                           :capture_output true :timeout 90)]
    (u/chk (= status (.-returncode p))
           (str args " returned " (.-returncode p) " " (.-stdout p) " " (.-stderr p)))
    (.decode (.-stdout p))))

(defn snapshot [dir name body]
  (let [path (.joinpath dir (str name ".kotoba"))]
    (.write_text path (str "(ns trial (:export [main]))\n" body "\n"))
    (.-name path)))

(defn main-form [x] (str "(defn main [] :i64 " x ")"))

(defn compare-series [root label versions]
  (let [dir (.joinpath root label)
        _ (.mkdir dir)
        commands (map-indexed (fn [i [body _ _]]
                                [(if (zero? i) "compile-dev" "--next")
                                 (snapshot dir i body) "-o" (str "dev" i)]) versions)
        rows (str/split-lines (run dir (cons cli (apply concat commands)) 0))]
    (u/chk (= (count rows) (count versions)))
    (doseq [[i [_ answer counters]] (map-indexed vector versions)]
      (let [image (.joinpath dir (str "dev" i))
            fresh (str "fresh" i)]
        (u/chk (str/ends-with? (nth rows i) counters) (nth rows i))
        (run dir [cli "compile-dev" (str i ".kotoba") "-o" fresh] 0)
        (u/chk (u/deq (.read_bytes image) (.read_bytes (.joinpath dir fresh))) (str "stale " label i))
        (run dir ["/usr/bin/codesign" "--verify" "--strict" image] 0)
        (u/chk (= (str answer "\n") (run dir [image] 0)) (str "wrong result " label i))))))

(defn chain [edit]
  (str (apply str (for [i (range 1024)]
                    (str "(defn- f" i " [x :i64] :i64 (bit-and (+ (* "
                         (if (zero? i) "x" (str "(f" (dec i) " x)"))
                         " 3) " (+ 3 (mod i 251) (if (= i edit) 1 0)) ") 65535))\n")))
       (main-form "(f1023 13)")))

(defn -main [& args]
  (let [out (.resolve (pathlib/Path (or (u/opt args "--output") (sys/exit "--output is required"))))
        _ (.mkdir out ** :parents true :exist_ok false)
        start (chain -1) delta "generated=1 reused=1024 scalar"
        wide (fn [n] (str "(defn- f [x :i64] :i64 (+ x " n "))\n"
                          "(defn- g [x :i64] :i64 (+ (f x) (f 2)))\n"
                          (main-form "(+ (f 3) (g 4))")))]
    (compare-series out "chain"
      [[start 49663 "generated=1025 reused=0 scalar"] [start 49663 "generated=0 reused=1025 scalar"]
       [(chain 0) 23722 delta] [start 49663 delta]])
    ;; Relocate both BLs when the first function grows. Every call is
    ;; resolved again even if the containing definition was a cache hit.
    (compare-series out "relocate"
      [[(wide 3) 18 "generated=3 reused=0 scalar"]
       [(wide 281474976710652) 844424930131965 "generated=1 reused=2 scalar"]
       [(wide 4) 21 "generated=1 reused=2 scalar"]])
    (compare-series out "arity"
      [[(str "(defn- f [a :i64] :i64 (+ 1 a))\n" (main-form "(f 5)")) 6 "generated=2 reused=0 scalar"]
       [(str "(defn- f [a :i64 b :i64] :i64 (+ a b))\n" (main-form "(f 5 6)")) 11 "generated=2 reused=0 scalar"]
       [(main-form "(string-length \"apple\")") 5 "reused=0 full"]
       [(main-form "42") 42 "generated=1 reused=0 scalar"]])
    (let [good (snapshot out "good" (main-form "42"))
          bad (snapshot out "bad" (main-form "true"))
          prefix [cli "compile-dev" good "-o" "first"]]
      (run out (concat prefix ["--next" bad "-o" "bad" "--next" good "-o" "last"]) 1)
      (u/chk (and (.exists (.joinpath out "first")) (not (.exists (.joinpath out "bad")))
                  (not (.exists (.joinpath out "last")))) "published after failed check")
      (let [old (.read_bytes (.joinpath out "first"))]
        (run out prefix 1)
        (u/chk (u/deq old (.read_bytes (.joinpath out "first")))))
      (doseq [tail [["--source-lock" "ignored"] ["--target" "wasm"] ["--next" good]
                    ["--next" good "-o" "x" "--next" good "-o" "y" "--next" good "-o" "z" "--next" good "-o" "w"]]]
        (run out (concat [cli "compile-dev" good "-o" "unused"] tail) 2)
        (u/chk (not (.exists (.joinpath out "unused")))))
      (let [isolated (.joinpath out "amu-cli.macho")
            pack (.joinpath out "kotoba-packager-root.macho")]
        (shutil/copy2 cli isolated)
        (doseq [corrupt [false true]]
          (when corrupt (.write_bytes pack (.encode "wrong")))
          (run out [isolated "compile-dev" good "-o" "invalid"] 70)
          (u/chk (not (.exists (.joinpath out "invalid")))))))
    (println "PASS_MACOS_COMPILE_DEV" (u/sha256-hex (.read_bytes cli)))))

(apply -main *command-line-args*)
