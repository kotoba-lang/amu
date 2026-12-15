# Amu Wave 5B Multi-ISA Targets, Live Android 17 Bionic `linker64`, DWARF/TLS & DefCID Cache Qualification Record (2026-12-15)

Scope: `KOTOBA-1047`, `KOTOBA-1045` (`isaTargetCoverage`, `abiLinkingInterop`, `diagnosticsIncrementalBuild`).

## Honesty & Qualification Boundary Notice

- **`native-product.json` qualification flags are NOT modified or inflated by this record.** The public native product descriptor remains bound to the selfhost-rebuilt `seed/` compiler closure and its pinned CI gates.
- **ADR-0410 M104 historical Embench observations (`0.80× C` on 19 workloads, 2026-10-15 M4 snapshot) are NOT modified or conflated** with host-side Wave 5B target-emitter or incremental-cache tooling.
- All Wave 5B emitters and verifiers live under `tools/` (pure Node 26 `.mts`, zero `.sh`, zero `.mjs`) consuming real native Amu compiler outputs (`seed/bootstrap/aarch64-macos/amu-full-root.macho` / `bin/amu-linux-x86_64`). Porting them into the canonical `.kotoba` selfhost compiler closure under `seed/` with full Mac/Linux fixed-point (`F1 == F2`) remains a separate milestone.

## 1. ELF64 `ET_DYN` ABI Extensions (`tools/elf64-et-dyn-emitter.mts`)

Preserves all 15 baseline `ET_DYN` invariants (`W^X` `PT_LOAD` triad, full `PT_GNU_RELRO`, NX `PT_GNU_STACK`, `DT_HASH` + `DT_GNU_HASH`, zero `DT_TEXTREL`, `DF_1_NOW`/`DF_1_PIE`) and adds:

| Capability | Binary Artifacts & Tags | External / Fail-Closed Verification |
|---|---|---|
| Thread-Local Storage | `PT_TLS` (`PF_R`), `.tdata`, `.tbss`, `STT_TLS`, `R_X86_64_TPOFF64` / `R_AARCH64_TLS_TPREL` | Enforces `p_memsz >= p_filesz`, power-of-2 `p_align`, zero `PF_X`; inspected by `readelf -W -l` & `objdump -p` |
| ELF Symbol Versioning | `DT_VERSYM`, `DT_VERDEF`, `DT_VERDEFNUM`, `DT_VERNEED`, `DT_VERNEEDNUM`, `.gnu.version`, `.gnu.version_d`, `.gnu.version_r` | Verifies `sysvHash` and version index bounds; `resolveMultiModuleEtDynGraph` fails closed on version mismatch or missing provider |
| Unwind & Debug Info | `.eh_frame` (CIE v1 `"zR"` PIC `0x1b` + per-function FDEs + zero terminator), DWARF v4 `.debug_abbrev` & `.debug_info` (both `ET_DYN` and `ET_REL`) | Verified by macOS `/usr/bin/objdump --dwarf=frames`, `/usr/bin/dwarfdump --verify` (`No errors`), and Linux GNU `readelf -W -wi -wf` |

## 2. Live Android 17 Bionic `/system/bin/linker64` Execution (`tools/verify-bionic-linker64-live.mts`)

- Receipt: `docs/qualification/bionic-linker64-live-20261215.json`
- Executed live on bare-metal KVM `gad` Cuttlefish (`adb -s 127.0.0.1:6520`, fail-closed device guard asserted `ro.product.device = vsoc_x86_64_only` and `ro.build.version.release = 17`; strictly refuses any other serial).
- Real Amu `x86_64-aiueos-kernel-v1` object (`2,534` bytes) emitted into `libamu_x64_bionic.so` (`14,168` bytes, `PT_TLS` + `AMU_BIONIC_1.0` versioning + `.eh_frame` + DWARF v4 + `R_X86_64_JUMP_SLOT` to Bionic `libc.so` `llabs`), loaded via `dlopen(..., RTLD_NOW | RTLD_LOCAL)` by Android NDK 27 `x86_64-linux-android35-clang` probe (`8,600` bytes):
  - `dlerror() == null`, `dlclose() == 0`
  - `add1(41) == 42`, `mul2(6, 7) == 42`, `sum6(1, 2, 3, 4, 5, 6) == 21`
  - Stateful writable `.data` outside `PT_GNU_RELRO`: `bump_ticks(10) == 10`, `bump_ticks(32) == 42`, `*amu_ticks == 42`
  - Live PLT/GOT call into Android 17 Bionic `libc.so`: `bionic_abs(-1337) == 1337`
  - `/proc/self/maps` confirmed 4 segments (`r--p`, `r-xp`, RELRO `r--p`, `rw-p`), `rwxViolations = 0`, `linker64Mapped = true`
  - GNU `readelf -W -S -l -V -d -r -wi -wf` passed on `gad`; `/data/local/tmp/amu-bionic-verify` cleaned up and confirmed removed.
