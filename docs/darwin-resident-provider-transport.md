# Darwin arm64 resident provider transport

This work follows [Amu #1901](https://github.com/kotoba-lang/amu/issues/1901), Amu item #905, AmuSpec #904 and #906, and Itonami Bots #344. [Amu #1907](https://github.com/kotoba-lang/amu/pull/1907) is stacked on [Amu #1906](https://github.com/kotoba-lang/amu/pull/1906) at `3f07eea1ea154b533d243a0e16c1ae6d37c625e5` on `com-junkawasaki/amu-1905-resident-startup-peak`.

The subsequent [origin-receipt slice](darwin-resident-origin-receipt.md) extends this fixture's response headers, journal and controller lookup.

## Launch and identity

The trusted launcher option `--provider-fixture FILE` opens the separately signed fixture Mach-O and pins its exact bytes. The launcher build embeds the fixture's SHA-256 and CDHash. It holds the open vnode for the generation, rechecks the original directory entry and executes the same file by Darwin's file-ID path. The existing optionless launch uses the in-process `synthetic-v1` provider and its existing approvals. Neither the controller nor the guest can select a URL, install a provider, or alter the tuple. The guest has FDs 0–4. [Resident profile and staging](native-public-entry.md#darwin-resident-v1-proposal)

The fixture registration is the SHA-256 of the following UTF-8 bytes, with the two lowercase hex pin values filled in and a final LF.

```text
KPT1
transport=af-unix-stream
endpoint=local:resident-unnamed-unix-v1
path=/v1/chat/completions
provider=synthetic-uds-v1
model=:amu-resident-fixture-v1
sha256=<64 lowercase hex digits>
cdhash=<40 lowercase hex digits>
```

The locator names a private unnamed AF_UNIX stream pair allocated once per approved submission. The host retains one endpoint, installs the other as FD 3 in the one pinned child, and closes its copy of the child endpoint. Only the signed fixture code uses that peer, for one request and one response. The fixture makes no further exec, fork, or FD transfers. The host holds the original FD and the unreaped child throughout the exchange.

The fixture writes the four-byte readiness marker `KPF1`. The host checks AF_UNIX and SOCK_STREAM and obtains the full `LOCAL_PEERTOKEN` from the same connected FD. It checks the token PID against its child and passes the token to the two native `csops_audittoken` queries. The kernel matches the PID and pidversion for each query. The host requires `CS_VALID` and compares the live CDHash to the pin before initiating a request send on that FD. It closes the host endpoint and reaps that child before reporting a transport outcome. [XNU peer token](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/uipc_usrreq.c#L859-L893), [XNU code identity queries](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/kern_proc.c)

## KRC1 and HTTP fixture contract

Use the resident KRC1 approval fields in their existing order and insert `tuple=<KPT1 SHA-256>` immediately after `model`. Set `provider`, `endpoint` and `model` from the tuple. The approval still binds the artifact, live principal and generation, session and turn, canonical KLM1 digest, expiry, and output-token budget. At the input framing boundary the launcher waits for the first byte under the idle clock, then starts one monotonic timer for the registered input, capped at five seconds and the remaining armed approval expiry. The generation timer can end it earlier. The same timer covers the rest of the controller input, guest input and broker reply, durable consume, connection and identity, send and receive, validation, commit and delivery. A synchronous filesystem call already in progress can finish after the deadline. Active delivery still requires time remaining. [KRC1 and KRO1](native-llm-wire-v1.md#darwin-resident-v1-proposal)

The host writes one `POST /v1/chat/completions HTTP/1.1` request, with fixed local `Host: amu-resident-fixture`, `Content-Type: application/json`, `Accept: application/json`, `Connection: close`, and byte `Content-Length`. The JSON sets `stream:false`, model `amu-resident-fixture-v1`, `max_tokens`, decimal `temperature`, and system and user text messages from KLM1. The full request is limited to 262,144 bytes. The host shuts down its write half after the request. The fixture independently counts and checks the complete request.

The fixture sends one HTTP/1.1 response with the status line `200 OK` or `422 Unprocessable Content`. It sends `Content-Type: application/json`, `Connection: close`, and `Content-Length: <decimal bytes>` in that order, using CRLF line endings and then a blank line. The header limit is 1,024 bytes, the body limit is 262,144 bytes, and EOF must follow the exact body. Chunked, encoded, streaming, informational, and redirected responses are refused as unvalidated. The adapter has no TCP, DNS, proxy, redirect, retry, or fallback path.

A success body must be UTF-8 JSON with the exact model, object `chat.completion`, and one choice at index 0 with assistant text and finish reason `stop` or `length`. Streaming delta and tool/function call fields are refused. Prompt and completion usage must be nonnegative integers representable as signed 64-bit values, completion usage must fit the KLM1 output budget, their sum must fit and match `total_tokens`, and encoded text must fit the KLM1 result capacity. The only typed error mapping is the verified fixture's 422 body with the exact model and error type `invalid_request_error`, code `fixture_rejected`, and message `fixture declined request`, with no choices or usage. The KLR1 error is `:synthetic/fixture-rejected`, non-retryable. All other transport failures and invalid responses produce no KLR1.

## Durability and recovery

The launcher holds the state lease and durably consumes the turn and ledger entry before submitting HTTP. Lack of peer proof is a known-unsent refusal only when send has not started and the endpoint has been closed. Once a send syscall starts, a zero-byte reported write error, partial send, disconnect, or invalid reply is unknown unless a result is committed. The normal refusal record is KRO1 kind 5 with a reason, or kind 6 for unknown. Expiry can instead end the generation with status 124 while its ledger records the consumed turn. No consumed pair can be rearmed.

KRJ2 places the 64 ASCII hex tuple digest and `amu-program-resident-v1\n` after the existing 172-byte journal header fields. The header binds the session and turn, signed artifact SHA-256, KLM1 SHA-256, request output-token budget and result capacity. The committed format appends the 64 ASCII hex SHA-256 of the entire header followed by KLR1, then a little-endian u32 KLR1 length and the KLR1 bytes. The launcher validates the result, syncs and atomically replaces the journal record, and syncs the parent before releasing KRO1 or the guest response. The application's FS35 transaction remains separate.

KRC1 kind 3 looks up a committed record and kind 4 delivers it through KRR1. The next launch can recover either KLR1 arm from KRJ2 without a registration, peer, approval or provider send. KRJ1 retains its existing implicit synthetic tuple and recovery layout. A consumed record without a valid commit is unknown on restart.

## Reproduce and inspect

The Darwin arm64 `mac-resident` CI job uploads `darwin-resident-<head SHA>`. The archive contains the launcher, resident guest, compiler, packager, signed provider fixture, both fixture sources and `receipt.json`. The receipt records its exact checkout revision, signed roles and their SHA-256 and CDHash values, the registration digest, and the observed connect, submission, byte, commit, delivery and recovery evidence.

```sh
out=$(mktemp -d /private/tmp/amu-resident-provider.XXXXXX)
gh run download "$RUN_ID" --repo kotoba-lang/amu --name "darwin-resident-$HEAD_SHA" --dir "$out"
tar -xf "$out/darwin-resident-arm64.tar.gz" -C "$out"
for image in "$out"/*.macho; do
  /usr/bin/codesign --verify --strict "$image"
  /usr/bin/codesign --display --verbose=4 "$image" 2>&1 | grep -E '^(CDHash|Page size)='
  /usr/bin/shasum -a 256 "$image"
done
jq '{sourceRevision, artifacts, registeredProvider, cases: [.cases[] | select(.connectAttempts != null)]}' "$out/receipt.json"
state_id=$("$out/amu-cli.macho" init-resident-state "$out/state" | cut -d ' ' -f 2)
mkdir -m 700 "$out/stage"
"$out/amu-cli.macho" run-resident "$out/resident.macho" --state "$out/state" --state-id "$state_id" \
  --staging-root "$out/stage" --provider-fixture "$out/amu-resident-provider-fixture.macho"
```

The last command expects binary KRC1 records on stdin and writes KRO1 records to stdout. The gate is a runnable sample controller. It drives independent `transport-ok` and `transport-error` approvals, confirms usage 7/1 and the typed error, then uses kind 4 in a fresh launcher to deliver both records without redispatch. The same command verifies wrong tuple and identity, send and response faults, delayed responses and durable recovery around lost delivery, along with the synthetic and staging regressions.

```sh
work=$(mktemp -d /private/tmp/amu-resident-gate.XXXXXX)
python3 scripts/seed/check-macos-resident.py --limits --output "$work/gate"
```

## Bonsai evidence and open checks

The reported Bonsai deployment uses plaintext HTTP at `http://127.0.0.1:18234/v1/chat/completions` and reports model `ternary-bonsai-2.5-27b-pq2_0`. Its successful POST and provider provenance are observations of that deployment. The plaintext route lacks per-connection process identity and is disabled here. The pinned `f70247610` source shows the `.sock` option and direct server bind. The upstream usage and error source informed synthetic fixture shapes. [Argument handling](https://github.com/PrismML-Eng/llama.cpp/blob/f70247610/common/arg.cpp#L3366-L3377), [server binding](https://github.com/PrismML-Eng/llama.cpp/blob/f70247610/tools/server/server-http.cpp#L500-L518), [usage](https://github.com/PrismML-Eng/llama.cpp/blob/f70247610/tools/server/server-task.cpp#L357), [error](https://github.com/PrismML-Eng/llama.cpp/blob/f70247610/tools/server/server-common.cpp#L93)

For a proposed `bonsai-judah-loopback-v1`, Node Ops still needs to establish authorized maintenance and the deployed binary's direct private AF_UNIX bind and any simultaneous TCP/Unix bind requirement. `LOCAL_PEERTOKEN` looks up the peer socket's current `last_pid`. It carries no history of descriptor ownership. A production connection needs independently trusted launch-instance management and evidence that Bonsai itself binds, listens and accepts and never transfers or reuses that endpoint across exec or replacement. It also needs raw `stream:false` HTTP status, framing, bounded bytes and validated usage or error evidence, and an observed total deadline. This fixture gate leaves that provider disabled and Bonsai's production latency unmeasured.
