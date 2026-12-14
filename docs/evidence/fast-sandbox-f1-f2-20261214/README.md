# KOTOBA-1043 · Fast Sandbox F1 Linux Resident Parity (`G1`) & Bidirectional Cross-ISA Resume (`G2`)

Date: `2026-12-14` (`2026-12-14T13:55:07Z`)  
Ticket: `KOTOBA-1043` (Parent: `KOTOBA-1041`, Handan Scope: `codex:KOTOBA-1041`)  
Base Commit: `773e3806ded2a1e85682bfc4d9c1fad096b1da64`  
Darwin Host (`21mbp`): `macOS-26.4-arm64-arm-64bit-Mach-O` (`aarch64-macos`)  
Linux Host (`gad`): `Linux x86_64 7.0.0-38-generic` (ephemeral tmpfs staging `/dev/shm/amu-fs-<pid>/`, zero harness writes to `/`)  
C compiler / C loader / Node / JVM / `.sh` / `.mjs`: **none (`false`)**

## Scope & Bootstrap Integrity

- Pure additive runtime, test, and verification modules:
  - [`seed/runtime/fast-sandbox-wire.kotoba`](../../../seed/runtime/fast-sandbox-wire.kotoba) — canonical pure-Kotoba wire codecs (`KRS1`, `KHT1`, `KMC1`, `KSB1`, `KRR1`/`KLR1`) + FIPS 180-4 SHA-256.
  - [`seed/tests/fast-sandbox-resident.kotoba`](../../../seed/tests/fast-sandbox-resident.kotoba) — unified stateful multi-turn Amu selfhost guest compiling natively on both `aarch64-macos` and `x86_64-linux`.
  - [`scripts/seed/check-fast-sandbox-cross-isa.py`](../../../scripts/seed/check-fast-sandbox-cross-isa.py) — cross-ISA orchestrator & receipt recorder.
- **Zero mutations** to `seed/FULL-MANIFEST`, `seed/bootstrap/aarch64-macos/*`, `seed/macos-cli-resident.kotoba`, or `scripts/seed/check-macos-resident.py`.
- Regression checks verified cleanly: `bin/amu check` on `seed/runtime/llm-v1-wire.kotoba`, `seed/runtime/fast-sandbox-wire.kotoba`, `seed/tests/macos-fs35.kotoba`; Darwin resident v1 smoke (`compile --runtime-profile amu-program-resident-v1` + `init-resident-state` + `run-resident` -> `KRO1`, exit `0`); `scripts/check-merge-guard.py` -> `PASS_MERGE_GUARD_CONTROLS`.

## Compilers & Reproducible Native Binaries

| Target ISA | Pinned Amu Compiler | Compiler SHA-256 | Guest Binary SHA-256 | Size (bytes) | Compile (ms) | Verification |
| --- | --- | --- | --- | ---: | ---: | --- |
| `aarch64-macos` | `seed/bootstrap/aarch64-macos/amu-cli.macho` (`amu-command-fs35`) | `5f1a22d630832478bd9691fe940a39314f89de64a250ca5647cfeb53e381e012` | `b631d0f212fcf93873d6c7eca30af485ffc7565112286bd9aac4138cef431701` | 149,568 | 255.222 | `codesign --verify --strict` PASS |
| `x86_64-linux` | `bin/amu-linux-x86_64` (`--target x86_64-linux --format static`) | `75eba86b4293c4ed44e41fa36082161e3bcf1ed4ba77c552ec10e11bb441282c` | `e5905dc517347e0a3b6d9df8900bd4b6f0a60056b843d635219ac90703c8e144` | 553,472 | 526.922 | Loaderless static ELF, `Seccomp=2` |

Combined guest source SHA-256: `c0fd65c91d432e592b9864ca09b3299675648242fec9358caae39b76fa19015d`.

## Gate G1 — `gad` `x86_64-linux` Resident & Peer-Identity Parity (`/dev/shm`)

| Case | Kind | Verdict | Observed Evidence |
| --- | --- | --- | --- |
| Verified `AF_UNIX` `SOCK_STREAM` multi-turn resident | Positive | **PASS** | `SO_PEERCRED` PID match (`2675688`), `/proc/<pid>/exe` SHA-256 exact match (`e5905dc5...`), `/proc/<pid>/fd` = `[0, 1, 2, 3]` (strictly 0–4), `NoNewPrivs=1`, `Seccomp=2` (`Seccomp_filters=1`), `selftest:ok`, `escape:refused`, 10 warm turns over same PID, clean exit `0` |
| Tampered binary SHA-256 (+1 byte) | Negative | **PASS (Refused)** | Refused before dispatch (`turns_dispatched = 0`, observed `237349d9...` != `e5905dc5...`) |
| Extra inherited FD (`fd 7` > 4) | Negative | **PASS (Refused)** | Refused before dispatch (`turns_dispatched = 0`, observed FDs `[0, 1, 2, 3, 7]`) |
| Forbidden syscall under `seccomp-bpf` | Negative | **PASS (Killed)** | Amu `KEXE_SANDBOX_PROBE=1` -> exit `120` (`KEXE_TRAP {:kind :signal :signal :SIGSYS}`); `prctl(NO_NEW_PRIVS)` + BPF blocking `SYS_socket`/`SYS_connect` -> `-31` (`-SIGSYS`) |
| Revoked grant & `:unknown` uncommitted turn | Negative | **PASS (Refused)** | `refuse:grant-revoked`, `refuse:unknown-turn`, `provider_calls = 0` |

