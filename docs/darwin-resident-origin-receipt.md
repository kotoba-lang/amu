# Darwin resident same-attempt origin receipt

This synthetic Darwin arm64 slice follows [Amu #1901](https://github.com/kotoba-lang/amu/issues/1901)
and [AWAI-131](https://linear.app/kotobalabs/issue/AWAI-131). Its base is [Amu #1907 at `d3ec11ce0ea9b01fe0b3fa9ae3af4f0224bb404e`](https://github.com/kotoba-lang/amu/tree/d3ec11ce0ea9b01fe0b3fa9ae3af4f0224bb404e).
The launcher uses the existing ad-hoc signed fixture on its private, authenticated AF_UNIX endpoint.
[Itonami's pinned policy](https://github.com/cloud-itonami/itonami-agent/blob/a3dd31840e6ac0b0e14f96e75c81e1db714b7688/docs/native-public-funds-broker-policy.md)
owns resolver integration, product qualification and SHA-256 of the actual product stdout, including the terminal LF.

## Capture and commit

The launcher takes the original run from its 16-byte generation token. The only attempt is 1. The approval reference is SHA-256 of the exact accepted KRC1 kind 2 payload after the 40-byte KRC1 header. The launcher checks the approval against the signed resident, live principal, pair, KLM1, token budget, expiry and immutable KPT1 registration. It computes the request-body SHA-256 over the byte vector it appends to the HTTP request. The pair is durably consumed in the existing journal and ledger before it starts the one send. The five-second shared turn deadline covers capture and commit.

The terminal HTTP reply uses #1907's fixed status and framing headers in their original order. After `Content-Length`, its optional origin fields are `X-Murakumo-Served-Model` and `X-Murakumo-Origin-Node`, in either order. Header names are ASCII case-insensitive. The only trimmed bytes at the value edges are space and tab. Exactly one of each must carry `amu-resident-fixture-v1` and `amu-fixture-node-v1` respectively. Identical duplicates, comma-joined values and wrong values make origin evidence ineligible. Unrecognized header lines and obsolete line continuations fail the HTTP framing check. The response ID comes from exactly one top-level JSON `id`. Its decoded bytes must be 1–32 bytes in `[A-Za-z0-9._-]`. The success body's `model` is a bounded display field. The authoritative model and node come from the authenticated response headers.

A 200 with validated KLR1, finish `stop` or `length`, coherent real usage and all required origin fields can make a KOR1. An independently validated KLR1 with missing or ineligible origin evidence commits with an empty receipt. This includes the fixture's typed 422 response. A send with no verifiable terminal commit remains unknown. The receipt retains bounded evidence and digests. The journal stores KLR1 separately within the same record, and it contains the existing result bytes.

All binary integers below use little-endian encoding. Digest fields use 64 lowercase ASCII hex digits.

| KRJ3 file offset | Bytes | Field |
|---|---:|---|
| 0 | 260 | KRJ2 header layout with magic `KRJ3`. Includes the raw 32-byte pair, signed artifact and KLM1 digests, token budget, result capacity, KPT1 digest, and `amu-program-resident-v1` plus LF. |
| 260 | 32 | Original generation in lowercase hex |
| 292 | 4 | Attempt, 1 |
| 296 | 64 | Accepted approval payload digest |
| 360 | 64 | Exact submitted HTTP body digest |
| 424 | 64 | Commit seal, SHA-256 of the 424-byte header followed by both lengths and both payloads in order |
| 488 | 8 | KLR1 length and receipt length, u32 each |
| 496 | Variable | Exact KLR1 followed by exact KOR1. Zero receipt length means committed ineligible. |

The consumed file has only the 424-byte header. Under the same state lease the launcher writes and syncs a pending full record, renames over the consumed file and syncs its parent before delivery. Recovery rereads and validates the seal, bounds, KLR1, receipt bindings and pinned tuple, and syncs the file and parent before exposure. The journal seal provides integrity checks inside the existing owned state root. Origin authentication comes from the pinned peer identity on the actual socket.

| KOR1 offset | Bytes | Field |
|---|---:|---|
| 0 | 4 | `KOR1` |
| 4 | 64 | Immutable KPT1 tuple digest |
| 68 | 64 | Accepted approval payload digest |
| 132 | 32 | Raw session and turn pair |
| 164 | 32 | Original generation in lowercase hex |
| 196 | 4 | Attempt, 1 |
| 200 | 64 | Exact HTTP request body digest |
| 264 | 64 | Canonical KLM1 digest |
| 328 | 64 | Validated KLR1 digest |
| 392 | 4 | Finish, 1 for `stop` and 2 for `length` |
| 396 | 16 | Actual prompt and completion usage, u64 each |
| 412 | 4 | Terminal HTTP status, 200 |
| 416 | 23 | Authenticated served-model bytes |
| 439 | 19 | Authenticated origin-node bytes |
| 458 | 1–32 | Response ID, ending at the receipt boundary |

## Controller lookup

Only the trusted launcher stdin accepts a KRC1 kind 7 query. Send the normal 40-byte header with the original pair, followed by the 32 lowercase ASCII hex digits of the original generation and u32 attempt 1. A malformed selector closes the generation with 69. The KRO1 frame bound is 66,156 bytes. With 65,536 text bytes, a seven-byte finish keyword and a 490-byte receipt, a kind 12 body can reach 66,141 bytes including the KRO1 header.

| KRO1 kind | Payload |
|---|---|
| 12 | u32 KLR1 length, exact KLR1, then exact KOR1 to end of frame |
| 13 | u32 KLR1 length and exact KLR1 from a legacy KRJ1/2. Receipt and original run binding are absent. |
| 14 | u32 KLR1 length and exact KLR1 from a KRJ3 commit with ineligible origin evidence |
| 6 | Empty. Unknown, corrupt, or original run mismatch |
| 8 | Empty. Pair never consumed and journal file absent |

Kind 3 continues to project only KLR1 via kind 10. Kind 4 and guest KRR1 retain their original KLR1-only grammar. Existing KRJ1/2 are read in place. The unchanged ledger prevents older launchers from retrying a consumed pair. Recovery uses the local journal and original identity. It requires zero resolver exchanges, approvals, connections or sends.

## Reproduction

From the fixed checkout on Darwin arm64, run the ordinary gate or add `--limits` for the extended gate used by the `mac-resident` job. Use separate output directories for those runs.

```sh
mkdir -p .agent-output
python3 scripts/seed/check-macos-resident.py --output "$PWD/.agent-output/origin-ordinary"
python3 scripts/seed/check-macos-resident.py --limits --output "$PWD/.agent-output/origin-extended"
```

The ordinary gate checks the actual signed fixture, including a display-model alias, duplicate and comma-folded evidence, and a typed ineligible result. It compares exact journal and lookup bytes, injects malformed journal records, forces pending-file sync failure and a post-sync delivery hold, and kills a real launcher after the fixture receives the request. The hosted gate exercises KRJ2 bytes seeded from live committed KLR1s. For an additional rollback probe with an actual historical writer and reader, download and unpack the existing #1907 bundle first. Pass the extracted directory as `--legacy-bundle` to the ordinary gate.

```sh
base=d3ec11ce0ea9b01fe0b3fa9ae3af4f0224bb404e
out="$PWD/.agent-output/base-1907"
gh run download 46259779790 --repo kotoba-lang/amu --name "darwin-resident-$base" --dir "$out"
tar -xzf "$out/darwin-resident-arm64.tar.gz" -C "$out"
python3 scripts/seed/check-macos-resident.py --legacy-bundle "$out" \
  --output "$PWD/.agent-output/origin-ordinary-with-legacy"
```

The `mac-selfhost-aiueos` workflow uploads `darwin-resident-<head SHA>`. The archive contains the five signed roles, fixture sources, and a sanitized receipt with fixed revision, artifact SHA-256 and CDHash, and observed counts. The recovery cases record both recovered payload SHA-256 values.
