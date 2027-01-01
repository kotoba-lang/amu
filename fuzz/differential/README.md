# Differential test of the compiled result

`gen.py` writes random programs and works out their results without using the compiler. `run.py` compiles and runs each
program and compares. It checks results, not speed, and it only finds errors in the constructs it generates.

```sh
# Linux x86-64
python3 fuzz/differential/run.py --compiler bin/amu-linux-x86_64 --target x86_64-linux \
  --mode general,vector,trap,diamond,fold --seed 0 --count 500 --jobs 4 --fuel --cases fuzz/differential/cases --keep /tmp/failed
# the ARM64 code for macOS, on Linux x86-64 with qemu-user-static (integers and vectors only); first build the compiler
# from this source, because the pinned one does not have your changes
python3 fuzz/differential/build.py bin/amu-linux-x86_64 /tmp/amu-from-source
python3 fuzz/differential/run.py --compiler /tmp/amu-from-source --target macos-code \
  --mode general,vector,trap,diamond,fold --seed 0 --count 500 --jobs 4 --fuel --cases fuzz/differential/cases --keep /tmp/failed
# Linux ARM64
python3 fuzz/differential/run.py --compiler seed/bootstrap/aarch64-linux-static-root.elf --target aarch64-linux \
  --seed 0 --count 500 --jobs 4 --fuel --cases fuzz/differential/cases --keep /tmp/failed
# macOS (ARM64)
python3 fuzz/differential/run.py --compiler bin/amu --target macos --mode diamond --count 100 --cases fuzz/differential/cases
```

| Mode | What it stresses |
|---|---|
| `general` | i64 arithmetic, shifts, comparisons, `let`, `if`, `loop`/`recur`, private calls, vectors |
| `vector` | chains of `vector-assoc`, including reads of an older version afterwards |
| `trap` | `quot` by zero, `quot` overflow, indexes out of range |
| `fold` | constants in every operation, small constants, shift counts of 64 and more or below 0, numbers near a power of two |
| `diamond` | a loop whose `if` has `recur` in both arms (amu#2002) |
| `shared` | vectors made from each other with `conj` and `vector-drop` and changed with `vector-assoc!`: through a second name, a function, a function value, a protocol method, a record, a list, a map, an option, nested loops and `arena-scope` (amu#2011) |
| `owner` | trees of appends and changes on vectors that mostly have one user, through random helper functions (ADR 0432) |
| `holder` | the same with vectors in records, a record in a record, lists, options, atoms and function values |
| `lines` | short functions of plain statements that read an old name again after an append, a change or a call |
| `mapfree` | small and large maps and sets of strings that are made, changed, passed and dropped, with new memory made after each step (`gen_maps.py`, KOTOBA-1071) |

Five more modes, in `gen_release.py`, look for memory that is given back too early (KOTOBA-1071). They use many more
constructs and have no evaluator, so they compare two compilers. Use a compiler without the change as `--against`:

```sh
python3 fuzz/differential/run.py --compiler NEW_AMU --against OLD_AMU --target x86_64-linux --mode escape,nopair,hide,carry,depth --count 500 --poison
```

| Mode | What it stresses |
|---|---|
| `escape` | a value made in a function or a loop leaves it: results, carried values, closures, records, options, maps, vectors |
| `nopair` | the same programs without `pair`: then every `:i64` is taken for a number |
| `hide` | a pair handle turned into a plain number and back in 40 ways |
| `carry` | handles in the carried values of a loop: moved, chosen in an arm, stored in an older vector |
| `depth` | long call chains under explicit `arena-scope`, function values, recursion |

Pass `--poison` on `x86_64-linux` to run generated binaries with `KEXE_ARENA_POISON=1`. A fault that both compilers have is not found by `--against`.

`--target aarch64-linux` tests another code writer (`seed/80`) than macOS uses (`seed/41`).

Not generated: floats, strings, documents and closures over a vector; records, maps and function values only in `shared` and `holder`. Maps and sets are in `mapfree` and in their own test: `../maps`.

`--target x86_64-kx64` with the modes `shared`, `owner`, `holder` and `lines` makes two or three modules of each program; its fixed
programs are in `cases-modules/`, all modules of a program in one file; `--project` does the same with the public form of `macos`, `x86_64-linux` and `wasm32-wasi`. `--target wasm32-wasi` needs `wasmtime`.

`last_check.py COMPILER` builds ten compilers that are broken on purpose. In each one a call to the host is missing from the
capability list in another way: a wrong number, a forgotten bit, a forgotten library, a library that comes from the cache.
Each one must refuse the program with E2189 and write no output (KOTOBA-1078).

`.github/workflows/differential.yml` runs the three Linux tests with fixed seeds on every change, and more programs with
new seeds every night. How many depends on the target, because qemu is slow: see `fixed` and `count` in that file. A failed night opens an issue, or adds a comment if that issue is already open.

A mode and a seed always give the same program, so `WRONG diamond 13` can be repeated with `--mode diamond --seed 13
--count 1 --keep DIR`. When a wrong result is found, reduce it by hand or with a script, and add the small program to
`cases/`. The first line of a case is `;; expect: N`.
