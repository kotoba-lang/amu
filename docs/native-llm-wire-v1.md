# Native LLM wire 11 on Darwin arm64

The single-source Darwin compiler lowers `typed-cap-call :llm/generate` with
the exact request and result schemas in the LLM v1 kit. It checks names by
interned spelling, evaluates the request once, serializes it, and checks the
complete result frame before constructing the nominal result. Inline and
`:ref` declarations use the same path. Linux, browser Wasm, and the existing
AIUEOS user-v3 ELF continue to refuse this native call. Darwin project
lowering also requires its own integration. [Capability kit](../resources/kotoba/lang/capability-kits/llm-v1.edn)

The compiler and standalone codec share the guest encoder and result
decoder. The Mac gate verifies that the source fragment embedded in the
compiler is byte-equivalent to the canonical Kotoba fragment. The standalone
codec includes the complementary host-side operations for the synthetic wire
vectors. [Codec source](../seed/runtime/llm-v1-wire.kotoba)

## Frames

The ABI preserves the KLM1 and KLR1 v1 header layouts from the AIUEOS
candidate. The Darwin frame places each payload span immediately after its
predecessor. Each span has an independent declared length. A frame ends
after the last declared byte. All integers are little-endian.

| Offset | KLM1 request | KLR1 result |
| --- | --- | --- |
| 0, 4, 8 | Magic KLM1, version 1, wire 11 | Magic KLR1, version 1, wire 11 |
| 12 | Model byte length | Tag 1 completion, tag 2 error |
| 16, 20 | System, prompt byte lengths | Text, finish-reason byte lengths |
| 24, 28 | Max output tokens, temperature-milli | Code, message byte lengths |
| 32, 36 | Total payload, result text capacity | Input tokens as a single 64-bit word |
| 40, 44 | Zero | Output tokens as a single 64-bit word |
| 48, 52 | Zero | Retryable 0 or 1, total payload |
| 56, 60 | Zero | Zero |
| 64 onward | Model, system, prompt | Text then finish reason, or code then message |

Keywords use the full UTF-8 spelling including the leading colon, up to
512 bytes. System, prompt, completion text and error message each have a
65,536-byte limit. The guest advertises a result text capacity of 65,536
bytes. The codec enforces a max-output-token range of 1–4096 and a
temperature-milli range of 0–2000. On success, output usage must fit the
request's token budget, both usage counts must be nonnegative, and all error
fields must be zero. On error, completion fields and both usage counts must
be zero. Truncation, trailing bytes, invalid UTF-8, and unknown tags refuse.
The v1 shapes admit synchronous text generation.

## Native boundary and artifact identity

The generated call uses the existing private Darwin
`typed_cap(ctx, wire, request_kind, result_kind, request_handle)` slot at
context offset 128 with wire 11 and both kinds set to 12. The request and
result handles each designate a bounded byte value in the current guest
arena. A host adapter must validate the handle, copy the bytes into a
host-owned request buffer, and copy its verified response into a fresh guest
byte value. The maximum whole-frame sizes are 131,648 bytes for KLM1 and
66,112 for KLR1. The adapter may borrow a span only during the synchronous
copy. The provider contract carries complete frames as bytes.

An extracted wire-11 payload ends with `AMU-LLM-REQUIREMENT-V1`, the wire
name and number, both qualified schema names, and the schema digest
`768859620bef185169b794b3ca1dbabb0de8e96186c61e698e61418afd27a034`.
The digest is SHA-256 of the canonical EDN vector of the two kit descriptors,
request first, with one space between forms. The signed Mach-O covers the
payload and its requirement. The gate binds the whole Mach-O SHA-256 to the
schema digest and records the compiler, packager and source hashes. Host
admission must derive the requirement from the checked source and verify the
complete artifact. A matching byte sequence in a guest literal conveys no
authority.

## Scoped Darwin execution

