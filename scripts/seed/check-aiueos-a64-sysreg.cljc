;; The aarch64 kernel object route's closed AArch64 system-register list (KOTOBA-1045, ADR 0416).
;;
;; kernel-sysreg-read [reg] and kernel-sysreg-write [reg value] are ids 32..33 of the aarch64-aiueos-kernel-v1 route in
;; seed/74-x86_64-aiueos-object.kotoba. reg is the register's Linux sys_reg() value. Compiles with a native Amu compiler
;; and checks (this script stages and observes; it emits nothing):
;;
;; * every admitted (register, direction) pair compiles, and each MRS / MSR word in the object is byte-identical to the
;;   word a reference assembler (hosted clang, aarch64 ELF) gives for `mrs x9, REG` / `msr REG, x9`; each appears once;
;; * refused E7113 with nothing written: an EL2 register (HCR_EL2) either way, a register outside the list (CPACR_EL1),
;;   a write of a read-only entry (MPIDR_EL1), a read of a write-only entry (VBAR_EL1), a register that is a parameter,
;;   and any system register in the ET_DYN shared artifact;
;; * the list in seed/74 and the table in ADR 0416 are exactly the 23 registers and directions below, and a copy of the
;;   seed list widened by one register fails that comparison (the mutation is caught).
;;
;; Not shown here: execution; a QEMU run belongs with the aarch64 SMP kernel.
;; Run: basilisp run -p scripts/seed scripts/seed/check-aiueos-a64-sysreg.cljc -- --compiler C --output DIR [--clang CLANG]
(ns check-aiueos-a64-sysreg
  (:require [basilisp.string :as str]
            [aiueos-object-lib :as lib]
            [gate-util :as u]
            [macos-native-lib :as mac])
  (:import json pathlib re subprocess sys))

;; [name op0 op1 CRn CRm op2 directions] -- ADR 0416, owner decision 2026-12-18 (item 1172). Closed.
(def registers
  [["SCTLR_EL1" 3 0 1 0 0 "rw"] ["TCR_EL1" 3 0 2 0 2 "w"] ["MAIR_EL1" 3 0 10 2 0 "w"] ["TTBR0_EL1" 3 0 2 0 0 "rw"]
   ["TTBR1_EL1" 3 0 2 0 1 "w"] ["VBAR_EL1" 3 0 12 0 0 "w"] ["ESR_EL1" 3 0 5 2 0 "r"] ["FAR_EL1" 3 0 6 0 0 "r"]
   ["ELR_EL1" 3 0 4 0 1 "rw"] ["SPSR_EL1" 3 0 4 0 0 "rw"] ["SP_EL0" 3 0 4 1 0 "rw"] ["DAIF" 3 3 4 2 1 "rw"]
   ["CNTFRQ_EL0" 3 3 14 0 0 "r"] ["CNTVCT_EL0" 3 3 14 0 2 "r"] ["CNTV_CTL_EL0" 3 3 14 3 1 "rw"]
   ["CNTV_CVAL_EL0" 3 3 14 3 2 "w"] ["ICC_SRE_EL1" 3 0 12 12 5 "rw"] ["ICC_PMR_EL1" 3 0 4 6 0 "w"]
   ["ICC_IGRPEN1_EL1" 3 0 12 12 7 "w"] ["ICC_IAR1_EL1" 3 0 12 12 0 "r"] ["ICC_EOIR1_EL1" 3 0 12 12 1 "w"]
   ["MPIDR_EL1" 3 0 0 0 5 "r"] ["TPIDR_EL1" 3 0 13 0 4 "rw"]])

(defn sys-reg [[_ op0 op1 crn crm op2 _]]
  (+ (* op0 524288) (* op1 65536) (* crn 4096) (* crm 256) (* op2 32)))

(defn word-hex [w] (.hex (.to_bytes w 4 "little")))

