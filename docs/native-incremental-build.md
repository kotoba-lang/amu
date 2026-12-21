# Native incremental build goal (JUN-332 / JUN-358)

The active goal is persistent build reuse per DefCID/SCC and an actually
measured PR native CI wall time of at most 20 minutes when compiler/core
inputs are unchanged. The native compiler cold-build goal of 10 minutes is
already measured separately. A cache hit is not a qualification verdict.

The preceding source/image qualification run 40191488005 took about 73
minutes. Its x86 label-control group spent 1113.177 seconds rebuilding ten
whole-prefix images and 81.130 seconds executing semantic controls. This is
the first repeated-build workload to improve. Longest-first scheduling was
adopted in PR1577; its estimated savings are not a measured 20-minute result.

## Dependency order and acceptance

1. **Native identity codec.** Port the canonical payload-v2 representation
   before producing identities in the native frontend. Preserve the six
   sealed inputs and distinguish definition identity from build identity.
2. **Checked producer and recursive groups.** After native checking, normalize
   binders, replace direct definition references with CIDs, and implement
   the existing `scc-v1` rule (canonical member permutations, limit eight).
   A missing dependency/effect bridge or oversized group yields no identity.
   Reuse an entire SCC; never invent per-member independence inside a cycle.
3. **Native relocatable objects and persistent store.** Seal each build key
   with its DefCID/SCC, compiler image, target/ABI, layout, optimization
   profile/options, dependency/interface closure and resource-proof contract.
   Persist symbolic relocations for definitions, literals and local labels;
   never reuse already linked addresses. Verify stored content and current
   source/lock relationships before linking. An absent, stale, corrupt or
   mismatched entry rebuilds or refuses, without a legacy host fallback.
4. **Warm mutation builds, fresh execution.** Run the original full-prefix
   semantic oracle and all nine guard-removal mutants on both native ISAs.
   Measure cold/warm and one-definition/dependency/SCC edits with identical
   producer, host, workload and limits. State which objects were reused and
   which were rebuilt. Native admission, controller decisions, effects and
   runtime receipts are always freshly executed.
5. **PR CI and adoption.** Apply artifact reuse only in the permitted PR
   tier. Keep the complete uncached main/full derivation. Compare actual
   end-to-end workflow start/completion times, recording runner queue time
   separately; neither an individual group nor a simulation closes the goal.
   Preserve every existing case, refusal, lock/fuel/arena assertion, public
   entry and native controller boundary. Review, merge, read back affected
   source/image pins and clean up owned merged worktrees.

## First native codec boundary

`seed/04-definition-cid.kotoba` provides a bounded native encoder/validator
for the normalized payload-v2 DAG-CBOR domain and CIDv1 dag-cbor/sha2-256.
It reuses the admitted pure native SHA-256 from `seed/03-source-sha256.kotoba`.
The canonical representation remains owned by
`kotoba.kir.definition-identity` in osaho, as specified by ADR0300. Frozen
vectors are copied byte-for-byte from kotoba-lang's pinned contract; their
owner revision and source digest are recorded alongside them.

This first codec admits ASCII text, blocks up to 64KiB, fewer than 8192
nodes and nesting up to 64. Unsupported input refuses. It is deliberately
not an alternative identity scheme: admitted bytes reproduce existing
payload-v2 bytes and CIDs. Decoded-value ordering, rather than CBOR byte
ordering, governs sets/map keys. Duplicate keys/sets/dependencies, unknown
tags, nonminimal CBOR, missing sealed fields, malformed dependency CIDs and
unbridged effect rows refuse. Broader Unicode/CID-codec input needs its own
parity evidence before widening this bounded profile.

The standalone native gate constructs all ten frozen payloads with native
code and compares both the bytes and CIDs. It also independently hashes
the supplied frozen bytes and executes malformed-input and boundary checks.
Seven independently built guard-removal mutants must actually accept a
forbidden block or fail the paired boundary check, demonstrating that these
controls exercise their named validators.
Python stages fixed bytes, starts processes and records observations; it
does not normalize definitions, encode CBOR or emit machine code.

This module is **not yet in FULL-MANIFEST**. Existing production source/image
pins are unchanged. A successfully hashed supplied payload proves content
identity only: the checked frontend producer, SCC identity, relocatable object
store and end-to-end timing criteria above remain open. Caller-supplied
payloads and hashes never grant execution authority.

## Checked producer and SCC prototype

