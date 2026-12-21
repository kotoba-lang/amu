# Amu development builds on Apple M4 · 2026-12-21

With 1,024 helpers in a call chain, a clean `compile-dev` took **59.26 ms**
at the median. Apple Clang took 71.11 ms and rustc took 151.66 ms.
All three produced native programs that printed 49663. This comparison
covers small single-file arithmetic programs on one Mac. The compilers
use different optimization policies, libraries and packaging. It says
nothing about execution speed, release builds or general C and Rust projects.

The [ordinary `compile` measurement](https://github.com/kotoba-lang/kotoba-lang/tree/83b3037af6273d2fae914308e43d9064db1d2726/docs/benchmarks/native-build-20261221)
was 11,545.4 ms at this size. Its optimizer and default command are unchanged.
The [development command](../../native-public-entry.md#compile-a-single-file-while-editing-on-apple-silicon)
uses the same native core in process, with open calls and a shorter pass list.
The executable and its runtime tradeoffs can differ.

## Fresh processes

Each cell shows **median / p95 in ms** for 24 trials. Timing starts before
launching the compiler and ends when it exits with a new executable, including
signing where applicable. Execution and result checks follow outside the timer.
All **1,080** measured builds in this table passed. No session cache was used.

| Helpers | Source | Amu compile-dev | Apple Clang 17 | rustc 1.95 |
| --- | --- | ---: | ---: | ---: |
| chain-1 | clean | 33.19 / 47.84 | 51.38 / 63.29 | 67.36 / 82.49 |
| chain-1 | repeat | 39.30 / 49.46 | 48.19 / 61.22 | 58.76 / 79.13 |
| chain-1 | edit | 39.53 / 49.79 | 46.01 / 61.18 | 52.93 / 81.39 |
| chain-128 | clean | 35.41 / 55.45 | 52.67 / 68.48 | 78.86 / 95.02 |
| chain-128 | repeat | 39.36 / 52.91 | 48.60 / 69.32 | 66.29 / 93.64 |
| chain-128 | edit | 41.20 / 54.86 | 46.16 / 60.52 | 65.45 / 95.41 |
| chain-1024 | clean | 59.26 / 82.06 | 71.11 / 94.27 | 151.66 / 179.65 |
| chain-1024 | repeat | 54.56 / 79.44 | 65.47 / 94.64 | 158.45 / 183.59 |
| chain-1024 | edit | 50.91 / 81.42 | 64.55 / 94.50 | 159.60 / 174.48 |
| independent-1024 | clean | 63.03 / 83.60 | 68.10 / 88.69 | 178.27 / 207.98 |
| independent-1024 | repeat | 55.89 / 86.01 | 65.24 / 96.34 | 189.48 / 208.41 |
| independent-1024 | edit | 54.71 / 85.44 | 65.17 / 93.23 | 187.54 / 207.14 |
| chain-4096 | clean | 142.70 / 161.22 | 156.62 / 173.59 | 463.73 / 480.77 |
| chain-4096 | repeat | 141.13 / 160.06 | 156.43 / 169.43 | 468.48 / 484.42 |
| chain-4096 | edit | 141.30 / 156.41 | 154.46 / 169.59 | 467.65 / 478.62 |

- Clean starts in a fresh directory. OS and toolchain caches are warm.
  Repeat removes the previous executable and rebuilds the same source.
  Edit also changes the first helper's constant from 3 to 4. Every row uses
  a new compiler process. No Cargo, make, object cache or incremental flag.
- In a chain each helper takes its predecessor's output, multiplies by 3,
  adds `3 + (index % 251)` and masks to 16 bits. The starting input is 13.
  The independent case calls all helpers on 13 and sums the results in a
  balanced expression. Every program prints one number.
- Six compiler orders occur four times each. The median averages the middle
  two observations. The p95 is the 23rd ordered observation. [Raw trials](raw/)
  include inputs and executable hashes, byte counts, tool versions, observer
  hashes, elapsed nanoseconds, output and CPU samples. The endpoint CPU busy
  threshold was 10% over 1.1 s before and after each group. This samples
  endpoints only. The first 1-helper group exceeded the threshold. A separate
  test overlapped the original 128-helper group. Both original groups are
  retained as `excluded-*` and were rerun in isolation.

## Reusing functions across three snapshots

On the 1,024-helper chain, three individual invocations took **155.06 ms**
at the median per sequence. One `compile-dev` invocation with two `--next`
arguments took **119.17 ms** for the same three outputs, **23.1% less**
(p95 170.13 and 145.06 ms respectively). The saving combines process startup
and reuse. This experiment does not isolate the cost of code generation.

| Snapshot | Generated | Reused | Output |
| --- | ---: | ---: | ---: |
| First | 1,025 | 0 | 49663 |
| Unchanged | 0 | 1,025 | 49663 |
| First helper edited | 1 | 1,024 | 23722 |

The [24 paired sequences](raw/session.json) alternate which route runs first.
Each of the 72 session images matched the fresh development image byte for
byte. All 144 programs ran. Each snapshot is checked, lowered, linked and
signed anew. This cache is private to the invocation. It handles a restricted
scalar subset, with direct calls and no literal pool. See the
[admission rules](../../native-incremental-build.md#development-snapshots-on-apple-silicon).

## Where ordinary compilation spends time

[Two diagnostic repetitions](raw/default-stages.json) used the pinned
bootstrap on the same host. At 1,024 helpers the second ordinary invocation
took 11,381 ms. Calling the low-level compile separately took 11,045 ms.
Checking alone took 26 ms, extraction 20 ms, packaging 24 ms and signing
9 ms. The staged and ordinary images matched in all six cases. The standalone
check is a separate observation, not a phase to add to compile.

In a diagnostic unity build we traced the output of the adopted checker,
lowerer, AArch64 generator, postpasses, layout and container writer. The
same 13,317 SIR instructions produced the following counts before layout.
Counters in the logs include the null slot.

| Diagnostic configuration | Code words | Time through container writer |
| --- | ---: | ---: |
| [Normal T2](raw/t2.txt) | 622,031 | ~11.6 s |
| [T2 with call expansion disabled](raw/no-inline.txt) | 49,092 | 288–305 ms |
| [T2 disabled](raw/t2.txt) | 24,562 | ~378 ms |

The second probe changed only `t2-xtry-max` from 65,536 to 0 relative
to the instrumented normal run. The third short-circuited `t2-end`.
In [t2-xcall](../../../seed/41-a64gen.kotoba) nested expansion is attempted
again in successive callers. This makes expanding the chain expensive.
With T2 disabled, the group of passes starting at `cf-run` also became
visible. Pipe delivery can combine adjacent timing markers, so the trace
cannot attribute that whole interval to one pass. These probes explain
the bottleneck. They do not qualify a change to the default optimizer.

## Reproduction

Use Apple Silicon macOS, the [tested CLI revision](https://github.com/kotoba-lang/amu/commit/72a4ec474285628d404775fddb6c57d0d98b073a)
or identical binary, Apple Clang 17, rustc 1.95.0 and Node 26 for the external
stopwatch. No observer enters the compiler, package or program. The recorded
host ran macOS 26.7.3, SDK 26.2. The CLI SHA-256 was
`c66e53c7e20db535c9d279ff4d5d9da0cb4832ed8b3cc3136beecfd463a769a8`.

From a new temporary directory set `AMU` to the absolute Amu checkout and
`RUSTC` to the real compiler path (for rustup, use `rustup which rustc`).
Copy the [original stopwatch](https://github.com/kotoba-lang/kotoba-lang/blob/83b3037af6273d2fae914308e43d9064db1d2726/docs/benchmarks/native-build-20261221/measure.mts)
as `measure.mts`. Its SHA-256 is `bcabd43953f9fcba7b84450af5b9ca29e012eb7bc4bdfdb655decbaee1110ae7`.
Apply each profile diff to that same original. The session observer reads
the generated chain inputs and expects the checkout under `amu`.
The final newline reproduces the recorded observer hash.

```console
B="$AMU/docs/benchmarks/native-dev-20261221"
(cd "$B" && shasum -a 256 -c SHA256SUMS)
ln -s "$AMU" amu
patch -s -o measure-d3.mts measure.mts "$B/measure-d3.diff"
patch -s -o fan.mts measure.mts "$B/fan.diff"
patch -s -o large.mts measure.mts "$B/large.diff"
cat "$B/session.mts" > batch.mts
printf '\n' >> batch.mts
node measure-d3.mts amu "$RUSTC" bench-d3
node fan.mts amu "$RUSTC" fan-d3
node large.mts amu "$RUSTC" large-d3
node batch.mts session
```

For a new group use a fresh output directory. A single size can be
selected with `--only=128` or `--only=1`. Inspect `quiet` before comparing
any group. The raw metadata names the baseline revision plus the development
profile. The embedded compiler and observer hashes identify the measured files.
