# KOTOBA-1045 x86_64 Embench receipt (2026-12-18)

Raw receipt: [`20261218-kotoba1045-x86opt-embench.json`](20261218-kotoba1045-x86opt-embench.json)
(harness `bench/embench/run-release-cli-embench.mts --dual-isa-gad`, git `b1b9b84c1617`).

This is the release-CLI 19-kernel subset against `clang -O2`. It is not an official Embench score.
The benchmark set, the C reference and the method are unchanged from #1939
(`20261216-wave7-x86opt-embench.json`): 2 warmup and 7 measured runs, median wall clock per kernel,
unweighted geometric mean of amu/C. The 14-kernel subset is the first 14 kernels in the manifest.

## Result (x86_64-linux on gad, AMD Ryzen AI Max+ 395, clang 18.1.3)

| Measurement | 19 kernels | 14 kernels |
|---|---|---|
| #1939 receipt (merge d6a4c16e8) | 1.876686x | 1.693601x |
| Current main re-measured with the same method (`--linux-gad`, before this change) | 1.925733x | 1.7317x |
| **This change** | **1.76398x** | **1.642529x** |

The target was 1.20x or better. It was **not reached**. Parity passed on all 19 kernels, and stdout
matches exactly across both ISAs. aarch64-macos (M1 Max) is unchanged by this x86 work:
1.436759x over 19 kernels and 1.280311x over 14.

## Changes and their measured gains

Each gain is the geomean of the 19 cycles:u ratios from `perf stat` on gad, measured right after the change.

| Change | Geomean before | Geomean after | Main kernel effect |
|---|---|---|---|
| Vector-cache fast path: one length compare, then two loads | 2.180 | 2.108 | — |
| Per-function trap stubs (fuel and bounds `jcc rel32` to shared `ud2` stubs) | 2.108 | 2.042 | — |
| Out-of-line cold vcache fill | 2.042 | 2.034 | matmult and md5 faster |
| `lea` for reg+imm and reg+reg add/sub | 2.039 | 1.986 | edn-fir 38M → 26M cycles |
| Index register used directly (r10 or a register local) | 1.980 | 1.976 | — |
| `cmov` select through UN NOT and with an rax lhs | 1.970 | 1.884 | aes-mix 134M → 60M cycles |

## Per-kernel wall clock (x86_64)

| Kernel | #1939 amu/C | New amu/C | amu median (ms) | C median (ms) | amu bytes | stdout sha256 |
|---|---|---|---|---|---|---|
| crc32 | 1.050 | 1.228 | 5.89 | 4.80 | 169328 | `4fd9c70c8035ee61` |
| aha-mont64 | 2.085 | 2.028 | 8.37 | 4.13 | 169408 | `97b8f35b7df8f9d0` |
| matmult-int | 2.116 | 1.636 | 19.29 | 11.79 | 173488 | `5ef369cf5d6c39b0` |
| sha256-mix | 1.886 | 1.778 | 5.06 | 2.85 | 177600 | `dbcb7c2a8ee4fd7d` |
| shellsort | 1.825 | 1.824 | 1.81 | 0.99 | 173480 | `92f6b7345e89b823` |
| bitcount | 1.249 | 1.190 | 17.91 | 15.05 | 169224 | `e02ee6e5da075523` |
| primecount | 1.279 | 1.230 | 11.71 | 9.52 | 169184 | `41e86d1301b183fb` |
| edn-fir | 2.588 | 2.056 | 6.69 | 3.25 | 173464 | `2d55b7caf50f42b1` |
| ud-modinv | 1.344 | 1.280 | 9.99 | 7.80 | 169224 | `b7e9c4481d3b5243` |
| md5-mix | 1.682 | 1.741 | 5.44 | 3.13 | 177552 | `1526a7f2cb1ebe3c` |
| huff-freq | 3.095 | 3.576 | 17.97 | 5.03 | 173432 | `4ad71fbe09be8c17` |
| tar-cksum | 1.016 | 1.158 | 4.81 | 4.15 | 169232 | `1b7ea826632fb45f` |
| statemate-fsm | 1.375 | 1.331 | 9.23 | 6.94 | 169184 | `dd9f15d5144df264` |
| sglib-hash | 2.478 | 2.132 | 10.24 | 4.80 | 173568 | `b669e5706d16df3e` |
| aes-mix | 5.002 | 2.363 | 14.79 | 6.26 | 173648 | `1e3791fb7c97bb30` |
| nsichneu-net | 1.747 | 1.773 | 17.82 | 10.05 | 173336 | `749415ea6e7cd334` |
| picojpeg-dct | 2.378 | 2.419 | 4.68 | 1.94 | 177584 | `6ea98f046cc7ea67` |
| qrduino-gf | 1.775 | 1.731 | 8.75 | 5.06 | 173528 | `60cb9ebddf907269` |
| slre-match | 2.655 | 2.643 | 14.50 | 5.49 | 173520 | `8940f3b1efbf39d7` |

Short kernels (crc32, tar-cksum, shellsort, under 6 ms) move by about ±0.15 between runs, because process start
time is a large share of their run. An earlier dev run of the same build gave crc32 1.085 and 19-kernel 1.723x.

## Hashes

- `bin/amu-linux-x86_64`: `eb3318710f2752808bde189420bd71b85102882e224a11739832ddf97d003a75`
  (F1=F2=F3 on gad, 7,370,976 bytes)
- aarch64-macos fixed-point container: `65e54f7beb162ed635ca739edc8eb5ef6c89d689a8984d412359264e77ec5edb`
  (F1=F2=F3)
- Source unity (seed/FULL-MANIFEST, 63 modules): `b3fe0be0ba7c92ef07367d89a95b47c68a1d9bc38153720b9508e67d599afc7b`
- Fixed-point receipt: `docs/qualification/kotoba1045-f1-f2-f3-fixedpoint-20261218.json`

## Reproduce

```
node bench/embench/run-release-cli-embench.mts --dual-isa-gad --output bench/embench/receipts/<name>.json
node bench/embench/run-release-cli-embench.mts --linux-gad   # x86 only
```

## What is left to reach 1.20x

- huff-freq (3.58x): about 1.33M branch mispredicts, plus kernel time spent zeroing pages for
  vector-assoc copies.
- nsichneu-net: about 1.25M mispredicts from nested `(if (and ..) K (if ..))`. This needs if-conversion
  beyond single cmov selects.
- slre-match, picojpeg-dct, aes-mix, sglib-hash, edn-fir (2.0–2.6x): the accumulator codegen still spills
  temps to the stack. A real register allocator, so that locals and temps live in callee-saved registers
  across loops, is the main remaining lever.
- Tried and rejected: skipping the write of a dead register let (bitcount +29% cycles).
