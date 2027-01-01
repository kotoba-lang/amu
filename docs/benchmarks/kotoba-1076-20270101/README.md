# KOTOBA-1076 Verification & Unguided First-Try Benchmark (`ed84d0820`) · 2027-01-01

Dated reproducible verification for `KOTOBA-1076` (merged via `amu#2034` / `v0.1.0-preview.3` at `810b4e8f3c66220b52365e26cfdebd80eceb1543`, incorporating `amu#2021`; related: `KOTOBA-1066`, Bot Item `1579`, session `ito-kotoba-1066-20270101`) measured on `kotoba-lang/amu` `main` commit `ed84d0820`.

This report records exact pass/fail counts, error codes, guidance follow-up outcomes, cross-platform parity, and concrete defects found, without superlatives.

## Environment and pinned binaries

| Field | macOS ARM64 (`21mbp.local`) | Linux x86-64 (`gad@gad`) |
| --- | --- | --- |
| Amu binary | `bin/amu` | `bin/x86_64-linux/amu` |
| Amu version | `amu v0.1.0-preview.5 aarch64-macos 22e84be69cf4` | `amu v0.1.0-preview.5 x86_64-linux 22e84be69cf4` |
| Binary SHA-256 | `70db236d0267eba396b7e40e3a2c21b430f8fecb31ad1379f67088b13ccf23b2` | `f2bcccf4a53edfcaf9a740211bb85fe8a09c0e34726c464d370a2567724cd901` |
| Model / Gateway | `qwen4-35b-a3b` via `http://127.0.0.1:18236/v1` (local Murakumo pool, `$0` marginal, no credentials) | re-score only (no model calls) |
| Sampling | `reasoning_effort="none"`, `temperature=0.4`, `max_tokens=1536`, `samples=3`, `tries=3` | n/a |
| Prompt | `bench/agent-guide/guides/no-guide.md` (two sentences, no Kotoba guide) | n/a |
| Run window (UTC) | `2027-01-01T12:34:08Z` to `2027-01-01T12:38:59Z` | re-scored `2027-01-01` |

## 1. Existing `KOTOBA-1076` / `amu#2021` checks on `ed84d0820`

| Check | Platform | Result |
| --- | --- | --- |
| `scripts/seed/check-first-names.cljc` (`seed/tests/first-names/cases.txt`) | macOS ARM64 (`bin/amu`) | **111 / 111** (`PASS_FIRST_NAMES`) |
| `seed/tests/first-names/cases.txt` (Python runner equivalent over SSH) | Linux x86-64 (`gad@gad`, `bin/x86_64-linux/amu`) | **111 / 111** (`PASS_FIRST_NAMES`) |
| `bench/agent-guide/run.py --score` (`haiku-no-guide-{1,2,3}`, sets A + B) | macOS ARM64 (`bin/amu`) | **18 / 60** (`3+3`, `3+4`, `3+2`) |
| `bench/agent-guide/run.py --score` (`haiku-new-guide`, sets A + B + C) | macOS ARM64 (`bin/amu`) | **26 / 26** (`10/10`, `10/10`, `6/6`) |

## 2. Fresh 15-task unguided benchmark (`qwen4-35b-a3b`, 45 runs, 123 attempts)

To avoid measuring on the tuned tasks (`bench/agent-guide/tasks/set-a.json` and `set-b.json`, which informed the added names and hints in `amu#2021`), [`tasks.json`](tasks.json) defines 15 separate standard beginner tasks covering arithmetic, recursion, loops, `abs`, `even?`/`odd?`, `min`/`max`, `sort`, `reverse`, `take`/`drop`, `concat`, `range`, `string-trim`, `string-split`, `string-starts-with?`/`string-ends-with?`, `string-join`, and maps.

Scoring matches `bench/agent-guide/run.py`: a program is `correct` only when `amu check` exits `0`, `amu run` exits `0`, and stdout equals `expected + "0\n"`.

| Metric | macOS ARM64 (`bin/amu`) | Linux x86-64 (`gad@gad`, re-score) |
| --- | ---: | ---: |
| Total runs (`15 tasks × 3 samples`) | 45 | 45 |
| Total attempts (up to 3 tries) | 123 | 123 |
| First-try compiles | **11 / 45 (24.4%)** | **11 / 45 (24.4%)** |
| First-try correct (strict `expected + "0\n"`) | **3 / 45 (6.7%)** | **3 / 45 (6.7%)** |
| Compiles within 3 tries | **32 / 45 (71.1%)** | **32 / 45 (71.1%)** |
| Correct within 3 tries (strict) | **17 / 45 (37.8%)** | **17 / 45 (37.8%)** |
| Cross-platform mismatches (all 123 attempts) | — | **0** |