`seed/05-checked-definition.kotoba` and `seed/06-definition-groups.kotoba`
add a standalone native producer for a bounded pure KIR v3/v4 profile. It
parses the supplied KIR itself and freshly runs the adopted native kr/name/
check pipeline before producing any CID. It accepts neither a supplied
normalized identity payload nor a caller's `checked` flag. A module failure
emits no partial identities. These modules remain outside FULL-MANIFEST;
the production compiler, root/public images and their pins are unchanged.

The admitted profile supports explicit primitive/container interfaces,
first-order pure operations, direct definition calls, lexical let/result/
option binders and recursive SCCs of at most eight functions. A single
left-to-right binder counter survives scope restoration. Direct references
become dependency CIDs; recursive references become canonical member indices.
Native iterative Tarjan traversal orders the dependency components. SCC
identity is the least canonical payload over member permutations, including
the authority's deterministic tie behavior. The retained exhaustive search
is the oracle for the fixed-root candidate described below.
Unknown fields, nonempty effect rows, schema references, callable/custom
types, map/set expressions, source loops and other unsupported forms refuse.
The native Seed source frontend, full schema closure and effect-name bridge
are still required before this can cover the production compiler graph.

### Shared sparse graph and complete compiler input

`seed/05-definition-graph.kotoba` replaces the identity producer's dense
matrix and its private Tarjan traversal. The same implementation imports
the complete freshly checked/lowered Seed compiler for the independent
`native-definition-graph` gate. There is one graph implementation in both
paths. Object binding selection walks the SCC's actual edges; component
membership uses an index instead of scanning every definition for every SCC.
Canonical group name sorting and object binding source order are preserved.

The graph stores bounded `(target,next,owner)` rows, validates the entire
append history before traversal, and seals further insertions. The iterative
algorithm retains unused/isolated definitions. After traversal, the DFS
workspace becomes component heads and node9 becomes next-member+1; complete
membership coverage is checked independently. These are transient native
plans, not cached proofs over mutable CODE/FIX or authority-bearing flags.
All per-vector, item, descriptor, stack, fuel and runtime-profile limits
remain unchanged.

For the current pinned FULL48 input (3502559 bytes, SHA256
`5254afb12561ee609e8cd27420c6c5ddbb3e2e484cab5311b3674a1f11b04d05`),
the native function table contains6537 entries:5147 executable entries,
1387 constants and three stateful templates. The known call/address graph
has53077 references and6246 components. Its array uses276913 words.
A dense matrix alone would require42732369 words,
exceeding the existing33554432-element per-vector bound. This demonstrates
that the actual compiler graph now fits; it is not a compiler speed ratio
or proof of whole-compiler object reuse. Both native Linux ISA reports from
CI40417377813 have identical raw graph output and bind that exact input.
The earlier FULL47 `a5ba8c64` measurement (6485 entries,52861 references,
6194 components,275329 graph words) remains historical evidence, not the
current pinned-manifest qualification.

SIR does not preserve source dependencies of inlined constants or the origins
of stateful specializations. Those vertices remain explicitly unresolved,
along with every indirect call owner. Current input has one indirect call
in `lw-times`, whose three callback sites also need their checked closure/ABI
contract. The graph's `directOnly` observation stays false. No source/SIR hash
is relabelled a DefCID, and no execution/admission verdict is inferred.

On both native Linux ISAs the graph gate exhausts all66067 directed graphs
through four vertices against native reachability, including loops and
duplicate edges; checks8191-vertex paths/cycles and malformed/partial/frozen
plans; and builds/executes nine semantic mutants. For the current FULL48 input,
an independent native oracle walks each checked function's FF-SIR interval
backwards and matches every imported edge. An independent observer Kosaraju
pass compares every component. Ill-typed source and claimed-checked input
refuse before emitting a graph. The original identity/CID/full-payload and
object/ELF/fresh-admission gates continue to run separately.

The generic graph supports large components; the canonical identity route
still refuses SCCs above eight and retains its existing codec/profile bounds.
Complete checked-KIR production, canonical large-group identity, literal and
runtime objects, immutable producer-image binding and actual whole-compiler
cold/warm mutation builds remain required. The uncached main/full tier and
the20-minute CI goal are not replaced by this graph qualification.

An exploratory Mac probe of the known-call graph is recorded separately.
The current diagnostic Mac packager crashes even for the minimal
`(arena-scope true)` case while the no-scope control exits0. The native Linux
scope/oracle tests remain intact; the Mac scope tests are not counted as
passing or silently rewritten without scope. See JUN-417 for that runtime
qualification gap. Source acceptance does not qualify the Mac arena ABI.

