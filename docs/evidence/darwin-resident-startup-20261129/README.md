# Darwin resident startup peak

Amu item #903 follows Darwin resident lowering and steady-RSS work. The base is
`257586f2b03513b4ed2fbdc6edcdb5ac3341eba6` from #1905. The candidate role
binaries were first built at `2b2b608686e3d0f3581397469a9b871385c51891`.
Both sets were measured in the same worktree on a Mac16,10 arm64 host running
macOS 26.3.1 (a), build `25D771280a`. [Lowering issue #1901](https://github.com/kotoba-lang/amu/issues/1901) · [Base #1905 and its immutable evidence](https://github.com/kotoba-lang/amu/pull/1905) · [Stacked draft #1906 and exact-head bundle](https://github.com/kotoba-lang/amu/pull/1906).

## Normal signed runs

Each of the three trials per build used `run-resident --staging-root`. The
collector started with a 200 ms unloaded interval, observed startup through
KRO1 ready, waited 1.5 s with zero calls, sent two independently authorized
turns to the same resident PID, and waited 1.5 s after both commits. Each trial
closed stdin cleanly and restarted with 1.5 s of zero-call idle before
recovering the exact results and separate app heads with zero re-dispatches.
The compiler, signed resident and resident source hashes match across builds.
The launcher and packager changed. The same native compiler reproduced the
root fixed point.

| Build and trial | Initial ready (ms) | Initial peak RSS (B) | Ready idle RSS (B) | Post-two-turn RSS (B) | Restart idle RSS (B) | Restart peak RSS (B) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Base 1 | 507.450 | 126,615,552 | 9,420,800 | 10,387,456 | 9,437,184 | 126,599,168 |
| Base 2 | 296.570 | 126,550,016 | 9,420,800 | 10,387,456 | 9,437,184 | 126,599,168 |
| Base 3 | 253.852 | 126,615,552 | 9,420,800 | 10,387,456 | 9,437,184 | 126,550,016 |
| Candidate 1 | 265.328 | 21,921,792 | 5,603,328 | 6,586,368 | 5,619,712 | 21,987,328 |
| Candidate 2 | 291.974 | 21,921,792 | 5,603,328 | 6,586,368 | 5,619,712 | 22,642,688 |
| Candidate 3 | 245.973 | 21,970,944 | 5,603,328 | 6,586,368 | 5,619,712 | 21,970,944 |

The census recursively enumerates launch descendants with Darwin libproc. The
raw samples carry the PID, parent, command, RSS and physical footprint for
each observed process, and the bounds of each census. A PID contributes at
most once to each sum. The sampler tracks observed descendants through
reparenting by PID and birth time. RSS includes shared resident pages in
each process. Physical footprint comes from the kernel's per-process accounting
and the sum includes all roles when each footprint read succeeds. The normal
startup samples are separate from the signed phase tracers.

The requested startup and idle intervals were 2 ms and 100 ms. Observed
median startup intervals were 2.999–3.002 ms. Median ready-idle intervals
were 105.5–108.8 ms. The census observed compiler/extractor, packager, signer
and resident roles in each build's startup or restart windows. The maximum
initial-startup RSS fell from 126,615,552 to 21,970,944 B, an 82.6% reduction
in these observations. The highest restart startup observations were
126,599,168 and 22,642,688 B. Initial startup's highest concurrent footprint
sum fell from 123,077,832 to 18,334,800 B. The launcher contributed
112,476,808 and 7,766,568 B at those sums. Ready/post-turn/restart footprint
sums were at most 8,061,792/9,077,696/8,078,176 B in the base and
4,244,320/5,276,608/4,260,704 B in the candidate.

The sampler excludes censuses that cross the launch and ready boundaries.
A child can fork, exec and exit between censuses, so the maxima are observed
lower bounds. A child may be sampled between fork and exec, before it can be
classified. System services outside the measured process tree and the
collector itself are outside these sums. The normal samples do not establish
an instantaneous whole-system peak. [Structured measurement and role peaks](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/docs/evidence/darwin-resident-startup-20261129/measurement.json) · [Raw censuses and phase transitions](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/docs/evidence/darwin-resident-startup-20261129/samples.jsonl.gz).

## Pin phases on separately signed launchers

Native marks record elapsed time and launcher RSS immediately around each
read and native reply copy. Kotoba marks bracket the conversion to an i64
vector and, in the base, the extra payload slice. Candidate timings below
sum the marked operations across chunks, while the RSS column gives the
highest observation at the end of that operation. In the base each operation
runs once per helper. These are instrumented observations. The marker calls
and scheduling affect timings, especially when a segment spans a process
launch.

| Helper and phase | Base elapsed (ms) | Candidate elapsed (ms) | Base launcher RSS (B) | Candidate launcher RSS (B) |
| --- | ---: | ---: | ---: | ---: |
| Compiler native file read | 0.596 | 1.527 | 8,454,144 | 4,931,584 |
| Compiler native reply vector | 4.930 | 2.245 | 39,993,344 | 4,931,584 |
| Compiler Kotoba i64 conversion | 6.118 | 3.347 | 71,532,544 | 4,931,584 |
| Compiler Kotoba payload slice | 12.283 | — | 103,055,360 | — |
| Compiler pin, including SHA-256 | 79.281 | 80.937 | 103,088,128 | 4,931,584 |
| Packager native file read | 0.059 | 0.077 | 103,104,512 | 4,931,584 |
| Packager native reply vector | 0.169 | 0.109 | 105,218,048 | 4,931,584 |
| Packager Kotoba i64 conversion | 0.244 | 0.165 | 107,331,584 | 4,931,584 |
| Packager Kotoba payload slice | 0.557 | — | 109,445,120 | — |
| Packager pin, including SHA-256 | 4.247 | 3.834 | 109,445,120 | 4,931,584 |

The base compiler pin touched about 3.8 MB in native byte scratch and another
31.5 MB in each of three i64 vectors. The packager read reused the touched
native scratch and added about 2.1 MB in each vector. The candidate fills at
most 16 KiB in native scratch and reuses the pages for each reply and Kotoba
conversion. The incremental SHA state survives each scalar arena scope. The
base compiler pin grew the launcher from 4,636,672 to 103,088,128 B. The
candidate pin ended at 4,931,584 B.

A second pair of traced launchers paused at phase boundaries for `vmmap` and
`footprint`. The VM_ALLOCATE resident and dirty columns were both 96.9 MiB at
the end of the base compiler check and 3,376 KiB in the candidate. They were
109.0 MiB and 9,328 KiB just after exact signed-image equality checking, the
highest VM_ALLOCATE observations. After scope release and ready, they were
5,760 KiB and 2,032 KiB. The diagnostic launcher lifetime physical-footprint
peak was 110.1 MiB for the base and 10.2 MiB for the candidate. The ready
resident's VM_ALLOCATE pages were 32 KiB in both diagnostics. The compiler
child and launcher together account for the highest normal startup RSS.
The phase receipt also records source checking, compile, extraction,
packaging, signing, rebuild verification and resident startup separately.
[Phase timing and VM snapshots](phases.json) · [Raw marks from both diagnostic modes](https://github.com/kotoba-lang/amu/blob/2662335496d91cae3b477aa72bcba157e86dd800/docs/evidence/darwin-resident-startup-20261129/phase-events.jsonl.gz).

## Identity and native controls

The host opens each helper with no-follow and close-on-exec, checks that it
is a regular file within the existing size bound, and retains its descriptor.
The verifier requires the exact opened length and EOF. It retries interrupted
reads and fills short blocks before returning them to the SHA-256 loop.
After hashing and in each helper exec child, native code compares the held
file and original entry to the initial device, inode, mode, link count, size,
mtime and ctime. The path passed to exec is Darwin's file-ID path for the
held vnode, with an identity check on that path. An unavailable file-ID
path refuses execution. The helper installation is part of the trusted
launcher bundle. The check detects changes it observes, and the file-ID path
binds exec to the same vnode. The trust boundary includes the bundle owner,
who can still write owner-writable files.

Native controls compare the streamed digest against SHA-256 at SHA padding
and 16 KiB chunk boundaries, including exact EOF on aligned file sizes. The
signed launcher refuses a differently signed compiler or packager, in-place
corruption and truncation before startup, with zero provider calls. Additional
diagnostic launchers hold the opened compiler while the harness really
replaces its entry with byte-identical data or truncates its inode. Both
mutations refuse before ready. The existing injected staging EINTR is a
simulation. The SIGKILL cases kill real launcher and resident processes and
cover unknown after dispatch and exact committed-result/app-head recovery
with zero redelivery. The exact-head bundle receipt records all resident
cases and the PR lists the host, ordinary CLI, one-shot and FS35 gates.

## Signed inputs and reproduction

| File | Base SHA-256 | Candidate SHA-256 |
| --- | --- | --- |
| `amu-cli.macho` | `745a688ca63f34ae9b95f844ba665ebbbe939ecab5b06b5ecf2db5fa31ba2b4d` | `79981f90318d57202e36556b01fc2b946f151486194c2c0e6b8fc25eaf9f5d65` |
| `resident.macho` | `a76f0fc7fac668c7994753240ae79dd3a2ed07b7a7181e840c5b23678d32d7fa` | same |
| `amu-full-root.macho` | `c42113d89673128f99663f737361795c2112763fc9b8713862adab1bd35f3625` | same |
| `kotoba-packager-root.macho` | `bce51f96a0f6266091c7e94faa9e59382c4a071437a49d54534db2b183f16827` | `7dc0af44370191b6b74a1e9340a13d72ad7f97b5716b3ab3ae0228121a386ef9` |
| `llm-v1-darwin-resident.kotoba` | `a81f3bffe8f9fefcdc06590cd94def429f1bd8a2289fc2d6eca00227b89fe559` | same |

The baseline archive and receipt hashes are in the measurement JSON. Its
signed bundle is from [run 46245327024, artifact 15303059681](https://github.com/kotoba-lang/amu/actions/runs/46245327024/artifacts/15303059681).
The draft PR gives the candidate archive and receipt hashes with the exact-head
artifact. Run from the #1906 checkout on native Darwin arm64.

```sh
mkdir -p .agent-output
out=$(mktemp -d "$PWD/.agent-output/amu-resident-startup.XXXXXX")
mkdir -m 700 "$out/base" "$out/candidate" "$out/smoke-staging"
repo=kotoba-lang/amu
base=257586f2b03513b4ed2fbdc6edcdb5ac3341eba6
head=$(gh pr view 1906 -R "$repo" --json headRefOid --jq .headRefOid)
run=$(gh api "repos/$repo/actions/artifacts?name=darwin-resident-$head" \
  --jq '.artifacts | map(select(.expired == false)) | first | .workflow_run.id')
gh run download 46245327024 -R "$repo" -n "darwin-resident-$base" -D "$out/base"
gh run download "$run" -R "$repo" -n "darwin-resident-$head" -D "$out/candidate"
for build in base candidate; do
  tar -xzf "$out/$build/darwin-resident-arm64.tar.gz" -C "$out/$build"
  (cd "$out/$build" && jq -r '.artifacts[] | "\(.sha256)  \(.file)"' receipt.json | shasum -a 256 -c -)
  shasum -a 256 "$out/$build/darwin-resident-arm64.tar.gz" "$out/$build/receipt.json"
done
jq -e --arg head "$head" '.sourceRevision == $head' "$out/candidate/receipt.json"
cmp "$out/base/resident.macho" "$out/candidate/resident.macho"
cmp "$out/base/llm-v1-darwin-resident.kotoba" "$out/candidate/llm-v1-darwin-resident.kotoba"
cli="$out/candidate/amu-cli.macho"
state=$("$cli" init-resident-state "$out/smoke-state")
"$cli" run-resident "$out/candidate/resident.macho" --state "$out/smoke-state" \
  --state-id "${state#state-id }" --staging-root "$out/smoke-staging" \
  </dev/null >"$out/smoke.kro" 2>"$out/smoke.stderr"
python3 scripts/seed/measure-macos-resident-rss.py --libproc "$out/base" "$out/base-rss"
python3 scripts/seed/measure-macos-resident-rss.py --libproc "$out/candidate" "$out/candidate-rss"
python3 scripts/seed/check-macos-resident.py --limits --output "$out/resident-gate"
```

The phase tool uses the same signed compiler, packager and resident from each
bundle, with a separately signed diagnostic launcher. Run it once for timings
and once with snapshots for each build.

```sh
probe=docs/evidence/darwin-resident-startup-20261129/pin-phases.py
python3 "$probe" "$base" "$out/base" "$out/base-marks"
python3 "$probe" "$head" "$out/candidate" "$out/candidate-marks"
python3 "$probe" --snapshots "$base" "$out/base" "$out/base-vm"
python3 "$probe" --snapshots "$head" "$out/candidate" "$out/candidate-vm"
```

Kanji measured the full Itonami product separately on a 21mbp arm64 host
running macOS 26.4. At Itonami Agent `4884eba6f47e50e5d5b713ba7b7fc79a2e325697`
with the #1905 pin, the product observed up to 11,354,112 B of idle RSS and
128,466,944 B at startup, using requested intervals of 20 ms at startup and
100 ms at idle. Those values describe that product build and machine.
[Itonami measurement and methodology](https://github.com/cloud-itonami/itonami-agent/blob/4884eba6f47e50e5d5b713ba7b7fc79a2e325697/docs/macos-headless-resident-candidate.md).
