// Preview 4 benchmark harness (KOTOBA-1064 Wave 1+2+3, commit 5855d642f vs base 79219cf4b vs Apple Clang 17 vs rustc 1.98.0).
// Pure typed TypeScript for Node v26 (zero .sh, zero .mjs).
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

interface Stats {
  n: number
  p50Ms: number
  p95Ms: number
  q1Ms: number
  q3Ms: number
  iqrMs: number
  minMs: number
  maxMs: number
}

function quantile(sorted: number[], p: number): number {
  const idx = (sorted.length - 1) * p
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi) return sorted[lo]
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
}

function statsMs(samples: number[]): Stats {
  const s = [...samples].sort((a, b) => a - b)
  const q1 = quantile(s, 0.25)
  const p50 = quantile(s, 0.5)
  const q3 = quantile(s, 0.75)
  const p95 = quantile(s, 0.95)
  const r = (x: number) => Number(x.toFixed(3))
  return {n: s.length, p50Ms: r(p50), p95Ms: r(p95), q1Ms: r(q1), q3Ms: r(q3), iqrMs: r(q3 - q1), minMs: r(s[0]), maxMs: r(s[s.length - 1])}
}

function sha256File(p: string): string {
  return createHash('sha256').update(fs.readFileSync(p)).digest('hex')
}

function runTimed(cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv, timeoutMs = 120_000) {
  const t0 = process.hrtime.bigint()
  const r = spawnSync(cmd, args, {cwd, env: env ?? process.env, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024})
  const ms = Number(process.hrtime.bigint() - t0) / 1e6
  return {status: r.status ?? -1, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ms, error: r.error}
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      out[a.slice(2)] = argv[++i]
    }
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const ROOT = path.resolve(args.root ?? '/private/tmp/amu-r2-1064')
const CLI_DIR = path.resolve(args['cli-dir'] ?? path.join(ROOT, 'cli-p4'))
const AMU = path.join(CLI_DIR, 'amu')
const W3_ROOT = path.resolve(args['w3-root'] ?? path.join(ROOT, 'w/w3/u.macho'))
const BASE_ROOT = path.resolve(args['base-root'] ?? path.join(ROOT, 'w/base/base.macho'))
const PROJECTS_DIR = path.resolve(args.projects ?? path.join(ROOT, 'docs/benchmarks/real-projects-20261221/projects'))
const OUT_DIR = path.resolve(args.out ?? path.join(ROOT, 'out-preview4'))
const REPS = Number(args.reps ?? '24')
const WARMUP = Number(args.warmup ?? '2')
const CLANG = args.clang ?? '/usr/bin/clang'
const RUSTC = args.rustc ?? '/opt/homebrew/bin/rustc'
const CARGO = args.cargo ?? '/opt/homebrew/bin/cargo'
const MAKE = args.make ?? '/usr/bin/make'

fs.mkdirSync(OUT_DIR, {recursive: true})
const WORK = path.join(OUT_DIR, '_work')
fs.rmSync(WORK, {recursive: true, force: true})
fs.mkdirSync(WORK, {recursive: true})

const envPath = `${path.dirname(RUSTC)}:/usr/bin:/bin:/usr/sbin:/sbin`
const baseEnv = {...process.env, PATH: envPath, LANG: 'C'}

// Note: amu (amu-cli-host-cwd) resolves amu-full-root.macho relative to cwd=CLI_DIR OR we pass absolute paths.
function makeIsolatedHome(name: string): string {
  const h = path.join(WORK, `home-${name}`)
  fs.rmSync(h, {recursive: true, force: true})
  fs.mkdirSync(path.join(h, 'Library', 'Caches'), {recursive: true, mode: 0o700})
  fs.chmodSync(h, 0o700)
  return h
}

function runAmu(amuArgs: string[], home: string, cwd = CLI_DIR) {
  return runTimed(AMU, amuArgs, cwd, {...baseEnv, HOME: home})
}

function verLine(cmd: string, a: string[]): string {
  const r = runTimed(cmd, a, WORK, baseEnv)
  return (r.stdout || r.stderr).trim().split('\n')[0] ?? ''
}

