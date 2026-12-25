# Independent review of `com-junkawasaki/kotoba-1085-refuse` (`de451d5da`)

- Date: 2026-12-25
- Tracking: KOTOBA-1085, `amu#2011`, ADR 0432; KOTOBA-1098 (E2104 hints on the same branch)
- Reviewed commit: `de451d5da` (`com-junkawasaki/kotoba-1085-refuse`, E3005 via `lw-vu-*` in `seed/30-lower.kotoba`)
- Compiler built for testing: `amu-refuse-fs35` on `gad` (`x86_64-linux`, `seed/FULL-MANIFEST`, `nice -n 19`)
- Verdict: **NOT SAFE** to merge or ship as-is.

## Files in this folder

- `README.md` — this report.
- `cases.py` — standalone Python test script with all small test programs for Part 1 (reproducible against any `fs35` or public `amu` binary).

## 1. Corpus scan (3,342 `.kotoba` files)

| Corpus | Total | OK | E3005 | Other error | Timeout |
| --- | ---: | ---: | ---: | ---: | ---: |
| `amu` | 1,229 | 612 | 44 | 573 | 0 |
| `kotoba/lib` | 1,899 | 404 | 6 | 1,489 | 0 |
| `kotoba/other` | 185 | 23 | 0 | 162 | 0 |
| `site/quickstart` | 10 | 9 | 0 | 1 (`qs_10` missing `prices`) | 0 |
| `site/tour` | 19 | 18 | 0 | 1 (`tour_04_errors` intentional E2104) | 0 |
| **Total** | **3,342** | **1,066** | **50** | **2,226** | **0** |

### 22 broken `<generated-source>` (or empty-name) false refusals

A minimal program containing only `(first [1 2])` fails with:

```text
seed: E3005 '<generated-source>' is used here after its vector was changed in place, and the answer of that change is the same vector. Use the answer from there on, or do not use the answer of the change: then every name sees it. To keep the old vector, write vector-assoc (byte 65772)
```

Affected files (22 of 50 E3005 refusals; `wc`, `tally`, `csvsum`, and `top` all pass on `v0.1.0-preview.4`):

- `examples/tools/csvsum.kotoba` (byte 69328)
- `examples/tools/tally.kotoba` (byte 67675)
- `examples/tools/top.kotoba` (byte 67693)
- `resources/kotoba/lang-conformance/values/list_rest_kit.kotoba` (byte 65920)
- `resources/kotoba/lang-conformance/values/option_result_kit.kotoba` (byte 66178)
- `resources/kotoba/lang-conformance/values/pair_list_kit.kotoba` (byte 65992)
- `seed/runtime/document-codec.kotoba` (byte 72569)
- `seed/runtime/document-f64.kotoba` (byte 75044)
- `seed/tests/browser-keyword-intern.kotoba`
- `seed/tests/macos-keyword-intern.kotoba` (byte 67217)
- `seed/tests/native-def-assoc-get.kotoba` (byte 68740)
- `seed/tests/native-document-edn-read.kotoba`
- `seed/tests/native-keyword-map-record.kotoba`
- `seed/tests/native-record-identity-option.kotoba`
- `seed/tests/native-unicode-source.kotoba`
- `seed/tests/small-tools/folder.kotoba` (byte 66146)
- `seed/tests/small-tools/tool.kotoba` (byte 68931)
- `seed/tests/small-tools/wc.kotoba` (byte 66415)
- `test/fixtures/selfhost/document/native/document_runtime_test.kotoba` (byte 72219)
- `test/fixtures/selfhost/document/native/document_sha256_test.kotoba` (empty name `''`)
- `kotoba/lib/kotoba.artifact/src/kotoba/artifact/runtime_identity.kotoba` (byte 68100)
- `kotoba/lib/kotoba.html/kotoba/html_document.kotoba` (byte 75481)
- `kotoba/lib/kotoba.osaho/src/kotoba/kir/const_oracle.kotoba` (byte 79938)

(Note: 23 files including `document_sha256_test.kotoba`; 19 in `amu` excluding `document_sha256_test.kotoba` + `document_sha256_test.kotoba` + 3 in `kotoba/lib` = 23 total — the remaining 27 are non-generated refusals across 10 distinct source patterns below.)

Wait — double-check exact count:
- 44 `amu` E3005: 20 generated/empty-name (`csvsum`, `tally`, `top`, 3 `lang-conformance`, 2 `seed/runtime/document-{codec,f64}`, 7 `seed/tests`, 3 `small-tools`, `document_runtime_test`, `document_sha256_test`) + 24 real violations (`nettle-sha256` ×5, `sglib-combined` ×5, `slre` ×5, `picojpeg-*` ×6, `shared-names` ×1, `document-sha256` ×1, `native-byte-copy` ×1).
- 6 `kotoba/lib` E3005: 3 generated (`runtime_identity`, `html_document`, `const_oracle`) + 3 real violations (`chromeos_scorecard`, `hata/admission`, `experimental_i64_reference`).
- Total: 23 generated/empty-name + 27 real source violations = **50 E3005**.

