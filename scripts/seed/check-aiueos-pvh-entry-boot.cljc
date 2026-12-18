;; Boots the closed ADR 0418 PVH entry artifact under QEMU (KOTOBA-1045, ADR 0415 slice 2). Linux x86_64 host with GNU ld
;; and qemu-system-x86_64; KVM when /dev/kvm opens, TCG always. Hosted tooling: it stages, links and observes; the
;; entry and the kernel object are compiled by the native Amu compiler given with --compiler.
;;
;; * entry.o (--artifact pvh-entry) + kmain.o (the kernel object of the same source) are linked at 1 MiB with the six
;;   aiueos_entry_* bounds; QEMU -kernel starts it through the XEN_ELFNOTE_PHYS32_ENTRY note. The export answers
;;   1234567: the CPU must halt in long mode with RAX = 0x12d687, CR0.PG|WP|PE and EFER.LME|LMA|NXE.
;; * W^X: `info tlb` must show the text page present, read-only and executable, the data / bss pages writable and NX,
;;   and nothing mapped below 1 MiB.
;; * the two run-time refusals stop at the entry's one ud2 (entry + 0xf7, the first exception under -d int is #UD):
;;   a kernel whose bss ends above 2 MiB, and a text_start bound below 1 MiB.
;; Run: basilisp run -p scripts/seed scripts/seed/check-aiueos-pvh-entry-boot.cljc -- --compiler AMU --output DIR
(ns check-aiueos-pvh-entry-boot
  (:require [basilisp.string :as str]
            [gate-util :as u])
  (:import hashlib json os pathlib re subprocess sys))

(def source "(ns kmain (:export [kmain]))\n(defn kmain [] :i64 (+ 1234000 567))\n")

(def linker-script
  (str "ENTRY(aiueos_pvh_entry32)\nSECTIONS {\n  . = 0x100000;\n  .note.Xen : { *(.note.Xen) }\n  . = ALIGN(4096);\n"
       "  aiueos_entry_text_start = .;\n  .text : { *(.text*) }\n  . = ALIGN(4096);\n  aiueos_entry_text_end = .;\n"
       "  aiueos_entry_rodata_start = .;\n  .rodata : { *(.rodata*) }\n  . = ALIGN(4096);\n  aiueos_entry_rodata_end = .;\n"
       "  aiueos_entry_data_start = .;\n  .data : { *(.data*) }\n  .bss : { *(.bss*) *(COMMON) }\n  . = ALIGN(4096);\n"
       "  aiueos_entry_bss_end = .;\n}\n"))

(defn fail [m] (throw (python/ValueError m)))

(defn run [args & {:keys [input timeout env]}]
  (subprocess/run args ** :input (or input "") :capture_output true :text true :timeout (or timeout 120)
                  :env (or env (.copy os/environ))))

(defn sha [p] (.hexdigest (hashlib/sha256 (.read_bytes p))))

(defn compile! [compiler dir name extra]
  (let [env (.copy os/environ)]
    (.__setitem__ env "KEXE_CAP_RESOURCES_35" (str dir))
    (.__setitem__ env "KEXE_ALLOW" "35,37,38,39")
    (let [r (run (into [(str compiler) "compile" (str (.joinpath dir "kmain.kotoba")) "--target" "x86_64-aiueos-kernel-v1"]
                       (into extra ["--output" (str (.joinpath dir name))])) :env env)]
      (when (not= (.-returncode r) 0) (fail (str name ": " (.-stdout r) (.-stderr r))))
      (.joinpath dir name))))

(defn link! [dir name script]
  (let [ld (.joinpath dir (str name ".ld")) elf (.joinpath dir (str name ".elf"))]
    (.write_text ld script)
    (let [r (run ["ld" "-m" "elf_x86_64" "-T" (str ld) "-o" (str elf) (str (.joinpath dir "entry.o")) (str (.joinpath dir "kmain.o"))])]
      (when (not= (.-returncode r) 0) (fail (str "ld " name ": " (.-stderr r))))
      elf)))

(defn monitor [elf accel commands]
  ;; the guest halts at once; the monitor commands are sent after it has had time to boot
  (let [r (run ["sh" "-c" (str "(sleep 3; printf '" (str/join "\\n" commands) "\\nquit\\n') | qemu-system-x86_64 -accel " accel
                               " -cpu max -m 64 -nographic -no-reboot -kernel " elf " -monitor stdio -serial none")]
               :timeout 60)]
    (.-stdout r)))

