# Changelog

All notable changes to `amu` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Preview releases are published as GitHub prereleases with matching `v0.1.0-preview.N`
tags (`VERSION` is the single source of truth). Entries under each release explain
what changed for a person who uses `amu` and what action, if any, is required.
Older pre-release notes reconstructed before the first tagged preview stay below
under "Earlier changes (pre-release)" and "History".

## [v0.1.0-preview.5] — 2026-12-25

### What changed for you

- **Faster large maps and `top` (`KOTOBA-1086`, `amu#2039`).** When a map is updated in place without keeping an earlier version, it now modifies a single-vector B+tree with a direct-mapped string key cache instead of copying the tree on every insert. String equality and comparison use fast 8-byte comparisons on macOS, Linux x86-64, and Linux ARM64. On a 10 MB text (`docs/benchmarks/kotoba-1073-tools-20261225/data.py 10000000`, 24 alternating rounds), `examples/tools/top.kotoba` takes 240.5 ms and 76.45 MB RSS on an Apple M4 (Python 3.9: 218.0 ms, 104.38 MB; `v0.1.0-preview.4` on a separate 10 MB text took 3,132.3 ms) and 281.8 ms and 82.41 MB RSS on an AMD Ryzen AI Max+ 395 (Python 3.12: 172.4 ms, 102.17 MB; `v0.1.0-preview.4`: 1,478.3 ms). Persistent maps that keep an older version continue to leave the old map unchanged.
- **Faster loops and small helpers (`KOTOBA-1095`).**
  - On Apple M4 and Linux x86-64, small loop-free (and single-loop call-free on ARM64) helpers called inside loops are inlined while keeping fuel accounting and stop behavior unchanged.
  - Pure `and`/`or` chains, bounded range tests, and `if` expressions feeding `recur` lower to branchless select instructions (`csel`/`ccmp` on ARM64, `setcc`/`cmov` on x86-64).
  - On Linux x86-64, inlined callee local slots are pooled, single-exit callees skip the return-slot store, mutating callers preserve the vector descriptor cache, and inline-call SIR headroom is tightened to `(+ so gl 80)`.
  - Across the 19 Embench kernels (24 alternating rounds vs Clang `-O2`), geometric mean improved from 1.3655× to **1.2935×** on Apple M4 (`min 1.2913×`) and from 1.5729× to **1.5460×** on Linux x86-64 (`min 1.5841×`, SMT sibling idle `>= 95%`). See `docs/benchmarks/preview5-20261225`.
- **Static profile capacity headroom.** The static profile keeps `MM-TOK-CAP 1064960` (from `preview.4`) and raises `MM-NODE-CAP` from `851968` to `860160` by lowering `MM-OUT-CAP` from 12 MiB (`12582912`) to 11 MiB (`11534336`, leaving > 3 MiB free above the ~8.3 MiB Linux `host-entry` ELF). Total static words are `32,538,624` (`1,015,808` words below the `2^25` vector limit).
- **Verified unchanged behavior.** All 1,897 files in `kotoba-lang/kotoba/lib/` matched `v0.1.0-preview.4` (`405` ok, `1,492` refused, `0` new refusals). Cross-compilation of `hello.kotoba` produces identical bytes on macOS ARM64 and Linux x86-64 for both `x86_64-linux` and `wasm32-wasi`.

### Known problems

- **`vector-assoc!` and old names (`amu#2011`).** `vector-assoc!` changes the vector itself, and every name of it sees the change. The compiler does not reject reuse of an old name after `vector-assoc!` yet: the draft checker (`kotoba-1085-refuse-2-on-1095`) was held out of `v0.1.0-preview.5` after independent review found that it exceeded the Linux `host-entry` node table, hit genuine self-build cases in `seed/`, and was bypassed by macOS single-file `amu check`.
- **Benchmarks slower than Clang `-O2` or `preview.4`.** All 19 Embench kernels remain slower than Clang `-O2` (`1.010×`–`1.812×` on M4, `1.013×`–`2.584×` on x86-64). On x86-64, several kernels (`sha256-mix`, `shellsort`, `md5-mix`, `qrduino-gf`, `picojpeg-dct`, `ud-modinv`, `bitcount`, `matmult-int`, `primecount`, `crc32`) had higher ratios to Clang `-O2` than in `preview.4`; on M4, `matmult-int`, `sha256-mix`, `bitcount`, `md5-mix`, and `aes-mix` did. `csvsum` on 10 MB takes 220.4 ms / 93.02 MB on M4 (`1.564×` Python) and 339.6 ms / 96.75 MB on Linux (`3.139×` Python). `refactor-suite` runtime is `12.15 ms` on M4 (`2.806×` Clang `-O2`) and `51.95 ms` on Linux (`16.336×` Clang `-O2`).
- **Linux x86-64** has no compile cache yet.
- **Maps written out inside each other.** About eight levels of maps with 31 entries each are refused; six levels work.
- **Memory** that a program used is given back only when it ends, or where you write `arena-scope`. One run can hold 256 MiB of text. A Wasm program can append to vectors about 2 million times.
- **An argument that is not UTF-8** ends amu on macOS without a sentence.

### What you must do

- Nothing breaks from `v0.1.0-preview.4`. Upgrading brings faster in-place large maps and loop optimizations.

## [v0.1.0-preview.4] — 2026-12-25

### What changed for you

