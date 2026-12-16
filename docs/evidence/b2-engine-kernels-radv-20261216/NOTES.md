# Engine-ABI SPIR-V kernels on route B2, gad RADV (2026-12-16)

kusanagi step `amu-spirv-engine-abi` (ADR 0375). The kusanagi engine's kernels in Vulkan form
(`tools/gpu_kernels_v2.kotoba`, `kir2-eng-*`) use the engine's buffer ABI: binding 0 W (weight bytes), 1 A (f32 arena),
2 P (16 u32 fields a..q). The P fields mean the same as in the engine's Metal kernels mvq / mv2 / mv_bf16, rms1, swiglu,
embq and argmax. The image builds each kernel's SPIR-V in its own process with the KIR v2 builder and dispatches it with
`tools/b2/93-engine-dispatch.kotoba`. That goes through the system libvulkan.so.1, which the Kotoba loader maps, with no
ld.so and no glibc in the image.

Device: Radeon 8060S Graphics (RADV GFX1151) on gad. Environment: `VK_DRIVER_FILES=/usr/share/vulkan/icd.d/radeon_icd.json`
and `MESA_SHADER_CACHE_DISABLE=true`.

## Reproduction

```
python3 scripts/seed/check-b2-engine-kernels.py cpu --compiler bin/amu-linux-x86_64 --output OUT-CPU
python3 scripts/seed/check-b2-engine-kernels.py gpu --compiler bin/amu-linux-x86_64 \
  --model Qwen3.5-4B-Q4_K_M.gguf --model-sha256 00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4 \
  --output OUT --reps 20
```

The model is read in place and is not modified. W holds the GGUF's tensor data from its data offset through
`blk.0.ssm_out.weight` (595229440 bytes), so P.a is each tensor's own offset.

## What was checked (b2-engine-kernels.json)

- **Modules.** `image modules` writes 12 modules without Vulkan. Each one's bytes equal the checker's MODULES pins, and
  these are the modules the gpu run dispatched. The CI job b2-route runs this as `cpu` mode. spirv-val is not installed
  on gad, so this run reports `spirv_val: null`.
- **Kernels (33 stages).** Synthetic tensors from a fixed seed, in five dtypes: Q8_0, Q4_K, Q5_K, Q6_K and BF16.
  - For each dtype: mv (67 rows of 512), mv2 (two tokens via field h), and mv with flag e=2 (adds into y).
  - For each quantized dtype: emb, with the token given as field b and as the u32 word at field e.
  - rms1 with n=1000 and two tokens, swiglu with 3000 values and two tokens, and argmax. The argmax case includes a tie
    (the first index wins) and the remap of an index >= i to index - i + j.
- **Model slice (16 stages).** Real tensors of Qwen3.5-4B-Q4_K_M, with the model's shapes:
  - token_embd emb (Q6_K) of token 9419;
  - attn_norm rms1;
  - attn_qkv (Q5_K), attn_gate (Q4_K), and ssm_alpha and ssm_beta (Q8_0);
  - ssm_out (Q5_K, adding into a copy of the embedding);
  - post_attention_norm rms1;
  - ffn_gate and ffn_up (Q4_K), then swiglu;
  - ffn_down (Q6_K, adding into another copy);
  - output_norm rms1;
  - the tied output matvec over all 248320 rows, then argmax (9419 -> 9419).

  This is the engine's kernels run on the model's tensors. It is not the model's forward pass: the DeltaNet mixer is not
  run, and ssm_out's input is the first 4096 values of attn_qkv's output.

**Oracle.** An f64 reference in the checker: GGUF's dequantization of each dtype, then the kernel's arithmetic. It is
applied to the same inputs the GPU read, so every stage is checked against the GPU's own input to it.
- Rows checked: every row of a stage with at most 130 rows; otherwise 128 rows from a fixed seed plus the first and last.
- Argmax is checked over all 248320 of the GPU's logits.
- Bounds:
  - matvec: |gpu - ref| <= 1e-4 sum|w x| + 1e-6;
  - emb: 1e-6 |ref| + 1e-7;
  - rms1 and swiglu: 2e-5 |ref| + 1e-6.
- The largest ratio of an error to its bound over all 49 stages was 0.011.

The reference is the checker's own. It was not compared with kusanagi's Metal path, because gad has no Metal.

## Bench (bench.json, raw nanoseconds per run)

The image reads CLOCK_MONOTONIC around vkQueueSubmit .. vkQueueWaitIdle of one recorded command buffer. Run 0 is the
checked run and is not counted.

| plan | dispatches | runs | median | min | max |
|---|---|---|---|---|---|
| model slice | 17 | 20 | 4.046 ms | 3.731 ms | 5.274 ms |
| output matvec (Q6_K, 248320 x 2560, 521472000 weight bytes) | 1 | 20 | 2.771 ms | 2.718 ms | 3.377 ms |

At the median, the output matvec reads weights at 188.2 GB/s (weight bytes divided by the median time). These are times
on one host and one device, and they include submission and wait overhead. The kernels are a first Vulkan port: one
workgroup of 64 lanes per row, with no tuning.

Files: `runs/*/plan.bin` (the dispatch records), `runs/*/stdout`, `b2-engine-modules-cpu.json` (the cpu mode on gad) and
SHA256SUMS.
