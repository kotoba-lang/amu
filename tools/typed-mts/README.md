# `tools/typed-mts/`

Self-contained TypeScript (`.mts`, zero `.sh`/`.mjs`) implementation of the KOTOBA-1034 `:typed-mts` / `:restricted-mts` lowering (Slices S-A & S-B), the KOTOBA-1102 real `@osdk/client@2.107.0` verification evidence and `design-default@2026-12-18.2` cost-performance benchmark, and the KOTOBA-1105 standalone exact-pinned lockfile plus S5 integrity / `host_revalidation.cljk`-compatible admission runner.

This directory sits outside `seed/` and `resources/kotoba/lang/elaboration-pipeline.edn`. Root `package.json` and `seed/` stay untouched.

## Modules

- `package.json`, `pnpm-lock.yaml`, `.gitignore` — Standalone exact-pinned `@osdk/*` + `typescript@5.8.3` manifest and checked-in pnpm lockfile (`:osdk-npm-supply-chain-pin-drift` closure; zero `^`/`~` ranges; `node_modules/` gitignored and never committed).
- `pure-form.mts` — Pure single S-Form reader with `:form/r` spans and reader-macro refusal.
- `lowering.mts` — Thin typed `.mts` lowering delegating `WhereClause<T>`, `Osdk.Instance<T>`, and `applyAction` verbatim to `@osdk/client`. Exports match both kebab-case and camelCase `:export` entries. Emits `declaredSpecifiers` and `declaredCapabilities` into the S5 receipt manifest without changing `.mts` / `.mts.map` bytes.
- `sourcemap.mts` — Column-accurate v3 SourceMap (VLQ) emitter and reverse lookup.
- `restricted.mts` — `:restricted-mts` forbidden token scan (`globalThis`, `node:`, `fetch`, `import(`) and exact-import enforcement.
- `integrity.mts` — S5 verification manifest (`sourceBlockCid`, `definitionCid`, `generatedSha256`, `sourceMapSha256`, `profile`, `declaredSpecifiers`, `exactImportsDigest`, `declaredCapabilities`, `manifestSha256`), `verifyGeneratedArtifact`, `admitGeneratedArtifact`, `admitOrThrow`, `CapabilityRefusedError`, ADR-0093 `sealReceipt`, and S7 `isOwnedTarget` / `isTargetOwned` mirroring `kotoba-lang/kotoba` `src/kotoba/host_revalidation.cljk`.
- `tsc-check.mts` — `tsc --noEmit --strict` runner and diagnostic classifier (`user-source-error` vs `generated-wrapper-error`). Automatically discovers `AMU_TSC_BIN` or `tools/typed-mts/node_modules/typescript/bin/tsc`.
- `cli.mts` — `lower`, `check`, `verify`, `admit`, and `run-admitted` CLI entry point.
- `verify-real-sdk.mts` — Reproducible harness compiling a minimal `Task` ontology with `@osdk/maker@0.103.0` + `@osdk/generator@2.107.0` and probing real `@osdk/client@2.107.0` inside an isolated scratch directory.
- `bench-cost-performance.mts` — Multi-run benchmark recording wall times (`min`/`median`/`max`), output sizes, peak RSS bytes, and SHA-256 hashes.

## S5 verification manifest & `host_revalidation.cljk` admission contract (KOTOBA-1105)

Sidecar receipts emitted by `lower` use schema `amu.typed-mts-artifact.v1`:

- `sourceBlockCid` — canonical source-form address (`cidv1-sha256-<64 hex>`); checked against both the generated header `SourceBlockCID` and optional `--source` / `--source-block-cid`.
- `definitionCid` — checked typed KIR identity (`payload-v2`) or `null`; never equated with `generatedSha256` or `sourceBlockCid`.
- `generatedSha256` / `sourceMapSha256` — SHA-256 digests of the emitted `.mts` and `.mts.map` bytes.
- `profile` — `"typed-mts"` or `"restricted-mts"`.
- `declaredSpecifiers` / `exactImportsDigest` — sorted exact declared import specifiers and SHA-256 digest over `{ declared, emitted }`.
- `declaredCapabilities` — sorted capability keywords declared by the module (when supplied).
- `manifestSha256` — SHA-256 digest over the canonical manifest core.

Admission envelopes emitted by `verify`, `admit`, and `run-admitted` use schema `amu.typed-mts-admission.v1` and align with `kotoba-lang/kotoba` `src/kotoba/host_revalidation.cljk`:

- Six axes: `["target", "operation", "quota", "deadline", "revocation", "receipt"]`.
- Fail-closed trap on refusal: `"kotoba.trap": ":capability/refused"` and `"capability/refused": <problem>` (`cid-mismatch`, `receipt-missing`, `undeclared-import`, `ambient-forbidden`, `non-owned-scope-write`, `wrong-target`, `wrong-operation`, `quota-exceeded`, `deadline-expired`, `revoked`, `missing-grant`).
- `hostRevalidationInput` and `receipt` are sealed with `sealReceipt` (`ADR-0093`: strips `secret`, `token`, `password`, `private-key`, `privateKey`, `plaintext`, `value`, `secret-value`, `secretValue`, `api-key`, `apiKey` while keeping `secret-ref`).
- S7 scope guard: `:write` targets must belong to `["kotoba-lang", "cloud-itonami", "network-awai", "com-junkawasaki"]` and never match `["mithril-lang", "gftd"]` prefixes (case-insensitive).