- **Small tools that read input and files (`KOTOBA-1073`).** `(slurp *in*)`, `(read-line)`, `(slurp path)`, `(spit path text)`, `(eprintln ..)` and `*command-line-args*` work without `require`, on macOS and on Linux x86-64. With `(:command main)` in the `ns` form, the value of `main` is the exit code. The person who runs the program decides which files it may use: `amu run wc.kotoba --allow-read notes.txt -- notes.txt`, and in the same way for a compiled program. Without an option it may use none, and a refusal is one sentence that says how to allow it. `amu run` stops a program after 5 seconds of processor time, no longer after 5 seconds on the clock; `--time-limit SECONDS` allows more. An action that is not allowed ends with exit code 126. One run can hold 256 MiB of text. See `docs/small-tools.md`.
- **`amu compile --target` (`KOTOBA-1089`).** `amu compile hello.kotoba --target wasm32-wasi -o hello.wasm` writes a Wasm program for wasmtime and Node; `--target x86_64-linux` writes a Linux program, also on macOS. amu on macOS compiles for `aarch64-macos`, `x86_64-linux` and `wasm32-wasi`, amu on Linux for `x86_64-linux` and `wasm32-wasi`. Both systems write the same bytes, and programs of several files work. A permission that a Wasm program cannot have is refused when compiling (`E2176`). Node 22 needs `--no-turbo-fast-api-calls`. See `docs/native-public-entry.md`.
- **Larger projects on macOS (`KOTOBA-1081`).** amu on macOS accepts projects of 256 files and library files of 1 MiB, as amu on Linux does. All files of one program together may have 4 MiB; above that amu says so (`ELIMIT`).
- **`..` in paths on macOS (`KOTOBA-1073`).** `amu run app.kotoba --source-path ../lib` works; it was refused with `ELOCK cannot construct a bounded project lock`. `.`, `..` and links to folders are accepted in the file name, `--source-path`, `--source-lock` and `-o` of `check`, `compile` and `run`, as on Linux.
- **Refusals name the path and the reason, on macOS and Linux.** For example `amu: EPATH --source-path ../none does not exist`, `amu: EINPUT app.kotoba is a link; give the file it points to`, `amu: EOUTPUT cannot create ../x: that name is taken (existing files are preserved)`. A `--source-path` that does not exist is now refused at once, also when no module is searched in it.
- **`..` after a link to a folder, on Linux.** For a program of one file, `amu run link/../c.kotoba` now reads the file the system means, the one beside the folder that the link leads to. Before, amu read `c.kotoba` beside the link, which can be another file. The same holds for `check`, `compile` and `-o`.
- **Vectors that grow and change (`KOTOBA-1084`, `KOTOBA-1085`, ADR 0432, `amu#2010`).** `conj` in a loop no longer copies the vector each time on macOS, so a vector, queue, stack or heap can grow to a million items. `vector-assoc!` changes the vector itself, on every system. A different vector never changes: if you made `b` from `a` with `conj`, `drop` or `vector-assoc`, a change to one is not seen in the other. `conj` on a vector that is older than the `arena-scope` around it still copies.
- **Quicker starts and builds on macOS (`KOTOBA-1064`).** `amu run` starts a small program that it already built in about 5 ms, without building it again. Builds and `amu check` do less work: amu builds itself in 3.3 s instead of 16 s on an Apple M4. Loops that divide are quicker again (`primecount` 8.7 ms, `v0.1.0-preview.3` 12.2 ms in the same run). See `docs/benchmarks/preview4-20261226`.
- **Reading a text character by character is quicker (`KOTOBA-1096`).** `string-code-point-at` reads an ASCII character of a file, of the input or of a text that the program has built without a call into the runtime, on macOS and on Linux x86-64. Before, this was so only for the texts written in the program, and only on macOS. A loop over 10 MB took 26 ms instead of 420 ms on an Apple M4, and 29 ms instead of 322 ms on a busy Linux machine. Other characters and wrong positions are handled as before.
- **An output that cannot be written, on Linux.** `amu compile p.kotoba -o no/such/folder/x` now answers with one sentence (`EOUTPUT`), as on macOS. Before, a raw internal line was printed. A name that ends in `/` or `/.` and a name that is too long are refused in the same way, on both systems.
- **Options in any place.** `amu check`, `compile` and `run` take their options anywhere before `--`, also before the file name. amu on Linux accepts the cache options too; it has no cache, so they change nothing there. `--` always ends the options: an option without its value is refused by name, and so is an empty value or one that starts with `--`. A file whose name is `--` is written `./--`.
- **The `ns` form is read, not searched.** A comment or a docstring with `(ns ...` or `(:require ...`, a second `(:require ...)` clause, and a line break or tab after `(ns` no longer make amu say that a module is missing.
- **A missing `main`** in a program of several files is named with its place, and the line to add is shown. Before, the name was empty.
- **Files made by `amu compile`** have the mode of any other new file (755 or 644 with the usual `umask`). On macOS they had 700 or 600, so other users could not start them; on Linux they had 755 or 644 whatever `umask` said.
- **Large environments and many arguments on Linux (`amu#2025`).** A compiled program and amu itself start with as much environment and arguments as Linux allows (usually 2 MB). Before, about 60 KB ended them with a signal, and `amu run` with more than about 1,000 environment variables did too.
- **A full disk, on Linux.** When amu cannot write the whole program, it says so in one sentence (`EOUTPUT`) and leaves no cut-off file. Before, a raw internal line was printed and the first part of the file stayed.
- **`amu run` on Linux** ends the program also when amu itself is killed. Before, the program went on without its time limit.
- **Ending `amu` on macOS.** `TERM`, `INT` and `HUP` go on to the program that amu started, and amu removes its private folder. Before, the program went on and the folder stayed.
- **Many arguments on macOS.** `amu run tally.kotoba -- *.txt` works with up to about 16,000 files, and one argument may be long. The limit was 60, and amu answered with the usage text.
- **Text before a too deep recursion on Wasm (`amu#2026`)** is no longer lost, on wasmtime, Node and in the browser. The example `run.mts` for Node also prints `program stopped: recursion too deep` and exits with `120`.
- **A failed read in the browser host.** When the page allows `:io/read` but gives no text (it aborts the read, or the answer is too long or not valid text), the program stops with `program stopped: the page gave no text for :io/read` and exit `120`. It said that `:io/read` is not allowed, with `126`.
- **`--target wasm32` on macOS** is refused and `wasm32-wasi` proposed. It wrote an internal format before; build scripts that need that format write `internal-wasm32`.
- **Text in every language is fast (`KOTOBA-1094`, `KOTOBA-181`).** amu on macOS reads a letter that is not ASCII in constant time: a source with 32 KB of Japanese compiles in 0.04 s (before: 4 s). `string-split` and `string-replace-all` read a text once on both systems and no longer run out of memory on large texts.
- **Your own functions as values (`KOTOBA-1094`).** `(let [f square] (f 3))` and `(twice square 3)` work with the name of a `defn`, typed or not. A parameter that takes a function has the type `[:fn [[:i64] :i64]]`.
- **More for sets and small maps (`KOTOBA-1094`).** `#{1 2}` and `#{"a" "b"}` work in every place a set of keywords did. `count`, `contains?` with a written key, `keys` and `vals` (when all values have one type) work on `{:a 1 :b 2}`.
- **Wrong input gets a sentence with its place (`KOTOBA-1094`).** This holds for a file that is not UTF-8, a text without its closing quote (`E1001`), `"\é"` and `1é`, more than 3,000 forms inside each other (`E1104`), more than 255 names in one `let` (`E2120`) and a program that is too large (`E101` names the limit). On macOS an exported function with more than 5 parameters is refused with its name (`E4106`). "Did you mean" also knows names that are not ASCII.
- **Letters that are not ASCII never stop amu (`KOTOBA-1094`).** File names, folders, options, namespaces, functions, texts, comments and wrong code are tested with a letter of 2, 3 and 4 bytes at every place from 0 to 40.
- **`amu definition-cids` works on Linux (`KOTOBA-1094`).** It answered `DSB:SOURCE:2004` for every file, because the command did not let it read the file. It also takes functions whose names are not ASCII; the name does not change the identity.
- **Long lists on macOS (`KOTOBA-1094`, `KOTOBA-416`).** A `cond` with more than about 8,000 clauses ended amu on macOS without a sentence. 60,000 clauses compile now, as on Linux.

### Known problems

- **`vector-assoc!` and old names (`amu#2011`).** `vector-assoc!` changes the vector itself, and every name of it sees the change. If you use its answer, go on with the new name and do not use the old one again. The compiler does not check this yet; a later version will refuse such a program. To keep the old vector, write `vector-assoc`, which copies.
- **Large maps are slow to change (`amu#2039`).** Counting the words of a 10 MB text takes 3.1 seconds on an Apple M4 and 1.5 seconds on an AMD Ryzen AI Max+ 395, 9 and 6 times as long as with Python. In Wasm a run ends earlier with `out of memory` than on macOS and Linux.
- **Maps written out inside each other.** About eight levels of maps with 31 entries each are refused (`function main frame=…`); six levels work.
- **Memory** that a program used is given back only when it ends, or where you write `arena-scope`. One run can hold 256 MiB of text. A Wasm program can append to vectors about 2 million times.
- **An argument that is not UTF-8** ends amu on macOS without a sentence.

