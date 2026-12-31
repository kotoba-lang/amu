;; KOTOBA-1083: live cross-process test matrix for the Linux x86-64 KPC1 persistent cache.
;; Host-only observer; every compiler, cache, and artifact runs as native Linux x86-64 ELF.
;; Run: basilisp run -p scripts/seed scripts/seed/check-linux-persistent-cache.cljc -- --amu PATH --output DIR
(ns check-linux-persistent-cache
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import concurrent.futures hashlib operator os pathlib re shutil stat subprocess sys time))

(defn- sha256-bytes [b] (.hexdigest (hashlib/sha256 b)))
(defn- sha256-file [p] (sha256-bytes (.read_bytes p)))

(defn- run-cmd [args & {:keys [cwd env expect timeout] :or {expect 0 timeout 120}}]
  (let [t0 (time/perf_counter_ns)
        use-env (or env (python/dict {"PATH" "/usr/bin:/bin" "LANG" "C"}))
        p (subprocess/run (python/list (map str args)) **
                          :cwd (when cwd (str cwd)) :env use-env :capture_output true :timeout timeout)
        dt (/ (- (time/perf_counter_ns) t0) 1e6)
        out (.decode (.-stdout p) "utf-8" "replace")
        err (.decode (.-stderr p) "utf-8" "replace")]
    (when (some? expect)
      (u/chk (= expect (.-returncode p))
             (str "rc=" (.-returncode p) " expected=" expect " args=" (vec args) "\nout=" out "\nerr=" err)))
    (u/pydict "rc" (.-returncode p) "out" out "err" err "ms" dt)))

(defn- cache-status [out]
  (let [m (re/search "cache=([a-z-]+)(?: reason=([a-z-]+))?(?: key=([0-9a-f]*))?" out)]
    (when m [(.group m 1) (or (.group m 3) (.group m 2) "")])))

(defn- run-bin [out-bin expect-stdout]
  (u/chk (os/access out-bin os/X_OK) (str "output not executable: " out-bin))
  (let [r (run-cmd [out-bin] :env (python/dict {"PATH" "/nonexistent"}))]
    (u/chk (= (str expect-stdout "\n") (u/geti r "out"))
           (str "wrong stdout: " (u/geti r "out") " want: " expect-stdout))))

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
    (doseq [f files] (.append lines (str "module " (.-stem f) " " (.resolve f))))
    (doseq [f files] (.append lines (str "file " (sha256-file f) " " (.resolve f))))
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
      (cond (str/starts-with? ln (str field " ")) (.append updated (str field " " new-val))
            (and rehash (str/starts-with? ln "header-sha256 ")) nil
            :else (.append updated ln)))
    (let [body (str (str/join "\n" updated) "\n")
          final-hdr (if rehash
                      (str body "header-sha256 " (sha256-bytes (.encode body)) "\n---\n")
                      (str (str/join "\n" (for [ln lines]
                                            (if (str/starts-with? ln (str field " "))
                                              (str field " " new-val) ln))) "\n---\n"))]
      (.write_bytes path (operator/add (.encode final-hdr) payload)))))

(defn- check-inline-meta-parity []
  (let [s75 (.read_text (.joinpath u/root "seed/75-x86_64-static.kotoba"))
        kpc (.read_text (.joinpath u/root "seed/kpc-core.kotoba"))
        s41 (.read_text (.joinpath u/root "seed/41-a64gen.kotoba"))
        m75 (re/search "\\(def XS-INLINE-META \"([^\"]+)\"\\)" s75)
        mkp (re/search "\\(def KPC-INLINE-META-DEFAULT \"([^\"]+)\"\\)" kpc)
        grab (fn [k] (let [m (re/search (str "\\(def " k " (\\d+)\\)") s41)]
                       (u/chk (some? m) (str "missing " k " in seed/41-a64gen.kotoba"))
                       (.group m 1)))
        live (str "opt2_d4:depth=" (grab "t2-xdepth-max") ",tries=" (grab "t2-xtry-max")
                  ",kept=" (grab "t2-xkept-max") ",words=" (grab "t2-xwords-max")
                  ",cost=" (grab "t2-xcost-max"))]
    (u/chk (and (some? m75) (some? mkp)) "inline meta constants missing")
    (u/chk (= (.group m75 1) (.group mkp 1) live)
           (str "inline meta mismatch: s75=" (.group m75 1) " kpc=" (.group mkp 1) " live=" live))
    (println "PASS inline-meta constant parity:" live)))

