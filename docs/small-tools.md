# Write a small tool

A small tool reads standard input or a file, prints, and ends with an exit code. It works the same on macOS (Apple
silicon) and Linux x86-64, by `amu run` and compiled (KOTOBA-1073). The example is
[`wc.kotoba`](../seed/tests/small-tools/wc.kotoba): 18 lines that count lines, words and bytes.
Three larger ones are in [`examples/tools`](../examples/tools).

```console
$ cat words.txt | amu run wc.kotoba
$ amu run wc.kotoba --allow-read words.txt -- words.txt
$ amu compile wc.kotoba -o wc
$ ./wc --allow-read words.txt -- words.txt
```

## The names

None of them needs a `:require`. A program that defines a function with one of these names keeps its own.

| Write | Gives |
| --- | --- |
| `(slurp *in*)` | all of standard input, a `:string` |
| `(read-line)` | the next line without its end, `[:option :string]`; none at the end of the input |
| `(read-input n)` | at most `n` bytes of standard input, up to 3 more to finish a character; `""` at the end |
| `(slurp path)` | the text of a file |
| `(read-part path offset n)` | at most `n` bytes of a file from `offset`; `""` after the end |
| `(spit path text)` | writes a file, new or existing; `(spit path text :append true)` adds at the end |
| `(try-slurp path)` | `[:result :string :string]`: the text, or the sentence that says what went wrong |
| `(try-spit path text)` | `[:result :i64 :string]` |
| `*command-line-args*` | the arguments, `[:list :string]` |
| `(eprintln ...)`, `(eprint ...)` | like `println` and `print`, to standard error |

`slurp`, `spit`, `read-line` and `*command-line-args*` mean what they mean in Clojure. Differences: a file name is always
a path, never a URL; `read-line` gives an option instead of `nil`. `read-input`, `read-part`, `try-slurp`, `try-spit`,
`eprint` and `eprintln` do not exist in Clojure.

## A command

`(ns wc (:command main))` says that the program is a command: only its own output is printed, and the value of `main` is
the exit code (0 to 255; any other value gives 255). Without the clause nothing changes: `amu run` prints the value of
`main`.

`amu run` stops a program after 5 seconds of processor time, exit code 124. Waiting for input does not count.
`--time-limit SECONDS` (1 to 86400) changes the limit. A compiled program has no limit.

When `amu run` gets `TERM`, `INT` or `HUP`, the program gets it too, and amu removes its private folder. `KILL` cannot be
passed on: on macOS the program then goes on until its time is over, and the folder `/private/tmp/amu-*` stays.
On macOS `amu run` takes up to 16,000 words; a compiled program and Linux take what the system allows.

## Files: the person who runs the program decides

