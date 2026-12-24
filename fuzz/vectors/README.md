# Random tests of vectors that change in place

Both programs write random Kotoba programs and work out the answers with Python lists: `vector-assoc!` changes the list
itself, every other operation makes a new one. The model knows nothing of the compiler's analysis (seed/30 `lw-ow-`).

```sh
python3 fuzz/vectors/statements.py COMPILER FROM TO JOBS [KIND]   # long programs: helpers, recursion, holders, scopes, loops
python3 fuzz/vectors/functions.py COMPILER FROM TO JOBS [KIND]    # 60 short functions per program; prints the one that is wrong
```

- FROM and TO are seeds. KIND: `static` (Linux compiler, the default), `mod` (the same with two modules), `mac` and `amumod`
  (the public command, one and two modules, on macOS or Linux), `wasm` (the public command and `wasmtime`).
- `ok` agreed, `WRONG` did not, `REF` the compiler refuses the program (`SHOW=1` prints it), `BIG` left out as too long.
- A test of a rule of the analysis: break the rule, build the compiler, run both. Some rules need the fixed programs in
  `fuzz/differential/cases` and `cases-modules`, because these generators do not reach them.
