# Benchmark host registry update for `amu-s4` AArch64 Lever 2 (`KOTOBA-1045`, 2027-01-02)

`seed/bench/registry-arm.kotoba` pins the size, entry offsets, and SHA-256 of the ARM64 machine code for all 19 Embench workloads compiled with `--no-crypto-hw`.

This change adds call-free scalar-loop constant hoisting (`t2-fn-hoist-plan`), `ubfx` bitfield extract fusion (`t2-prod-kind` 4), masked-index block check hoisting (`t2-bch-k`), and `BOP-AND`/`BOP-OR` -> `ccmp` boolean-chain fusion (`t2-cc-kind-d` / `t2-ccfuse-b` / `t2-e-brz`) in `seed/41-a64gen.kotoba`. Those optimizations changed the compiled ARM64 bytes of 3 of the 19 workloads under `--no-crypto-hw`; the remaining 16 workloads stayed byte-for-byte identical to `e6aa4c7d`.

| # | Workload | Bytes before | Bytes now | Bench offset before | Bench offset now | Verify offset before | Verify offset now | SHA-256 prefix (before -> now) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `crc32` | 4,640 | 4,640 | 2,316 | 2,316 | 2,344 | 2,344 | `853c1b50` -> `6a5b2d90` |
| 7 | `nettle-aes` | 57,952 | 57,824 | 30,484 | 30,352 | 30,652 | 30,520 | `c3e4ed1a` -> `5676d1bd` |
| 10 | `picojpeg` | 113,720 | 113,648 | 95,136 | 95,064 | 95,436 | 95,364 | `d85837af` -> `b1b35d04` |

Workload sources, iteration counts, and expected outputs are unchanged. Derived pins (`seed/79-native-cdci.kotoba` and downstream compiler/CDCI pins) were regenerated with `scripts/seed/repin-all-pins.cljc`.