### What you must do

- **`amu run` counts processor time.** A program that waits, or a test that relies on the old limit of 5 seconds on the clock, behaves differently. `--time-limit SECONDS` sets another limit.
- **Write a value that starts with `--` as `./--name` or `--option=--name`.** A word that starts with `--` is no longer the value of an option.
- **Write `wasm32-wasi`, not `wasm32`,** after `--target` on macOS.
- **An action that is not allowed ends with exit code 126.**

## [v0.1.0-preview.3] — 2026-12-25

### What changed for you

- **Caching is on by default on macOS (`KOTOBA-1064`).** Repeat `check`, `compile`, and `run` calls reuse compiled modules from `$HOME/Library/Caches/amu`. Use `--no-cache` to bypass it, `--cache-dir DIR` to pick another directory, `--cache-domain user-v1|ci-v1` to separate domains, and `--cache-stats` to see cache hits. If `HOME` is unset or invalid, `amu` disables the default cache cleanly and still builds without failing. Non-ASCII namespaces and UTF-8 paths work cleanly with caching.
- **What a program may touch, shown before it runs (`KOTOBA-1079`).**
  - `amu check` names each permission used anywhere in the program (libraries included) that `amu run` does not grant, with file and line.
  - `amu check FILE --capabilities` prints the full list, one permission per line, for scripts and reviews. See `docs/capability-list.md`.
  - `(:capabilities [...])` in the entry file now limits the **whole program**, libraries included. An unknown permission name is refused (`E2185`), and a library using an unlisted permission is refused (`E2176`, with updated messages for `E2176` and `E2177`).
  - Comments now end at CR as well as LF (code after a lone CR is no longer swallowed into the comment).
  - Multi-file errors name the file as you wrote it on macOS too.
  - Fixed: with `--source-path`, a file with a docstring or `:capabilities` clause and an untyped parameter could fail with `E2104` (since `#1843`).
- **Programs of several files on Linux (`KOTOBA-1081`).** `amu check`, `amu compile`, and `amu run` on Linux x86-64 now accept `--source-path DIR`, `--source-lock FILE.ksl`, and `--runtime-profile` (`amu-program`, `amu-program-fs35`, `amu-command`, `amu-command-fs35`), matching macOS. `./` relative paths work on macOS too.
- **Stops say why, with the same sentence on every system (`KOTOBA-1080`, ADR 0429 / 0430).**
  - Runtime stops now print `program stopped: <reason>` and exit with `120` for all stop reasons (for example: `position outside a vector, list or string`, `division by zero`, `recursion too deep`, `out of memory`, and exhausted fuel).
  - Stopping because a program asked for something that is not allowed prints `program stopped: it asked for <cap>, which is not allowed` and exits with `126`.
  - Equal sets and maps read from EDN now compare as equal regardless of entry order (`amu#1915`).
  - `f64` to `i64` conversions that are NaN or out of range now stop cleanly instead of returning a wrong number (`amu#2005`).
  - A project's `main` signature is checked by one rule on every route (`amu#1894`).
  - Programs get 64 MiB of stack (`amu#2014`), and deeply nested EDN/documents read in one pass.
  - A program may use the name of a library function; `def true`, `false`, and `nil` are refused with file and line.
  - A parameter, `let` or loop variable named like a function or a form of the language (`inc`, `min`, `-`, `->`, `when`, `case`) is the one that is called. Before, a call of a parameter named `inc` added 1 without a message. A core form such as `if` or `let` cannot be replaced; such a program is refused with file and line.
  - The checker reuses its table on refinement retry and reports a full item arena as `out of memory` (`amu#1988` / `amu#2019`).
  - A definition with `assert` now has a CID.
- **Large maps and sets (`KOTOBA-1086`, ADR 0431, `amu#2012`).** A map can grow past 31 entries and a set past 32 items with `assoc`, `conj` and `merge-with`. Counting 10,000 different words takes 0.14 seconds on a Mac mini. A map written out in the source can have at most 31 entries and a set 32 items; `amu check` says so (`E2187`, `E2188`).
- **Common names work first try, with one-line hints (`KOTOBA-1076`).** Functions such as `println`, `print`, `str`, `map`, `filter`, `reduce`, `for`, `sort`, `reverse`, `concat`, `take`, `drop`, `rest`, `range`, `first`, `second`, `last`, `option-some?`, and `option-value` work as expected, with single-line hints for common mistakes. `sort`, `reverse`, `concat`, `take`, `drop`, `rest`, and `range` allocate their result once.

### Known problems

- **macOS `conj` in a loop (`amu#2010`):** `conj` in a loop copies the vector or list each time. Above about 16,000 elements the program runs out of memory (now exiting with `120` and a message instead of signal 5). Linux does not have this problem. Deferred to `v0.1.0-preview.4` (`amu#2018`).
- **`vector-assoc` and shared vectors (`amu#2011`):** `vector-assoc` copies the whole vector each time. A loop that changes a vector of several thousand elements is slow, and with 20,000 elements it runs out of memory. `vector-assoc!` changes a vector of integers in place: pass its result on, and do not use the old vector again. The compiler does not check this rule yet, and a program that breaks it can give different results on macOS and Linux. Deferred to `v0.1.0-preview.4` (`amu#2018`).
- **Many changes to large maps:** one run can do about 1 to 4 million changes to large maps on Linux and macOS, and less in Wasm, before it stops with `out of memory`.

### What you must do

- **Symlinks inside a granted folder are refused on Linux** (matching macOS and the capability catalog). Pass the real path instead.
- **The compile cache is used only in a folder that belongs to you alone.** If amu says it does not use the folder of `--cache-dir`, make one that no other user can write to.
- **Check your `(:capabilities [...])` clause.** Because it now limits the whole program including libraries, a program whose library uses an unlisted permission will be refused with `E2176` until you list it or remove the call.
- **If you track Definition CIDs:** CIDs for EDN/document functions, `string-find-byte`, and definitions calling them have changed. Other definitions keep their CIDs.
- **If you check runtime stop exit codes:** a program that stops ends with `120` (all stop reasons), and with `126` when it asked for something that is not allowed. On macOS it was `132` or `133`.
- **Cache folders from `preview.2`:** if you used experimental `--cache-dir` in `preview.2`, you can leave it or delete it; `preview.3` keys cache entries to the new compiler/CLI digest and safely ignores or replaces incompatible entries.

## [v0.1.0-preview.2] — 2026-12-25

Commit: `3cf320598102adc9dc063e59472ee78e81cce3dc` (merged `amu#2004`, including `amu#1992`, `amu#1989`, `amu#1995`, and `amu#2002`).

### What changed for you

