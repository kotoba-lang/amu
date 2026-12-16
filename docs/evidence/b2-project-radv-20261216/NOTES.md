# Route B2 for a multi-module program (ADR 0375; kusanagi amu-vulkan-profile)

Host: gad (x86_64, Ubuntu 24.04.2, kernel 7.0.0-38-generic), GPU Radeon 8060S (GFX1151), Mesa 25.2.8, Vulkan loader
1.3.275. Compiler: `bin/x86_64-linux/amu` of this branch (sha256 in `b2-project.json`). Date: 2026-12-16.

## Reproduce

    python3 scripts/seed/check-b2-project.py gpu --compiler bin/x86_64-linux/amu --output OUT     # gad
    python3 scripts/seed/check-b2-project.py cpu --compiler bin/amu-linux-x86_64 --output OUT     # any x86_64 Linux (CI)

## What ran

* `tools/b2/95-flatten.kotoba`, built as a B2 image, flattens `tools/b2/tests/project` (3 modules; `flatten.stdout`):
  prefixed top-level names (`b2t-base--helper` and `b2t-vk--helper` stay apart; `peek` as a local in `say-num` is
  renamed with the top-level `peek`), alias/name references to the prefixed names, ADR 0405's wire 42 to
  `(b2-boot-fn)` (`tools/b2/85-boot.kotoba`), and the B2 files first. The unit compiles with `--format b2`.
* **cpu** (`cpu.stdout`): through the boot function only, `malloc` and `write` come from `dlsym(-2, ...)` (macOS's
  RTLD_DEFAULT, as the engine passes it), which now finds the image's own exports before the loaded objects.
* **gpu** (`gpu.stdout`): through the boot function only, `dlopen("libvulkan.so.1")`, `vkCreateInstance` 0,
  `vkEnumeratePhysicalDevices` 0, device `Radeon 8060S Graphics (RADV GFX1151)`, equal to the same calls through the
  system loader (Python ctypes, a comparison only); the image's own `/proc/self/maps`: 0 lines of `libc.so.6`, 0 of
  `ld-linux`, 10 of libvulkan.
* **negative controls** (in `b2-project.json`), each refused by name with exit 127: a require cycle, a missing module,
  alias/name of a name the module does not define, `:refer`, an ns name that is not the file's.
* Also on this tree (the loader's dlsym and the MANIFEST changed): `check-b2-image.py all` (8 runs), `check-b2-libc.py`,
  `check-b2-libvulkan.py` and `check-b2-icd.py` (slice 3's dispatch, output `e4aec1b6...`) pass; `check-b2-project.py
  cpu` also passes inside the CI image with `--network none`.
* kusanagi's engine (`engine/serve.kotoba` with `engine/src`, 18 modules) flattens and compiles with `--format b2`
  (841080 code bytes); it does not run yet: it asks dlsym for macOS symbols (`_NSGetArgc`, Metal, CFNetwork), which is
  kusanagi's s-vulkan.

## What this does not show

The engine running on Linux; anything about speed. `SHA256SUMS` lists every file here. Host paths in the JSON
receipts were redacted with `scripts/coverage/receipt_privacy.py` before publication.