const AMU_COMMIT = args['amu-commit'] ?? 'HEAD'
const AMU_BASE_COMMIT = args['amu-base-commit'] ?? '79219cf4b'
const loadStart = os.loadavg().map((x) => Number(x.toFixed(2)))
const environment = {
  schema: 'amu.preview4-benchmark-env.v1',
  collectedAt: new Date().toISOString(),
  hostname: os.hostname(),
  platform: `${process.platform}-${process.arch}`,
  osVersion: verLine('/usr/bin/sw_vers', ['-productVersion']),
  osBuild: verLine('/usr/bin/sw_vers', ['-buildVersion']),
  cpu: os.cpus()[0]?.model ?? 'unknown',
  logicalCores: os.cpus().length,
  totalMemGiB: Number((os.totalmem() / (1024 ** 3)).toFixed(2)),
  nodeVersion: process.version,
  clangVersion: verLine(CLANG, ['--version']),
  clangSha256: sha256File(CLANG),
  rustcVersion: verLine(RUSTC, ['--version']),
  cargoVersion: verLine(CARGO, ['--version']),
  amuCommit: AMU_COMMIT,
  amuBaseCommit: AMU_BASE_COMMIT,
  amuCliSha256: sha256File(AMU),
  amuFullRootSha256: sha256File(path.join(CLI_DIR, 'amu-full-root.macho')),
  amuPackagerSha256: sha256File(path.join(CLI_DIR, 'kotoba-packager-root.macho')),
  reps: REPS,
  warmup: WARMUP,
  loadStart,
}

// ---------- 1. Real multi-module projects ----------
const PROJECTS = [
  {
    name: 'syntax-conv',
    modules: 2,
    topology: 'chain',
    entry: 'kotoba/kotoba/compiler/refactor/syntax_conv.kotoba',
    leafFile: 'kotoba/kotoba/compiler/refactor/cst.kotoba',
    cSources: ['c/cst.c', 'c/syntax_conv.c'],
    cHeaders: ['c/cst.h'],
    cLeaf: 'c/cst.c',
    rustBin: 'syntax-conv',
  },
  {
    name: 'refactor-suite',
    modules: 4,
    topology: 'diamond',
    entry: 'kotoba/refactor_suite/entry.kotoba',
    leafFile: 'kotoba/kotoba/compiler/refactor/cst.kotoba',
    cSources: ['c/cst.c', 'c/syntax_conv.c', 'c/test_conv.c', 'c/entry.c'],
    cHeaders: ['c/cst.h', 'c/syntax_conv.h', 'c/test_conv.h'],
    cLeaf: 'c/cst.c',
    rustBin: 'refactor-suite',
  },
  {
    name: 'ksl-manifest',
    modules: 5,
    topology: 'fan-in',
    entry: 'kotoba/ksl_bench/entry.kotoba',
    leafFile: 'kotoba/ksl_bench/sha256.kotoba',
    cSources: ['c/sha256.c', 'c/posix_path.c', 'c/source_path.c', 'c/ksl_lock.c', 'c/entry.c'],
    cHeaders: ['c/sha256.h', 'c/posix_path.h', 'c/source_path.h', 'c/ksl_lock.h'],
    cLeaf: 'c/sha256.c',
    rustBin: 'ksl-manifest',
  },
]

