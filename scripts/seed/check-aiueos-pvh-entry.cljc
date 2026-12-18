;; The closed PVH entry artifact of the x86_64 kernel object route (KOTOBA-1045, ADR 0418, ADR 0415 slice 2).
;;
;; `compile SRC --target x86_64-aiueos-kernel-v1 --artifact pvh-entry --output NEW` emits one ELF64 ET_REL: a fixed
;; 32-bit PVH entry and a 64-bit tail that calls the source's one zero-argument export (seed/74, xpe-*). This script
;; compiles with a native Amu compiler and checks (it stages and observes; it emits nothing):
;;
;; * the sections are exactly .text .note.Xen .bss .rela.text .rela.note.Xen .symtab .strtab .shstrtab;
;; * .text and .note.Xen are byte-identical to the reference assembler's (hosted clang, x86_64 ELF, observer only) for the
;;   reference source below, every relocation targets the same address expression, and the global symbols, the .bss size
;;   and the alignments are equal;
;; * refused E7114 with nothing written: no export, two exports, an export with a parameter, and an export whose defn is
;;   not written `(defn NAME [] ...)`; refused E7100 with nothing written: --artifact pvh-entry with --dwarf;
;; * the kernel object route is unchanged: the one-export object keeps its pinned sha256.
;;
;; The boot (QEMU/KVM and TCG on gad: the export's answer in RAX, W^X in the page tables, both run-time refusals at the one
;; ud2) is recorded in docs/qualification/kotoba1045-x86-pvh-entry-20261218.json, not run here.
;; Run: basilisp run -p scripts/seed scripts/seed/check-aiueos-pvh-entry.cljc -- --compiler C --output DIR [--clang CLANG]
(ns check-aiueos-pvh-entry
  (:require [basilisp.string :as str]
            [aiueos-object-lib :as lib]
            [gate-util :as u]
            [macos-native-lib :as mac])
  (:import json pathlib struct subprocess sys))

