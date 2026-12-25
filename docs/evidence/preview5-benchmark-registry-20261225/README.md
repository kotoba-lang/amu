# Why the table of the benchmark host has new hashes in v0.1.0-preview.5 (2026-12-25)

`seed/bench/registry-arm.kotoba` lists the size, entry offsets, and SHA-256 of the ARM64 machine code for the 19 Embench workloads. The benchmark host refuses any other payload bytes.

`v0.1.0-preview.5` merges `KOTOBA-1095` (loop helper inlining, branchless `and`/`or`/range/`recur`-diamond lowering, persistent `RT-VECTOR-ASSOC` in T2, bounded bit-and precheck) and `KOTOBA-1086` (in-place single-owner B+tree and fast string compare). Those changes alter the generated ARM64 code of 11 of the 19 workloads; the remaining 8 (`aha-mont64`, `crc32`, `depthconv`, `matmult-int`, `md5sum`, `nettle-aes`, `nettle-sha256`, `ud`) are unchanged byte for byte. Workload sources, iteration counts, and expected outputs are unchanged.

| # | Workload | Bytes before | Bytes now | Bench offset before | Bench offset now | Verify offset before | Verify offset now | Seed offset |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | `edn` | 25,176 | 27,304 | 20,044 | 22,168 | 20,140 | 22,264 | -1 |
| 4 | `huffbench` | 20,104 | 20,256 | 15,772 | 15,920 | 15,868 | 16,016 | -1 |
| 9 | `nsichneu` | 137,432 | 137,424 | 136,988 | 136,980 | 137,084 | 137,076 | -1 |
| 10 | `picojpeg` | 113,568 | 113,728 | 94,980 | 95,144 | 95,280 | 95,444 | -1 |
| 11 | `qrduino` | 69,960 | 70,104 | 65,020 | 65,164 | 65,220 | 65,364 | -1 |
| 12 | `sglib-combined` | 49,416 | 49,440 | 45,048 | 45,072 | 45,488 | 45,512 | -1 |
| 13 | `slre` | 39,799 | 40,295 | 38,964 | 39,456 | 39,064 | 39,556 | -1 |
| 14 | `statemate` | 227,868 | 227,860 | 226,232 | 226,224 | 227,000 | 226,992 | -1 |
| 15 | `tarfind` | 6,744 | 6,896 | 6,444 | 6,596 | 5,744 | 5,896 | 6,476 (was 6,324) |
| 17 | `wikisort` | 28,152 | 28,152 | 27,556 | 27,556 | 27,756 | 27,756 | -1 |
| 18 | `xgboost` | 66,348 | 69,140 | 12,820 | 15,612 | 13,132 | 15,924 | -1 |

Values were taken directly from the `native-benchmark-arm-evidence` artifact (`benchmark-arm/corpus/observations.json`) produced by CI run `51741495262` on `c1db9d08c` (`seed/bootstrap/aarch64-linux-static-root.elf` `efb7a979cf9a9be8`). `seed/79-native-cdci.kotoba` and derived pins were regenerated with `scripts/seed/repin-all-pins.cljc` on Apple silicon.
