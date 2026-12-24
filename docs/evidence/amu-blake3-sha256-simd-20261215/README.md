# Amu Native Hardware SIMD SHA-256 & BLAKE3 Evidence (2026-12-15)

- **Scope / Tracking**: `AWAI-533` / `KOTOBA-984` / `KOTOBA-990` / `AWAI-535`
- **Protocol**: Record-only (`AWAI-535`), `warmup = 3`, `iters = 15`, exact p50/p95 ms and MB/s, measured on actual Amu-compiled native binaries (zero external C/OpenSSL dependencies in the compiled binaries).
- **Reproducible Runner**: [`run_simd_bench.py`](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/docs/evidence/amu-blake3-sha256-simd-20261215/run_simd_bench.py) (zero external dependencies; zero `.sh`/`.mjs`)
- **Raw Data**: [`results.json`](results.json)
- **Conformance & Disassembly Verifier**: [`scripts/seed/check-simd-crypto-native.py`](../../../scripts/seed/check-simd-crypto-native.py)

## Architecture Summary

Amu now emits self-contained, zero-capability, pure (`:bytes -> :bytes`) hardware-accelerated SHA-256 and BLAKE3 routines directly in the native machine-code backends (`seed/43-a64simd-crypto.kotoba` and `seed/74-x86_64-simd-crypto.kotoba`), with zero changes to `kexe_context_v11` / `payload-v2` ABI and zero effect on programs that do not call the crypto builtins:

| Builtin (`:bytes -> :bytes`) | AArch64 (`aarch64-macos` / `aarch64-linux`) | x86-64 (`x86_64-linux`) |
|---|---|---|
| `bytes-sha256` | ARMv8 Crypto Extension (`SHA256H`, `SHA256H2`, `SHA256SU0`, `SHA256SU1`, `REV32.16B`, `ADD.4S`, `LD1`/`UZP1`) + runtime `MRS ID_AA64ISAR0_EL1` dispatch on Linux | CPUID-gated SHA-NI + SSE4.1 (`SHA256RNDS2`, `SHA256MSG1`, `SHA256MSG2`, `PSHUFB`, `PADDD`, `MOVDQU`) with GPR scalar fallback |
| `bytes-blake3` | ARMv8 NEON 1-chunk vectorized (`< 4 KiB`) + 4-way multi-chunk NEON parallel (`>= 4 KiB`) + canonical Merkle parent CV chaining | CPUID + XGETBV-gated AVX2 256-bit 8-way multi-chunk (`>= 8 KiB`) + SSE4.1 1-chunk (`< 8 KiB`) + `vzeroupper` with GPR scalar fallback |
| `bytes-sha256-scalar` | Pure AArch64 GPR scalar FIPS 180-4 SHA-256 (bit-identical fallback) | Pure x86-64 GPR scalar FIPS 180-4 SHA-256 (bit-identical fallback) |
| `bytes-blake3-scalar` | Pure AArch64 GPR scalar BLAKE3 (bit-identical fallback) | Pure x86-64 GPR scalar BLAKE3 (bit-identical fallback) |

## Disassembly Confirmation

Verified via `scripts/seed/check-simd-crypto-native.py --gad gad@100.82.98.110` on native binaries compiled by the selfhost-rebuilt Amu compiler:

- **`aarch64-macos` (`otool -tV`)**: `sha256h`: 16, `sha256h2`: 8, `sha256su0`: 4, `sha256su1`: 4, `uzp1.`: 168, `rev32.`: 28, `trn1.`: 24, `ext.`: 8, `sri.`: 30
- **`aarch64-linux` static ELF64 (`otool -tV` on PT_LOAD)**: `id_aa64isar0_el1`: 1, `sha256h`: 16, `sha256h2`: 8, `sha256su0`: 4, `sha256su1`: 4, `uzp1`: 168, `rev32`: 28, `trn1`: 24, `ext`: 10, `sri`: 30
- **`x86_64-linux` static ELF64 (`objdump -d -M intel` on PT_LOAD)**: `cpuid`: 6, `xgetbv`: 1, `sha256rnds2`: 16, `sha256msg1`: 4, `sha256msg2`: 4, `pshufb`: 38, `paddd`: 74, `movdqu`: 134, `vpaddd`: 48, `vpxor`: 40, `vpshufb`: 16, `vpsrld`: 16, `vpslld`: 16, `vpor`: 16, `vzeroupper`: 1

## Bit-Exact Conformance Summary

