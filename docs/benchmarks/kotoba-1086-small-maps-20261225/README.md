# Many small maps and sets (KOTOBA-1086), 2026-12-25

Before (preview.3), a new key in a map of up to 31 entries used one vector for each word of the copy. A run has 4,194,304
vectors on Linux and macOS and 524,288 on Wasm, so a program with a few thousand maps stopped with "out of memory" while
almost all of the memory was free. Now a changed map or set is one vector, and one written out in the source is one, too.

Median of user and system time, peak memory, and how many maps or rows one run can make before it stops (found by trying,
to about 2 %).

**The macOS numbers are provisional**: the compiler measured there has a fault in another part (KOTOBA-1064, a comparison can
be removed wrongly on ARM64). They will be measured again with the repaired compiler.

| Program | System | Time before | after | Memory before | after | Most in one run before | after |
|---|---|--:|--:|--:|--:|--:|--:|
| 4,000 maps of 30 entries, grown key by key | macOS | 60.2 ms | 8.0 ms | 651 MB | 32 MB | 4,352 | 135,168 |
| | Linux | 146.5 ms | 14.0 ms | 119 MB | 33 MB | 4,352 | 135,168 |
| 500 of them | Wasm | 167.0 ms | 123.5 ms | 78 MB | 68 MB | 544 | 16,896 |
| 4,000 sets of 30 items, grown item by item | macOS | 20.2 ms | 5.0 ms | 183 MB | 17 MB | 8,448 | 135,168 |
| | Linux | 81.8 ms | 9.7 ms | 63 MB | 19 MB | 8,448 | 135,168 |
| 500 of them | Wasm | 145.1 ms | 123.9 ms | 71 MB | 65 MB | 1,056 | 16,896 |
| table, 100,000 rows of 5 string keys, each written out | macOS | 57.1 ms | 28.6 ms | 261 MB | 120 MB | 112,640 | 933,888 |
| | Linux | 223.1 ms | 123.6 ms | 124 MB | 27 MB | 112,640 | 2,064,384 |
| 12,000 rows | Wasm | 221.2 ms | 172.9 ms | 79 MB | 67 MB | 14,080 | 258,048 |
| the same table, each row made with `assoc` | macOS | 56.6 ms | 31.6 ms | 261 MB | 143 MB | 112,640 | 598,016 |
| | Linux | 224.0 ms | 123.3 ms | 124 MB | 55 MB | 112,640 | 598,016 |
| 12,000 rows | Wasm | 214.7 ms | 184.9 ms | 80 MB | 72 MB | 14,080 | 74,752 |
| 110,000 words, 10,000 different (a large map) | macOS | 135.3 ms | 137.7 ms | 76 MB | 75 MB | | |
| | Linux | 624.1 ms | 629.8 ms | 75 MB | 76 MB | | |
| | Wasm | 1,891.5 ms | 1,789.3 ms | 139 MB | 140 MB | | |

- macOS: Mac mini, Apple M4, load 2, 9 runs each. Linux: Ryzen AI Max+ 395, 5 runs each, on a **busy** machine (load 58
  to 109). Wasm: wasm32-wasi in Node 22 on the same Linux machine (load 74 to 154), 5 runs each; its times contain about
  120 ms for Node itself. The two compilers ran in turn. The Linux and Wasm times are only a rough guide.
- The word count uses one large map, which this change does not touch. Its differences are noise.
- The rows stand in blocks of 250, because `conj` on one long list copies it on macOS (amu#2010).

Programs with a map or set became smaller: by 236 to 893 bytes on macOS and 279 to 930 bytes on wasm32-wasi. A program
without one did not change.

## Large maps: where the time and the memory go

1,000,000 integer keys cost 3 to 8 times the time and 11 to 27 times the memory of `std::map` and `BTreeMap`
(`../kotoba-1086-large-maps-20261225`). The largest part of both is one thing: every `assoc` writes the changed path of the
tree again, because the old map stays valid.

- **Memory**: a changed map is 67 words with ascending keys, 100 with random and 104 with descending ones; that gives 0.54
  to 0.83 GB. The tree that is left at the end needs about 2.6 million words, 21 MB. So more than 95 % is old paths.
- **Time** (`perf` on Linux, building only): copying the nodes of the path takes about 65 % with ascending and 50 % with random
  keys, finding the place about 25 % and 40 %, clearing new memory 6 % and 3 %.
- A tighter copy loop was tried (two words per round). It saved about 5 % with ordered keys and nothing that stands out from
  the noise with random ones, so it was not kept. **No small change that we know removes this part.**
- What would remove it: write into the last path in place when nobody uses the old map again. The compiler must know this;
  the analysis of KOTOBA-1085 (vectors with one user) is the natural base. With ascending keys most `assoc` then change one
  leaf. This is a separate piece of work.

## Repeat

```sh
python3 run.py BEFORE AFTER linux - 5            # two x86-64 Linux compilers
python3 run.py BEFORE AFTER wasm NODE 5
python3 run.py BEFORE AFTER macos PACKAGER 9     # two compiler roots and the packager root
```
