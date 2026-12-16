# Route B2, slice 3 on RADV (ADR 0375): one compute dispatch of a KIR v2 module through the Kotoba loader

Host: gad (x86_64, Ubuntu 24.04.2, kernel 7.0.0-38-generic, glibc 2.39 on disk but not loaded), GPU Radeon 8060S
(GFX1151), Mesa 25.2.8-0ubuntu0.24.04.2 (`mesa-vulkan-drivers`), Vulkan loader 1.3.275 (`libvulkan1`
1.3.275.0-1build1). Compiler: `bin/x86_64-linux/amu` of this branch (sha256 in `b2-icd.json`). Date: 2026-12-16.

## Reproduce

    python3 scripts/seed/check-b2-icd.py --compiler bin/x86_64-linux/amu --output OUT        # on gad

The check builds one `--format b2` image from tools/b2 (MANIFEST without 90, then 91 and 92) and the KIR v2 builder
modules without their ns lines, and runs its closure, init, instance and dispatch steps (receipt `b2-icd.json`).

## What ran

* closure, init, instance and the negative control as in slice 2 (`../b2-slice2-radv-20261216/NOTES.md`): 31 objects,
  5 TLS modules, `Radeon 8060S Graphics (RADV GFX1151)` equal to the system loader's answer (`instance.stdout`,
  `oracle.stdout`), and `pthread_create` refused without `MESA_SHADER_CACHE_DISABLE` (`with-cache.stderr`).
* **dispatch** (`dispatch.stdout`, `dispatch.stderr`): the image builds `kir2-dot-rows` (612 words) in its own process,
  creates a device on queue family 0, four storage buffers (Meta = 64, 1000; W 64 x 1000 and x 1000 f32 from the LCG
  of `check-gpu-kernel-spirv.py`, seeds 52 and 53; O 256 bytes), a compute pipeline, and runs one command buffer of
  `vkCmdDispatch(66, 1, 1)` with a shader-write to host-read barrier. The module's bytes (2448, SHA-256
  `8d932ea44df2eefb987a66d8ae8c3f4fdf85e94c61f72513e2eaba60e1a3102d`) and the output's bytes (SHA-256
  `e4aec1b6f583b88a24f97b63a3cf72124ea87187a1371e8dbb4ef8a4c478766e`) equal the provider route's receipt
  `docs/evidence/gpu-kernel-kir2-kdot-20261023/gad-radv.json` (`modules["kir2-dot-rows.spv"]`,
  `gpu.rows.dot_rows.outputSHA256`); max |error| against an f64 reference: 2.36e-6.

Also on this tree, same host and compiler (the loader and the arch files changed): `check-b2-image.py all` (8 runs,
`b2-image.json`), `check-b2-libc.py` (`b2-libc.json`: 396 string, 297 printf, 19 loader, 67 libc checks) and
`check-b2-libvulkan.py` (`b2-libvulkan.json`: 24 instance extensions equal the system loader's). The aarch64 unit
compiles (`--target aarch64-linux --format b2`).

## What this does not show

* A timing or throughput number: one dispatch, no benchmark.
* The engine's kernels (the decode set) or the GGUF fixtures of `check-gpu-kernel-exec.py`: one kernel on synthetic
  inputs.
* Threads (E3) and float arguments (E5): Mesa's shader cache stays disabled, and no float libm function is called.
* aarch64: `_setjmp` refuses by name there, as TLS does.

`SHA256SUMS` lists every file of this directory. Host paths in the JSON receipts were redacted with
`scripts/coverage/receipt_privacy.py` (`publication_bytes`) before publication.
