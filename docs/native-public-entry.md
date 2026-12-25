# Current Amu selfhost native entries

`bin/amu`, `bin/kotoba` and `bin/kotoba-compiler` resolve to the
Amu-built native Mac ARM64 host CLI at
`seed/bootstrap/aarch64-macos/amu-cli.macho`, pinned by `cli.json` in that
directory. It implements ordinary `check`, `compile` and `run`, selects the
Mac target explicitly, and manages a private source snapshot, KSL1 lock,
native compilation, packaging and platform signing. The user supplies no
FD3. Follow the [Mac first run](../examples/foundation-starter/MACOS-ARM64.md).

`amu check FILE.cljk` reads `.cljk` input sugar through the same frontend
(JUN-579). `compile`, `run` and every `--source-lock` / `--source-path` route
remain canonical `.kotoba` only. `.clj`, `.cljc` and `.cljs` are refused.

The CLI contains the exact adopted lexer/reader/namer/checker to validate
one exported `main [] :i64`. Ordinary `compile` delegates to the hash-pinned
full root. The low-level compiler at `amu-full-root.macho` and packager remain
pinned by `root.json`, retain their FD3-scoped bootstrap interfaces, and are
not substituted by another compiler or hosted launcher. Their native fixed
points and the public CLI's fresh native payload reproduction are checked
separately. A changed root, packager or CLI source invalidates the public
CLI gate until it is rebuilt and repinned.

The native CLI host has filesystem/process authority for its explicit local
operations. Ordinary generated programs have only CLI/stdout/stderr grants.
Ordinary children receive a minimal environment and no inherited FD >=3.
Compiler helpers receive the private work directory as FD3. An exec-preserved kernel timer
bounds guests to5s, compiler helpers to120s and platform signing to30s.
The original compiler/runtime resource limits and Linux gates remain intact.

`compile` includes the exact source in an LC_NOTE-named region of the signed
Mach-O. `run PROGRAM` treats supplied bytes as untrusted data: it recompiles
the embedded source with the pinned compiler, checks the entire signed image
against the input, and executes the regenerated private image. It never
executes an arbitrary supplied program. Program output includes the complete
signed i64 result followed by a newline; successful return exits0.
`run ... --receipt FILE` (JUN-282) captures stdout, prints it after the program
ends and writes `amu.run-receipt.v1` JSON: SHA-256 of the source, the pinned
compiler and packager, the regenerated program and stdout, plus the exit status.
An existing receipt file refuses with `ERECEIPT`. The commands the C-loader
removal took away (`measure-runtime`, `package-ios`, `package-macos`, `test`)
refuse with `EREMOVED`.
Source is limited to1MiB, raw code to4MiB. Symlink/nonregular input, unsupported
flags, incompatible main ABI and existing output paths refuse. Import/project
CLI parity, full Darwin runtime and independent-user release remain open.

Single-source wire-11 guests can be compiled with the exact LLM v1 schemas.
The `amu-program-llm-v1` profile and `run-llm PROGRAM --grant FILE` opt in to
the scoped synthetic Darwin broker. Ordinary `run` supplies no provider.
[Native LLM wire contract](native-llm-wire-v1.md)

## Compile a single file while editing on Apple Silicon

Use `compile-dev` for a development executable. Supply up to four
successive snapshots of the same program in one call. Use a distinct
output path for each one. Each output must be new.

```console
bin/amu compile-dev hello.kotoba -o hello-dev
./hello-dev
bin/amu compile-dev before.kotoba -o before --next after.kotoba -o after
./after
```

Each snapshot goes through the native lexer, reader, name resolution,
type checking, `main [] :i64` validation and lowering. The CLI runs the
adopted AArch64 generator in process with open calls. It avoids T2
specialization and whole-program postpasses. Layout, the pinned packager
and platform signing run for each output. Use ordinary `compile` for release
optimization, projects, explicit locks, other targets and runtime profiles.
Execute the development image directly. `amu run PROGRAM` still rebuilds
the embedded source with the ordinary compiler and rejects differing bytes.

