;; Complete-build capacity headroom (KOTOBA-1045). check-token-headroom-native measures the TOK / NODE / FN tables
;; with probes that stop at a stray form after the names pass, so FN and SIR entries made later (lowering, code
;; generation) are not seen: on amu#1953 it reported FN 374 while the full compiler build took only 16 more one-line
;; functions before E101 region 6, and the kir-execution unity 2 before E3001. This sibling check runs complete static
;; compiles with the native compiler itself:
;;
;;   - for each build (the full compiler unity of seed/FULL-MANIFEST and the two largest builds of the token check),
;;     the largest k such that the build plus k never-called one-line functions still compiles, and the failure
;;     that stops k + 1 (E101 region N, E3001 SIR, or anything else, which is refused as not a measurement);
;;   - the Mac general raw image: the full compiler compiled for aarch64-macos and its main extracted, against the
;;     packager admission bound MAC-GENERAL-RAW-BYTES (seed/macos-fs2-runtime-packager.kotoba).
;;
;; It fails when any build has fewer than --floor-fns functions of room or the raw image fewer than --floor-raw bytes,
;; and proves the floor with a negative control (the tightest build padded to floor - 1 is refused). Hosted tooling:
;; Basilisp stages sources and observes processes; every compile is the native compiler's.
;; Run: basilisp run -p scripts/seed scripts/seed/check-full-build-capacity-native.cljc -- --compiler ELF --output DIR
;;      [--floor-fns N] [--floor-raw BYTES] [--skip-raw]
(ns check-full-build-capacity-native
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import json operator pathlib re subprocess sys))

