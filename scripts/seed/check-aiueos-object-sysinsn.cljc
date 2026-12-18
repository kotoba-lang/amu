;; The aiueos kernel object route's kernel-entry system instructions (KOTOBA-1045, ADR 0415).
;;
;; kernel-lidt [base limit], kernel-lgdt [base limit], kernel-write-cr3 [pml4], kernel-cr0-set-bits [mask] and
;; kernel-cr0-clear-bits [mask] are ids 51..55 of seed/74-x86_64-aiueos-object.kotoba. Compiles with a native Amu
;; compiler and checks (this script stages and observes; it emits nothing):
;;
;; * five: one object exporting the five, each body carrying exactly its sequence --
;;     lidt / lgdt:   test rax,rax; jnz +2; ud2; sub rsp,16; mov [rsp],cx; mov [rsp+2],rax; lidt|lgdt [rsp]; add rsp,16;
;;                    xor eax,eax
;;     write-cr3:     test rax,rax; jz T; test eax,0xfff; jnz T; mov rdx,rax; shr rdx,52; jnz T; mov cr3,rax; jmp +2;
;;                    T: ud2
;;     cr0-set-bits:  mov rax,cr0; or rax,rcx; mov cr0,rax
;;     cr0-clear-bits: not rcx; mov rax,cr0; and rax,rcx; mov cr0,rax
;; * unchanged: the 512-byte width object and ADR 0390's extended-state object keep their bytes;
;; * refused E7107, nothing written: an IDT limit that is not 16n-1 or above 4095, a GDT limit that is not 8n-1, a limit
;;   that is a parameter, a CR0 set mask with PG or PE, a CR0 clear mask with WP, a mask that is a parameter, a zero mask.
;;
;; Not shown here: execution (the run-time ud2 bounds); a QEMU run belongs with the assembly-free entry.
;; Run: basilisp run -p scripts/seed scripts/seed/check-aiueos-object-sysinsn.cljc -- --compiler C --output DIR
(ns check-aiueos-object-sysinsn
  (:require [basilisp.string :as str]
            [aiueos-object-lib :as lib]
            [gate-util :as u]
            [macos-native-lib :as mac])
  (:import json pathlib sys))

(def source
  (str "(ns sy (:export [idt gdt cr3 cr0on cr0off]))\n"
       "(defn idt [b :i64] :i64 (kernel-lidt b 4095))\n"
       "(defn gdt [b :i64] :i64 (kernel-lgdt b 23))\n"
       "(defn cr3 [p :i64] :i64 (kernel-write-cr3 p))\n"
       "(defn cr0on [] :i64 (kernel-cr0-set-bits 65538))\n"
       "(defn cr0off [] :i64 (kernel-cr0-clear-bits 4))\n"))
(def table-body (str "4885c075020f0b" "4883ec10" "66890c24" "4889442402"))
(def table-tail (str "4883c410" "31c0"))
(def lidt (str table-body "0f011c24" table-tail))
(def lgdt (str table-body "0f011424" table-tail))
(def cr3 (str "4885c07415" "a9ff0f0000" "750e" "4889c2" "48c1ea34" "7505" "0f22d8" "eb02" "0f0b"))
(def cr0-set (str "0f20c0" "4809c8" "0f22c0"))
(def cr0-clear (str "48f7d1" "0f20c0" "4821c8" "0f22c0"))
(def refusals
  [["idt-limit-unaligned" "(ns r (:export [f]))\n(defn f [b :i64] :i64 (kernel-lidt b 100))\n"]
   ["idt-limit-too-big" "(ns r (:export [f]))\n(defn f [b :i64] :i64 (kernel-lidt b 8191))\n"]
   ["gdt-limit-unaligned" "(ns r (:export [f]))\n(defn f [b :i64] :i64 (kernel-lgdt b 20))\n"]
   ["limit-parameter" "(ns r (:export [f]))\n(defn f [b :i64 l :i64] :i64 (kernel-lidt b l))\n"]
   ["cr0-set-pg" "(ns r (:export [f]))\n(defn f [] :i64 (kernel-cr0-set-bits 2147483648))\n"]
   ["cr0-set-pe" "(ns r (:export [f]))\n(defn f [] :i64 (kernel-cr0-set-bits 1))\n"]
   ["cr0-clear-wp" "(ns r (:export [f]))\n(defn f [] :i64 (kernel-cr0-clear-bits 65536))\n"]
   ["cr0-mask-parameter" "(ns r (:export [f]))\n(defn f [m :i64] :i64 (kernel-cr0-set-bits m))\n"]
   ["cr0-mask-zero" "(ns r (:export [f]))\n(defn f [] :i64 (kernel-cr0-clear-bits 0))\n"]])

(defn main [compiler output]
  (mac/verify-macho compiler)
  (.mkdir output ** :parents false :mode 0700 :exist_ok false)
  (let [report (u/pydict)
        [_ obj] (lib/compile-source compiler output "sysinsn" source)
        text (.hex (lib/text-section obj))
        found (u/pydict "lidt" (.count text lidt) "lgdt" (.count text lgdt) "write-cr3" (.count text cr3)
                        "cr0-set-bits" (.count text cr0-set) "cr0-clear-bits" (.count text cr0-clear)
                        "mov-to-cr3" (.count text "0f22d8") "mov-to-cr0" (.count text "0f22c0"))
        _ (when-not (u/deq found (u/pydict "lidt" 1 "lgdt" 1 "write-cr3" 1 "cr0-set-bits" 1 "cr0-clear-bits" 1
                                           "mov-to-cr3" 1 "mov-to-cr0" 2))
            (mac/fail (str "system-instruction sequences " (json/dumps found))))
        _ (.__setitem__ report "five" (u/pydict "sequences" found "sha256" (lib/sha-of obj)))
        [_ obj] (lib/compile-source compiler output "widths" lib/widths-source)
        digest (lib/sha-of obj)
        _ (when (not= digest lib/widths-sha256) (mac/fail (str "the 512-byte width object changed: " digest)))
        _ (.__setitem__ report "widthsUnchanged" digest)
        [_ obj] (lib/compile-source compiler output "xstate" lib/xstate-source)
        _ (.__setitem__ report "xstateSha256" (lib/sha-of obj))]
    (doseq [[name src] refusals]
      (let [[result obj] (lib/compile-source compiler output name src 1)
            message (lib/message-of result)]
        (when (or (not (.__contains__ message "E7107")) (.exists obj))
          (mac/fail (str name " was not refused with E7107 and no output: " message)))
        (.__setitem__ report name "refused E7107")))
    (.write_text (.joinpath output "report.json") (u/json-dump report))
    (println (str "PASS_AIUEOS_OBJECT_SYSINSN " (json/dumps report ** :sort_keys true)))
    (.flush sys/stdout)))

(defn -main [& args]
  (main (.resolve (pathlib/Path (or (u/opt args "--compiler") (sys/exit "--compiler is required"))) ** :strict true)
        (.resolve (pathlib/Path (or (u/opt args "--output") (sys/exit "--output is required"))))))

(when (some #(or (= % "check-aiueos-object-sysinsn.cljc") (str/ends-with? % "/check-aiueos-object-sysinsn.cljc")) sys/argv)
  (apply -main *command-line-args*))