### 27 non-generated refusals (real rule violations)

| Pattern | Files | Line | Cause |
| --- | ---: | --- | --- |
| `nettle-sha256.kotoba` (and copies) | 5 | 21 | nested `(put ... (put v 128 ...) 129 (+ (vector-at v 129) b))` |
| `sglib-combined.kotoba` (and copies) | 5 | 44 | nested `(put ... (put v ...) 3 (+ (vector-at v 3) 24))` |
| `slre.kotoba` (and copies) | 5 | 132-133 | `updated` passed to `foo-loop`, old `info` read |
| `picojpeg-{coefficients,headers,reader,transform,full}.kotoba`, `official-picojpeg.kotoba` | 6 | 15 / 40 | `(put16 (put8 a ...) 259 (* (vector-at a 259) ...))` |
| `fuzz/differential/cases/shared-names.kotoba` | 1 | 4 | `x (vector-assoc! u 1 8)` then `u`, `w`, `x` all read |
| `seed/runtime/document-sha256.kotoba` | 1 | 42-43 | `(-> state (vector-assoc! 0 (+ (vector-at state 0) a)) (vector-assoc! 1 (+ (vector-at state 1) b)) ...)` |
| `seed/tests/native-byte-copy.kotoba` | 1 | 9, 14 | `source` mutated into `filled`, then `source` used (fixed in `de451d5da`) |
| `kotoba.aiueos/.../chromeos_scorecard.kotoba` | 1 | 140-141 | `(* 0 (vector-count (sh-raw-step state ...)))` then `state` passed on |
| `kotoba.hata/src/hata/admission.kotoba` | 1 | 110-112 | `head (vector-assoc! ... charged ...)` then `(vector-at next 3)` |
| `kotoba.kototama/.../experimental_i64_reference.kotoba` | 1 | 67-72 | `saved (vector-assoc! frames ...)` then `(find-loop frames ...)` |

## 2. Confirmed misses in `de451d5da` (accepted `ok` despite breaking the rule)

- **Function returning its argument (`lw-vu-sum = 0`):** `id_alias_before`, `pick_two_args`, `set0_wrapped_in_id`, `set0_after_id`.
- **Temps already loaded before `vector-assoc!` (`lw-vu-change` only marks `lw-vu-sb`, not `lw-vu-tb`):** `call_temp_before_mut`, `loop_bad_prev_cur_recur`, `vec_lit_two_direct_elems`.
- **`if` selecting between two vectors before mutation (`lw-vu-meet3` drops both VNs for `phi`):** `if_select_then_mut`.
- **Aliased call parameters:** `call_aliased_params` (`(g v v)`).
- **Vectors inside records, lists, or options:** `in_defrecord_mut_field`, `in_defrecord_read_after`, `in_record_mut_field`, `in_record_read_field_after`, `in_record_two_reads`, `in_list_typed_read_after`, `in_list_typed_mut`, `in_list_nested_vec_mut`, `in_option_mut`.
- **Function passed as a value (`OP-CALLI` ignores `lw-vu-sum`):** `fn_value_inline_typed`.
- **Non-tail recursion calling mutating self:** `rec_non_tail_bad`.
- **Multi-file:** `lw-vu-run` skips the entire pass when `(lw-sx-mode? M)` is true (`seed/30-lower.kotoba:3074`).
- **Escape hatch bypass:** `lw-vu-own?` checks only the symbol hash of `seed-vectors-shared`, not its value; `(def seed-vectors-shared 0)` disables E3005 for the whole file (`def_seed_vectors_shared_0`).
- **Silent bail-outs:** `ns > 1360`, `FF-DEPTH > 2000`, `ne == 512`, `nu == 1024`, `walks == 30`, or arena overflow set `lw-vu-full = 1` and return no refusal; `lw-spec?` sets `np = 0`.

## 3. False positives / overly strict cases in `de451d5da`

- The 23 `<generated-source>` / empty-name refusals above.
- `let_branch_rebind_diff_vec` and `mut_into_let_then_unused_alias`: `OP-LSET` treats binding a stale value to an unused local `u` as a use.
- `let_count_new_only`: `(vector-count w)` marks answer `w` as used even though `vector-count` on `v` is ignored.
- `if_path_sensitive_valid`: path-insensitive CFG join refuses disjoint `(if flag (vector-at w 0) (vector-at v 0))`.

## 4. `--old-vector-names` CLI faults in `de451d5da`

- Repeating `--old-vector-names` fails with `E1 usage` (`io-old-names` strips only the first occurrence).
- Passing `--old-vector-names` as another option's value (e.g. `--output --old-vector-names`) strips/rewrites it and activates the flag (`hc-raw-arg` also maps it to `--no-cache`).
- Passing `--old-vector-names` after `--` properly stays refused.