;; The two largest static builds, composed exactly as check-token-headroom-native composes them (kept in step with
;; its `builds`; that script cannot be required by name).
(def root u/root)
(defn rp [rel] (pathlib/Path root rel))
(defn g [m & ks] (reduce (fn [a k] (operator/getitem a k)) m ks))
(defn pin [p] (let [d (.read_bytes (pathlib/Path p))] (u/pydict "bytes" (python/len d) "sha256" (u/sha256-hex d))))
(defn chk [c m] (u/chk c (str m)))
(defn b [x] (.encode x "utf-8"))
(defn pyenv [& kvs] (apply u/pydict kvs))
(defn lines-of [m] (vec (filter #(and (seq %) (not (.startswith % "#"))) (.splitlines (.read_text (rp m))))))
(defn bjoin [sep items] (.join sep (python/list items)))
(def entry "seed/78-full-entry.kotoba")
(def main-form (b "(defn- seed-main [] :i64"))
(defn renamed-entry [data name]
  (chk (= (.count data main-form) 1) "entry anchor")
  (.replace data main-form (operator/add (operator/add (b "(defn- ") name) (b " [] :i64"))))
(defn builds []
  (let [paths (lines-of "seed/FULL-MANIFEST")
        rd (fn [p] (.read_bytes (rp p)))
        kir (map (fn [p] (if (= p entry) (renamed-entry (rd p) (b "dsx-original-main")) (rd p))) paths)
        kernel "seed/05-definition-graph.kotoba"
        graph (map (fn [p] (if (= p entry) (renamed-entry (rd p) (b "dgg-original-main")) (rd p))) (filter #(not= % kernel) paths))
        whole-entry (b "\n(defn- seed-main [] :i64 (if (= (io-argc) 1) (dgsr-run (drv-read (io-arg 0))) 2))\n")
        cat (fn [& parts] (reduce operator/add parts))]
    [["kir-execution-compiler" (cat (bjoin (b "\n") kir) (b "\n") (rd "seed/tests/native-source-loop-execution.kotoba"))]
     ["definition-graph-whole-producer" (cat (bjoin (b "\n") graph) (b "\n") (rd kernel) (b "\n")
                                             (rd "seed/tests/native-definition-graph-sir.kotoba") whole-entry)]]))
(defn capacity [name]
  (let [caps (re/findall (str "\\(def " name " (\\d+)\\)") (.read_text (rp "seed/00-ns-static.kotoba")))]
    (chk (= (python/len caps) 1) name)
    (python/int (operator/getitem caps 0))))

(def default-floor-fns 64)
(def default-floor-raw 32768)
(def stop-re (re/compile (b "E101 compiler table full: region (\\d+)|E3001 SIR table full")))

(defn full-compiler-source []
  (bjoin (b "\n") (map #(.read_bytes (rp %)) (lines-of "seed/FULL-MANIFEST"))))

(defn pad-fns
  ([k] (pad-fns k "zz-full-capacity-fn"))
  ([k prefix] (bjoin (b "") (map (fn [i] (b (str "\n(defn- " prefix i " [x :i64] :i64 (+ x " i "))"))) (range k)))))

(defn raw-bound []
  (let [caps (re/findall "\\(def MAC-GENERAL-RAW-BYTES (\\d+)\\)" (.read_text (rp "seed/macos-fs2-runtime-packager.kotoba")))]
    (chk (= (python/len caps) 1) "MAC-GENERAL-RAW-BYTES")
    (python/int (operator/getitem caps 0))))

(defn native-target [compiler]
  (let [data (.read_bytes compiler)]
    (get {183 "aarch64-linux" 62 "x86_64-linux"} (.from_bytes python/int (u/bslice data 18 20) "little"))))

(defn th-env-without-fuel [env]
  (let [e (python/dict env)] (.pop e "KEXE_FUEL" nil) e))

(defn runner [compiler out]
  (let [target (native-target compiler)
        env (pyenv "PATH" "/nonexistent" "KEXE_ALLOW" "35,37,38,39" "KEXE_CAP_RESOURCES_35" (str out)
                      "KEXE_STACK_BYTES" "8388608" "KEXE_FUEL" "10000000000")
        calls (python/list [])]
    {:calls calls
     ;; the aarch64-macos compile of the whole compiler needs more than the probes' KEXE_FUEL; it runs on the default budget
     :run (fn [args] (subprocess/run (python/list (concat [(str compiler)] args)) ** :cwd out
                                     :env (th-env-without-fuel env) :capture_output true :timeout 1200))
     :fits? (fn [name source k]
              (let [src (pathlib/Path out "full-capacity.kotoba") img (pathlib/Path out "full-capacity.elf")
                    _ (.unlink img ** :missing_ok true)
                    _ (.write_bytes src (operator/add (operator/add source (pad-fns k)) (b "\n")))
                    p (subprocess/run (python/list [(str compiler) "compile" (str src) "--target" target "--output" (str img) "--format" "static"])
                                      ** :cwd out :env env :capture_output true :timeout 1200)
                    ok (and (zero? (.-returncode p)) (.exists img))
                    text (operator/add (.-stdout p) (.-stderr p))
                    m (re/search stop-re text)
                    stop (cond ok nil
                               (nil? m) nil
                               (.group m 1) (str "E101 region " (.decode (.group m 1) "utf-8"))
                               :else "E3001 SIR")]
                (.unlink img ** :missing_ok true)
                ;; a failure that is not a capacity refusal is not a measurement
                (chk (or ok (some? stop)) [name k (.-returncode p) (.decode (u/bslice text (max 0 (- (python/len text) 300)) (python/len text)) "utf-8" "replace")])
                (.append calls (pyenv "build" name "extra" k "exit" (.-returncode p) "stop" stop))
                [ok stop]))}))

(defn room
  "Largest k with source + k functions compiling, and what stops k + 1."
  [r name source]
  (let [fits? (:fits? r)
        [ok0 stop0] (fits? name source 0)]
    (if (not ok0)
      [-1 stop0]
      (let [[lo hi stop] (loop [lo 0 hi 16]
                           (let [[ok stop] (fits? name source hi)]
                             (if ok (recur hi (* hi 2)) [lo hi stop])))]
        (loop [lo lo hi hi stop stop]
          (if (<= (- hi lo) 1)
            [lo stop]
            (let [mid (quot (+ lo hi) 2) [ok s] (fits? name source mid)]
              (if ok (recur mid hi stop) (recur lo mid s)))))))))

(defn mac-raw [r out]
  (let [src (pathlib/Path out "full-compiler.kotoba") kseed (pathlib/Path out "full-compiler.kseed") raw (pathlib/Path out "full-compiler.raw")
        _ (.write_bytes src (full-compiler-source))
        c ((:run r) ["compile" (str src) "--target" "aarch64-macos" "--output" (str kseed)])
        _ (chk (zero? (.-returncode c)) ["aarch64-macos compile" (.-returncode c) (.decode (.-stderr c) "utf-8" "replace")])
        e ((:run r) ["extract-native" (str kseed) "--symbol" "main" "--output" (str raw)])
        m (re/search (b ":offset (\\d+), :length (\\d+), :arity 0}") (.-stdout e))]
    (chk (and (zero? (.-returncode e)) (some? m) (= (python/int (.group m 2)) (.-st_size (.stat raw)))) "extract-native main")
    (u/pydict "rawBytes" (.-st_size (.stat raw)) "rawSha256" (u/sha256-hex (.read_bytes raw)))))

(defn -main [& args]
  (let [compiler (.resolve (pathlib/Path (or (u/opt args "--compiler") (sys/exit "--compiler is required"))))
        out (.resolve (pathlib/Path (or (u/opt args "--output") (sys/exit "--output is required"))))
        floor-fns (python/int (or (u/opt args "--floor-fns") default-floor-fns))
        floor-raw (python/int (or (u/opt args "--floor-raw") default-floor-raw))
        skip-raw (some #{"--skip-raw"} args)
        ;; --floor-only (CI): one complete compile per build padded to the floor instead of the exact bisection, and a
        ;; negative control padded past MM-FN-CAP; the exact room needs ~18 complete compiles per build
        floor-only (some #{"--floor-only"} args)
        _ (.mkdir out ** :mode 0700 :parents true :exist_ok false)
        _ (chk (u/deq (u/bslice (.read_bytes compiler) 0 4) (u/bytes-of 0x7f 0x45 0x4c 0x46)) "an ELF native compiler")
        r (runner compiler out)
        report (pyenv "schema" "amu.native-full-build-capacity.v1" "status" "running" "compiler" (pin compiler)
                         "observer" (pin (rp "scripts/seed/check-full-build-capacity-native.cljc"))
                         "capacities" (u/pydict "MM-FN-CAP" (capacity "MM-FN-CAP") "MM-SIR-CAP" (capacity "MM-SIR-CAP"))
                         "floors" (u/pydict "functions" floor-fns "rawBytes" floor-raw)
                         "builds" (python/dict) "calls" (:calls r))
        save! (fn [] (.write_text (pathlib/Path out "full-build-capacity.json") (u/json-dump report)))
        sources (concat [["full-compiler" (full-compiler-source)]] (builds))
        rooms (vec (for [[name source] sources]
                     (let [[n stop] (if floor-only
                                      (let [[ok stop] ((:fits? r) name source floor-fns)] [(if ok floor-fns -1) stop])
                                      (room r name source))]
                       (operator/setitem (g report "builds") name
                                         (u/pydict "source" (u/pydict "bytes" (python/len source) "sha256" (u/sha256-hex source))
                                                   "functionRoom" n "limitedBy" stop "verdict" (if (>= n floor-fns) "PASS" "BELOW_FLOOR")))
                       (println (if floor-only
                                  (str name ": " (if (>= n floor-fns) "fits" "does not fit") " with " floor-fns " more one-line functions (floor-only)")
                                  (str name ": room for " n " one-line functions (next stops at " stop "; floor " floor-fns ")")))
                       (.flush sys/stdout)
                       (save!)
                       [name source n])))
        [tight-name tight-src tight-n] (first (sort-by #(nth % 2) rooms))]
    ;; negative control: pad the tightest build to floor - 1 functions of room; the verdict must refuse it
    (cond
      floor-only
      ;; 4096: about four times the measured room of every build, below what TOK / NODE could absorb first; a build
      ;; with more room than this fails the control and asks for a larger pad
      (let [added 4096
            [ok stop] ((:fits? r) (str tight-name "+pad") tight-src added)]
        (chk (and (not ok) (str/includes? (str stop) "E101 region 6")) ["negative control" tight-name added ok stop])
        (operator/setitem report "negativeControl" (u/pydict "build" tight-name "added" added "stop" (str stop) "refused" true))
        (println (str "negative control: " tight-name " + " added " -> " stop ", refused")))
      (< tight-n floor-fns)
      (operator/setitem report "negativeControl" (u/pydict "build" tight-name "skipped" "already below the floor"))
      :else
      (let [added (inc (- tight-n floor-fns))
            grown (operator/add tight-src (pad-fns added "zz-full-capacity-control"))
            [n _] (room r (str tight-name "+pad") grown)]
        (chk (= n (dec floor-fns)) ["negative control" tight-name added n])
        (operator/setitem report "negativeControl" (u/pydict "build" tight-name "added" added "functionRoom" n "verdict" "BELOW_FLOOR" "refused" true))
        (println (str "negative control: " tight-name " + " added " -> " n " left, refused"))))
    (when-not skip-raw
      (let [bound (raw-bound) row (mac-raw r out) left (- bound (g row "rawBytes"))]
        (operator/setitem row "bound" bound)
        (operator/setitem row "headroom" left)
        (operator/setitem row "verdict" (if (>= left floor-raw) "PASS" "BELOW_FLOOR"))
        (operator/setitem report "macGeneralRaw" row)
        (println (str "mac general raw image: " (g row "rawBytes") " of " bound " bytes, " left " left (floor " floor-raw ")"))))
    (let [low (vec (concat (for [[name _ n] rooms :when (< n floor-fns)] (str name "=" n))
                           (when (and (not skip-raw) (not= (g report "macGeneralRaw" "verdict") "PASS")) ["mac-general-raw"])))]
      (operator/setitem report "status" (if (empty? low) "PASS_FULL_BUILD_CAPACITY" "FAIL_FULL_BUILD_CAPACITY_BELOW_FLOOR"))
      (save!)
      (println (g report "status") (str/join " " low))
      (when (seq low)
        (sys/exit (str "complete-build capacity below its floor: " (str/join ", " low)
                       "; raise the static capacity (seed/MEMORY-MAP overrides) or the packager bound, or shrink the build"))))))

(when (some #(or (= % "check-full-build-capacity-native.cljc") (str/ends-with? % "/check-full-build-capacity-native.cljc")) sys/argv)
  (apply -main *command-line-args*))
