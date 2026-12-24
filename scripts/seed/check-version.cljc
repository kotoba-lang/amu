;; Check single-source-of-truth version consistency across VERSION, seed/75-x86_64-static.kotoba,
;; and an optional release tag (--tag vX.Y.Z... or GITHUB_REF=refs/tags/v...).
;; Run (repo root): basilisp run -p scripts/seed scripts/seed/check-version.cljc -- [--tag TAG]
(ns check-version
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import os pathlib re sys))

(def version-re (re/compile "^v\\d+\\.\\d+\\.\\d+(?:[-+][A-Za-z0-9.-]+)?$"))

(defn -main [& args]
  (let [vpath (pathlib/Path u/root "VERSION")
        ver (.strip (.read_text vpath))
        _ (when-not (.match version-re ver)
            (sys/exit (str "FAIL VERSION invalid semver tag: " (python/repr ver))))
        s75 (.read_text (pathlib/Path u/root "seed/75-x86_64-static.kotoba"))
        m (re/search "\\(def AMU-VERSION \"([^\"]+)\"\\)" s75)
        _ (when-not m (sys/exit "FAIL seed/75-x86_64-static.kotoba missing (def AMU-VERSION \"...\")"))
        s75-ver (.group m 1)
        _ (when-not (= ver s75-ver)
            (sys/exit (str "FAIL version mismatch: VERSION=" ver " seed/75-x86_64-static.kotoba=" s75-ver)))
        cli-json (u/read-json (pathlib/Path u/root "seed/bootstrap/aarch64-macos/cli.json"))
        cli-ver (get cli-json "version")
        _ (when (and cli-ver (not= ver cli-ver))
            (sys/exit (str "FAIL version mismatch: VERSION=" ver " cli.json=" cli-ver)))
        explicit-tag (u/opt args "--tag")
        ref (.get os/environ "GITHUB_REF" "")
        tag (or explicit-tag (when (.startswith ref "refs/tags/v") (subs ref (count "refs/tags/"))))
        _ (when (and tag (not= tag ver))
            (sys/exit (str "FAIL release tag mismatch: tag=" tag " VERSION=" ver)))]
    (println "OK version" ver (if tag (str "tag=" tag) ""))))

(when (some #(or (= % "check-version.cljc") (str/ends-with? % "/check-version.cljc")) sys/argv)
  (apply -main *command-line-args*))
