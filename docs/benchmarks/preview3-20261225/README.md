# `v0.1.0-preview.3` Verification & Benchmark Report (`08a5bc56f`)

- Commit: `08a5bc56f08281e2f69e27dc20672d7b7ae5469f` (`kotoba-preview-3`, `amu#2034`)
- macOS binary: `amu v0.1.0-preview.3 aarch64-macos 2a5b9157577c` (`Apple M4 host`, Apple M4, macOS 26.7.2)
- Linux binary: `amu v0.1.0-preview.3 x86_64-linux 2a5b9157577c` (x86_64 Linux host, Linux 7.0.0 x86_64, `nice -n 19` for depth)
- Nothing was published, tagged, drafted, or pushed.

## Dry-run Archives (kept on disk for your testing)

- Directory: `<dry-run-dir>`
- macOS archive: `<dry-run-dir>/amu-v0.1.0-preview.3-aarch64-macos.tar.gz` (`2,205,752` B, sha256 `481620f76037da43c74e84e0df9935850655cc914fd205676dffa514c7572d4d`)
- Linux archive: `<dry-run-dir>/amu-v0.1.0-preview.3-x86_64-linux.tar.gz` (`1,823,070` B, sha256 `30bc3feb539d67f02752168aa3856bd156cdefe56272cc308106922266874c30`)
- `provenance.json`: `<dry-run-dir>/provenance.json` (`5,478` B, sha256 `c66132a903fb0d28ea2beb3b89ea82e54c9a0025b98b531f426d27683ebfb55f`)
- `SHA256SUMS`: `<dry-run-dir>/SHA256SUMS` (identical across two independent builds; all 4 binaries `cmp`-matched `08a5bc56f`)

## 1. macOS Compile & Check Cache (`Apple M4 host`, Apple M4, 24 trials)

- Default cache path: `~/Library/Caches/amu` (contains `user-v1/`; `<CACHE-DIR>` = `amu`).
- `~/Library/Caches` pre-created (`0700`) inside a `0700` test HOME under `<home>` (outside sticky `/private/tmp`).
- `leaf_edit` clones the warm baseline `A` cache snapshot before each trial so every trial is a true leaf miss (`tc=1 reused=3` for `refactor-suite`).

| Project | Mode | Scenario | Median (ms) | Q1 (ms) | Q3 (ms) | Min (ms) | Max (ms) | First `--cache-stats` |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `refactor_suite` | `compile` | `no_cache` | 117.73 | 117.43 | 118.69 | 112.86 | 119.55 | `` |
| `refactor_suite` | `compile` | `empty_cache` | 157.60 | 154.79 | 158.48 | 152.40 | 163.14 | `compiled <work>/refactor-out cache=miss-store key=0c339dd1bb35 tc=4 reused=0` |
| `refactor_suite` | `compile` | `leaf_edit` | 61.13 | 60.91 | 62.12 | 60.23 | 81.33 | `compiled <work>/refactor-out cache=miss-store key=b144a28698fc tc=1 reused=3` |
| `refactor_suite` | `compile` | `unchanged` | 4.84 | 4.73 | 4.89 | 4.65 | 5.32 | `compiled <work>/refactor-out cache=hit key=0c339dd1bb35` |
| `refactor_suite` | `check` | `no_cache` | 97.42 | 94.84 | 97.98 | 92.98 | 99.62 | `` |
| `refactor_suite` | `check` | `empty_cache` | 109.40 | 108.91 | 110.65 | 108.24 | 112.33 | `ok` |
| `refactor_suite` | `check` | `leaf_edit` | 71.87 | 71.33 | 72.09 | 70.69 | 72.29 | `ok` |
| `refactor_suite` | `check` | `unchanged` | 2.65 | 2.61 | 2.69 | 2.56 | 3.16 | `ok` |
| `small_file` | `compile` | `no_cache` | 46.12 | 45.59 | 46.77 | 44.94 | 47.73 | `` |
| `small_file` | `compile` | `empty_cache` | 62.86 | 62.37 | 63.54 | 61.86 | 63.93 | `compiled <work>/hello-out cache=miss-store key=04575924d817` |
| `small_file` | `compile` | `leaf_edit` | 23.14 | 22.92 | 23.29 | 22.77 | 23.39 | `compiled <work>/hello-out cache=miss-store key=abc305ae6891` |
| `small_file` | `compile` | `unchanged` | 3.92 | 3.85 | 4.03 | 3.75 | 4.09 | `compiled <work>/hello-out cache=hit key=04575924d817` |
| `small_file` | `check` | `no_cache` | 23.71 | 23.50 | 23.82 | 22.93 | 24.26 | `` |
| `small_file` | `check` | `empty_cache` | 23.69 | 23.28 | 23.99 | 22.76 | 24.74 | `ok` |
| `small_file` | `check` | `leaf_edit` | 2.37 | 2.33 | 2.43 | 2.25 | 2.64 | `ok` |
| `small_file` | `check` | `unchanged` | 2.41 | 2.36 | 2.44 | 2.29 | 2.72 | `ok` |

