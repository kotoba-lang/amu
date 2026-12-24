;; The names people write first (KOTOBA-1076): println, sort, first, #(...), ["a" "b"] and the messages for the names that
;; do not exist. Runs every case of seed/tests/first-names/cases.txt with the public amu command and compares what it prints.
;; Compiling and running is amu's alone; this script writes the files and compares text.
;; Run (repo root): basilisp run -p scripts/seed scripts/seed/check-first-names.cljc -- [--amu bin/amu] [--only NAME]
(ns check-first-names
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import [concurrent.futures :as futures] pathlib re shutil subprocess sys tempfile))

(def cases-file (pathlib/Path u/root "seed/tests/first-names/cases.txt"))
(def kind-re (re/compile "^--- (out|err|stop)\\n" re/M))

(defn cases
  "[{:name :source :kind :want}] in the order of the file."
  []
  (vec (for [block (rest (re/split (re/compile "^## " re/M) (.read_text cases-file ** :encoding "utf-8")))]
         (let [[name body] (.split block "\n" 1)
               k (.search kind-re body)]
           (u/chk k (str "case without --- line: " name))
           {:name (.strip name)
            :source (subs body 0 (.start k))
            :kind (.group k 1)
            :want (.strip (subs body (.end k)) "\n")}))))

(defn long-text
  "<<N TEXT>> stands for TEXT written N times, @ in it for the number of the copy: programs too long to write down."
  [source]
  (re/sub "<<(\\d+) (.*?)>>"
          (fn [m] (str/join (map #(.replace (.group m 2) "@" (str %)) (range (int (.group m 1))))))
          source))

(defn whole-program [text]
  (let [source (long-text text)] (if (.startswith (.lstrip source) "(ns")
    source
    (str "(ns t (:export [main]))\n"
         (if (str/includes? source "(defn main") source (str "(defn main [] :i64\n" (.rstrip source) "\n0)\n"))))))

(defn run-case [amu dir {:keys [name source kind want]}]
  (let [f (.joinpath dir (str (re/sub "\\W" "_" name) ".kotoba"))
        _ (.write_text f (whole-program source) ** :encoding "utf-8")
        run (fn [command] (subprocess/run (python/list [(str amu) command (str f)]) ** :capture_output true :encoding "utf-8" :errors "replace" :timeout 120))
        checked (run "check")
        r (run "run")
        code (.-returncode r)
        out (.-stdout r)
        err (.replace (.-stderr r) (str dir "/") "")
        has-all? (every? #(str/includes? err %) (.split want "\n"))
        ok (case kind
             "out" (and (zero? code) (zero? (.-returncode checked)) (= (.strip (.removesuffix out "0\n") "\n") want))
             "err" (and (not (zero? code)) (= out "") has-all?)
             "stop" (and (not (zero? code)) (zero? (.-returncode checked)) has-all?))]
    {:name name :ok ok :got (str "exit " code "\n" out err)}))

(defn -main [& args]
  (let [amu (.resolve (pathlib/Path (or (u/opt args "--amu") "bin/amu")))
        only (u/opt args "--only")
        chosen (filterv #(or (nil? only) (= only (:name %))) (cases))
        dir (pathlib/Path (tempfile/mkdtemp ** :prefix "amu-first-names-"))
        pool (futures/ThreadPoolExecutor 6)
        results (vec (.map pool (fn [c] (run-case amu dir c)) (python/list chosen)))
        bad (remove :ok results)]
    (shutil/rmtree dir)
    (u/chk (seq chosen) "no case has this name")
    (doseq [{:keys [name got]} bad] (println "FAIL" name) (println got))
    (println (count (filter :ok results)) "of" (count results) "cases")
    (when (seq bad) (sys/exit 1))
    (println "PASS_FIRST_NAMES")))

(when (some #(or (= % "check-first-names.cljc") (str/ends-with? % "/check-first-names.cljc")) sys/argv)
  (apply -main *command-line-args*))