const realRows: unknown[] = []
for (const p of PROJECTS) {
  console.log(`=== REAL PROJECT: ${p.name} ===`)
  const wd = path.join(WORK, `proj-${p.name}`)
  fs.cpSync(path.join(PROJECTS_DIR, p.name), wd, {recursive: true})
  const expected = JSON.parse(fs.readFileSync(path.join(wd, 'expected.json'), 'utf8'))
  const entryAbs = path.join(wd, p.entry)
  const srcAbs = path.join(wd, 'kotoba')
  const leafAbs = path.join(wd, p.leafFile)
  const leafOrig = fs.readFileSync(leafAbs, 'utf8')
  const home = makeIsolatedHome(p.name)
  const binOut = path.join(wd, 'out-amu')

  // Warm pins & cache once
  let r0 = runAmu(['compile', entryAbs, '--source-path', srcAbs, '-o', binOut], home)
  assert.equal(r0.status, 0, `amu init ${p.name}: ${r0.stderr}`)
  const runChk = runTimed(binOut, [], wd, baseEnv)
  assert.equal(runChk.status, expected.exit, `${p.name} exit mismatch`)
  assert.equal(runChk.stdout, expected.stdout.base, `${p.name} stdout mismatch`)
  const amuNoCache: number[] = []
  const amuColdFirst: number[] = []
  const amuWarmPinsMiss: number[] = []
  const amuWarmHit: number[] = []
  const amuWarmRun: number[] = []
  const amuCheckNoCache: number[] = []
  const amuCheckWarm: number[] = []
  const cO0: number[] = []
  const cO2: number[] = []
  const cMakeNoop: number[] = []
  const cMakeLeaf: number[] = []
  const rO0: number[] = []
  const rO2: number[] = []
  const cargoNoop: number[] = []
  const cargoLeaf: number[] = []

  // Setup split C Makefile
  const cBin = path.join(wd, 'out-c')
  const cObjs = p.cSources.map((s) => path.join(wd, s.replace(/\.c$/, '.o')))
  const makePath = path.join(wd, 'Makefile.bench')
  const rules = [
    `all: ${cBin}`,
    `${cBin}: ${cObjs.join(' ')}`,
    `\t${CLANG} -O0 ${cObjs.join(' ')} -o ${cBin}`,
    ...p.cSources.map((s) => {
      const o = path.join(wd, s.replace(/\.c$/, '.o'))
      const deps = [path.join(wd, s), ...p.cHeaders.map((h) => path.join(wd, h))].join(' ')
      return `${o}: ${deps}\n\t${CLANG} -O0 -c ${path.join(wd, s)} -o ${o}`
    }),
  ].join('\n') + '\n'
  fs.writeFileSync(makePath, rules)
  const cLeafAbs = path.join(wd, p.cLeaf)
  const cLeafOrig = fs.readFileSync(cLeafAbs, 'utf8')
  const mkInit = runTimed(MAKE, ['-f', makePath], wd, baseEnv)
  assert.equal(mkInit.status, 0, mkInit.stderr)

  // Setup Rust cargo incremental
  const rsDir = path.join(wd, 'rust')
  const rsLeafAbs = path.join(rsDir, 'src/main.rs')
  const rsLeafOrig = fs.readFileSync(rsLeafAbs, 'utf8')
  const cgInit = runTimed(CARGO, ['build', '--offline'], rsDir, baseEnv, 180_000)
  const hasCargo = cgInit.status === 0
  if (!hasCargo) console.log(`  WARN cargo build failed for ${p.name}: ${cgInit.stderr.slice(0, 200)}`)

  for (let i = 0; i < WARMUP + REPS; i++) {
    const keep = i >= WARMUP
    // amu --no-cache
    fs.rmSync(binOut, {force: true})
    let r = runAmu(['compile', entryAbs, '--source-path', srcAbs, '-o', binOut, '--no-cache'], home)
    assert.equal(r.status, 0, r.stderr)
    if (keep) amuNoCache.push(r.ms)

    // amu warm hit
    fs.rmSync(binOut, {force: true})
    r = runAmu(['compile', entryAbs, '--source-path', srcAbs, '-o', binOut], home)
    assert.equal(r.status, 0, r.stderr)
    if (keep) amuWarmHit.push(r.ms)

    // amu warm run
    r = runAmu(['run', entryAbs, '--source-path', srcAbs], home)
    assert.equal(r.status, expected.exit, r.stderr)
    if (keep) amuWarmRun.push(r.ms)

    // amu check no-cache & warm
    r = runAmu(['check', entryAbs, '--source-path', srcAbs, '--no-cache'], home)
    assert.equal(r.status, 0, r.stderr)
    if (keep) amuCheckNoCache.push(r.ms)
    r = runAmu(['check', entryAbs, '--source-path', srcAbs], home)
    assert.equal(r.status, 0, r.stderr)
    if (keep) amuCheckWarm.push(r.ms)

    // amu cold_first (completely empty cache, no pins.kci)
    const coldHome = makeIsolatedHome(`${p.name}-cold-${i}`)
    fs.rmSync(binOut, {force: true})
    r = runAmu(['compile', entryAbs, '--source-path', srcAbs, '-o', binOut], coldHome)
    assert.equal(r.status, 0, r.stderr)
    if (keep) amuColdFirst.push(r.ms)
    fs.rmSync(coldHome, {recursive: true, force: true})

    // amu warm_pins_miss (leaf edit with pins.kci already warm)
    fs.writeFileSync(leafAbs, `${leafOrig}\n;; bench-edit-${i}\n`)
    fs.rmSync(binOut, {force: true})
    r = runAmu(['compile', entryAbs, '--source-path', srcAbs, '-o', binOut], home)
    assert.equal(r.status, 0, r.stderr)
    if (keep) amuWarmPinsMiss.push(r.ms)
    fs.writeFileSync(leafAbs, leafOrig)

    // C unity -O0 and -O2
    const cSrcAbs = p.cSources.map((s) => path.join(wd, s))
    r = runTimed(CLANG, ['-O0', ...cSrcAbs, '-o', path.join(wd, 'c-o0')], wd, baseEnv)
    assert.equal(r.status, 0, r.stderr)
    if (keep) cO0.push(r.ms)
    r = runTimed(CLANG, ['-O2', ...cSrcAbs, '-o', path.join(wd, 'c-o2')], wd, baseEnv)
    assert.equal(r.status, 0, r.stderr)
    if (keep) cO2.push(r.ms)

    // C split make noop & leaf
    r = runTimed(MAKE, ['-f', makePath], wd, baseEnv)
    assert.equal(r.status, 0, r.stderr)
    if (keep) cMakeNoop.push(r.ms)
    fs.writeFileSync(cLeafAbs, `${cLeafOrig}\n/* bench-edit-${i} */\n`)
    r = runTimed(MAKE, ['-f', makePath], wd, baseEnv)
    assert.equal(r.status, 0, r.stderr)
    if (keep) cMakeLeaf.push(r.ms)
    fs.writeFileSync(cLeafAbs, cLeafOrig)

    // rustc -O0 and -O2
    r = runTimed(RUSTC, ['-C', 'opt-level=0', '--edition=2021', rsLeafAbs, '-o', path.join(wd, 'rs-o0')], wd, baseEnv)
    assert.equal(r.status, 0, r.stderr)
    if (keep) rO0.push(r.ms)
    r = runTimed(RUSTC, ['-C', 'opt-level=2', '--edition=2021', rsLeafAbs, '-o', path.join(wd, 'rs-o2')], wd, baseEnv)
    assert.equal(r.status, 0, r.stderr)
    if (keep) rO2.push(r.ms)

    if (hasCargo) {
      r = runTimed(CARGO, ['build', '--offline'], rsDir, baseEnv)
      assert.equal(r.status, 0, r.stderr)
      if (keep) cargoNoop.push(r.ms)
      fs.writeFileSync(rsLeafAbs, `${rsLeafOrig}\n// bench-edit-${i}\n`)
      r = runTimed(CARGO, ['build', '--offline'], rsDir, baseEnv)
      assert.equal(r.status, 0, r.stderr)
      if (keep) cargoLeaf.push(r.ms)
      fs.writeFileSync(rsLeafAbs, rsLeafOrig)
    }
  }

  const row = {
    project: p.name,
    modules: p.modules,
    topology: p.topology,
    amuNoCache: statsMs(amuNoCache),
    amuColdFirst: statsMs(amuColdFirst),
    amuWarmPinsMiss: statsMs(amuWarmPinsMiss),
    amuWarmHit: statsMs(amuWarmHit),
    amuWarmRun: statsMs(amuWarmRun),
    amuCheckNoCache: statsMs(amuCheckNoCache),
    amuCheckWarm: statsMs(amuCheckWarm),
    clangO0: statsMs(cO0),
    clangO2: statsMs(cO2),
    clangMakeNoop: statsMs(cMakeNoop),
    clangMakeLeaf: statsMs(cMakeLeaf),
    rustcO0: statsMs(rO0),
    rustcO2: statsMs(rO2),
    cargoNoop: hasCargo ? statsMs(cargoNoop) : null,
    cargoLeaf: hasCargo ? statsMs(cargoLeaf) : null,
    samples: {amuNoCache, amuColdFirst, amuWarmPinsMiss, amuWarmHit, amuWarmRun, amuCheckNoCache, amuCheckWarm, cO0, cO2, cMakeNoop, cMakeLeaf, rO0, rO2, cargoNoop, cargoLeaf},
  }
  realRows.push(row)
  console.log(`  amu no_cache=${row.amuNoCache.p50Ms}ms  cold_first=${row.amuColdFirst.p50Ms}ms  warm_pins_miss=${row.amuWarmPinsMiss.p50Ms}ms  hit=${row.amuWarmHit.p50Ms}ms  warm_run=${row.amuWarmRun.p50Ms}ms | C -O0=${row.clangO0.p50Ms}ms  -O2=${row.clangO2.p50Ms}ms  make-leaf=${row.clangMakeLeaf.p50Ms}ms  make-noop=${row.clangMakeNoop.p50Ms}ms | rustc -O0=${row.rustcO0.p50Ms}ms  -O2=${row.rustcO2.p50Ms}ms`)
  fs.rmSync(wd, {recursive: true, force: true})
}