## 2. Max Non-Tail Recursion Depth (`amu run`, `(down N)`)

| Platform | `max_ok_n` | Rounded down (1,000s) | `fail_at_n` | Exit code | Failure stderr |
| --- | ---: | ---: | ---: | ---: | --- |
| macOS arm64 (`Apple M4 host`) | 2,097,075 | 2,097,000 | 2,097,076 | 120 | `program stopped: recursion too deep` |
| Linux x86-64 (x86_64 Linux host, `nice -n 19`) | 349,190 | 349,000 | 349,191 | 120 | `KEXE_TRAP {:kind :signal :signal :SIGSEGV} / program stopped: recursion too deep` |

Note: `<LINUX-DEPTH>` is **349,000** (exact max `349,190`, fails at `349,191` with exit `120` and `program stopped: recursion too deep`).

## 3. `check_guide.py` with `agent-guide/v3/agent-quickstart.md`

- **macOS (`Apple M4 host`)**: **17 of 17 right** (`check -> 0 'ok'`, `check --capabilities -> 0 ':io/write shop.kotoba:4:4'`)
- **Linux (x86_64 Linux host)**: **17 of 17 right** (`check -> 0 'ok'`, `check --capabilities -> 0 ':io/write shop.kotoba:4:4'`)

## 4. `release/notes-v0.1.0-preview.3.md` Verification Table

