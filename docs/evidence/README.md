# Measurement records

Each folder here holds the record of one measurement or one check: what was run,
on what, and what came out. Start with the `README.md` in the folder.

## Where are the big files?

Raw output and archives made up most of this repository: a fresh copy was 1.2 GB.
They were moved out of the working tree in December 2026. **Nothing was lost.** Every file is
still in the Git history, and every link that names a commit still works.

A folder that lost files has a `REMOVED.tsv`. It has one line for each file, with
the path, the size in bytes, the SHA-256 and a link to the commit that has it.

Get one file or a whole folder back, at its old path, from the top of the repository:

```sh
python3 scripts/evidence.py fetch docs/evidence/same-algo-m104-20261015/previous-bootstrap.bin
python3 scripts/evidence.py fetch docs/evidence/same-algo-m104-20261015
```

The program compares the size and the SHA-256 of each file before it writes it, and
stops with an error if they differ. `python3 scripts/evidence.py list docs/evidence/gpu` shows what was
moved out of a folder. `python3 scripts/evidence.py clean` deletes the fetched copies again.
Do not commit fetched copies.

Some folders have their own `verify.py` or `SHA256SUMS` that covers the raw files too.
Fetch the folder first, then run them.

What was moved out: captured program output (`.stdout`, `.stderr`, `.err`), text logs and
archives above 10 kB, and other files above 20 kB. What stayed: every `.md` file, and
files that a script, a test or another document in the repository reads or links to. A few
of those were very large; the scripts that need them fetch them.

## Adding a new record

Commit a `README.md` and a small summary, for example a JSON file with the numbers.
Keep the raw output out. A check on every pull request fails when a file is larger than
100 kB or when the whole tree grows above 150 MB.

If the raw data has to be kept, put it next to the summary, commit it, and then move it out in a
second commit of the same pull request:

```sh
python3 scripts/evidence.py retire HEAD docs/evidence/my-record/raw-output.txt.gz
git add -A docs/evidence
git commit
```

This keeps the file in the history, where `fetch` finds it, and out of everybody's
working copy. It still makes the full history larger, so compress it and leave out what nobody will read.
Pull requests here are merged with a merge commit; the link would break if the commits were squashed.