Use the `amu-program-llm-v1` profile for a single-source KSL1 program with
an exported zero-argument `main`. `amu run-llm PROGRAM --grant FILE` accepts
a separate grant from the caller. The launcher uses the SHA-256 of the bytes
read from `PROGRAM`, checks their embedded source with the pinned compiler,
and rebuilds the signed image in private staging with the pinned packager.
The complete rebuilt image must match the expected SHA-256. Before the
broker dispatches, it also checks the kernel's signed-process status and
CDHash for the running child against the SHA-256 CodeDirectory of that
rebuilt image. The rebuilt image is the one passed to the child process.

KLG1 is a grant file with the following fields in order, one per line,
terminated by a newline. This example grants the synthetic provider a
five-second window and at most 42 output tokens for the exact artifact.
The caller obtains the digest from the signed `.macho` produced by compile.

```sh
out=$(mktemp -d)
bin/amu compile seed/tests/llm-v1-darwin-broker.kotoba \
  --runtime-profile amu-program-llm-v1 -o "$out/guest.macho"
artifact=$(shasum -a 256 "$out/guest.macho" | cut -d ' ' -f 1)
cat > "$out/guest.grant" <<EOF
KLG1
artifact=$artifact
wire=11
schema=768859620bef185169b794b3ca1dbabb0de8e96186c61e698e61418afd27a034
profile=amu-program-llm-v1
provider=synthetic-v1
endpoint=local:wire11-fixture
model=:synthetic/model
seconds=5
tokens=42
EOF
bin/amu run-llm "$out/guest.macho" --grant "$out/guest.grant"
```

The launcher opens a private, synchronous socket pair for this run. The
guest receives its peer at FD 3 and the broker owns the other peer. Each
direction carries a four-byte little-endian frame length and that many bytes.
The broker copies the request into its own bounded storage and validates the
complete snapshot, exact model spelling and requested output tokens. It
checks its monotonic deadline and consumes its dispatch slot before calling
the installed provider. The grant permits one call in a window of one to
five seconds and a token budget of zero to 4096. A zero budget admits no
request. There is no environment-based provider selection.

The broker validates the full response, including its output-token count,
before sending it. The guest reads the complete response, copies it into a
fresh arena byte value, closes its peer, and decodes the nominal result.
Malformed frames expose no nominal value. Missing or denied grants and
unavailable transport refuse with exit 69. A child deadline expires with
exit 124. The broker closes its descriptors and reaps the child. Ordinary
`amu run` keeps its five-second deadline and supplies no broker descriptor.

The only installed provider is the deterministic `synthetic-v1` fixture.
The `local:wire11-fixture` endpoint identifies that fixture in the grant.
The broker can exercise both result arms without an external service.
The ELF/CPL3 host binding remains KOTOBA-423.

## Darwin resident v1 proposal

