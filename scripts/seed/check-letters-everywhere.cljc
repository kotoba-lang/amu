;; A letter of two, three or four bytes at every place of a text (KOTOBA-1094). amu counts texts in bytes, and a text that is
;; cut at a counted byte ends the program when the cut falls inside a letter. So each case here has a word of the user in one
;; place (a file name, a folder, an option, a namespace, a function, a string, a comment, wrong code, a damaged lock ...), the
;; word has one such letter behind 0 to 40 ASCII letters, and amu must say what it says for the same word with an ASCII letter.
;; Compiling and running is amu's alone; this script writes the files and compares text.
;; Run (repo root): basilisp run -p scripts/seed scripts/seed/check-letters-everywhere.cljc -- [--amu bin/amu] [--only NAME] [--part I/N] [--jobs N]
(ns check-letters-everywhere
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import [concurrent.futures :as futures] os pathlib re shutil subprocess sys tempfile))

(def cases-file (pathlib/Path u/root "seed/tests/letters-everywhere/cases.txt"))
(def places 41)
(def letters ["é" "日" "😀"])

(defn word
  "The word with `letter` behind k ASCII letters; every second word ends with the letter."
  [letter k]
  (str (apply str (repeat k "q")) letter (if (even? k) "q" "")))

(defn cases
  "Blocks `## NAME`, lines `$ ARGS` (one call of amu each; `$0 ARGS` when it must end well; no call may end with a signal or 120), and `=== PATH` before the text of each file. WORD is the
  word, BADBYTE a byte that is no UTF-8 (in a file or an argument)."
  []
  (vec (for [block (rest (re/split (re/compile "^## " re/M) (.read_text cases-file ** :encoding "utf-8")))]
         (let [[head & files] (re/split (re/compile "^=== " re/M) block)
               lines (vec (.split head "\n"))]
           {:name (.strip (first lines))
            :calls (vec (for [l (rest lines) :when (.startswith l "$")]
                          (let [[mark & args] (.split l " ")] {:well (= mark "$0") :args (vec args)})))
            :files (vec (for [f files] (vec (.split f "\n" 1))))}))))

(defn plain
  "The output without what depends on the length of the word: numbers of bytes and digests."
  [text w letter]
  (->> (.replace (.replace text w "WORD") (str "\\" letter "'") "\\LETTER'")
       (re/sub "[0-9a-f]{64}" "DIGEST")
       (re/sub "bafyrei[a-z2-7]+" "CID")
       (re/sub "(bytes |byte |bytes\"?[:=] ?)[0-9]+" "\\1N")))

(defn run-word [amu dir {:keys [calls files]} letter k]
  (let [w (word letter k)
        put #(.replace % "WORD" w)]
    (doseq [[path text] files]
      (let [f (.joinpath dir (put path))]
        (.mkdir (.-parent f) ** :parents true :exist_ok true)
        (.write_bytes f (.replace (.encode (put text) "utf-8") (.encode "BADBYTE" "ascii") (python/bytes #py [255])))))
    (let [env (doto (python/dict os/environ) (.update (python/dict {"HOME" (str (.joinpath dir "home")) "XDG_CACHE_HOME" (str (.joinpath dir "cache"))})))]
      (.mkdir (.joinpath dir "home") ** :exist_ok true)
      (str/join (for [{:keys [well args]} calls]
                  (let [r (subprocess/run (python/list (cons (str amu) (map #(.replace (put %) "BADBYTE" (.decode (python/bytes #py [255]) "utf-8" "surrogateescape")) args))) ** :cwd (str dir) :env env :capture_output true :timeout 120)
                        text #(.replace (.decode % "utf-8" "replace") (str dir) "DIR")]
                    (plain (str (when (or (and well (not (zero? (.-returncode r)))) (neg? (.-returncode r)) (= 120 (.-returncode r)) (> (.-returncode r) 128)) "MUST END WELL ") "exit " (.-returncode r) "\n" (text (.-stdout r)) (text (.-stderr r))) w letter)))))))

(defn run-place
  "The differences of one case with the letter behind k letters."
  [amu top case k]
  (let [dir (pathlib/Path (tempfile/mkdtemp ** :dir (str top)))
        at (fn [name letter] (let [d (.joinpath (.resolve dir) name)] (.mkdir d) (run-word amu d case letter k)))
        want (at "ascii" "z")
        bad (vec (for [[i letter] (map-indexed vector letters)
                       :let [got (at (str "letter" i) letter)]
                       :when (or (not= got want) (str/includes? want "MUST END WELL "))]
                   (str (:name case) ", " letter " behind " k " letters\n" got "--- the same with an ASCII letter\n" want)))]
    (shutil/rmtree dir)
    {:want want :bad bad}))

(defn -main [& args]
  (let [amu (.resolve (pathlib/Path (or (u/opt args "--amu") "bin/amu")))
        only (u/opt args "--only")
        ;; amu on macOS ends without a sentence when an argument is not UTF-8 (open, KOTOBA-1094)
        chosen (filterv #(and (or (nil? only) (= only (:name %))) (not (and (= sys/platform "darwin") (.startswith (:name %) "linux-")))) (cases))
        top (pathlib/Path (tempfile/mkdtemp ** :prefix "amu-letters-"))
        pool (futures/ThreadPoolExecutor (python/int (or (u/opt args "--jobs") "6")))
        [part parts] (map int (.split (or (u/opt args "--part") "0/1") "/"))
        jobs (vec (for [c chosen k (range places) :when (= part (rem k parts))] [c k]))
        results (vec (.map pool (fn [[c k]] (run-place amu top c k)) (python/list jobs)))
        firsts (into {} (reverse (map (fn [[c _] r] [(:name c) r]) jobs results)))
        failed (group-by first (mapcat (fn [[c _] r] (map #(vector (:name c) %) (:bad r))) jobs results))]
    (shutil/rmtree top)
    (u/chk (seq chosen) "no case has this name")
    (when (some #{"--show"} args) (doseq [c chosen] (println "##" (:name c)) (println (:want (get firsts (:name c))))))
    (doseq [[name bad] failed] (println "FAIL" (count bad) "of" (* (count (range part places parts)) (count letters)) (second (first bad))))
    (println (- (count chosen) (count failed)) "of" (count chosen) "places")
    (when (seq failed) (sys/exit 1))
    (println "PASS_LETTERS_EVERYWHERE")))

(when (some #(or (= % "check-letters-everywhere.cljc") (str/ends-with? % "/check-letters-everywhere.cljc")) sys/argv)
  (apply -main *command-line-args*))
