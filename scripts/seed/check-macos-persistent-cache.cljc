;; KOTOBA-1063 live cross-process test matrix for the KPC1 persistent cache.
;; Runs against a built amu-cli.macho (default: built scratch image via --cli).
;; Host-only observer; every compiler, cache, and artifact runs as native Mach-O.
;; Run: basilisp run -p scripts/seed scripts/seed/check-macos-persistent-cache.cljc -- --cli PATH --output DIR
(ns check-macos-persistent-cache
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import concurrent.futures hashlib operator os pathlib re shutil stat subprocess sys time))

(defn- sha256-bytes [b] (.hexdigest (hashlib/sha256 b)))
(defn- sha256-file [p] (sha256-bytes (.read_bytes p)))

(defn- run-cmd [args & {:keys [cwd expect timeout] :or {expect 0 timeout 120}}]
  (let [t0 (time/perf_counter_ns)
        p (subprocess/run (python/list (map str args)) **
                          :cwd (when cwd (str cwd))
                          :env (python/dict {"PATH" "/nonexistent"})
                          :capture_output true :timeout timeout)
        dt (/ (- (time/perf_counter_ns) t0) 1e6)
        out (.decode (.-stdout p) "utf-8" "replace")
        err (.decode (.-stderr p) "utf-8" "replace")]
    (when (some? expect)
      (u/chk (= expect (.-returncode p))
             (str "rc=" (.-returncode p) " expected=" expect " args=" (vec args) "\nout=" out "\nerr=" err)))
    (u/pydict "rc" (.-returncode p) "out" out "err" err "ms" dt)))

(defn- cache-status [out]
  (let [m (re/search "cache=([a-z-]+) key=([0-9a-f]*)" out)]
    (when m [(.group m 1) (.group m 2)])))

(defn- verify-and-run [cli out-bin expect-stdout]
  (run-cmd ["/usr/bin/codesign" "--verify" "--strict" out-bin])
  (let [r (run-cmd [out-bin])]
    (u/chk (= (str expect-stdout "\n") (u/geti r "out"))
           (str "wrong runtime output: " (u/geti r "out") " expected: " expect-stdout))))

(defn- write-project61 [dir & {:keys [leaf-add caller-start extra-m01 move-to-m02]
                               :or {leaf-add 1 caller-start 0 extra-m01 "" move-to-m02 ""}}]
  (.mkdir dir ** :parents true :exist_ok true)
  (doseq [i (range 60)]
    (let [extra (cond (= i 1) extra-m01 (= i 2) move-to-m02 :else "")
          body (if (zero? i)
                 (str "(ns m00 (:export [f00]))\n(defn f00 [x :i64] :i64 (+ x " leaf-add "))\n")
                 (str "(ns m" (python/format i "02d")
                      " (:require [m" (python/format (dec i) "02d") " :as p])"
                      " (:export [f" (python/format i "02d") "]))\n"
                      extra
                      "(defn f" (python/format i "02d") " [x :i64] :i64 (+ (p/f"
                      (python/format (dec i) "02d") " x) 1))\n"))]
      (.write_text (.joinpath dir (str "m" (python/format i "02d") ".kotoba")) body)))
  (let [entry (.joinpath dir "app.kotoba")]
    (.write_text entry (str "(ns app (:require [m59 :as p]) (:export [main]))\n"
                            "(defn main [] :i64 (p/f59 " caller-start "))\n"))
    entry))

