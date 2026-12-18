# KOTOBA-1045: the two remaining frontend heads (2026-12-18)

kotoba-lang `lang/surface-status.edn` lists two heads as `:implemented-partial`. This change closes
the gaps it names for each:

- `:declaration-metadata`, missing `:private-metadata-on-defrecord-defprotocol-definterface`;
- `:element-type-polymorphism`, "a generic cannot be exported (E2183)".

## 1. `^:private` / `{:private true}` on a defrecord, defprotocol or definterface

**Before.** The reader already skipped the metadata (amu#1939), but only a defn's privacy was honoured
(amu#1951). A private record was still public: a public function whose signature reached it was
exported, so the record crossed into an importer's interface.

**Now.**
- `20-names` `nm-cp-form?` records the private flag for a defrecord head too.
- `21-check` keeps the flag in one extra word of the record block. The record's name node cannot
  hold it, because the checker rewrites that node's NF-RES before the export pass.
- In the export pass (`ck-exports`), a function whose result or parameter type reaches a private
  record is not part of the module's interface. "Reaches" means the record itself, a field of a
  record, or a component type, to depth 8.
  - Named in an explicit `:export`, it is refused with E2009: "export of function 'f' whose
    signature reaches a private record (^:private or {:private true} defrecord: not part of the
    module's interface)".
  - In an implicit export (a library with no `:export`), it is dropped. An importer that calls it
    gets E6004, as for any function that is not exported.
  - The project linker applies the same rule to a library (`60-proj` `pj-iface`): an explicit export
    is E2009, and the implicit interface leaves the function out.
- A private defprotocol has nothing to hide. A protocol never crosses a module (its methods are
  dispatched in the module that defines the records), so the flag is read and has no effect.
- `definterface` is not a supported form (E2003), with or without metadata. That is unchanged.

The record stays fully usable inside its module.

## 2. A library's generic function can be exported

**Before.** A generic is a defn with an `:any`-shaped parameter (`[:set :any]` and the like). It has no
code of its own: it is checked and lowered once per specialization, at the argument types of each call.
So it had no interface entry.
- Named in an entry module's `:export`, it was E2183.
- In a library, the project linker tried to export it as a stateful template and gave a misleading
  E2150 ("unhandled ability :state at export boundary").

**Now** (`60-proj`). A library's generic export carries its source as its interface entry: "[params] R
body", with no compiled clauses. Each importer's trailer gets it as `(defn- alias/name [params] R body)`
and specializes it at its own calls. One importer can call `l/union*` at `[:set :i64]` and at
`[:set :string]`.
- Both export kinds work: the implicit export of a library, and a library's explicit `:export`.
- The body is copied into the importer, so it may call only its parameters, its locals and built-ins.
  A symbol in the body that names a function of the library itself, the generic included, is refused
  with E6027: "an exported generic is copied into each importer, so its body may call only its
  parameters and built-ins, not 'helper' (a function of its own module)". The scan is textual.
  - A local that has the same name as one of the module's functions is refused too. This fails
    closed.
- An entry module still cannot export a generic: E2183. Its caller is outside the program and needs one
  fixed interface.
- A specialization (`ck-row-spec?`) is never an interface entry itself.

## Still open

- A generic as a value (E2134), and type variables. These are design questions recorded under
  `:element-type-polymorphism :design`.
- A self-recursive generic (E2126) cannot be exported. Its self call would name its own module (E6027)
  even once self-recursion is admitted.

- A record value still cannot cross a module boundary through the project route. A library function
  that returns a public record gives E2128 ("malformed or conflicting record schema ''") at link time.
  This is the same on main and is not changed here.

## Tests

`scripts/seed/amu-wave7-engineering.test.mts`, Deliverable 1, has two new cases, both through the
public `bin/amu`.

**Private records.**
- Six programs run:
  - a private record used inside its module, with an explicit and with an implicit export;
  - a public record;
  - `{:private false}`;
  - `^:no-doc`;
  - a private protocol.
- Five programs are refused with E2009:
  - `^:private` reached through the result;
  - `{:private true}` reached through the result;
  - `^{:private true :no-doc true}` reached through a parameter;
  - a private record reached through a public record's field;
  - a private record that implements a protocol.
- A project whose library has a private record links and runs its public functions, giving 7. Calling
  the dropped `l/mk` is refused with E6004. When the library names `mk` in its `:export`, the project
  is refused with E2009.

**Exported generics.**
- An importer calls `l/union*` at `[:set :i64]` and at `[:set :string]` and gets 5. This works
  through an implicit export and through an explicit `:export`.
- A generic whose body calls a function of its own module gets E6027.
- An entry module's generic export gets E2183.

## Evidence

- `repin-all-pins.cljc`: PASS_ALL_PINS_FIXED_POINT after 2 rounds, then `--check`:
  PASS_ALL_PINS_CURRENT. Core adoption was regenerated, because `20-names`, `21-check`, `60-proj` and
  `90-drv` are core modules.
- The six check-safety-*-macos checks pass, and so does PASS_NATIVE_TABLE_HEADROOM (FN headroom of the
  whole producer on aarch64-linux: 415, floor 256).
- On gad: PASS_NATIVE_CHECKED_SOURCE_BRIDGE 56, PASS_NATIVE_SOURCE_VECTOR_OPERATIONS,
  PASS_NATIVE_IDENTITY_RESOURCE_PROFILE, PASS_NATIVE_DEFINITION_EFFECTS, and the definition-graph gate
  rc=0.
- Resealed on top of amu#1957, amu-s3 and amu-s5: repin PASS_ALL_PINS_FIXED_POINT after 2 rounds, PASS_ALL_PINS_CURRENT, the six safety checks, gad table headroom (FN 1415 / 1417), full-build room 1057 / 1049 / 1051, and the amu-s3 and amu-s5 live checks on this compiler.
- `amu-wave7-engineering.test.mts` 14/14 and `run-release-cli-embench.test.mts` 16/16.
- F1=F2=F3 is recorded in `kotoba1045-frontend-heads-f1-f2-f3-fixedpoint-20261218.json`:
  - Mac container: `d2d4f2d3dcc80000947be7eaaf2c19979f0cd43eecd6eb38c014f1b6c01a51b5`
  - gad `bin/amu-linux-x86_64`: `22b33af49aa5b8b0081660808f8769d024500e70d94183c805010c1332869f79`
