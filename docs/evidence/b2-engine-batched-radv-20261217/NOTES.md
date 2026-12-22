# Batched prompt kernels on route B2, gad RADV (2026-12-17)

kusanagi step `s-vulkan`, item "batched prompt passes". `tools/gpu_kernels_v2.kotoba` gains two engine-ABI kernels for
prompt passes of up to 16 tokens. Their ids are in `tools/b2/93-engine-dispatch.kotoba`:

- **mm (ids 21-24: Q8_0, Q4_K, Q5_K, Q6_K).** mv for up to 16 tokens in one dispatch. Field d is the token count.
  Token j's x and y sit at j times field h. Flag e = 2 adds into y, as for mv.
  - A workgroup of 256 threads covers 16 rows.
  - For each 256-column span, the 16 tokens' x values load into workgroup memory.
  - Each thread decodes its weight values once (`kd-decode`) and applies them to every token. mv instead reads the
    weights once per token.
  - The per-thread sums reduce through subgroup adds and a workgroup-memory pass.
- **dnfn (id 26).** dnf (one Gated DeltaNet step of 32 value heads) for field o tokens in one dispatch. Field n is
  the token stride.
  - Each thread keeps its 128-value row of the recurrent state in registers across the tokens.
  - The conv state is carried in registers too.
  - Both states are written once, after the last token.
  - The arithmetic order per token is dnf's.

`image modules` now writes 20 modules: the 15 from before plus 21-24 and 26.

Device: Radeon 8060S Graphics (RADV GFX1151) on gad. Environment: `VK_DRIVER_FILES=/usr/share/vulkan/icd.d/radeon_icd.json`
and `MESA_SHADER_CACHE_DISABLE=true`.

## Reproduction

```
python3 scripts/seed/check-b2-engine-kernels.py gpu --compiler bin/amu-linux-x86_64 \
  --model Qwen3.5-4B-Q4_K_M.gguf --model-sha256 00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4 \
  --output OUT --reps 20
```

## What was checked (b2-engine-kernels.json)

- **Modules (20).** Their bytes equal the checker's MODULES pins. spirv-val is not installed on gad, so the run
  reports `spirv_val: null`. The same 20 files were checked on a Mac with `spirv-val --target-env vulkan1.1`
  (SPIRV-Tools v2026.3), and every one was accepted. The receipt is `spirv-val.txt`.
- **Kernels (134 stages).** These are the 2026-12-16 record's stages plus the following:
  - **mm** in all four dtypes, against the f64 reference. Each dtype ran 67 rows of 512 for 16 tokens, and 5 tokens
    with e = 2 (adding into y). The worst ratio to the matvec bound was 0.000259.
  - **dnfn** with 3 tokens, against the f64 reference: y of each token, the 524288 state values and the conv state.
    The worst ratio to the bound was 0.046.
  - **dnfn bitwise:** y, the state and the conv state equal the same 3 tokens run through dnf, one dispatch per token,
    bit for bit (`dnfn/equals-dnf-token-by-token-bits`).
- **Model slice (19 stages).** This is unchanged and passes: token 9419 → 9419.

## Bench (bench.json, "batched")

These are one-dispatch plans on blk.0's tensors with a zero arena. Each plan was submitted 20 times and timed with
CLOCK_MONOTONIC around vkQueueSubmit .. vkQueueWaitIdle. The raw ns values are in `bench.json`.

| Plan | Dispatches | median µs | min µs | max µs |
| --- | ---: | ---: | ---: | ---: |
| mv, 1 token, ffn_gate (Q4_K 9216 × 2560) | 1 | 105.5 | 100.5 | 480.5 |
| mv, 16 tokens (grid y), ffn_gate | 1 | 1001.3 | 969.4 | 1876.5 |
| mm, 16 tokens, ffn_gate | 1 | 343.2 | 315.9 | 889.8 |
| mm, 16 tokens, ffn_down (Q6_K 2560 × 9216), adding | 1 | 211.7 | 205.1 | 977.2 |
| dnf, 16 tokens | 16 | 1254.6 | 1219.0 | 2156.4 |
| dnfn, 16 tokens | 1 | 203.4 | 114.8 | 1252.2 |
| attd, 16 tokens | 1 | 105.8 | 59.4 | 528.4 |

The whole-model effect is in kusanagi's records (`bench/results/2026-12-17-s-vulkan-batched` and `-pass1`).

`SHA256SUMS` covers every file here except itself.
