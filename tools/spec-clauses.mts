// Sentences of this repository's documents that a program can compare with the code (KOTOBA-1131).
// Each row: the sentence, and what the code must have (or must not have) for it to be true.
// When a row fails, correct the sentence or the code, then the row.

export interface SpecClause {
  readonly id: string;
  readonly spec: string;
  /** Text of the document; white space is not compared. */
  readonly says: string;
  readonly code: readonly { readonly path: string; readonly has?: readonly string[]; readonly lacks?: readonly string[] }[];
  /** Paths that must not exist. */
  readonly gone?: readonly string[];
}

const REUSE = "docs/design-decisions/kotoba-1064-per-module-reuse.md";
const TAIL = "docs/adr/0247-pin-tail-record-result-validation.md";
const CI = "docs/ci-5-minute-design.md";

export const SPEC_CLAUSES: readonly SpecClause[] = [
  {
    id: "module-emit-writes-bytes", spec: REUSE,
    says: "is in `drv-pj-emitmod` in `seed/90-drv.kotoba`; line 767 of that file is other code today.",
    code: [{ path: "seed/90-drv.kotoba", has: ["(defn- drv-pj-emitmod [", "w (io-write-bytes b out 0 nb)]"] }],
  },
  {
    id: "cache-store-functions", spec: REUSE,
    says: "There is no `kpc-store-in-dir`. Whole-program entries are stored by `kpc-store-locked` (`seed/macos-cli-cache.kotoba`) and module entries by `mc-mod-store-emitted-locked` (`seed/macos-cli.kotoba`)",
    code: [
      { path: "seed/macos-cli-cache.kotoba", has: ["(defn- kpc-store-locked ["], lacks: ["kpc-store-in-dir"] },
      { path: "seed/macos-cli.kotoba", has: ["(defn- mc-mod-store-emitted-locked ["], lacks: ["kpc-store-in-dir"] },
    ],
  },
  {
    id: "module-entries-without-fsync", spec: REUSE,
    says: "but not the `fsync`: they are written with `kpc-atomic-write-nofsync` and verified by SHA-256 on every read.",
    code: [
      { path: "seed/macos-cli-cache.kotoba", has: ["tag :string] :bool\n  (kpc-atomic-write-nofsync dom-dir dst data rand-hex tag))"] },
      { path: "seed/macos-cli.kotoba", has: ["(kpc-atomic-write-batch dom-dir (kpc-mod-path dom-dir key) env rand-hex"] },
    ],
  },
  {
    id: "isa-regressions-not-run", spec: "docs/adr/0276-allocator-explicit-aarch64-self-reentry.md",
    says: "`run-tests.cljk` does not run the namespace, and the C loader it compiled (`tools/kexe_loader.c`) has been removed. Running them on the C-free loaders is not built yet (KOTOBA-1132).",
    code: [
      { path: "run-tests.cljk", lacks: ["isa-execution-test"] },
      { path: "test/kotoba/compiler/test_runner.cljk", has: ["'kotoba.compiler.isa-execution-test"] },
    ],
    gone: ["tools/kexe_loader.c"],
  },
  {
    id: "content-reuse-executes-every-call", spec: CI,
    says: "it still executes every call: a stored output is not reused yet.",
    code: [{ path: "scripts/seed/content_reuse.cljc", has: ["never consume a persisted result as a successful call.", "    (run r name argv env :timeout timeout)"] }],
    gone: ["scripts/seed/content_reuse.py"],
  },
  {
    id: "push-to-main-runs-without-c0", spec: CI,
    says: "| T2 without C0 | push to main | the `main` tier of `scripts/seed/selfhost-bootstrap.cljc`: the chain without the C0 provenance;",
    code: [
      { path: ".github/workflows/selfhost-native.yml", has: ["github.event_name == 'push' && 'main' || 'full' }}"] },
      { path: "scripts/seed/selfhost-bootstrap.cljc", has: ['(def tiers ["pr" "main" "full"])', '(when (>= level 2)'] },
    ],
  },
  {
    id: "abi-and-verifier-moved", spec: TAIL,
    says: "both have moved since. The ABI version in use (v8 on this date) is in `test/kotoba/compiler/aggregate_abi_test.cljk`, the verifier commit in `deps-lock.edn`.",
    code: [
      { path: "test/kotoba/compiler/aggregate_abi_test.cljk", has: ["(:abi/version aggregate-abi/contract)))"], lacks: ["(is (= 6 (:abi/version aggregate-abi/contract)))"] },
      { path: "deps-lock.edn", has: ["kotoba-verifier.git\"\n   :git-sha \""], lacks: ["e2c0e3f49bd7828cd187aee6a90ba5e6f2474149"] },
    ],
  },
  {
    id: "qualified-capability-count", spec: "docs/adr/0198-t83-ops-capability-catalog-wire-ids-19-23.md",
    says: "has grown to 13 capabilities on this date (`resources/kotoba/lang/backend-provider-qualification-v2.edn`), and a count of 9 is refused",
    code: [
      { path: "resources/kotoba/lang/backend-provider-qualification-v2.edn", has: [":capability-count "], lacks: [":capability-count 9}"] },
      { path: "test/kotoba/compiler/backend_qualification_test.cljk", has: ["(deftest stale-capability-count-nine-fails-closed"] },
    ],
  },
  {
    id: "selfhost-wall-removed", spec: "docs/selfhost-frontend-typemodel-design.md",
    says: "since removed with the rest of `scripts/selfhost-wall`",
    code: [], gone: ["scripts/selfhost-wall"],
  },
];