fs.writeFileSync(path.join(OUT_DIR, 'real-projects-24reps.json'), JSON.stringify({schema: 'amu.preview4-real-projects.v1', environment, rows: realRows}, null, 2) + '\n')

// ---------- 2. Synthetic chain & fanout (128..4096) ----------
function genChainK(n: number): string {
  const ls = ['(ns main (:export [main]))', '(defn- f0 [x :i64] :i64 (+ x 1))']
  for (let i = 1; i < n; i++) ls.push(`(defn- f${i} [x :i64] :i64 (+ (f${i - 1} x) 1))`)
  ls.push(`(defn main [] :i64 (f${n - 1} 0))`)
  return ls.join('\n') + '\n'
}
function genChainC(n: number): string {
  const ls = ['#include <stdint.h>', 'static int64_t f0(int64_t x) { return x + 1; }']
  for (let i = 1; i < n; i++) ls.push(`static int64_t f${i}(int64_t x) { return f${i - 1}(x) + 1; }`)
  ls.push(`int main(void) { return (int)(f${n - 1}(0) & 127); }`)
  return ls.join('\n') + '\n'
}
function genChainR(n: number): string {
  const ls = ['fn f0(x: i64) -> i64 { x.wrapping_add(1) }']
  for (let i = 1; i < n; i++) ls.push(`fn f${i}(x: i64) -> i64 { f${i - 1}(x).wrapping_add(1) }`)
  ls.push(`fn main() { std::process::exit((f${n - 1}(0) & 127) as i32); }`)
  return ls.join('\n') + '\n'
}
function genFanoutK(n: number): string {
  const ls = ['(ns main (:export [main]))']
  for (let i = 0; i < n; i++) ls.push(`(defn- g${i} [x :i64] :i64 (+ x ${i + 1}))`)
  let acc = '(g0 x)'
  for (let i = 1; i < n; i++) acc = `(+ ${acc} (g${i} x))`
  ls.push(`(defn- top [x :i64] :i64 ${acc})`)
  ls.push(`(defn main [] :i64 (bit-and (top 1) 127))`)
  return ls.join('\n') + '\n'
}
function genFanoutC(n: number): string {
  const ls = ['#include <stdint.h>']
  for (let i = 0; i < n; i++) ls.push(`static int64_t g${i}(int64_t x) { return x + ${i + 1}; }`)
  const terms = Array.from({length: n}, (_, i) => `g${i}(x)`).join(' + ')
  ls.push(`static int64_t top(int64_t x) { return ${terms}; }`)
  ls.push(`int main(void) { return (int)(top(1) & 127); }`)
  return ls.join('\n') + '\n'
}
function genFanoutR(n: number): string {
  const ls: string[] = []
  for (let i = 0; i < n; i++) ls.push(`fn g${i}(x: i64) -> i64 { x.wrapping_add(${i + 1}) }`)
  let acc = 'g0(x)'
  for (let i = 1; i < n; i++) acc = `${acc}.wrapping_add(g${i}(x))`
  ls.push(`fn top(x: i64) -> i64 { ${acc} }`)
  ls.push(`fn main() { std::process::exit((top(1) & 127) as i32); }`)
  return ls.join('\n') + '\n'
}

