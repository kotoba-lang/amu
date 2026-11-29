;; Stage controlled faults through the same Amu native packager and CLI build.
(ns build-macos-resident-controls
  (:require [gate-util :as u]
            [macos-cli-build :as build]
            [macos-native-lib :as mac])
  (:import pathlib shutil))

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
    "(if (or (amu-program-resident? mode) (= length 0) (> length 255) (not admitted)"]])

(defn- digest [image] (u/geti (mac/pin image) "sha256"))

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
            (build/cli-unity-bytes u/root core pins)))))))

(apply -main *command-line-args*)
