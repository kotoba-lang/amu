;; No definition may lose its identity (KOTOBA-1080).
;;
;; `definition-cids` gives each definition of a program its CID, or says REFUSED when it cannot. A change of the
;; compiler or of the library text can make a definition unidentifiable without any other sign. This check runs the
;; command over all programs of examples/, seed/tests/ and the measured projects, and compares with the recorded
;; state (seed/tests/definition-identities.json): every named definition that had an identity still has one, and no
;; file has fewer identities than before. CIDs may change; that belongs in an ADR and in the release notes.
;; Names that start with __ are the library's own and are numbered anew when the library changes, so only their
;; number counts.
;;
;; Two controls run as well: stops with different numbers are different definitions, and a recorded state with one
;; more definition than the compiler gives is refused.
;; Run: basilisp run -p scripts/seed scripts/seed/check-definition-identities.cljc -- --output DIR [--compiler C]
;;   --compiler  a Linux compiler, or on a Mac a signed Mac compiler (default there: the pinned root)
;;   --record    writes the state of this compiler; the losses are still printed, and the difference is reviewed
(ns check-definition-identities
  (:require [basilisp.string :as str]
            [gate-util :as u]
            [macos-image :as macos])
  (:import [concurrent.futures :as futures] json os pathlib subprocess sys))

(def state-path (.joinpath u/root "seed/tests/definition-identities.json"))
(def places ["examples" "seed/tests" "docs/benchmarks/real-projects-20261221/projects"])

(defn programs []
  (vec (sort (for [place places
                   f (vec (.rglob (.joinpath u/root place) "*.kotoba"))]
               (.as_posix (.relative_to f u/root))))))

(defn identities
  "The [name cid] rows of one staged program."
  [compiler out file]
  (let [r (if (macos/available?)
            (macos/run compiler out ["definition-cids" file])
            (subprocess/run (python/list (map str [compiler "definition-cids" (.joinpath out file)]))
                            ** :cwd out :capture_output true :timeout 120
                            :env (python/dict {"PATH" "/nonexistent" "KEXE_STACK_BYTES" "8388608" "KEXE_ALLOW" "35,37,38,39"
                                               "KEXE_CAP_RESOURCES_35" (str out)})))]
    (vec (for [line (.splitlines (.decode (.-stdout r) "utf-8" "replace"))
               :let [cells (vec (.split line "\t"))]
               :when (and (= 2 (count cells)) (.startswith (second cells) "bafy"))]
           cells))))

(defn summary [rows]
  (let [names (map first rows)]
    {:total (count rows) :names (vec (sort (remove #(.startswith % "__") names)))}))

(defn losses [before now]
  (vec (for [[file old] (sort-by first before)
             :let [new (get now file)
                   gone (when new (vec (remove (set (:names new)) (:names old))))]
             :when (or (nil? new) (seq gone) (< (:total new) (:total old)))]
         (if (nil? new)
           (str file " is in the recorded state but not in the tree")
           (str file ": " (:total old) " identities before, " (:total new) " now"
                (when (seq gone) (str "; without identity now: " (str/join " " (take 20 gone)))))))))

(defn read-state []
  (let [files (u/geti (u/read-json state-path) "files")]
    (into {} (for [f (python/list files) :let [v (u/geti files f)]]
               [f {:total (u/geti v "total") :names (vec (u/geti v "names"))}]))))

(defn write-state [now]
  (.write_text state-path
               (str (json/dumps (u/pydict "schema" "amu.definition-identities.v1"
                                          "command" "scripts/seed/check-definition-identities.cljc --record"
                                          "files" (u/pydict-from (for [[f v] (sort-by first now) :when (pos? (:total v))]
                                                                   [f (u/pydict "total" (:total v) "names" (python/list (:names v)))])))
                                ** :indent 1 :ensure_ascii false) "\n")))

(defn -main [& args]
  (let [out (pathlib/Path (u/opt args "--output"))
        given (u/opt args "--compiler")
        compiler (cond given (.resolve (pathlib/Path given))
                       (macos/available?) (first (macos/root-images))
                       :else (.joinpath u/root "bin/amu-linux-x86_64"))
        files (programs)]
    (.mkdir out ** :parents true :exist_ok false)
    (let [out (.resolve out)
          stage (fn [i text] (let [name (str "p" i ".kotoba")] (.write_bytes (.joinpath out name) text) name))
          staged (vec (map-indexed (fn [i f] (stage i (.read_bytes (.joinpath u/root f)))) files))
          pool (futures/ThreadPoolExecutor (min 4 (or (os/cpu_count) 1)))
          rows (vec (.map pool (fn [f] (identities compiler out f)) (python/list staged)))
          now (into {} (map (fn [f r] [f (summary r)]) files rows))
          stop (fn [n] (identities compiler out (stage (str "stop" n) (.encode (str "(ns s (:export [main]))\n(defn main [] :i64 (__r6-stop " n "))\n")))))
          total (reduce + (map :total (vals now)))
          before (if (.is_file state-path) (read-state) {})
          lost (losses before now)
          record? (some #{"--record"} args)
          [a b] [(stop 17) (stop 18)]
          some-file (first (filter #(seq (:names (get now %))) files))
          more (update (get now some-file) :names conj "a-definition-that-is-not-there")
          wrong (cond-> []
                  (not (and (= 1 (count a)) (= 1 (count b)) (not= a b)))
                  (conj (str "stops with the numbers 17 and 18 must be two identified, different definitions: " a " " b))
                  (not= 1 (count (losses {some-file more} now)))
                  (conj "the control with one more recorded definition was not refused"))]
      (.shutdown pool)
      (println (count files) "programs," (count (filter #(pos? (:total %)) (vals now))) "with identities," total "definitions;"
               "recorded" (reduce + (map :total (vals before))))
      (doseq [w (concat lost wrong)] (.write sys/stderr (str "FAIL_DEFINITION_IDENTITY: " w "\n")))
      (when record? (write-state now) (println "recorded" (str state-path)))
      (if (or (seq wrong) (and (seq lost) (not record?)))
        (sys/exit 1)
        (println "PASS_DEFINITION_IDENTITIES")))))

(when (some #(or (= % "check-definition-identities.cljc") (str/ends-with? % "/check-definition-identities.cljc")) sys/argv)
  (apply -main *command-line-args*))
