# Signed Darwin resident RSS comparison

Amu item #897 measures the signed upstream fixture on one Mac16,10 arm64 host running macOS 26.3.1 (a), build `25D771280a`. The baseline is [PR #1904](https://github.com/kotoba-lang/amu/pull/1904) at `8d57273107772679171f81d0a6deb0f0269458b5` from [signed artifact 15303025684](https://github.com/kotoba-lang/amu/actions/runs/46241899546/artifacts/15303025684). The candidate binaries were built at `2641c21d7d4bd4da3c682a22b0ae2a54ea5263d4` in [PR #1905](https://github.com/kotoba-lang/amu/pull/1905), stacked on #1904. The signed fixture bytes and source are identical across both builds. [Original Darwin lowering issue #1901](https://github.com/kotoba-lang/amu/issues/1901).

The collector made three sequential trials per build using the normal `run-resident --staging-root` command and private worktree-local state and staging directories. Each trial included 200 ms of unloaded observation after state initialization, startup to the first KRO1 record, 1.5 seconds of zero-call ready idle, two independently granted fixture turns in the same resident PID, 1.5 seconds of post-turn idle, clean EOF, and another launch with 1.5 seconds of zero-call idle. The restarted process returned both exact committed results and the separate app heads with zero dispatches.

| Build and trial | Initial startup (ms) | Initial startup peak (B) | Ready idle (B) | Two-turn idle (B) | Restart idle (B) | Restart peak (B) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline 1 | 265.025 | 124,125,184 | 117,407,744 | 118,456,320 | 117,407,744 | 126,156,800 |
| Baseline 2 | 233.514 | 126,107,648 | 117,407,744 | 118,456,320 | 117,407,744 | 125,845,504 |
| Baseline 3 | 238.683 | 126,058,496 | 117,407,744 | 118,456,320 | 117,407,744 | 126,124,032 |
| Candidate 1 | 583.912 | 126,435,328 | 9,420,800 | 10,354,688 | 9,420,800 | 126,173,184 |
| Candidate 2 | 227.968 | 126,320,640 | 9,420,800 | 10,354,688 | 9,420,800 | 126,238,720 |
| Candidate 3 | 236.013 | 126,271,488 | 9,420,800 | 10,354,688 | 9,420,800 | 126,435,328 |

Pre-launch RSS for the measured process tree was 0 B. Ready RSS was 116,015,104 → 8,028,160 B in the launcher/broker and 1,392,640 B in the resident. After two turns, the launcher/broker was 116,981,760 → 8,880,128 B and the resident was 1,474,560 B. All idle samples had those two processes and zero live helpers. The upstream candidate was 10,579,200 B below the 20,000,000 B threshold at ready. Kanji measures the full Itonami product separately.

The collector requested 15 ms startup and 100 ms idle intervals. Median observed intervals ranged from 23.3 to 25.9 ms during initial startup and 111.7 to 113.3 ms at ready. Each RSS sum uses one `ps` census and includes the launcher and its observed descendants, with shared pages counted in each process's RSS. The raw stream includes PIDs, parent PIDs, process roles, sampling brackets and phase transitions. Peak and idle statistics exclude censuses crossing a phase boundary. The external collector and diagnostic programs are outside the measured process tree. The census is sequential within each `ps` call and can miss subprocesses that fork and exit between samples. Startup peaks are observed lower bounds. [Measurement receipt](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/docs/evidence/darwin-resident-rss-20261129/receipt.json) · [Raw samples](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/docs/evidence/darwin-resident-rss-20261129/samples.jsonl.gz).

## Allocation diagnosis

A separately signed diagnostic launcher inserted a short pause before the read and after each preparation phase. On that build, the launcher rose from 4,571,136 to 103,071,744 B during the compiler pin check, then to 109,035,520 B after the packager pin check. The source check added 3,735,552 B, and rebuild plus full signed-image verification added 3,063,808 B. The pin checks use whole-file native byte and i64 vectors. The comparison above uses the uninstrumented signed launchers.

The native launcher now runs preparation in a scalar arena scope. The checked stage ownership flag, full signed-image hash and CodeDirectory hash survive in a caller-owned vector. The Darwin host scope release reclaims complete pages strictly inside the dead vector-item range and zeroes the dead words in the edge pages. The usual zeroing runs if the mapping replacement fails. The launcher acquires the state lease, starts and identifies the resident, and removes staging before publishing KRO1. Compiler, extractor, packager and signer remain transient children in the existing path.

