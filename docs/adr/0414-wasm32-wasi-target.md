# ADR-0414 -- `--target wasm32-wasi`: the wasm32 runtime over wasi_snapshot_preview1

- Status: **implemented** (seed/81 `xw-command`, `xw-special`, `xw-build`, `xw-sections`; seed/82 `xw-rt-head`;
  seed/78 dispatch; `scripts/seed/wasm32-wasi.test.mts`).
- Date: 2026-12-16
- Requested by: kotoba-lang/kusanagi step `amu-wasm-wasi` (fact `f-amu-wasm-host`): the CPU inference engine's
  WASI build (`s-wasm-wasi`) needs an Amu wasm32 module that a WASI runtime alone can run: argv, files read by byte
  range, stdout, and a platform boot function like route B2's (ADR 0375).

## Context

seed/81 had two wasm32 routes. `--target wasm32` (standalone) has no imports and no runtime. `--target
wasm32-browser` links the seed/82 runtime, which reaches the outside only through five `kotoba:host` imports
(write, cap, now, exit, input). A browser page provides those imports. No WASI runtime (wasmtime, WAMR, Node's
`node:wasi`) does, so no Amu program could run outside a page.

## Decision

`compile SRC --target wasm32-wasi --output NEW` emits the wasm32-browser module with three changes.

1. **Imports.** The module imports 10 functions from `wasi_snapshot_preview1` in place of the five `kotoba:host`
   imports:

   | Index | Import |
   | --- | --- |
   | 0 | `fd_write` |
   | 1 | `fd_read` |
   | 2 | `fd_pread` |
   | 3 | `path_open` |
   | 4 | `fd_close` |
   | 5 | `args_sizes_get` |
   | 6 | `args_get` |
   | 7 | `clock_time_get` |
   | 8 | `proc_exit` |
   | 9 | `fd_filestat_get` |

   seed/82's `xw-rt-head` (its wasi text) declares them as stubs named `kxrt-wasi-FIELD` (for example `kxrt-wasi-fd_write`), and
   seed/81 recognizes the stubs by name. Their
   types are 17 + k, with WASI's own i32 and i64 parameters. At each call seed/81 wraps the i32 parameters
   (`i32.wrap_i64`) and sign-extends the i32 errno (`i64.extend_i32_s`). `proc_exit` has no result, so its call
   pushes 0.

2. **kotoba:host in Kotoba.** `kxrt-host-write/cap/now/exit/input` become ordinary runtime functions over those
   imports, so the shared runtime text (seed/77 sections, `xw-rt-caps`, `xw-rt-start`) is unchanged.
   - `write` calls `fd_write` until every byte is out.
   - `exit` is `proc_exit`.
   - `now` is the monotonic clock in nanoseconds.
   - `cap` answers -1, because there is no consent broker.
   - `input` grants wires 35, 37, 38 and 39 only.
     - Kind 0 is command-line argument i + 1. WASI's argument 0 is the program, as in a native argv.
     - Kind 1 opens the named file read-only under the first preopened directory (fd 3) and reads it whole with
       `fd_pread`.

   Scratch words live below the context (addresses 1024..1111). The vector capacities rise to 32M items, enough for
   an inference engine's weight arena. All other capacities match wasm32-browser.

3. **Entry and the guest platform API.**
   - The module exports `memory` and `_start`. `_start` calls `kxrt-start(0)` (no fuel limit), which ends the run
     with `proc_exit`.
   - A guest may call the runtime's `kxrt-w-` functions, and no other runtime function. seed/81 sets mode 5 so
     that xs-check admits such calls, and a loop in `xw-build` refuses every other runtime callee with E7101, as
     seed/98's `xb-check-api` does for `kxrt-b-`. The API:
     - `kxrt-w-load64` / `store64` / `load8` / `store8`: raw memory.
     - `kxrt-w-state`: a zeroed 32 KiB state page.
     - `kxrt-w-alloc n`: fresh zeroed memory, 64 KiB aligned.
     - `kxrt-w-argc` / `kxrt-w-argv`: a native-style argv of 8-byte pointers.
     - `kxrt-w-open p n`: a read-only open of the n path bytes at p under fd 3; the fd, or -errno.
     - `kxrt-w-pread fd a n off` and `kxrt-w-read fd a n`: one call's byte count, or -errno.
     - `kxrt-w-size fd`: the file's length.
     - `kxrt-w-close fd`.
     - `kxrt-w-write fd a n`: writes after flushing the runtime's own output.
     - `kxrt-w-now-ns`: the monotonic clock.
     - `kxrt-w-exit code`.

     A program's platform module implements route B2's boot function over this API.

M cell 204 holds the WASI flag. It is free in this phase, and `xs-clear` zeroes it. Locked projects are refused
with E7107, as on wasm32-browser.

## The compiler's function table

Several builds count the full compiler's functions and its runtime's in one table (`MM-FN-CAP` 8192, E101
region 6). The tightest is the source-vectors check on aarch64-linux: the full compiler with 8 test functions,
built static for aarch64-linux, had one free entry before this change (x86_64-linux had 12 to 15). A first
version of this route added 21 functions and overflowed. This version adds none: the WASI signatures are a vector
literal (`arity * 1024 + i32 mask`), the field names a `case` at their two uses, the stubs are named after their
fields, the WASI flag is read from M cell 204 where it is used, the type, import and `_start` emitters are loops
inside `xw-sections`, the API check is a loop inside `xw-build`, and the WASI runtime text is a branch of
`xw-rt-head`. The next growth of the full compiler needs a larger `MM-FN-CAP`.

## Also fixed

`xw-call` pushed a call's arguments before choosing how to lower it. The code buffer is written in place, so the
inline `memory.grow` / `memory.size` lowering left those values on the stack. A following unconditional branch hid
this from validation. The arguments are now pushed only on the branches that pass them, so each module drops those
dead pushes (70 bytes for the entry probe).

## Verification

`scripts/seed/wasm32-wasi.test.mts` (Amu's Awai CI, job `wasm32`, step `wasm32-wasi`) compiles four probes and runs
them with one preopened directory:
- **entry:** argument 0 names a file. Its bytes reach stdout, and main returns its length.
- **plat:** the `kxrt-w-` API. It reads 6 bytes at offset 7 of a 20-byte file, writes them, and sees argc 3, the
  clock and a refused open.
- **escape:** `../in.txt` is outside the preopen. It traps with exit 120 and the native report.
- **trap:** a guest trap gives the native `KEXE_TRAP` line and exit 120.

The test also checks:
- Each module imports exactly the 10 WASI functions and exports `memory` and `_start`.
- A guest call of `kxrt-wx-open` or of a `kxrt-wasi-` stub is refused with E7101.

Hosts: wasmtime on aarch64-macos, and `node:wasi` (a test host only) on x86_64-linux in the Awai CI image. The
existing `scripts/seed/wasm32-float.test.mts` (55 cases, including the wasm32-browser build) passes with the new
compiler.

## Not decided here

- A wasm32 project linker (E7107). Since KOTOBA-1089 the public form (`--format public`, `amu compile ENTRY
  --target wasm32-wasi`) links programs of several files; the form above and `wasm32-browser` still refuse them.
- WASI preview 2 / the component model.
- Writable files.
- Sockets.