- **Fixed: wrong results on Linux x86-64 for `recur` in both arms of an `if` (`amu#2002`, `amu#2004`).** A `loop` with an `if` whose two arms both call `recur` could return a wrong number with exit code `0` (present in `v0.1.0-preview.1` since `#1953`). Verified across 55,000 random differential programs on Linux x86-64 (`fuzz/differential`).
- **Linux x86-64 needs no environment variables (`amu#1992`).** `amu check`, `amu compile [-o OUT]`, `amu run [-- ARG...]`, and `./OUT` work with plain arguments and no manual `chmod +x`. Compiled programs run under `--format public` with only `:io/write`, `:cli/args`, and `:io/write-error` (no file, process, network, hash, or env access) and a 5-second `run` timeout (`ETIME`, exit `124`). Explicit `KEXE_*` environment variables and legacy `--format static` callers continue to work.
- **Errors show file, line, column, and a caret (`^`).** Columns count Unicode code points, tabs are preserved, CRLF is handled, and multi-module errors name the failing file.
- **On macOS, `amu run` and `amu compile` show the real error.** Lex, read, name, and type errors are no longer masked behind `EABI`. `EABI` appears only when `main`'s shape or return type is wrong.
- **On macOS, refused permissions print a sentence** (`amu: stopped: this program asked for :net/dial, which is not granted`), and `(:capabilities [...])` works on single-file `run` and `compile` when granted.
- **`amu --version`** prints the version, target, and 12-character source digest on both macOS and Linux. `VERSION` is now checked in CI against `seed/75-x86_64-static.kotoba`, `cli.json`, and release tags.
- **All bundled examples run as-is:** replaced `hash.kotoba` (which called ungranted `:hash/sha256`) with `primes.kotoba` (`1229`) and `printing.kotoba` (3 lines + `0`), alongside `hello.kotoba` (`42`) and `sum.kotoba` (`55`).
- **Experimental opt-in `amu compile --cache-dir DIR` on macOS (`amu#1989`, `amu#1995`).** Reuses per-module `KSEEDO1` objects (in a 61-module chain, a leaf-body rebuild dropped from 290 ms to 101 ms on Apple M4; first builds are 14–48 ms slower). Fixed `KSEEDO1` `E`-line truncation (`amu#1995`).
- **Multi-module issues resolved:** `amu#1912` (reader error in multi-module entry no longer masked as `E6015`) and `amu#1913` (`amu run` accepts `--source-path`).
- **Homebrew formula updated (`kotoba-lang/homebrew-kotoba#49`)** so macOS and Linux share the same env-var-free `test do`.

### What you must do

- **If you built Linux x86-64 programs with `v0.1.0-preview.1`, rebuild them with `v0.1.0-preview.2` (or newer)** because of `amu#2002`.
- You can drop the `KEXE_*` env vars and manual `chmod +x` from your Linux commands.

## [v0.1.0-preview.1] — 2026-12-24

Commit: `a4c3bed6b514118c4d36fe0cd93f20ee3281f035`.

### What changed for you

- **First standalone preview release (no 2.2 GB clone required).** Published prerelease tarballs (`SHA-256` only, unsigned, macOS ad-hoc signed / not notarized) for Apple Silicon macOS (`aarch64-macos`) and Linux x86-64 (`x86_64-linux`), with `SHA256SUMS` and `provenance.json`.
- **Homebrew tap formula added (`kotoba-lang/homebrew-kotoba#48`)** for `brew install kotoba-lang/kotoba/amu`.
- **Shortened `README.md` (`amu#1987`)** putting quick start, an example, and benchmark links up front, moving product/CDCI lineage details to `docs/native-product-and-cdci.md`.

### What you must do

- Do **not** use `v0.1.0-preview.1` on Linux x86-64: it is affected by `amu#2002` (wrong results with exit code `0` for `recur` in both arms of an `if`). Upgrade to `v0.1.0-preview.2` or newer.

## Earlier changes (pre-release)

### Each public entry names its own host target (2026-10-31, KOTOBA-174, ADR 0396)

An omitted `--target` on a public entry is that entry's fixed host.
- `bin/amu` (Mac CLI) uses `aarch64-macos`, as before.
- The new Linux entry `bin/x86_64-linux/amu` (with `kotoba` / `kotoba-compiler` aliases) uses `x86_64-linux`. It
  writes the same bytes as an explicit `--target x86_64-linux`, and passes every explicit command line through
  unchanged.
- The compiler roots refuse an omitted target with E2. They are `bin/amu-linux-x86_64`, `amu-full-root.macho` and the
  Linux ARM64 root.
- Nothing defaults to Kototama or Wasm. Supersedes ADR 0355. ADR 0351 is historical.

### `:bytes` as a guest value and `string-from-utf8`: context ABI v11 (2026-09-25, superproject adr-2609242330)

The language had no way to build a string from bytes and no way to build a
non-empty `:bytes` value. `(bytes-from-vector-i64 v)` builds one (every item
in [0,255], at most 65536; refused, never masked), `(vector-i64-from-bytes b)`
reads one back, and `(string-from-utf8 b)` builds a string from CANONICAL
UTF-8 only -- the first bad sequence traps by name (`utf8/overlong`,
`utf8/surrogate`, `utf8/above-max`, `utf8/truncated`, ...), never replaced
with U+FFFD. The five existing bytes heads now run everywhere, not only on
Wasm. Native carries a bytes value as a vector-arena handle; the loader gains
four slots (`string_from_utf8` 352, `bytes_from_vector` 360, `bytes_slice`
368, `bytes_concat` 376, context version 11) and names the value traps it
refuses (`KEXE_TRAP {:kind :value :reason :utf8/overlong}`). The browser
host answers three new `kotoba:typed` intrinsics with the same names as its
error codes (and its three existing bytes refusals now carry them too).
`examples/bytes-slots.kotoba` runs in the native conformance.

### An omitted `--target` is the host's native target (2026-09-24, ADR 0351)

> Historical. This entry describes the retired nbb launcher. ADR 0355 replaced it on 2026-10-14 and ADR 0396 replaced
> that on 2026-10-31. Current behaviour: each public entry names its own host (`bin/amu`: `aarch64-macos`,
> `bin/x86_64-linux/amu`: `x86_64-linux`), and the compiler roots (including `bin/amu-linux-x86_64`) refuse an omitted
> target with E2. There is no `AMU_TARGET`, and Windows, Android and `aarch64-linux` have no public entry.

`amu compile <file>` and `amu worker` with no `--target` now build for the
machine they run on (`aarch64-macos`, `x86_64-linux`, `aarch64-linux`,
`x86_64-windows`, `aarch64-windows`, `x86_64-macos`, `aarch64-android`)
instead of wasm32; any other host is refused by name. `AMU_TARGET` overrides
the default, an explicit `--target` overrides both. `check`,
`definition-cids`, `module-lock` and `package-*` are routed by name and are
unchanged (byte-identical output). A program native does not qualify is
refused naming the feature and `--target wasm32-browser` / `wasm32-wasi`;
amu never falls back to wasm by itself. `bin/kotoba` shares `bin/amu`'s rule.

### :gpu/compute reaches a fourth backend: Apple GPUs through MoltenVK (2026-09-22)