## 5. E3005 message review for `de451d5da`

- Clear on simple `let` bindings (names both vectors, both lines/cols, and suggests `vector-assoc`).
- Faults: omits the new name when there is no `let` binding; names the inner out-of-scope binder (`x` instead of `w`) when a change is inside a `let` in an `if` arm; prints `<generated-source>` or `''` with no line on embedded runtime helpers.

## 6. Replacement minimal intra-function check (`lw-vu-*` on `kotoba-1085-refuse-2`)

Replaces `de451d5da` with a smaller pure AST check over user-source `[0, ulen)` inside one `defn` at a time (`seed/30-lower.kotoba`, called from `seed/90-drv.kotoba`, `seed/60-proj.kotoba`, and `seed/70-x86_64-linux.kotoba`).

- **Room:** 0 new runtime tables or allocations during checking, 1 new error constant (`E-LOWER-VECTOR-USED 3005`), no table raised (`MM-WORDS` unchanged at `33521664 < 2^25`), `seed/FULL-MANIFEST` unity `5,062,379` bytes (`7.9 MiB` static binary, built cleanly on `gad` without needing `kotoba-1095-inline-loop`).
- **3,342-file corpus scan (`amu-v2b-fs35`):**
  - `amu`: 655 OK, **1 E3005**, 573 other errors, 0 timeouts
  - `kotoba/lib`: 409 OK, **1 E3005**, 1,489 other errors, 0 timeouts
  - `kotoba/other`: 23 OK, 0 E3005, 162 other errors, 0 timeouts
  - `site/quickstart`: 9 OK, 0 E3005, 1 error (`qs_10` missing `prices`)
  - `site/tour`: 18 OK, 0 E3005, 1 error (`tour_04_errors` intentional E2104)
- **All 23 old `<generated-source>` / empty-name false refusals (`amu-v2c-fs35`):** 0 E3005.
- **Four tools (`wc`, `tally`, `csvsum`, `top`):** all 4 `ok`.
- **Test suites (`amu-v2c-fs35`):** `scripts/seed/check-vector-old-names.py` `PASS 22/22`; `scripts/seed/check-e2104-hints.py` `PASS 22/22`; `compile bad.kotoba --target x86_64-linux` refuses with `E3005`.
- **`cases.py` (53 programs):** every previous false positive is `ok`; the only `VALID`-labelled refusal is `let_count_new_only` (`(let [v [1 2 3] w (vector-assoc! v 0 9)] (+ (vector-at v 0) (vector-count w)))`), where `w` IS bound and used and `v` IS read unconditionally after it.
- **The 2 remaining corpus refusals (both real violations, both now fixed):**
  1. `amu/seed/runtime/document-sha256.kotoba:43:54`: fixed on `kotoba-1085-refuse-2` (along with embedded `ck-r6b-t-doc-runtime60..61` in `seed/21-check.kotoba`) by computing `s0..s7` before the first `vector-assoc!`; verified side-by-side with `p4` on 4 FIPS-180-4 / standard vectors (`""`, `"abc"`, `"abcdbcde..."`, `"The quick brown fox..."`, `OLD == NEW: True`), `document-sha256.kotoba` and `document_sha256_test.kotoba` now check `ok`.
  2. `kotoba/lib/kotoba.hata/src/hata/admission.kotoba:166:111`: already fixed on `kotoba-lang/kotoba` `origin/main` (`4f7c29866`) by `kotoba#1478` (binds `step (vector-at next 3)` before `vector-assoc!`); our earlier scan had read a stale local checkout (`57d5c9268`). Verified `origin/main:lib/kotoba.hata/src/hata/admission.kotoba` and all `.kotoba` files under `lib/kotoba.hata/` on `origin/main` pass `amu-v3-fs35` with `0 E3005`.
- **Two site programs that stop on purpose (not E3005):**
  - `tour_04_errors.kotoba`: `(+ 1 "hello")` stops on purpose with `E2104 type mismatch in '+': expected :i64` (error-message lesson).
  - `qs_10.kotoba`: `(ns shop (:require [prices :as p]) (:export [main]))` stops on purpose with `E6002 required module prices is missing from the explicit source paths` (two-file example extracted without `prices`).
- **Rebased onto `origin/com-junkawasaki/kotoba-1095-inline-loop` (`97104e9da`, newer than `378466276`):** `amu-v3-fs35` (`5,097,392`-byte unity, `7.9 MiB` static binary, no pins regenerated) passed `scripts/seed/check-vector-old-names.py` (`PASS 22/22`) and `scripts/seed/check-e2104-hints.py` (`PASS 22/22`).
- **Known non-goals:** recorded one line each in `docs/adr/0432-a-change-stays-in-its-vector.md`.