(defn- main [amu-path out-dir]
  (let [amu (.resolve amu-path)
        out (.resolve out-dir)
        _ (.mkdir out ** :parents true :exist_ok false)]
    (println "KOTOBA-1083 Linux cache matrix using:" (str amu))
    (check-inline-meta-parity)

    ;; 1. Single-file: cold/hit, byte-identity, perms, domain, profile, bypass, off, invalid flags, EOUTPUT
    (let [sdir (.joinpath out "single")
          _ (.mkdir sdir)
          src (.joinpath sdir "hello.kotoba")
          cache (.joinpath sdir "cache")
          _ (.write_text src "(ns hello (:export [main]))\n(defn main [] :i64 (+ 40 2))\n")
          fresh (.joinpath sdir "fresh")
          c1 (.joinpath sdir "c1") c2 (.joinpath sdir "c2")
          ci1 (.joinpath sdir "ci1") byp (.joinpath sdir "byp") off (.joinpath sdir "off")
          cmd1 (.joinpath sdir "cmd1") fs1 (.joinpath sdir "fs1")
          _ (run-cmd [amu "compile" src "-o" fresh])
          r-off (run-cmd [amu "compile" src "-o" off "--cache-stats"])
          r-c1 (run-cmd [amu "compile" src "-o" c1 "--cache-dir" cache "--cache-stats"])
          r-c2 (run-cmd [amu "compile" src "-o" c2 "--cache-dir" cache "--cache-stats"])
          r-ci (run-cmd [amu "compile" src "-o" ci1 "--cache-dir" cache "--cache-domain" "ci" "--cache-stats"])
          r-byp (run-cmd [amu "compile" src "-o" byp "--cache-dir" cache "--no-cache" "--cache-stats"])
          r-cmd (run-cmd [amu "compile" src "--runtime-profile" "amu-command" "-o" cmd1 "--cache-dir" cache "--cache-stats"])
          r-fs (run-cmd [amu "compile" src "--runtime-profile" "amu-program-fs35" "-o" fs1 "--cache-dir" cache "--cache-stats"])
          [soff roff] (cache-status (u/geti r-off "out"))
          [s1 k1] (cache-status (u/geti r-c1 "out"))
          [s2 k2] (cache-status (u/geti r-c2 "out"))
          [sci kci] (cache-status (u/geti r-ci "out"))
          [sbyp kbyp] (cache-status (u/geti r-byp "out"))
          [scmd kcmd] (cache-status (u/geti r-cmd "out"))
          [sfs kfs] (cache-status (u/geti r-fs "out"))]
      (u/chk (= [soff roff] ["off" "disabled"]) (str "off got " (u/geti r-off "out")))
      (u/chk (= s1 "miss-store") (str "c1 got " (u/geti r-c1 "out") " err=" (u/geti r-c1 "err")))
      (u/chk (= s2 "hit") (str "c2 got " (u/geti r-c2 "out")))
      (u/chk (= k1 k2))
      (u/chk (= sci "miss-store") (str "ci got " sci))
      (u/chk (not= kci k1))
      (u/chk (= [sbyp kbyp] ["bypass" ""]) (str "bypass got " (u/geti r-byp "out")))
      (u/chk (= scmd "miss-store") (str "cmd got " scmd))
      (u/chk (= sfs "miss-store") (str "fs35 got " sfs))
      (u/chk (not= kcmd k1) "command profile must isolate key")
      (u/chk (not= kfs k1) "fs35 profile must isolate key")
      (u/chk (= (sha256-file fresh) (sha256-file off) (sha256-file c1) (sha256-file c2) (sha256-file ci1) (sha256-file byp)))
      (doseq [b [c1 c2 ci1 byp off]] (run-bin b "42"))
      (run-cmd [cmd1] :expect 42 :env (python/dict {"PATH" "/nonexistent"}))
      (u/chk (= 0700 (stat/S_IMODE (.-st_mode (.stat cache)))))
      (u/chk (= 0700 (stat/S_IMODE (.-st_mode (.stat (.joinpath cache "user-v1"))))))
      (u/chk (= 0700 (stat/S_IMODE (.-st_mode (.stat (.joinpath cache "ci-v1"))))))
      (doseq [f (python/list (.glob (.joinpath cache "user-v1") "*.kpc"))]
        (u/chk (= 0600 (stat/S_IMODE (.-st_mode (.stat f))))))
      ;; Existing output preserved
      (let [old-sha (sha256-file c2)
            r-dup (run-cmd [amu "compile" src "-o" c2 "--cache-dir" cache "--cache-stats"] :expect 1)]
        (u/chk (str/includes? (u/geti r-dup "err") "EOUTPUT"))
        (u/chk (= old-sha (sha256-file c2))))
      ;; Cold --no-cache must not create cache dir
      (let [nc (.joinpath sdir "never-created")]
        (run-cmd [amu "compile" src "-o" (.joinpath sdir "byp2") "--cache-dir" nc "--no-cache" "--cache-stats"])
        (u/chk (not (.exists nc)) "--no-cache created cache dir"))
      ;; Invalid cache CLI flag combinations exit 2
      (doseq [bad [["--cache-dir" cache "--cache-dir" cache]
                   ["--cache-dir" cache "--cache-domain" "ci" "--cache-domain" "user"]
                   ["--cache-dir" cache "--cache-domain" "bogus"]
                   ["--cache-domain" "ci"]
                   ["--no-cache" "--no-cache"]
                   ["--cache-stats" "--cache-stats"]]]
        (run-cmd (concat [amu "compile" src "-o" (.joinpath sdir "never")] bad) :expect 2)
        (u/chk (not (.exists (.joinpath sdir "never"))) (str "bad flags wrote file: " bad)))
      (println "PASS single-file + domain + profile + bypass + off + perms + invalid-flags + EOUTPUT"))

    ;; 2. Edit matrix & rejected edits
    (let [edir (.joinpath out "edits") _ (.mkdir edir) cache (.joinpath edir "cache")
          src (.joinpath edir "prog.kotoba")
          step (fn [label body expect-out expect-st]
                 (.write_text src body)
                 (let [bin (.joinpath edir label) ref (.joinpath edir (str label "-ref"))
                       r (run-cmd [amu "compile" src "-o" bin "--cache-dir" cache "--cache-stats"])
                       _ (run-cmd [amu "compile" src "-o" ref])
                       [st k] (cache-status (u/geti r "out"))]
                   (u/chk (= st expect-st) (str label ": got " st " want " expect-st))
                   (u/chk (= (sha256-file bin) (sha256-file ref)))
                   (run-bin bin expect-out)
                   k))
          k0 (step "scc-base" "(ns t (:export [main]))\n(defn- even? [n :i64] :bool (if (= n 0) true (odd? (- n 1))))\n(defn- odd? [n :i64] :bool (if (= n 0) false (even? (- n 1))))\n(defn main [] :i64 (if (even? 6) 10 20))\n" "10" "miss-store")
          _  (step "scc-rep"  "(ns t (:export [main]))\n(defn- even? [n :i64] :bool (if (= n 0) true (odd? (- n 1))))\n(defn- odd? [n :i64] :bool (if (= n 0) false (even? (- n 1))))\n(defn main [] :i64 (if (even? 6) 10 20))\n" "10" "hit")
          k1 (step "scc-edit" "(ns t (:export [main]))\n(defn- even? [n :i64] :bool (if (= n 0) false (odd? (- n 1))))\n(defn- odd? [n :i64] :bool (if (= n 0) true (even? (- n 1))))\n(defn main [] :i64 (if (even? 6) 10 20))\n" "20" "miss-store")
          k2 (step "sig-edit" "(ns t (:export [main]))\n(defn- h [x :i64 y :i64] :i64 (+ x y))\n(defn main [] :i64 (h 3 4))\n" "7" "miss-store")
          k3 (step "dead-add" "(ns t (:export [main]))\n(defn- dead [] :i64 99)\n(defn- h [x :i64 y :i64] :i64 (+ x y))\n(defn main [] :i64 (h 3 4))\n" "7" "miss-store")
          k4 (step "dead-del" "(ns t (:export [main]))\n(defn- h [x :i64 y :i64] :i64 (+ x y))\n(defn main [] :i64 (h 3 4))\n" "7" "hit")]
      (u/chk (and (= k2 k4) (not= k0 k1) (not= k2 k3)))
      (doseq [[label body] [["syntax" "(ns b (:export [main]))\n(defn main [] :i64 (+\n"]
                            ["type" "(ns b (:export [main]))\n(defn main [] :i64 true)\n"]
                            ["abi" "(ns b (:export [main]))\n(defn main [x :i64] :i64 x)\n"]]]
        (let [bf (.joinpath edir (str label ".kotoba")) bo (.joinpath edir (str label ".out"))
              _ (.write_text bf body)
              r (run-cmd [amu "compile" bf "-o" bo "--cache-dir" cache "--cache-stats"] :expect 1)]
          (u/chk (and (not (.exists bo)) (nil? (cache-status (u/geti r "out")))))))
      (println "PASS edit-matrix + rejected edits"))

    ;; 3. Tamper / corruption / expiry / clock-skew matrix (10 cases)
    (let [tdir (.joinpath out "tamper") _ (.mkdir tdir)
          src (.joinpath tdir "t.kotoba") cache (.joinpath tdir "cache") ref (.joinpath tdir "ref")
          _ (.write_text src "(ns t (:export [main]))\n(defn main [] :i64 99)\n")
          _ (run-cmd [amu "compile" src "-o" ref])
          ref-sha (sha256-file ref)
          _ (run-cmd [amu "compile" src "-o" (.joinpath tdir "init") "--cache-dir" cache "--cache-stats"])
          entry (first (python/list (.glob (.joinpath cache "user-v1") "*.kpc")))
          orig (.read_bytes entry)
          cases [["flip-payload" (fn [p] (let [b (python/bytearray orig) i (dec (python/len b))] (operator/setitem b i (bit-xor (operator/getitem b i) 1)) (.write_bytes p (python/bytes b))))]
                 ["flip-header" (fn [p] (let [b (python/bytearray orig)] (operator/setitem b 10 (bit-xor (operator/getitem b 10) 1)) (.write_bytes p (python/bytes b))))]
                 ["truncate" (fn [p] (.write_bytes p (subs orig 0 120)))]
                 ["bad-magic" (fn [p] (.write_bytes p (operator/add (.encode "KPC0\n") (subs orig 5))))]
                 ["payload-bytes-mismatch" (fn [p] (patch-kpc-header p "payload-bytes" "12"))]
                 ["forged-domain" (fn [p] (patch-kpc-header p "domain" "ci-v1"))]
                 ["forged-compiler" (fn [p] (patch-kpc-header p "compiler" (sha256-bytes (.encode "evil"))))]
                 ["forged-target" (fn [p] (patch-kpc-header p "target" "aarch64-macos-macho-v1"))]
                 ["expired-ttl" (fn [p] (patch-kpc-header p "expires" "1"))]
                 ["future-skew" (fn [p] (patch-kpc-header p "created" "4102444800"))]]]
      (doseq [[label mutate] cases]
        (.write_bytes entry orig)
        (mutate entry)
        (let [ob (.joinpath tdir label)
              r (run-cmd [amu "compile" src "-o" ob "--cache-dir" cache "--cache-stats"])
              [st _] (cache-status (u/geti r "out"))]
          (u/chk (= st "corrupt-regen") (str label " got " st " err=" (u/geti r "err")))
          (u/chk (str/includes? (u/geti r "err") "ECACHE") (str label " missing ECACHE"))
          (u/chk (= ref-sha (sha256-file ob)))
          (run-bin ob "99")))
      (println "PASS tamper/corruption/expiry/skew auto-regen (10/10)"))

    ;; 4. Security matrix (loose 0755, 0777 non-sticky parent, symlink leaf, symlinked parent, symlink .kpc, RO/0500)
    (let [sdir (.joinpath out "security") _ (.mkdir sdir)
          src (.joinpath sdir "s.kotoba") _ (.write_text src "(ns s (:export [main]))\n(defn main [] :i64 55)\n")
          loose (.joinpath sdir "loose") _ (.mkdir loose ** :mode 0755) _ (os/chmod loose 0755)
          rl (run-cmd [amu "compile" src "-o" (.joinpath sdir "o-loose") "--cache-dir" loose "--cache-stats"])
          ww (.joinpath sdir "ww") _ (.mkdir ww ** :mode 0777) _ (os/chmod ww 0777)
          rww (run-cmd [amu "compile" src "-o" (.joinpath sdir "o-ww") "--cache-dir" (.joinpath ww "c") "--cache-stats"])
          real-d (.joinpath sdir "real") _ (.mkdir real-d ** :mode 0700)
          sym-d (.joinpath sdir "symdir") _ (.symlink_to sym-d real-d)
          rsym (run-cmd [amu "compile" src "-o" (.joinpath sdir "o-sym") "--cache-dir" sym-d "--cache-stats"])
          sym-par (.joinpath sdir "sympar") _ (.symlink_to sym-par real-d)
          rpar1 (run-cmd [amu "compile" src "-o" (.joinpath sdir "o-par1") "--cache-dir" (.joinpath sym-par "sub") "--cache-stats"])
          rpar2 (run-cmd [amu "compile" src "-o" (.joinpath sdir "o-par2") "--cache-dir" (.joinpath sym-par "sub") "--cache-stats"])
          gc (.joinpath sdir "good-cache")
          _ (run-cmd [amu "compile" src "-o" (.joinpath sdir "o-init") "--cache-dir" gc "--cache-stats"])
          ent (first (python/list (.glob (.joinpath gc "user-v1") "*.kpc")))
          decoy (.joinpath sdir "decoy") _ (.write_bytes decoy (.read_bytes ent)) _ (.unlink ent) _ (.symlink_to ent decoy)
          rent (run-cmd [amu "compile" src "-o" (.joinpath sdir "o-ent") "--cache-dir" gc "--cache-stats"])
          ro (.joinpath sdir "ro") _ (.mkdir ro ** :mode 0500) _ (os/chmod ro 0500)
          rro (run-cmd [amu "compile" src "-o" (.joinpath sdir "o-ro") "--cache-dir" ro "--cache-stats"])]
      (u/chk (and (= "insecure" (first (cache-status (u/geti rl "out")))) (str/includes? (u/geti rl "err") "ECACHE")))
      (u/chk (= 0755 (stat/S_IMODE (.-st_mode (.stat loose)))) "must not chmod loose dir")
      (u/chk (and (= "insecure" (first (cache-status (u/geti rww "out")))) (str/includes? (u/geti rww "err") "ECACHE")))
      (u/chk (and (= "insecure" (first (cache-status (u/geti rsym "out")))) (str/includes? (u/geti rsym "err") "ECACHE")))
      (u/chk (= "miss-store" (first (cache-status (u/geti rpar1 "out")))) (str "symlinked parent miss failed: " (u/geti rpar1 "out") (u/geti rpar1 "err")))
      (u/chk (= "hit" (first (cache-status (u/geti rpar2 "out")))))
      (u/chk (and (= "corrupt-regen" (first (cache-status (u/geti rent "out")))) (str/includes? (u/geti rent "err") "ECACHE")))
      (u/chk (#{"insecure" "off"} (first (cache-status (u/geti rro "out")))))
      (run-bin (.joinpath sdir "o-ent") "55")
      (println "PASS security (0755 loose, 0777 parent, symlink leaf, symlink parent ok, symlink entry, 0500 ro)"))

    ;; 5. SHA-NI vs KEXE_NO_SHANI=1 cross-hit parity
    (let [ndir (.joinpath out "shani") _ (.mkdir ndir) cache (.joinpath ndir "cache")
          src (.joinpath ndir "s.kotoba") _ (.write_text src "(ns sh (:export [main]))\n(defn main [] :i64 77)\n")
          b1 (.joinpath ndir "b1") b2 (.joinpath ndir "b2") b3 (.joinpath ndir "b3")
          env-ns (python/dict {"PATH" "/usr/bin:/bin" "LANG" "C" "KEXE_NO_SHANI" "1"})
          r1 (run-cmd [amu "compile" src "-o" b1 "--cache-dir" cache "--cache-stats"])
          r2 (run-cmd [amu "compile" src "-o" b2 "--cache-dir" cache "--cache-stats"] :env env-ns)
          r3 (run-cmd [amu "compile" src "-o" b3 "--cache-dir" cache "--cache-stats"] :env env-ns)
          [s1 k1] (cache-status (u/geti r1 "out"))
          [s2 k2] (cache-status (u/geti r2 "out"))]
      (u/chk (and (= s1 "miss-store") (= s2 "hit") (= k1 k2)))
      (u/chk (= (sha256-file b1) (sha256-file b2) (sha256-file b3)))
      (run-bin b2 "77")
      (println "PASS SHA-NI vs KEXE_NO_SHANI=1 cross-hit parity"))

    ;; 6. 8-worker concurrency stress
    (let [cdir (.joinpath out "conc") _ (.mkdir cdir) cache (.joinpath cdir "cache")
          src (.joinpath cdir "c.kotoba") _ (.write_text src "(ns c (:export [main]))\n(defn main [] :i64 (+ 10 20))\n")
          ref (.joinpath cdir "ref") _ (run-cmd [amu "compile" src "-o" ref])
          ref-sha (sha256-file ref)
          worker (fn [i]
                   (let [ob (.joinpath cdir (str "out-" i))
                         r (run-cmd [amu "compile" src "-o" ob "--cache-dir" cache "--cache-stats"])]
                     (u/chk (= ref-sha (sha256-file ob)))
                     (first (cache-status (u/geti r "out")))))]
      (with [pool (concurrent.futures/ThreadPoolExecutor ** :max_workers 8)]
        (let [statuses (python/list (.map pool worker (range 8)))]
          (u/chk (every? #{"miss-store" "contended" "hit"} statuses) (str "bad conc statuses: " statuses))
          (u/chk (>= (count (filter #(= % "miss-store") statuses)) 1))
          (println "PASS concurrency-8:" (str statuses))))
      (u/chk (= 0 (count (python/list (.glob (.joinpath cache "user-v1") "tmp-*")))))
      (let [ra (run-cmd [amu "compile" src "-o" (.joinpath cdir "after") "--cache-dir" cache "--cache-stats"])]
        (u/chk (= "hit" (first (cache-status (u/geti ra "out")))))))

    ;; 7. 61-module project (--source-lock / --source-path cross-hit, edits, lock mismatch, run/compile isolation)
    (let [pdir (.joinpath out "proj61") sdir (.joinpath pdir "src") cache (.joinpath pdir "cache")
          entry (write-project61 sdir)
          ksl (write-ksl2 sdir entry (.joinpath pdir "proj.ksl"))
          bf (.joinpath pdir "fresh") bsl1 (.joinpath pdir "sl1") bsl2 (.joinpath pdir "sl2")
          bsp1 (.joinpath pdir "sp1") bsp2 (.joinpath pdir "sp2")
          _ (run-cmd [amu "compile" entry "--source-lock" ksl "-o" bf])
          rsl1 (run-cmd [amu "compile" entry "--source-lock" ksl "-o" bsl1 "--cache-dir" cache "--cache-stats"])
          rsl2 (run-cmd [amu "compile" entry "--source-lock" ksl "-o" bsl2 "--cache-dir" cache "--cache-stats"])
          rsp1 (run-cmd [amu "compile" entry "--source-path" sdir "-o" bsp1 "--cache-dir" cache "--cache-stats"])
          rsp2 (run-cmd [amu "compile" entry "--source-path" sdir "-o" bsp2 "--cache-dir" cache "--cache-stats"])
          rrun1 (run-cmd [amu "run" entry "--source-path" sdir "--cache-dir" cache])
          rrun2 (run-cmd [amu "run" entry "--source-path" sdir "--cache-dir" cache])]
      (u/chk (= "miss-store" (first (cache-status (u/geti rsl1 "out")))))
      (u/chk (= "hit" (first (cache-status (u/geti rsl2 "out")))))
      (u/chk (= "hit" (first (cache-status (u/geti rsp1 "out")))) "source-path must cross-hit source-lock")
      (u/chk (= "hit" (first (cache-status (u/geti rsp2 "out")))))
      (u/chk (= (sha256-file bf) (sha256-file bsl1) (sha256-file bsl2) (sha256-file bsp1) (sha256-file bsp2)))
      (u/chk (= "60\n" (u/geti rrun1 "out") (u/geti rrun2 "out")))
      (run-bin bsl2 "60")
      ;; run and compile must keep disjoint cache entries
      (u/chk (= 2 (count (python/list (.glob (.joinpath cache "user-v1") "*.kpc")))) "run/compile must use disjoint keys")
      (println (str "BENCH 61-mod Linux: sl-cold=" (python/format (u/geti rsl1 "ms") ".2f")
                    "ms sl-hit=" (python/format (u/geti rsl2 "ms") ".2f")
                    "ms sp-hit=" (python/format (u/geti rsp1 "ms") ".2f") "ms"))
      ;; Leaf edit & stale lock mismatch
      (let [e2 (write-project61 sdir :leaf-add 2)
            ksl2 (write-ksl2 sdir e2 (.joinpath pdir "proj2.ksl"))
            bl (.joinpath pdir "leaf")
            rl (run-cmd [amu "compile" e2 "--source-lock" ksl2 "-o" bl "--cache-dir" cache "--cache-stats"])
            bad-out (.joinpath pdir "mismatch")
            rb (run-cmd [amu "compile" e2 "--source-lock" ksl "-o" bad-out "--cache-dir" cache "--cache-stats"] :expect 1)]
        (u/chk (= "miss-store" (first (cache-status (u/geti rl "out")))))
        (run-bin bl "61")
        (u/chk (and (not (.exists bad-out)) (nil? (cache-status (u/geti rb "out"))))))
      (println "PASS 61-mod project + run/compile isolation + lock mismatch"))

    ;; 8. Cross-target wasm32-wasi & x86_64-aiueos-kernel-v1 --artifact shared --dwarf + single-file amu run
    (let [xdir (.joinpath out "cross") _ (.mkdir xdir) cache (.joinpath xdir "cache")
          src (.joinpath xdir "w.kotoba") _ (.write_text src "(ns w (:export [main]))\n(defn main [] :i64 123)\n")
          w1 (.joinpath xdir "w1.wasm") w2 (.joinpath xdir "w2.wasm")
          rw1 (run-cmd [amu "compile" src "--target" "wasm32-wasi" "-o" w1 "--cache-dir" cache "--cache-stats"])
          rw2 (run-cmd [amu "compile" src "--target" "wasm32-wasi" "-o" w2 "--cache-dir" cache "--cache-stats"])
          k1 (.joinpath xdir "k1.so") k2 (.joinpath xdir "k2.so")
          rk1 (run-cmd [amu "compile" src "--target" "x86_64-aiueos-kernel-v1" "--artifact" "shared" "--dwarf" "-o" k1 "--cache-dir" cache "--cache-stats"])
          rk2 (run-cmd [amu "compile" src "--target" "x86_64-aiueos-kernel-v1" "--artifact" "shared" "--dwarf" "-o" k2 "--cache-dir" cache "--cache-stats"])
          rr1 (run-cmd [amu "run" src "--cache-dir" cache])
          rr2 (run-cmd [amu "run" src "--cache-dir" cache])]
      (u/chk (= ["miss-store" "hit"] [(first (cache-status (u/geti rw1 "out"))) (first (cache-status (u/geti rw2 "out")))]))
      (u/chk (= (sha256-file w1) (sha256-file w2)))
      (u/chk (= ["miss-store" "hit"] [(first (cache-status (u/geti rk1 "out"))) (first (cache-status (u/geti rk2 "out")))]))
      (u/chk (= (sha256-file k1) (sha256-file k2)))
      (u/chk (= "123\n" (u/geti rr1 "out") (u/geti rr2 "out")))
      (println "PASS cross-target wasm32-wasi + kernel-v1 shared dwarf + single-file run"))

    ;; 9. Non-ASCII filenames/namespaces & no-(ns) files
    (let [udir (.joinpath out "unicode") _ (.mkdir udir) cache (.joinpath udir "cache")
          s1 (.joinpath udir "入口.kotoba")
          _ (.write_text s1 "(ns 日本 (:export [main]))\n(defn- 値 [] :i64 1)\n(defn main [] :i64 (値))\n")
          bnc (.joinpath udir "u-nc") bc1 (.joinpath udir "u-c1") bc2 (.joinpath udir "u-c2")
          _ (run-cmd [amu "compile" s1 "-o" bnc "--no-cache"])
          ru1 (run-cmd [amu "compile" s1 "-o" bc1 "--cache-dir" cache "--cache-stats"])
          ru2 (run-cmd [amu "compile" s1 "-o" bc2 "--cache-dir" cache "--cache-stats"])
          s2 (.joinpath udir "no-ns.kotoba")
          _ (.write_text s2 "(defn- f日 [x :i64] :i64 (+ x 4))\n(defn main [] :i64 (f日 5))\n")
          nc2 (.joinpath udir "n-nc") nc1 (.joinpath udir "n-c1") nc2b (.joinpath udir "n-c2")
          _ (run-cmd [amu "compile" s2 "-o" nc2 "--no-cache"])
          rn1 (run-cmd [amu "compile" s2 "-o" nc1 "--cache-dir" cache "--cache-stats"])
          rn2 (run-cmd [amu "compile" s2 "-o" nc2b "--cache-dir" cache "--cache-stats"])]
      (u/chk (= ["miss-store" "hit"] [(first (cache-status (u/geti ru1 "out"))) (first (cache-status (u/geti ru2 "out")))]))
      (u/chk (= (sha256-file bnc) (sha256-file bc1) (sha256-file bc2)))
      (u/chk (= ["miss-store" "hit"] [(first (cache-status (u/geti rn1 "out"))) (first (cache-status (u/geti rn2 "out")))]))
      (u/chk (= (sha256-file nc2) (sha256-file nc1) (sha256-file nc2b)))
      (run-bin bc2 "1") (run-bin nc2b "9")
      (println "PASS non-ASCII + no-(ns) files"))

    ;; 10. Bounded index.kci eviction & orphan tmp-*/.kpc sweep
    (let [idir (.joinpath out "evict") _ (.mkdir idir) cache (.joinpath idir "cache")
          src (.joinpath idir "e.kotoba") _ (.write_text src "(ns e (:export [main]))\n(defn main [] :i64 8)\n")
          dom (.joinpath cache "user-v1") _ (.mkdir dom ** :parents true :mode 0700) _ (os/chmod cache 0700) _ (os/chmod dom 0700)
          rows (for [i (range 256)] (str (python/format i "064x") " 100 " (inc i) " 9999999999\n"))
          exp-k (sha256-bytes (.encode "expired"))
          _ (.write_text (.joinpath dom "index.kci") (str exp-k " 100 1 1\n" (apply str rows)))
          _ (.write_bytes (.joinpath dom (str exp-k ".kpc")) (.encode "old"))
          _ (.write_bytes (.joinpath dom "0000000000000000000000000000000000000000000000000000000000000000.kpc") (.encode "oldest"))
          orphan-k (sha256-bytes (.encode "orphan"))
          _ (.write_bytes (.joinpath dom (str orphan-k ".kpc")) (.encode "orph"))
          _ (.write_bytes (.joinpath dom "tmp-deadbeef-kpc") (.encode "tmp"))
          re (run-cmd [amu "compile" src "-o" (.joinpath idir "eb") "--cache-dir" cache "--cache-stats"])
          idx-lines (str/split-lines (.read_text (.joinpath dom "index.kci")))]
      (u/chk (= "miss-store" (first (cache-status (u/geti re "out")))))
      (u/chk (<= (count idx-lines) 256) (str "index exceeded 256: " (count idx-lines)))
      (u/chk (not (.exists (.joinpath dom (str exp-k ".kpc")))) "expired entry not evicted")
      (u/chk (not (.exists (.joinpath dom (str orphan-k ".kpc")))) "orphan .kpc not swept")
      (u/chk (not (.exists (.joinpath dom "tmp-deadbeef-kpc"))) "stale tmp-* not swept")
      (u/chk (not (.exists (.joinpath dom "0000000000000000000000000000000000000000000000000000000000000000.kpc"))) "oldest row not evicted")
      (println "PASS bounded index.kci eviction + orphan/tmp sweep"))

    ;; 11. Long-path (>= 150B) project & post-fork pk hit regressions (KOTOBA-1083)
    (let [ldir (.joinpath out "long/aaaaaaaaaaaa/bbbbbbbbbbbb/cccccccccccc/dddddddddddd/eeeeeeeeeeee/ffffffffffff/gggggggggggg/hhhhhhhhhhhh/iiiiiiiiiiii/jjjjjjjjjjjj/src")
          _ (.mkdir ldir ** :parents true)
          lcache (.joinpath out "long-cache")
          mpath (.joinpath ldir "m.kotoba")
          epath (.joinpath ldir "app.kotoba")
          _ (.write_text mpath "(ns m (:export [v]))\n(defn v [] :i64 77)\n")
          _ (.write_text epath "(ns app (:require [m :as m]) (:export [main]))\n(defn main [] :i64 (m/v))\n")
          _ (u/chk (>= (count (str mpath)) 150) (str "module path too short: " (count (str mpath))))
          lksl (write-ksl2 ldir epath (.joinpath out "long.ksl"))
          lb1 (.joinpath out "l1") lb2 (.joinpath out "l2") lb3 (.joinpath out "l3")
          rl1 (run-cmd [amu "compile" epath "--source-path" ldir "-o" lb1 "--cache-dir" lcache "--cache-stats"])
          rl2 (run-cmd [amu "compile" epath "--source-path" ldir "-o" lb2 "--cache-dir" lcache "--cache-stats"])
          rl3 (run-cmd [amu "compile" epath "--source-lock" lksl "-o" lb3 "--cache-dir" lcache "--cache-stats"])
          [ls1 lk1] (cache-status (u/geti rl1 "out"))
          [ls2 lk2] (cache-status (u/geti rl2 "out"))
          [ls3 lk3] (cache-status (u/geti rl3 "out"))]
      (u/chk (= ["miss-store" "hit" "hit"] [ls1 ls2 ls3]) (str "long-path statuses: " [ls1 ls2 ls3]))
      (u/chk (= lk1 lk2 lk3) (str "long-path keys: " [lk1 lk2 lk3]))
      (u/chk (= (sha256-file lb1) (sha256-file lb2) (sha256-file lb3)))
      (run-bin lb2 "77")
      ;; Post-fork pk hit: 66 KiB leading comment forces kxrt-c-sp-key to bail to kxrt-m-lock.
      (let [pdir (.joinpath out "postfork") _ (.mkdir pdir) pcache (.joinpath out "pf-cache")
            _ (.write_text (.joinpath pdir "m.kotoba") "(ns m (:export [v]))\n(defn v [] :i64 88)\n")
            pe (.joinpath pdir "app.kotoba")
            _ (.write_text pe (str "; " (apply str (repeat 66000 "x")) "\n(ns app (:require [m :as m]) (:export [main]))\n(defn main [] :i64 (m/v))\n"))
            pb1 (.joinpath out "pf1") pb2 (.joinpath out "pf2")
            rp1 (run-cmd [amu "compile" pe "--source-path" pdir "-o" pb1 "--cache-dir" pcache "--cache-stats"])
            rp2 (run-cmd [amu "compile" pe "--source-path" pdir "-o" pb2 "--cache-dir" pcache "--cache-stats"])
            [ps1 pk1] (cache-status (u/geti rp1 "out"))
            [ps2 pk2] (cache-status (u/geti rp2 "out"))]
        (u/chk (= ["miss-store" "hit"] [ps1 ps2]) (str "post-fork statuses: " [ps1 ps2]))
        (u/chk (= pk1 pk2))
        (u/chk (= (sha256-file pb1) (sha256-file pb2)))
        (run-bin pb2 "88"))
      (println "PASS long-path (>=150B) + post-fork pk hit regressions"))

    (println "PASS_KOTOBA_1083_LINUX_CACHE" (sha256-file amu))))

(when (some #(or (= % "check-linux-persistent-cache.cljc") (str/ends-with? % "/check-linux-persistent-cache.cljc")) sys/argv)
  (let [args (vec *command-line-args*)
        amu-arg (or (u/opt args "--amu") (sys/exit "--amu is required"))
        out-arg (or (u/opt args "--output") (sys/exit "--output is required"))]
    (main (pathlib/Path amu-arg) (pathlib/Path out-arg))))
