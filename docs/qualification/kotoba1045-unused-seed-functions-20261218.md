# KOTOBA-1045: remove unused seed functions (2026-12-18)

The full compiler build and the CI unities that add a test module to it were close to two static
capacities. MM-FN-CAP (8192 FN records) was nearly full, and MM-SIR-CAP had little room even after
amu#1953. This change frees room without raising a cap. It removes 45 private functions (`defn-`) of
`seed/FULL-MANIFEST` modules that nothing in the live tree calls. The removed text is 6,649 bytes.

## What counts as unused

A function is removed when its name appears nowhere in the live tree except at its own definition.
The live tree is every git-tracked file except `seed/preserved-*` (frozen historical copies, which keep
their own definitions) and `docs/`. References are counted in raw text, comments included, so a
function named only in a comment is kept. The search repeats until nothing more is unused, because
removing one function can leave its only callee unused.

Kept on purpose:
- `seed/78-x86_64-platform.kotoba` is the optional platform-linked provider backend. AGENTS.md says its
  source is retained even though the native entry refuses `--format platform-linked`. It would have
  added 31 more functions.
- `lw-interp` (documented test-only interpreter, `seed/MANIFEST`, `seed/SIR`), `lw-sfa-accepts-at?`
  (its text is read by `proofs/sir-i64-add/generate_rule.py`) and `drv-compile-file` (named by
  `seed/MEMORY-MAP`).

Removed:
- `seed/01-mem.kotoba`: `mem-vec-cap`
- `seed/02-io.kotoba`: `io-slice`, `io-check-read`, `io-check-write`, `io-path-vec`, `io-check-fin`
- `seed/04-definition-cid.kotoba`: `dc-sorted-values`
- `seed/05-checked-definition.kotoba`: `dcp-payload`
- `seed/06-definition-groups.kotoba`: `dcs-empty-effects?`, `dcs-best-fast`, `dcs-produce`, `dcs-produce-resource`
- `seed/12-kirread.kotoba`: `kr-nil`, `kr-empty`, `kr-kwtyped`, `kr-mode?`
- `seed/21-check.kotoba`: `ck-kw-type`
- `seed/40-a64enc.kotoba`: `enc-word-ok`, `enc-cond-vs`, `enc-cmn-r`, `enc-ldur`, `enc-stur`, `enc-nop`,
  `enc-patch-imm26`, `enc-patch-imm19`, `enc-patch-imm16`, `enc-adds-r`, `enc-ldst-s`
- `seed/41-a64gen.kotoba`: `t2-callee-ok?`, `t2-odef?`, `t2-call-args`, `t2-hk`, `t2-hb`, `t2-hl`, `t2-callee-ok2?`
- `seed/42-layout.kotoba`: `ly-fn-field`
- `seed/50-out.kotoba`: `out-first`
- `seed/74-x86_64-aiueos-object.kotoba`: `xk-record-width`
- `seed/81-js-esm.kotoba`: `xj-callee`
- `seed/88-aiueos-interrupt-abi.kotoba`: `iv-entry-size`
- `seed/90-drv.kotoba`: `drv-c0`, `drv-c1`, `drv-r5b-allow`, `drv-r5b-num`
- `seed/91-aiueos-pci-boot.kotoba`: `ep-fail-jump`

Comment lines directly above a removed function that name it are removed with it.

## Room freed

Measured on gad with `bin/amu-linux-x86_64` (x86_64-linux static). The method adds N uncalled one-line
`defn-` functions, or one body of N terms, to the source and finds the largest N that still compiles.

| Build | FN room before | FN room after |
|---|---|---|
| Full compiler (FULL-MANIFEST alone), main 2520130d | 16 | 61 |
| kir-execution unity (FULL-MANIFEST + `seed/tests/native-source-loop-execution.kotoba`), main 2520130d | 8 | 53 |

Each build gains exactly 45 FN records.

SIR was measured at the old cap (589824, compiler `ea439c78`, source fe25488b), where main had no room.
In the kir-execution unity, main refused a padding body of 4 terms with E3001. After the removal, 487
terms fit. One term costs at least 1 SIR record and fewer than about 2.9, so the removal frees about 490
to 1,400 SIR records. An exact count was not possible. At the current cap a padding body hits
`E101 region 4` at 22,887 terms, before the 65,536 added SIR records run out, so the calibration stops
there.

## No output change

- The 24 cases of `seed/static-cases.json` and the 19 kernels of the release-CLI Embench suite were
  compiled with main's Mac compiler and with this one, for `x86_64-linux` and `aarch64-linux`
  (`--format static`). All 86 outputs are byte-identical:
  `kotoba1045-unused-output-identity-20261218.json`.
- `repin-all-pins.cljc`: PASS_ALL_PINS_FIXED_POINT after 2 rounds, then `--check`:
  PASS_ALL_PINS_CURRENT. Core adoption was regenerated, because core modules changed.
- The six check-safety-*-macos checks pass, and so does PASS_NATIVE_TABLE_HEADROOM.
- On gad: PASS_NATIVE_CHECKED_SOURCE_BRIDGE 56, PASS_NATIVE_SOURCE_VECTOR_OPERATIONS,
  PASS_NATIVE_IDENTITY_RESOURCE_PROFILE, PASS_NATIVE_DEFINITION_EFFECTS, and the definition-graph gate
  rc=0.
- `amu-wave7-engineering.test.mts` 8/8 and `run-release-cli-embench.test.mts` 16/16.
- F1=F2=F3 is recorded in `kotoba1045-unused-f1-f2-f3-fixedpoint-20261218.json`:
  - Mac container: `7e531263b780c2cf71cd6f801b8cd51e28a5278511db87b64ac2bac6b2f5e0b0`
  - gad `bin/amu-linux-x86_64`: `8c5df3770dc5fe5525776722c61f11691844b115f1d3965c56129d7dbb49bac3`