| Key | Sentence | What happened (macOS, `18/19`) | What happened (Linux, `17/19`) | Verdict |
| --- | --- | --- | --- | --- |
| `try-hello` | hello.kotoba prints 42 | PASS: `rc=0 out='42' err=''` | PASS: `rc=0 out='42' err=''` | right |
| `try-words` | words.kotoba prints apple, fig, pear / 12 letters / 0 | PASS: `rc=0 out='apple, fig, pear\n12 letters\n0\n' err=''` | PASS: `rc=0 out='apple, fig, pear\n12 letters\n0\n' err=''` | right |
| `new-names` | println/print/str/first/second/last/sort/range/for/doseq/dotimes/min/max/abs/even?/odd?/string-split/string-trim | PASS: `rc=0 out='0,1,3,3 7 5 true true hi 2\nd 1\nt 0\n6\n' err=''` | PASS: `rc=0 out='0,1,3,3 7 5 true true hi 2\nd 1\nt 0\n6\n' err=''` | right |
| `new-hint` | error hints what to write instead (subs -> string-substring) | PASS: `rc=1 err='<tmp>/hint.kotoba:2:36: E2101 unknown or unsupported form \'subs\': write (stri` | PASS: `rc=1 err='<tmp>/hint.kotoba:2:36: E2101 unknown or unsupported form \'subs\': write (string-substring s from to). Positions count byt` | right |
| `new-stop-oob` | stop prints sentence and exits 120 | PASS: `rc=120 txt='program stopped: position outside a vector, list or string'` | PASS: `rc=120 txt='KEXE_TRAP {:kind :signal :signal :SIGILL}\nprogram stopped: position outside a vector, list or string'` | right |
| `new-caps-lib` | check warns on lib :net/dial; --capabilities lists it; run exits 126; entry limit refuses lib with E2176 | PASS: `chk=0:'ok\n:net/dial is used in lib.kotoba, line 2. amu run does not grant it.' caps=0:':net/dial lib.kotoba:2:35' run=126:'program stopped: it asked ` | PASS: `chk=0:'ok\n:net/dial is used in lib.kotoba, line 2. amu run does not grant it.' caps=0:':net/dial lib.kotoba:2:35' run=126:'KEXE_CAP {:wire 45 :refuse` | right |
| `new-multifile-profiles` | multi-file check/compile/run with --source-path and --runtime-profile | PASS: `{"amu-program": "rc=0", "amu-program-fs35": "rc=0", "amu-command": "rc=0", "amu-command-fs35": "rc=0", "run": "rc=0:out='42'"}` | PASS: `{"amu-program": "rc=0", "amu-program-fs35": "rc=0", "amu-command": "rc=0", "amu-command-fs35": "rc=0", "run": "rc=0:out='42'"}` | right |
| `fix-1915-edn-eq` | equal sets and maps read from EDN compare equal (#1915) | PASS: `rc=0 out='1' err=''` | PASS: `rc=0 out='1' err=''` | right |
| `fix-2005-f64-oob` | NaN/overflow f64->i64 stops with exit 120 (#2005) | PASS: `rc=120 txt='program stopped: number does not fit in an integer'` | PASS: `rc=120 txt='KEXE_TRAP {:kind :signal :signal :SIGILL}\nprogram stopped: number does not fit in an integer'` | right |
| `fix-1894-bad-main` | multi-file main returning :string refused on check/compile/run (#1894) | PASS: `chk=1:amu: EABI 'main' must return :i64 (found :string) cmp=1 run=1` | PASS: `chk=1:amu: EABI 'main' must return :i64 (found :string) cmp=1 run=1` | right |
| `new-grow-maps-sets` | maps and sets grow to 10,000 entries/items (0.14s on Mac mini) | PASS: `map10k=0:'10000' (0.347s run) set10k=0:'10000'` | PASS: `map10k=0:'10000' (0.035s run) set10k=0:'10000'` | right (note: 10k map took `0.347s` on M4 vs `0.14s` in notes; `0.035s` on Linux) |
| `known-map-set-literal` | map literal >31 entries and set literal >32 items refused | PASS: `maplit32=1:'<tmp>/maplit32.kotoba:2:27: E2187 a map' setlit33=1:'<tmp>` | PASS: `maplit32=1:'<tmp>/maplit32.kotoba:2:27: E2187 a map written out in the source has at most 31 en' setlit33=1:'<tmp>/s` | right |
| `known-large-map-oom` | about a million changes to large maps runs out of memory (exit 120) | FAIL: `rc=0 txt='100'` | FAIL: `rc=0 txt='100'` | wrong in test/check (1.5M updates to 100-key map returned `100` `rc=0`; Linux 1.5M distinct `[:map :i64 :i64]` keys also returned `1500000` `rc=0`) |
| `known-2010-conj` | macOS conj 20k OOMs (exit 120); Linux succeeds (#2010) | PASS: `macOS rc=120 txt='program stopped: out of memory'` | PASS: `Linux rc=0 txt='20001'` | right |
| `known-2011-vector-assoc` | vector-assoc 20k hits limit/OOM; vector-assoc! prints 19999 (#2011) | PASS: `assoc=120:'program stopped: out of memory' assoc!=0:'19999'` | PASS: `assoc=120:'KEXE_TRAP {:kind :signal :signal :SIGILL}\nprogram stopped: out of memory' assoc!=0:'19999'` | right |
| `known-mac-amu-command` | macOS amu-command stop ends with signal and no reason | PASS: `cmp=0 run=-5 out='' err=''` | — | right |
| `known-no-cross-target` | compile rejects --target wasm32-browser | PASS: `rc=2 out='' err='amu: usage: amu check FILE.kotoba|FILE.cljk [--capabilities] | check ENTRY.kotoba --source-lock FILE.ksl [--capabilities'` | PASS: `rc=2 out='' err='seed-wasm32-browser: E7100 expected compile SOURCE --target wasm32-browser --output NEW_WASM [--source-lock LOCK --sourc'` | right (note: Linux printed `seed-wasm32-browser: E7100` suggesting `--output`, and `--output` then failed `rc=1` `seed: E3 cannot read input file`) |
| `limit-5s-timeout` | amu run stops after 5s with exit 124 | PASS: `rc=124 out='' err='amu: ETIME native program exceeded 5 seconds'` | PASS: `rc=124 out='' err='amu: ETIME native program exceeded 5 seconds'` | right |
| `limit-1mib-src` | source >1 MiB is refused | PASS: `size=1122047 rc=1 err='amu: EINPUT expected bounded Kotoba source or a locked Amu project artifact'` | FAIL: `size=1122047 rc=0 err=''` | **wrong on Linux** (`amu check` and `amu compile` accepted `1,122,047` B with `rc=0`); right on macOS (`EINPUT`) |
| `known-2025-big-env` | Linux >60 KB env ends program at start (#2025) | — | PASS: `rc=120 out='' err='KEXE_TRAP {:kind :signal :signal :SIGSEGV}'` | right |
