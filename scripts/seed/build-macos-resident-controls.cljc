;; Stage controlled faults through the same Amu native packager and CLI build.
(ns build-macos-resident-controls
  (:require [gate-util :as u]
            [macos-cli-build :as build]
            [macos-native-lib :as mac])
  (:import pathlib re shutil))

(def controls
  [["fd-miswire"
    "(mh-lw 0 23 612) (mh-imm 1 4) (mh-sys 90)"
    "(mh-lw 0 23 612) (mh-imm 1 3) (mh-sys 90)"]
   ["malformed-wire"
    "(mh-label 3) (mh-imm 0 fd) (mh-mov 1 23)"
    "(mh-label 3) (mh-sb 31 24 0) (mh-imm 0 fd) (mh-mov 1 23)"]
   ["journal-fsync-failure"
    "(mh-b 0x54000002 92) (mh-mov 24 0) (mh-sys 95) (mh-b 0x54000002 93)"
    (str "(mh-b 0x54000002 92) (mh-mov 24 0) (mh-mov 1 23) (mh-sys 339) (mh-b 0x54000002 93) "
         "(mh-ldr 8 23 96) (mh-cmpi 8 172) (mh-b 0x54000001 262) "
         "(mh-mov 0 24) (mh-sys 6) (mh-label 262) (mh-mov 0 24) (mh-sys 95) (mh-b 0x54000002 93)")]
   ["staging-identity-hold"
    "(mh-label 330) (mh-ldr 8 19 RESIDENT-STAGE-PARENT)"
    (str "(mh-label 330) (mh-imm 0 0) (mh-imm 1 0) (mh-imm 2 1250) (mh-sys 230) "
         "(mh-ldr 8 19 RESIDENT-STAGE-PARENT)")]
   ["lease-startup-eintr"
    "(mh-label 330) (mh-ldr 8 19 RESIDENT-STAGE-PARENT)"
    (str "(mh-label 330) (mh-ldr 8 19 RESIDENT-HOST-LOCK) (mh-b 0xb4000008 347) "
         "(mh-imm 0 0) (mh-imm 1 0) (mh-imm 2 1500) (mh-sys 230) "
         "(mh-imm 0 4) (mh-b 0x14000000 92) "
         "(mh-label 347) (mh-ldr 8 19 RESIDENT-STAGE-PARENT)")]
   ["staging-rebuild-failure"
    "(if (or (= length 0) (> length 255) (not admitted)"
    "(if (or (amu-program-resident? mode) (= length 0) (> length 255) (not admitted)"]
   ["tool-open-hold"
    "(mh-add 24 24 1) (mh-str 24 25 0) (mh-imm 25 32)"
    (str "(mh-add 24 24 1) (mh-str 24 25 0) "
         "(mh-imm 0 0) (mh-imm 1 0) (mh-imm 2 1250) (mh-sys 230) (mh-imm 25 32)")]])

(defn- digest [image] (u/geti (mac/pin image) "sha256"))