(defn first-exception [elf]
  (let [r (run ["timeout" "15" "qemu-system-x86_64" "-accel" "tcg" "-cpu" "max" "-m" "64" "-nographic" "-no-reboot"
                "-kernel" (str elf) "-serial" "none" "-monitor" "none" "-d" "int"] :timeout 60)
        m (re/search "v=([0-9a-f]+) e=[0-9a-f]+ i=\\d+ cpl=0 IP=0008:([0-9a-f]+)" (.-stderr r))]
    (when m [(.group m 1) (python/int (.group m 2) 16)])))

(defn reg [text name] (let [m (re/search (str name "=([0-9a-f]+)") text)] (when m (python/int (.group m 1) 16))))

(defn symbol-value [elf name]
  (let [r (run ["nm" (str elf)]) m (re/search (str "([0-9a-f]+) [A-Za-z] " name "\\n") (.-stdout r))]
    (python/int (.group m 1) 16)))

(defn main [compiler output]
  (.mkdir output ** :parents false :mode 0700 :exist_ok false)
  (.write_text (.joinpath output "kmain.kotoba") source)
  (let [entry (compile! compiler output "entry.o" ["--artifact" "pvh-entry"])
        kobj (compile! compiler output "kmain.o" [])
        elf (link! output "kernel" linker-script)
        entry32 (symbol-value elf "aiueos_pvh_entry32")
        accels (if (os/access "/dev/kvm" (bit-or os/R_OK os/W_OK)) ["kvm" "tcg"] ["tcg"])
        report (u/pydict "compilerSha256" (sha compiler) "entryObjectSha256" (sha entry) "kernelObjectSha256" (sha kobj)
                         "kernelElfSha256" (sha elf))]
    (doseq [accel accels]
      (let [regs (monitor elf accel ["info registers"])
            tlb (monitor elf accel ["info tlb"])
            rows (into {} (for [m (iterator-seq (re/finditer "(?m)^([0-9a-f]{16}): [0-9a-f]{16} (\\S+)" tlb))]
                            [(python/int (.group m 1) 16) (.group m 2)]))
            text-flags (get rows 0x101000) data-flags (get rows 0x102000)]
        (when (not= (reg regs "RAX") 1234567) (fail (str accel ": RAX " (reg regs "RAX"))))
        (when (not= (bit-and (reg regs "CR0") 0x80010001) 0x80010001) (fail (str accel ": CR0 " (reg regs "CR0"))))
        (when (not= (bit-and (reg regs "EFER") 0xd00) 0xd00) (fail (str accel ": EFER " (reg regs "EFER"))))
        (when-not (re/search "HLT=1" regs) (fail (str accel ": not halted")))
        ;; info tlb flags: X = NX, W = writable
        (when (or (nil? text-flags) (str/includes? text-flags "W") (str/includes? text-flags "X"))
          (fail (str accel ": text page " text-flags)))
        (when (or (nil? data-flags) (not (str/includes? data-flags "W")) (not (str/includes? data-flags "X")))
          (fail (str accel ": data page " data-flags)))
        (when (some #(< % 0x100000) (keys rows)) (fail (str accel ": a page below 1 MiB is mapped")))
        (.__setitem__ report accel (u/pydict "rax" (reg regs "RAX") "cr0" (python/hex (reg regs "CR0"))
                                             "cr3" (python/hex (reg regs "CR3")) "efer" (python/hex (reg regs "EFER"))
                                             "textPage" text-flags "dataPage" data-flags "pagesBelow1MiB" 0))))
    (doseq [[name script] [["bss-above-2mib" (.replace linker-script "*(COMMON) }" "*(COMMON) . += 0x200000; }")]
                           ["text-start-below-1mib" (.replace linker-script "  aiueos_entry_text_start = .;" "  aiueos_entry_text_start = 0x80000;")]]]
      (let [e (link! output name script) [vector ip] (or (first-exception e) [nil nil])]
        (when (or (not= vector "06") (not= ip (+ entry32 0xf7)))
          (fail (str name ": first exception " vector " at " ip ", want #UD at entry+0xf7")))
        (.__setitem__ report name "stopped at the entry's ud2 (#UD at entry+0xf7)")))
    (.write_text (.joinpath output "report.json") (u/json-dump report))
    (println (str "PASS_AIUEOS_PVH_ENTRY_BOOT " (json/dumps report ** :sort_keys true)))
    (.flush sys/stdout)))

(defn -main [& args]
  (main (.resolve (pathlib/Path (or (u/opt args "--compiler") (sys/exit "--compiler is required"))) ** :strict true)
        (.resolve (pathlib/Path (or (u/opt args "--output") (sys/exit "--output is required"))))))

(when (some #(or (= % "check-aiueos-pvh-entry-boot.cljc") (str/ends-with? % "/check-aiueos-pvh-entry-boot.cljc")) sys/argv)
  (apply -main *command-line-args*))
