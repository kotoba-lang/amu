# KOTOBA-987: `^:private` export surface and `:any` generic results (2026-12-18)

These are the two compiler defects that kotoba-lang/kotoba-lang#985 found on the pinned amu-cli
(`docs/evidence/kotoba-1045-amu-d6a4c16e-heads-20261218/receipt.json` there). Both are fixed at their
cause. Tests: `scripts/seed/amu-wave7-engineering.test.mts`, Deliverable 1.

## 1. `^:private` was skipped without effect

**Root cause.** The lexer (`seed/10-lex.kotoba`, R6A) reads `^meta` as nothing. Only the attr-map
spelling `{:private true}` reached `20-names` (`nm-meta-check`, which sets NF-RES 1). As a result, a
`(defn ^:private f ..)` stayed FK-DEFN. It was accepted in `:export`, and with no `:export` clause it
was an implicit export. That silently widened the public surface.

**Fix.** At the end of `nm-intern-nodes`, `20-names` reads the bytes the lexer skipped between a
top-level form's head token and its name token (`nm-cp-private?`). Those bytes are exactly whitespace,
comments and the metadata. Either `^:private` or `^{.. :private true ..}` there sets the same NF-RES 1
as the attr-map. Comments and strings are skipped, and `{:private false}`, `^:no-doc` and other keys do
not count.

This covers `defn`, `defn-`, and a `(def NAME (lam ..))` that becomes a `defn`. A plain `def` is never
an export, so it is not marked. `60-proj` `pj-priv-meta?` uses the same reader, so a project module
whose every defn is private is still refused with E6009.

**Semantics.** A private function (`defn-`, `{:private true}` or `^:private`) is never an implicit
export. A project dependency's private function stays out of its interface:
`E6004 qualified call is not an admitted exported import`. These match the reference oracle's
`test/kotoba/compiler/export_publicity_test.cljk` (ADR 0353 floor 1).

A `{:private true}` or `^:private` function named in `:export` is refused with a new, specific code.
Before, an attr-map private function got E2005, which says the function is undefined:

    E2008 export of private function 'f' (^:private or {:private true}: not part of the module's interface)

A `defn-` named in an explicit `:export` keeps its existing meaning.

**Visibility changes.** A scan of every git-tracked `.kotoba` / `.cljk` file in the local kotoba-lang
repositories, as of 2026-12-18, covered amu, kotoba-lang, kotoba, aiueos, murakumo, kotobase-peer,
torihiki and the app-itonami-* repositories. No `defn` / `defn-` or pure `lam` def carries `^:private`
or `^{:private true}`. The only `^:private defn` forms are the three in amu's reference test above,
where privacy is the asserted behaviour. kotoba-lang's 1,887 `(def ^:private ..)` are plain constants,
which are not exports and are not touched. **No existing public symbol changes visibility.**

## 2. An `:any` collection result was refused with E2105

**Root cause.** Bounded parameter polymorphism (`21-check` `ck-poly-form`) maps `:any`,
`[:vector :any]`, `[:set :any]`, `[:list :any]` and `[:map :any :any]` to the codes 900001..900005,
but only for parameters. `ck-sig-defn` read the result type with `ck-tform`, which has no such form,
so `(defn- ident [s [:set :any]] [:set :any] s)` was refused with E2105.

**Fix.** A defn with a poly parameter is a generic. It is never checked itself, only as one
specialization per call (`ck-row-spec`, a clone typed at the argument types). The result now reads
through `ck-poly-form`. In a specialization, `ck-body-result` settles a poly result to the body's
concrete type when that type has the declared shape (`ck-poly-match?`). The caller then sees the
concrete type, element type included. So one `ident` returns `[:set :i64]` at one call and
`[:set :symbol]` at another. This makes a generic set library (`kotoba.set`) expressible.

**Still refused:**
- E2105: a poly result on a defn without a poly parameter. Nothing settles it, so this is as before.
- E2105: an unknown element type.
- E2121: a body whose type lacks the declared shape. The message now names the shape, for example
  `[:set :any]`.
- E2104: a caller that uses the settled element type wrongly.
- E2183: an exported generic, as before.
- E2126: a generic whose specialization calls itself before its result is settled.

An uncalled generic is still not checked, as for every generic.

## Evidence

- `repin-all-pins.cljc`: PASS_ALL_PINS_FIXED_POINT after 2 rounds, then `--check`:
  PASS_ALL_PINS_CURRENT. Core adoption was regenerated, because `20-names`, `21-check`, `60-proj` and
  `90-drv` are core modules.
- The six check-safety-*-macos checks pass, and so does PASS_NATIVE_TABLE_HEADROOM.
- `amu-wave7-engineering.test.mts` 7/7 and `run-release-cli-embench.test.mts` 16/16.
- F1=F2=F3 is recorded in `kotoba987-f1-f2-f3-fixedpoint-20261218.json`:
  - Mac container: `a906a792f6e00a3d0e40c0f2ee871d2d54e6d9877c665efc1c6a6faa2448da6f`
  - gad `bin/amu-linux-x86_64`: `06cb98e7a46751f38aa04f1156f2c0deb4ca7a474a81414b52472c21be2c6be5`
