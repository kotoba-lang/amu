# Helping with Amu

Thank you for looking. This page takes you from nothing to a pull request. We ran
every command here on a Mac with an empty home folder and in an empty Ubuntu 24.04
container. The times are from that run, on 25 December 2026.

New here? Pick an issue with the label
[good first issue](https://github.com/kotoba-lang/amu/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22good%20first%20issue%22).
None of them needs a change in the compiler itself. You can also
[try Kotoba in the browser](https://kotoba-lang.org/play/) first; there is nothing to install.

## 1. What you need

- An Apple Silicon Mac, or Linux on x86-64. Nothing else can run the compiler today.
- Git and Python 3.9 or newer. On a Mac, `xcode-select --install` gives you both.

You do not need a C compiler, Java or Node. The compiler is written in Kotoba, and the
repository contains it ready to run.

## 2. Get the code

```sh
git clone --depth 1 https://github.com/kotoba-lang/amu.git
cd amu
```

| | |
| --- | --- |
| Download | about 30 MB |
| Files on disk | 121 MB in 19,200 files (150 to 160 MB of disk space) |
| Time | 6 seconds on a fast line |

`--depth 1` leaves out the history. The full history is about 2.2 GB, and you do not need it to
make a change.

## 3. Run a program

On a Mac:

```sh
bin/amu check examples/foundation-starter/hello.kotoba
bin/amu run examples/foundation-starter/hello.kotoba
```

This prints `ok` and `42`, in about one second each.

On Linux you compile first, and then run the result. The compiler reads and writes only inside the
folder you name in `KEXE_CAP_RESOURCES_35`:

```sh
mkdir ~/amu-build
export KEXE_ALLOW=35,37,38,39 KEXE_CAP_RESOURCES_35="$HOME/amu-build" KEXE_STACK_BYTES=8388608

cp examples/foundation-starter/hello.kotoba ~/amu-build/
bin/x86_64-linux/amu compile ~/amu-build/hello.kotoba --output ~/amu-build/hello --format static
chmod +x ~/amu-build/hello
KEXE_ALLOW=- KEXE_FUEL=1000000 KEXE_STRUCTURED_REPORT=1 ~/amu-build/hello
```

The last line prints a report with `:result 42`. Give the options in the order shown.

## 4. Make a small change

A new example program is a good start. Save this as `examples/gcd.kotoba`:

```clojure
;; Greatest common divisor. Prints 21.
(ns gcd (:export [main]))

(defn gcd [a :i64 b :i64] :i64
  (if (= b 0) a (gcd b (mod a b))))

(defn main [] :i64 (gcd 252 105))
```

Run it as in step 3. Then run the check that every pull request has to pass first:

```sh
python3 scripts/evidence.py check
```

It takes less than a second and stops files above 100 kB. Results of measurements
belong in `docs/evidence`; its [README](docs/evidence/README.md) says what to do with large files.

Which checks matter depends on what you change:

| You change | Run |
| --- | --- |
| a document | the commands in it, if it has any |
| a program in `examples/` | the program, on the system you have |
| a script in `scripts/` | the test next to it: `python3 scripts/test_evidence.py` for `scripts/evidence.py`, for example |
| the compiler, `seed/` | section 6 |

## 5. Open a pull request

Fork the repository on GitHub, then:

```sh
git switch -c gcd-example
git add examples/gcd.kotoba
git commit -m "examples: greatest common divisor"
git push https://github.com/YOUR-NAME/amu.git gcd-example
```

GitHub then shows a button to open the pull request. Say in it what you ran and what came out,
also when something failed. One subject for each pull request.

What happens next:

- For your first pull request, a maintainer has to allow the checks to start.
- A change that touches only documents finishes in a few minutes. Any other change
  runs the full set of about 60 checks. That took 36 minutes on 24 December, and it takes longer when
  many changes are waiting.
- When everything is green, a maintainer adds it to a queue, and the queue merges it. You do not have
  to update your branch when `main` moves. Please do not force-push after a review has started.

Your contribution is under the [Apache License 2.0](LICENSE), like the rest. There is nothing to sign.

## 6. Changing the compiler

This is the hard part, and you should know why before you start.

The compiler is the folder `seed/`: files in Kotoba, compiled by the compiler that they describe. The
repository also contains the finished compiler programs, and files that record the SHA-256 of
every source file and every program. **When you change one line in `seed/`, 16 of
these files are out of date**, and the checks fail until they are made again.

**Try a change (Linux, 3 seconds).** With the settings from step 3, this builds a
compiler from your sources:

```sh
grep -v '^#' seed/FULL-MANIFEST | while read -r f; do cat "$f"; echo; done > ~/amu-build/compiler.kotoba
bin/amu-linux-x86_64 compile ~/amu-build/compiler.kotoba --target x86_64-linux --output ~/amu-build/amu1 --format static
chmod +x ~/amu-build/amu1
```

Without a change, `cmp ~/amu-build/amu1 bin/amu-linux-x86_64` finds no difference: the
compiler builds itself, byte for byte. With a change, build once more with `~/amu-build/amu1` in place
of `bin/amu-linux-x86_64`, and compile your test programs with that second one.

**Make the recorded files again (Apple Silicon Mac only).** The tool for it runs on
Python 3.10 or newer, which `brew install python@3.12` gives you:

```sh
python3.12 -m venv ~/amu-venv
~/amu-venv/bin/pip install basilisp==0.5.1
export PATH="$HOME/amu-venv/bin:$PATH"

basilisp run -p scripts/seed scripts/seed/repin-all-pins.cljc
git status
```

For a one-line change this took 7 minutes on a Mac mini (M4, 16 GB) and rewrote 16 files. It ends with
`PASS_ALL_PINS_FIXED_POINT`. Do not run `amu` for anything else in the meantime: one of the
steps looks for temporary folders that were left behind, and it stopped when we ran two programs at once.

Commit your change and the files it made together, with `git commit -a`. If `main` has changed them too, do not
resolve the conflict by hand. Run this instead; it merges and makes them again:

```sh
git fetch --unshallow --filter=blob:none origin main
basilisp run -p scripts/seed scripts/seed/repin-all-pins.cljc -- --merge origin/main
```

The merge needs the list of older commits. The first line gets it without the old files, 8 MB in 2 seconds.
Later, `git fetch origin main` is enough.

**No Mac?** Open the pull request with only your change in `seed/`, and say that the recorded files are
missing. A maintainer makes them. The checks stay red until then, and that is fine.

Before a larger change in `seed/`, open an issue and describe it. Other people may be working on the
same files, and these changes have to be merged one after another.

## Questions and problems

[Open an issue](https://github.com/kotoba-lang/amu/issues/new) with the version or commit, what you ran,
what you expected and what happened. For a security problem, do not open an issue; follow the
[security policy](https://github.com/kotoba-lang/.github/blob/main/SECURITY.md).