Note on `WRONG_OUTPUT`: 6 of the 7 first-try `WRONG_OUTPUT` runs printed the exact expected value without a trailing newline before `amu run` appended `0\n` (`factorial-0`, `factorial-1`, `gcd-1`, `slice-drop-take-1`, `slice-drop-take-2`, `concat-rev-1`). Under strict `bench/agent-guide/run.py` matching they count as wrong (`3 / 45`); ignoring only the missing trailing newline yields `9 / 45` (`20.0%`). The remaining `WRONG_OUTPUT` run (`sum-evens-2`) printed `0\n` because the loop never accumulated a sum.

### Per-task results

| Task | Category | Compiles 1st | Correct 1st | Compiles ≤3 | Correct ≤3 | First-try outcomes |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `factorial` | `recursion-math` | 3/3 | 1/3 | 3/3 | 1/3 | `WRONG_OUTPUT` (no NL), `WRONG_OUTPUT` (no NL), `OK` |
| `sum-evens` | `range-filter-math` | 1/3 | 0/3 | 3/3 | 0/3 | `E2101`, `E2101`, `WRONG_OUTPUT` |
| `gcd` | `recursion-math` | 3/3 | 2/3 | 3/3 | 3/3 | `OK`, `WRONG_OUTPUT` (no NL), `OK` |
| `is-leap` | `conditionals-loop` | 0/3 | 0/3 | 3/3 | 1/3 | `E2101`, `E2101`, `E2101` |
| `abs-diff` | `abs-vec-loop` | 0/3 | 0/3 | 1/3 | 1/3 | `E1101`, `E2101`, `E2111` |
| `top3` | `sort-reverse-take` | 0/3 | 0/3 | 3/3 | 0/3 | `E2103`, `E2103`, `E2103` |
| `slice-drop-take` | `range-drop-take` | 2/3 | 0/3 | 2/3 | 1/3 | `E2101`, `WRONG_OUTPUT` (no NL), `WRONG_OUTPUT` (no NL) |
| `concat-rev` | `concat-reverse` | 1/3 | 0/3 | 3/3 | 2/3 | `E2101`, `WRONG_OUTPUT` (no NL), `E2104` |
| `digit-sum` | `loop-arithmetic` | 0/3 | 0/3 | 2/3 | 1/3 | `E2104`, `E2101`, `E2101` |
| `trim-join` | `string-trim-join` | 0/3 | 0/3 | 1/3 | 1/3 | `E1005`, `E1005`, `E2101` |
| `csv-count` | `string-split-second-last` | 0/3 | 0/3 | 0/3 | 0/3 | `E2101`, `E2101`, `E1005` |
| `prefix-suffix` | `string-starts-ends` | 0/3 | 0/3 | 2/3 | 2/3 | `E2101`, `E1102`, `E1103` |
| `squares-sum` | `range-odd-map-reduce` | 1/3 | 0/3 | 3/3 | 1/3 | `E2107`, `E2136`, `RUN_EXIT_124` |
| `min-max-span` | `min-max-arithmetic` | 0/3 | 0/3 | 1/3 | 1/3 | `E2136`, `E2136`, `E2111` |
| `temp-lookup` | `map-lookup-sum` | 0/3 | 0/3 | 2/3 | 2/3 | `E2101`, `E2104`, `E2111` |

### First-try error codes (34 compile failures + 8 runtime/output failures)