The producer seals profile6 and desugar2, matching the vendored immutable
kotoba-lang authority snapshot recorded under
`seed/tests/checked-definition-authority/`. The qualification image reads
both full EDN authorities with the native reader and rejects changed version
values. The snapshot is provenance, not a new authority or a runtime approval.

Two measured refactor candidates preserve scc-v1. First normalize each member
once and record only native-created group-reference integer leaves as holes
in immutable canonical bytes. Then compare permutations through the first
differing member. Complete canonical CBOR values cannot be proper prefixes
of one another, and the remaining group wrapper/interface/dependencies do
not vary, so this preserves full-payload ordering. This prefix reference still
visits every permutation and never caches mutable emission proofs.

The separate native gate compares against independently hand-authored native
payloads, including an SCC8 whose canonical winner is permutation40319.
It compares the optimized and original full-payload builders/comparators on
every permutation of small SCCs, selected SCC8 permutations, ties, multiple
reference holes and literal digits. External dependency edits must change
the group, members and caller. Four successfully built and actually executed
mutants demonstrate the checking, binder-counter, SCC-bound and group-reference
controls. Python stages bytes and observes processes only. Native ARM evidence
is recorded in `docs/evidence/native-checked-defcid-20261026/`; native x86 CI
is required before adopting this prototype as a qualified foundation.

This foundation does not persist an object, relocate code, reuse a build,
replay a verdict, or establish the20min end-to-end CI target. Those remain
the next dependency steps listed above.

## Fixed-root SCC minimum candidate

The next search candidate fixes each possible first member, then scans that
member's structurally recorded group-reference holes in canonical byte order.
Assign each first-seen target the least unused index and process assigned
members in index order. Strong connectivity ensures that an assigned member
remains unprocessed until every member is assigned. For a fixed first member,
any competing permutation first differs by assigning a larger encoded index
at that hole, so it cannot have smaller bytes. The minimum of these root
candidates is therefore the exhaustive scc-v1 minimum. Equal payloads retain
the least original factoradic rank, preserving member identity tie behavior.

This argument applies to the admitted indices0..7, whose encoded decimal
bytes are strictly ordered. It does not authorize a larger SCC, variable-width
index rewriting, schema/effect bridge or changed resource quota. The existing
SCC9 refusal and original full-payload/prefix searches remain. Native tests
compare every root minimum/rank with the all-permutation minimum across32
cycle/symmetry/multiple-reference/let/interface families. Existing all-rank
n1..4 payload comparisons and the original six SCC8 ranks remain unchanged;
new n5..7 cases sample full-payload render pairs while still searching every
permutation for their minimum. The independent SCC8 last-permutation golden
and four original executed mutants remain, with reference-order and stable-tie
mutants added. The timing observer compares40320 baseline permutations with
eight candidates on the same native host and input, retaining all output bytes.
This is bounded identity search qualification, not whole-compiler speed proof.

## Persistent native object and relink prototype

The next standalone candidate, still outside FULL-MANIFEST, consists of:

- `seed/07-definition-objects.kotoba`: native normalized object format and
  build keys, checksum/structure/closure checks, private durable local store.
- `seed/08-definition-object-emitter.kotoba`: capture and reinstall of the
  existing xg emitter's unlinked code, local labels and symbolic relocations.
- `seed/09-definition-build.kotoba`: complete fresh checked identities and
  scalar target admission, whole-SCC lookup, emission on misses, symbolic
  reinstall on hits, and fresh original linking/context/ELF construction.

No new code generator replaces xg. On a hit its instruction-emission loop is
skipped for that function; already linked addresses are never stored. A
definition relocation names a DefCID plus its source-binding occurrence.
This distinction preserves the selected binding even when several functions
have equal semantic CIDs. Declaration names and unrelated declaration moves
do not order the canonical unit. Fresh normalized SIR/layout and the sorted
dependency binding closure seal all code-generation inputs for this scalar
profile. The nine context dimensions remain compiler image, target, ABI,
layout, options, profile bounds, dependencies/interfaces, resource contract
and relocation convention. The current invocation constructs fuel afresh.

Native FS2 checks enforce an owner-only 0700 directory and owner 0400 files.
Writes use private managed staging, complete write/fsync, byte readback,
exclusive publication and directory fsync. Existing files must match exactly;
corrupt entries refuse rather than being overwritten. Missing entries rebuild.
This is a same-principal compiler-owned store, not a remote/untrusted code
admission authority. Checksums detect corruption; an administrator who can
replace trusted compiler/store bytes remains in the trust base.

