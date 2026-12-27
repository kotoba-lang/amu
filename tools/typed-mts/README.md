# `tools/typed-mts/`

Self-contained TypeScript (`.mts`, zero `.sh`/`.mjs`) implementation of the KOTOBA-1034 `:typed-mts` / `:restricted-mts` lowering (Slices S-A & S-B), plus the KOTOBA-1102 real `@osdk/client@2.107.0` verification evidence and `design-default@2026-12-18.2` cost-performance benchmark.

This directory sits outside `seed/` and `resources/kotoba/lang/elaboration-pipeline.edn`.

## Modules

- `pure-form.mts` — Pure single S-Form reader with `:form/r` spans and reader-macro refusal.
- `lowering.mts` — Thin typed `.mts` lowering delegating `WhereClause<T>`, `Osdk.Instance<T>`, and `applyAction` verbatim to `@osdk/client`. Exports match both kebab-case and camelCase `:export` entries.
- `sourcemap.mts` — Column-accurate v3 SourceMap (VLQ) emitter and reverse lookup.
- `restricted.mts` — `:restricted-mts` forbidden token scan (`globalThis`, `node:`, `fetch`, `import(`) and exact-import enforcement.
- `integrity.mts` — Source-block CID vs generated-hash integrity receipt verification.
- `tsc-check.mts` — `tsc --noEmit --strict` runner and diagnostic classifier (`user-source-error` vs `generated-wrapper-error`).
- `cli.mts` — `lower`, `check`, and `verify` CLI entry point.
- `verify-real-sdk.mts` — Reproducible harness compiling a minimal `Task` ontology with `@osdk/maker@0.103.0` + `@osdk/generator@2.107.0` and probing real `@osdk/client@2.107.0` inside an isolated scratch directory.
- `bench-cost-performance.mts` — Multi-run benchmark recording wall times (`min`/`median`/`max`), output sizes, peak RSS bytes, and SHA-256 hashes.

## Offline CI tests

```sh
AMU_TSC_BIN=/path/to/tsc node --test tools/typed-mts/typed-mts.test.mts
```

CI runs `typed-mts.test.mts` offline with pinned `typescript@5.8.3` (`.github/workflows/typed-mts.yml`).

## Real `@osdk/client@2.107.0` verification (KOTOBA-1102)

Pinned packages verified in an isolated scratch directory (zero repo lockfile changes):
`@osdk/maker@0.103.0`, `@osdk/generator@2.107.0`, `@osdk/client@2.107.0`, `@osdk/api@2.107.0`, `@osdk/generator-converters.ontologyir@2.107.0`, `typescript@5.8.3`, `node v26.0.0`.

Raw evidence: `testdata/real-sdk-evidence.json` (SHA-256 `967b4a2ac42a54b1c673c01d928a4090d0953ec37d3a5c2fa0c32c939095a804`).
Minimal Apache-2.0-attributed offline regression fixture matching the real union `WhereClause<T>` shape: `testdata/osdk-real-shape-fixture.mts` (SHA-256 `4b609f796d7fc4049bcf8e6da3c6d247bfb33456cf35330d19459f2b2eb03c75`).

| Scenario | Fixture | Real `@osdk/client@2.107.0` codes | Original `.kotoba` positions | Classification |
| --- | --- | --- | --- | --- |
| Positive parity | `parity.kotoba` | 0 errors (runtime parity passed) | — | — |
| E1 (`property-typo`) | `e1-property-typo.kotoba` | `TS2353`, `TS2353` | `11:55`, `12:33` | `user-source-error` |
| E2 (`filter-type`) | `e2-filter-type.kotoba` | `TS2322` | `10:42` | `user-source-error` |
| E3 (`action-arg-type`) | `e3-action-arg-type.kotoba` | `TS2322`, `TS2322` | `11:40`, `11:51` | `user-source-error` |
| Negative control | synthetic `TS9999` at `1:1` | `TS9999` | unmapped (`null`) | `generated-wrapper-error` |

**E1 delta note**: The normative spec expects `["TS2353", "TS2551"]`, and the legacy stub (`testdata/osdk-client-stub.mts`) emits `["TS2561", "TS2561"]` because `osdkRead` took `clause: WhereClause<T>` defined as a single non-union mapped object type (`{ [K in keyof TaskProps]?: ... }`), where TypeScript emits `TS2561` spelling suggestions. Real `@osdk/client@2.107.0` + `@osdk/generator@2.107.0` + `tsc@5.8.3` emits `["TS2353", "TS2353"]` identically through both `osdkRead` and direct `client(Task).where(...)` because `WhereClause<Task>` is a 5-member union type (`OrWhereClause | AndWhereClause | NotWhereClause | SpecialPropertyWhereClause | PropertyWhereClause`), where excess-property checking emits `TS2353` without spelling suggestions. `testdata/osdk-real-shape-fixture.mts` reproduces all four fixtures' diagnostics 1-to-1 offline.

## Cost-performance benchmark (`design-default@2026-12-18.2`)

Raw JSON: `benchmarks/cost-performance-20261227.json` (SHA-256 `f3405e6150d5ad1719a6bdd4194559e7f7284ddb6e8f06cce7ed0faeb657072f`).
Environment: `darwin arm64`, `Apple M1 Max` (10 CPUs), `node v26.0.0`, `tsc Version 5.8.3`, `warmupRuns: 2`, `measuredRuns: 7`.

- Totals across 4 fixtures: `1945` input bytes -> `5274` `.mts` bytes + `3287` `.mts.map` bytes.
- Sum of medians: lowering `0.458 ms`, offline `tsc --noEmit --strict` `846.239 ms`, real `@osdk/client@2.107.0` `tsc --noEmit --strict` `1860.604 ms`, SourceMap reverse-mapping `0.047 ms`.
- Peak RSS bytes: lowering all 4 fixtures `90619904`, offline `tsc` max `125845504`, real `@osdk/client@2.107.0` `tsc` max `241483776`.

## Reproduction

```sh
SCRATCH=$(mktemp -d)
# Write exact-pinned package.json (@osdk/maker@0.103.0, @osdk/generator@2.107.0,
# @osdk/client@2.107.0, @osdk/api@2.107.0, @osdk/generator-converters.ontologyir@2.107.0,
# typescript@5.8.3) and run: pnpm --dir "$SCRATCH" install
node tools/typed-mts/verify-real-sdk.mts --sdk-dir "$SCRATCH" --out tools/typed-mts/testdata/real-sdk-evidence.json
AMU_TSC_BIN="$SCRATCH/node_modules/typescript/bin/tsc" node tools/typed-mts/bench-cost-performance.mts --runs 7 --warmup 2 --real-sdk-dir "$SCRATCH" --out tools/typed-mts/benchmarks/cost-performance-20261227.json
rm -rf "$SCRATCH"
```