(def reference-source ".section .note.Xen,\"a\",@note
.balign 4
  .long 4
  .long 4
  .long 18
  .asciz \"Xen\"
  .long aiueos_pvh_entry32

.section .text,\"ax\",@progbits
.code32
.global aiueos_pvh_entry32
.type aiueos_pvh_entry32,@function
aiueos_pvh_entry32:
  cli
  cld
  movl $aiueos_pvh_stack_top, %esp
  movl $aiueos_entry_bss_end, %eax
  cmpl $0x200000, %eax
  ja   9f
  movl $aiueos_entry_text_start, %eax
  cmpl $0x100000, %eax
  jb   9f
  movl $aiueos_pvh_pml4, %edi
  xorl %eax, %eax
  movl $5120, %ecx
  rep stosl
  movl $aiueos_pvh_pdpt+3, %eax
  movl %eax, aiueos_pvh_pml4
  movl $aiueos_pvh_pd+3, %eax
  movl %eax, aiueos_pvh_pdpt
  movl $aiueos_pvh_pt0+3, %eax
  movl %eax, aiueos_pvh_pd
  movl $aiueos_pvh_pd_mmio+3, %eax
  movl %eax, aiueos_pvh_pdpt+24
  movl $aiueos_entry_text_start, %esi
  movl $aiueos_entry_text_end, %edx
  movl $1, %ecx
  xorl %edi, %edi
  call 8f
  movl $aiueos_entry_rodata_start, %esi
  movl $aiueos_entry_rodata_end, %edx
  movl $0x80000000, %edi
  call 8f
  movl $aiueos_entry_data_start, %esi
  movl $aiueos_entry_bss_end, %edx
  movl $3, %ecx
  call 8f
  movl $aiueos_pvh_pml4, %eax
  movl %eax, %cr3
  movl %cr4, %eax
  orl  $0x20, %eax
  movl %eax, %cr4
  movl $0xC0000080, %ecx
  rdmsr
  orl  $0x900, %eax
  wrmsr
  movl %cr0, %eax
  orl  $0x80010001, %eax
  movl %eax, %cr0
  lgdt 7f
  ljmp $0x08, $6f
8:
  cmpl %edx, %esi
  jae  1f
  movl %esi, %ebx
  shrl $12, %ebx
  movl %esi, %eax
  orl  %ecx, %eax
  movl %eax, aiueos_pvh_pt0(,%ebx,8)
  movl %edi, aiueos_pvh_pt0+4(,%ebx,8)
  addl $4096, %esi
  jmp  8b
1:
  ret
9:
  ud2
.balign 8
5:
  .quad 0
  .quad 0x00af9b000000ffff
  .quad 0x00cf93000000ffff
7:
  .word 23
  .long 5b
.code64
6:
  movw $0x10, %ax
  movw %ax, %ds
  movw %ax, %es
  movw %ax, %ss
  xorl %eax, %eax
  movw %ax, %fs
  movw %ax, %gs
  movabsq $aiueos_pvh_stack_top, %rsp
  xorl %ebp, %ebp
  movq %cr0, %rax
  andq $-5, %rax
  orq  $2, %rax
  movq %rax, %cr0
  movq %cr4, %rax
  orq  $0x600, %rax
  movq %rax, %cr4
  call %EXPORT%
3:
  cli
  hlt
  jmp 3b
.size aiueos_pvh_entry32, .-aiueos_pvh_entry32

.section .bss,\"aw\",@nobits
.balign 4096
.global aiueos_pvh_pd_mmio
.type aiueos_pvh_pd_mmio,@object
.size aiueos_pvh_pd_mmio, 4096
aiueos_pvh_pml4: .skip 4096
aiueos_pvh_pdpt: .skip 4096
aiueos_pvh_pd: .skip 4096
aiueos_pvh_pt0: .skip 4096
aiueos_pvh_pd_mmio: .skip 4096
.skip 16384
aiueos_pvh_stack_top:
")

(def sections [".text" ".note.Xen" ".bss" ".rela.text" ".rela.note.Xen" ".symtab" ".strtab" ".shstrtab"])

(defn parse
  "{:secs {name [header body]} :order [names] :symbols [[name type bind shndx value size]] :relas {target [[offset type expr addend]]}}"
  [path]
  (let [blob (.read_bytes path)
        _ (when (not= (lib/unpack-from "<HH" blob 16) [1 62]) (mac/fail (str path " is not ET_REL / EM_X86_64")))
        shoff (first (lib/unpack-from "<Q" blob 40))
        [shnum shstrndx] (lib/unpack-from "<HH" blob 60)
        hs (vec (for [i (range shnum)] (lib/unpack-from "<IIQQQQIIQQ" blob (+ shoff (* 64 i)))))
        shstr (let [s (nth hs shstrndx)] (u/bslice blob (nth s 4) (+ (nth s 4) (nth s 5))))
        name-at (fn [table o] (.decode (u/bslice table o (.index table (u/bytes-of 0) o))))
        names (mapv #(name-at shstr (first %)) hs)
        body (fn [i] (let [s (nth hs i)] (if (= (nth s 1) 8) (u/bytes-of) (u/bslice blob (nth s 4) (+ (nth s 4) (nth s 5))))))
        idx (fn [nm] (first (keep-indexed (fn [i n] (when (= n nm) i)) names)))
        strtab (body (idx ".strtab"))
        symdata (body (idx ".symtab"))
        symbols (vec (for [o (range 0 (python/len symdata) 24)]
                       (let [[n info _ shndx value size] (lib/unpack-from "<IBBHQQ" symdata o)]
                         [(name-at strtab n) (bit-and info 15) (bit-shift-right info 4) shndx value size])))
        ;; an address expression: a section-relative place, or an undefined symbol's name
        expr (fn [sym addend]
               (let [[nm ty _ shndx value _] (nth symbols sym)]
                 (if (= shndx 0) [nm addend] [(nth names shndx) (+ value addend)])))
        relas (into {} (for [i (range shnum) :when (= (nth (nth hs i) 1) 4)]
                         [(nth names (nth (nth hs i) 7))
                          (vec (for [o (range 0 (python/len (body i)) 24)]
                                 (let [[off info addend] (lib/unpack-from "<QQq" (body i) o)]
                                   ;; R_X86_64_32S (11) is read as R_X86_64_32 (10): in the 32-bit body both name the
                                   ;; same address below 2 GiB. GNU as emits 32 for the two SIB displacements, clang 32S.
                                   (let [ty (bit-and info 0xffffffff)]
                                     [off (if (= ty 11) 10 ty) (expr (bit-shift-right info 32) addend)]))))]))]
    {:order (vec (rest names)) :hs (into {} (map vector names hs)) :body (into {} (for [i (range shnum)] [(nth names i) (body i)]))
     :symbols symbols :relas relas}))

(defn globals [p]
  (vec (sort (for [[nm ty bind shndx value size] (:symbols p) :when (= bind 1)]
               [nm ty (if (= shndx 0) "UND" (nth (into [""] (:order p)) shndx)) value size]))))

(def refusals
  [["no-export" "(ns r)\n(defn kmain [] :i64 1)\n" "E7114" 1 []]
   ["two-exports" "(ns r (:export [kmain f]))\n(defn kmain [] :i64 1)\n(defn f [] :i64 2)\n" "E7114" 1 []]
   ["export-parameter" "(ns r (:export [kmain]))\n(defn kmain [x :i64] :i64 x)\n" "E7114" 1 []]
   ["export-not-defn" "(ns r (:export [kmain]))\n(defn kmain\n  [] :i64 1)\n" "E7114" 1 []]
   ["dwarf" "(ns r (:export [kmain]))\n(defn kmain [] :i64 1)\n" "E7100" 2 ["--dwarf"]]])

(defn compile-x86 [compiler output name source expected extra]
  (.write_text (.joinpath output (str name ".kotoba")) source)
  [(mac/native-run compiler output (into ["compile" (str name ".kotoba") "--target" "x86_64-aiueos-kernel-v1"]
                                         (into extra ["--output" (str name ".o")]))
                   :expected expected)
   (.joinpath output (str name ".o"))])

(defn main [compiler output clang]
  (mac/verify-macho compiler)
  (.mkdir output ** :parents false :mode 0700 :exist_ok false)
  (let [report (u/pydict)
        [_ obj] (compile-x86 compiler output "entry" "(ns k (:export [kmain]))\n(defn kmain [] :i64 (+ 1234000 567))\n" 0
                             ["--artifact" "pvh-entry"])
        s (.joinpath output "reference.S") r (.joinpath output "reference.o")
        _ (.write_text s (.replace reference-source "%EXPORT%" "kmain"))
        _ (subprocess/run [clang "-target" "x86_64-none-elf" "-c" (str s) "-o" (str r)] ** :check true)
        mine (parse obj) ref (parse r)]
    (when (not= (:order mine) sections) (mac/fail (str "sections " (:order mine))))
    (doseq [nm [".text" ".note.Xen"]]
      (when-not (u/deq (get (:body mine) nm) (get (:body ref) nm))
        (mac/fail (str nm " differs from the reference assembler"))))
    (doseq [nm [".text" ".note.Xen"]]
      (when (not= (get (:relas mine) nm) (get (:relas ref) nm))
        (mac/fail (str "relocations of " nm " differ: " (get (:relas mine) nm) " vs " (get (:relas ref) nm)))))
    (when (not= (globals mine) (globals ref)) (mac/fail (str "globals differ: " (globals mine) " vs " (globals ref))))
    (doseq [nm [".text" ".note.Xen" ".bss"]]
      (let [hm (get (:hs mine) nm) hr (get (:hs ref) nm)]
        (when (not= [(nth hm 1) (nth hm 2) (nth hm 5)] [(nth hr 1) (nth hr 2) (nth hr 5)])
          (mac/fail (str nm " type / flags / size differ")))
        (when (< (nth hm 8) (nth hr 8)) (mac/fail (str nm " alignment below the reference")))))
    (.__setitem__ report "entry" (u/pydict "objectSha256" (lib/sha-of obj) "textSha256" (u/sha256-hex (get (:body mine) ".text"))
                                           "textBytes" (python/len (get (:body mine) ".text"))
                                           "relocations" (+ (count (get (:relas mine) ".text")) (count (get (:relas mine) ".note.Xen")))
                                           "bssBytes" (nth (get (:hs mine) ".bss") 5)
                                           "matchesReferenceAssembler" true))
    (doseq [[name src code rc extra] refusals]
      (let [[result o] (compile-x86 compiler output name src rc (into ["--artifact" "pvh-entry"] extra))
            message (lib/message-of result)]
        (when (or (not (.__contains__ message code)) (.exists o))
          (mac/fail (str name " was not refused with " code " and no output: " message)))
        (.__setitem__ report name (str "refused " code))))
    (let [[_ one] (lib/compile-source compiler output "one" lib/one-source)]
      (when (not= (lib/sha-of one) lib/one-sha256) (mac/fail "the one-export kernel object changed"))
      (.__setitem__ report "oneExportObjectUnchanged" true))
    (.write_text (.joinpath output "report.json") (u/json-dump report))
    (println (str "PASS_AIUEOS_PVH_ENTRY " (json/dumps report ** :sort_keys true)))
    (.flush sys/stdout)))

(defn -main [& args]
  (main (.resolve (pathlib/Path (or (u/opt args "--compiler") (sys/exit "--compiler is required"))) ** :strict true)
        (.resolve (pathlib/Path (or (u/opt args "--output") (sys/exit "--output is required"))))
        (or (u/opt args "--clang") "clang")))

(when (some #(or (= % "check-aiueos-pvh-entry.cljc") (str/ends-with? % "/check-aiueos-pvh-entry.cljc")) sys/argv)
  (apply -main *command-line-args*))