`amu-program-resident-v1` uses a signed, reproducible Darwin arm64 image.
`amu run-resident PROGRAM --state DIR --state-id ID` verifies and rebuilds the image with
the pinned native tools before executing it. The resident can serve serial
turns for multiple sessions in one PID. The launcher uses the live signed
PID and CodeDirectory check from the scoped one-shot admission. The resident
signer uses SHA-256 with 4,096-byte CodeDirectory pages, identifier
`org.kotoba.amu.program.v1` and no timestamp on compile and rebuild. This
fixes the layout across Darwin hosts with different signer page defaults. The
following contract is proposed for review in [Amu #1901](https://github.com/kotoba-lang/amu/issues/1901).

The opt-in signed local fixture adds a versioned tuple to KRC1 approvals
and KRJ2 commits. It uses the same KLM1, KLR1 and KRR1 wire formats.
[Darwin resident provider transport](darwin-resident-provider-transport.md)

| Descriptor | Launcher and host broker | Signed resident | Existing one-shot guest |
| --- | --- | --- | --- |
| 0 | Trusted local controller stream | Private launcher input, wire 41 | Ordinary inherited stdin, wire 41 refused |
| 1 | KRO1 controller output | App stdout, routed to launcher FD 2 | Output |
| 2 | Diagnostics and app output | App stderr, routed to launcher FD 2 | Diagnostics |
| 3 | No inherited application descriptor | Owned FS35 directory | Single-use LLM socket |
| 4 | No inherited application descriptor | Private broker socket | Closed |

The launcher and host broker run in the same native host process. The
launcher creates two Unix stream pairs and retains the input writer and its
broker peer. It installs the input reader and private broker peer before
exec and closes its copies. The app directory must be owned by the effective
UID, opened without following links and have mode 0700. The launcher installs
it as FD 3 and closes its copy. Before publishing any app input, the resident
opens the correlated session directory relative to a private close-on-exec
duplicate of the app root and installs the session directory at FD 3. The
app can access only that session through the runtime grant. The host broker
holds the controller metadata and approvals. The guest receives no provider
credentials, connection handles, controller write access, or descriptors
outside 0–4 at exec. The launcher validates startup readiness from its own
pair and verifies the kernel identity of the unreaped child. Start fails
before dispatch on missing or miswired peers. Restart creates new pairs and
a fresh random 128-bit generation. A broken generation cannot reconnect.
An explicit resident staging root governs verification rebuild files and
has its own admission and cleanup boundary. [Staging contract](native-public-entry.md#explicit-resident-staging-root-proposal)

Controller input, resident input and broker IPC are byte streams with a
four-byte unsigned little-endian length followed by one complete frame. A
resident input body is `KRI1`, session ID (16 raw bytes), turn ID (16 raw
bytes), and 0–65,536 application bytes. Wire 41 with the empty request
string reads one frame and returns `KRI1` followed by the UTF-8 application
bytes. Zero app bytes return the four-character marker. The two IDs are
transport data and are omitted from the string. An empty return indicates
clean EOF at a frame boundary and means shutdown. Only one input is active.
A subsequent read signals readiness for input. It carries the previous
pair for correlation and attests neither FS35 save nor broker commit.
[Public entry](native-public-entry.md#darwin-resident-v1-proposal)

The broker socket uses the `KRB1` envelope. Its body has a four-byte magic
`KRB1`, one byte kind, three zero bytes, then the 16-byte session and 16-byte
turn IDs followed by the payload. The magic fixes version 1. Kind 1 means
request and kind 2 means result. Their payload is the existing four-byte
little-endian size and a complete, unchanged KLM1 or KLR1 frame. The outer
caps are 131,692 bytes for a request and 66,156 bytes for a result. Kind 3
means ready, with a zero pair for initial readiness or the active pair to
complete an input boundary. Kind 4 means host refusal, with a single
little-endian u32 reason: 1 denied, 2 expired, 3 unavailable, 4 unknown.
No KLR1 is carried on a refusal. At most one request is outstanding. A
result or refusal must echo the active pair. A host refusal is a terminal
runtime event for this initial profile, with the status available to the
controller. A valid KLR1 typed error completes a normal exchange and the
resident can continue.

A controller input record begins with `KRC1`, a one-byte kind, three zero
bytes, then the 16-byte session and 16-byte turn IDs. Neither ID can be all
zero. Kind 1 carries application bytes with the KRI1 limit. Kind 3 looks up
the pair with an empty payload. Kind 4 requests recovery delivery for the
pair with an empty payload. Kind 2 arms one approval for the matching
future input.
Its payload is UTF-8 with one `name=value` per line, in this order, each
terminated by LF: `artifact`, `generation`, `principal`, `wire`, `schema`,
`profile`, `session`, `turn`, `request`, `provider`, `endpoint`, `model`,
`expires`, `tokens`. The payload cap is 4096 bytes. The SHA-256 fields
are lowercase hex, generation/session/turn are 32 lowercase hex digits,
and `principal` is the signed resident's decimal PID. `expires` is Unix
seconds. The host samples Unix milliseconds when it handles the arm. An
expiry is admissible when `0 < expires * 1000 - now_ms <= 60000`. A
nonpositive or greater remaining interval gets KRO1 5 reason 2. `tokens`
is a decimal output-token budget of 1–4096. The
launcher publishes the live PID and generation before accepting approvals.
The trusted controller owns authorization and supplies the approval on this
host-only stream and serializes its record writes. The guest cannot arm
approvals. The resident can send
one provider request per input. The correlation IDs alone have no authority.

Only the launcher writes `KRO1` records to controller FD 1. `KRO1` uses the
same 40-byte header as `KRC1`, with magic `KRO1`. Nonzero pairs echo the
controller record or active input being reported.

| KRO1 kind | Pair | Payload |
| --- | --- | --- |
| 1 Startup ready | both zero | u32 PID and 16-byte generation |
| 2 Ready for input | previous input | empty |
| 3 Arm accepted | armed pair | empty |
| 4 Broker committed | active pair | u32 length and validated KLR1 (either arm) |
| 5 Refusal | refused pair | u32 reason (1 denied, 2 expired, 3 unavailable, 6 replay or busy) |
| 6 Unknown | active or looked-up pair | empty |
| 7 Terminated | both zero | u32 exit status |
| 8 Absent | looked-up pair | empty |
| 9 Reply sent | active pair | empty |
| 10 Recovered commit | looked-up pair | u32 length and validated KLR1 (either arm) |
| 11 Recovery reply sent | recovered pair | empty |

The maximum KRC1 body is 65,576 bytes and maximum KRO1 body is 66,156
bytes. The latter includes the inner size and maximum KLR1 body. KRO1 9
attests the complete socket write. The controller waits for readiness before
starting another input. A well-framed arm rejected before input gets a
correlated KRO1 5 and the generation stays available. A controller input
clears the armed slot after that input or after a pair mismatch. An accepted
arm cannot be armed again in its generation, even if its input made no
provider request. A host-only lookup
is read-only under the exclusive state root lease and restores no approval.
It returns KRO1 10 for a trusted commit bound to the artifact, profile and
pair. KRO1 8 requires a verified initialized root identity and journal
namespace, a valid ledger, no ledger entry for the pair and ENOENT for the
record. The observation conveys no approval. A consumed pair with no trusted
commit or a corrupt or unreadable record returns KRO1 6.

The signed synthetic AF_UNIX adapter adds optional controller-only KRC1 kind 7
and KRO1 kinds 12–14 for [same-attempt origin recovery](darwin-resident-origin-receipt.md).

KRC1 4 uses the same lookup and refuses while a grant is armed. A trusted
commit becomes a private `KRR1` input frame with a 36-byte prefix (magic and
both original IDs), a u32 little-endian inner length, and the complete KLR1.
The KRR1 body is bounded to 66,152 bytes. A string read on wire 41 returns
`KRR1` followed by the 32 lowercase hex digits of the original turn ID.
The guest reads the exact committed KLR1 once with wire 35 byte-to-byte and
an empty byte value. Its filesystem scope is the original session, and
the runtime refuses wire 11 while that recovery input is active. The host
accepts no controller-supplied result bytes. KRO1 11 reports the KRR1 write.
The app verifies the original turn against its durable head and applies
the result if needed. Reapplying a turn already saved leaves the head
unchanged. Application output goes to launcher FD 2 throughout.

Reads and writes handle fragmentation and back-to-back frames. Validate
the header and length limits before allocating or publishing payload bytes.
Truncation, oversize, unknown kind/version, nonzero reserved bytes, inner
size mismatch, invalid scope or incorrect correlation ends the connection
without resynchronizing. The launcher bounds controller inactivity to 60
seconds and a started turn to the lesser of five seconds and the time
remaining on its approval. The monotonic deadline covers input, request,
dispatch and reply. The host checks Unix expiry again before provider entry.
The public generation bounds are 60 seconds for the next complete record,
192 complete valid controller records and five minutes total. The five-minute
clock starts before spawning the resident and does not reset. The 60-second
clock starts when the launcher is ready for the next controller record.
Partial input does not reset it. Arm attempts, inputs, lookups and recovery
requests all count, including well-framed refusals. The 192nd receives its
normal response before shutdown and the 193rd is never processed. The first
of the applicable generation, controller, turn or approval deadlines wins.
On timeout or record exhaustion KRO1 7 reports 124 if controller output is
still open. The record and lifetime ceilings bound accumulation in the
native arenas and terminate orphaned guests. A timeout,
malformed result or disconnect surfaces no nominal guest value. Clean EOF
between turns closes the input peer and reaps the child. All terminal paths
close every private peer. A blocked, corrupt or dead peer requires a fresh
generation and never resumes an outstanding request.

The broker binds each approval to the SHA-256 of the signed artifact, live
kernel identity and launcher generation, wire 11 and the schema digest
above, the resident profile, session and turn, and the exact SHA-256 of the
validated canonical KLM1 bytes in its private copy. It matches the registered
provider, endpoint and exact model spelling and validates the token budget
and deadline before dispatch. Both the approval deadline and monotonic
turn deadline apply. The deterministic provider registration is
`synthetic-v1`, `local:wire11-fixture`, `:synthetic/model`. Policy mismatch,
missing approval, replay or expiry dispatches nothing. Provider
unavailability fails that turn. The broker validates both KLR1 arms,
including usage, before delivering a result.

The host owns the sole armed slot and holds an exclusive advisory lock on
the state root for the launcher lifetime. The controller supplies the
separately retained state ID printed by `amu init-resident-state DIR`.
Root and journal markers bind that ID to the profile and each directory's
device and inode. Missing or mismatching markers or a missing or invalid
ledger deny launch. The broker exclusively creates and syncs the consumed
marker and registers the pair in the namespace-bound ledger with a synced
atomic update before entering the provider. A recorded pair with a missing
turn file remains unknown. The ledger keeps up to 2,048 consumed pairs in
one state root across generation restarts. At capacity, a valid new provider
request produces KRO1 5 reason 1 and closes that generation with status 69
before consumption or provider dispatch. Read-only lookup and recovery of
earlier commits remain available on a fresh generation with the same root.
A failed write, sync or ledger update dispatches nothing.
There is no path back to armed. The host writes and syncs a validated result
in a same-directory temporary file, atomically renames it over the marker,
and syncs the directory before commit notification or reply. On restart it
validates and re-syncs the reopened record before returning its KLR1. A
consumed turn without a trusted commit remains unknown. Unavailable (reason
3) means the provider was positively known to be unsent. Old approvals,
including unused ones, expire with their generation. Unknown turns are
never replayed automatically. An operator can authorize a distinct attempt
with a fresh turn ID and independent approval. Guest saves and broker
commits recover independently.

## Reproduce the diagnostic

Run from the Amu checkout on Darwin arm64.

```sh
compiler=seed/bootstrap/aarch64-macos/amu-full-root.macho
python3 scripts/seed/check_llm_v1_checker_macos.py --wire11 \
  --image "$compiler" --expected-image-sha256 "$(shasum -a 256 "$compiler" | cut -d ' ' -f 1)" \
  --output "$(mktemp -d)/wire11"
basilisp run -p scripts/seed scripts/seed/check-macos-llm-broker.cljc -- \
  --output "$(mktemp -d)/broker"
```

The wire receipt reports checker controls, reproducible containers, native
codec execution and ungranted refusal. The broker receipt reports the signed
guest, launcher, compiler and packager digests, both nominal results and
provider calls for each refusal. The synthetic fixture exercises the native
broker independently of live model qualification.

For a locked KSL2 project, start with `bin/amu check ENTRY.kotoba
--source-lock FILE.ksl`. The next integration is to carry the checked wire-11
requirement and canonical codec through `pj-c4` in `seed/60-proj.kotoba`, then
use the locked bundle reconstruction in `mc-project-compile` and
`mc-project-run-artifact` for scoped admission. The target verification is
the same signed-image and broker gate applied to `bin/amu compile
ENTRY.kotoba --source-lock FILE.ksl --runtime-profile amu-program-llm-v1
-o PROGRAM` and `bin/amu run-llm PROGRAM --grant FILE`. Those scoped project
commands still require implementation. Itonami's pinned KSL2 lane and the
approved Murakumo artifact and endpoint remain separate dependencies for a
live turn. [Amu #1901](https://github.com/kotoba-lang/amu/issues/1901)
