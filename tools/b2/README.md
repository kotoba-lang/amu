# tools/b2 -- route B2: the Kotoba loader and libc subset (ADR 0375, JUN-377)

Route B2 loads the platform's GPU stack with an Amu-built program instead of the system's `ld.so`: a static
x86_64 or aarch64 image (`--format b2`, seed module 98; seed/80 on aarch64, JUN-701) maps a vendor shared object itself, binds the object's libc imports to
the functions of this directory, and calls into it. No C source, no C compiler, no system loader and no system
libc is part of the route. The vendor driver's code still runs in the process, as under any loader.

The unit is one `(ns g (:export [main]))` line and the files of `MANIFEST` in order, each followed by a newline.
`90-vk-probe.kotoba` is the program of slice 1 (it loads `libvulkan.so.1`); `91-icd-probe.kotoba` is slice 2's (an ICD
and its closure from disk, then an instance and the physical devices; it takes 90's place in the unit), and
`92-dispatch.kotoba` slice 3's (one compute dispatch of a KIR v2 module built in the same process: its unit adds
`tools/spirv_encode.kotoba`, `tools/gpu_kernel_kir2.kotoba` and `tools/gpu_kernels_v2.kotoba` without their ns
lines). A later slice replaces them with the provider.

| File | What it holds |
|---|---|
| `00-base.kotoba` | the state map, short load/store names, system-call helpers, C-string helpers, messages and named refusals |
| `01-arch-x86_64.kotoba`, `01-arch-aarch64.kotoba` | what differs per target (JUN-701): system call numbers, relocation types, the thread pointer, refusing stubs, the instruction-cache sync, `va_list`, the fault context, the glibc base version. `MANIFEST` names `01-arch-@ARCH@.kotoba` |
| `10-string.kotoba` | `mem*`, `str*`, the fortified `*_chk`, the ctype table, `strtol` |
| `20-printf.kotoba` | `snprintf`, `__snprintf_chk`, `__vsnprintf_chk`, `sscanf` |
| `30-malloc.kotoba` | `malloc`, `calloc`, `realloc`, `free` |
| `40-stdio.kotoba` | read-only `FILE`, `stderr`, directories, `access`, `readlink`, `getenv`, `qsort`, mutexes, `abort` |
| `50-elf.kotoba` | the ELF loader: mapping, dependencies from disk (DT_NEEDED, DT_RUNPATH with `$ORIGIN`), relocation in load order, versioned symbol resolution (verneed, verdef, hidden versions), static TLS and the TLS relocations, IRELATIVE, DT_RELR and Android's packed DT_ANDROID_RELA ("APS2"), refusing stubs (with the reason), initializers dependencies first, `dlopen`/`dlsym`/`dlerror`/`dlclose`, `__tls_get_addr` |
| `55-android.kotoba` | Android (Awai OS, bionic): the C library's bionic names, the bionic symbol-version policy (an exact export, or a glibc export on the reviewed `bionic-same` list, else a stub why "bionic ABI not reviewed"), the framework libraries not loaded (`libui.so`, `libnativewindow.so`, `libhardware.so`: stubs, and guard addresses for their data objects), the Vulkan HAL behind `dlopen("libvulkan.so.1")`, `__android_log_write`, `__system_property_get` (every property unset) |
| `60-fault.kotoba` | the fatal-signal report (signal, fault address, the object and offset of the instruction pointer) |
| `70-init.kotoba` | `b2-init`: argc/argv/envp, the standard streams, the TCB, the fault reporter |
| `80-libc-icd-x86_64.kotoba` | slice 2: what a Vulkan ICD's closure (RADV, libLLVM, libstdc++, libdrm, ...) calls on the way to a physical device: errno, one-thread pthread, the C locale, files and memory, `sysconf`, `strtoul`, `realpath`, `scandir`, a POSIX ERE subset, `asprintf`, `fscanf`, signal sets, `dl_iterate_phdr`, `dladdr`; `80-libc-icd-aarch64.kotoba` is empty for now |
| `90-vk-probe.kotoba` | slice 1: load libvulkan, run its initializers, call `vkEnumerateInstanceVersion` and `vkEnumerateInstanceExtensionProperties` |
| `91-icd-probe.kotoba` | slice 2: `closure`/`init` of an ICD, or `instance` through libvulkan: `vkCreateInstance`, `vkEnumeratePhysicalDevices`, `vkGetPhysicalDeviceProperties`; `dispatch` is slice 3's |
| `81-bionic-x86_64.kotoba` | the bionic exports whose ABI differs from glibc's or that only bionic has: `__errno`, 8-byte `sigset_t`, bionic `sysconf` names, `regex_t`/`regmatch_t`, the fortified `__*_chk` of bionic's headers, C11 `mtx_*`/`cnd_*`/`thrd_*` (one thread), `__sched_cpucount`, `pthread_getaffinity_np`, `bsearch`, `basename`, `fscanf`/`sscanf`; `81-bionic-aarch64.kotoba` is empty |
| `85-boot.kotoba` | the program boot function of ADR 0405 on route B2: `boot(op, a, b)` loads, stores, C calls and a scratch whose word 0 is the image's `dlsym`; `b2-boot-fn` hands it out |
| `95-flatten.kotoba` | a program (MANIFEST without 90, then this file): a multi-module project (`--source-path` style) to one B2 unit, with module-prefixed names and wire 42 replaced by `b2-boot-fn` |
| `92-dispatch.kotoba` | slice 3: a logical device, four host-visible storage buffers, the KIR v2 module `dot_rows` built in this process, a compute pipeline, one `vkCmdDispatch` and the read-back; `vk-fn` (a libvulkan entry point by name) |
| `93-engine-dispatch.kotoba` | a program (MANIFEST without 90, then 92 and this file, then the KIR v2 builder): kusanagi's engine kernels (`kir2-eng-*`) with the engine's W / A / P bindings, a plan of dispatches in one command buffer, timed submissions; `image modules DIR` writes the modules without Vulkan, and `image wgsl DIR` their WGSL (`tools/spirv_to_wgsl.kotoba`, ADR 0379; the unit then also holds that file) |

