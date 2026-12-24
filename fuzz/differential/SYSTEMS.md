# One program, four systems

`systems.py` makes random programs, runs each on Linux x86-64, Linux ARM64, Wasm and JS, and reports every program whose
answers differ, or whose answer is not the known one. A difference is a bug in at least one of the systems (ADR 0429).

```
python3 fuzz/differential/systems.py --compiler F --generator fixed,documents,names,mix --count 200 --jobs 8
```

- `--compiler`: the low-level Linux compiler (`amu` built from `seed/FULL-MANIFEST`).
- `--arm-compiler`, `--arm-run qemu-aarch64-static`: ARM64 programs on an x86-64 machine. qemu has no seccomp, so it needs a
  test compiler whose ARM start code does not ask for it.
- `fixed` has known answers; `names` defines each library name in a program; `documents`, `mix` and `loops` are random;
  `nested` reads, prints and compares deep and wide documents with a time limit.
  `general`, `vector`, `trap` and `diamond` are the generators in `gen.py`.
- `--keep DIR` keeps the programs that differ. The same `--seed` makes the same programs.

`entry.py` checks that every route (`check`, `compile`, `run`, single file, project, public Linux command) answers a right
or wrong `main` with the same sentence.

`stops.py` runs programs that stop and compares the sentence that says why (ADR 0430): on Linux, Wasm and JS with `--compiler`, on
macOS with `--macos bin/amu`. It also compares the two copies of the table of sentences.
`--traps N --seed S` adds N random programs of the generator `trap`: a stop must have the same sentence everywhere.