- **192 / 192 full 32-byte digest assertions passed** (`96` on Apple M1 Max `aarch64-macos` Mach-O + `96` on `gad` `x86_64-linux` static ELF64):
  - All NIST FIPS 180-4 SHA-256 vectors (`""`, `"abc"`, 56-byte NIST, 55/56/63/64/65/128-byte padding boundaries, 1,000,000 × `'a'` `cdc76e5c...`, 1 MiB `'a'`).
  - All Official BLAKE3 test vectors across lengths `0, 1, 2, 55, 56, 63, 64, 65, 128, 1023, 1024, 1025, 2048, 3072, 4096, 4097, 8192, 65536, 1048576` (`HW SIMD == Native Scalar Fallback == Official Reference`).
  - Zero-capability purity (`amu check` & `amu compile` without capabilities), deterministic `definition-cids`, and CIDv1 raw multihash framing parity against `KOTOBA-984` / Yataverse PR #401 golden constants.

## Real Hardware Throughput Results

### 1. Apple M1 Max (`aarch64-macos`, Darwin 25.4.0 arm64)

*(For historical reference, the `KOTOBA-984` PR #958 pure-Kotoba scalar baseline on Apple M1 Max measured `23.71 MB/s` for 64 KiB SHA-256 and `26.38 MB/s` for 64 KiB BLAKE3.)*

#### SHA-256 on Apple M1 Max (`p50 ms` / `p95 ms` / `p50 MB/s`)

| Size | Before: Pure-Kotoba Scalar | After: Amu Native Scalar Fallback | After: Amu ARMv8 SHA2 SIMD (`bytes-sha256`) | Same-Host C OpenSSL (`hashlib.sha256`) | Speedup vs Pure-Kotoba (vs PR #958 `23.71 MB/s`) |
|---:|---:|---:|---:|---:|---:|
| **1 KiB** | 0.0158 ms / 0.0382 ms (**61.86 MB/s**) | 0.0054 ms / 0.0083 ms (**181.07 MB/s**) | 0.0006 ms / 0.0009 ms (**1,637.70 MB/s**) | 0.0007 ms / 0.0009 ms (**1,321.26 MB/s**) | **26.5×** (1.24× OpenSSL) |
| **16 KiB** | 0.1412 ms / 0.2952 ms (**110.69 MB/s**) | 0.0777 ms / 0.0921 ms (**201.18 MB/s**) | 0.0071 ms / 0.0102 ms (**2,200.14 MB/s**) | 0.0118 ms / 0.0311 ms (**1,328.17 MB/s**) | **19.9×** (1.66× OpenSSL) |
| **64 KiB** | 0.6865 ms / 0.9913 ms (**91.04 MB/s**) | 0.3270 ms / 0.4187 ms (**191.10 MB/s**) | 0.0308 ms / 0.0364 ms (**2,031.76 MB/s**) | 0.0322 ms / 0.0868 ms (**1,943.18 MB/s**) | **22.3×** (**85.7×** vs PR #958; 1.05× OpenSSL) |
| **256 KiB** | 2.4854 ms / 4.7158 ms (**100.59 MB/s**) | 1.3299 ms / 1.5998 ms (**187.99 MB/s**) | 0.1302 ms / 0.1524 ms (**1,919.84 MB/s**) | 0.1158 ms / 0.3782 ms (**2,158.36 MB/s**) | **19.1×** (0.89× OpenSSL) |
| **1 MiB** | 11.5071 ms / 24.7992 ms (**86.90 MB/s**) | 4.9767 ms / 6.0805 ms (**200.94 MB/s**) | 0.4800 ms / 0.6197 ms (**2,083.35 MB/s**) | 0.4679 ms / 1.1634 ms (**2,137.26 MB/s**) | **24.0×** (0.97× OpenSSL) |

#### BLAKE3 on Apple M1 Max (`p50 ms` / `p95 ms` / `p50 MB/s`)

| Size | Before: Pure-Kotoba Scalar | After: Amu Native Scalar Fallback | After: Amu ARMv8 NEON SIMD (`bytes-blake3`) | Speedup vs Pure-Kotoba (vs PR #958 `26.38 MB/s`) |
|---:|---:|---:|---:|---:|
| **1 KiB** | 0.0164 ms / 0.0294 ms (**59.63 MB/s**) | 0.0025 ms / 0.0031 ms (**388.09 MB/s**) | 0.0033 ms / 0.0052 ms (**291.88 MB/s**) | **4.9×** |
| **16 KiB** | 0.2459 ms / 0.4406 ms (**63.53 MB/s**) | 0.0362 ms / 0.0484 ms (**431.40 MB/s**) | 0.0156 ms / 0.0168 ms (**1,003.10 MB/s**) | **15.8×** |
| **64 KiB** | 1.2375 ms / 1.5208 ms (**50.50 MB/s**) | 0.1486 ms / 0.1842 ms (**420.47 MB/s**) | 0.0634 ms / 0.0755 ms (**985.77 MB/s**) | **19.5×** (**37.4×** vs PR #958) |
| **256 KiB** | 4.4839 ms / 6.6883 ms (**55.75 MB/s**) | 0.5971 ms / 0.7093 ms (**418.67 MB/s**) | 0.2487 ms / 0.2675 ms (**1,005.40 MB/s**) | **18.0×** |
| **1 MiB** | 17.6546 ms / 26.0194 ms (**56.64 MB/s**) | 2.3843 ms / 3.3649 ms (**419.40 MB/s**) | 0.9814 ms / 1.4352 ms (**1,018.97 MB/s**) | **18.0×** |

---

### 2. AMD Ryzen AI MAX+ 395 (`gad@100.82.98.110`, `x86_64-linux` Static ELF64)

#### SHA-256 on AMD Ryzen AI MAX+ 395 (`p50 ms` / `p95 ms` / `p50 MB/s`)

| Size | Before: Pure-Kotoba Scalar | After: Amu Native Scalar Fallback | After: Amu x86-64 SHA-NI SIMD (`bytes-sha256`) | Same-Host C OpenSSL (`hashlib.sha256`) | Speedup vs Pure-Kotoba |
|---:|---:|---:|---:|---:|---:|
| **1 KiB** | 0.1891 ms / 0.2150 ms (**5.16 MB/s**) | 0.0035 ms / 0.0042 ms (**276.53 MB/s**) | 0.0007 ms / 0.0008 ms (**1,320.42 MB/s**) | 0.0006 ms / 0.0006 ms (**1,567.15 MB/s**) | **256×** (0.84× OpenSSL) |
| **16 KiB** | 2.8059 ms / 3.0049 ms (**5.57 MB/s**) | 0.0521 ms / 0.0661 ms (**299.78 MB/s**) | 0.0076 ms / 0.0083 ms (**2,056.23 MB/s**) | 0.0069 ms / 0.0070 ms (**2,258.71 MB/s**) | **369×** (0.91× OpenSSL) |
| **64 KiB** | 11.5066 ms / 12.1060 ms (**5.43 MB/s**) | 0.2079 ms / 0.2691 ms (**300.65 MB/s**) | 0.0300 ms / 0.0314 ms (**2,086.34 MB/s**) | 0.0271 ms / 0.0279 ms (**2,309.15 MB/s**) | **384×** (0.90× OpenSSL) |
| **256 KiB** | 44.9693 ms / 47.7006 ms (**5.56 MB/s**) | 0.8239 ms / 0.8804 ms (**303.45 MB/s**) | 0.1429 ms / 0.1497 ms (**1,749.01 MB/s**) | 0.1076 ms / 0.1084 ms (**2,323.47 MB/s**) | **315×** (0.75× OpenSSL) |
| **1 MiB** | 187.4363 ms / 192.6846 ms (**5.34 MB/s**) | 3.1336 ms / 3.8392 ms (**319.13 MB/s**) | 0.4561 ms / 0.5553 ms (**2,192.70 MB/s**) | 0.4295 ms / 0.4340 ms (**2,328.55 MB/s**) | **411×** (0.94× OpenSSL) |

#### BLAKE3 on AMD Ryzen AI MAX+ 395 (`p50 ms` / `p95 ms` / `p50 MB/s`)

| Size | Before: Pure-Kotoba Scalar | After: Amu Native Scalar Fallback | After: Amu x86-64 AVX2 8-Way + SSE4.1 (`bytes-blake3`) | Speedup vs Pure-Kotoba |
|---:|---:|---:|---:|---:|
| **1 KiB** | 0.4136 ms / 0.4394 ms (**2.36 MB/s**) | 0.0015 ms / 0.0017 ms (**638.43 MB/s**) | 0.0020 ms / 0.0022 ms (**484.25 MB/s**) | **205×** |
| **16 KiB** | 6.7969 ms / 7.0063 ms (**2.30 MB/s**) | 0.0252 ms / 0.0279 ms (**619.72 MB/s**) | 0.0087 ms / 0.0091 ms (**1,804.08 MB/s**) | **784×** |
| **64 KiB** | 26.6296 ms / 27.9822 ms (**2.35 MB/s**) | 0.0983 ms / 0.1099 ms (**635.99 MB/s**) | 0.0335 ms / 0.0357 ms (**1,864.97 MB/s**) | **794×** |
| **256 KiB** | 109.5869 ms / 119.6933 ms (**2.28 MB/s**) | 0.7418 ms / 0.8874 ms (**337.00 MB/s**) | 0.1433 ms / 0.1635 ms (**1,744.90 MB/s**) | **765×** |
| **1 MiB** | 411.9716 ms / 425.6518 ms (**2.43 MB/s**) | 1.4570 ms / 1.6804 ms (**686.34 MB/s**) | 0.5119 ms / 0.5576 ms (**1,953.36 MB/s**) | **804×** |

## Reproduction

```bash
# Exhaustive 192-assertion conformance + disassembly proof (macOS ARM64 + x86-64 on gad)
python3 scripts/seed/check-simd-crypto-native.py --gad gad@100.82.98.110

# Hardware benchmark suite (warmup=3, iters=15)
python3 docs/evidence/amu-blake3-sha256-simd-20261215/run_simd_bench.py --gad gad@100.82.98.110
```
