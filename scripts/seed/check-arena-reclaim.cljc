;; KOTOBA-1071: CI memory-reclamation regression guard.
;; Compiles refactor-suite and ksl-manifest with bin/amu and fails if peak RSS
;; exceeds their bounded ceilings (100 MiB for refactor-suite, 16 MiB for
;; ksl-manifest) or if stdout diverges from expected values.
;; Run: basilisp run -p scripts/seed scripts/seed/check-arena-reclaim.cljc -- --output DIR
(ns check-arena-reclaim
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import pathlib re subprocess sys))

(def cases
  [["refactor-suite"
    "docs/benchmarks/real-projects-20261221/projects/refactor-suite"
    "kotoba/refactor_suite/entry.kotoba"
    "995581707"
    (* 100 1024 1024)]
   ["ksl-manifest"
    "docs/benchmarks/real-projects-20261221/projects/ksl-manifest"
    "kotoba/ksl_bench/entry.kotoba"
    "941310477"
    (* 16 1024 1024)]])

(defn parse-rss [stderr]
  (let [m (re/search "(\\d+)\\s+maximum resident set size" stderr)]
    (if m (python/int (.group m 1)) -1)))

(defn main [amu output]
  (.mkdir output ** :parents true :exist_ok true)
  (doseq [[name proj-rel entry-rel expected ceiling] cases]
    (let [proj-dir (.joinpath u/root proj-rel)
          out-bin (.joinpath output name)
          comp (subprocess/run (python/list [(str amu) "compile" entry-rel "--source-path" "kotoba" "-o" (str out-bin) "--no-cache"])
                               ** :cwd (str proj-dir) :capture_output true :text true)]
      (when (not= (.-returncode comp) 0)
        (println (str "FAIL compile " name ": rc=" (.-returncode comp)))
        (println (.-stderr comp))
        (sys/exit 1))
      (let [r (subprocess/run (python/list ["/usr/bin/time" "-l" (str out-bin)])
                              ** :capture_output true :text true)
            out (.strip (.-stdout r))
            rss (parse-rss (.-stderr r))]
        (when (not= (.-returncode r) 0)
          (println (str "FAIL run " name ": rc=" (.-returncode r)))
          (sys/exit 1))
        (when (not= out expected)
          (println (str "FAIL output " name ": got=" out " expected=" expected))
          (sys/exit 1))
        (when (or (< rss 0) (> rss ceiling))
          (println (str "FAIL rss " name ": maxRss=" rss " ceiling=" ceiling))
          (sys/exit 1))
        (println (str "PASS " name ": out=" out " maxRssBytes=" rss " ceiling=" ceiling))
        (.flush sys/stdout))))
  (println "PASS_ARENA_RECLAIM_RSS_GUARD"))

(defn -main [& args]
  (let [amu (.resolve (pathlib/Path (or (u/opt args "--amu") (str (.joinpath u/root "bin/amu")))))
        out (.resolve (pathlib/Path (or (u/opt args "--output") (sys/exit "--output is required"))))]
    (main amu out)))

(when (some #(or (= % "check-arena-reclaim.cljc") (str/ends-with? % "/check-arena-reclaim.cljc")) sys/argv)
  (apply -main *command-line-args*))
