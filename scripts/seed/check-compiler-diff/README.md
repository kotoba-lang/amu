# Compiler byte-identity comparison (`df.py`)

Compares two built low-level compilers (`OLD` and `NEW`, e.g., `kotoba-preview-3` `310067306` vs candidate `HEAD`) across exit code, stdout, stderr, and output bytes.

Usage (Python 3 only):

```sh
W=4 python3 scripts/seed/check-compiler-diff/df.py repo OLD NEW 300 . 0 1
W=4 python3 scripts/seed/check-compiler-diff/df.py rich OLD NEW 300 1 500
W=4 python3 scripts/seed/check-compiler-diff/df.py mix OLD NEW 60 0 100000
W=4 python3 scripts/seed/check-compiler-diff/df.py edge OLD NEW 600 0 1
```

Any line starting with `DIFFERENT` is a finding (failing source saved as `bad-*.kotoba` next to `df.py`). `df.py` always exits `0`, so a gate must fail on any `DIFFERENT` or `not reached` line and confirm the built count is nonzero.