The CLI reports how many definitions it generated and reused. For example,
`generated=1 reused=1024 scalar` means that one definition required code
generation and 1,024 were relinked from the preceding snapshot. In `full`
mode every definition goes through open code generation. A bad edit stops
the session, preserving successful earlier outputs. No disk cache, watcher,
persistent process or automatic reuse between CLI invocations is involved.
See the [cache boundaries and checks](native-incremental-build.md#development-snapshots-on-apple-silicon).

## Darwin resident v1 proposal

The proposed Darwin arm64 public commands are
`amu compile FILE.kotoba --runtime-profile amu-program-resident-v1 -o PROGRAM`
and `amu run-resident PROGRAM --state DIR --state-id ID`. The launcher rebuilds and
verifies the signed single-source image against its full SHA-256 and verifies
the executing kernel CodeDirectory before accepting broker requests. The
resident profile signs with fixed 4,096-byte CodeDirectory pages so the
same compiled image can be reproduced on Darwin arm64 hosts with different
signer defaults. The
ordinary `run` and one-shot `run-llm` commands keep their existing profiles.

The launcher can opt into the signed local provider fixture with
`--provider-fixture FILE`. The option follows `--staging-root DIR` when both
are present. [Registration, HTTP fixture and recovery](darwin-resident-provider-transport.md)

### Explicit resident staging root proposal

Pass `--staging-root DIR` after `--state-id ID` to keep the resident
verification rebuild within a worktree. `DIR` can be absolute or relative to
the launcher's physical working directory. Each component must be literal and
nonempty, with no `.` or `..` component, trailing slash or symbolic link. The
root must already exist, be owned by the effective UID with mode `0700`, and
have no ACL. A filesystem that cannot establish ACL absence refuses. If the
flag is omitted, the launcher uses its default private temporary path.
With the flag present, the launcher walks the actual parents of the opened
staging and state directories and compares device and inode identities. It
refuses if either root contains the other or they identify the same directory.
Sibling roots are supported. The overlap check precedes scratch creation
and state mutation.

The launcher opens the verified parent and exclusively creates a fresh
unpredictable `amu-<32 lowercase hex digits>` child relative to it. The
native compiler, packager and signer write verification inputs, outputs and
logs relative to that child, with launcher-provided `TMPDIR=.` for those
helpers. Reopening and handoff use that same working directory. This scope
covers launcher-managed files and paths. The launcher pins the parent,
child and state directories and confirms their device and inode identities
before launch and the retained child again before cleanup. A failed supplied path or lost
identity refuses with no startup frame or provider call. The supplied root
does not change the guest's descriptor table or its separate state, app and
journal roots.

The launcher removes the fresh scratch child before reporting startup and
cleans its files on rebuild or admission failure. Cleanup preserves the
supplied parent, siblings and persistent state. If the launcher is killed
before cleanup, an isolated scratch child can remain. Launch always creates
a fresh child and leaves previous children alone. A cleanup refusal prevents
startup publication. A resident already started at that point is stopped and
reaped. On an identity mismatch or disappearance, cleanup preserves any
same-name replacement.

On a Darwin arm64 product worktree, set `RUN_ID` and `HEAD_SHA` to the
qualified Amu workflow run and exact commit. Download the prebuilt fixture
and run it without a separate compile step.

```sh
cd "$(pwd -P)"
mkdir -p .agent-output
out=$(mktemp -d "$PWD/.agent-output/amu-resident.XXXXXX")
mkdir -m 700 "$out/stage"
gh run download "$RUN_ID" --repo kotoba-lang/amu \
  --name "darwin-resident-$HEAD_SHA" --dir "$out"
tar -xf "$out/darwin-resident-arm64.tar.gz" -C "$out"
state_id=$("$out/amu-cli.macho" init-resident-state "$out/state" | cut -d ' ' -f 2)
"$out/amu-cli.macho" run-resident "$out/resident.macho" \
  --state "$out/state" --state-id "$state_id" --staging-root "$out/stage" \
  </dev/null >"$out/startup.kro"
```

The controller gets startup and clean EOF in `startup.kro`. A nonempty
controller stream uses the same command. The separate `compile` command
builds source using its existing staging path.

The private launcher input on FD 0 enables bounded wire 41. FD 3 is reserved
for the FS35 owned directory and FD 4 is reserved for broker IPC. The guest
has no general filesystem or process grant. An active session scopes KFR1
reads and FS35 mutation to its own directory under the resident profile.
Paths start with `/` within the session scope, with an owned `/data`
directory supplied for saves. Traversal, symlinks and cross-session access
refuse. A durable application head includes its turn ID. Write a
same-directory temporary file, sync it, rename it over the committed name,
and sync the containing directory before acknowledging. A failed write or
sync before rename leaves the previous head. A failed directory sync after
rename leaves the save uncertain until the application reopens, verifies the
head and syncs the directory. Temporary files never stand for a head.

The approval and completion journal is outside the app filesystem scope.
After restart, recover the app head with scoped KFR1 and look up the broker
outcome independently by profile, session and turn ID. If the broker commit
is present and the app head has yet to include that turn, the controller can
request recovery delivery for that pair. The launcher reads the original
verified result from the journal and the app receives it without model
dispatch. App progress does not establish a broker commit. Initialize a new
mode `0700` state root with `amu init-resident-state DIR` and keep the returned
state ID separately. `run-resident` verifies that ID and the recorded root
and journal device and inode before accepting input.

The controller owns the input stream and issues a fresh approval for each
provider turn. It waits for readiness before starting each turn and can
run two sessions without restarting the signed process. Synthetic local
qualification uses the fixed provider. A generation admits at most 192
controller records, 60 seconds per complete controller frame, five minutes
total and five seconds per active turn. Restart preserves journal and app
heads, and retires any previous approvals. [Frames, deadlines and FD ownership](native-llm-wire-v1.md#darwin-resident-v1-proposal)

At approval admission, `expires` is a canonical decimal Unix second. The
remaining interval at the host's millisecond sample must be strictly
positive and at most 60,000 ms, inclusive at the upper bound. An expiry
outside that interval returns KRO1 5 reason 2 while the generation is still
available. Once input starts, the active deadline is the lesser of five
seconds and the remaining approval interval. The host rechecks Unix expiry
before dispatch.

Each state root holds up to 2,048 distinct consumed session and turn pairs
across generations. At capacity a valid new provider request returns KRO1 5
reason 1, dispatches nothing, and terminates the active generation with exit
69. Existing committed lookups and guest recovery still work on the same
root after restart. V1 supplies no compaction or migration command. Retain
a full root for recovery and initialize a separate root for more turns.

From a pinned Amu checkout on Darwin arm64, build and verify the fixture with
the ordinary entry.

```sh
out=$(mktemp -d /private/tmp/amu-resident-example.XXXXXX)
bin/amu compile seed/tests/llm-v1-darwin-resident.kotoba \
  --runtime-profile amu-program-resident-v1 -o "$out/resident.macho"
/usr/bin/codesign --verify --strict "$out/resident.macho"
/usr/bin/shasum -a 256 "$out/resident.macho"
state_id=$(bin/amu init-resident-state "$out/state" | cut -d ' ' -f 2)
bin/amu run-resident "$out/resident.macho" --state "$out/state" --state-id "$state_id" \
  </dev/null >"$out/startup.kro"
python3 scripts/seed/check-macos-resident.py --limits --output "$out/gate"
```

The last command drives the binary controller protocol, both synthetic
result arms, fault controls and shutdown. It saves a sanitized receipt and
an archive with executable modes preserved. The `mac-resident` GitHub job
uploads `darwin-resident-<head-sha>` for retrieval by workflow run ID.
The archive holds the signed `amu-cli.macho` launcher and broker, the
signed `resident.macho` fixture and the two pinned build helpers. The
launcher and resident are the only persistent Amu processes after startup.
The compiler, packager and platform signing tool are transient. The caller
owns the controller process and supplies its own independent approvals.

Native Darwin ABI provenance: Apple's [syscall declarations](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/syscalls.master),
[process information implementation](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/proc_info.c),
and [ARM64 fork return registers](https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/arm64/status.c).
`seed/macos-fs2-runtime-packager.kotoba` emits the adapter using the existing
native Kotoba packager, with no assembler, C compiler or loader dependency.

The engine-neutral static Linux x86_64 compiler is `bin/amu-linux-x86_64`,
with `bin/kotoba-linux-x86_64` and `bin/kotoba-compiler-linux-x86_64` aliases.
It is the CDCI producer, and like every root it refuses an omitted target with E2.
`native-product.json` remains the Linux descriptor and names those entries;
its Linux qualification flags do not qualify the Mac entry.

## Omitted target: each public entry names its host (KOTOBA-174, ADR 0396)

| public entry | host chosen when `--target` is omitted |
|---|---|
| `bin/amu`, `bin/kotoba`, `bin/kotoba-compiler` | `aarch64-macos` (also with `--target aarch64-macos`) |
| `bin/x86_64-linux/amu`, `bin/x86_64-linux/kotoba`, `bin/x86_64-linux/kotoba-compiler` | `x86_64-linux` (`native-product.json` `hostEntry`) |

The Linux x86_64 host entry is the same complete compiler, built with
`--format host-entry`. A `compile` without any `--target` word is read as
`compile SRC --target x86_64-linux ...` and gives byte-identical output.
With `KEXE_CAP_RESOURCES_35` set, or with `--format`, every other command line
behaves exactly as on `bin/amu-linux-x86_64`; without them an explicit
`--target` is the option of the [next section](#compile-for-another-system---target-kotoba-1089). Its FS2 grant (`KEXE_CAP_RESOURCES_35`) is
unchanged. The roots stay engine-neutral and refuse an omitted target with E2;
Linux ARM64 has a root but no public entry. Nothing defaults to Kototama or
Wasm. `scripts/seed/check-host-default-target.py` gates this on native x86_64,
ARM64 and Mac. The separate
Linux ARM root is pinned by `seed/bootstrap/aarch64-linux-static-root.json`.

## Compile for another system: `--target` (KOTOBA-1089)

amu on macOS compiles for `aarch64-macos`, `x86_64-linux` and `wasm32-wasi`;
amu on Linux compiles for `x86_64-linux` and `wasm32-wasi`.

```console
$ cat hello.kotoba
(ns hello (:export [main]))
(defn main [] :i64 (let [said (println "hello")] 42))
$ amu compile hello.kotoba --target wasm32-wasi -o hello.wasm
compiled hello.wasm
$ wasmtime hello.wasm
hello
42
```

- `--target` may stand anywhere after `compile`, also before the file name, and
  may be written `--target=wasm32-wasi`. `amu check` and `amu run` do not take it.
- `--source-path`, `--source-lock` and `-o` (or `--output`) are used as without
  `--target`. Without `-o` the file is `hello.wasm`, or `hello`
  for a native program. An existing file is never replaced (`EOUTPUT`).
- The program of the system's own target is byte for byte the one without
  `--target`. The other two targets give the same bytes on macOS and on Linux.
- `aarch64-macos` is not possible on Linux, because the program that packs and
  signs a macOS program runs only on macOS. `aarch64-linux` is not a target of
  this command. Both are refused by name (`ETARGET`), and nothing is written.
- The names have to be written in full: `wasm32` is refused and `wasm32-wasi`
  proposed. Build scripts of this project use a few more names on macOS
  (`internal-wasm32`, `x86_64-windows`, `arm64-ios` and names with `aiueos`).
  These are internal formats, and amu says so on standard error.
- The compile cache is used only for the system's own target, on macOS. The
  cache options are also accepted where there is no cache, and change nothing.
- The file has the mode your other new files have (0777 for a native program and
  0666 for a Wasm file, without the bits of `umask`), so other users can start a
  program that you copy to a server.

### Run a Wasm program

| host | command |
| --- | --- |
| wasmtime | `wasmtime hello.wasm ARG...` |
| Node 24 or newer | `node run.mts hello.wasm ARG...` with [`run.mts`](../examples/wasm32-wasi/run.mts) |
| Node 22 | `node --no-turbo-fast-api-calls run.mts hello.wasm ARG...` |

Node 22 needs the flag because it can crash while a Wasm program prints: its
fast calls into WASI do not allow the garbage collection that a print can
start. CI runs text, loops, vectors, arguments and a program of several files
on wasmtime 42 and on Node 22 (with the flag), 24 and 26.

A Wasm program behaves as the native one: it prints the result of `main` and
exits with 0, and a stop prints the same sentence and exits with 120. It may
have `:io/write`, `:cli/args` and `:io/write-error`. Anything else is refused
when compiling:

```console
$ amu compile p.kotoba --target wasm32-wasi
p.kotoba:2:35: E2176 :fs/app-data is used here, but a Wasm program cannot have it. It can have :io/write, :cli/args and :io/write-error.
```

What is different from a native program:

- **Deep recursion** ends earlier: about 20,000 calls on wasmtime and 10,000 on
  Node, where a native program makes more than 300,000. The host stops the
  program itself: wasmtime prints `wasm trap: call stack exhausted` and exits
  with 134, `run.mts` prints `program stopped: recursion too deep` and exits
  with 120. Everything that the program printed before is there: a program
  that can recurse writes each text at once, others collect up to 64 KiB
  first. `wasmtime -W max-wasm-stack=67108864` and `node --stack-size=60000`
  allow more.
- **Memory:** the program asks for 443 MB of address space when it starts and
  uses only what it needs (about 15 MB with wasmtime for `hello`). A host that
  limits the memory of a Wasm program to less cannot start it.
- **Vectors:** a Wasm program can make about 1,048,576 vectors in one run, a
  native one 4,194,304. A loop that calls `conj` 1,000,000 times stops with
  `out of memory` on Wasm.
- `bytes-sha256` and `bytes-blake3` cannot be compiled to Wasm yet (`ETARGET`).
- `--runtime-profile` other than `amu-program` is for native programs.

`scripts/seed/check-compile-target.cljc` tests all of this with one table on
both systems.

The complete source manifest has 59 modules, including all18 normal adopted
core modules and the native definition-identity layer (04-09, `definition-cids`, JUN-584).
The core adoption image is unchanged.
The static compiler profile is TOK1048576/NODE786432/SIR655360/MM-WORDS32768000 (TOK raised from786432 by JUN-737, SIR from589824 by KOTOBA-1045),
LitB1MiB/OUT12MiB/heap1765120 words. No compiler, target or declaration is
removed to reduce the graph. No new comparative performance score is claimed.

## Native qualification

The [historical 48-module qualification record](qualification/starter-native-20261029.json)
does not qualify the current 59-module image in `native-product.json`. The record binds native CI receipts and their
artifact digests to exact source and compiler bytes. It distinguishes
compiler reproduction, controller execution, workflow completion and
independent user/host qualification. A new image needs its own record;
an older successful run does not qualify it.

Acceptance requires terminal exact-head native ARM/x86 CI, complete x86
F1=F2=F3, native controller/public checks, exact aliases/source locks, actual
shared-component execution, then merge/main/pin readback. Pending CI does not
qualify a new public image. Current controller and role identities are in
`native-product.json` and `seed/cdci/policy.json`; historical digests are not
current pins. `sourceRevision` identifies a Git tree whose complete compiler
sources were reproduced; `null` (the regenerated state, ADR 0388) means the
descriptor's own commit. It does not identify the historical first producer
or establish independent clean-host qualification.

The controller's two roles and fixed24 corpus remain. Python and GitHub Actions
stage/hash/transport and observe native processes; they do not substitute for
the controller or the checked-in Kotoba verdicts. Historical hosted/C-loader
receipts retain their original source binding and are not current qualification.

## Multi-file projects: `check|compile ENTRY --source-path DIR` (JUN-838)

Code-first finding: `check|compile|run ENTRY --source-lock FILE.ksl` already
accepts multi-file projects via a hand-written KSL2 module map. What was
missing is a way to name source roots without writing that lock. The CLI now
accepts `amu check ENTRY.kotoba --source-path DIR [--source-path DIR...]` and
`amu compile ENTRY.kotoba --source-path DIR [...] [--runtime-profile P] [-o OUT]`
(1..16 roots).

Design: the wrapper reads the entry, scans each `(:require [NAME ...])` clause
(a hint only), resolves NAME to `DIR/<a/b_c>.kotoba` over the declared roots
only (the root compiler's `pj-rel` mapping), hashes the bytes it read, and
builds a sorted KSL2 lock (`module` rows by name, `file` rows by path). It then
runs the existing locked-project check or compile, which re-verifies every
digest on the staged private snapshot and lets the pinned root re-check the
namespace map. Nothing is trusted from the scan: a missed or invented name is
caught by the root. A module on no declared root is not guessed; the root's own
`E6002 ... missing from the explicit source paths` is the refusal. A module on
two roots refuses `EPATH`. Mixing `--source-path` with `--source-lock`, a
dangling flag and more than 16 roots refuse with usage (never silently
dropped). `compile -o` refuses to replace the entry and existing outputs are
preserved (`EOUTPUT`).

`amu run ENTRY.kotoba --source-path DIR [...] [-- ARG...]` runs a project with
the grants of `amu run FILE.kotoba`: output and its own arguments, no files.
`compile` and `run` refuse a project whose `main` is missing, takes an argument
or states another result than `:i64` (`EABI`). On macOS a `main` without a
written result type is not judged. A diagnostic names the file as
the user knows it, on macOS and on Linux.

### Linux x86_64 (KOTOBA-1081)

The Linux command takes the same forms: `check`, `compile` and `run` with
`--source-path` or `--source-lock`, and `compile --runtime-profile NAME`.

| profile | what the program does with the result of `main` | files |
| --- | --- | --- |
| `amu-program` (default) | prints it, exit code 0 | none |
| `amu-program-fs35` | prints it, exit code 0 | the folder it is given |
| `amu-command` | exits with it, prints nothing | none |
| `amu-command-fs35` | exits with it, prints nothing | the folder it is given |

`amu-program-metal`, `amu-program-llm-v1` and `amu-program-resident-v1` need
macOS; Linux refuses them by name (`ETARGET`). An fs35 program gets its folder
in a different way on each system. On macOS it is open descriptor 3, and a
request names it `/`. On Linux it is `KEXE_CAP_RESOURCES_35=DIR`, and a request
is a path of the host inside DIR. Without a folder every file request stops
the program.

What an fs35 program can do in its folder and in the folders below it:

| | macOS | Linux |
| --- | --- | --- |
| read a file | yes | yes |
| create, overwrite and rename a file | yes | yes |
| append to a file | no | yes |
| delete a file | no | yes |

It cannot leave the folder: a request outside of it, also through `..` or a
link, is refused. Give it a folder that holds only files it may change.

A path may be written with `.` and `..`, in the file name, in `--source-path`,
in `--source-lock` and in `-o`: `amu run app.kotoba --source-path ../lib`. amu
looks up the real folder, with every link followed, before it builds the lock.
A `--source-path` that does not exist or is no folder is refused by its name
(`EPATH`), a program file that cannot be read with the reason (`EINPUT`), and an
output that cannot be created too (`EOUTPUT`). What `--allow-read` and
`--allow-write` grant is not changed by this.

A module is searched in every `--source-path` folder. A link to a folder is
followed; a link in the place of a module file is refused. amu goes on to the
next folder only when the file does not exist. When it finds something else
there (a link, a folder, a pipe) or may not look, it stops and names the path
(`EPATH`). A module in two folders is refused too.

On Linux amu makes its work files in `TMPDIR` (`/tmp` when it is not set). The
folder must exist, be writable and allow programs to start; if not, amu says so
(`ETMPDIR`). The work files are gone before the program runs.

`scripts/seed/check-public-projects.cljc` holds one table of commands and
answers. CI runs it with the macOS command and with the Linux command. Where
the two still answer differently, the table names both answers.

Status: the committed `amu-cli.macho`, `cli.json` pins were regenerated with
`scripts/seed/repin-derived-pins.py`. Native Linux x86_64 and CDCI gates are
not run locally. Remaining: independent qualification, `run`, project-aware
ABI check, and a package lock generator (JUN-833). Roots and entry must not
contain `.`/`..` segments except a bare `.` root; the root's stderr is not
captured by the host spawn, so diagnostics reach the user directly.

## Locked typed x86 projects

`compile ENTRY --target x86_64-linux --format kx64-v1 --output NEW` now has
an explicit project path when source paths/locks are supplied. Exact source
locks, namespace/export/schema checks, dependency order, typed interfaces,
normal checking/lowering and all source/resource bounds remain owned by the
adopted core. The new adapter links the existing backend's module bytes and
relocates code-base-relative string literals for the existing native runner.

The external payload entry is zero-argument `main -> i64`. Internal typed
strings, vectors, schemas, keywords, callbacks and document helpers retain
their existing contracts. Effects and unsupported floating operations refuse;
this does not add a kernel value runtime, privilege, app server or fallback.
The native project gate exercises imported values/closures and refusal controls.
The shared component gate independently pins the actual text/DOM/text-edit
owners. The text owner is `kotoba/lib/kotoba.text`; its old repository is archived.

## AIUEOS and app boundary

The complete46 foundation separately qualified the full kernel/live ABI,
native media and diagnostic full30 desktop with keyboard/mouse/redraw in QEMU
(Amu #1564, AIUEOS #498). Complete47 must retain those admission/refusal gates.
See `docs/native-aiueos-image.md` for the bounded image ABI.

JUN-93 requires the actual shared Browser/CSSOM graph to replace Browser-frame2.
The new text/DOM/text-edit component gate does not qualify CSSOM/layout, the
shared surface/input kernel integration, Itonami agent-first dapps, broker
consent, persistent restart/crash restoration or reference hardware. Keep these
acceptance criteria open. Broader public CLI/package/resolver parity and general
FS fault/race parity likewise remain separate work. Platform-linked/C-runtime
providers remain refused in mandatory native CDCI.

## Compile cache (macOS)

On macOS, `amu check`, `amu compile`, and `amu run` reuse a compile cache at
`~/Library/Caches/amu` by default (never inside your project folder). The
compile cache is used only in a folder that belongs to you alone. A cache folder belongs to one Mac; do not copy it. Pass
`--no-cache` (anywhere before `--`) to skip it for a
single command, or delete `~/Library/Caches/amu` to clear it. Each cache domain
keeps at most 256 `.kpc` entries (256 MiB) and 512 `.kmod` entries (256 MiB)
separately (up to 512 MiB per domain, and the same again for `--cache-domain ci-v1`).
Entries expire after 7 days and are evicted oldest-first; cache hits do not
renew an entry's lifetime.
