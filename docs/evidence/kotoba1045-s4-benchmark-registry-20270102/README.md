# Benchmark host registry update for PR #2079 (`KOTOBA-1045`, 2027-01-02)

`seed/bench/registry-arm.kotoba` pins the size, entry offsets, and SHA-256 of the ARM64 machine code for all 19 Embench workloads. `seed/bench/host-arm.kotoba` refuses any other payload (`KREFUSE:1003` on size mismatch, `KREFUSE:1005` on hash mismatch).

PR #2079 (`8b5d81e26`) added repeating-element 64-bit AArch64 logical immediates (`t2-limm-rep` / `t2-hoist-want?`) and single-user in-place `vector-assoc` promotion (`a64-va-opt`) in `seed/41-a64gen.kotoba`. Those optimizations changed the compiled ARM64 bytes of 2 of the 19 workloads (both shrunk by 8 bytes); the remaining 17 workloads stayed byte-for-byte identical and matched `benchmarkFuel`, `verifyFuel`, and `finalArena` in CI run `53278767338`.

| # | Workload | Bytes before | Bytes now | Bench offset before | Bench offset now | Verify offset before | Verify offset now | SHA-256 prefix (before -> now) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 3 | `edn` | 27,304 | 27,296 | 22,168 | 22,160 | 22,264 | 22,256 | `bf5330d9` -> `073f1326` |
| 10 | `picojpeg` | 113,728 | 113,720 | 95,144 | 95,136 | 95,444 | 95,436 | `998d3880` -> `d85837af` |

Values were taken from the `native-benchmark-arm-evidence` artifact (`benchmark-arm/corpus/observations.json`) of CI run `53278767338` on `8b5d81e26`. Workload sources, iteration counts, and expected outputs are unchanged. Derived pins (`seed/79-native-cdci.kotoba` and downstream compiler/CDCI pins) were regenerated with `scripts/seed/repin-all-pins.cljc`.