(defn- write-ksl2 [proj-dir entry ksl-path]
  (let [files (python/sorted (python/list (.glob proj-dir "*.kotoba")) ** :key #(.-name %))
        lines (python/list ["KSL2" (str "entry " (.resolve entry))])]
    (doseq [f files]
      (.append lines (str "module " (.-stem f) " " (.resolve f))))
    (doseq [f files]
      (.append lines (str "file " (sha256-file f) " " (.resolve f))))
    (.write_text ksl-path (str (str/join "\n" lines) "\n"))
    ksl-path))

(defn- patch-kpc-header [path field new-val & {:keys [rehash] :or {rehash true}}]
  (let [raw (.read_bytes path)
        sep (.index raw (.encode "\n---\n"))
        hdr (.decode (subs raw 0 (inc sep)))
        payload (subs raw (+ sep 5))
        lines (str/split-lines hdr)
        updated (python/list)]
    (doseq [ln lines]
      (cond
        (str/starts-with? ln (str field " ")) (.append updated (str field " " new-val))
        (and rehash (str/starts-with? ln "header-sha256 ")) nil
        :else (.append updated ln)))
    (let [body (str (str/join "\n" updated) "\n")
          final-hdr (if rehash
                      (str body "header-sha256 " (sha256-bytes (.encode body)) "\n---\n")
                      (str (str/join "\n" (for [ln lines] (if (str/starts-with? ln (str field " ")) (str field " " new-val) ln))) "\n---\n"))]
      (.write_bytes path (operator/add (.encode final-hdr) payload)))))

(defn- main [cli-path out-dir]
  (let [cli (.resolve cli-path)
        out (.resolve out-dir)
        _ (.mkdir out ** :parents true :exist_ok false)
        results (u/pydict)]
    (println "KOTOBA-1063 test matrix using CLI:" (str cli))

    ;; ---- 1. Single-file fresh vs hit, domain separation, profile invalidation, cold bypass, output preservation ----
    (let [sdir (.joinpath out "single")
          _ (.mkdir sdir)
          src (.joinpath sdir "hello.kotoba")
          cache (.joinpath sdir "cache")
          _ (.write_text src "(ns hello (:export [main]))\n(defn main [] :i64 (+ 40 2))\n")
          fresh (.joinpath sdir "fresh")
          c1 (.joinpath sdir "c1")
          c2 (.joinpath sdir "c2")
          ci1 (.joinpath sdir "ci1")
          byp (.joinpath sdir "bypass")
          cmd1 (.joinpath sdir "cmd1")
          r-fresh (run-cmd [cli "compile" src "-o" fresh])
          r-c1 (run-cmd [cli "compile" src "-o" c1 "--cache-dir" cache "--cache-stats"])
          r-c2 (run-cmd [cli "compile" src "-o" c2 "--cache-dir" cache "--cache-stats"])
          r-ci (run-cmd [cli "compile" src "-o" ci1 "--cache-dir" cache "--cache-domain" "ci" "--cache-stats"])
          r-byp (run-cmd [cli "compile" src "-o" byp "--cache-dir" cache "--no-cache" "--cache-stats"])
          r-cmd (run-cmd [cli "compile" src "--runtime-profile" "amu-command" "-o" cmd1 "--cache-dir" cache "--cache-stats"])
          [s1 k1] (cache-status (u/geti r-c1 "out"))
          [s2 k2] (cache-status (u/geti r-c2 "out"))
          [sci kci] (cache-status (u/geti r-ci "out"))
          [sbyp _] (cache-status (u/geti r-byp "out"))
          [scmd kcmd] (cache-status (u/geti r-cmd "out"))]
      (u/chk (= s1 "miss-store") (str "expected miss-store, got " s1))
      (u/chk (= s2 "hit") (str "expected hit, got " s2))
      (u/chk (= k1 k2))
      (u/chk (= sci "miss-store") "ci domain must not hit user domain")
      (u/chk (not= kci k1) "ci key must differ from user key")
      (u/chk (= sbyp "bypass"))
      (u/chk (= scmd "miss-store") "profile mismatch must miss")
      (u/chk (not= kcmd k1))
      (u/chk (= (sha256-file fresh) (sha256-file c1) (sha256-file c2) (sha256-file ci1) (sha256-file byp)))
      (doseq [b [c1 c2 ci1 byp]] (verify-and-run cli b "42"))
      (run-cmd ["/usr/bin/codesign" "--verify" "--strict" cmd1])
      (run-cmd [cmd1] :expect 42)
      ;; Permissions check: cache root & domain subdirs must be 0700, entries 0600
      (u/chk (= 0700 (stat/S_IMODE (.-st_mode (.stat cache)))))
      (u/chk (= 0700 (stat/S_IMODE (.-st_mode (.stat (.joinpath cache "user-v1"))))))
      (u/chk (= 0700 (stat/S_IMODE (.-st_mode (.stat (.joinpath cache "ci-v1"))))))
      (doseq [f (python/list (.glob (.joinpath cache "user-v1") "*.kpc"))]
        (u/chk (= 0600 (stat/S_IMODE (.-st_mode (.stat f))))))
      ;; Existing output preserved on cache hit
      (let [old-sha (sha256-file c2)
            r-dup (run-cmd [cli "compile" src "-o" c2 "--cache-dir" cache "--cache-stats"] :expect 1)]
        (u/chk (str/includes? (u/geti r-dup "err") "EOUTPUT"))
        (u/chk (= old-sha (sha256-file c2))))
      ;; Cold bypass into nonexistent dir must NOT create it
      (let [nocache-dir (.joinpath sdir "never-created")
            byp2 (.joinpath sdir "bypass2")
            _ (run-cmd [cli "compile" src "-o" byp2 "--cache-dir" nocache-dir "--no-cache" "--cache-stats"])]
        (u/chk (not (.exists nocache-dir)) "--no-cache must not create cache dir"))
      (println "PASS single-file + domain + profile + bypass + perms + existing-output"))

    ;; ---- 2. Edit matrix (leaf, caller, type/sig, mutually recursive SCC, move, delete) ----
    (let [edir (.joinpath out "edits")
          _ (.mkdir edir)
          cache (.joinpath edir "cache")
          src (.joinpath edir "prog.kotoba")
          run-case (fn [label body expect-out expect-status]
                     (.write_text src body)
                     (let [bin (.joinpath edir label)
                           ref (.joinpath edir (str label "-fresh"))
                           r (run-cmd [cli "compile" src "-o" bin "--cache-dir" cache "--cache-stats"])
                           _ (run-cmd [cli "compile" src "-o" ref])
                           [st k] (cache-status (u/geti r "out"))]
                       (u/chk (= st expect-status) (str label ": got " st " want " expect-status))
                       (u/chk (= (sha256-file bin) (sha256-file ref)) (str label " byte mismatch"))
                       (verify-and-run cli bin expect-out)
                       k))]
      (let [k0 (run-case "scc-base" "(ns t (:export [main]))\n(defn- even? [n :i64] :bool (if (= n 0) true (odd? (- n 1))))\n(defn- odd? [n :i64] :bool (if (= n 0) false (even? (- n 1))))\n(defn main [] :i64 (if (even? 6) 10 20))\n" "10" "miss-store")
            _ (run-case "scc-repeat" "(ns t (:export [main]))\n(defn- even? [n :i64] :bool (if (= n 0) true (odd? (- n 1))))\n(defn- odd? [n :i64] :bool (if (= n 0) false (even? (- n 1))))\n(defn main [] :i64 (if (even? 6) 10 20))\n" "10" "hit")
            k1 (run-case "scc-edit" "(ns t (:export [main]))\n(defn- even? [n :i64] :bool (if (= n 0) false (odd? (- n 1))))\n(defn- odd? [n :i64] :bool (if (= n 0) true (even? (- n 1))))\n(defn main [] :i64 (if (even? 6) 10 20))\n" "20" "miss-store")
            k2 (run-case "sig-edit" "(ns t (:export [main]))\n(defn- h [x :i64 y :i64] :i64 (+ x y))\n(defn main [] :i64 (h 3 4))\n" "7" "miss-store")
            k3 (run-case "dead-add" "(ns t (:export [main]))\n(defn- dead [] :i64 99)\n(defn- h [x :i64 y :i64] :i64 (+ x y))\n(defn main [] :i64 (h 3 4))\n" "7" "miss-store")
            k4 (run-case "dead-del" "(ns t (:export [main]))\n(defn- h [x :i64 y :i64] :i64 (+ x y))\n(defn main [] :i64 (h 3 4))\n" "7" "hit")]
        (u/chk (= k2 k4) "delete restoring prior source matches prior key")
        (u/chk (not= k0 k1))
        (u/chk (not= k2 k3)))
      (println "PASS edit-matrix (SCC, repeat, signature, add, delete)"))

    ;; ---- 3. Rejected changes (0 artifacts, 0 cache hits even when warm) ----
    (let [rdir (.joinpath out "rejected")
          _ (.mkdir rdir)
          cache (.joinpath rdir "cache")
          good (.joinpath rdir "good.kotoba")
          _ (.write_text good "(ns g (:export [main]))\n(defn main [] :i64 7)\n")
          _ (run-cmd [cli "compile" good "-o" (.joinpath rdir "warm") "--cache-dir" cache "--cache-stats"])
          bad-cases [["syntax" "(ns b (:export [main]))\n(defn main [] :i64 (+\n"]
                     ["type" "(ns b (:export [main]))\n(defn main [] :i64 true)\n"]
                     ["abi" "(ns b (:export [main]))\n(defn main [x :i64] :i64 x)\n"]]]
      (doseq [[label body] bad-cases]
        (let [bf (.joinpath rdir (str label ".kotoba"))
              bo (.joinpath rdir (str label ".out"))
              _ (.write_text bf body)
              r (run-cmd [cli "compile" bf "-o" bo "--cache-dir" cache "--cache-stats"] :expect 1)]
          (u/chk (not (.exists bo)) (str "rejected case produced artifact: " label))
          (u/chk (nil? (cache-status (u/geti r "out"))) (str "rejected case hit cache: " label))))
      (println "PASS rejected-edits (syntax, type, ABI -> 0 artifacts, 0 hits)"))

    ;; ---- 4. Tamper / corruption auto-regeneration ----
    (let [tdir (.joinpath out "tamper")
          _ (.mkdir tdir)
          src (.joinpath tdir "t.kotoba")
          _ (.write_text src "(ns t (:export [main]))\n(defn main [] :i64 99)\n")
          cache (.joinpath tdir "cache")
          ref (.joinpath tdir "ref")
          _ (run-cmd [cli "compile" src "-o" ref])
          ref-sha (sha256-file ref)
          _ (run-cmd [cli "compile" src "-o" (.joinpath tdir "init") "--cache-dir" cache "--cache-stats"])
          entry (first (python/list (.glob (.joinpath cache "user-v1") "*.kpc")))
          orig (.read_bytes entry)
          cases [["flip-payload" (fn [p] (let [b (python/bytearray orig) idx (dec (python/len b))] (operator/setitem b idx (bit-xor (operator/getitem b idx) 1)) (.write_bytes p (python/bytes b))))]
                 ["flip-header" (fn [p] (let [b (python/bytearray orig)] (operator/setitem b 10 (bit-xor (operator/getitem b 10) 1)) (.write_bytes p (python/bytes b))))]
                 ["truncate" (fn [p] (.write_bytes p (subs orig 0 120)))]
                 ["forged-domain" (fn [p] (patch-kpc-header p "domain" "ci-v1"))]
                 ["forged-compiler" (fn [p] (patch-kpc-header p "compiler" (.hexdigest (hashlib/sha256 (.encode "evil")))))]
                 ["forged-packager" (fn [p] (patch-kpc-header p "packager" (.hexdigest (hashlib/sha256 (.encode "evil")))))]
                 ["forged-defcid" (fn [p] (patch-kpc-header p "defcid" (str "defcid-v2:" (.hexdigest (hashlib/sha256 (.encode "fake"))))))]
                 ["forged-pre-opt2-inline" (fn [p] (patch-kpc-header p "inline" (.hexdigest (hashlib/sha256 (.encode "t2-default-v1:xtry=65536")))))]
                 ["expired-ttl" (fn [p] (patch-kpc-header p "expires" "1"))]
                 ["future-skew" (fn [p] (patch-kpc-header p "created" "4102444800"))]]]
      (doseq [[label mutate] cases]
        (.write_bytes entry orig)
        (mutate entry)
        (let [ob (.joinpath tdir label)
              r (run-cmd [cli "compile" src "-o" ob "--cache-dir" cache "--cache-stats"])
              [st _] (cache-status (u/geti r "out"))]
          (u/chk (= st "corrupt-regen") (str label " got " st " err=" (u/geti r "err")))
          (u/chk (= ref-sha (sha256-file ob)) (str label " rebuilt wrong bytes"))
          (verify-and-run cli ob "99")))
      (println "PASS tamper/corruption/expiry/skew auto-regen (10/10)"))

    ;; ---- 5. Permission & symlink refusal ----
    (let [sdir (.joinpath out "security")
          _ (.mkdir sdir)
          src (.joinpath sdir "s.kotoba")
          _ (.write_text src "(ns s (:export [main]))\n(defn main [] :i64 55)\n")
          ;; 0755 loose cache dir
          loose (.joinpath sdir "loose")
          _ (.mkdir loose ** :mode 0755)
          _ (os/chmod loose 0755)
          r-loose (run-cmd [cli "compile" src "-o" (.joinpath sdir "o-loose") "--cache-dir" loose "--cache-stats"])
          [st-loose _] (cache-status (u/geti r-loose "out"))
          _ (u/chk (= st-loose "insecure") (str "loose dir got " st-loose))
          _ (u/chk (= 0755 (stat/S_IMODE (.-st_mode (.stat loose)))) "must not chmod loose dir")
          ;; symlink cache dir
          real-dir (.joinpath sdir "real")
          _ (.mkdir real-dir ** :mode 0700)
          sym-dir (.joinpath sdir "symdir")
          _ (.symlink_to sym-dir real-dir)
          r-sym (run-cmd [cli "compile" src "-o" (.joinpath sdir "o-sym") "--cache-dir" sym-dir "--cache-stats"])
          [st-sym _] (cache-status (u/geti r-sym "out"))
          _ (u/chk (= st-sym "insecure") (str "symlink dir got " st-sym))
          ;; symlink cache entry inside valid 0700 dir
          good-cache (.joinpath sdir "good-cache")
          _ (run-cmd [cli "compile" src "-o" (.joinpath sdir "o-init") "--cache-dir" good-cache "--cache-stats"])
          entry (first (python/list (.glob (.joinpath good-cache "user-v1") "*.kpc")))
          decoy (.joinpath sdir "decoy")
          _ (.write_bytes decoy (.read_bytes entry))
          _ (.unlink entry)
          _ (.symlink_to entry decoy)
          r-ent (run-cmd [cli "compile" src "-o" (.joinpath sdir "o-ent") "--cache-dir" good-cache "--cache-stats"])
          [st-ent _] (cache-status (u/geti r-ent "out"))
          _ (u/chk (= st-ent "corrupt-regen") (str "symlink entry got " st-ent))
          (verify-and-run cli (.joinpath sdir "o-ent") "55")]
      (println "PASS security (0755 loose dir, symlink dir, symlink entry refused)"))

    ;; ---- 6. Concurrency stress (8 parallel processes) ----
    (let [cdir (.joinpath out "conc")
          _ (.mkdir cdir)
          src (.joinpath cdir "c.kotoba")
          cache (.joinpath cdir "cache")
          _ (.write_text src "(ns c (:export [main]))\n(defn main [] :i64 (+ 10 20))\n")
          ref (.joinpath cdir "ref")
          _ (run-cmd [cli "compile" src "-o" ref])
          ref-sha (sha256-file ref)
          worker (fn [i]
                   (let [ob (.joinpath cdir (str "out-" i))
                         r (run-cmd [cli "compile" src "-o" ob "--cache-dir" cache "--cache-stats"])]
                     (u/chk (= ref-sha (sha256-file ob)))
                     (first (cache-status (u/geti r "out")))))]
      (with [pool (concurrent.futures/ThreadPoolExecutor ** :max_workers 8)]
        (let [statuses (python/list (.map pool worker (range 8)))
              sset (set statuses)
              stores (count (filter #(= % "miss-store") statuses))]
          (u/chk (every? #{"miss-store" "contended" "hit"} statuses)
                 (str "unexpected concurrency-8 status (must have 0 insecure): " statuses))
          (u/chk (>= stores 1) (str "expected at least 1 miss-store in concurrency-8: " statuses))
          (println "PASS concurrency-8 statuses:" (str statuses))))
      (let [tmps (python/list (.glob (.joinpath cache "user-v1") "tmp-*"))]
        (u/chk (= 0 (count tmps)) (str "stale tmp files left: " tmps)))
      ;; Follow-up must be a clean hit!
      (let [r-after (run-cmd [cli "compile" src "-o" (.joinpath cdir "after") "--cache-dir" cache "--cache-stats"])
            [sa _] (cache-status (u/geti r-after "out"))]
        (u/chk (= sa "hit") (str "post-concurrency got " sa))))

    ;; ---- 7. 61-module project (edits, lock mismatch, fresh vs cached timing) ----
    (let [pdir (.joinpath out "proj61")
          src-dir (.joinpath pdir "src")
          cache (.joinpath pdir "cache")
          entry (write-project61 src-dir)
          ksl (write-ksl2 src-dir entry (.joinpath pdir "proj.ksl"))
          b-fresh (.joinpath pdir "fresh")
          b-sp-cold (.joinpath pdir "sp-cold")
          b-sp-warm (.joinpath pdir "sp-warm")
          b-sl-cold (.joinpath pdir "sl-cold")
          b-sl-warm (.joinpath pdir "sl-warm")
          r-fresh (run-cmd [cli "compile" entry "--source-lock" ksl "-o" b-fresh])
          r-sl-cold (run-cmd [cli "compile" entry "--source-lock" ksl "-o" b-sl-cold "--cache-dir" cache "--cache-stats"])
          r-sl-warm (run-cmd [cli "compile" entry "--source-lock" ksl "-o" b-sl-warm "--cache-dir" cache "--cache-stats"])
          r-sp-cold (run-cmd [cli "compile" entry "--source-path" src-dir "-o" b-sp-cold "--cache-dir" cache "--cache-stats"])
          r-sp-warm (run-cmd [cli "compile" entry "--source-path" src-dir "-o" b-sp-warm "--cache-dir" cache "--cache-stats"])]
      (u/chk (= "miss-store" (first (cache-status (u/geti r-sl-cold "out")))))
      (u/chk (= "hit" (first (cache-status (u/geti r-sl-warm "out")))))
      (u/chk (= "hit" (first (cache-status (u/geti r-sp-warm "out")))))
      (u/chk (= (sha256-file b-fresh) (sha256-file b-sl-cold) (sha256-file b-sl-warm)
                (sha256-file b-sp-cold) (sha256-file b-sp-warm)))
      (verify-and-run cli b-sl-warm "60")
      (println (str "BENCH 61-mod (--source-lock): fresh=" (python/format (u/geti r-fresh "ms") ".2f")
                    "ms cold=" (python/format (u/geti r-sl-cold "ms") ".2f")
                    "ms warm-hit=" (python/format (u/geti r-sl-warm "ms") ".2f") "ms"))
      (println (str "BENCH 61-mod (--source-path): cold=" (python/format (u/geti r-sp-cold "ms") ".2f")
                    "ms warm-hit=" (python/format (u/geti r-sp-warm "ms") ".2f") "ms"))
      (println (str "KOTOBA-988 <50ms met? " (< (u/geti r-sl-warm "ms") 50.0)
                    " (honest end-to-end wall clock incl. mc-pinned? SHA-256 + lock staging)"))
      ;; Leaf edit
      (let [e2 (write-project61 src-dir :leaf-add 2)
            ksl2 (write-ksl2 src-dir e2 (.joinpath pdir "proj-leaf.ksl"))
            bl (.joinpath pdir "leaf")
            rl (run-cmd [cli "compile" e2 "--source-lock" ksl2 "-o" bl "--cache-dir" cache "--cache-stats"])]
        (u/chk (= "miss-store" (first (cache-status (u/geti rl "out")))))
        (verify-and-run cli bl "61")
        ;; Lock mismatch (stale ksl against edited leaf!) -> 0 artifacts, 0 hits!
        (let [bad-out (.joinpath pdir "lock-mismatch")
              rb (run-cmd [cli "compile" e2 "--source-lock" ksl "-o" bad-out "--cache-dir" cache "--cache-stats"] :expect 1)]
          (u/chk (not (.exists bad-out)) "lock mismatch must produce 0 artifacts")
          (u/chk (nil? (cache-status (u/geti rb "out"))) "lock mismatch must produce 0 hits")))
      ;; Definition move (m01 -> m02)
      (let [e-a (write-project61 src-dir :extra-m01 "(defn- moved [] :i64 1)\n")
            ksl-a (write-ksl2 src-dir e-a (.joinpath pdir "proj-move-a.ksl"))
            ra (run-cmd [cli "compile" e-a "--source-lock" ksl-a "-o" (.joinpath pdir "move-a") "--cache-dir" cache "--cache-stats"])
            e-b (write-project61 src-dir :move-to-m02 "(defn- moved [] :i64 1)\n")
            ksl-b (write-ksl2 src-dir e-b (.joinpath pdir "proj-move-b.ksl"))
            rb (run-cmd [cli "compile" e-b "--source-lock" ksl-b "-o" (.joinpath pdir "move-b") "--cache-dir" cache "--cache-stats"])]
        (u/chk (= "miss-store" (first (cache-status (u/geti ra "out")))))
        (u/chk (= "miss-store" (first (cache-status (u/geti rb "out")))))
        (verify-and-run cli (.joinpath pdir "move-b") "60"))
      ;; Caller edit
      (let [e-c (write-project61 src-dir :caller-start 5)
            ksl-c (write-ksl2 src-dir e-c (.joinpath pdir "proj-caller.ksl"))
            rc (run-cmd [cli "compile" e-c "--source-lock" ksl-c "-o" (.joinpath pdir "caller") "--cache-dir" cache "--cache-stats"])]
        (u/chk (= "miss-store" (first (cache-status (u/geti rc "out")))))
        (verify-and-run cli (.joinpath pdir "caller") "65"))
      (println "PASS 61-module project (fresh/cold/warm, leaf/move/caller edit, lock mismatch)"))

    ;; ---- 8. Cross-target compile --target wasm32 --cache-dir ----
    (let [xdir (.joinpath out "cross")
          _ (.mkdir xdir)
          src (.joinpath xdir "w.kotoba")
          cache (.joinpath xdir "cache")
          _ (.write_text src "(ns w (:export [main]))\n(defn main [] :i64 123)\n")
          w1 (.joinpath xdir "w1.wasm")
          w2 (.joinpath xdir "w2.wasm")
          wci (.joinpath xdir "wci.wasm")
          r1 (run-cmd [cli "compile" src "--target" "internal-wasm32" "-o" w1 "--cache-dir" cache "--cache-stats"])
          r2 (run-cmd [cli "compile" src "--target" "internal-wasm32" "-o" w2 "--cache-dir" cache "--cache-stats"])
          rci (run-cmd [cli "compile" src "--target" "internal-wasm32" "-o" wci "--cache-dir" cache "--cache-domain" "ci" "--cache-stats"])]
      (u/chk (= "miss-store" (first (cache-status (u/geti r1 "out")))))
      (u/chk (= "hit" (first (cache-status (u/geti r2 "out")))))
      (u/chk (= "miss-store" (first (cache-status (u/geti rci "out")))))
      (u/chk (= (sha256-file w1) (sha256-file w2) (sha256-file wci)))
      (println "PASS cross-target wasm32 KPC1 cache + domain separation"))

    ;; ---- 9. Non-ASCII (Japanese) namespace, file, folder, and function names: cold and warm cache ----
    (let [udir (.joinpath out "unicode-ns")
          _ (.mkdir udir)
          cache (.joinpath udir "cache")
          s1 (.joinpath udir "入口.kotoba")
          _ (.write_text s1 "(ns 日本 (:export [main]))\n(defn- 値 [] :i64 1)\n(defn main [] :i64 (値))\n")
          b-nc (.joinpath udir "u-nc")
          b-c1 (.joinpath udir "u-c1")
          b-c2 (.joinpath udir "u-c2")
          rnc (run-cmd [cli "compile" s1 "-o" b-nc "--no-cache"])
          rc1 (run-cmd [cli "compile" s1 "-o" b-c1 "--cache-dir" cache "--cache-stats"])
          rc2 (run-cmd [cli "compile" s1 "-o" b-c2 "--cache-dir" cache "--cache-stats"])
          rr (run-cmd [cli "run" s1 "--cache-dir" cache])
          _ (run-cmd [cli "check" s1 "--cache-dir" cache])]
      (u/chk (= "miss-store" (first (cache-status (u/geti rc1 "out")))))
      (u/chk (= "hit" (first (cache-status (u/geti rc2 "out")))))
      (u/chk (= (sha256-file b-nc) (sha256-file b-c1) (sha256-file b-c2)))
      (u/chk (= "1\n" (u/geti rr "out")))
      (verify-and-run cli b-c2 "1")
      (let [pdir (.joinpath udir "道具")
            mdir (.joinpath pdir "m")
            _ (.mkdir mdir ** :parents true)
            _ (.write_text (.joinpath mdir "計算.kotoba") "(ns m.計算 (:export [足す]))\n(defn 足す [x :i64] :i64 (+ x 1))\n")
            entry (.joinpath pdir "開始.kotoba")
            _ (.write_text entry "(ns 計算入口 (:require [m.計算 :as k]) (:export [main]))\n(defn main [] :i64 (k/足す 6))\n")
            pb-nc (.joinpath udir "p-nc")
            pb-c1 (.joinpath udir "p-c1")
            pb-c2 (.joinpath udir "p-c2")
            prnc (run-cmd [cli "compile" entry "--source-path" pdir "-o" pb-nc "--no-cache"])
            prc1 (run-cmd [cli "compile" entry "--source-path" pdir "-o" pb-c1 "--cache-dir" cache "--cache-stats"])
            prc2 (run-cmd [cli "compile" entry "--source-path" pdir "-o" pb-c2 "--cache-dir" cache "--cache-stats"])
            prr (run-cmd [cli "run" entry "--source-path" pdir "--cache-dir" cache])
            _ (run-cmd [cli "check" entry "--source-path" pdir "--cache-dir" cache])]
        (u/chk (= "miss-store" (first (cache-status (u/geti prc1 "out")))))
        (u/chk (= "hit" (first (cache-status (u/geti prc2 "out")))))
        (u/chk (= (sha256-file pb-nc) (sha256-file pb-c1) (sha256-file pb-c2)))
        (u/chk (= "7\n" (u/geti prr "out")))
        (verify-and-run cli pb-c2 "7"))
      (println "PASS non-ASCII namespace/file/folder/function names (cold and warm cache)"))

    ;; ---- 10. Non-ASCII identifiers without a normal "(ns " header (cold, warm, --no-cache) ----
    (let [ndir (.joinpath out "unicode-no-ns")
          _ (.mkdir ndir)
          cache (.joinpath ndir "cache")
          cases [["e-param" "(defn- f [é :i64] :i64 (+ é 1))\n(defn main [] :i64 (f 1))\n" "2"]
                 ["jp-param" "(defn- f [日本 :i64] :i64 (* 日本 2))\n(defn main [] :i64 (f 3))\n" "6"]
                 ["jp-fn" "(defn- f日 [x :i64] :i64 (+ x 4))\n(defn main [] :i64 (f日 5))\n" "9"]
                 ["ns-tab" "(ns\tq (:export [main]))\n(defn- f [é :i64] :i64 (+ é 1))\n(defn main [] :i64 (f 6))\n" "7"]
                 ["ns-nl" "(ns\n q (:export [main]))\n(defn- f [日本 :i64] :i64 (+ 日本 1))\n(defn main [] :i64 (f 7))\n" "8"]]]
      (doseq [[label src-text want] cases]
        (let [sf (.joinpath ndir (str label ".kotoba"))
              _ (.write_text sf src-text)
              b-nc (.joinpath ndir (str label "-nc"))
              b-c1 (.joinpath ndir (str label "-c1"))
              b-c2 (.joinpath ndir (str label "-c2"))
              _ (run-cmd [cli "compile" sf "-o" b-nc "--no-cache"])
              rc1 (run-cmd [cli "compile" sf "-o" b-c1 "--cache-dir" cache "--cache-stats"])
              rc2 (run-cmd [cli "compile" sf "-o" b-c2 "--cache-dir" cache "--cache-stats"])
              rr (run-cmd [cli "run" sf "--cache-dir" cache])
              _ (run-cmd [cli "check" sf "--cache-dir" cache])]
          (u/chk (= "miss-store" (first (cache-status (u/geti rc1 "out")))))
          (u/chk (= "hit" (first (cache-status (u/geti rc2 "out")))))
          (u/chk (= (sha256-file b-nc) (sha256-file b-c1) (sha256-file b-c2)))
          (u/chk (= (str want "\n") (u/geti rr "out")))
          (verify-and-run cli b-c2 want)))
      (println "PASS non-ASCII identifiers without normal '(ns ' header"))

    (println "PASS_KOTOBA_1063_PERSISTENT_CACHE" (sha256-file cli))))

(let [args *command-line-args*
      cli-arg (or (u/opt args "--cli") (sys/exit "--cli is required"))
      out-arg (or (u/opt args "--output") (sys/exit "--output is required"))]
  (main (pathlib/Path cli-arg) (pathlib/Path out-arg)))