`scripts/seed/check-definition-build-native.cljc` stages fixed inputs and
observes native execution only. The native producer performs checking,
canonical identity production, encoding/store operations, emission and link.
It compares every candidate ELF with the unchanged `xg-build` reference for
cold/warm, rename/reorder, unrelated additions, caller/dependency edits,
equal-CID binding selection, SCC2 and SCC8 atomic reuse/edit cases. The x86
job additionally executes every emitted positive ELF and verifies all eight
result bytes, plus a warm fuel-exhaustion trap. Native controls reject all
nine context changes, malformed/rehashed relocations, linked placeholders,
unavailable dependencies, corrupt records, broad permissions, symlinks,
invalid types/effects/checked flags, target refusal and zero fuel. Four
independently built/executed mutants exercise checksum, private mode,
placeholder and duplicate-binding resolution guards. ARM constructs x86
ELFs and compares bytes; it does not emulate their execution.

The observer currently supplies the producer-image digest. The production
native controller still needs to bind that digest to the actual admitted
executable; a caller-provided digest is not authority. The full Seed source
frontend, schemas/effects, larger object/graph bounds and general runtime
profiles remain open. Scalar structural literal tests do not qualify typed
literal reinstall. Small fixture cache overhead is not a speedup measurement.
This candidate neither changes production compiler pins nor establishes the
10-minute compiler or 20-minute whole-PR CI performance goals.

## Generic collection source bridge

The checked-source prototype preserves freshly resolved `count`, `nth` and
`conj` operations, including the three-argument default and variadic append.
It retains their checked collection/item types; it does not substitute vector
operations for overloaded operations. The existing primitive `nth` reservation
is retained, with `count` and `conj` added to the same closed vocabulary.

The source-vectors native gate adds 30 independent payload-v2 oracle triples
over vectors, typed lists (including nested lists), sets and map counts. All
prior cases remain. Source/KIR execution compares default/present/negative
indices, persistent append and aliasing, typed values and loop captures. Five
fixed supporting entries construct map/set arguments for executing bridged
functions; these entries do not qualify their constructors for identity.
New controls cover wrong arity/type/result, reserved names, runtime bounds,
and built/executed count-erasure, default-erasure and mutating-conj variants.
The same gate runs on native ARM and x86; qualification requires both actual
reports and source/image readback, not the existence of the workflow.

The complete pinned FULL48 input still refuses atomically at `try`/`catch`.
These forms need the canonical abort-to-result lowering and control-effect
contract, rather than an ordinary primitive spelling. This prototype remains
outside FULL-MANIFEST; whole-source identity, resource equivalence, larger
SCCs, trusted image admission and production persistent reuse remain open.

## Development snapshots on Apple Silicon

[`compile-dev`](native-public-entry.md#compile-a-single-file-while-editing-on-apple-silicon)
uses an invocation-local, direct-call cache after lowering. Every snapshot
is checked from its own source. Compiler, flags, architecture and package
profile are fixed for the lifetime of the cache.

* Only a whole module of straight-line scalar functions with direct calls,
  integer parameters and results, at most five parameters, no extra locals,
  no literal pool and an explicit instruction allowlist can populate it.
  A transition through full generation discards the previous entries.
* Functions are matched by slot, depth, declaration kind, visibility and
  exact SIR words. Those words include the arity, operands and direct-call
  target slots. Open code generation hides the other function bodies, so
  changes to a callee cannot invalidate an inlined assumption. A caller
  follows the current target even when its code is reused.
* The CLI freezes unlinked words, the entry label offset and symbolic
  direct-call fixes before layout. It restores relative positions at the
  new code address and resolves all calls again, including calls across
  a function whose code size changed. Nothing is read from saved binaries.
  This does not implement persistent DefCID identity or SCC reuse.

[See timings, control programs and the T2 investigation](benchmarks/native-dev-20261221/).

Run the native observation suite on macOS ARM64 with Basilisp 0.5.1 from
the repository root. Choose a fresh directory for the report.

```console
basilisp run -p scripts/seed scripts/seed/check-macos-compile-dev.cljc -- --output .agent-output/dev-check
```

The suite compares every incremental image byte-for-byte to a fresh
development build, verifies its signature and runs it. It exercises a
1,024-helper chain, a growing callee, arity changes, fallback to full
generation, invalid edits, output collisions and packager provenance.