- Supports offline `--mode dry-run` for deterministic CI execution.

## 3. Multi-ISA Target Emitter & Verifier (`tools/multi-isa-target-emitter.mts`)

| Target Triple | Input Source | Emitted Format & Invariants | Independent Verification |
|---|---|---|---|
| `wasm32-unknown-unknown` | Amu-verified Kotoba kernel (arithmetic, `let`, `if`, calls, recursion) | WebAssembly 1.0 binary (`\0asm` v1, Type/Function/Memory/Export/Code/Producers sections) | Live Node 26 `WebAssembly.validate()` + `WebAssembly.instantiate()` exact return assertions (`add1`, `affine`, `abs_val`, `max2`, `mix3`, `fact`) + fail-closed invalid magic/version/truncation/LEB128-overflow/type-mismatch refusals |
| `x86_64-windows` | Live Amu `x86_64-aiueos-kernel-v1` `ET_REL` | PE32+ DLL (`MZ`/`PE\0\0`, `Machine=0x8664`, `Magic=0x20b`, `HIGH_ENTROPY_VA \| DYNAMIC_BASE \| NX_COMPAT`, strict W^X `.text`/`.rdata` (`UNWIND_INFO`)/`.pdata` (`RUNTIME_FUNCTION` SEH)/`.edata` (sorted exports)/`.data`) | Verified by `/usr/bin/objdump -p -h` (`coff-x86-64`, PE32+, `.pdata`, `.edata`, 5 exports) + fail-closed W^X, magic, `.pdata`, and `.edata` tamper refusals |
| `arm64-ios` | Live Amu `aarch64-aiueos-kernel-v1` `ET_REL` | Mach-O 64-bit `MH_DYLIB` (`MH_MAGIC_64`, `CPU_TYPE_ARM64`, 16 KiB iOS pages, `LC_BUILD_VERSION` `PLATFORM_IOS` minOS 17.0 / SDK 18.0, `LC_ID_DYLIB`, `LC_UUID`, `LC_SYMTAB`, `LC_DYSYMTAB`, strict W^X `__TEXT`/`__DATA`/`__LINKEDIT`) | Verified by `/usr/bin/otool -hv -l -L` (`ARM64`, `DYLIB`, `platform IOS`, `@rpath/libamu_ios.dylib`, 5 symbols) + fail-closed W^X, wrong-platform (`PLATFORM_MACOS`), magic, and truncation refusals |

## 4. DefCID / KSL2 Distributed Incremental Build Cache (`tools/defcid-distributed-cache.mts`)

- Canonical RFC 8949 / IPLD DAG-CBOR deterministic encoder & strict decoder (refusing non-canonical integer lengths, unsorted map keys, indefinite-length items, and trailing bytes).
- Deterministic content-addressed keys (`ksl2-dagcbor-sha256-<sha256>` + CIDv1 `01711220...`) committing to `moduleId + sourceSha256 + targetTriple + compilerPin + sorted(depDefCids) + sorted(flags)`.
- Multi-module DAG topological builder with transitive dependency invalidation (`core -> mid -> app` invalidates transitively while unrelated `util` hits cache) and fail-closed cycle/missing-dep refusal.
- Atomic `DiskCacheStore` + L1/L2 `TieredDistributedCacheStore` with read-through promotion ONLY after full DAG-CBOR key recomputation and SHA-256 artifact blob verification (`ECACHE_CORRUPT_OBJECT`, `ECACHE_KEY_MISMATCH`, `ECACHE_TAMPERED_ARTIFACT`, `ECACHE_INVALID_KEY`).
- Verified warm-vs-cold speedup benchmark on 6 real native Amu compilations (`cold: 6 misses` -> `warm: 6 hits` with bit-identical artifact SHA-256 digests and strictly lower elapsed time; single-module mutation rebuilds only the transitive tail).

## 5. Verification Command

```sh
node --test \
  tools/elf64-et-dyn-emitter.test.mts \
  tools/verify-bionic-linker64-live.test.mts \
  tools/multi-isa-target-emitter.test.mts \
  tools/defcid-distributed-cache.test.mts
```