;; A label that a control adds must be free in the packager (1..503): a second label of one number refuses the image (exit 2).
;; FREE-LABEL in a control stands for the highest number that the packager's source does not mention.
(defn- free-label [source]
  (let [used (set (re/findall "[0-9]+" source))
        free (first (remove #(contains? used (str %)) (range 503 0 -1)))]
    (u/chk free "no free label in the packager")
    (str free)))
(def provider-controls
  [["provider-wrong-pid"
    "(mh-lw 8 23 820) (mh-cmp 8 27) (mh-b 0x54000001 464)"
    "(mh-lw 8 23 820) (mh-ldr 9 19 LLM-HOST-PID) (mh-cmp 8 9) (mh-b 0x54000001 464)"]
   ["provider-wrong-pidversion"
    "(mh-lw 8 23 828) (mh-b 0xb4000008 464)"
    "(mh-lw 8 23 828) (mh-b 0xb4000008 464) (mh-add 8 8 1) (mh-sw 8 23 828)"]
   ["provider-wrong-fd-type"
    "(mh-imm 0 1) (mh-imm 1 1) (mh-imm 2 0) (mh-add 3 31 16)"
    (str "(mh-imm 0 1) (mh-imm 1 1) (mh-ldr 8 23 512) (mh-cmpi 8 RESIDENT-PROVIDER-MODE) "
         "(mh-b 0x54000001 FREE-LABEL) (mh-imm 1 2) (mh-label FREE-LABEL) (mh-imm 2 0) (mh-add 3 31 16)")]
   ["provider-peer-miswire"
    "(mh-label 454) (mh-mov 0 24) (mh-sys 6)\n    (mh-lw 0 23 612)"
    "(mh-label 454) (mh-mov 0 24) (mh-sys 6)\n    (mh-lw 0 23 608)"]
   ["provider-before-audit-hold"
    "(mh-mov 0 24) (mh-add 1 23 832) (mh-add 2 23 740)"
    (str "(mh-imm 0 0) (mh-imm 1 0) (mh-imm 2 1250) (mh-sys 230) "
         "(mh-mov 0 24) (mh-add 1 23 832) (mh-add 2 23 740)")]
   ["provider-consume-failure"
    "(mh-b 0x54000002 92) (mh-mov 24 0) (mh-sys 95) (mh-b 0x54000002 93)"
    (str "(mh-b 0x54000002 92) (mh-mov 24 0) (mh-mov 1 23) (mh-sys 339) (mh-b 0x54000002 93) "
         "(mh-ldr 8 23 96) (mh-cmpi 8 424) (mh-b 0x54000001 262) "
         "(mh-mov 0 24) (mh-sys 6) (mh-label 262) (mh-mov 0 24) (mh-sys 95) (mh-b 0x54000002 93)")]
   ["provider-commit-sync-failure"
    "(mh-b 0x54000002 92) (mh-mov 24 0) (mh-sys 95) (mh-b 0x54000002 93)"
    (str "(mh-b 0x54000002 92) (mh-mov 24 0) (mh-mov 1 23) (mh-sys 339) (mh-b 0x54000002 93) "
         "(mh-ldr 8 23 96) (mh-cmpi 8 1055) (mh-b 0x54000001 262) "
         "(mh-mov 0 24) (mh-sys 6) (mh-label 262) (mh-mov 0 24) (mh-sys 95) (mh-b 0x54000002 93)")]
   ["provider-zero-started-send"
    "(mh-mov 0 24) (mh-add 1 21 27) (mh-mov 2 26) (mh-imm 3 4)"
    (str "(mh-mov 0 24) (mh-imm 1 1) (mh-sys 134) "
         "(mh-mov 0 24) (mh-add 1 21 27) (mh-mov 2 26) (mh-imm 3 4)")]
   ["provider-partial-send"
    "(mh-imm 3 524288) (mh-imm 4 0) (mh-imm 5 0) (mh-sys 133) (mh-b 0x14000000 289)"
    (str "(mh-cmpi 22 4) (mh-b 0x54000001 296) "
         "(mh-cmp 21 24) (mh-b 0x54000001 297) (mh-imm 2 8) "
         "(mh-label 296) (mh-imm 3 524288) (mh-imm 4 0) (mh-imm 5 0) (mh-sys 133) (mh-b 0x14000000 289) "
         "(mh-label 297) (mh-imm 0 32) (mh-b 0x14000000 294)")]])

(defn- replace-one [source before after]
  (u/chk (= (.count source before) 1) (str "control lost its unique anchor: " before))
  (.replace source before (.replace after "FREE-LABEL" (free-label source))))

(defn- pin-args [compiler packager peer]
  (build/cli-pins (digest compiler) (digest packager) (u/geti peer "sha256") (u/geti peer "cdhash")))

(defn- provider-control [compiler packager out core peer before after]
  (.mkdir out ** :mode 0700)
  (shutil/copy2 compiler out)
  (shutil/copy2 packager out)
  (let [unity (.decode (build/cli-unity-bytes u/root core (pin-args compiler packager peer)))]
    (build/native-image compiler packager out "amu-cli" "amu-cli-host"
      (.encode (if before (replace-one unity before after) unity)))))

(defn- provider-fixtures [compiler bootstrap out core canonical]
  (let [peer (build/resident-peer compiler bootstrap out)]
    (doseq [[name before after] provider-controls]
      (let [dir (.joinpath out name)
            _ (.mkdir dir ** :mode 0700)
            _ (shutil/copy2 compiler dir)
            packager (build/native-image compiler bootstrap dir "kotoba-packager-root" "fs2-cli-stdio-general"
                       (.encode (replace-one canonical before after)))]
        (build/native-image compiler packager dir "amu-cli" "amu-cli-host"
          (build/cli-unity-bytes u/root core (pin-args compiler packager peer)))))
    (provider-control compiler bootstrap (.joinpath out "provider-commit-hold") core peer
      "(if registered (mrp-log \"provider-commit\") 0)"
      (str "(if registered (let [logged (mrp-log \"provider-commit\") "
           "hold (hc-call 42 []) hold-again (hc-call 42 [])] logged) 0)"))
    (let [dir (.joinpath out "provider-wrong-code")
          body (.read_text (.joinpath u/root build/resident-peer-source))
          _ (.mkdir dir ** :mode 0700)
          different (build/resident-peer compiler bootstrap dir :body (.replace body "fixture answer" "different text"))]
      (u/chk (not= (u/geti different "cdhash") (u/geti peer "cdhash")))
      (operator/setitem different "cdhash" (u/geti peer "cdhash"))
      (provider-control compiler bootstrap (.joinpath dir "launcher") core different nil nil))))

(defn -main [launcher output]
  (let [boot (.-parent (.resolve (pathlib/Path launcher)))
        out (pathlib/Path output)
        bootstrap (.joinpath boot "kotoba-packager-root.macho")
        canonical (.read_text mac/packager-source)
        core (build/cli-core-names)]
    (.mkdir out ** :mode 0700)
    (doseq [[name before after] controls]
      (u/chk (= (.count canonical before) 1) (str "control lost its unique anchor: " name))
      (let [dir (.joinpath out name)
            compiler (.joinpath dir "amu-full-root.macho")]
        (.mkdir dir ** :mode 0700)
        (shutil/copy2 (.joinpath boot "amu-full-root.macho") compiler)
        (let [packager (build/native-image compiler bootstrap dir "kotoba-packager-root" "fs2-cli-stdio-general"
                         (.encode (.replace canonical before after)))
              pins (build/cli-pins (digest compiler) (digest packager))]
          (build/native-image compiler packager dir "amu-cli" "amu-cli-host"
            (build/cli-unity-bytes u/root core pins)))))
    (let [dir (.joinpath out "tool-digest")
          compiler (.joinpath boot "amu-full-root.macho")
          pins (build/cli-pins (digest compiler) (digest bootstrap))
          unity (.decode (build/cli-unity-bytes u/root core pins))
          ;; Inject next to this command, even when another command precedes it.
          before "(string=? command \"init-resident-state\")"
          after (str "(and (= n 3) (string=? command \"test-tool-pin\")) "
                     "(let [tool (mr-tool-path 0 source (hc-arg 2)) closed (hc-call 50 [])] "
                     "(if (and (not (string=? tool \"\")) (hc-ok? closed)) 0 70)) "
                     before)]
      (u/chk (= (.count unity before) 1) "digest control lost its anchor")
      (.mkdir dir ** :mode 0700)
      (build/native-image compiler bootstrap dir "amu-cli" "amu-cli-host"
        (.encode (.replace unity before after))))
    (provider-fixtures (.joinpath boot "amu-full-root.macho") bootstrap out core canonical)))

(apply -main *command-line-args*)
