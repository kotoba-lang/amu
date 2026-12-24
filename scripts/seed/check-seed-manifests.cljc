;; Every list of compiler sources in seed/ (seed/*MANIFEST) must be complete: each compiles on its own (KOTOBA-1080).
;;
;; A module of a small list may start to use a function of a module that is only in FULL-MANIFEST. The full compiler
;; still builds, and the mistake is seen only while the pins are made. This check joins the modules of each list in
;; order, as the builders do, and compiles the result once for x86_64-linux. The compiler decides; this script only
;; stages bytes and starts processes. The lists are found by name, so a new list is checked without a change here.
;; A list may be left out only with a reason in `retired`, and then it must still fail: a list that works is checked.
;;
;; scripts/seed/repin-all-pins.cljc runs it before the first round, CI runs it in native-definition-cids. About 10 s.
;; Run: basilisp run -p scripts/seed scripts/seed/check-seed-manifests.cljc -- --output DIR [--compiler C]
;;   --compiler  a Linux compiler, or on a Mac a signed Mac compiler (default there: the pinned root)
(ns check-seed-manifests
  (:require [basilisp.string :as str]
            [gate-util :as u]
            [macos-image :as macos])
  (:import operator pathlib subprocess sys))

(def retired
  {"X86_64-LINUX-MANIFEST" "the cross compiler of build-x86_64-linux.py, refused since 2026-10-22 (scripts/seed/RETIRED.md)"})

(defn modules [path]
  (vec (filter #(and (seq %) (not (.startswith % "#"))) (.splitlines (.read_text path)))))

(defn compile- [compiler out source image]
  (let [args ["compile" source "--target" "x86_64-linux" "--output" image "--format" "static"]]
    (if (macos/available?)
      (macos/run compiler out args)
      (subprocess/run (python/list (map str [compiler "compile" (.joinpath out source) "--target" "x86_64-linux"
                                             "--output" (.joinpath out image) "--format" "static"]))
                      ** :cwd out :capture_output true :timeout 900
                      :env (python/dict {"PATH" "/nonexistent" "KEXE_STACK_BYTES" "8388608" "KEXE_ALLOW" "35,37,38,39"
                                         "KEXE_CAP_RESOURCES_35" (str out)})))))

(defn check-list
  "nil when the list is as expected, else the sentence that says what is wrong."
  [compiler out path]
  (let [name (.-name path)
        paths (modules path)
        missing (vec (remove #(.is_file (.joinpath u/root %)) paths))
        reason (get retired name)]
    (cond
      (seq missing) (str name " names files that do not exist: " (str/join " " missing))
      (not= (count paths) (count (set paths))) (str name " names a module twice")
      :else
      (let [stem (str/lower-case (str/replace name "_" "-"))]
        (.write_bytes (.joinpath out (str stem ".kotoba"))
                      (.join (u/bytes-of) (python/list (map #(operator/add (.read_bytes (.joinpath u/root %)) (u/bytes-of 10)) paths))))
        (let [r (compile- compiler out (str stem ".kotoba") (str stem ".elf"))
              ok (= 0 (.-returncode r))
              text (.decode (operator/add (.-stdout r) (.-stderr r)) "utf-8" "replace")]
          (println name (count paths) "modules:" (cond ok "compiles" reason (str "does not compile, left out: " reason) :else "DOES NOT COMPILE"))
          (cond (and ok reason) (str name " compiles again: take it out of `retired` in check-seed-manifests.cljc")
                (or ok reason) nil
                :else (str name " is not complete on its own. A module of the list uses something that no module of the list"
                           " defines; add that module, or use what the list has.\n" (subs text 0 (min 1200 (count text))))))))))

(defn -main [& args]
  (let [out (pathlib/Path (u/opt args "--output"))
        given (u/opt args "--compiler")
        compiler (cond given (.resolve (pathlib/Path given))
                       (macos/available?) (first (macos/root-images))
                       :else (.joinpath u/root "bin/amu-linux-x86_64"))
        lists (sort-by str (vec (.glob (.joinpath u/root "seed") "*MANIFEST")))]
    (.mkdir out ** :parents true :exist_ok false)
    (u/chk (some #(= "FULL-MANIFEST" (.-name %)) lists))
    (doseq [k (keys retired)] (u/chk (some #(= k (.-name %)) lists) (str "retired list is gone: " k)))
    (let [out (.resolve out)
          wrong (vec (keep #(check-list compiler out %) lists))]
      (doseq [w wrong] (.write sys/stderr (str "FAIL_SEED_MANIFEST: " w "\n")))
      (when (empty? wrong) (println "PASS_SEED_MANIFESTS" (count lists) "lists"))
      (sys/exit (if (empty? wrong) 0 1)))))

(when (some #(or (= % "check-seed-manifests.cljc") (str/ends-with? % "/check-seed-manifests.cljc")) sys/argv)
  (apply -main *command-line-args*))
