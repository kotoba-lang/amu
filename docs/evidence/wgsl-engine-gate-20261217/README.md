# The engine kernels' WGSL in headless Chrome, against their SPIR-V on Vulkan (2026-12-17, ADR 0379 step 1)

`tools/spirv_to_wgsl.kotoba` translates the SPIR-V of every engine kernel id (kusanagi's kernel ABI: binding 0 W,
1 A, 2 P) to WGSL, inside the B2 image that builds the SPIR-V (`tools/b2/93-engine-dispatch.kotoba`, `image wgsl
DIR`). The gate (`scripts/seed/wgsl-engine-gate.mts`) runs each WGSL kernel in headless Chrome's WebGPU and the same
kernel's SPIR-V through Vulkan, with the same W, A and P fields, on the same GPU. It then compares the arenas.

**Result:** all 20 cases leave an arena that is bit-identical to the SPIR-V's, and every module compiles with no
messages. The cases cover the 15 kernel ids: mv for Q8_0, Q4_K, Q5_K, Q6_K and BF16 (0–3, 18; with and without
adding into y), emb (4–7), rms1, swiglu, dnf, qkr, attd and argmax (8–13).

## Setup

- **Host:** gad, bare metal, AMD Ryzen AI MAX+ 395, Radeon 8060S (RADV GFX1151), Ubuntu 24.04.2, kernel
  7.0.0-38-generic, Mesa 25.2.8 (Vulkan 1.4.318). The run was in a network namespace with only loopback
  (`unshare -n`).
- **Browser:** Chrome for Testing 159.0.8154.107, `chrome-headless-shell-linux64.zip` from
  `storage.googleapis.com/chrome-for-testing-public`.
  - Zip sha256 `1d9dc38e80e56bf5e2924cb884b0a28323657c10def0a600649c95b48a245fad`.
  - Binary sha256 `48c2a2119e527ef14e1d084676edf2be23aa61ad00e84fac4010b70a4d51176a`.
  - Flags: `--headless --no-sandbox --remote-debugging-pipe --enable-unsafe-webgpu --enable-features=Vulkan
    --use-angle=vulkan --use-vulkan=native --ignore-gpu-blocklist`.
  - The WebGPU adapter is `amd` / `rdna-3`. The page is a local file, and the harness drives it over the DevTools
    protocol on a pipe, with no port.
- **Compiler:** `bin/amu-linux-x86_64` sha256 `7d8d7f97c73232b83bcb9f0fef569cc3a4c7c078047ed4a404e399d78bcbf87b`.
  The B2 engine image is sha256 `71eb3b9b773d724b77ad35e988f088f5fcc288964528d0074ae6a77cafaa35ec` (`gate.json`
  `image`).
- **The WGSL:** the sha256 of each `eng-K.wgsl` is in `gate.json` (`wgsl`) and pinned in
  `scripts/seed/wgsl-engine.test.mts`. The Mac-native build of the same translator
  (`seed/bootstrap/aarch64-macos/amu-full-root.macho`) writes the same bytes for ids 0–13.

## Reproduce

```
node --no-warnings --test scripts/seed/wgsl-engine.test.mts                    # x86_64-linux: build, translate, pins
AMU_WGSL_CHROME=/path/to/chrome-headless-shell unshare -n node --no-warnings --test scripts/seed/wgsl-engine.test.mts
```

The second form also builds the image and runs the gate. To run the gate alone on an image you built:
`node scripts/seed/wgsl-engine-gate.mts --image b2-engine.elf --chrome CHROME --out DIR`.

## The cases

One seeded generator (in the harness, sent to the page as text) builds the inputs:
- **W:** 16 MiB. It holds quantized blocks of Q8_0, Q4_K, Q5_K and Q6_K (random bytes, with every f16 scale set to
  a value near 2^-7), BF16 values and F32 values in [-1, 1).
- **A:** 16 regions of 1M f32 in [-1, 1).

Each case is one dispatch of one kernel id with its P fields (`gate.json` `rows[].p`, the fields a..q) and grid.
Its arena is compared region by region (SHA-256), and a differing region value by value (ULP). No region differed.

| Case | Kernel id | Grid | Regions written | Arena = SPIR-V |
| --- | --- | --- | --- | --- |
| mv-0, mv-0-add | 0 (Q8_0) | 64, 1, 1 | 2 | yes, yes |
| mv-1, mv-1-add | 1 (Q4_K) | 64, 1, 1 | 2 | yes, yes |
| mv-2, mv-2-add | 2 (Q5_K) | 64, 1, 1 | 2 | yes, yes |
| mv-3, mv-3-add | 3 (Q6_K) | 64, 1, 1 | 2 | yes, yes |
| mv-18, mv-18-add | 18 (BF16) | 64, 1, 1 | 2 | yes, yes |
| emb-4 .. emb-7 | 4–7 | 4, 1, 1 | 2 | yes |
| rms1 | 8 | 1, 1, 1 | 2 | yes |
| swiglu | 9 | 16, 1, 1 | 2 | yes |
| dnf | 10 | 32, 1, 1 | 2, 6, 8 | yes |
| qkr | 11 | 20, 1, 1 | 1, 2, 4 | yes |
| attd | 12 | 16, 1, 1 | 2 | yes |
| argmax | 13 | 1, 1, 1 | 2, 3 | yes |

`vulkanMs` and `webgpuMs` in `gate.json` are wall times around one run, including process start and buffer copies.
They are not kernel timings and not a benchmark.

## What this does not show

- The inputs are synthetic. The kernels on the model's tensors, run in a browser decode, are kusanagi's step
  `s-wasm-browser`.
- One GPU and one browser build. Other WebGPU back ends (Metal, D3D12) were not run.
- The translator covers the subset these kernels use (ADR 0379). The other kernels of `tools/gpu_kernels_v2.kotoba`
  (the h2, subgroup and Float16 kernels) are not checked here.

## Files

- `gate.json`: the adapter, the Vulkan device, the Chrome version, the image, WGSL, W and A sha256s, and per case
  its P fields, grid, the regions it wrote, the compile messages and the comparison.
- `SHA256SUMS` covers every file here except itself.
