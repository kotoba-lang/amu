;; Invariant check for seed/70-x86_64-linux.kotoba branchless chain lowering (KOTOBA-1095).
;; Ensures:
;;   1. xg-bc-leaf-end bounds IF-A from both below (>= a t) and above (< a (+ t 4), < a 48).
;;   2. xg-demote-rax refuses to move rax into r10 while S[193] != 0.
;;   3. xg-bc-emit-leaf-m pins S[193] = 1 when (not to-r10?), restores prev-pin, and fails closed if S[183] >= 0.
;; Run: basilisp run scripts/seed/check-x86-bc-safety.cljc
(ns check-x86-bc-safety
  (:require [basilisp.string :as str])
  (:import pathlib sys))

(defn body-of [src name]
  (let [needle (str "(defn- " name " ")
        i (.find src needle)]
    (when (< i 0) (throw (ex-info (str "missing " name) {})))
    (let [j (.find src "\n(defn-" (+ i 1))]
      (if (< j 0) (subs src i) (subs src i j)))))

(defn check-source [src]
  (let [demote (body-of src "xg-demote-rax")
        leaf-end (body-of src "xg-bc-leaf-end")
        emit-leaf (body-of src "xg-bc-emit-leaf-m")]
    (when-not (str/includes? demote "(= (vector-at S 193) 0)")
      (throw (ex-info "xg-demote-rax must check (= (vector-at S 193) 0) before moving rax to r10" {})))
    (when-not (and (str/includes? leaf-end "(>= a t)")
                   (str/includes? leaf-end "(< a (+ t 4))")
                   (str/includes? leaf-end "(< a 48)"))
      (throw (ex-info "xg-bc-leaf-end must bound IF-A with (>= a t), (< a (+ t 4)), and (< a 48)" {})))
    (when-not (and (str/includes? emit-leaf "(vector-assoc! S 193 (if to-r10? prev-pin 1))")
                   (str/includes? emit-leaf "(and (not to-r10?) (>= (vector-at S 183) 0))")
                   (str/includes? emit-leaf "(xg-err m1 7102 -1)")
                   (str/includes? emit-leaf "(vector-assoc! 193 prev-pin)"))
      (throw (ex-info "xg-bc-emit-leaf-m must pin S[193], fail closed on r10 use, and restore prev-pin" {})))
    true))

(defn expect-fail [label mutated]
  (try
    (check-source mutated)
    (throw (ex-info (str "negative control unexpectedly passed: " label) {}))
    (catch Exception e
      (when (str/includes? (str e) "unexpectedly passed") (throw e)))))

(defn -main []
  (let [path (pathlib/Path "seed/70-x86_64-linux.kotoba")
        src (.read_text path)]
    (check-source src)
    (expect-fail "drop-r10-pin-in-demote" (.replace src "(= (vector-at S 193) 0)" "true"))
    (expect-fail "drop-ifa-upper-bound" (.replace src "(< a (+ t 4))" "true"))
    (expect-fail "drop-ifa-48-bound" (.replace src "(< a 48)" "true"))
    (expect-fail "drop-r10-fail-closed" (.replace src "(xg-err m1 7102 -1)" "m1"))
    (println "PASS_X86_BC_SAFETY")))

(-main)
