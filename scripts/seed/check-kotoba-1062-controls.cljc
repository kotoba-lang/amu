;; Native tamper & budget control checks for KOTOBA-1062 (of-run/cf-run index + T2 expansion budgets).
;; Compiles a small seed-main harness against seed/MANIFEST modules up through seed/41-a64gen.kotoba
;; using the repo's native Mac root compiler and runs it natively.
;; Run: basilisp run -p scripts/seed scripts/seed/check-kotoba-1062-controls.cljc -- --output DIR
(ns check-kotoba-1062-controls
  (:require [basilisp.string :as str]
            [gate-util :as u]
            [macos-native-lib :as mac])
  (:import pathlib re sys))

(def harness-src
  "
(defn- k1062-build-sample [] :vector-i64
  ;; Minimal valid synthetic M with 2 functions:
  ;; f1: framed function [1..11) containing one cf-charge at [3..8)
  ;; f2: helper function [11..15) with a branch/nop
  ;; label 1 -> 3, fix 1 -> BL26 at 12 targeting f1 (aux 0)
  (let [M0 (-> (vector-alloc MM-WORDS)
               (gn-put MM-ERR 0)
               (gn-put MM-SIR-N 3)
               (gn-put MM-FN-N 3)
               (gn-put MM-LABEL-N 2)
               (gn-put MM-CODE-N 15)
               (gn-put MM-FIX-N 2)
               ;; SIR[1] = OP-FN f1
               (gn-put (+ MM-SIR-BASE (* 1 MM-SIR-W) IF-OP) OP-FN)
               (gn-put (+ MM-SIR-BASE (* 1 MM-SIR-W) IF-A) 1)
               ;; SIR[2] = OP-FN f2
               (gn-put (+ MM-SIR-BASE (* 2 MM-SIR-W) IF-OP) OP-FN)
               (gn-put (+ MM-SIR-BASE (* 2 MM-SIR-W) IF-A) 2)
               ;; FN 1: code 1, sir 1, kind FK-DEFN
               (gn-put (+ MM-FN-BASE (* 1 MM-FN-W) FF-CODE) 1)
               (gn-put (+ MM-FN-BASE (* 1 MM-FN-W) FF-SIR) 1)
               (gn-put (+ MM-FN-BASE (* 1 MM-FN-W) FF-KIND) FK-DEFN)
               ;; FN 2: code 11, sir 2, kind FK-DEFN
               (gn-put (+ MM-FN-BASE (* 2 MM-FN-W) FF-CODE) 11)
               (gn-put (+ MM-FN-BASE (* 2 MM-FN-W) FF-SIR) 2)
               (gn-put (+ MM-FN-BASE (* 2 MM-FN-W) FF-KIND) FK-DEFN)
               ;; CODE[1..10] for f1: stp, mov sp, nop, cf-charge (5 words at 3..7), nop, brk 1
               (gn-put (+ MM-CODE-BASE 1) (enc-stp-pre 29 30 31 -16))
               (gn-put (+ MM-CODE-BASE 2) (enc-mov-sp 29 31))
               (gn-put (+ MM-CODE-BASE 3) (enc-ldr 16 7 CTX-FUEL))
               (gn-put (+ MM-CODE-BASE 4) (enc-subs-i 16 16 1))
               (gn-put (+ MM-CODE-BASE 5) (enc-bcond (enc-cond-hs) 2))
               (gn-put (+ MM-CODE-BASE 6) (enc-brk 0))
               (gn-put (+ MM-CODE-BASE 7) (enc-str 16 7 CTX-FUEL))
               (gn-put (+ MM-CODE-BASE 8) 0xd503201f)
               (gn-put (+ MM-CODE-BASE 9) 0xd503201f)
               (gn-put (+ MM-CODE-BASE 10) (enc-brk 1))
               ;; CODE[11..14] for f2: nops + brk 1
               (gn-put (+ MM-CODE-BASE 11) 0xd503201f)
               (gn-put (+ MM-CODE-BASE 12) 0xd503201f)
               (gn-put (+ MM-CODE-BASE 13) 0xd503201f)
               (gn-put (+ MM-CODE-BASE 14) (enc-brk 1))
               ;; LABEL 1 -> 3 (inside f1)
               (gn-put (+ MM-LABEL-BASE 1) 3)
               ;; FIX 1: at 12 (in f2), BL26 targeting f1, aux 0
               (gn-put (+ MM-FIX-BASE (* 1 MM-FIX-W) XF-AT) 12)
               (gn-put (+ MM-FIX-BASE (* 1 MM-FIX-W) XF-KIND) FX-BL26)
               (gn-put (+ MM-FIX-BASE (* 1 MM-FIX-W) XF-TARGET) 1)
               (gn-put (+ MM-FIX-BASE (* 1 MM-FIX-W) XF-AUX) 0))]
    M0))

(defn- k1062-expect [ok :bool code :i64] :i64
  (if ok 0 (let [w (io-err (string-concat \"FAIL k1062 code=\" (string-concat (mem-u2dec code) \"\\n\")))] code)))

(defn- seed-main [] :i64
  ;; 1. Verify T2 expansion budget constants (never blanket-disabled, bounded)
  (let [e1 (k1062-expect (and (= t2-xdepth-max 4) (> t2-xtry-max 0) (<= t2-xtry-max 256)
                              (> t2-xkept-max 0) (<= t2-xkept-max 128)
                              (> t2-xwords-max 0) (<= t2-xwords-max 1536)
                              (> t2-xcost-max 0) (<= t2-xcost-max 16384)) 1)
        ;; 2. Baseline index valid and fingerprint matches
        M (k1062-build-sample)
        idx (of-idx-build M)
        fp0 (of-idx-fp M)
        e2 (k1062-expect (and (of-idx-valid? M idx) (= (vector-at idx 6) fp0) (= (vector-at idx (+ (vector-at idx 9) 1)) 11)) 2)
        ;; 3. Same-length code mutation (swap nop at 8 with brk 0, identical MM-CODE-N)
        Mcode (gn-put M (+ MM-CODE-BASE 8) (enc-brk 0))
        e4 (k1062-expect (and (not (of-idx-valid? Mcode idx)) (not= (of-idx-fp Mcode) fp0)) 4)
        Mr1 (gn-put Mcode (+ MM-CODE-BASE 8) 0xd503201f)
        ;; 4. Same-length fixup mutation (XF-AUX 0 -> 1, identical MM-FIX-N)
        Mfix (gn-put Mr1 (+ MM-FIX-BASE (* 1 MM-FIX-W) XF-AUX) 1)
        e5 (k1062-expect (and (not (of-idx-valid? Mfix idx)) (not= (of-idx-fp Mfix) fp0)) 5)
        Mfix-cf (cf-run Mfix)
        e6 (k1062-expect (= (sf-word Mfix-cf 6) (enc-brk 0)) 6)
        Mr2 (gn-put Mfix-cf (+ MM-FIX-BASE (* 1 MM-FIX-W) XF-AUX) 0)
        ;; 5. Same-length label mutation (LABEL 1: 3 -> 4, identical MM-LABEL-N)
        Mlab (gn-put Mr2 (+ MM-LABEL-BASE 1) 4)
        e7 (k1062-expect (and (not (of-idx-valid? Mlab idx)) (not= (of-idx-fp Mlab) fp0)) 7)
        Mr3 (gn-put Mlab (+ MM-LABEL-BASE 1) 3)
        ;; 6. Same-length FF-CODE mutation (identical MM-FN-N)
        Mfn (gn-put Mr3 (+ MM-FN-BASE (* 2 MM-FN-W) FF-CODE) 12)
        e8 (k1062-expect (and (not (of-idx-valid? Mfn idx)) (not= (of-idx-fp Mfn) fp0)) 8)
        Mr4 (gn-put Mfn (+ MM-FN-BASE (* 2 MM-FN-W) FF-CODE) 11)
        ;; 7. Same-length external raw branch mutation into interior of f1 (at 12 -> 5, delta = -7)
        Mbr (gn-put Mr4 (+ MM-CODE-BASE 12) (enc-b -7))
        idx-br (of-idx-build Mbr)
        e9 (k1062-expect (and (not (of-idx-valid? Mbr idx))
                              (not= (bit-and (vector-at idx-br (+ (vector-at idx-br 10) 1)) 2) 0)) 9)
        Mbr-cf (cf-run Mbr)
        e10 (k1062-expect (= (sf-word Mbr-cf 6) (enc-brk 0)) 10)
        Mr5 (gn-put Mbr-cf (+ MM-CODE-BASE 12) 0xd503201f)
        ;; 8. Same-length FX-LIT32 immediately before f2 (at 10, start of f2 = 11)
        Mlit (-> Mr5
                 (gn-put (+ MM-FIX-BASE (* 1 MM-FIX-W) XF-AT) 10)
                 (gn-put (+ MM-FIX-BASE (* 1 MM-FIX-W) XF-KIND) FX-LIT32))
        idx-lit (of-idx-build Mlit)
        e11 (k1062-expect (not= (bit-and (vector-at idx-lit (+ (vector-at idx-lit 10) 2)) 16) 0) 11)
        Mr6 (-> Mlit
                (gn-put (+ MM-FIX-BASE (* 1 MM-FIX-W) XF-AT) 12)
                (gn-put (+ MM-FIX-BASE (* 1 MM-FIX-W) XF-KIND) FX-BL26))
        ;; 9. Duplicate FF-CODE overlap detection sets bit 0 on both functions
        Mov (gn-put Mr6 (+ MM-FN-BASE (* 2 MM-FN-W) FF-CODE) 1)
        idx-ov (of-idx-build Mov)
        e12 (k1062-expect (and (not= (bit-and (vector-at idx-ov (+ (vector-at idx-ov 10) 1)) 1) 0)
                               (not= (bit-and (vector-at idx-ov (+ (vector-at idx-ov 10) 2)) 1) 0)) 12)
        ;; 10. Unmutated cf-run compacts f1's BRK0 at 6 -> STR, cold BRK0 at end-1 (10)
        Mr7 (gn-put Mov (+ MM-FN-BASE (* 2 MM-FN-W) FF-CODE) 11)
        e2b (k1062-expect (of-idx-valid? Mr7 idx) 13)
        Mc (cf-run Mr7)
        e3 (k1062-expect (and (= (sf-word Mc 6) (enc-str 16 7 CTX-FUEL))
                              (= (sf-word Mc 10) (enc-brk 0))) 3)
        err (+ e1 e2 e2b e3 e4 e5 e6 e7 e8 e9 e10 e11 e12)]
    (if (= err 0) (let [w (io-out \"PASS_KOTOBA_1062_CONTROLS\\n\")] 0) 1)))
")

(defn main [out]
  (let [root u/root
        desc (u/read-json mac/root-descriptor)
        compiler (.joinpath root (u/geti (u/geti desc "compiler") "path"))
        packager (.joinpath root (u/geti (u/geti desc "packager") "path"))
        mods (loop [lines (filter #(and (seq %) (not (.startswith % "#")))
                                  (.splitlines (.read_text (.joinpath root "seed/MANIFEST"))))
                    acc []]
               (if-let [m (first lines)]
                 (if (= m "seed/42-layout.kotoba")
                   (conj acc m)
                   (recur (rest lines) (conj acc m)))
                 acc))
        _ (u/chk (= (last mods) "seed/42-layout.kotoba"))
        _ (.mkdir out ** :parents true :mode 0700 :exist_ok false)
        src (.joinpath out "k1062-controls.kotoba")
        text (str (apply str (for [m mods] (str (.read_text (.joinpath root m)) "\n"))) harness-src)
        _ (.write_text src text)
        _ (mac/native-run compiler out ["compile" (.-name src) "--target" "aarch64-macos" "--output" "controls.kseed"])
        ex (mac/native-run compiler out ["extract-native" "controls.kseed" "--symbol" "main" "--output" "controls.raw"])
        m (re/search (.encode ":offset (\\d+), :length (\\d+), :arity 0}") (.-stdout ex))
        _ (u/chk m "missing extract offset")
        unsigned (.joinpath out "controls-unsigned.macho")
        signed (.joinpath out "controls.macho")
        _ (mac/native-run packager out [(.-name unsigned) "controls.raw" "fs2-cli-stdio-general" (.decode (.group m 1))])
        _ (mac/sign unsigned signed)
        res (mac/native-run signed out [])]
    (println (.strip (.decode (.-stdout res))))
    (u/chk (str/includes? (.decode (.-stdout res)) "PASS_KOTOBA_1062_CONTROLS"))))

(defn -main [& args]
  (main (.resolve (pathlib/Path (or (u/opt args "--output") (sys/exit "--output is required"))))))

(when (some #(or (= % "check-kotoba-1062-controls.cljc") (str/ends-with? % "/check-kotoba-1062-controls.cljc")) sys/argv)
  (apply -main *command-line-args*))