A program can read and write no file until the person who runs it names it. One profile is different: a tool that its author
compiled for macOS with `--runtime-profile amu-command-fs35` or `amu-program-fs35` can also use the folder that is open as
descriptor 3 when it starts, without a word ([see below](#one-profile-is-different)). For every other tool:

- `--allow-read PATH` and `--allow-write PATH`, each as often as needed, up to 64 together. PATH is a file, or a directory
  with everything below it. Reading and writing are separate. A new file can be named for writing.
- `amu run` takes the options before `--`; what follows `--` belongs to the program.
- **A compiled tool takes the same two options itself**, in front of `--`. Whoever receives the executable therefore
  decides, on each run, which files it may use. Without options it can use none, and the author cannot build a path into
  it; the profile above is the one exception. `--` is required between an option and the arguments of the program, so an
  argument that merely looks like an option is not taken for a grant; with no arguments it can be left out.
- `--allow-read=PATH` means the same as `--allow-read PATH`.
- `--` always ends the options and is never the value of one. An option without a value, or with an empty one, is refused.
  No word that starts with `--` is a value: a file whose name is `--` is written `./--` or `--allow-read=--`.
- The shell replaces `*` by file names before `amu` sees them, and a name such as `--allow-write=.` then reads like an
  option. Write `./*`, or put the names after `--`.

Allow writing to a folder with care: whoever gets `--allow-write` for a folder can change every script and every settings
file in it, which you or another program may run or read later. Never allow writing to the folder where `amu` keeps its
cache (`~/Library/Caches/amu` on macOS, or the one given with `--cache-dir`).

Refused, also when the program asks for it by another name: a path outside the grant, a path with `..`, and a link that
leads outside or anywhere else inside the grant. A link that the person names in the option itself is followed; when several
options match, the one that names the most of the path counts, in any order. Only regular files are read and written, no devices or pipes. A hard link inside a granted directory is a file of that directory.

`spit` writes a new file beside the old one and renames it, so a failure leaves the old text. There are two exceptions:
`:append`, and a file that was granted by its own name. There the directory is not granted, the text goes into the file
itself, and a full disk can leave it incomplete. The new file has the permissions of the old one, but it belongs to the user
who runs the program. When it also belongs to another group than the old one, that group and everybody else
get only the rights that both had. Access lists and extended attributes of macOS are not copied.
A folder that is moved or replaced while the program runs stays the folder it was at the start: the program goes on in the
moved one. A file that is allowed by its own name, and not through its folder, stays the file it was when the program started, even when
another program puts a new one in its place. A program that is killed while it writes can leave its
new file, `.kotoba-NUMBER-NUMBER.tmp`, in the folder.

### What protects you

The checks above are made by the runtime that Amu puts into every tool. On Linux the kernel also limits which
system calls the process can make. On macOS there is no such second barrier in this version. The protection covers
programs that Amu built; it says nothing about an executable of unknown origin, which can do anything your user can.

### One profile is different

A program can be compiled with a profile for the older capability `:fs/app-data` as well (`--runtime-profile` with `fs35`).
It means one folder, which is handed over in another way. On macOS it is descriptor 3: `./program 3<folder`. The program can
read and write below that folder, and no sentence and no option tells the person who starts it. A shell opens no descriptor
3 by itself, but a program that starts the tool can leave one open. If you did not compile the tool yourself, start it with
`3<&-`, which closes it. An explicit option is proposed in [amu#2031](https://github.com/kotoba-lang/amu/issues/2031).
On Linux the folder is given by the environment (`KEXE_ALLOW` and `KEXE_CAP_RESOURCES_35`, for a program without such a profile too). So whoever controls the
environment of a compiled program on Linux can give it that folder. `amu run` passes none of this on. `--allow-read` and `--allow-write` never open anything for it.

## When something is refused

One sentence on standard error, the same on both systems. Exit code 126: not allowed. 1: something is wrong with the file
or the input. 2: the options are wrong. 124: the time is over. 120: the program did something impossible, such as a division by zero
([ADR 0430](adr/0430-a-stop-says-why.md)). On Linux two lines for machines (`KEXE_CAP`, `KEXE_TRAP`) can come before
the sentence.

```
program stopped: it asked to read notes.txt, which is not allowed. To allow it, start it with --allow-read notes.txt -- before its arguments
program stopped: it asked to read other.txt, which is not allowed. To allow it, add --allow-read other.txt
program stopped: notes.txt does not exist
program stopped: notes is a directory, not a file
program stopped: photo.jpg is not UTF-8 text
program stopped: it asked for :net/dial, which is not allowed
program stopped: its output cannot be written: the disk is full
program stopped: it used 5 seconds of processor time. To allow more, add --time-limit 60
```

Input or output that is not ready is waited for, also when another program has set it to answer at once instead
(`O_NONBLOCK`). Programs that use none of the names on this page do not do that yet
([amu#2032](https://github.com/kotoba-lang/amu/issues/2032)).
`amu run ./wc`, with a program that is compiled already, works on macOS only; on Linux start it as `./wc`.

`amu check` lists the files permission with the line where it is used. `amu compile` refuses a program that asks for a
capability a compiled program cannot have on this system, and names it.

## Limits

| What | Limit |
| --- | --- |
| one `slurp`, one line, one `spit` | 64 MiB |
| all text a program reads or builds in one run | 256 MiB |
| lines by `read-line` in one run | about 3.3 million on Linux, more than 5 million on macOS |

Memory a program has used is not given back before it ends, so the last two are totals, also when the text is read in
pieces: an input of 1 GiB does not fit yet. Automatic release of memory (amu#1991) is needed for that. When the table of
lines is full, the program stops with `out of memory`. That table also counts other calls that make or take text, so a loop
that reads or writes a file some 300,000 to 2 million times ends in the same way. On Linux one
argument can be about 50,000 bytes long.

Go through a long list with `(nth xs i)`: `(recur (rest xs))` copies the list each time, and 20,000 items need 1.5 GB
([amu#2037](https://github.com/kotoba-lang/amu/issues/2037)). On macOS `conj` and `string-split` copy the list for every item
as well, so a text of more than about 16,000 lines cannot be split there until
[amu#2018](https://github.com/kotoba-lang/amu/pull/2018) is in. A program cannot list a folder yet
([amu#2040](https://github.com/kotoba-lang/amu/issues/2040)).

Text is UTF-8; other bytes are refused. `wc.kotoba` separates words at ASCII white space only, so it can differ from the
system's `wc` for a text with, for example, no-break spaces.

A small tool cannot be compiled with `--target wasm32-wasi` yet: a Wasm program has no standard input, no files and no exit
code of its own. `amu compile` says which of these the program asks for. `--target x86_64-linux` works on macOS as well.

## How it is made

- Requests go through two capabilities, `:fs/read` (48) and `:fs/write` (49), and the existing `:io/read` (41) and
  `:io/write-error`. The permission check is in the runtime, not in the library functions, so `typed-cap-call` gives a
  program nothing more.
- A program that uses none of the new names compiles to the same bytes as before.
- On macOS the runtime of a tool is a position-independent block (`tool-runtime`, `seed/80`) that the packager puts behind
  the program.
- The tests are one table for both systems: `scripts/seed/check-small-tools.cljc`.

The four choices were scored with design-default@2026-12-18.2: options `--allow-read` and `--allow-write` 140 (named
arguments 138, one `--dir` 111, an open descriptor 75); the same options with a required `--` for a compiled tool 143
(optional `--` 139, environment 108, fixed when compiled 93); `(:command main)` in the `ns` form 140 (next 111);
processor time with an option 137 (next 129).
