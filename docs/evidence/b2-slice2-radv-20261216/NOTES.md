# Route B2, slice 2 on RADV (ADR 0375): the ICD and its closure through the Kotoba loader

Host: gad (x86_64, Ubuntu 24.04.2, kernel 7.0.0-38-generic, glibc 2.39 on disk but not loaded), GPU Radeon 8060S
(GFX1151), Mesa 25.2.8-0ubuntu0.24.04.2 (`mesa-vulkan-drivers`), Vulkan loader 1.3.275 (`libvulkan1`
1.3.275.0-1build1). Compiler: `bin/x86_64-linux/amu` of this branch (sha256 in `b2-icd.json`). Date: 2026-12-16.

## What ran

`python3 scripts/seed/check-b2-icd.py --compiler bin/x86_64-linux/amu --output OUT` (receipt `b2-icd.json`):

* **closure**: the image maps `libvulkan_radeon.so` and its 30 dependencies from disk (31 objects, breadth-first over
  DT_NEEDED with libLLVM's `$ORIGIN/../lib` run path), equal to the closure the check computes from the files; the 5
  objects with PT_TLS (RADV, libLLVM, libelf, libstdc++, libgcc_s) get static TLS blocks (144 bytes);
  `closure.stdout` lists the 256 distinct imports that bind to a refusing stub (none of them is called on this path).
* **init**: every initializer of the 31 objects runs (`init.stdout`), including LLVM's static constructors and
  libstdc++'s locale set-up, on the Kotoba libc subset.
* **instance**: through the system `libvulkan.so.1` with `VK_DRIVER_FILES=/usr/share/vulkan/icd.d/radeon_icd.json`
  and `MESA_SHADER_CACHE_DISABLE=true`: `vkCreateInstance` 0, `vkEnumeratePhysicalDevices` 0 with one device,
  `vkGetPhysicalDeviceProperties`: `Radeon 8060S Graphics (RADV GFX1151)`, integrated GPU, vendor 0x1002, device
  0x1586, API 1.4.318, driver 0x6402008, pipeline-cache UUID 81083e57af5de00212308be7d6da98cf, all equal to the same
  calls through the system ld.so and glibc (`oracle.stdout`, Python ctypes, a comparison only). `/proc/self/maps` of
  the image: 0 lines of `libc.so.6`, 0 of `ld-linux-x86-64.so.2`, 5 of `libvulkan_radeon.so`, 3 of `libLLVM`.
  `vkDestroyInstance` returns.
* **negative control**: without `MESA_SHADER_CACHE_DISABLE` the shader disk cache starts a thread and the image stops
  with exit 127, `b2: refused: pthread_create: a second thread needs a context of its own (ADR 0375 E3)`
  (`with-cache.stderr`).

Also on this tree, same host and compiler: `check-b2-libvulkan.py` (slice 1; `b2-libvulkan.json`: under the default
environment all 8 installed Mesa ICD manifests now load through the Kotoba loader, the manifests found and the
libraries that fail (none) equal the system loader's log, and the 24 instance extensions equal the system loader's
answer; with the drivers hidden the 4 loader extensions, as before), `check-b2-libc.py` (`b2-libc.json`: 396 string,
297 printf, 19 loader, 67 libc checks, the tls and irelative fixtures now load) and `check-b2-image.py all` (8 runs).
The last two also passed inside `awai-ci-node24:20261216` with `--network none` (the new `.awai/ci.json` job b2-route).

## What this does not show

* A logical device, a compute pipeline or a dispatch (slice 3), nor threads (E3): Mesa's shader cache is disabled for
  this run because it would start a thread.
* Floating-point arguments (E5): the float libm functions the closure imports (`cosf`, `exp2f`, `fmaf`, ...) bind to
  stubs that refuse by name; none is called on this path.
* aarch64: the loader's TLS refuses by name there, and `80-libc-icd-aarch64.kotoba` is empty; the aarch64 unit compiles,
  and the Xavier receipt of slice 1 was not re-run.

`SHA256SUMS` lists every file of this directory.

Host paths in the JSON receipts were redacted with `scripts/coverage/receipt_privacy.py`
(`publication_bytes`) before publication; SHA256SUMS covers the redacted files.