## Gate G2 — Bidirectional Cross-ISA Resume (`gad x86_64-linux <-> 21mbp aarch64-darwin`)

Baseline single-ISA parity (`aarch64-macos` == `x86_64-linux` bit-for-bit):
- `value_cid`: `b384339e85d6137fb977956fc972d365223c59a63be25926fea40e5ac31e73b2`
- `acc`: `2681791612323806`
- `remaining_fuel`: `400` (budget `1000` - `10 * 50` steps - `100` provider turn)
- `journal_head`: `a71fd6ef785a35f9989469938a0a4a9c28bf2d37f8dd6d0e283f5d18320f462c`

| Direction / Control | Iterations | Verdict | Observed Evidence |
| --- | ---: | --- | --- |
| Direction A (`x86_64-linux -> aarch64-macos`) | 5 | **PASS** | `KRS1` 268 bytes (`52799fa5...`), `value_cid` bit-for-bit == baseline, `remaining_fuel == 400`, `provider_calls == 0` |
| Direction B (`aarch64-macos -> x86_64-linux`) | 5 | **PASS** | `KRS1` 268 bytes (`0b2b3d32...`), `value_cid` bit-for-bit == baseline, `remaining_fuel == 400`, `provider_calls == 0` |
| `RevokeGrant` between Pause & Resume | Both ISAs | **PASS (Refused)** | `refuse:grant-revoked\|provider_calls=0` on both `aarch64-macos` and `x86_64-linux` |
| Tampered `KRS1` (`budget_inflation`, `raw_handle_flag`, `secret_leak_flag`, `secret_leak_payload`, `raw_handle_payload`, `bad_program_digest`, `truncated_checkpoint`) | 7 × 2 ISAs | **PASS (Refused)** | All 14 checks refused fail-closed with exact reason and `provider_calls=0` |
| `:unknown` uncommitted `KRR1` turn on Resume | Both ISAs | **PASS (Refused)** | `refuse:unknown-turn\|provider_calls=0` on both `aarch64-macos` and `x86_64-linux` |

## Real Measured Latencies (`receipt.json`)

| Metric | Samples (`n`) | p50 (ms) | p95 (ms) | Min / Max (ms) |
| --- | ---: | ---: | ---: | --- |
| Compile `aarch64-macos` (`amu-command-fs35`) | 1 | 255.222 | 255.222 | 255.222 / 255.222 |
| Compile `x86_64-linux` (`--format static`) | 1 | 526.922 | 526.922 | 526.922 / 526.922 |
| Cold start `aarch64-macos` (`self-test`) | 5 | 2.970 | 112.425 | 2.687 / 139.762 |
| Cold start `x86_64-linux` (`self-test`) | 5 | 1.403 | 2.154 | 1.177 / 2.296 |
| Warm turn `x86_64-linux` resident (`AF_UNIX` + FS35) | 10 | 0.872 | 1.265 | 0.841 / 1.584 |
| `KRS1` Pause `x86_64-linux` (steps 0..5, 268 B) | 5 | 3.316 | 3.466 | 2.623 / 3.483 |
| `KRS1` Pause `aarch64-macos` (steps 0..5, 268 B) | 5 | 3.909 | 4.639 | 3.391 / 4.819 |
| Cross-ISA Resume `linux -> macos` (exec only) | 5 | 3.350 | 6.699 | 3.278 / 7.457 |
| Cross-ISA Resume `linux -> macos` (E2E incl. SSH) | 5 | 14.570 | 19.178 | 13.749 / 19.231 |
| Cross-ISA Resume `macos -> linux` (exec only) | 5 | 1.565 | 2.420 | 1.375 / 2.505 |
| Cross-ISA Resume `macos -> linux` (E2E incl. SSH) | 5 | 14.982 | 15.376 | 12.212 / 15.444 |

## `gad` Disk Safety (`/dev/shm` tmpfs Only)

- Ephemeral staging directory `/dev/shm/amu-fs-2675654` removed cleanly in `finally` (`staging_dir_removed = true`, `leftover_amu_fs_dirs_after = []`).
- Harness bytes written to `gad /`: **`0`**.
- `df -h / /dev/shm` before & after: `830G used / 61G avail (94%)` on `/` and `6.9G used / 39G avail (16%)` on `/dev/shm`.

## Reproduce

```sh
python3 scripts/seed/check-fast-sandbox-cross-isa.py --output "$(mktemp -d)"
```