```sh
node tools/typed-mts/cli.mts lower FILE.kotoba --out DIR --profile restricted-mts
node tools/typed-mts/cli.mts verify DIR/FILE.mts DIR/FILE.mts.map DIR/FILE.receipt.json --source FILE.kotoba
node tools/typed-mts/cli.mts admit DIR/FILE.mts DIR/FILE.mts.map DIR/FILE.receipt.json --source FILE.kotoba --target kotoba-lang/amu --operation read --grant GRANT.json
node tools/typed-mts/cli.mts run-admitted DIR/FILE.mts DIR/FILE.mts.map DIR/FILE.receipt.json --source FILE.kotoba --export FN --args '[41]'
```

`run-admitted` evaluates the full S5 + restricted-token + optional grant gate **before** calling `import()`. Any missing receipt, tampered `.mts`/`.mts.map`/manifest, mismatched source-block CID, undeclared import, ambient token, or denied grant returns exit `1` with `"executed": false` and `"kotoba.trap": ":capability/refused"`.

### Security boundary note (`:direct-node-execution-bypass`)

`run-admitted` enforces fail-closed S5 and admission verification only for execution routed through the admitted runner. It cannot by itself stop a caller with shell/filesystem access from invoking `node path/to/file.mts` directly outside `run-admitted` or mutating files between check and load; OS-level enforcement against direct `node` execution remains an operational/sandbox boundary (`--network=none`, read-only artifact mounts, and host-enforced admission).

## Offline CI tests & workflow audit

```sh
pnpm --dir tools/typed-mts install --frozen-lockfile --ignore-scripts
AMU_TSC_BIN="$PWD/tools/typed-mts/node_modules/typescript/bin/tsc" node --test tools/typed-mts/typed-mts.test.mts
```

`.github/workflows/typed-mts.yml` qualification (KOTOBA-1105 / KOTOBA-1122, Gate 3 of 3 for `ADR-typed-mts-osdk-lowering-and-capability-kit`):

- **Triggers**: `pull_request` and `push` to `main` are path-filtered on `tools/typed-mts/**` and `.github/workflows/typed-mts.yml`, plus `merge_group: { types: [checks_requested] }`. Because GitHub `merge_group` ignores `paths:` filters, `typed-mts-conformance` is kept fast and deterministic (`26s` measured on PR run `52486226912` and push-to-`main` run `52492880425`, under the `30s` budget).
- **Least privilege & concurrency**: `permissions: { contents: read }`, `persist-credentials: false`, explicit `defaults.run.shell: bash`, and `concurrency` keyed by event/PR/ref with `cancel-in-progress: ${{ github.event_name == 'pull_request' }}` so `merge_group` and `main` push runs are never cancelled.
- **Pinning & PR `#2052` coordination**: All GitHub Actions are pinned to full 40-character commit SHAs: `actions/checkout` (`v7.0.1`), `actions/setup-node` (kept verbatim on `v4.4.0` SHA `49933ea5288caeca8642d1e84afbd3f7d6820020` to avoid colliding with open PR `#2052`), and `pnpm/action-setup` (`v6.1.1`).
- **Supply-chain & static-ratchet guards**: Zero floating `npx` or `npm install` commands (installs strictly via `pnpm --dir tools/typed-mts install --frozen-lockfile --ignore-scripts` and runs `node --test tools/typed-mts/typed-mts.test.mts`), plus a pure Node ESM guard checking zero `.sh`/`.mjs` and zero tracked `node_modules/` in `tools/typed-mts` (zero standalone `grep`/`find`/`du`, reducing `ratchet-no-broad-find-grep-du` from `2` to `0`, `AWAI-4545`).
- **D4 non-required classification & ruleset readback**: Verdict `qualified-d4-non-required` (`ADR-target-portable-canonical-form.md` stays `Priority: Deferred`). Read-only inspection of active ruleset `26342259` (`"JUN-759 native merge queue"`, `refs/heads/main`) and legacy `branches/main/protection` confirmed all **13** required Amu selfhost/native status checks remain unchanged without `typed-mts-conformance` (`enforce_admins: true`, `required_conversation_resolution: true`, `legacyRequiredStatusChecksCount: 0`). Promoting `typed-mts-conformance` to a repo-wide required check remains `requiresOwner: true` and was not mutated.
- **Evidence**: [`qualification-20270101.json`](qualification-20270101.json).

## Real `@osdk/client@2.107.0` verification (KOTOBA-1102)

Exact-pinned packages checked into `tools/typed-mts/package.json` + `tools/typed-mts/pnpm-lock.yaml` (zero repo-root lockfile changes):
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
cp tools/typed-mts/package.json tools/typed-mts/pnpm-lock.yaml "$SCRATCH/"
pnpm --dir "$SCRATCH" install --frozen-lockfile --ignore-scripts
node tools/typed-mts/verify-real-sdk.mts --sdk-dir "$SCRATCH" --out tools/typed-mts/testdata/real-sdk-evidence.json
AMU_TSC_BIN="$SCRATCH/node_modules/typescript/bin/tsc" node tools/typed-mts/bench-cost-performance.mts --runs 7 --warmup 2 --real-sdk-dir "$SCRATCH" --out tools/typed-mts/benchmarks/cost-performance-20261227.json
rm -rf "$SCRATCH"
```
