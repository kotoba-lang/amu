;; KOTOBA-1071: automatic release of memory on macOS.
;; 1) Compiles refactor-suite and ksl-manifest with bin/amu. Fails when the result differs or the peak memory is above the ceiling.
;; 2) The same for the four fuzz/differential/cases/release-bounded-* programs: each makes far more pairs, strings or vectors in
;;    all than its arena holds, so it only ends when memory is released on the way.
;; 3) Runs every program of fuzz/differential/cases and some random ones with fuzz/differential/run.py, which compares full results;
;;    once as one module and once as two (--project).
;; Run: basilisp run -p scripts/seed scripts/seed/check-arena-reclaim.cljc -- --output DIR [--amu AMU]
(ns check-arena-reclaim
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import pathlib re subprocess sys))

(def ceiling (* 16 1024 1024))
(def projects
  [["refactor-suite" "docs/benchmarks/real-projects-20261221/projects/refactor-suite" "kotoba/refactor_suite/entry.kotoba" "995581707"]
   ["ksl-manifest" "docs/benchmarks/real-projects-20261221/projects/ksl-manifest" "kotoba/ksl_bench/entry.kotoba" "941310477"]])
(def bounded ["pairs" "strings" "vectors" "conj"])
(def cases (.joinpath u/root "fuzz/differential/cases"))

(defn- run [argv & {:keys [cwd]}]
  (subprocess/run (python/list (map str argv)) ** :cwd (str (or cwd u/root)) :capture_output true :text true))

(defn- observe [amu output name argv cwd expected]
  (let [image (.joinpath output name)
        built (run (concat [amu "compile"] argv ["-o" image "--no-cache"]) :cwd cwd)
        _ (u/chk (zero? (.-returncode built)) [name "compile" (.-stdout built) (.-stderr built)])
        r (run ["/usr/bin/time" "-l" image])
        peak (re/search "(\\d+)\\s+maximum resident set size" (.-stderr r))]
    (u/chk (and (zero? (.-returncode r)) (= expected (.strip (.-stdout r)))) [name (.-returncode r) (.-stdout r) (.-stderr r)])
    (u/chk (and peak (<= (python/int (.group peak 1)) ceiling)) [name "peak memory" (when peak (.group peak 1)) "ceiling" ceiling])
    (println "PASS" name expected "peak bytes" (.group peak 1))
    (.flush sys/stdout)))

(defn main [amu output]
  (.mkdir output ** :parents true :exist_ok true)
  (doseq [[name dir entry expected] projects]
    (observe amu output name [entry "--source-path" "kotoba"] (.joinpath u/root dir) expected))
  (doseq [kind bounded]
    (let [source (.joinpath cases (str "release-bounded-" kind ".kotoba"))
          expected (.group (re/match ";; expect: (\\S+)" (.read_text source)) 1)]
      (observe amu output (str "bounded-" kind) [source] nil expected)))
  (doseq [more [[] ["--project"]]]
    (let [r (run (concat [sys/executable (.joinpath u/root "fuzz/differential/run.py") "--compiler" amu "--target" "macos"
                          "--mode" "shared" "--count" "50" "--cases" cases] more))]
      (println (.-stdout r))
      (u/chk (zero? (.-returncode r)) (.-stderr r))))
  (println "PASS_ARENA_RECLAIM_RSS_GUARD"))

(defn -main [& args]
  (main (.resolve (pathlib/Path (or (u/opt args "--amu") (str (.joinpath u/root "bin/amu")))))
        (.resolve (pathlib/Path (or (u/opt args "--output") (sys/exit "--output is required"))))))

(when (some #(or (= % "check-arena-reclaim.cljc") (str/ends-with? % "/check-arena-reclaim.cljc")) sys/argv)
  (apply -main *command-line-args*))
