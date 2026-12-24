# ADR-0429: a program gives one answer on every system

- Status: **accepted** (2026-12-25)
- Tracking: KOTOBA-1080 (parent KOTOBA-1066); amu#1894, amu#1915; KOTOBA-977
- Follows: ADR 0395, ADR 0398 (conversion to an integer), ADR 0413 (Wasm floats)

## Context

A check of v0.1.0-preview.2 found programs that gave another answer, or another refusal, on Linux x86-64 than on macOS,
and documents whose equality depended on the order in which they were written.

## Decisions

1. **f64 to integer stops on x86-64.** `f64-to-i64-truncating` of NaN or of a value outside [-2^63, 2^63) is a stop, as on
   aarch64 and Wasm. The saturation in `seed/70` came from the first float work (2026-10-22) and copied what `fcvtzs` did
   at that time; ADR 0398 changed aarch64 later and x86-64 was left behind. No program in the repositories relied on the
   old numbers, only a fixture asserted them, so no saturating operation is added.
   The check is one compare and one branch that is never taken in a correct program.
2. **A document has one canonical text.** `document-edn-read` checks its input, writes numbers and strings in one way and
   puts map entries and set members in the order the constructors use. A document is a string of that text, so equality,
   `document-get`, `document-contains`, set membership, sorting and `document-sha256` all follow. Equal documents print alike, but
   for one thing: an f64 keeps its spelling, so `1.0`, `1.00` and `1e0` are equal, have the same hash, and print as they were
   written. A program that prints a set or map it has read, or reads it by position, sees this order. Input that is not one
   well-formed document stops: open or crossed brackets, a second form, a duplicate key or member, a number outside
   i64, an unknown escape or tag.
3. **The library keeps its own names.** The library text the compiler adds to a program shares its symbol table. A program
   that defined `inc`, `first` or `not=` replaced the one the library calls. The text is now marked, and inside the marks
   a name means the library's definition. Defining `true`, `false` or `nil` is refused with file and line (E2001).
   The other way round, a name that a program binds itself wins over a form of the language that goes by its name: a parameter,
   a `let`, a loop variable or a function called `min`, `==`, `println`, `inc` or `str` is the program's own
   (`ck-nm-own`, `scripts/seed/check-name-shadowing.cljc`). Before, a call of a parameter `inc` added 1 without a message.
   The same holds for a local called `-`, `->`, `when`, `case`, `doseq`, `if-let` or another form that is rewritten by its
   name. The core forms `if`, `let`, `loop`, `cond`, `and`, `or`, `not`, `throw`, `quote`, `recur` and `handle`, and a top-level
   definition of an operator such as `-` or of a built-in such as `vector-at`, are not covered: a program that calls its own
   function of that name is refused with file and line, or the name is the program's own; it never gets another answer.
4. **One rule for `main`.** `main` is an exported `(defn main [] :i64 ..)`. Every route that makes a program checks it with
   the same function and prints the same sentence (`drv-main-shape`): single file and project, macOS, Linux x86-64 and
   ARM64, Wasm and JS. `check` applies it when a function named `main` is exported; a library without one is good. The
   low-level compiler asks for it with `--entry-main`, because it also builds libraries and kernel objects.
5. **Other exports do not stop a Linux program.** Linux refused every program with a second exported function (E7102), also
   when no `:export` clause was written, because then each `defn` is an export.

## Evidence

- `fuzz/differential/systems.py` runs one program on Linux x86-64, Linux ARM64, Wasm and JS and compares the answers.
- `--generator fixed`: 113 programs with known answers. Preview.2 gave another answer for 70 of them.
- `--generator documents`: 150 programs with 12 random documents each. `--generator names`: each library name defined by a
  program in four shapes. `--generator mix`: 1,200 random programs over integers, conversions, strings, vectors,
  documents, records and closures.
- `fuzz/differential/entry.py`: 204 checks of right and wrong forms of `main` on each route. Preview.2 fails 39 of them.
- `--generator names`: 2,444 programs, no difference between the four systems.
- All `.kotoba` programs of the repository, before and after: no program changed its result, except two fixtures that
  asserted the old saturation and are corrected here. Programs with several exports that Linux refused now run.
- Cost of decision 1, 200,000,000 conversions in a loop on `gad`: 2.88 s before, 2.89 s after (median of 9).
- Cost of decision 2, reading 1 MB: 0.08 s before, 0.2 s after when the input is already in order, 0.54 s when it is not.

## Consequences

- A Linux program that converted NaN or a huge number got 0 or a limit and now stops.
- A program that read a malformed document and never looked at the broken part now stops at the read.
