# Random tests for maps and sets of every size

`model.py` writes programs that change maps and sets at random and works out the same steps with Python's `dict` and
`set`. It compares the results, also of old versions that are read again after many changes, and of the same content
built in another order. Sizes: 0 to 5, 30 to 34, those around the splits and joins of the tree, and up to 1,000. Keys:
ascending, descending, random, equal prefixes, empty strings, negative, smallest and largest integer.

```sh
python3 fuzz/maps/model.py --compiler bin/amu-linux-x86_64 --seed 0 --count 100      # Linux
python3 fuzz/maps/model.py --compiler C --packager P --target macos --count 100      # macOS; compiler root and packager
python3 fuzz/maps/model.py --compiler bin/amu-linux-x86_64 --target wasm --node NODE --count 100
```

- `large.py` takes the same options: fewer programs, up to 100,000 keys and 300,000 changes each.
- `literals.py COMPILER [linux|wasm|macos] [NODE|PACKAGER] [COUNT] [SEED]`: maps and sets written out in the source, with
  computed keys in any order, the same item twice in a set, and the same key twice in a map (the program stops).
- `strings.py COMPILER [linux|arm|wasm|macos] [RUN|NODE|PACKAGER] [COUNT] [SEED]`: `string-compare`, which finds the place of
  every string key, against Python.
- `aliasing.py --new C [--old OLD] [--runner R | --packager P --old-packager OP --target macos]`: adversarial aliasing
  checks for in-place map updates across all 9 ownership cases (returns, `recur`/`if`/later-arg reuse, containers,
  duplicate params/names, `OP-FADDR` fn values, non-tail recursion, multi-file export, `keys`/`count`/`equal`, and
  `arena-scope`), comparing expected answers, the new compiler, and the older copying compiler.
- `faults.py TREE COMPILER` puts one wrong change into each part of the implementation and shows whether a test
  notices it. A change of this code should keep every line at `noticed`.
- `projects.py` builds small projects in which a map or set crosses a module border, also into a module that never
  changes one. `python3 fuzz/maps/projects.py bin/amu-linux-x86_64 seed/x86_64-kx64-runner.kotoba`
- `../differential/cases/large-map-*` are fixed programs for what random ones rarely reach.

Not covered: random projects, and running out of vectors.