`vkCreateInstance` answered `VK_ERROR_INCOMPATIBLE_DRIVER` on every Mac,
because a PORTABILITY driver -- MoltenVK is the one that exists -- is hidden
from the loader unless the instance asks for `VK_KHR_portability_enumeration`
by name and sets the matching flag. `tools/kexe_gpu_vulkan.c` now queries the
extension and enables it when it is there; a driver that does not advertise it
(anv, radv, nvgpu) gets exactly the instance it got before. Control: with the
lookup changed to a name no driver advertises, the same probe fails again with
the same VK error.

Measured 2026-09-22 on an M1 Max (loader 1.4.357, MoltenVK 1.4.2), the same
`.kotoba` guests the other three boxes run:

| guest | answer |
|---|---|
| `test/fixtures/gpu/gpu-compute-info.kotoba` | `Apple M1 Max|1.3.357|1024|1` |
| kotoba-lang/inference `verify/native/gpu/dot.kotoba` (4096x1024 f32) | 2.043 ms, max rel err 3.1e-4 against an f64 twin |
| its `bench.kotoba` (one command buffer, 40 dispatches over 64 MiB) | 16.5-18.4 ms = **146-163 GB/s**, against B70/ANV 160, Xavier 54, K16 iGPU 44 |

`npm run test-gpu-compute` is green here rather than `COULD-NOT-RUN`. Two
other things it found: the script built the child environment with
`(merge (js->clj (.-env js/process)) env)`, which on the kbb engine is "No
protocol method ICollection.-conj defined for type object" -- it died before
reaching a GPU; and a guest whose answer is a 16 KiB buffer read back as hex
needs `KEXE_STRING_POOL` above the 65,536-byte default (the dot guest traps
at 32,939 bytes used without it).

### :gpu/compute -- a Kotoba program drives the host GPU from a native binary (2026-09-18)

Compiler wire 42 (`kotoba-lang` 26f1bb3, `kotoba-sema` 9898f0e2, root
ADR-2609182400 C). `typed-cap-call :gpu/compute :string :string` with one
ASCII request line: `INFO`, `ALLOC <bytes>`, `MAP <path> <offset> <length>`,
`WRITE <handle> <offset> <hex>`, `READ <handle> <offset> <length>`,
`PIPELINE <spv-path> <bindings>`, `BEGIN`, `DISPATCH <pipeline> <x> <y> <z>
<handle>...`, `SUBMIT` (answers submit->fence nanoseconds), `FREE <handle>`.

The mechanism (`tools/kexe_gpu_vulkan.c`, Vulkan 1.1 core) runs in the
SUPERVISOR: the sandboxed guest sends the request over a pipe pair minted
before the fork and reads the answer back (`read` is admitted under seccomp
only while the broker is active), so the driver never runs under the guest's
filter and the filter did not widen. Build with `-DKEXE_GPU_VULKAN -lvulkan`;
without it wire 42 has no provider and a granted guest traps by name. A
malformed request or a Vulkan error prints its reason on the supervisor's
stderr and traps the guest (SIGILL), like every other provider.

Measured 2026-09-18 with the same `.kotoba` guests compiled by this compiler
(`test/fixtures/gpu/`, kotoba-lang/inference `verify/native/gpu/`): one
command buffer of 40 row-dot dispatches over a 64 MiB f32 matrix (2.68 GB of
weight reads, ~1.4 Nex tokens): Intel Arc Pro B70 (ANV) 16.8 ms = 160 GB/s;
AMD Radeon 680M iGPU (RADV, aiueos K16) 61 ms = 44 GB/s; NVIDIA Tegra Xavier
(nvgpu, aarch64 kexe) 49 ms = 54 GB/s. The three boxes returned the same
bits for the 4096x1024 dot (max rel err 2.2e-4 against an f64 twin).
`npm run test-gpu-compute` runs the INFO probe on the host (exit 3 = could
not run here, named; never a pass).


### Status

The compiler is **experimental alpha, not production-safe**
(`docs/architecture.md:124`). General allocation, tracing GC, and a
production-strength VM sandbox remain absent.

### Current capabilities (state so far)

