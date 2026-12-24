;; KOTOBA-1064 / amu#1995: Verify lossless single-line escaping and SHA-256 verification
;; for KSEEDO1 E-line text/schema fields across both --source-lock fresh and --object-dir reuse.
;; Works on both macOS arm64 (amu-full-root.macho) and Linux x86_64 (F2.elf).
;; Run: basilisp run -p scripts/seed scripts/seed/check-kseedo1-eline-escape.cljc -- --compiler PATH --target TARGET --output DIR
(ns check-kseedo1-eline-escape
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import hashlib json os pathlib random shutil subprocess sys))

(defn- sha256-bytes [b] (.hexdigest (hashlib/sha256 b)))
(defn- sha256-file [p] (sha256-bytes (.read_bytes (pathlib/Path p))))

(defn- fd3-run [compiler workdir args & {:keys [expected timeout] :or {expected 0 timeout 120}}]
  (let [wd (pathlib/Path workdir)
        fd (os/open wd (bit-or os/O_RDONLY os/O_DIRECTORY))
        relocated (not= fd 3)
        saved (atom nil)]
    (try
      (when relocated
        (try (reset! saved (os/dup 3)) (catch python/OSError _ nil))
        (os/dup2 fd 3))
      (let [d (str wd)
            env (python/dict {"PATH" "/usr/bin:/bin" "LANG" "C" "TMPDIR" d "TMP" d "TEMP" d})
            r (subprocess/run (python/list (concat [(str compiler)] args))
                              ** :cwd wd :env env :pass_fds (python/tuple [3])
                              :stdout subprocess/PIPE :stderr subprocess/PIPE :timeout timeout)
            out (.decode (.-stdout r) "utf-8" "replace")
            err (.decode (.-stderr r) "utf-8" "replace")]
        (when (and (some? expected) (not= (.-returncode r) expected))
          (throw (python/AssertionError
                   (str compiler " " args " rc=" (.-returncode r) " expected=" expected "\nOUT=" out "\nERR=" err))))
        {:rc (.-returncode r) :out out :err err})
      (finally
        (when relocated
          (if (nil? @saved)
            (os/close 3)
            (do (os/dup2 @saved 3) (os/close @saved))))
        (os/close fd)))))

(defn- write-ksl2 [wd entry mods]
  (let [ms (sort-by first mods)
        fs (sort-by second mods)
        ml (map (fn [[nm rel]] (str "module " nm " /" rel)) ms)
        fl (map (fn [[_ rel]] (str "file " (sha256-file (.joinpath wd rel)) " /" rel)) fs)
        ksl (str "KSL2\nentry /" entry "\n" (str/join "\n" (concat ml fl)) "\n")
        kp (.joinpath wd "source.ksl")]
    (.write_bytes kp (.encode ksl "utf-8"))
    (sha256-bytes (.encode ksl "utf-8"))))

(defn- check-kso-elines! [objdir]
  (doseq [p (python/list (.glob (pathlib/Path objdir) "*.kso"))]
    (let [text (.decode (.read_bytes p) "utf-8" "strict")]
      (doseq [line (.splitlines text)]
        (when (.startswith line "E ")
          (let [tabs (.count line "\t")]
            (when (not= tabs 1)
              (throw (python/AssertionError (str p " E-line tab count=" tabs ": " (python/repr line)))))
            (when (or (str/includes? line "\r") (str/includes? line "\n"))
              (throw (python/AssertionError (str p " E-line contains raw CR/LF: " (python/repr line)))))))))))