const cfRows: unknown[] = []
const cfHome = makeIsolatedHome('cf')
for (const kind of ['chain', 'fanout'] as const) {
  for (const n of [128, 256, 512, 1024, 2048, 4096]) {
    const label = `${kind}-${n}`
    console.log(`=== SYNTH: ${label} ===`)
    const wd = path.join(WORK, label)
    fs.mkdirSync(wd, {recursive: true})
    const kSrc = path.join(wd, `${label}.kotoba`)
    const cSrc = path.join(wd, `${label}.c`)
    const rSrc = path.join(wd, `${label}.rs`)
    const kText = kind === 'chain' ? genChainK(n) : genFanoutK(n)
    fs.writeFileSync(kSrc, kText)
    fs.writeFileSync(cSrc, kind === 'chain' ? genChainC(n) : genFanoutC(n))
    fs.writeFileSync(rSrc, kind === 'chain' ? genChainR(n) : genFanoutR(n))
    const amuOut = path.join(wd, 'out-amu')

    const amuNoCache: number[] = []
    const amuColdFirst: number[] = []
    const amuWarmPinsMiss: number[] = []
    const amuWarmHit: number[] = []
    const cO0: number[] = []
    const cO2: number[] = []
    const rO0: number[] = []
    const rO2: number[] = []
    let amuOk = true
    const init = runAmu(['compile', kSrc, '-o', amuOut], cfHome)
    if (init.status !== 0) {
      console.log(`  amu FAILED ${label}: ${init.stderr.slice(0, 200)}`)
      amuOk = false
    }
    const repsHere = n >= 4096 ? 12 : REPS
    for (let i = 0; i < WARMUP + repsHere; i++) {
      const keep = i >= WARMUP
      if (amuOk) {
        fs.rmSync(amuOut, {force: true})
        let r = runAmu(['compile', kSrc, '-o', amuOut, '--no-cache'], cfHome)
        assert.equal(r.status, 0, r.stderr)
        if (keep) amuNoCache.push(r.ms)
        fs.rmSync(amuOut, {force: true})
        r = runAmu(['compile', kSrc, '-o', amuOut], cfHome)
        assert.equal(r.status, 0, r.stderr)
        if (keep) amuWarmHit.push(r.ms)
        const cfColdHome = makeIsolatedHome(`${label}-cold-${i}`)
        fs.rmSync(amuOut, {force: true})
        r = runAmu(['compile', kSrc, '-o', amuOut], cfColdHome)
        assert.equal(r.status, 0, r.stderr)
        if (keep) amuColdFirst.push(r.ms)
        fs.rmSync(cfColdHome, {recursive: true, force: true})
        fs.writeFileSync(kSrc, `${kText};; e${i}\n`)
        fs.rmSync(amuOut, {force: true})
        r = runAmu(['compile', kSrc, '-o', amuOut], cfHome)
        assert.equal(r.status, 0, r.stderr)
        if (keep) amuWarmPinsMiss.push(r.ms)
        fs.writeFileSync(kSrc, kText)
      }
      let r = runTimed(CLANG, ['-O0', cSrc, '-o', path.join(wd, 'c0')], wd, baseEnv)
      assert.equal(r.status, 0, r.stderr)
      if (keep) cO0.push(r.ms)
      r = runTimed(CLANG, ['-O2', cSrc, '-o', path.join(wd, 'c2')], wd, baseEnv)
      assert.equal(r.status, 0, r.stderr)
      if (keep) cO2.push(r.ms)
      r = runTimed(RUSTC, ['-C', 'opt-level=0', '--edition=2021', rSrc, '-o', path.join(wd, 'r0')], wd, baseEnv)
      assert.equal(r.status, 0, r.stderr)
      if (keep) rO0.push(r.ms)
      r = runTimed(RUSTC, ['-C', 'opt-level=2', '--edition=2021', rSrc, '-o', path.join(wd, 'r2')], wd, baseEnv)
      assert.equal(r.status, 0, r.stderr)
      if (keep) rO2.push(r.ms)
    }
    const row = {
      label,
      kind,
      n,
      reps: repsHere,
      amuNoCache: amuOk ? statsMs(amuNoCache) : null,
      amuColdFirst: amuOk ? statsMs(amuColdFirst) : null,
      amuWarmPinsMiss: amuOk ? statsMs(amuWarmPinsMiss) : null,
      amuWarmHit: amuOk ? statsMs(amuWarmHit) : null,
      clangO0: statsMs(cO0),
      clangO2: statsMs(cO2),
      rustcO0: statsMs(rO0),
      rustcO2: statsMs(rO2),
      samples: {amuNoCache, amuColdFirst, amuWarmPinsMiss, amuWarmHit, cO0, cO2, rO0, rO2},
    }
    cfRows.push(row)
    console.log(`  amu no_cache=${row.amuNoCache?.p50Ms ?? 'ERR'}ms  cold_first=${row.amuColdFirst?.p50Ms ?? 'ERR'}ms  warm_pins_miss=${row.amuWarmPinsMiss?.p50Ms ?? 'ERR'}ms  hit=${row.amuWarmHit?.p50Ms ?? 'ERR'}ms | C -O0=${row.clangO0.p50Ms}ms  -O2=${row.clangO2.p50Ms}ms | rustc -O0=${row.rustcO0.p50Ms}ms  -O2=${row.rustcO2.p50Ms}ms`)
    fs.rmSync(wd, {recursive: true, force: true})
  }
}