| Error code | Count | Representative first-try message |
| --- | ---: | --- |
| `E2101` | 15 | `each` (3), `join` (3), `while` (2), `len` (2), `/` (1), `trim` (1), `str/starts-with?` (1), `sum` (1), `scores` (1) |
| `WRONG_OUTPUT` | 7 | 6 missing trailing newline before `0\n`; 1 printed `0\n` |
| `E2103` | 3 | `wrong number of arguments to 'sort': expected 1 ... For the largest first write (reverse (sort xs))` |
| `E2104` | 3 | `count` on `:string` (1), `println` on map lookup (1), `type mismatch in '('` (1) |
| `E2111` | 3 | `let` binding vector (2), named `fn` (1) |
| `E1005` | 3 | quoting `'` (2), markdown fence `` ` `` leaked into output (1) |
| `E2136` | 3 | `no clause of '+' takes 0 arguments: write (reduce + 0 xs)` (1), `no clause of '(' takes 0 arguments: write (reduce ( 0 xs)` (2) |
| `E1101` | 1 | unexpected `)` |
| `E1102` | 1 | unclosed `(` at end of file |
| `E1103` | 1 | mismatched bracket `)` |
| `E2107` | 1 | `recur expects 1 arguments` |
| `RUN_EXIT_124` | 1 | 5s processor time limit (infinite/non-advancing loop) |

### Guidance follow-up from first-try compile failures (34 runs)

| First-try guidance kind | Runs | Later compiled (try 2 or 3) | Later strict-correct (try 2 or 3) |
| --- | ---: | ---: | ---: |
| KOTOBA-1076 alternative hint (`write ...`, `for ...`, etc.) | 23 | 15 / 23 (65.2%) | 7 / 23 (30.4%) |
| Reader or bracket guidance (`E1005`, `E1101`, `E1102`, `E1103`) | 6 | 2 / 6 (33.3%) | 2 / 6 (33.3%) |
| No guidance line (`E2101 'scores'`, `E2104 '('`, `E2107`) | 3 | 3 / 3 (100.0%) | 2 / 3 (66.7%) |
| Malformed `reduce` hint bug (see below) | 2 | 1 / 2 (50.0%) | 1 / 2 (50.0%) |

Overall, 31 of 34 first-try compile failures included a 1-line guidance sentence; 18 of those 31 compiled on retry 2 or 3 and 10 passed strictly. With only 3 unguided failures, the difference between guided and unguided retries is too small to establish a causal effect rate.

## 3. Defects and gaps observed

1. **Hint formatting bug in `seed/90-drv.kotoba:804-805,824` (`drv-hint-start`)**: When a program writes 2-argument `reduce` with an inline function literal such as `(reduce (fn [a b] (if (< a b) a b)) nums)`, `drv-hint-start` interpolates the token `"("` verbatim and prints:
   ```text
   E2136 no clause of '(' takes 0 arguments: write (reduce ( 0 xs)
   ```
   This occurred **7 times across the 123 attempts** (all inside `min-max-span`). It is documented here rather than patched in this PR to avoid mixing a `seed/` rebuild and multi-round derived-pin regeneration into a benchmark-evidence PR.
2. **First-try unguided pass rate remains below a majority on `qwen4-35b-a3b`**: Only **11 / 45 (24.4%)** compiled on the first try and **3 / 45 (6.7%)** passed strictly (**9 / 45** ignoring missing trailing newline). By comparison, `bench/agent-guide/README.md` reported `1 / 60` first-try strict correct on tuned sets A + B for `qwen4-35b-a3b` and `18 / 60` for Claude Haiku 5.5 (both `0 / 60` on `v0.1.0-preview.2`). Therefore, Bot Item 1579's criterion that most first-try programs written without a guide run is **not yet met** on `qwen4-35b-a3b`.
3. **Recurring missing-name / syntax friction seen on unguided runs**: `each`, `join`, `while`, `len`, `/`, `trim`, `str/starts-with?`, `sort` with comparator (`>`) or 2-arg `reduce` without init, and printing without a trailing newline (`print` vs `println`).

## 4. Reproduce

```text
python3 docs/benchmarks/kotoba-1076-20270101/bench_1076.py \
  --tasks docs/benchmarks/kotoba-1076-20270101/tasks.json \
  --amu bin/amu \
  --endpoint http://127.0.0.1:18236/v1 \
  --model qwen4-35b-a3b \
  --samples 3 --tries 3 --temperature 0.4 --max-tokens 1536 --reasoning none \
  --out-json /tmp/qwen4-no-guide.json

python3 docs/benchmarks/kotoba-1076-20270101/bench_1076.py \
  --tasks docs/benchmarks/kotoba-1076-20270101/tasks.json \
  --amu bin/x86_64-linux/amu \
  --score-raw docs/benchmarks/kotoba-1076-20270101/raw/qwen4-no-guide-macos-arm64.json \
  --programs-json docs/benchmarks/kotoba-1076-20270101/raw/qwen4-no-guide-programs.json \
  --out-json /tmp/linux-rescore.json
```

Raw files (all under 100 kB, checksummed in [`SHA256SUMS`](SHA256SUMS)):
- [`raw/qwen4-no-guide-macos-arm64.json`](raw/qwen4-no-guide-macos-arm64.json) — metadata, summary, and per-attempt outcomes/diagnostics
- [`raw/qwen4-no-guide-programs.json`](raw/qwen4-no-guide-programs.json) — generated Kotoba source snippets keyed by `task-sample-attempt`
- [`raw/qwen4-no-guide-linux-x86_64-rescore.json`](raw/qwen4-no-guide-linux-x86_64-rescore.json) — Linux x86-64 re-score summary (`0` mismatches)

## 5. Limits

- One local model (`qwen4-35b-a3b`, `reasoning_effort="none"`) was run; results do not generalize to larger models or human programmers.
- 15 small tasks, 3 samples each at `temperature=0.4`, one fixed expected output per task.
- Only stdout/exit-code correctness was scored; code style and generality were not judged.
