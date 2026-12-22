# ADR-0375 -- GPU execution goes through Amu selfhost: a Kotoba loader, native drivers and WebGPU

- Status: **accepted direction** (the owner, 2026-10-24). The owner set the
  order the same day: B, then W, then C. Route B2's slice 1 is implemented
  (JUN-377, below), slices 2 and 3 on RADV, multi-module programs and the kusanagi engine's kernels (2026-12-16, below); nothing else here is.
- Date: 2026-10-24
- Amends: ADR 0374 (where GPU execution lives) and ADR 0371 (the provider
  route).
- Tracking: JUN-377 (this ADR), JUN-375 (inference's side).

## Context

ADR 0374 (accepted the same day, option D) left execution to the product
that runs the kernels, kotoba-lang/inference, under its own policy. Working
on JUN-375 showed that inference has no executor that the workspace rules
allow:
* **Its old route is gone.** Inference's GPU route was Amu's C loader
  (`kexe_loader.c` built with `-DKEXE_GPU_VULKAN -lvulkan`), removed in
  #1459/#1460.
* **Amu's Kotoba provider can't be built.** Main refuses its
  `--format platform-linked` build (#1510).
* **The rules rule out the alternatives.** The workspace rules
  (`com-junkawasaki/root/AGENTS.md`) remove C compiler, loader and runtime
  dependencies, and inference has no AGENTS.md of its own.

Two ways out were rejected for that reason:
* a platform-linked provider built with a pinned root from before #1510;
* a new C provider in inference.

The owner's answers on 2026-10-24:
* 「時間がかかっても良いので amu selfhost, kotoba 経由を優先する。ただ, kotoba
  から gpu 各言語に transpile するのもok」
* 「C, B をベースにしつつ, W も対応といのがいいのでは? kototama, amu で
  loader, driver も最適化できるよね.」

## Decision

1. **GPU execution goes through Amu selfhost and Kotoba**, even if that takes
   longer. The executor is an Amu-built program, not a C program and not the
   system's dynamic loader.
   * A platform-linked provider built by an older root is not adopted.
   * A new C provider is not adopted.
2. **Kernels are written in Kotoba (KIR v2) and may be transpiled to each
   GPU language:**
   * SPIR-V, as now;
   * WGSL;
   * MSL;
   * the GPU's own ISA, for route C.
3. **Three routes, all Amu's.** B and C are the base, and W is supported too.
   * **B, a Kotoba loader for the platform GPU stack.** The provider
     (`tools/gpu_provider.kotoba`, `tools/gpu_device_vulkan.kotoba`) stays a
     static image. In place of ld.so, Amu's own loader maps libvulkan, the
     ICD and their dependencies:
     * it applies relocations, including IRELATIVE;
     * it sets up TLS and resolves versioned symbols;
     * it serves the ICD's `dlopen`.

     The vendor driver's code still runs in the process, as it does under
     any loader.
     * **What stays from ADR 0371:** wire 42, the launcher, the grant, the
       confinement after device creation and the provider receipt.
     * **What it replaces:** ADR 0371's platform-linked format.
     * **What it reuses:** the 105 verified SPIR-V modules, unchanged.
   * **C, the native kernel-driver route.** A static image opens the
     render node (amdgpu, xe/i915) or nvgpu. It allocates buffers and
     submits command streams it builds, with shaders that Amu compiles to
     the GPU's ISA. No vendor user-space code runs.
   * **W, browser WebGPU.** Amu's `wasm32-browser` target hosts the work.
     Kernels are transpiled to WGSL, and WebGPU features (`shader-f16`,
     subgroups) are used where the browser offers them.
     * This matches the workspace contract that the user's browser is
       user-side execution.
     * The headless-Chrome harness in `scripts/seed/check-wasm32-browser.py`
       already runs Amu-built modules there, with no Node.
4. **Kototama and Amu own the loader and the drivers, and optimize them.**
   They are Amu code, under Amu selfhost's build and provenance rules.
5. **ADR 0374's artifact contract stands:** the modules are built by Amu
   selfhost, checked by the Kotoba checker and `spirv-val`, and pinned by
   digest. What changes is the executor: it is Amu's (B, C or W), no longer
   the consuming product's own C stack. Inference consumes both the modules
   and the executors (JUN-375).

## Implementation steps (in the owner's order)

1. **B on x86_64-linux** (gad and the B70):
   * a Kotoba ELF loader that can bring up the system Vulkan stack: glibc,
     libvulkan and the RADV/ANV ICDs;
   * the provider as a static image on top of it.

   The provider-era gates are its acceptance: `check-gpu-provider.py` and
   the gpu and exec phases of the kernel gates. With a native provider they
   become current receipts again. They run on the GPU hosts, outside
   mandatory CDCI.
2. **W.** A KIR v2 back end for WGSL, checked against a WGSL validator as a
   test-time oracle, as `spirv-val` is for SPIR-V. The decode host runs in
   the `wasm32-browser` target. The numeric gates run in headless Chrome
   with WebGPU on gad and the B70.
3. **C on amdgpu first** (gad, gfx1151):
   * render-node buffers and one compute dispatch;
   * then a KIR back end for the RDNA ISA;
   * then xe (the B70) and nvgpu (Xavier).
4. **aarch64-linux and Xavier**, through B (L4T's Vulkan) and then C.
5. **macOS.** There is no stable syscall ABI, so B there means a Kotoba
   Mach-O loader for libSystem and Metal.framework, with kernels in MSL.
   W through the browser is the other route.

   **Amended by the owner, 2026-11-04 (JUN-819, ADR 0405): 「dyld で進める」.**
   Metal.framework has no image on disk; its code exists only in the dyld
   shared cache. So on macOS, and only for OS frameworks, dyld resolves the
   imports of an Amu-built Mach-O, and decision 1's "not the system's dynamic
   loader" does not apply there. The executor is still an Amu-built program,
   with no C compiler, linker, C source or C loader.

## Measured: what B's loader must bring up (2026-10-24)

On gad (Ubuntu 24.04, glibc 2.39, Mesa 25.2.8, the B70's Mesa version), the
`DT_NEEDED` closure of libvulkan plus one ICD was measured
(`docs/evidence/gpu-loader-closure-20261024/`):
* **RADV:** 35 libraries, 203 MB. It links libLLVM 20, which brings
  libstdc++, ICU and libxml2. It imports 564 glibc symbols.
* **ANV:** 26 libraries, 30 MB, with no LLVM. It imports 404 glibc symbols.
* **Both:** 68 IRELATIVE relocations, TLS (TLSDESC in RADV), `dlopen` and
  pthreads.

Two loader designs follow:
* **B1. A Kotoba ld.so under the real glibc.** It has to provide the 16
  `GLIBC_PRIVATE` symbols libc needs, including `_rtld_global` and
  `_rtld_global_ro`, whose layout belongs to one glibc build.
* **B2. A Kotoba libc in place of glibc.** It exports glibc's public,
  versioned ABI: 404 symbols for ANV.

B2 is the narrower and more durable design. ANV (the B70) is the smaller
first target, and RADV adds libLLVM's closure. So step 1 above becomes:
1. B2 on ANV;
2. then RADV.

## B2 in slices (proposed, 2026-10-24)

**What main has today** (origin/main `fea41f39`):
* **Calls out to C.** `kxrt-ccall` takes 6 register arguments and up to 8
  stack arguments, returns in rax, and is admitted only in mode 3
  (`seed/75-x86_64-static.kotoba`). A static mode-3 build exists
  (`xs-build ... 3`).
* **Raw syscalls**, including mmap, mprotect, openat and pread
  (`seed/76-x86_64-static-rt.kotoba`).
* **Some ELF parsing:** headers, phdrs and the dynamic section
  (`tools/gpu_provider.kotoba`), and symbol tables
  (`re_disasm/disasm.kotoba`).
* **The provider** reaches Vulkan through a single import,
  `vkGetInstanceProcAddr`.

**What main lacks:**
* **E1. Calls in from C.** There is no C-callable entry point:
  `seed/X86_64-LINUX-ABI` says "No externally callable scalar ABI". Every
  libc function that the vendor code calls is such a call. It needs a SysV
  entry thunk per exported function, plus an export table by name and
  version. The thunk must:
  * move the arguments so that r9 (Kotoba's context register) is free;
  * set up the context and fuel;
  * preserve the callee-saved registers;
  * return rax.

  The aiueos object route's thunk (`seed/74`) and the signal-handler slot
  (`kxrt-slot-400`) are the precedents.
* **E2. Memory access:** 16- and 32-bit loads and stores, atomics
  (cmpxchg, xadd, xchg) and fences.
* **E3. Threads:** `clone` with `CLONE_THREAD` and `CLONE_SETTLS`, futex,
  and per-thread runtime state. Today the state is one G region per
  process.
* **E4. The FS base and TLS:**
  * a TCB whose self pointer is at fs:0 and stack-protector canary at
    fs:0x28;
  * static TLS blocks for loaded objects;
  * TPOFF, DTPMOD and DTPOFF relocations and `__tls_get_addr`.
* **E5. Floating-point arguments.** The x86 profiles refuse floating point,
  but ANV imports 22 libm and float functions (`powf`, `log2f`, `strtod`
  and others). As a minimum, thunks move xmm arguments and results.
* **E6. A loader:**
  * maps PT_LOAD segments;
  * applies RELATIVE, 64, GLOB_DAT and JUMP_SLOT relocations;
  * looks up symbols with versions (versym/verneed, GNU_HASH);
  * runs init_array;
  * serves `dlopen`, `dlsym` and `dl_iterate_phdr`.

  Imports with no implementation yet bind to a stub that refuses by name,
  so the libc grows only with what the compute path calls.

**Slices:**
1. **The Vulkan loader alone.** Load `libvulkan.so.1` and call
   `vkEnumerateInstanceVersion` and `vkEnumerateInstanceExtensionProperties`,
   with no ICD.
   * Its closure is just libc and libm, about 58 functions: malloc, the
     strings, `getenv`, stdio, `opendir`/`readdir`, `sscanf`, `snprintf`,
     `qsort` and pthread mutexes.
   * Its relocations are 123 RELATIVE, 5 GLOB_DAT and 56 JUMP_SLOT, with
     no TLS.
   * It needs E1, E2 (for 32-bit fields), E6, and E4's TCB with the
     canary.
2. **The ANV ICD.** `dlopen` the ICD and its closure (26 libraries), then
   run `vkCreateInstance` and `vkEnumeratePhysicalDevices` with their
   properties, as the provider's INFO and DEVCLASS. It adds:
   * E4's full TLS (libstdc++, libgcc_s);
   * GNU_UNIQUE symbols and the C++ runtime's init;
   * E5 where it is called.
3. **A device and one dispatch.** Create the device, a compute pipeline from
   a KIR v2 module, and one dispatch. E3 comes in here, for Mesa's worker
   threads.
4. **The provider on B2.** The provider runs as a static image on B2,
   behind the launcher with its confinement. The provider-era gates run on
   the B70 and replace the historical receipts: INFO and DEVCLASS, the dot
   and kdot fixtures, and the exec gate.
5. **RADV** (gad). It adds libLLVM's closure (35 libraries, 564 symbols).

E1–E5 are changes to the seed (the compiler and runtime). Each slice that
changes the seed regenerates and verifies the root, product, gate and
controller pins, as #1522 did.

### Slice 1: done (2026-10-24, JUN-377)

The system `libvulkan.so.1` (1.3.275, Ubuntu 24.04) loads through the Kotoba loader on gad (RADV host), with no
`ld.so` and no glibc in the process, and reports its instance version and instance extensions. Receipt:
`docs/evidence/b2-slice1-libvulkan-20261024/`.

**What was built.**
* **The seed (PR 1, #1558, `--format b2`, seed module 98, context word 408 = 5).**
  * **E1.** A guest function named `cx-NAME[-VERSION]` gets a SysV entry thunk, and the image carries a table of the
    exports by name and glibc symbol version. The thunk maps the C arguments (six registers and the stack) onto up to 16
    Kotoba parameters, sets r9 = the context, gives the callee its own fuel budget and restores the caller's meter,
    and keeps the stack 16-aligned. `seed/X86_64-LINUX-ABI` has the exact bytes.
  * **E2.** `kxrt-load16`, `kxrt-load32`, `kxrt-store16`, `kxrt-store32`.
  * **E4, the TCB part,** needed no seed change: the program sets the FS base with `arch_prctl` and writes the TCB
    (`fs:0` and `fs:0x10` = itself, a random canary at `fs:0x28`).
  * Outgoing calls are `kxrt-ccall`, now admitted in this format.
  * The program reaches the runtime only through `kxrt-b-` functions (E7101 otherwise). No sandbox is installed: the
    loaded code's behavior is the process's behavior; the provider confines itself after device creation (Decision 5 of
    ADR 0371). The static, runner and launcher outputs are byte-identical to before.
* **The loader and libc subset (PR 2, `tools/b2`).** In Kotoba, about 1,700 lines plus 1,400 lines of tests:
  * **The libc subset.** The 61 symbols libvulkan imports: 56 are exported by the image, 3 are weak references bound
    to 0, `stderr` is a data object of the image, and `pow` is a stub that refuses by name (not reached).
  * **The ELF loader.** It maps the segments file-backed (`/proc/self/maps` names the file), applies RELATIVE, 64,
    GLOB_DAT and JUMP_SLOT relocations (123, 5 and 56 for libvulkan), resolves versioned symbols (versym, verneed),
    and runs `DT_INIT` and `init_array`. It serves `dlopen`, `dlsym`, `dlerror` and `dlclose`, and binds every import
    nothing implements to a stub that refuses by name.
  * **No ICD.** `dlopen` answers only for an object already loaded, so the loader reads each ICD manifest and then
    fails to open each driver.

**Measured on gad.** The instance version is 1.3.275 and the four loader-provided instance extensions are
`VK_EXT_debug_report`, `VK_EXT_debug_utils`, `VK_KHR_portability_enumeration` and `VK_LUNARG_direct_driver_loading`.
These equal what the same two calls give through the system's own loader with the drivers hidden (the oracle, a
comparison only). With `VK_LOADER_DEBUG`, the loader is seen reading eight manifests through the Kotoba `opendir`,
`fopen`, `fread` and `sscanf`, and `dlopen` of each driver refusing by name.

**What this does not show.** Slice 2's needs are untouched: TLS for libstdc++ and libgcc_s (E4 in full, `__tls_get_addr`,
TPOFF/DTPMOD/DTPOFF), the C++ runtime's initialization and GNU_UNIQUE symbols, floating-point arguments (E5), loading
a dependency from disk, and threads (E3: a context and a fuel word per thread). Everything that is not there refuses
by name.

### The kusanagi engine's kernels on route B2 (2026-12-16, kusanagi amu-spirv-engine-abi)

`tools/gpu_kernels_v2.kotoba` gains these `kir2-eng-*` kernels:
- `kir2-eng-mv` (Q8_0, Q4_K, Q5_K, Q6_K, BF16) and `kir2-eng-emb`;
- `kir2-eng-rms1` and `kir2-eng-swiglu`;
- `kir2-eng-dnf` (the Gated DeltaNet step);
- `kir2-eng-qkr` (q/k norm, RoPE, KV store) and `kir2-eng-attd` (decode attention);
- `kir2-eng-argmax`.

They use kusanagi's engine ABI: binding 0 W (weight bytes), 1 A (the f32 arena), 2 P (16 u32 fields a..q). The P fields
mean the same as in the engine's Metal kernels, so a driver can use the engine's own field values. The workgroup shapes
are their own: mv runs one 64-lane workgroup per row and reuses `kd-block`, kdot_f32_r1's dot.

`tools/b2/93-engine-dispatch.kotoba` (with 92-dispatch's helpers, where `vk-fn` now lives) runs a plan of dispatches in
one command buffer through the mapped libvulkan. W is a byte range of a file, so P.a is a tensor's own offset. Each
submission is timed, and `image modules` writes the modules without Vulkan.

RADV's compiler calls libm's `fmin` while compiling qkr. Exports take integer arguments only, so `fmin`, `fmax`, `fminf`
and `fmaxf` are now x86_64 machine code on a page that `code-sym` binds (`math-code`, 01-arch-x86_64). aarch64 has none
yet.

Receipt `docs/evidence/b2-engine-kernels-radv-20261216/` (`scripts/seed/check-b2-engine-kernels.py`). On gad RADV:
- 44 synthetic stages pass.
- 19 stages on Qwen3.5-4B-Q4_K_M's real tensors pass, covering blk.0's Gated DeltaNet layer at position 0, the FFN, the
  tied output matvec over 248320 rows and argmax.
- Each stage is checked against an f64 reference on the GPU's own inputs. The largest error was 0.045 of its bound.
- The bench records raw nanoseconds.

The `cpu` mode pins the 15 modules' bytes in CI.

### A multi-module program on route B2 (2026-12-16, kusanagi amu-vulkan-profile)

The x86_64-linux and aarch64-linux compilers take one namespace, and kusanagi's engine is 18 modules that reach
native code through ADR 0405's boot function. Two files of tools/b2, no seed change:
* `85-boot.kotoba`: `boot(op, a, b)` with ADR 0405's five operations (load, store, store byte, a C call with the eight
  words at b, the scratch whose word 0 is a C-callable `dlsym`), handed out as a fn value by `b2-boot-fn`. The loader's
  `dlsym` now treats RTLD_DEFAULT (0, and macOS's -2 that the engine passes) as glibc does: the image (its data objects
  and exports) first, then the loaded objects.
* `95-flatten.kotoba`: a B2 program that finds a project's modules as the project route does (depth-first requires
  under the roots, post-order), prefixes every module's top-level names with the module's name where they are defined
  and used (an alpha-renaming, so a local that shadows a top-level name is renamed with it), points alias/name at the
  prefixed names, replaces wire 42 with `(b2-boot-fn)`, and writes one unit with the B2 files first and a main that
  runs `b2-init`, then the entry's. A cycle, a missing module, an undefined alias/name, `:refer`/`:use` and an ns name
  that is not the file's are refused by name.

Receipt `docs/evidence/b2-project-radv-20261216/` (`scripts/seed/check-b2-project.py`): a three-module test project
written as the engine is reaches `vkCreateInstance` on gad RADV through the boot function only, equal to the system
loader's device, with no libc.so.6 or ld-linux mapped; the `cpu` mode runs in CI. kusanagi's engine flattens and
compiles (it does not run yet: its host calls are macOS's).

### Slice 3 on RADV: one dispatch (2026-12-16, kusanagi s-vulkan)

Receipt: `docs/evidence/b2-slice3-radv-20261216/` (`scripts/seed/check-b2-icd.py`, GPU hosts only; the same check
as slice 2, with a dispatch step).

**What was built (tools/b2, no seed change).** `92-dispatch.kotoba`: through the system libvulkan mapped by the
Kotoba loader, a logical device on the first compute queue family, four storage buffers with host-visible coherent
memory of their own, a descriptor set layout of four storage-buffer bindings, a compute pipeline, one command buffer
(bind, `vkCmdDispatch`, a shader-write to host-read barrier), `vkQueueSubmit`, `vkQueueWaitIdle`, the read-back and
the teardown. The SPIR-V module is built **in the same process** by the KIR v2 builder (`tools/gpu_kernels_v2.kotoba`
`kir2-dot-rows`, with `tools/gpu_kernel_kir2.kotoba` and `tools/spirv_encode.kotoba` in the unit), so nothing but
Kotoba lies between the kernel's source and `vkCreateShaderModule`. Calls with more than six arguments
(`vkCmdBindDescriptorSets`, `vkCmdPipelineBarrier`) pass their stack words through `kxrt-b-ccall`. The loader adds
`_setjmp` and `longjmp`/`__longjmp_chk` (RADV calls them on pipeline creation) as machine code on a page of their own
(`jmp-code`, 01-arch-x86_64; aarch64 refuses by name).

**Measured on gad** (Mesa 25.2.8, loader 1.3.275, Radeon 8060S, RADV GFX1151): `dot_rows` on 64 rows of 1000 (W and
x from check-gpu-kernel-spirv.py's LCG, seeds 52 and 53; 66 workgroups, two past the rows). The module is 2448 bytes,
SHA-256 `8d932ea4...`, and the 256 output bytes have SHA-256 `e4aec1b6...`: both equal the values the ADR 0371
provider route recorded on the same GPU (`docs/evidence/gpu-kernel-kir2-kdot-20261023/gad-radv.json`), and the
output is within 2.4e-6 of an f64 reference. Threads were not needed for this path (the shader disk cache stays
disabled, as in slice 2).

**Next:** the kernels the engine runs (the decode set of kusanagi s-vulkan, with the provider's argmax chain) through
this route, a persistent device and pipelines across dispatches, and E3 where a driver path needs a second thread.

### Slice 2 on RADV: done (2026-12-16, kusanagi s-vulkan)

The order of steps 1 and 5 changed for one reason: the host with the GPU is gad, whose GPU is AMD (Radeon 8060S,
GFX1151), so slice 2 ran on RADV with libLLVM's closure first; ANV waits for an Intel GPU host. Receipt:
`docs/evidence/b2-slice2-radv-20261216/` (`scripts/seed/check-b2-icd.py`, GPU hosts only).

**What was built (tools/b2, no seed change).**
* **The loader (50-elf).** dlopen and DT_NEEDED load from disk (DT_RUNPATH/DT_RPATH with a leading `$ORIGIN`, then
  the library directories); a tree is mapped breadth-first, relocated last-loaded first and initialized dependencies
  first. The scope is the load order, with own-first binding only for DT_SYMBOLIC or non-default visibility, and a
  definition at a hidden version (versym bit 15) binds only to that version (verdef). An import the image has at
  another version binds to a loaded object that defines the asked version (libbsd's `arc4random_buf@LIBBSD_0.2`).
  An undefined data object refuses at load by name. **E4 in full on x86_64:** static TLS (variant II) in a 64 KiB area
  below the TCB, a module id and block per PT_TLS with the image copied after relocation, DTPMOD64, DTPOFF64,
  TPOFF64 and TLSDESC (a resolver page: `mov rax, [rax+8] ; ret`), and `__tls_get_addr`. IRELATIVE runs its resolver
  after the object's other relocations. `dl_iterate_phdr` and `dladdr` answer from the records.
* **The libc subset (80-libc-icd-x86_64, 40-stdio).** What the RADV closure calls on the way to a physical device:
  errno, the pthread functions with one-thread semantics (a recursive mutex counts, a held lock or a condition wait
  refuses, `pthread_create` refuses: E3), the C locale objects libstdc++ reads (`__ctype_b`, toupper, `newlocale`,
  `uselocale`, wide characters in ASCII), files and memory as system calls, `sysconf` (one CPU reported), the auxiliary
  vector, the `strtoul` family, `realpath`, `scandir`, a POSIX ERE subset for drirc (top-level alternation, no groups),
  `asprintf`, `fscanf` (it gives back what it did not consume), the signal sets, and the C library's data objects
  (`stdout`, `stdin`, `environ`, `__libc_single_threaded`, the program names, `tzname`).

**Measured on gad** (Mesa 25.2.8, loader 1.3.275): the image maps the ICD and 30 dependencies (31 objects, 5 TLS
modules) and runs all their initializers; through the system libvulkan with only RADV's manifest,
`vkCreateInstance`, `vkEnumeratePhysicalDevices` and `vkGetPhysicalDeviceProperties` give `Radeon 8060S Graphics
(RADV GFX1151)`, vendor 0x1002, device 0x1586, API 1.4.318, equal in every field to the system loader's answer
(the oracle, a comparison only), with no line of `libc.so.6` or `ld-linux-x86-64.so.2` in `/proc/self/maps`. Under
the default environment all 8 installed Mesa ICDs load and the slice-1 probe's 24 instance extensions equal the
system loader's. Mesa's shader disk cache is disabled for the run (`MESA_SHADER_CACHE_DISABLE=true`) because it
starts a thread; without it the image refuses `pthread_create` by name (the negative control).

**Next (slice 3 on RADV):** a logical device, a compute pipeline from a KIR v2 module and one dispatch, compared
byte for byte with ADR 0374's receipts; E3 (threads: a context and a fuel word per thread) comes with it, and E5 where a
float function is called.

### Slice 1 on aarch64-linux (2026-10-31, JUN-701)

The owner put aarch64 first (2026-10-31): amu's B2 format and loader now build for aarch64-linux as well. Seed/80
emits `--format b2` for aarch64 (kxrt-ccall with x0..x7 and stack words, E2, AAPCS64 entry thunks and the same export
table) and seed/77 its runtime. `tools/b2` keeps what differs per target in `01-arch-*.kotoba` (system calls,
`R_AARCH64_*`, TPIDR_EL0 and the instruction cache through a helper page, refusing stubs, `va_list`, the fault
context, glibc's base version `GLIBC_2.17`), and the loader now applies text relocations (`DT_TEXTREL`). On Xavier,
NVIDIA's `libvulkan.so.1.3.204` loads with no `ld.so` and no glibc and answers 1.3.204 with two instance extensions,
equal to the system loader's answer with the drivers hidden; the NVIDIA ICD's `dlopen` refuses by name. Receipt:
`docs/evidence/b2-aarch64-libvulkan-20261031/`. Slices 2 and on are still to come on both targets.

### Route C first on Xavier, with nvgpu (the owner, 2026-10-31, JUN-701)

The owner's words: 「C には依存しないように。amu selfhost のみで」, then 「route C で」 after the comparison of the
two routes on Xavier (route B would keep NVIDIA's 16 user-space libraries in the process; route C keeps none). So on
Xavier route C goes first, ahead of the B, W, C order above, and its first vendor is nvgpu (open question 2 below is
answered for Xavier; amdgpu stays a later C target). Route B's aarch64 work (the image format and loader above)
stays: route C's programs use `--format b2` for its raw system calls. Route B's NVIDIA ICD slice is not pursued.

Step C1 is done: a Kotoba image reads the GPU's characteristics from nvgpu itself (gv11b, SM 7.2, compute class
0xc3c0), equal to the same ioctl from Python (`tools/c`, `scripts/seed/check-c-nvgpu.py`,
`docs/evidence/c-nvgpu-characteristics-20261031/`). Next: memory and the GPU address space (C2), a channel and a
GPFIFO submission (C3), a compute launch of a hand-encoded SM 7.2 kernel (C4), and Amu's SM 7.2 back end (C5).

## Consequences

* **B depends on glibc and driver internals.** The GPU hosts pin their
  library versions, and the provider receipt already records libvulkan's
  and the ICD's paths and digests. A loader failure is a named refusal,
  never a fallback.
* **C is large and per vendor.** It is the only route with no vendor
  user-space code.
* **W is bounded by WebGPU's limits:** binding sizes, subgroup and f16
  availability, and dispatch overhead. Its numbers are measured against
  the Vulkan receipts.
* **Nothing returns to C source in Amu or in inference.**

## Open questions for the owner

1. **Decided (2026-10-24):** B, then W, then C. B2's slice 1 runs in its own
   session.
2. Is amdgpu the first vendor for C?
3. Once B runs natively, should the GPU-host gates become a named,
   GPU-host-only gate set beside mandatory CDCI?