// ---------- 3. FULL-MANIFEST self-compile ----------
const fullDir = path.join(ROOT, 'w/full')
const fullPy = `import os, subprocess, time, hashlib
def run(exe):
  fd = os.open('${fullDir}', os.O_RDONLY|os.O_DIRECTORY)
  s = None
  try:
    if fd != 3:
      try: s = os.dup(3)
      except OSError: pass
      os.dup2(fd, 3)
    t0 = time.perf_counter()
    p = subprocess.run([exe, 'compile', 'full.kotoba', '--target', 'aarch64-macos', '--output', 'fb_bench.kseed'], cwd='${fullDir}', pass_fds=(3,), capture_output=True, timeout=180)
    dt = (time.perf_counter() - t0) * 1000.0
    assert p.returncode == 0, p.stderr
    with open('${fullDir}/fb_bench.kseed', 'rb') as fh:
      h = hashlib.sha256(fh.read()).hexdigest()[:16]
    return dt, h
  finally:
    if fd != 3:
      if s is not None: os.dup2(s, 3); os.close(s)
      else: os.close(3)
    os.close(fd)
base_res = [run('${BASE_ROOT}') for _ in range(5)]
w3_res = [run('${W3_ROOT}') for _ in range(5)]
print([round(x[0], 2) for x in base_res])
print([round(x[0], 2) for x in w3_res])
print(base_res[0][1], w3_res[0][1])
`
const fm = runTimed('/usr/bin/python3', ['-c', fullPy], WORK, baseEnv, 300_000)
let fullData: unknown = {error: fm.stderr}
if (fm.status === 0) {
  const lines = fm.stdout.trim().split('\n')
  const baseMs: number[] = JSON.parse(lines[0])
  const w3Ms: number[] = JSON.parse(lines[1])
  const [baseSha = '', w3Sha = ''] = (lines[2] ?? '').trim().split(' ')
  fullData = {
    baseSha256: baseSha,
    w3Sha256: w3Sha,
    byteIdentical: baseSha === w3Sha,
    base: statsMs(baseMs),
    w3: statsMs(w3Ms),
    samples: {baseMs, w3Ms},
  }
  console.log(`=== FULL-MANIFEST: base=${(fullData as any).base.p50Ms}ms (${baseSha})  w3=${(fullData as any).w3.p50Ms}ms (${w3Sha})  eq=${baseSha === w3Sha} ===`)
}

const loadEnd = os.loadavg().map((x) => Number(x.toFixed(2)))
fs.writeFileSync(path.join(OUT_DIR, 'chain-fanout-24reps.json'), JSON.stringify({schema: 'amu.preview4-chain-fanout.v1', environment: {...environment, loadEnd}, rows: cfRows}, null, 2) + '\n')
fs.writeFileSync(path.join(OUT_DIR, 'full-manifest.json'), JSON.stringify({schema: 'amu.preview4-full-manifest.v1', environment: {...environment, loadEnd}, fullManifest: fullData}, null, 2) + '\n')
fs.rmSync(WORK, {recursive: true, force: true})
console.log('DONE ALL')
