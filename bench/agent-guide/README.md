# Can a model that does not know Kotoba write a small program?

This test gives a language model a short text about Kotoba and 26 small tasks.
Each answer is checked with `amu check` and run with `amu run`.
We use it to decide which names the language needs first, and which errors need a better hint (KOTOBA-1076).

## What is measured

| Word in the tables | Meaning |
|---|---|
| compiles first | the first reply passes `amu check` |
| correct first | the first reply also prints exactly the expected text |
| correct within 3 | the same after at most two more replies; the model sees the compiler's error or the wrong output each time |

- Sets A and B are ten ordinary small tasks each. Set C is six tasks with thousands of elements or steps.
- **Before** is Amu v0.1.0-preview.2. **After** is the compiler of this change.
- **No guide** means that the model gets these two sentences and nothing else ([`guides/no-guide.md`](guides/no-guide.md)):

  > There is no guide. Kotoba is a statically typed Lisp with a syntax close to Clojure. A program defines a function main without parameters, and amu run prints what main returns after the program ends.

- **With guide** means the quickstart that belongs to that compiler. After this change it is
  [`guides/agent-quickstart-next.md`](guides/agent-quickstart-next.md), kept here exactly as it was measured. The one used before is the second version of the preview.2 quickstart
  (SHA-256 starts with `feecb2cf`).

## Results, 2026-12-24 and 2026-12-25

Qwen4-35B-A3B, three answers for each task:

| Guide | Compiler | Tasks | Answers | compiles first | correct first | correct within 3 |
|---|---|---|---:|---:|---:|---:|
| none | before | A + B | 60 | 0 | 0 | 0 |
| none | **after** | A + B | 60 | **9** | **1** | **9** |
| none | before | C | 18 | 0 | 0 | 0 |
| none | **after** | C | 18 | **3** | **3** | **3** |
| yes | before | A + B | 60 | 44 | 22 | 49 |
| yes | after | A + B | 60 | 43 | 22 | 43 |
| yes | before | C | 18 | 6 | 3 | 8 |
| yes | after | C | 18 | 10 | 8 | 11 |

Claude Haiku 5.5, one answer for each task, no second try:

| Guide | Compiler | Tasks | Answers | correct first |
|---|---|---|---:|---:|
| none | before | A + B | 60 | 0 |
| none | **after** | A + B | 60 | **18** |
| yes | after | A + B + C | 26 | 26 |

**Without a guide** no first program worked before. Now some do: 1 of 60 for Qwen and 18 of 60 for Haiku.
**With a guide** the change makes no clear difference for Qwen: 57 of 78 answers were correct within three replies before, 54 of 78 after.
Haiku had all 26 right with the new guide; the author of the earlier guide reported the same for that guide with the compiler before, so nothing was gained there either.
Most of the wrong answers with the guide are mistakes in the program's logic or its brackets, not missing names.

Raw results: [`results/`](results) has one file for each row and set, with every reply's outcome.
[`programs/`](programs) has the programs that Claude Haiku 5.5 wrote.

## How to read this

- **The change was tuned on this kind of answer.** The names and hints were chosen by looking at what the models wrote for sets A and B without a guide.
  Those rows therefore show that the chosen mistakes are gone. They do not predict the result for other tasks. Set C came after the names were chosen, but some later fixes for long lists were made with such programs in view.
- **Most first programs without a guide still fail.** The change helps most when the model can read the error and try again.
- **The samples are small.** Qwen wrote three answers for each task at temperature 0.4. A difference of a few answers between two rows can be chance.
- **Claude Haiku wrote each program once per run (three runs without a guide, one with it) and never saw a compiler error,** so there is no "within 3" for it. The same Haiku programs were scored with both compilers.
- All rows were measured shortly before the last fixes of this change (`option-some?` on every optional value, the findings of an independent review, and some hint texts). One of the Qwen answers with the guide failed because `option-some?` was not fixed yet.
- Only two models were tested. The test says nothing about people, larger programs, speed, or programs that use files or the network.
- Correct means that the printed text is right for one fixed input. Nobody judged the style of the programs.

## Repeat it

Any server with an OpenAI-compatible `/chat/completions` endpoint works:

```sh
python3 run.py --endpoint URL --model NAME --guide guides/no-guide.md --tasks tasks/set-a.json --amu amu --out out/
```

Score programs that already exist, without a model:

```sh
python3 run.py --score programs/haiku-no-guide-1 --tasks tasks/set-a.json --amu amu
```

Settings used: `qwen4-35b-a3b` with `--reasoning none`, three samples, three tries, temperature 0.4, Amu on Linux x86-64.
`run.py` runs programs that a model wrote, so use a machine where that is acceptable.
