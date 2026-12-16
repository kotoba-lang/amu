# Engine-ABI SPIR-V kernels on route B2, gad RADV (2026-12-16)

kusanagi step `amu-spirv-engine-abi` (ADR 0375). The kusanagi engine's kernels in Vulkan form
(`tools/gpu_kernels_v2.kotoba`, `kir2-eng-*`) use the engine's buffer ABI: binding 0 W (weight bytes), 1 A (f32 arena),
2 P (16 u32 fields a..q). The P fields mean the same as in the engine's Metal kernels: mvq / mv2 / mv_bf16, embq, rms1,
swiglu, dnf, qkr, attd and argmax.

The image builds each kernel's SPIR-V in its own process with the KIR v2 builder. It dispatches the kernels with
`tools/b2/93-engine-dispatch.kotoba`, through the system libvulkan.so.1 that the Kotoba loader maps. The image has no
ld.so and no glibc.

RADV's shader compiler calls libm's `fmin` while compiling `qkr`. The route B2 exports take integer arguments only, so
`fmin`, `fmax`, `fminf` and `fmaxf` are now machine code on a page of their own (`math-code` in
`01-arch-x86_64.kotoba`, bound by `code-sym` in `50-elf.kotoba`). They follow C99's NaN rule.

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

- **Modules (15).** `image modules` writes them without Vulkan. Their bytes equal the checker's MODULES pins, and these
  are the modules the gpu run dispatched. The CI job b2-route runs this as `cpu` mode. spirv-val is not installed on
  gad, so this run reports `spirv_val: null`. The same 15 files, copied to a Mac, were then checked with
  `spirv-val --target-env vulkan1.1` (SPIRV-Tools v2026.3), and every one was accepted. The receipt is
  `spirv-val.txt`, whose sha256 column equals the MODULES pins.
- **Kernels (44 stages).** Synthetic tensors and inputs from a fixed seed.
  - mv, mv2 (two tokens via field h) and mv with flag e=2 (adds into y), in Q8_0, Q4_K, Q5_K, Q6_K and BF16.
  - emb of the four quantized dtypes, with the token given as field b and as the u32 word at field e.
  - rms1 and swiglu with two tokens.
  - argmax, including a tie (the first index wins) and the remap of an index >= i to index - i + j.
  - qkr with two tokens at positions 5 and 6: the q heads, the k cache rows and the v cache rows.
  - attd with two tokens that see 38 and 39 cached positions.
  - dnf: one Gated DeltaNet step of 32 value heads with random state. Checked: y, the 524288 state values written and
    the conv state written.
- **Model slice (19 stages).** Real tensors of Qwen3.5-4B-Q4_K_M:
  - token_embd emb (Q6_K) of token 9419;
  - blk.0 as the engine runs it at position 0: attn_norm rms1; attn_qkv (Q5_K), attn_gate (Q4_K), ssm_alpha and
    ssm_beta (Q8_0); dnf with the layer's conv, ssm_a, dt bias and norm weights and zero state; ssm_out (Q5_K) adding
    dnf's output into the residual; post_attention_norm rms1; ffn_gate and ffn_up (Q4_K); swiglu; ffn_down (Q6_K)
    adding into the residual;
  - output_norm rms1, the tied output matvec over all 248320 rows, and argmax (9419 -> 9419).

  Layers 1..31 are not run here. The whole model is kusanagi's s-vulkan check.

**Oracle.** An f64 reference in the checker: GGUF's dequantization of each dtype, then each kernel's arithmetic. It is
applied to the inputs the GPU read: the initial arena for kernels that write in place (qkr's q), and otherwise the
arena after the run.
- Rows checked: every row of a matvec with at most 130 rows; otherwise 128 rows from a fixed seed plus the first and
  last.
- Argmax is checked over all 248320 of the GPU's logits.
- The bounds are rel * |ref| + abs, per stage:

  | stage | rel | abs |
  |---|---|---|
  | matvec (1e-4 sum\|w x\| + 1e-6) | — | — |
  | emb | 1e-6 | 1e-7 |
  | rms1, swiglu | 2e-5 | 1e-6 |
  | qkr | 1e-4 | 1e-5 |
  | attd | 1e-4 | 1e-6 |
  | dnf y | 1e-3 | 1e-5 |
  | dnf state | 1e-4 | 1e-6 |
  | cache and conv-state copies | exact | exact |

- The largest ratio of an error to its bound over all 63 stages was 0.045.

The reference is the checker's own. It was not compared with kusanagi's Metal path, because gad has no Metal.

## Bench (bench.json, raw nanoseconds per run)

The image reads CLOCK_MONOTONIC around vkQueueSubmit .. vkQueueWaitIdle of one recorded command buffer. Run 0 is the
checked run and is not counted.

| plan | dispatches | runs | median | min | max |
|---|---|---|---|---|---|
| model slice | 18 | 20 | 3.920 ms | 3.859 ms | 5.622 ms |
| output matvec (Q6_K, 248320 x 2560, 521472000 weight bytes) | 1 | 20 | 2.936 ms | 2.913 ms | 4.176 ms |

At the median, the output matvec reads weights at 177.6 GB/s (weight bytes divided by the median time). These are times
on one host and one device, and they include submission and wait overhead. The kernels are a first Vulkan port with no
tuning: mv runs one 64-lane workgroup per row, and dnf one 128-lane workgroup per value head.

Files: `runs/*/plan.bin` (the dispatch records), `runs/*/stdout`, `b2-engine-modules-cpu.json` (the cpu mode on gad) and
SHA256SUMS.