(defn- compile-pair! [compiler target wd entry files & {:keys [expect-rc] :or {expect-rc 0}}]
  (when (.exists wd) (shutil/rmtree wd))
  (.mkdir wd ** :parents true)
  (let [mods (for [[nm rel content] files]
               (let [fp (.joinpath wd rel)]
                 (.mkdir (.-parent fp) ** :parents true :exist_ok true)
                 (.write_bytes fp (if (python/isinstance content python/bytes) content (.encode content "utf-8")))
                 [nm rel]))
        lsha (write-ksl2 wd entry mods)
        fresh-r (fd3-run compiler wd
                         ["compile" (str "/" entry) "--target" target "--output" "fresh.kseed"
                          "--source-lock" "source.ksl" "--source-lock-sha256" lsha]
                         :expected expect-rc)
        objdir (.joinpath wd "obj")
        _ (.mkdir objdir ** :parents true)
        cold-r (fd3-run compiler wd
                        ["compile" (str "/" entry) "--target" target "--output" "cached.kseed"
                         "--source-lock" "source.ksl" "--source-lock-sha256" lsha
                         "--object-dir" "/obj"]
                        :expected expect-rc)]
    (when (zero? expect-rc)
      (check-kso-elines! objdir)
      (let [fb (.read_bytes (.joinpath wd "fresh.kseed"))
            cb (.read_bytes (.joinpath wd "cached.kseed"))]
        (when (not= fb cb)
          (throw (python/AssertionError
                   (str wd " fresh vs cold cached mismatch: " (sha256-bytes fb) " != " (sha256-bytes cb))))))
      ;; Second run with warm objdir must reuse every module and stay byte-identical.
      (let [warm-r (fd3-run compiler wd
                            ["compile" (str "/" entry) "--target" target "--output" "warm.kseed"
                             "--source-lock" "source.ksl" "--source-lock-sha256" lsha
                             "--object-dir" "/obj"]
                            :expected 0)
            wb (.read_bytes (.joinpath wd "warm.kseed"))
            fb (.read_bytes (.joinpath wd "fresh.kseed"))]
        (when (not= fb wb)
          (throw (python/AssertionError
                   (str wd " fresh vs warm cached mismatch: " (sha256-bytes fb) " != " (sha256-bytes wb)))))
        (when (not (str/includes? (u/geti warm-r :out) ":typechecked 0,"))
          (throw (python/AssertionError
                   (str wd " expected :typechecked 0 on warm run, got: " (u/geti warm-r :out)))))))
    {:wd wd :lsha lsha :fresh fresh-r :cold cold-r}))

(defn- tamper-and-verify! [compiler target entry wd lsha name patch-fn]
  (let [kso (.joinpath wd "obj" (str (sha256-bytes (.encode "m.a" "utf-8")) ".kso"))
        orig (.read_bytes kso)
        patched (patch-fn (.decode orig "utf-8"))]
    (.write_bytes kso (.encode patched "utf-8"))
    (let [r (fd3-run compiler wd
                     ["compile" (str "/" entry) "--target" target "--output" "tampered.kseed"
                      "--source-lock" "source.ksl" "--source-lock-sha256" lsha
                      "--object-dir" "/obj"]
                     :expected 0)
          fb (.read_bytes (.joinpath wd "fresh.kseed"))
          tb (.read_bytes (.joinpath wd "tampered.kseed"))]
      (when (not= fb tb)
        (throw (python/AssertionError (str "tamper " name " output mismatch"))))
      (when (str/includes? (u/geti r :out) ":typechecked 0,")
        (throw (python/AssertionError (str "tamper " name " was reused instead of rebuilt: " (u/geti r :out)))))
      (check-kso-elines! (.joinpath wd "obj")))
    (println "PASS tamper" name)))

