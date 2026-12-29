# What a program may touch

A Kotoba program reaches the outside world only through capability calls: files, the network, the clock, other programs,
standard output. The compiler sees every one of them, so it can say before a program runs what the program may touch
(KOTOBA-1079).

## The list

| Command | Prints |
| --- | --- |
| `amu check FILE` | `ok`. For each capability `amu run` does not grant: `:net/dial is used in chart.kotoba, line 14. amu run does not grant it.` |
| `amu check FILE --capabilities` | the full list, also the granted ones: `NAME FILE:LINE:COLUMN`, one per line, ordered by name. Nothing for a program that uses none. |

Both take `--source-path DIR` and `--source-lock FILE` where the entry supports several files, and then cover the whole
program. A capability that is used in several places is listed once, with one place: the first use in the file you named,
or, when only libraries use it, the first use in the library that is required first.

`amu run` grants `:io/write`, `:io/write-error`, `:cli/args` and `:io/read` (standard input). `:fs/read` and `:fs/write` are
allowed for the paths given with `--allow-read` and `--allow-write` ([small tools](small-tools.md)).

## The limit

`(:capabilities [...])` in the file you start is the limit for the whole program, every library included. `check`,
`compile`, `compile-dev` and `run` refuse a program that goes beyond it (E2176, with file, line and column of the use), and
a refused `compile` writes nothing. `(:capabilities [])` allows nothing. In a library the clause limits that library.
A file without the clause has no limit.

The clause is a limit, not a request: listing a capability does not make `amu run` grant it. A name that is not a
capability is refused (E2185), so a spelling mistake cannot pass for a limit.

Write the limit as the clause `(:capabilities [...])` in the `ns` form. In a program of several files,
`{:kotoba/capabilities [...]}` in the attribute map of the `ns` form means the same; `compile` and `run` of a single file refuse
an attribute map. Nothing else is a limit. The compiler refuses the likely mistakes: a key with "capabilit" in its name in
metadata (`^{:capabilities [...]}`) or in the attribute map (E2186), and any other unknown `:kotoba/` key there (E6007). It
cannot recognise every misspelling: `^{:caps []}` is ordinary metadata and limits nothing. `amu check FILE --capabilities` shows what
the program uses; a refusal is the proof that a limit counts. A comment ends at LF or CR only: a clause after another
character that your editor shows as a new line (U+2028, U+0085) is still part of the comment.

## What counts

The list is made from the text of the program, not from one run of it.

- Code that is never called is listed and counts for the limit: an unused function, a branch that is never taken, a method
  nobody calls.
- A capability behind a function value, a protocol method, a multimethod, a generic, a handler or a template is listed at
  the place where the call is written.
- There is no way to load code while a program runs, and no function value enters a program from outside: `main` takes no
  arguments and an exported function takes only integers. So the list has no unknown part. If the language gets such a way,
  the list has to end with a line that says it is not complete.

## What the list does not cover

- **Other programs.** `:process/spawn` starts a program that is not written in Kotoba or was compiled separately. The list
  shows `:process/spawn`; it cannot show what the started program does.
- **Which file, which address.** The list says `:fs/app-data` or `:net/dial`, not the path or the host. Those are fixed by
  the grant when the program runs.
- **A compiled program you received.** The list needs the sources.

## When a program is stopped

A program that asks for a capability it was not given stops, and `amu run` says which one:

```
program stopped: it asked for :net/dial, which is not allowed
```

The exit code is 126, on macOS, Linux and in a browser; a program that stops for any other reason ends with 120. The program
prints the sentence itself, so a compiled program says the same. On Linux two lines for tools (`KEXE_CAP`, `KEXE_TRAP`) stand
before it.