(defn reads [] (filterv #(str/includes? (nth % 6) "r") registers))
(defn writes [] (filterv #(str/includes? (nth % 6) "w") registers))

(defn chain [calls] (reduce (fn [acc c] (str "(+ " c " " acc ")")) "0" calls))

(defn read-source []
  (str "(ns sr (:export [f]))\n(defn f [] :i64 "
       (chain (map #(str "(kernel-sysreg-read " (sys-reg %) ")") (reads))) ")\n"))
(defn write-source []
  (str "(ns sw (:export [f]))\n(defn f [v :i64] :i64 "
       (chain (map #(str "(kernel-sysreg-write " (sys-reg %) " v)") (writes))) ")\n"))

(defn compile-a64 [compiler output name source expected extra]
  (let [output (pathlib/Path output)]
    (.write_text (.joinpath output (str name ".kotoba")) source)
    [(mac/native-run compiler output (into ["compile" (str name ".kotoba") "--target" "aarch64-aiueos-kernel-v1"]
                                           (into extra ["--output" (str name ".o")]))
                     :expected expected)
     (.joinpath output (str name ".o"))]))

(defn reference-words
  "Assemble `mrs x9, R` / `msr R, x9` with the hosted reference assembler; return the little-endian words in order."
  [clang output lines]
  (let [s (.joinpath output "reference.s") o (.joinpath output "reference.o")]
    (.write_text s (str ".text\n" (str/join "\n" lines) "\n"))
    (subprocess/run [clang "-target" "aarch64-none-elf" "-c" (str s) "-o" (str o)] ** :check true)
    (let [t (lib/text-section o)]
      (vec (for [i (range 0 (python/len t) 4)] (.hex (u/bslice t i (+ i 4))))))))

(defn seed-lists
  "The two literal lists in seed/74's ao-sysreg-read? / ao-sysreg-write?, as sorted vectors."
  [text]
  (vec (for [nm ["ao-sysreg-read?" "ao-sysreg-write?"]]
         (let [m (re/search (str "\\(defn- " (re/escape nm) " \\[v :i64\\] :bool\\s*\\(case v \\(([0-9\\s]+)\\) true false\\)\\)") text)]
           (if m (vec (python/sorted (map python/int (.split (.group m 1))))) nil)))))

(defn expected-lists []
  [(vec (python/sorted (map sys-reg (reads)))) (vec (python/sorted (map sys-reg (writes))))])

(defn adr-rows
  "| NAME | op0 op1 CRn CRm op2 | sys_reg | MRS/MSR | rows of ADR 0416, as [name sys_reg dirs]."
  [text]
  (vec (for [m (iterator-seq (re/finditer "^\\| `([A-Z0-9_]+)` \\| [0-9, ]+ \\| `(0x[0-9a-f]+)` \\| (MRS and MSR|MRS|MSR) \\|" text re/M))]
         [(.group m 1) (python/int (.group m 2) 16) (case (.group m 3) "MRS and MSR" "rw" "MRS" "r" "w")])))

(def refusals
  [["el2-read" "(ns r (:export [f]))\n(defn f [] :i64 (kernel-sysreg-read 1839360))\n" []]
   ["el2-write" "(ns r (:export [f]))\n(defn f [v :i64] :i64 (kernel-sysreg-write 1839360 v))\n" []]
   ["unlisted-cpacr" "(ns r (:export [f]))\n(defn f [] :i64 (kernel-sysreg-read 1577024))\n" []]
   ["write-read-only-mpidr" "(ns r (:export [f]))\n(defn f [v :i64] :i64 (kernel-sysreg-write 1573024 v))\n" []]
   ["read-write-only-vbar" "(ns r (:export [f]))\n(defn f [] :i64 (kernel-sysreg-read 1622016))\n" []]
   ["register-parameter" "(ns r (:export [f]))\n(defn f [r :i64] :i64 (kernel-sysreg-read r))\n" []]
   ["shared-artifact" "(ns r (:export [f]))\n(defn f [] :i64 (kernel-sysreg-read 1573024))\n" ["--artifact" "shared"]]])

(defn main [compiler output clang root]
  (mac/verify-macho compiler)
  (.mkdir output ** :parents false :mode 0700 :exist_ok false)
  (let [report (u/pydict)
        ;; the lists: seed/74 and ADR 0416 against the table above, and a widened seed list must be caught
        seed-text (.read_text (.joinpath root "seed/74-x86_64-aiueos-object.kotoba"))
        want (expected-lists)
        _ (when-not (= (seed-lists seed-text) want) (mac/fail (str "seed/74 sysreg lists differ: " (seed-lists seed-text))))
        widened (.replace seed-text "(case v (1576960 1581056" "(case v (1577024 1576960 1581056" 1)
        _ (when (or (= widened seed-text) (= (seed-lists widened) want))
            (mac/fail "a seed list widened by CPACR_EL1 was not caught"))
        adr (adr-rows (.read_text (.joinpath root "docs/adr/0416-closed-aarch64-system-register-list.md")))
        _ (when-not (= (vec (python/sorted (map #(python/tuple [(first %) (sys-reg %) (nth % 6)]) registers)))
                       (vec (python/sorted (map python/tuple adr))))
            (mac/fail (str "ADR 0416 table differs: " adr)))
        _ (.__setitem__ report "lists" (u/pydict "registers" (count registers) "reads" (count (first want))
                                                 "writes" (count (second want)) "seedMatches" true "adrMatches" true
                                                 "widenedListCaught" true))
        ;; encodings against the reference assembler
        [_ robj] (compile-a64 compiler output "reads" (read-source) 0 [])
        [_ wobj] (compile-a64 compiler output "writes" (write-source) 0 [])
        rtext (.hex (lib/text-section robj)) wtext (.hex (lib/text-section wobj))
        rref (reference-words clang output (map #(str "mrs x9, " (first %)) (reads)))
        wref (reference-words clang output (map #(str "msr " (first %) ", x9") (writes)))
        mine-r (map #(word-hex (bit-or 0xD5200009 (sys-reg %))) (reads))
        mine-w (map #(word-hex (bit-or 0xD5000009 (sys-reg %))) (writes))
        _ (when-not (and (= (vec mine-r) rref) (= (vec mine-w) wref))
            (mac/fail (str "encoding differs from the reference assembler: " (vec mine-r) " " rref " " (vec mine-w) " " wref)))
        counts (u/pydict)]
    (doseq [[r h] (map vector (reads) mine-r)]
      (let [n (.count rtext h)]
        (when (not= n 1) (mac/fail (str "mrs " (first r) " appears " n " times")))
        (.__setitem__ counts (str "mrs " (first r)) h)))
    (doseq [[r h] (map vector (writes) mine-w)]
      (let [n (.count wtext h)]
        (when (not= n 1) (mac/fail (str "msr " (first r) " appears " n " times")))
        (.__setitem__ counts (str "msr " (first r)) h)))
    (.__setitem__ report "encodings" (u/pydict "words" counts "matchesReferenceAssembler" true
                                               "readsObjectSha256" (lib/sha-of robj) "writesObjectSha256" (lib/sha-of wobj)))
    (doseq [[name src extra] refusals]
      (let [[result obj] (compile-a64 compiler output name src 1 extra)
            message (lib/message-of result)]
        (when (or (not (.__contains__ message "E7113")) (.exists obj))
          (mac/fail (str name " was not refused with E7113 and no output: " message)))
        (.__setitem__ report name "refused E7113")))
    (.write_text (.joinpath output "report.json") (u/json-dump report))
    (println (str "PASS_AIUEOS_A64_SYSREG " (json/dumps report ** :sort_keys true)))
    (.flush sys/stdout)))

(defn -main [& args]
  (main (.resolve (pathlib/Path (or (u/opt args "--compiler") (sys/exit "--compiler is required"))) ** :strict true)
        (.resolve (pathlib/Path (or (u/opt args "--output") (sys/exit "--output is required"))))
        (or (u/opt args "--clang") "clang")
        (.resolve (pathlib/Path (or (u/opt args "--root") ".")))))

(when (some #(or (= % "check-aiueos-a64-sysreg.cljc") (str/ends-with? % "/check-aiueos-a64-sysreg.cljc")) sys/argv)
  (apply -main *command-line-args*))