(defn- main [compiler target out-dir]
  (let [root (pathlib/Path out-dir)]
    (when (.exists root) (shutil/rmtree root))
    (.mkdir root ** :parents true)
    (let [cases
          [["repro-1995-multiline"
            "m/e.kotoba"
            [["m.a" "m/a.kotoba" "(ns m.a (:export [pick]))\n(defn pick [x :any y :any] :any x\n  y)\n"]
             ["m.e" "m/e.kotoba" "(ns m.e (:require [m.a :as a]) (:export [main]))\n(defn main [] :i64 (a/pick 1 2))\n"]]]
           ["leading-nl-after-name"
            "m/e.kotoba"
            [["m.a" "m/a.kotoba" "(ns m.a (:export [pick]))\n(defn pick\n  [x :any y :any] :any\n  y)\n"]
             ["m.e" "m/e.kotoba" "(ns m.e (:require [m.a :as a]) (:export [main]))\n(defn main [] :i64 (a/pick 1 2))\n"]]]
           ["tab-in-generic"
            "m/e.kotoba"
            [["m.a" "m/a.kotoba" "(ns m.a (:export [pick]))\n(defn pick [x :any y :any] :any\n\tx\n\ty)\n"]
             ["m.e" "m/e.kotoba" "(ns m.e (:require [m.a :as a]) (:export [main]))\n(defn main [] :i64 (a/pick 10 20))\n"]]]
           ["comment-in-generic"
            "m/e.kotoba"
            [["m.a" "m/a.kotoba" "(ns m.a (:export [pick]))\n(defn pick [x :any y :any] :any ; drop x\n  x ; keep y\n  y)\n"]
             ["m.e" "m/e.kotoba" "(ns m.e (:require [m.a :as a]) (:export [main]))\n(defn main [] :i64 (a/pick 3 4))\n"]]]
           ["crlf-in-generic"
            "m/e.kotoba"
            [["m.a" "m/a.kotoba" "(ns m.a (:export [pick]))\r\n(defn pick [x :any y :any] :any\r\n  x\r\n  y)\r\n"]
             ["m.e" "m/e.kotoba" "(ns m.e (:require [m.a :as a]) (:export [main]))\n(defn main [] :i64 (a/pick 7 8))\n"]]]
           ["string-escapes-in-generic"
            "m/e.kotoba"
            [["m.a" "m/a.kotoba" "(ns m.a (:export [slen]))\n(defn slen [x :any] :i64\n  (if (= x 0)\n    (string-length \"a\\nb\\\\c\\td\")\n    (string-length \"x\\\\y\\r\\n\")))\n"]
             ["m.e" "m/e.kotoba" "(ns m.e (:require [m.a :as a]) (:export [main]))\n(defn main [] :i64 (+ (a/slen 0) (a/slen 1)))\n"]]]
           ["fake-record-lines-in-comment"
            "m/e.kotoba"
            [["m.a" "m/a.kotoba" "(ns m.a (:export [pick]))\n(defn pick [x :any y :any] :any\n; E 0 fake [a :any] :any a\n; K 0 :fake\n; R m.fake\n; M 1 00 00 00 0\n  x\n  y)\n"]
             ["m.e" "m/e.kotoba" "(ns m.e (:require [m.a :as a]) (:export [main]))\n(defn main [] :i64 (a/pick 5 9))\n"]]]
           ["two-hop-generic"
            "m/c.kotoba"
            [["m.a" "m/a.kotoba" "(ns m.a (:export [f]))\n(defn f [x :any y :any] :any ; level 1\n  x\n\t(+ y 1))\n"]
             ["m.b" "m/b.kotoba" "(ns m.b (:require [m.a :as a]) (:export [g]))\n(defn g [u :i64 v :i64] :i64 ; level 2\n\t(a/f u v))\n"]
             ["m.c" "m/c.kotoba" "(ns m.c (:require [m.b :as b]) (:export [main]))\n(defn main [] :i64 (b/g 1 2))\n"]]]
           ["record-schema-multiline"
            "m/e.kotoba"
            [["m.a" "m/a.kotoba" "(ns m.a\n  (:schemas {:m.a/pt\n             [:record :m.a/pt [[:x :i64] [:y :i64]]]})\n  (:export [mk sum-pt]))\n(defn mk [x :i64 y :i64] [:ref :m.a/pt]\n  (record [:ref :m.a/pt] x y))\n(defn sum-pt [p [:ref :m.a/pt]] :i64\n  (+ (record-get [:ref :m.a/pt] p :x) (record-get [:ref :m.a/pt] p :y)))\n"]
             ["m.e" "m/e.kotoba" "(ns m.e (:require [m.a :as a]) (:export [main]))\n(defn main [] :i64 (a/sum-pt (a/mk 11 31)))\n"]]]
           ["public-const-fn"
            "m/e.kotoba"
            [["m.a" "m/a.kotoba" "(ns m.a (:export [cval]))\n(def K 42)\n(defn cval [] :i64\n  K)\n"]
             ["m.e" "m/e.kotoba" "(ns m.e (:require [m.a :as a]) (:export [main]))\n(defn main [] :i64 (a/cval))\n"]]]
           ["non-ascii-module-name"
            "m/e.kotoba"
            [["m.計算" "m/calc.kotoba" "(ns m.計算 (:export [add1]))\n(defn add1 [x :i64] :i64 (+ x 1))\n"]
             ["m.e" "m/e.kotoba" "(ns m.e (:require [m.計算 :as c]) (:export [main]))\n(defn main [] :i64 (c/add1 41))\n"]]]
           ["case-distinct-modules"
            "m/e.kotoba"
            [["m.a" "m/lo.kotoba" "(ns m.a (:export [v]))\n(defn v [] :i64 10)\n"]
             ["m.A" "m/hi.kotoba" "(ns m.A (:export [v]))\n(defn v [] :i64 32)\n"]
             ["m.e" "m/e.kotoba" "(ns m.e (:require [m.a :as a] [m.A :as A]) (:export [main]))\n(defn main [] :i64 (+ (a/v) (A/v)))\n"]]]
           ["long-module-name-256"
            "m/e.kotoba"
            [[(str "m." (apply str (repeat 254 "x"))) "m/long.kotoba"
              (str "(ns m." (apply str (repeat 254 "x")) " (:export [v]))\n(defn v [] :i64 99)\n")]
             ["m.e" "m/e.kotoba"
              (str "(ns m.e (:require [m." (apply str (repeat 254 "x")) " :as l]) (:export [main]))\n(defn main [] :i64 (l/v))\n")]]]
           ["generic-4000-lines"
            "m/e.kotoba"
            [["m.a" "m/a.kotoba"
              (str "(ns m.a (:export [big]))\n(defn big [x :any] :any\n"
                   (str/join "" (repeat 4000 "  ; comment line 0123456789\n"))
                   "  x)\n")]
             ["m.e" "m/e.kotoba" "(ns m.e (:require [m.a :as a]) (:export [main]))\n(defn main [] :i64 (a/big 77))\n"]]]]]
      ;; Named positive cases
      (let [results (into {} (for [[nm entry files] cases]
                               (do (print (str "CASE " nm " ... ")) (.flush sys/stdout)
                                   (let [res (compile-pair! compiler target (.joinpath root nm) entry files)]
                                     (println "PASS")
                                     [nm res]))))
            repro (get results "repro-1995-multiline")
            rw (u/geti repro :wd)
            rl (u/geti repro :lsha)]
        ;; Exported def constant & two-level generic refusal parity (fresh vs cached must both exit 1 identically)
        (compile-pair! compiler target (.joinpath root "exported-def-refused")
                       "m/e.kotoba"
                       [["m.a" "m/a.kotoba" "(ns m.a (:export [K]))\n(def K 42)\n"]
                        ["m.e" "m/e.kotoba" "(ns m.e (:require [m.a :as a]) (:export [main]))\n(defn main [] :i64 0)\n"]]
                       :expect-rc 1)
        (println "PASS exported-def-refused parity")
        (compile-pair! compiler target (.joinpath root "two-level-generic-refused")
                       "m/c.kotoba"
                       [["m.a" "m/a.kotoba" "(ns m.a (:export [f]))\n(defn f [x :any y :any] :any\n  x\n  y)\n"]
                        ["m.b" "m/b.kotoba" "(ns m.b (:require [m.a :as a]) (:export [g]))\n(defn g [u :any v :any] :any\n\t(a/f u v))\n"]
                        ["m.c" "m/c.kotoba" "(ns m.c (:require [m.b :as b]) (:export [main]))\n(defn main [] :i64 (b/g 1 2))\n"]]
                       :expect-rc 1)
        (println "PASS two-level-generic-refused parity")
        ;; Tampered E / K lines must fail pj-e-hash-ok? / pj-esc-ok? and rebuild byte-identically
        (tamper-and-verify! compiler target "m/e.kotoba" rw rl "missing-tab"
                            (fn [t] (.replace t "\t" "")))
        (tamper-and-verify! compiler target "m/e.kotoba" rw rl "extra-tab"
                            (fn [t] (.replace t "\t" "\t\t")))
        (tamper-and-verify! compiler target "m/e.kotoba" rw rl "invalid-escape"
                            (fn [t] (.replace t "\\n" "\\x")))
        (tamper-and-verify! compiler target "m/e.kotoba" rw rl "dangling-backslash"
                            (fn [t] (str/join "\n" (map (fn [l] (if (.startswith l "E ") (.replace l "\t" "\\\t") l)) (.splitlines t)))))
        (tamper-and-verify! compiler target "m/e.kotoba" rw rl "e-text-1byte"
                            (fn [t] (.replace t "y\t" "x\t")))
        (tamper-and-verify! compiler target "m/e.kotoba" rw rl "k-line-truncated"
                            (fn [t] (str/join "\n" (map (fn [l] (if (.startswith l "K ") "K 0" l)) (.splitlines t)))))
        ;; Randomized multi-module graph check (deterministic seed)
        (let [rng (random/Random 1995)
              seps [" " "\n" "\n  " "\n\t" "\r\n  " " ; note\n  " " ; E 0 fake\n\t"]
              pick (fn [xs] (.choice rng xs))
              nrand 16]
          (dotimes [idx nrand]
            (let [s1 (pick seps)
                  s2 (pick seps)
                  s3 (pick seps)
                  k1 (.randint rng 1 50)
                  k2 (.randint rng 1 50)
                  has-str? (pick [true false])
                  two-lvl? (pick [true false])
                  str-expr (if has-str? (str "(string-length \"a\\nb\\\\c\\t" k1 "\")") (str k1))
                  a-src (str "(ns m.a (:export [pick addk]))\n"
                             "(defn pick [x :any y :any] :any" s1 "x" s2 "y)\n"
                             "(defn addk [z :i64] :i64" s3 "(+ z " str-expr "))\n")
                  b-src (if two-lvl?
                          (str "(ns m.b (:require [m.a :as a]) (:export [wrap]))\n"
                               "(defn wrap [u :i64 v :i64] :i64" s2 "(+ (a/pick u (a/addk v)) 0))\n")
                          (str "(ns m.b (:require [m.a :as a]) (:export [wrap]))\n"
                               "(defn wrap [u :i64 v :i64] :i64" s1 "(a/pick u (a/addk v)))\n"))
                  e-src (str "(ns m.e (:require [m.b :as b]) (:export [main]))\n"
                             "(defn main [] :i64 (+ (b/wrap " k1 " " k2 ") (b/wrap " k2 " " k1 ")))\n")
                  files [["m.a" "m/a.kotoba" a-src]
                         ["m.b" "m/b.kotoba" b-src]
                         ["m.e" "m/e.kotoba" e-src]]]
              (compile-pair! compiler target (.joinpath root (str "rand-" idx)) "m/e.kotoba" files)))
          (println (str "PASS randomized multi-module graph check (" nrand "/" nrand " byte-identical)")))))
    (println "PASS_KSEEDO1_ELINE_ESCAPE")))

(when (some #(or (= % "check-kseedo1-eline-escape.cljc") (str/ends-with? % "/check-kseedo1-eline-escape.cljc")) sys/argv)
  (let [args *command-line-args*
        compiler (u/opt args "--compiler")
        target (or (u/opt args "--target") "aarch64-macos")
        out (or (u/opt args "--output") (sys/exit "--output is required"))]
    (when-not compiler (sys/exit "--compiler is required"))
    (main compiler target out)))