At the first ready-idle diagnostic, the launcher `vmmap` VM_ALLOCATE resident and dirty columns both dropped from 108.6 MiB to 5,760 KiB. Launcher physical footprint fell from 115,065,456 to 6,996,472 B, while its lifetime footprint peak was 115,065,456 versus 115,229,320 B. The resident's ready footprint was 1,065,320 B in both builds. These diagnostics were collected after the RSS idle intervals.

## Signed inputs

| Role | File | Candidate SHA-256 |
| --- | --- | --- |
| Launcher and broker | `amu-cli.macho` | `745a688ca63f34ae9b95f844ba665ebbbe939ecab5b06b5ecf2db5fa31ba2b4d` |
| Resident | `resident.macho` | `a76f0fc7fac668c7994753240ae79dd3a2ed07b7a7181e840c5b23678d32d7fa` |
| Compiler and extractor | `amu-full-root.macho` | `c42113d89673128f99663f737361795c2112763fc9b8713862adab1bd35f3625` |
| Packager | `kotoba-packager-root.macho` | `bce51f96a0f6266091c7e94faa9e59382c4a071437a49d54534db2b183f16827` |

The packager emits the revised allocation release for host images. Its source, binary and unsigned fixed-point pins changed. The launcher embeds that new packager pin and the scoped preparation code, so its unity, source, unsigned and signed pins changed. Native repinning reproduced the full compiler fixed point. The signed guest retains 4 KiB SHA-256 signing pages and the same source hash `a81f3bffe8f9fefcdc06590cd94def429f1bd8a2289fc2d6eca00227b89fe559`. Strict signature verification passed for all four files in both measurements. [Complete pin and CDHash comparison](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/docs/evidence/darwin-resident-rss-20261129/receipt.json).

## Native regression evidence

The local signed suite at the measured code revision passed 79 resident cases, including 73 zero-dispatch cases and seven total fixed-provider dispatches. It covered independent turns in one resident PID, clean EOF, concurrent state-root lease refusal, a pre-spawn EINTR injected while the launcher held the lease, full cleanup and restart, and process-crash recovery. It verified that work stopped before durable commit remains unknown and that exact committed results and separate FS35 app heads recover with zero dispatches. Controls refused tampered artifact bytes, a different valid signature, each independently re-signed compiler/packager pin, and miswired FD 4. The EINTR control injects a native staging-operation return while the lease is held. The SIGKILL case before staging cleanup retained only its isolated private staging child by the existing contract. [Resident case receipt](resident-regression.json).

Ordinary CLI passed 116 observations, one-shot broker 25, native host 28, and FS35 27. The native host scope case checked an older live vector, nested rollback and zeroed reuse at both edges and within a reclaimed page. The one-shot ok and retryable-error Mach-O hashes match the earlier signed run. [One-shot baseline](https://github.com/kotoba-lang/amu/pull/1903).

## Reproduce

Use the head and run from the signed artifact link in [PR #1905](https://github.com/kotoba-lang/amu/pull/1905), then run from the candidate Amu checkout on Darwin arm64.

```sh
mkdir -p .agent-output
out=$(mktemp -d "$PWD/.agent-output/amu-resident-rss.XXXXXX")
mkdir -m 700 "$out/baseline" "$out/candidate"
gh run download 46241899546 -R kotoba-lang/amu -n darwin-resident-8d57273107772679171f81d0a6deb0f0269458b5 -D "$out/baseline"
gh run download "$RUN_ID" -R kotoba-lang/amu -n "darwin-resident-$HEAD_SHA" -D "$out/candidate"
for build in baseline candidate; do
    tar -xzf "$out/$build/darwin-resident-arm64.tar.gz" -C "$out/$build"
    jq -r --arg build "$build" '.[$build].artifacts | to_entries[] | "\(.value)  \(.key)"' \
        docs/evidence/darwin-resident-rss-20261129/receipt.json > "$out/$build.sha256"
    (cd "$out/$build" && shasum -a 256 -c "$out/$build.sha256")
done
python3 scripts/seed/measure-macos-resident-rss.py "$out/baseline" "$out/baseline-rss"
python3 scripts/seed/measure-macos-resident-rss.py "$out/candidate" "$out/candidate-rss"
python3 scripts/seed/check-macos-resident.py --limits --output "$out/resident-gate"
```

The [measurement receipt](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/docs/evidence/darwin-resident-rss-20261129/receipt.json) lists the exact hashes for comparison. The collector verifies strict code signatures, exercises the normal entry and records the process census and per-role diagnostics.