- **Relative request paths resolve against the start directory; a `$PWD`
  scope entry** (2026-09-17, artifact #50) — measured over 1,268,018 agent
  Bash calls, the file operands of head / tail / sed / grep / wc / cut /
  sort / cat / awk are relative 99,826 times and absolute 17,104, and the
  loader refused every relative spelling. A relative path now joins the
  working directory captured once in the parent (before fork and sandbox),
  is normalized lexically (`.`, `..`, repeated slashes — the path opened is
  the normalized one, which is what admission judged) and is then held to
  the same scope as an absolute one: resolution before admission. `$PWD`
  in a scope grants that directory, on the `$PATH` argument (the caller's
  choice). test-package-command: packaged with `$PWD` a relative operand
  is read, `./sub/../sub/x` is read, `../sibling/x` traps; with the
  absolute directory read; with a scope elsewhere traps; control with the
  join disabled is red on three. **And a wire-35 APPEND form**,
  `"<path>APPEND_SEP<content>"`: appends to a file that exists (no
  O_CREAT), same scope, containment and answer as WRITE; between WRITE_SEP
  and APPEND_SEP the token that comes earlier in the request is the form.
  It lets a guest build a file one line at a time when each line is minted
  inside an arena-scope and cannot leave it as a string — `sed -i` (1,042
  measured scripts) appends each cycle's output to the temporary it renames
  over the operand. test-package-command: write empty, append twice (a
  content holding WRITE_SEP), read back; a missing file traps, nothing
  created (40 scanned). Consecutive appends to one file share a descriptor
  and a 64 KiB buffer (an open, containment check, write and close per line
  measured 6.3 µs a line — 4.85 s of system time and SIGXCPU on 769,400
  lines; buffered, 0.02 s); every other wire-35 form and the guest's return
  close the sink first.
- **A `$PATH` scope entry expands to the caller's PATH at start**
  (2026-09-16, artifact #49) — `which` has to look where the caller's shell
  looks, and a packaged scope cannot know that in advance. The one
  deliberate exception to a packaged command ignoring its environment, and
  the caller's choice the way stdin and `/dev/fd` are. `KEXE_SCOPE_ENTRIES`
  16 → 64 (a developer's PATH is 30–40 entries; 36 measured).
  test-package-command reads a file under a directory that is on PATH only
  for that run; with PATH not naming the directory the read traps (the
  entry grants PATH, not the world); without the entry it traps; control
  with the expansion disabled is red.
- **A `/dev/fd` scope entry means "the descriptors the caller connected"**
  (2026-09-16, artifact #48) — `diff <(a) <(b)` hands its operands over as
  `/dev/fd/N` (316 of the 888 measured diff calls), and such a descriptor
  has no path under any grant: a pipe has none at all (F_GETPATH fails,
  measured), an inherited file descriptor's real path is wherever the
  caller's file is. The containment check honours an entry that IS
  `/dev/fd` the way wire 41 honours standard input; without it the ordinary
  containment refuses as before. test-package-command packages one guest
  with and without the entry (pipe read to EOF, outside file read, refusal
  SIGILL); control with the rule disabled is red on two.
- **Wire 35 MTIME form** (2026-09-16, artifact #47) — `"<path>MTIME_SEP"`
  answers the modification time as seconds since 1970 (`""` when the path
  cannot be stat'ed), under STAT's confinement. Its own form rather than a
  fifth STAT field: org-ieee-du reads STAT's fourth field to the end of the
  string, so a fifth field would have turned every directory into a file
  there. For `stat -f %m` (measured). test-package-command sets a file's
  mtime to a known value and reads it back; the ungranted binary traps;
  control with the form unrouted is red.
- **`:hash/sha256` (wire 3) has a real provider** (2026-09-16, artifact #46)
  — the request bytes' SHA-256 as 64 hex characters, FIPS 180-4 in the
  loader as mechanism, where the switch had fallen through to identity and
  a guest asking for a digest got its input back (`shasum -a 256` is 612 of
  1,268,018 measured agent Bash calls). Pure and scopeless; the grant bit is
  the gate. test-package-command checks the `"abc"` / empty vectors, a
  24,576-byte input against node's crypto, and the ungranted trap; control
  with the provider unrouted is red on two.
- **`:clock/now` has a text form** (2026-09-16, artifact #45) — the
  clock-v1 record codec is admitted on the JVM route and the typed Wasm
  route but not on the JVM-free native route a packaged command is built by
  (`only-native-word-typed-features?` admits typed-cap-call for
  string / i64 / option / result shapes only), so `date` could not read a
  clock: the loader's fall-through echoed the request and a guest printed
  `wall`. Wire 7 now answers `"wall"` (unix milliseconds) and `"monotonic"`
  (nanoseconds) as decimal text under the same grant bit; an unknown
  request traps. test-package-command checks the wall answer against the
  harness clock (±5 s), monotonic non-regression, the unknown-request trap
  and the ungranted trap; control with the provider unrouted is red on
  three.
- **Wire 41, `:io/read`: a command reads its standard input** (2026-09-16,
  kotoba-lang #697, kotoba-sema #85, artifact #43) — measured over
  1,268,018 Bash calls in 558 agent transcripts, head is invoked as a LATER
  pipeline segment 97% of the time, tail 94%, cut 97%, tr 99%, sort 97%,
  uniq 99%, wc 84%, awk 81%, grep 67%; a later segment reads stdin, and a
  command built on wires 35/37/38 could only be the first. Two request
  forms, one cursor: `""` answers everything to EOF; a decimal answers at
  most that many unread bytes, the empty string at EOF (what `head` needs
  so that `yes | head` ends). read(2) is handed the string pool's free
  tail, so input is copied once by the kernel; input past the pool budget
  is refused (SIGILL) rather than answered short. No scope: Seatbelt does
  not mediate read(2) on an inherited descriptor (measured under the
  loader's own profile), so the allow-mask bit is the whole grant and
  `scripts/test-package-command.cljk` packages the same guest with and
  without it (the ungranted call traps SIGTRAP — kotoba-native's emitted
  mask check, ADR 0084 — before the loader's own SIGILL check is reached).
  Control with the wire unrouted: three checks red, the identity echo
  visible. POSIX loader only; the Windows and iOS hosts serve none of the
  command wires. The decimal form answers WHOLE CODE POINTS: an incomplete
  trailing UTF-8 sequence (at most three bytes) is held back for the next
  answer, since a chunk cut mid-sequence trapped the guest's next validating
  string operation (control: 日本語 four bytes at a time, SIGILL).
- **A reader that goes away is not a trap** (2026-09-16) — `grep e big | head -1`
  is the single most frequent pipeline shape in agent tool use (8,593 of
  1,268,018 Bash calls measured over 558 Claude Code transcripts,
  superproject ADR-2609161710), and until now a packaged command in that
  position printed `KEXE_TRAP {:kind :supervisor :reason
  :unhandled-child-signal}` and exited 123: the child died of SIGPIPE at
  write(2), exactly as `/usr/bin/grep` does, and the supervisor reported the
  death it did not recognise. The supervisor now dies the same death
  (default disposition, `raise(SIGPIPE)`, else 141), stderr silent.
  `scripts/test-package-command.cljk` checks both directions on one `flood`
  guest (393,216 bytes into `head -c 1` → 141 and nothing on stderr; into
  `wc -c` → 0 and every byte); the check was seen red against the previous
  loader with the old reason literal.
- **Context ABI v10: two range operations that take no view and mint
  none** (2026-09-16) — `string-find-byte` 336 (the first offset at or
  after a boundary holding an ASCII byte; a line walk's newline or
  delimiter search without a needle handle or a region) and
  `string-append-range` 344 (an accumulator with a range of a string
  appended; one call where a view and a concat were two). A 33 MB
  `cut -f2` had spent 44% of its time minting views. kotoba-gmir 3350ad2
  / kotoba-mir 944b5d3 / osaho 85ed11b / kotoba-sema d46897d (grammar
  digest 8a2913b8) / kotoba-native a9f8a3c / kotoba-verifier e56795f /
  artifact c5862d7. `examples/range-slots.kotoba` executes both under the
  loader in `jdk-free-native-conformance` (319352; the append over a range
  of itself; byte 200 refused). Measured on the commands, 33 MB: cut
  `-f2` 0.19 → **0.13** s (its fast walk cuts over the text by offsets,
  no line view), uniq 0.13 → 0.10, grep `e` 0.17 → 0.15, awk 0.25 → 0.23,
  sort 0.66 → 0.62.
- **A pool string range must lie within the bytes that exist** (2026-09-16)
  — `resolve_string_bytes` bounded a pool range by the budget, so a pair a
  guest builds by hand could name a range past `string_pool_used`; the
  sanitized fuzz arm found it (with the v10 cases in the mix) as a memcpy
  whose source overlapped `string_concat`'s destination. Refused once, for
  every string slot, in both loaders; artifact identities advanced.
- **Context ABI v9: five handle operations emitted in line** (2026-09-16,
  owner decision, kotoba-native ADR 0084) — six data pointers at 288–328
  (the pair-used counter, the pair table, the validated flags, the
  vector-used counter, the vector table, the item arena), written once by
  the loader before the guest starts, through which kotoba-native ed534e3
  emits `pair-first` / `pair-second` (`string-byte-length`) /
  `vector-count` / `vector-at` / `vector-assoc!` as the range check, one
  table read and one access, failing with `udf` / `ud2` = the SIGILL the
  C twin raises. Searches, comparisons and concatenations stay host calls.
  `examples/inline-handles.kotoba` executes the inline path under the
  loader both ways in `jdk-free-native-conformance` (4590616 in range,
  SIGILL out of range) — and caught the first cut's clobbered value
  register on AArch64 before it landed. `string_compare_lines` resolves
  and validates a string once when both lines are in it. kotoba-verifier
  c657b65 admits version 9 and refuses a v8 table by name; artifact
  4082c9b pins the loader identities. Measured on org-ieee-sort's index
  merge sort over 33 MB: 0.77 s → **0.66 s** user (uutils 0.18,
  `/usr/bin/sort` 0.38).
- **Vector arenas as per-run budgets; `vector-item-limit` 2^24** (2026-09-16,
  owner decision) — `KEXE_VECTORS` / `KEXE_VECTOR_ITEMS` and
  `package-command --vectors` / `--vector-items` name the two vector
  arenas for one run (defaults the 4096 / 65536 they always were; mmap'd
  maxima 2^22 handles / 2^27 words, refused above before the guest
  starts), and the per-vector length the loader re-derives from
  `kotoba.kir.value/vector-item-limit` is 2^24 (osaho #93, the argument
  in its docstring: a vector is bounded again by each host's budget).
  `examples/vector-alloc-limit.kotoba` measures the limit at its boundary
  under an arena one word wider than it in `jdk-free-native-conformance`
  (16777216 admitted, 16777217 refused). What it buys: an index merge
  sort — `org-ieee-sort` keeps a vector of line offsets and orders the
  offsets in place — 33 MB in **0.77 s** where the text merge took 2.69
  (uutils 0.19). Two loader changes measured on it: `string_compare_lines`
  compares eight bytes at a time in one pass (differentially tested
  against the memchr/memcmp reference, 0 mismatches over 79,524 offset
  pairs; a tab below a newline is why memcmp alone cannot answer it), and
  `string_concat` validates its inputs so its result inherits validity
  (an accumulator started from a literal had made the write that read it
  re-scan every batch). artifact 92c35d4 pins both loader identities.
- **Context ABI v8: the two line heads as host slots** (2026-09-16) —
  `string-index-of-from` 272 (the first occurrence of a needle at or after
  a byte-offset boundary, ABSOLUTE, -1 when none: every line walk had been
  cutting a view — a handle — to search from an offset) and
  `string-compare-lines` 280 (byte order of the newline-terminated line of
  A at I against the line of B at J; a line ends at the first newline,
  excluded, or the end; the byte length names the empty line: sort's merge
  and uniq cut two views per comparison). The second is the first
  four-argument runtime call: kotoba-mir 2c4793d carries its fourth
  argument in r8 / x4, the loader's fifth C parameter, and
  `examples/line-slots.kotoba` executes it under the loader in
  `jdk-free-native-conformance` (231132) — so the convention is measured,
  not read. kotoba-gmir 790a729 / osaho 7dfafd7 / kotoba-sema b8b01d0
  (grammar resynced to kotoba-lang 72648a8, digest 9e0eca1e) /
  kotoba-native d2f1dca / kotoba-verifier 72ba0f4 / artifact 61f5d38.
  The write providers' decimal count is written by hand rather than
  `snprintf` — a third of a 100 ns write, and a write is one capability
  call per line in every line-oriented command. Fuzz harness reaches
  both; Windows loader in step.
- **Context ABI v7: the four text heads as host slots** (2026-09-16) —
  `string-compare` 240 (byte order over the common prefix, the shorter
  first: code point order for canonical UTF-8, answered by one memcmp),
  `string-fold-ascii` 248 (A–Z lowered into a fresh pool string, one byte
  to one byte so an offset into the folded text is the same offset into
  the original), `string-find-blank` 256 and `string-skip-blank` 264
  (space `\t` `\n` `\v` `\f` `\r`, FROM a boundary in [0, len]). These
  replace the per-code-point guest loops sort (comparison), grep `-i`
  (26-pass fold), wc / awk / cut (field walk) were paying for. kotoba-gmir
  2f4ee3a / kotoba-mir a51dbab name the arities and offsets, osaho
  1f07f39 answers the reference semantics, kotoba-sema 4422b1f types them
  (grammar resynced to kotoba-lang 9ecd9dbc, which now declares
  `arena-scope` and the four heads), kotoba-native dc853ff emits the
  slot calls, kotoba-verifier fb402bf admits version 7 and refuses a v6
  table by name. `examples/text-slots.kotoba` puts each head's answer in
  its own decimal place over the operands a wrong host gets wrong and is
  executed under the loader by `jdk-free-native-conformance` (21337441).
  Fuzz harness reaches all four; Windows loader in step; artifact
  ba2bd6e pins both loader identities.
- **memchr-first memmem behind `string-index-of`** (2026-09-16) — the
  POSIX loader's memmem shim called `memcmp` at every haystack offset, a
  function call per byte, sampled at 54% of a 33 MB sort whose merge asks
  for the next newline once per line per level. It is now `memchr` for
  the needle's first byte and one `memcmp` per candidate, the shape the
  Windows loader already had, and one definition on every platform. The
  same sort went from 10.96 s to 3.09 s user with no other change.
- **Context ABI v6: `(arena-scope body)`, the region reset** (2026-09-16,
  superproject ADR-2609160044) — `arena_enter` / `arena_leave` at 224 /
  232 push and pop the four arena marks (pairs, pool, vectors, vector
  items), so every handle and byte a scalar-typed body allocates is
  released when it returns. The safety argument is the type rule held by
  kotoba-sema 31826c1 and re-derived on shape by kotoba-verifier 8f6ee07;
  kotoba-native d259b18 (ADR 0083) emits the pair only as the head's
  lowering, osaho 1863a8d answers the identity. `examples/arena-scope.kotoba`
  runs the same 20,000-iteration loop both ways under the loader's DEFAULT
  budgets in `jdk-free-native-conformance`: scoped answers 200000, unscoped
  traps. The fuzz harness reaches the pair unpaired, so the depth-0 leave
  and the depth bound are fuzzed. Windows loader in step.
- **string-concat tail append** (2026-09-15) — when the first operand is
  the string pool's last allocation, `checked_string_concat` copies and
  charges only the second and answers a longer view of the same bytes
  (nothing an existing handle covers changes). A guest that keeps its
  accumulator at the tail and appends views to it now has an O(1)-per-byte
  string builder; `examples/tail-append.kotoba` (20,000 appends under a
  1 MiB pool) answers 200000 in `jdk-free-native-conformance` where the
  loader before it traps. Windows loader in step.
- **ABI v5: `string-index-of` is a host slot** (2026-09-15) — context
  offset 216, `checked_string_index_of` (memmem; an empty needle traps as
  in the reference interpreter), `kexe_context_v5`, every `checked_*`
  refusing any other version, the Windows loader in step (memchr +
  memcmp). kotoba-native 9a98c3e emits the call and rewrites
  `string-contains?` / `string-replace-all` onto it (its ADR 0082);
  kotoba-verifier a0d0799 admits version 5 with `:string-index-of-offset
  216` and refuses v4 by name; gmir 8e57296 / mir 1a6424c carry the arity
  and the offset. Measured before: a packaged grep at 75 ns/byte, SIGILL
  after 2 MB of a 3.3 MB file with the 4 Mi-handle arena spent one handle
  per byte. `examples/string-index-of.kotoba` executes the host's answer
  against the near-miss rows in `jdk-free-native-conformance`.
- **Buffered command output, CPU/wall budgets, larger arena ceilings**
  (2026-09-15) — the native loader buffers wire 37 (`:io/write`) in 64 KiB
  and flushes before every wire-39 diagnostic and on every exit path
  including a trap, so a count the wire answered is never a count of bytes
  that did not arrive. `KEXE_CPU_SECONDS` / `KEXE_WALL_SECONDS` (and
  `package-command.cljk --cpu-seconds / --wall-seconds`) turn the child's
  RLIMIT_CPU 1 s and alarm 3 s literals into budgets with unchanged
  defaults. `KEXE_PAIR_MAX` is 64 Mi handles and `KEXE_STRING_POOL_MAX`
  1 GiB (address space; defaults unchanged); `:fs/browse` has no entry-count
  bound beyond the string pool budget. `npm run test-package-command`
  measures the three behaviours in both directions; the unmodified loader
  fails two of its eight checks.
- **Explicit POSIX string SIMD** — checked native string equality retains its
  bounded-handle and canonical UTF-8 validation, then compares 16-byte chunks
  with NEON on AArch64 or SSE2 on x86-64. The loader identity, executor pin,
  dependency lock, assembly gate, and cross-ISA semantic vectors advance as
  one closure; Windows remains separately pinned and unchanged.
- **Multi-target ahead-of-time compilation** from a single `.kotoba` source
  pipeline (`source -> inert reader -> typed/effect HIR -> SSA-like KIR ->
  backend`) to `wasm32` / `wasm32-browser` / `wasm32-wasi`, `x86_64` (incl.
  `x86_64-windows`), `aarch64` (incl. `aarch64-android`, `aarch64-ios`,
  bare-metal `aarch64-aiueos-kernel-v1`), and `cljs` (KIR lowered to plain
  ClojureScript source), plus a restricted JavaScript/web target and a typed
  GPU accelerator KIR emitting WGSL, CUDA C, or Metal Shading Language.
- **Three independent safety gates** ahead of every backend: frontend
  admission (`kotoba.compiler.frontend` — subset/reader validation, forbidden
  heads), deny-by-default capability admission (`kotoba.compiler.admission`
  — capability calls fail closed unless explicitly allowed), and a
  structurally independent target verifier that decodes and re-checks every
  emitted instruction before an artifact is admitted, including against
  attacker-resealed KEXE containers.
- **Fuzzing infrastructure**: coverage- and sanitizer-guided (ASan/UBSan)
  fuzzing of the native loader and frontend parser, with corpus
  promotion/review tooling and CI coverage-regression gating
  (`scripts/fuzz-native.cljk`, `scripts/review-fuzz-corpus.cljk`).
- **nbb-native execution path**: `wasm32`/`wasm32-browser`/`wasm32-wasi`
  `compile`/`check` run entirely under `nbb` (ClojureScript on Node) with no
  JVM process spawned, sharing `.cljc` source with the JVM-compat path used
  by every other target and CLI subcommand.
- Signed, receipted execution evidence (Ed25519 artifact admission,
  executor-attested run receipts, reproducible platform coverage snapshots)
  and a supervised W^X loader on native targets (Linux seccomp sandboxing,
  macOS sandboxing, Windows restricted-token supervision).
- **Bounded substring search and case fold** (`string-contains?`,
  `string-fold-case`, ADR 0050): compose for case-insensitive substring
  search across the reference evaluator, restricted JavaScript, and typed
  Wasm. Not extended to the native (`aarch64`/`x86_64`) or `cljs-kotoba-v1`
  backends, matching `string-replace-all`'s existing scope.

## History (summarized from `git log`, not entry-by-entry)

### 2026-07-11 — Bootstrap: verified multi-target compiler core

- Multi-target compiler bootstrapped with wasm32, x86-64, and AArch64
  backends, each executing fuel-bounded runtime KIR under a supervised W^X
  loader.
- Deny-by-default capability admission and Ed25519 artifact admission added;
  executor-attested run receipts introduced.
- Linux native execution sandboxed with seccomp; native loader fuzzing
  (coverage + ASan/UBSan) and frontend fuzzing set up.
- Compiler exposed through `kotoba -M`; safety gates verified in CI.

### 2026-07-12 — Windows target, GPU kernels, browser host

- `x86_64-windows-kotoba-v1` sealed target added: verified KEXE execution
  under a Windows W^X supervisor with restricted impersonation tokens and
  owner ACLs on private outputs.
- Typed GPU accelerator KIR added, lowering bounded f32 kernels to WGSL,
  CUDA C, and Metal Shading Language.
- Deny-by-default browser Wasm host added, isolated in a closed worker host;
  browser Wasm matrix testing across three engines, including branded Safari
  conformance attestation.
- Reproducible, signed platform coverage reporting added
  (`bin/kotoba -M coverage`).
- Security gates migrated from babashka to nbb.

### 2026-07-13 — Mobile targets, per-architecture fuzz floors

- Hardened Android AArch64 NDK cross-build host added
  (`aarch64-android`).
- Verified iOS code packaged as a static AOT archive (`aarch64-ios`).
- Native fuzz coverage floors bound per architecture.

### 2026-07-14 — cljs backend, aiueos freestanding targets, language growth

- New `cljs` backend added (ADR-2607151500): KIR lowered to plain
  ClojureScript source text rather than machine code or a Wasm binary,
  including a `cap-call` host-dispatcher mechanism and a loud (not silent)
  arithmetic-overflow guard.
- `aiueos` freestanding kernel target contracts added; freestanding ELF64
  kernels and PE32+ EFI firmware packaging introduced.
- Language surface grew: `and`/`or`/`when`, keyword and map literals,
  `get`/`assoc`, destructuring, vector-as-data, and `loop`/`recur`
  (ADR-2607150000).

### 2026-07-15 — aiueos kernel export series

- A long series of small, individually-reviewed `aiueos` kernel exports
  landed (capability/journal/registry/PCI/syscall/storage planners and
  validators), each behind its own PR.
- A silent-`"nil"`-output bug in `compile --target cljs-kotoba-v1` fixed.

### 2026-07-16 — nbb-native wasm32 path, UEFI loader, iOS Simulator, x86 tail-call safety

- nbb-native `compile`/`check` path for `wasm32`/`wasm32-browser`/
  `wasm32-wasi` targets landed: no JVM process spawned for that path (#35).
- Embedded Kotoba kernel UEFI loader packaged; UEFI memory map wired into
  the kernel; kernel segment admission hardened.
- Real iOS Simulator execution of compiled `.kotoba` code added (no
  hardware/signing required) (#48).
- x86-64 tail recursion made stack-safe; tail jumps restricted to true tail
  positions.
- `aiueos` user-process ELF target, mediated user runtime ABI, and process/
  scheduler planner exports continued landing behind individual PRs.

### 2026-07-17 — Bare-metal AArch64 kernel target, `do` form, Kotoba Script backend

- `aarch64-aiueos-kernel-v1` bare-metal AArch64 kernel target added, with
  bounded `kernel-load-u32`/`kernel-store-u32` MMIO intrinsics.
- `do` sequencing form (ordered side effects, evaluated once) added to the
  language.
- Restricted Kotoba Script backend added, with a Java 17-compatible
  verifier (#49).
- Frontend admission extended: bounded namespace and function docstrings
  (#50, #51), closed top-level data constants (#52), capability-safe module
  exports (#53).

### 2026-07-18 — Web target typed strings, module linking, supply-chain sealing

- Explicit web library modules and bounded typed strings for the Kotoba web
  target added (#54, #55).
- Frontend hardened further: multi-body `when` and a catalog of forbidden
  heads (maturity P0/L2).
- Closed Kotoba module linking and embedded module-graph seals in ESM
  artifacts added (#57, #59).
- Aggregate project syntax and literals bounded (#60); verified
  supply-chain identity sealed (#61) — most recent commit at the time of
  writing.