## Conventions

* **Exports.** A function named `cx-NAME-VERSION` is a C-callable entry: the compiler gives it a SysV thunk and lists
  it in the image's export table by symbol name and glibc symbol version (`seed/X86_64-LINUX-ABI`, "Route B2
  image"). The loader binds a library's import only to an export with the version the library requires; an
  export of the name at another version refuses by name.
* **int arguments.** A C caller passes `int` with undefined upper 32 bits: normalize with `(i32 x)` or `(u32 x)`.
* **Refusals, never fallbacks.** An import nothing implements binds to a stub that refuses by name when it is called
  (`b2: refused: unimplemented import NAME ...`, exit 127). A libc function that is asked for something it does not do
  (`fopen` for writing, a floating-point `printf`, a mutex that is already held) refuses by name too.
* **State.** The program's own 32 KiB (`kxrt-b-state`); `00-base.kotoba` has the map of which file owns which range.
* **One thread.** One context and one fuel word (ADR 0375 E3 adds threads): `pthread_create` refuses by name, and so do
  a lock taken twice (a recursive mutex counts) and a condition wait.
* **TLS** is static, x86_64 variant II: a 64 KiB area below the thread control block; on aarch64 PT_TLS refuses by name.

## Android (Awai OS)

On Android the system `libvulkan.so` needs the framework (libziparchive, libhidlbase, libbinder, ...), so route B2
does not load it. `dlopen("libvulkan.so.1")`, when no such file exists, loads the vendor HAL instead (`55-android.kotoba`):
`/vendor/lib64/hw/vulkan.NAME.so` for the DRM driver of `/dev/dri/renderD128` (amdgpu -> radeon, i915/xe -> intel,
virtio_gpu -> virtio; Android itself uses the property `ro.hardware.vulkan`, which this route does not read), or the only
`vulkan.*.so` there. It opens the HAL as Android's loader does (`HMI`, `open("vk0")`) and answers `dlsym` on the handle
with the device's `GetInstanceProcAddr` for the last instance created through it. A program written for the glibc route
(91, 92, 93, kusanagi's `kusanagi-run-vk`) runs unchanged. The HAL's closure comes from `/vendor/lib64` then
`/system/lib64` (`lib-dir-5`, `lib-dir-6`).

Measured on the 7735HS (Awai OS, Android 17, Radeon 680M, Mesa RADV `vulkan.radeon.so`), as the `shell` user: the closure is
6 objects (RADV, libdrm, libdrm_amdgpu, libz, libc++, libsync) with 134 stubs; `instance` finds `AMD Radeon 680M (RADV
REMBRANDT)`; `dispatch` writes the same 256 output bytes as gad's receipt (`docs/evidence/b2-slice3-radv-20261216/`).

## Checks

* `scripts/seed/check-b2-image.py`: the image format (any x86_64 Linux kernel; wired into the native CI job).
  `--target aarch64-linux` checks the same format on aarch64 (JUN-701; build on Linux or Mac arm64, run on any aarch64
  Linux kernel; wired into the native CI job's arm64 phase). The tests of `tests/` are per target where they hold
  machine code or system call numbers: `image_arch_*.kotoba`, and `image_abi_t.kotoba` (SysV) or
  `image_abi_a64_t.kotoba` (AAPCS64) after `image_abi_common.kotoba`.
* `scripts/seed/check-b2-libc.py`: the libc subset, from Kotoba, with the tests of `tests/` (any x86_64 Linux kernel;
  wired into the native CI job and the Awai CI job `b2-route`). The fixture's `bionic` variant is an object as Android
  builds it: `libc.so`/`libui.so` needed, `LIBC` versions, DT_ANDROID_RELA in all four APS2 group forms, DT_ANDROID_RELR
  with an address and a bitmap entry; the check loads it, faults on its guard address by name and calls its unreviewed
  import (a refusal with the bionic reason). The `relr` variant (DT_RELR) loads.
* `scripts/seed/check-b2-libvulkan.py`: the system `libvulkan.so.1` through the loader, against an independent
  oracle (the same calls through the system's own loader, drivers hidden). GPU hosts only: gad or the B70 (x86_64),
  Xavier (aarch64, `docs/evidence/b2-aarch64-libvulkan-20261031/`).
* `scripts/seed/check-b2-icd.py`: slice 2, an ICD's closure, its initializers, an instance and the physical devices
  against the same calls through the system loader (GPU hosts only: gad, RADV; `docs/evidence/b2-slice2-radv-20261216/`),
  and slice 3, one dispatch of KIR v2 `dot_rows` whose module and output bytes equal the provider route's receipt
  (`docs/evidence/b2-slice3-radv-20261216/`).
* `scripts/seed/check-b2-project.py`: a multi-module project through 95-flatten and 85-boot (`cpu` anywhere, `gpu` on gad:
  vkCreateInstance through the boot function only), with negative controls (`docs/evidence/b2-project-radv-20261216/`).
* `.awai/ci.json` job `b2-route` runs `check-b2-image.py all`, `check-b2-libc.py` and `check-b2-project.py cpu` on the
  Awai CI plane (gad).
* `scripts/seed/check-b2-libc.py` runs the x86_64 units only: its tests hold x86_64 machine code and system call
  numbers. aarch64 has the image checks and the libvulkan run.
