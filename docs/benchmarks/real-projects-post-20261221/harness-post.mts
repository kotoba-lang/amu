// Post-change paired benchmark harness for KOTOBA-1064 (combined PR #1984 opt2_d4 + PR #1985 KPC1).
// Pure typed TypeScript executed directly with Node v26 (zero .sh, zero .mjs, zero .py).
// Measures post-change Amu (5ed0dd12) vs pre-change Amu (e7de972b) vs Apple Clang 17 vs Rust 1.95.0.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'

type Lang = 'amu' | 'c' | 'rs'
type Variant = 'base' | 'leaf' | 'caller'
type Scenario = 'clean' | 'noop' | 'leaf' | 'caller'

interface ProjectSpec {
  name: string
  modules: number
  topology: string
  kotobaEntry: string
  cSources: string[]
  cHeaders: string[]
  cLeafUnit: string
  cCallerUnit: string
  rustBin: string
  rustMain: string
}

interface EditSpec {
  description: string
  replacements: Record<'kotoba' | 'c' | 'rust', {file: string; find: string; replace: string}>
}

interface ExpectedSpec {
  project: string
  exit: number
  stdout: Record<Variant, string>
}

interface TrialRecord {
  round: number
  perm: string
  lang: Lang
  scenario: Scenario
  wallNs: number
  outputBytes: number
  outputSha256: string
  stdoutSha256: string
  loadBefore: [number, number, number]
  loadAfter: [number, number, number]
  cUnitsCompiled?: number
  cLinked?: boolean
  cargoFresh?: boolean
  amuCacheStatus?: string | null
  ok: boolean
  error?: string
}

interface RssProbe {
  lang: Lang
  scenario: Scenario
  wallMs: number
  maxRssBytes: number
  peakFootprintBytes: number
}

interface GroupSummary {
  n: number
  p50Ms: number
  p95Ms: number
  minMs: number
  maxMs: number
  outputBytes: number | null
  maxRssBytes: number | null
  peakFootprintBytes: number | null
  ratioToCP50: number | null
  ratioToCP95: number | null
}

const PERMS: ReadonlyArray<readonly Lang[]> = [
  ['amu', 'c', 'rs'],
  ['rs', 'c', 'amu'],
  ['c', 'amu', 'rs'],
  ['c', 'rs', 'amu'],
  ['rs', 'amu', 'c'],
  ['amu', 'rs', 'c'],
]

const PROJECTS: ProjectSpec[] = [
  {
    name: 'syntax-conv',
    modules: 2,
    topology: 'chain',
    kotobaEntry: 'kotoba/kotoba/compiler/refactor/syntax_conv.kotoba',
    cSources: ['c/cst.c', 'c/syntax_conv.c'],
    cHeaders: ['c/cst.h'],
    cLeafUnit: 'c/cst.c',
    cCallerUnit: 'c/syntax_conv.c',
    rustBin: 'syntax-conv',
    rustMain: 'rust/src/main.rs',
  },
  {
    name: 'refactor-suite',
    modules: 4,
    topology: 'diamond',
    kotobaEntry: 'kotoba/refactor_suite/entry.kotoba',
    cSources: ['c/cst.c', 'c/syntax_conv.c', 'c/test_conv.c', 'c/entry.c'],
    cHeaders: ['c/cst.h', 'c/syntax_conv.h', 'c/test_conv.h'],
    cLeafUnit: 'c/cst.c',
    cCallerUnit: 'c/test_conv.c',
    rustBin: 'refactor-suite',
    rustMain: 'rust/src/main.rs',
  },
  {
    name: 'ksl-manifest',
    modules: 5,
    topology: 'fan-in',
    kotobaEntry: 'kotoba/ksl_bench/entry.kotoba',
    cSources: ['c/sha256.c', 'c/posix_path.c', 'c/source_path.c', 'c/ksl_lock.c', 'c/entry.c'],
    cHeaders: ['c/sha256.h', 'c/posix_path.h', 'c/source_path.h', 'c/ksl_lock.h'],
    cLeafUnit: 'c/sha256.c',
    cCallerUnit: 'c/ksl_lock.c',
    rustBin: 'ksl-manifest',
    rustMain: 'rust/src/main.rs',
  },
]

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const k = a.slice(2)
      const v = argv[i + 1]
      assert(v !== undefined && !v.startsWith('--'), `missing value for --${k}`)
      out[k] = v
      i++
    }
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const AMU_POST = path.resolve(args['amu-post'] ?? 'bin/amu')
const AMU_PRE = path.resolve(args['amu-pre'] ?? 'bin/amu-pre')
const RUSTC = path.resolve(args.rustc ?? 'rustc')
const CARGO = path.resolve(args.cargo ?? 'cargo')
const CLANG = args.clang ?? '/usr/bin/clang'
const PROJECTS_DIR = path.resolve(args.projects ?? 'projects')
const REPO_SRC = path.resolve(args['repo-src'] ?? 'src')
const OUT_DIR = path.resolve(args.out ?? 'out')
const REPS = Number(args.reps ?? '24')
const LAYERS = new Set((args.layers ?? 'dev-fresh,release-fresh,incremental,runtime,stages,paired-pre-post').split(','))
const WORK_ROOT = path.resolve(args.work ?? path.join(OUT_DIR, '_work'))
const PRE_REVISION = args['pre-revision'] ?? 'e7de972b4778920f06ea9386e63af488c2c954fd'
const POST_REVISION = args['post-revision'] ?? '5ed0dd128ff674501776a63166b36fb0d56b2517'

assert(REPS >= 24 && REPS % 6 === 0, `reps must be >=24 and divisible by 6 (got ${REPS})`)
fs.mkdirSync(OUT_DIR, {recursive: true})
fs.mkdirSync(WORK_ROOT, {recursive: true})

const sha256File = (fp: string): string => createHash('sha256').update(fs.readFileSync(fp)).digest('hex')
const sha256Text = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex')

function runCmd(cmd: string, cmdArgs: string[], cwd: string, env?: NodeJS.ProcessEnv, timeoutMs = 60000) {
  const t0 = process.hrtime.bigint()
  const r = spawnSync(cmd, cmdArgs, {cwd, env: env ?? process.env, encoding: 'utf8', timeout: timeoutMs})
  const ns = Number(process.hrtime.bigint() - t0)
  return {ns, status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error}
}

function cmdOutput(cmd: string, cmdArgs: string[]): string {
  const r = spawnSync(cmd, cmdArgs, {encoding: 'utf8', timeout: 15000})
  return (r.stdout ?? '').trim()
}

function loadAvg(): [number, number, number] {
  const [a, b, c] = os.loadavg()
  return [Number(a.toFixed(3)), Number(b.toFixed(3)), Number(c.toFixed(3))]
}

function cpuSample(): [number, number] {
  const cs = os.cpus().map((x) => x.times)
  const idle = cs.reduce((v, t) => v + t.idle, 0)
  const total = cs.reduce((v, t) => v + t.idle + t.user + t.sys + t.irq + t.nice, 0)
  return [idle, total]
}

async function sampleQuiet(windowMs = 1100): Promise<number> {
  const [a, b] = cpuSample()
  await wait(windowMs)
  const [c, d] = cpuSample()
  assert(d > b, 'CPU total counter did not advance')
  return Number((1 - (c - a) / (d - b)).toFixed(4))
}

async function waitQuiet(maxTries = 18): Promise<{samples: number[]; finalBusy: number; quiet: boolean}> {
  const samples: number[] = [await sampleQuiet()]
  for (let i = 0; i < maxTries && samples.at(-1)! > 0.1; i++) {
    samples.push(await sampleQuiet())
  }
  const finalBusy = samples.at(-1)!
  return {samples, finalBusy, quiet: finalBusy <= 0.1}
}

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0
  if (q === 0.5 && sorted.length % 2 === 0) {
    return (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
  }
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1))
  return sorted[idx]
}

function statsMs(valuesMs: number[]) {
  const s = [...valuesMs].sort((a, b) => a - b)
  return {
    n: s.length,
    minMs: s.length ? Number(s[0].toFixed(3)) : 0,
    p50Ms: Number(percentile(s, 0.5).toFixed(3)),
    p95Ms: Number(percentile(s, 0.95).toFixed(3)),
    maxMs: s.length ? Number(s[s.length - 1].toFixed(3)) : 0,
  }
}

function parseTimeL(stderr: string): {maxRssBytes: number; peakFootprintBytes: number} {
  const rssMatch = stderr.match(/(\d+)\s+maximum resident set size/)
  const fpMatch = stderr.match(/(\d+)\s+peak memory footprint/)
  return {
    maxRssBytes: rssMatch ? Number(rssMatch[1]) : 0,
    peakFootprintBytes: fpMatch ? Number(fpMatch[1]) : 0,
  }
}

function rssMeasure(cmd: string, cmdArgs: string[], cwd: string, env?: NodeJS.ProcessEnv): {wallMs: number; maxRssBytes: number; peakFootprintBytes: number} {
  const r = runCmd('/usr/bin/time', ['-l', cmd, ...cmdArgs], cwd, env, 60000)
  assert.equal(r.status, 0, `rss probe failed: ${cmd} ${cmdArgs.join(' ')}\n${r.stderr}`)
  const mem = parseTimeL(r.stderr)
  return {wallMs: Number((r.ns / 1e6).toFixed(3)), ...mem}
}

function medianOf(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b)
  return percentile(s, 0.5)
}

function copyDir(src: string, dst: string) {
  fs.cpSync(src, dst, {recursive: true})
}

function editKey(lang: Lang): 'kotoba' | 'c' | 'rust' {
  return lang === 'amu' ? 'kotoba' : lang === 'rs' ? 'rust' : 'c'
}

function applyEdit(wd: string, edit: EditSpec, lang: Lang) {
  const spec = edit.replacements[editKey(lang)]
  const fp = path.join(wd, spec.file)
  const txt = fs.readFileSync(fp, 'utf8')
  const parts = txt.split(spec.find)
  assert.equal(parts.length, 2, `edit target in ${spec.file} expected 1 match, got ${parts.length - 1}`)
  fs.writeFileSync(fp, parts[0] + spec.replace + parts[1], 'utf8')
}

function verifyBinary(binPath: string, expected: ExpectedSpec, variant: Variant): string {
  const r = runCmd(binPath, [], path.dirname(binPath), undefined, 15000)
  assert.equal(r.status, expected.exit, `binary ${binPath} exited ${r.status} (expected ${expected.exit}): ${r.stderr}`)
  assert.equal(r.stderr, '', `binary ${binPath} wrote stderr: ${r.stderr}`)
  assert.equal(r.stdout, expected.stdout[variant], `binary ${binPath} stdout mismatch: got ${JSON.stringify(r.stdout)} want ${JSON.stringify(expected.stdout[variant])}`)
  return sha256Text(r.stdout)
}

function rustEnv(): NodeJS.ProcessEnv {
  const binDir = path.dirname(RUSTC)
  return {...process.env, RUSTC, PATH: `${binDir}:${process.env.PATH ?? '/usr/bin:/bin'}`}
}

function collectSourceHashes(proj: ProjectSpec): Record<string, string> {
  const dir = path.join(PROJECTS_DIR, proj.name)
  const out: Record<string, string> = {}
  const walk = (d: string) => {
    for (const ent of fs.readdirSync(d, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
      const fp = path.join(d, ent.name)
      if (ent.isDirectory()) {
        if (ent.name === 'target') continue
        walk(fp)
      } else {
        out[path.relative(dir, fp)] = sha256File(fp)
      }
    }
  }
  walk(dir)
  return out
}

function dirSizeBytes(dir: string): number {
  if (!fs.existsSync(dir)) return 0
  let total = 0
  for (const ent of fs.readdirSync(dir, {withFileTypes: true})) {
    const fp = path.join(dir, ent.name)
    if (ent.isDirectory()) total += dirSizeBytes(fp)
    else total += fs.statSync(fp).size
  }
  return total
}

function summarize(trials: TrialRecord[], rssProbes: RssProbe[], scenarios: Scenario[]): Record<string, Record<Lang, GroupSummary>> {
  const out: Record<string, Record<Lang, GroupSummary>> = {}
  for (const sc of scenarios) {
    const byLang = {} as Record<Lang, GroupSummary>
    for (const lang of ['amu', 'c', 'rs'] as Lang[]) {
      const okRows = trials.filter((t) => t.scenario === sc && t.lang === lang && t.ok)
      const ms = okRows.map((t) => t.wallNs / 1e6).sort((a, b) => a - b)
      const rss = rssProbes.filter((p) => p.lang === lang && p.scenario === sc)
      const bytes = okRows.length > 0 ? okRows[okRows.length - 1].outputBytes : null
      byLang[lang] = {
        n: okRows.length,
        p50Ms: Number(percentile(ms, 0.5).toFixed(3)),
        p95Ms: Number(percentile(ms, 0.95).toFixed(3)),
        minMs: ms.length ? Number(ms[0].toFixed(3)) : 0,
        maxMs: ms.length ? Number(ms[ms.length - 1].toFixed(3)) : 0,
        outputBytes: bytes,
        maxRssBytes: rss.length ? Math.round(medianOf(rss.map((x) => x.maxRssBytes))) : null,
        peakFootprintBytes: rss.length ? Math.round(medianOf(rss.map((x) => x.peakFootprintBytes))) : null,
        ratioToCP50: null,
        ratioToCP95: null,
      }
    }
    const c50 = byLang.c.p50Ms
    const c95 = byLang.c.p95Ms
    for (const lang of ['amu', 'c', 'rs'] as Lang[]) {
      byLang[lang].ratioToCP50 = c50 > 0 ? Number((byLang[lang].p50Ms / c50).toFixed(3)) : null
      byLang[lang].ratioToCP95 = c95 > 0 ? Number((byLang[lang].p95Ms / c95).toFixed(3)) : null
    }
    out[sc] = byLang
  }
  return out
}

function amuHashes(cliPath: string) {
  const d = path.dirname(cliPath)
  return {
    cliPath,
    cliSha256: sha256File(cliPath),
    fullRootSha256: fs.existsSync(path.join(d, 'amu-full-root.macho')) ? sha256File(path.join(d, 'amu-full-root.macho')) : null,
    packagerRootSha256: fs.existsSync(path.join(d, 'kotoba-packager-root.macho')) ? sha256File(path.join(d, 'kotoba-packager-root.macho')) : null,
  }
}

function buildEnvironment() {
  const driverDylib = fs.readdirSync(path.resolve(path.dirname(RUSTC), '../lib')).find((f) => f.startsWith('librustc_driver-') && f.endsWith('.dylib'))
  const env = {
    schema: 'amu.real-projects-post-env.v1',
    collectedAt: new Date().toISOString(),
    preRevision: PRE_REVISION,
    postRevision: POST_REVISION,
    host: {
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      osVersion: cmdOutput('sw_vers', ['-productVersion']),
      osBuild: cmdOutput('sw_vers', ['-buildVersion']),
      kernel: cmdOutput('uname', ['-a']),
      cpu: cmdOutput('sysctl', ['-n', 'machdep.cpu.brand_string']),
      physicalCores: Number(cmdOutput('sysctl', ['-n', 'hw.physicalcpu'])),
      logicalCores: Number(cmdOutput('sysctl', ['-n', 'hw.logicalcpu'])),
      memBytes: Number(cmdOutput('sysctl', ['-n', 'hw.memsize'])),
      sdkVersion: cmdOutput('xcrun', ['--show-sdk-version']),
      loadAvg: loadAvg(),
      nodeVersion: process.version,
    },
    amuPre: amuHashes(AMU_PRE),
    amuPost: amuHashes(AMU_POST),
    clang: {
      path: CLANG,
      version: cmdOutput(CLANG, ['--version']),
      sha256: sha256File(CLANG),
    },
    rust: {
      rustcPath: RUSTC,
      rustcVersion: cmdOutput(RUSTC, ['--version', '--verbose']),
      rustcSha256: sha256File(RUSTC),
      driverDylib: driverDylib ?? null,
      driverSha256: driverDylib ? sha256File(path.resolve(path.dirname(RUSTC), '../lib', driverDylib)) : null,
      cargoPath: CARGO,
      cargoVersion: cmdOutput(CARGO, ['--version']),
      cargoSha256: sha256File(CARGO),
    },
    harness: {
      path: path.basename(import.meta.filename),
      sha256: sha256File(import.meta.filename),
      reps: REPS,
      permutations: PERMS.map((p) => p.join('')),
    },
    projects: Object.fromEntries(PROJECTS.map((p) => [p.name, {modules: p.modules, topology: p.topology, sources: collectSourceHashes(p)}])),
  }
  fs.writeFileSync(path.join(OUT_DIR, 'environment.json'), JSON.stringify(env, null, 2) + '\n')
  return env
}

function makeFreshCompileFn(proj: ProjectSpec, optLevel: '0' | '2') {
  return (lang: Lang, wd: string, outBin: string): {wallNs: number; status: number | null; stderr: string} => {
    const rEnv = rustEnv()
    if (lang === 'amu') {
      const r = runCmd(AMU_POST, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', outBin, '--no-cache'], wd)
      return {wallNs: r.ns, status: r.status, stderr: r.stderr}
    } else if (lang === 'c') {
      const r = runCmd(CLANG, ['-std=c17', `-O${optLevel}`, ...proj.cSources, '-o', outBin], wd)
      return {wallNs: r.ns, status: r.status, stderr: r.stderr}
    } else {
      const r = runCmd(RUSTC, ['--edition=2021', '-C', `opt-level=${optLevel}`, proj.rustMain, '-o', outBin], wd, rEnv)
      return {wallNs: r.ns, status: r.status, stderr: r.stderr}
    }
  }
}

async function runFreshLayer(proj: ProjectSpec, layerName: 'dev-fresh' | 'release-fresh', optLevel: '0' | '2', scenarios: Scenario[]) {
  const projDir = path.join(PROJECTS_DIR, proj.name)
  const expected: ExpectedSpec = JSON.parse(fs.readFileSync(path.join(projDir, 'expected.json'), 'utf8'))
  const leafEdit: EditSpec = JSON.parse(fs.readFileSync(path.join(projDir, 'edits/leaf.json'), 'utf8'))
  const callerEdit: EditSpec = JSON.parse(fs.readFileSync(path.join(projDir, 'edits/caller.json'), 'utf8'))
  const compile = makeFreshCompileFn(proj, optLevel)
  const trials: TrialRecord[] = []
  const excluded: Array<{scenario: Scenario; reason: string; quiet: {samples: number[]; finalBusy: number; quiet: boolean}; load: [number, number, number]}> = []
  const rssProbes: RssProbe[] = []
  const rEnv = rustEnv()

  // Warmup once per lang
  {
    const wd = path.join(WORK_ROOT, `warm-${proj.name}-${layerName}`)
    fs.rmSync(wd, {recursive: true, force: true})
    copyDir(projDir, wd)
    for (const lang of ['amu', 'c', 'rs'] as Lang[]) {
      const outBin = path.join(wd, `w-${lang}`)
      const res = compile(lang, wd, outBin)
      assert.equal(res.status, 0, `warmup ${proj.name} ${layerName} ${lang}: ${res.stderr}`)
      verifyBinary(outBin, expected, 'base')
    }
    fs.rmSync(wd, {recursive: true, force: true})
  }

  // RSS probes (5 reps outside wall timer)
  {
    const wd = path.join(WORK_ROOT, `rss-${proj.name}-${layerName}`)
    fs.rmSync(wd, {recursive: true, force: true})
    copyDir(projDir, wd)
    for (const lang of ['amu', 'c', 'rs'] as Lang[]) {
      for (let k = 0; k < 5; k++) {
        const outBin = path.join(wd, `r-${lang}-${k}`)
        let mem: {wallMs: number; maxRssBytes: number; peakFootprintBytes: number}
        if (lang === 'amu') mem = rssMeasure(AMU_POST, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', outBin, '--no-cache'], wd)
        else if (lang === 'c') mem = rssMeasure(CLANG, ['-std=c17', `-O${optLevel}`, ...proj.cSources, '-o', outBin], wd)
        else mem = rssMeasure(RUSTC, ['--edition=2021', '-C', `opt-level=${optLevel}`, proj.rustMain, '-o', outBin], wd, rEnv)
        for (const sc of scenarios) rssProbes.push({lang, scenario: sc, ...mem})
      }
    }
    fs.rmSync(wd, {recursive: true, force: true})
  }

  const quietBefore = await waitQuiet()
  const loadStart = loadAvg()
  const startedAt = new Date().toISOString()

  for (let round = 0; round < REPS; round++) {
    const perm = PERMS[round % 6]
    const permName = perm.join('')
    for (const sc of scenarios) {
      const wd = path.join(WORK_ROOT, `${proj.name}-${layerName}-${sc}-r${round}`)
      fs.rmSync(wd, {recursive: true, force: true})
      copyDir(projDir, wd)
      const variant: Variant = sc === 'leaf' ? 'leaf' : sc === 'caller' ? 'caller' : 'base'
      const prevBins: Record<Lang, string> = {
        amu: path.join(wd, 'out-amu'),
        c: path.join(wd, 'out-c'),
        rs: path.join(wd, 'out-rs'),
      }
      if (sc !== 'clean') {
        for (const lang of perm) {
          const p = compile(lang, wd, prevBins[lang])
          assert.equal(p.status, 0, `prep ${proj.name} ${layerName} ${sc} ${lang}: ${p.stderr}`)
          fs.rmSync(prevBins[lang], {force: true})
        }
        if (sc === 'leaf') {
          for (const lang of perm) applyEdit(wd, leafEdit, lang)
        } else if (sc === 'caller') {
          for (const lang of perm) applyEdit(wd, callerEdit, lang)
        }
      }

      for (const lang of perm) {
        const outBin = prevBins[lang]
        const lb = loadAvg()
        const res = compile(lang, wd, outBin)
        const la = loadAvg()
        if (res.status !== 0) {
          trials.push({
            round, perm: permName, lang, scenario: sc, wallNs: res.wallNs,
            outputBytes: 0, outputSha256: '', stdoutSha256: '',
            loadBefore: lb, loadAfter: la, ok: false, error: res.stderr.slice(0, 500),
          })
          continue
        }
        const outBytes = fs.statSync(outBin).size
        const outSha = sha256File(outBin)
        const stdoutSha = verifyBinary(outBin, expected, variant)
        trials.push({
          round, perm: permName, lang, scenario: sc, wallNs: res.wallNs,
          outputBytes: outBytes, outputSha256: outSha, stdoutSha256: stdoutSha,
          loadBefore: lb, loadAfter: la, ok: true,
        })
      }
      fs.rmSync(wd, {recursive: true, force: true})
    }
  }

  const endedAt = new Date().toISOString()
  const loadEnd = loadAvg()
  const quietAfter = await waitQuiet(2)
  if (!quietBefore.quiet || !quietAfter.quiet) {
    excluded.push({scenario: 'clean', reason: 'endpoint-cpu-busy-above-10pct', quiet: quietAfter, load: loadEnd})
  }
  const summary = summarize(trials, rssProbes, scenarios)
  const record = {
    schema: 'amu.real-projects-layer.v2',
    revision: POST_REVISION,
    project: proj.name,
    modules: proj.modules,
    topology: proj.topology,
    layer: layerName,
    optPolicy: layerName === 'dev-fresh'
      ? {amu: 'compile --no-cache (post 5ed0dd12: opt2_d4 + HW SHA-256 + O(N log N) KSL2; no -O0 multi-module flag)', c: '-std=c17 -O0 (unity)', rs: '--edition=2021 -C opt-level=0 (fresh)'}
      : {amu: 'compile --no-cache (post 5ed0dd12: opt2_d4 + HW SHA-256 + O(N log N) KSL2)', c: '-std=c17 -O2 (unity)', rs: '--edition=2021 -C opt-level=2 (fresh)'},
    startedAt, endedAt, loadStart, loadEnd,
    quietBefore, quietAfter,
    reps: REPS, scenarios,
    summary, rssProbes, trials, excluded,
  }
  const fp = path.join(OUT_DIR, `${proj.name}.${layerName}.json`)
  fs.writeFileSync(fp, JSON.stringify(record, null, 2) + '\n')
  console.log(`WROTE ${fp} (trials=${trials.length}, quiet=${quietBefore.quiet && quietAfter.quiet}, amuClean=${summary.clean.amu.p50Ms}ms)`)
}

function splitCBuild(proj: ProjectSpec, wd: string, outBin: string, optLevel: '0' | '2', dirtyUnits: Set<string> | null): {wallNs: number; status: number; stderr: string; unitsCompiled: number; linked: boolean} {
  const objDir = path.join(wd, 'c-obj')
  fs.mkdirSync(objDir, {recursive: true})
  const t0 = process.hrtime.bigint()
  let unitsCompiled = 0
  const objs: string[] = []
  for (const src of proj.cSources) {
    const obj = path.join(objDir, path.basename(src, '.c') + '.o')
    objs.push(obj)
    const need = dirtyUnits === null || !fs.existsSync(obj) || dirtyUnits.has(src)
    if (need) {
      const r = spawnSync(CLANG, ['-std=c17', `-O${optLevel}`, '-c', src, '-o', obj], {cwd: wd, encoding: 'utf8', timeout: 60000})
      if (r.status !== 0) return {wallNs: Number(process.hrtime.bigint() - t0), status: r.status ?? 1, stderr: r.stderr ?? '', unitsCompiled, linked: false}
      unitsCompiled++
    }
  }
  const needLink = unitsCompiled > 0 || !fs.existsSync(outBin)
  if (needLink) {
    const r = spawnSync(CLANG, [`-O${optLevel}`, ...objs, '-o', outBin], {cwd: wd, encoding: 'utf8', timeout: 60000})
    if (r.status !== 0) return {wallNs: Number(process.hrtime.bigint() - t0), status: r.status ?? 1, stderr: r.stderr ?? '', unitsCompiled, linked: false}
  }
  return {wallNs: Number(process.hrtime.bigint() - t0), status: 0, stderr: '', unitsCompiled, linked: needLink}
}

async function runIncrementalLayer(proj: ProjectSpec) {
  const projDir = path.join(PROJECTS_DIR, proj.name)
  const expected: ExpectedSpec = JSON.parse(fs.readFileSync(path.join(projDir, 'expected.json'), 'utf8'))
  const leafEdit: EditSpec = JSON.parse(fs.readFileSync(path.join(projDir, 'edits/leaf.json'), 'utf8'))
  const callerEdit: EditSpec = JSON.parse(fs.readFileSync(path.join(projDir, 'edits/caller.json'), 'utf8'))
  const scenarios: Scenario[] = ['clean', 'noop', 'leaf', 'caller']
  const trials: TrialRecord[] = []
  const rssProbes: RssProbe[] = []
  const rEnv = rustEnv()
  let kpc1CleanBytes = 0

  // Warmup all 3 + measure KPC1 stored size
  {
    const wd = path.join(WORK_ROOT, `warm-inc-${proj.name}`)
    fs.rmSync(wd, {recursive: true, force: true})
    copyDir(projDir, wd)
    const cacheDir = path.join(wd, 'kpc-cache')
    fs.chmodSync(wd, 0o700)
    fs.mkdirSync(cacheDir, {recursive: true, mode: 0o700})
    fs.chmodSync(cacheDir, 0o700)
    assert.equal(splitCBuild(proj, wd, path.join(wd, 'out-c'), '0', null).status, 0)
    assert.equal(runCmd(CARGO, ['build', '--offline'], path.join(wd, 'rust'), rEnv).status, 0)
    const a1 = runCmd(AMU_POST, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', path.join(wd, 'out-amu1'), '--cache-dir', cacheDir, '--cache-stats'], wd)
    assert.equal(a1.status, 0, a1.stderr)
    assert(a1.stdout.includes('cache=miss-store'), `expected miss-store, got: ${a1.stdout}`)
    kpc1CleanBytes = dirSizeBytes(cacheDir)
    const a2 = runCmd(AMU_POST, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', path.join(wd, 'out-amu2'), '--cache-dir', cacheDir, '--cache-stats'], wd)
    assert.equal(a2.status, 0, a2.stderr)
    assert(a2.stdout.includes('cache=hit'), `expected hit, got: ${a2.stdout}`)
    assert.equal(sha256File(path.join(wd, 'out-amu1')), sha256File(path.join(wd, 'out-amu2')), 'KPC1 warm hit binary differs from clean binary')
    fs.rmSync(wd, {recursive: true, force: true})
  }

  // RSS probes: Amu miss-store (clean/leaf/caller) + Amu warm hit (noop), Cargo clean, C single TU
  {
    const wd = path.join(WORK_ROOT, `rss-inc-${proj.name}`)
    for (let k = 0; k < 3; k++) {
      fs.rmSync(wd, {recursive: true, force: true})
      copyDir(projDir, wd)
      const cacheDir = path.join(wd, 'kpc-cache')
      fs.chmodSync(wd, 0o700)
      fs.mkdirSync(cacheDir, {recursive: true, mode: 0o700})
      fs.chmodSync(cacheDir, 0o700)
      const aClean = rssMeasure(AMU_POST, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', path.join(wd, 'out-amu1'), '--cache-dir', cacheDir, '--cache-stats'], wd)
      const aHit = rssMeasure(AMU_POST, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', path.join(wd, 'out-amu2'), '--cache-dir', cacheDir, '--cache-stats'], wd)
      const r = rssMeasure(CARGO, ['build', '--offline'], path.join(wd, 'rust'), rEnv)
      const c = rssMeasure(CLANG, ['-std=c17', '-O0', '-c', proj.cLeafUnit, '-o', path.join(wd, 'leaf.o')], wd)
      for (const sc of scenarios) {
        rssProbes.push({lang: 'amu', scenario: sc, ...(sc === 'noop' ? aHit : aClean)})
        rssProbes.push({lang: 'rs', scenario: sc, ...r})
        rssProbes.push({lang: 'c', scenario: sc, ...c})
      }
    }
    fs.rmSync(wd, {recursive: true, force: true})
  }

  const quietBefore = await waitQuiet()
  const loadStart = loadAvg()
  const startedAt = new Date().toISOString()

  for (let round = 0; round < REPS; round++) {
    const perm = PERMS[round % 6]
    const permName = perm.join('')
    const wd = path.join(WORK_ROOT, `${proj.name}-inc-r${round}`)
    fs.rmSync(wd, {recursive: true, force: true})
    copyDir(projDir, wd)

    const cacheDir = path.join(wd, 'kpc-cache')
    fs.chmodSync(wd, 0o700)
    fs.mkdirSync(cacheDir, {recursive: true, mode: 0o700})
    fs.chmodSync(cacheDir, 0o700)
    const amuBin = path.join(wd, 'out-amu')
    const cBin = path.join(wd, 'out-c')
    const rsDir = path.join(wd, 'rust')
    const rsBin = path.join(rsDir, 'target', 'debug', proj.rustBin)

    const runStep = (sc: Scenario, variant: Variant, lang: Lang, dirtyC: Set<string> | null) => {
      const lb = loadAvg()
      let wallNs = 0
      let ok = true
      let err = ''
      let binPath = ''
      let cUnitsCompiled: number | undefined
      let cLinked: boolean | undefined
      let cargoFresh: boolean | undefined
      let amuCacheStatus: string | null | undefined
      if (lang === 'amu') {
        if (sc !== 'clean') fs.rmSync(amuBin, {force: true})
        const r = runCmd(AMU_POST, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', amuBin, '--cache-dir', cacheDir, '--cache-stats'], wd)
        wallNs = r.ns; ok = r.status === 0; err = r.stderr; binPath = amuBin
        const m = /cache=([a-z-]+)/.exec(r.stdout)
        amuCacheStatus = m ? m[1] : null
      } else if (lang === 'c') {
        const r = splitCBuild(proj, wd, cBin, '0', dirtyC)
        wallNs = r.wallNs; ok = r.status === 0; err = r.stderr; binPath = cBin
        cUnitsCompiled = r.unitsCompiled; cLinked = r.linked
      } else {
        const r = runCmd(CARGO, ['build', '--offline'], rsDir, rEnv)
        wallNs = r.ns; ok = r.status === 0; err = r.stderr; binPath = rsBin
        cargoFresh = r.stderr.includes('Compiling ')
      }
      const la = loadAvg()
      if (!ok) {
        trials.push({round, perm: permName, lang, scenario: sc, wallNs, outputBytes: 0, outputSha256: '', stdoutSha256: '', loadBefore: lb, loadAfter: la, ok: false, error: err.slice(0, 500)})
        return
      }
      const stdoutSha = verifyBinary(binPath, expected, variant)
      trials.push({
        round, perm: permName, lang, scenario: sc, wallNs,
        outputBytes: fs.statSync(binPath).size, outputSha256: sha256File(binPath), stdoutSha256: stdoutSha,
        loadBefore: lb, loadAfter: la, cUnitsCompiled, cLinked, cargoFresh, amuCacheStatus, ok: true,
      })
    }

    // 1. Clean (fresh empty KPC1 cache, fresh c-obj, fresh Cargo target)
    for (const lang of perm) runStep('clean', 'base', lang, null)
    // 2. No-op (warm KPC1 hit, split C skip, Cargo up-to-date)
    for (const lang of perm) runStep('noop', 'base', lang, new Set())
    // 3. Leaf edit
    const leafBackup = new Map<Lang, {fp: string; orig: string}>()
    for (const lang of perm) {
      const fp = path.join(wd, leafEdit.replacements[editKey(lang)].file)
      leafBackup.set(lang, {fp, orig: fs.readFileSync(fp, 'utf8')})
      applyEdit(wd, leafEdit, lang)
    }
    for (const lang of perm) runStep('leaf', 'leaf', lang, new Set([proj.cLeafUnit]))
    // Restore base and warm back before caller edit (note: Amu KPC1 keeps base key warm!)
    for (const [, {fp, orig}] of leafBackup) fs.writeFileSync(fp, orig, 'utf8')
    splitCBuild(proj, wd, cBin, '0', new Set([proj.cLeafUnit]))
    assert.equal(runCmd(CARGO, ['build', '--offline'], rsDir, rEnv).status, 0)
    // 4. Caller edit
    for (const lang of perm) applyEdit(wd, callerEdit, lang)
    for (const lang of perm) runStep('caller', 'caller', lang, new Set([proj.cCallerUnit]))

    fs.rmSync(wd, {recursive: true, force: true})
  }

  const endedAt = new Date().toISOString()
  const loadEnd = loadAvg()
  const quietAfter = await waitQuiet(2)
  const summary = summarize(trials, rssProbes, scenarios)
  const record = {
    schema: 'amu.real-projects-layer.v2',
    revision: POST_REVISION,
    project: proj.name,
    modules: proj.modules,
    topology: proj.topology,
    layer: 'incremental',
    kpc1CleanBytes,
    optPolicy: {
      amu: 'compile --cache-dir <dir> --cache-stats (post 5ed0dd12: KPC1 whole-project persistent cache; hit on noop, miss-store on leaf/caller because per-module KSEEDO1 awaits drv-pj-emitmod)',
      c: 'split clang -std=c17 -O0 -c per TU + link (header-aware minimal TU rebuild; leaf/caller edit rebuilds 1 TU + link; noop skips)',
      rs: 'cargo build --offline (dev profile, incremental=true)',
    },
    startedAt, endedAt, loadStart, loadEnd,
    quietBefore, quietAfter,
    reps: REPS, scenarios,
    summary, rssProbes, trials, excluded: [],
  }
  const fp = path.join(OUT_DIR, `${proj.name}.incremental.json`)
  fs.writeFileSync(fp, JSON.stringify(record, null, 2) + '\n')
  console.log(`WROTE ${fp} (noop amu=${summary.noop.amu.p50Ms}ms c=${summary.noop.c.p50Ms}ms rs=${summary.noop.rs.p50Ms}ms, quiet=${quietBefore.quiet && quietAfter.quiet})`)
}

async function runRuntimeLayer(proj: ProjectSpec) {
  const projDir = path.join(PROJECTS_DIR, proj.name)
  const expected: ExpectedSpec = JSON.parse(fs.readFileSync(path.join(projDir, 'expected.json'), 'utf8'))
  const wd = path.join(WORK_ROOT, `rt-${proj.name}`)
  fs.rmSync(wd, {recursive: true, force: true})
  copyDir(projDir, wd)
  const rEnv = rustEnv()

  const bins: Record<string, string> = {
    amu: path.join(wd, 'bin-amu-post'),
    amuPre: path.join(wd, 'bin-amu-pre'),
    c: path.join(wd, 'bin-c-o2'),
    rs: path.join(wd, 'bin-rs-o2'),
    cO0: path.join(wd, 'bin-c-o0'),
    rsO0: path.join(wd, 'bin-rs-o0'),
  }
  assert.equal(runCmd(AMU_POST, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', bins.amu, '--no-cache'], wd).status, 0)
  assert.equal(runCmd(AMU_PRE, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', bins.amuPre], wd).status, 0)
  assert.equal(runCmd(CLANG, ['-std=c17', '-O2', ...proj.cSources, '-o', bins.c], wd).status, 0)
  assert.equal(runCmd(RUSTC, ['--edition=2021', '-C', 'opt-level=2', proj.rustMain, '-o', bins.rs], wd, rEnv).status, 0)
  assert.equal(runCmd(CLANG, ['-std=c17', '-O0', ...proj.cSources, '-o', bins.cO0], wd).status, 0)
  assert.equal(runCmd(RUSTC, ['--edition=2021', '-C', 'opt-level=0', proj.rustMain, '-o', bins.rsO0], wd, rEnv).status, 0)

  const coldFirstExecMs: Record<string, number> = {}
  const sizes: Record<string, number> = {}
  const hashes: Record<string, string> = {}
  const rss: Record<string, {maxRssBytes: number; peakFootprintBytes: number}> = {}
  for (const [k, b] of Object.entries(bins)) {
    sizes[k] = fs.statSync(b).size
    hashes[k] = sha256File(b)
    const r = runCmd(b, [], wd)
    assert.equal(r.status, 0)
    assert.equal(r.stdout, expected.stdout.base)
    coldFirstExecMs[k] = Number((r.ns / 1e6).toFixed(3))
    const mem = rssMeasure(b, [], wd)
    rss[k] = {maxRssBytes: mem.maxRssBytes, peakFootprintBytes: mem.peakFootprintBytes}
  }

  const quietBefore = await waitQuiet()
  const loadStart = loadAvg()
  const startedAt = new Date().toISOString()
  const trials: Array<{round: number; perm: string; lang: Lang; wallNs: number; stdoutSha256: string}> = []
  for (let round = 0; round < REPS; round++) {
    const perm = PERMS[round % 6]
    const permName = perm.join('')
    for (const lang of perm) {
      const r = runCmd(bins[lang], [], wd)
      assert.equal(r.status, 0)
      assert.equal(r.stdout, expected.stdout.base)
      trials.push({round, perm: permName, lang, wallNs: r.ns, stdoutSha256: sha256Text(r.stdout)})
    }
  }
  const ref: Record<string, {p50Ms: number; p95Ms: number; samplesMs: number[]}> = {}
  for (const k of ['amuPre', 'cO0', 'rsO0']) {
    const samples: number[] = []
    for (let i = 0; i < 12; i++) {
      const r = runCmd(bins[k], [], wd)
      assert.equal(r.status, 0)
      assert.equal(r.stdout, expected.stdout.base)
      samples.push(Number((r.ns / 1e6).toFixed(3)))
    }
    const s = [...samples].sort((a, b) => a - b)
    ref[k] = {p50Ms: Number(percentile(s, 0.5).toFixed(3)), p95Ms: Number(percentile(s, 0.95).toFixed(3)), samplesMs: samples}
  }
  const endedAt = new Date().toISOString()
  const loadEnd = loadAvg()
  const quietAfter = await waitQuiet(2)

  const summary: Record<string, {n: number; p50Ms: number; p95Ms: number; minMs: number; maxMs: number; outputBytes: number; maxRssBytes: number; ratioToCP50: number; ratioToCP95: number}> = {}
  for (const lang of ['amu', 'c', 'rs'] as Lang[]) {
    const ms = trials.filter((t) => t.lang === lang).map((t) => t.wallNs / 1e6).sort((a, b) => a - b)
    summary[lang] = {
      n: ms.length,
      p50Ms: Number(percentile(ms, 0.5).toFixed(3)),
      p95Ms: Number(percentile(ms, 0.95).toFixed(3)),
      minMs: Number(ms[0].toFixed(3)),
      maxMs: Number(ms[ms.length - 1].toFixed(3)),
      outputBytes: sizes[lang],
      maxRssBytes: rss[lang].maxRssBytes,
      ratioToCP50: 0,
      ratioToCP95: 0,
    }
  }
  for (const lang of ['amu', 'c', 'rs'] as Lang[]) {
    summary[lang].ratioToCP50 = Number((summary[lang].p50Ms / summary.c.p50Ms).toFixed(3))
    summary[lang].ratioToCP95 = Number((summary[lang].p95Ms / summary.c.p95Ms).toFixed(3))
  }
  fs.rmSync(wd, {recursive: true, force: true})

  const record = {
    schema: 'amu.real-projects-runtime.v2',
    revision: POST_REVISION,
    preRevision: PRE_REVISION,
    project: proj.name,
    startedAt, endedAt, loadStart, loadEnd, quietBefore, quietAfter,
    reps: REPS,
    coldFirstExecMs,
    sizes, hashes, rss,
    summary, devRef: ref, trials,
  }
  const fp = path.join(OUT_DIR, `${proj.name}.runtime.json`)
  fs.writeFileSync(fp, JSON.stringify(record, null, 2) + '\n')
  console.log(`WROTE ${fp} (amuPost=${summary.amu.p50Ms}ms amuPre=${ref.amuPre.p50Ms}ms c=${summary.c.p50Ms}ms rs=${summary.rs.p50Ms}ms)`)
}

async function runStagesPaired() {
  const entries: Array<{name: string; modules: number; entry: string; sourcePath: string; amuOnly: boolean; leafRel?: string}> = [
    ...PROJECTS.map((p) => ({
      name: p.name, modules: p.modules,
      entry: p.kotobaEntry, sourcePath: 'kotoba', amuOnly: false,
      leafRel: undefined,
    })),
    {
      name: 'native-project-cli', modules: 8,
      entry: 'src/kotoba/compiler/native_project_cli.kotoba', sourcePath: 'src', amuOnly: true,
      leafRel: 'src/kotoba/compiler/decimal_text_core.kotoba',
    },
  ]
  const rows: Array<Record<string, unknown>> = []
  for (const e of entries) {
    const wd = path.join(WORK_ROOT, `stage-${e.name}`)
    fs.rmSync(wd, {recursive: true, force: true})
    fs.mkdirSync(wd, {recursive: true})
    if (e.amuOnly) {
      copyDir(REPO_SRC, path.join(wd, 'src'))
    } else {
      copyDir(path.join(PROJECTS_DIR, e.name), wd)
    }
    const cacheDir = path.join(wd, 'kpc-cache')
    fs.chmodSync(wd, 0o700)
    fs.mkdirSync(cacheDir, {recursive: true, mode: 0o700})
    fs.chmodSync(cacheDir, 0o700)
    const entryAbs = path.join(wd, e.entry)
    const srcAbs = path.join(wd, e.sourcePath)
    const leafEdit: EditSpec | null = e.amuOnly ? null : JSON.parse(fs.readFileSync(path.join(PROJECTS_DIR, e.name, 'edits/leaf.json'), 'utf8'))

    // Warmup both CLIs + populate cache
    const wPre = path.join(wd, 'w-pre')
    const wPost = path.join(wd, 'w-post')
    const wHit = path.join(wd, 'w-hit')
    assert.equal(runCmd(AMU_PRE, ['check', entryAbs, '--source-path', srcAbs], wd).status, 0)
    assert.equal(runCmd(AMU_POST, ['check', entryAbs, '--source-path', srcAbs], wd).status, 0)
    assert.equal(runCmd(AMU_PRE, ['compile', entryAbs, '--source-path', srcAbs, '-o', wPre], wd).status, 0)
    assert.equal(runCmd(AMU_POST, ['compile', entryAbs, '--source-path', srcAbs, '-o', wPost, '--no-cache'], wd).status, 0)
    const wMiss = runCmd(AMU_POST, ['compile', entryAbs, '--source-path', srcAbs, '-o', wHit, '--cache-dir', cacheDir, '--cache-stats'], wd)
    assert.equal(wMiss.status, 0)
    assert(wMiss.stdout.includes('cache=miss-store'), wMiss.stdout)
    const preBinBytes = fs.statSync(wPre).size
    const postBinBytes = fs.statSync(wPost).size
    const postBinSha = sha256File(wPost)
    const preBinSha = sha256File(wPre)
    const kpcBytes = dirSizeBytes(cacheDir)

    const quietBefore = await waitQuiet()
    const loadStart = loadAvg()

    const preCheckMs: number[] = []
    const postCheckMs: number[] = []
    const preCompileMs: number[] = []
    const postCompileMs: number[] = []
    const postHitMs: number[] = []
    const verifyMs: number[] = []
    const leafMissMs: number[] = []

    for (let i = 0; i < REPS; i++) {
      // Alternate pre/post order across rounds
      const order = i % 2 === 0 ? ['pre', 'post'] : ['post', 'pre']
      for (const which of order) {
        if (which === 'pre') {
          const ck = runCmd(AMU_PRE, ['check', entryAbs, '--source-path', srcAbs], wd)
          assert.equal(ck.status, 0)
          preCheckMs.push(Number((ck.ns / 1e6).toFixed(3)))
          const out = path.join(wd, `pre-${i}`)
          const cp = runCmd(AMU_PRE, ['compile', entryAbs, '--source-path', srcAbs, '-o', out], wd)
          assert.equal(cp.status, 0)
          preCompileMs.push(Number((cp.ns / 1e6).toFixed(3)))
          fs.rmSync(out, {force: true})
        } else {
          const ck = runCmd(AMU_POST, ['check', entryAbs, '--source-path', srcAbs], wd)
          assert.equal(ck.status, 0)
          postCheckMs.push(Number((ck.ns / 1e6).toFixed(3)))
          const out = path.join(wd, `post-${i}`)
          const cp = runCmd(AMU_POST, ['compile', entryAbs, '--source-path', srcAbs, '-o', out, '--no-cache'], wd)
          assert.equal(cp.status, 0)
          postCompileMs.push(Number((cp.ns / 1e6).toFixed(3)))
          const cs = runCmd('/usr/bin/codesign', ['--verify', '--strict', out], wd)
          assert.equal(cs.status, 0)
          verifyMs.push(Number((cs.ns / 1e6).toFixed(3)))
          fs.rmSync(out, {force: true})
        }
      }
      // Warm KPC1 hit
      const outH = path.join(wd, `hit-${i}`)
      const hp = runCmd(AMU_POST, ['compile', entryAbs, '--source-path', srcAbs, '-o', outH, '--cache-dir', cacheDir, '--cache-stats'], wd)
      assert.equal(hp.status, 0)
      assert(hp.stdout.includes('cache=hit'), hp.stdout)
      if (i === 0) assert.equal(sha256File(outH), postBinSha, 'warm hit binary mismatch')
      postHitMs.push(Number((hp.ns / 1e6).toFixed(3)))
      fs.rmSync(outH, {force: true})
    }

    // Leaf-edit miss-store (24 reps, alternating edit/revert tag with fresh cache dir per rep)
    const leafFileAbs = e.amuOnly ? path.join(wd, e.leafRel!) : path.join(wd, leafEdit!.replacements.kotoba.file)
    const origLeaf = fs.readFileSync(leafFileAbs, 'utf8')
    for (let i = 0; i < REPS; i++) {
      const c2 = path.join(wd, `kpc-leaf-${i}`)
      fs.mkdirSync(c2, {recursive: true, mode: 0o700})
      fs.chmodSync(c2, 0o700)
      fs.writeFileSync(leafFileAbs, origLeaf + `\n;; leaf-edit-${i}\n`, 'utf8')
      const outL = path.join(wd, `leaf-${i}`)
      const lp = runCmd(AMU_POST, ['compile', entryAbs, '--source-path', srcAbs, '-o', outL, '--cache-dir', c2, '--cache-stats'], wd)
      assert.equal(lp.status, 0, lp.stderr)
      assert(lp.stdout.includes('cache=miss-store'), lp.stdout)
      leafMissMs.push(Number((lp.ns / 1e6).toFixed(3)))
      fs.rmSync(outL, {force: true})
      fs.rmSync(c2, {recursive: true, force: true})
    }
    fs.writeFileSync(leafFileAbs, origLeaf, 'utf8')

    // RSS probes
    const rssPreCk = [0, 1, 2].map(() => rssMeasure(AMU_PRE, ['check', entryAbs, '--source-path', srcAbs], wd))
    const rssPostCk = [0, 1, 2].map(() => rssMeasure(AMU_POST, ['check', entryAbs, '--source-path', srcAbs], wd))
    const rssPreCp = [0, 1, 2].map((k) => { const o = path.join(wd, `rp1-${k}`); const m = rssMeasure(AMU_PRE, ['compile', entryAbs, '--source-path', srcAbs, '-o', o], wd); fs.rmSync(o, {force: true}); return m })
    const rssPostCp = [0, 1, 2].map((k) => { const o = path.join(wd, `rp2-${k}`); const m = rssMeasure(AMU_POST, ['compile', entryAbs, '--source-path', srcAbs, '-o', o, '--no-cache'], wd); fs.rmSync(o, {force: true}); return m })
    const rssPostHit = [0, 1, 2].map((k) => { const o = path.join(wd, `rp3-${k}`); const m = rssMeasure(AMU_POST, ['compile', entryAbs, '--source-path', srcAbs, '-o', o, '--cache-dir', cacheDir, '--cache-stats'], wd); fs.rmSync(o, {force: true}); return m })

    const loadEnd = loadAvg()
    const quietAfter = await waitQuiet(2)
    fs.rmSync(wd, {recursive: true, force: true})

    const row = {
      project: e.name,
      modules: e.modules,
      amuOnly: e.amuOnly,
      reps: REPS,
      loadStart, loadEnd, quietBefore, quietAfter,
      preBinBytes, preBinSha256: preBinSha,
      postBinBytes, postBinSha256: postBinSha,
      kpc1EntryBytes: kpcBytes,
      preCheck: statsMs(preCheckMs),
      postCheck: statsMs(postCheckMs),
      preCompile: statsMs(preCompileMs),
      postCompileNoCache: statsMs(postCompileMs),
      postKpcHit: statsMs(postHitMs),
      postKpcLeafMissStore: statsMs(leafMissMs),
      codesignVerify: statsMs(verifyMs),
      preRssCheckBytes: Math.round(medianOf(rssPreCk.map((x) => x.maxRssBytes))),
      postRssCheckBytes: Math.round(medianOf(rssPostCk.map((x) => x.maxRssBytes))),
      preRssCompileBytes: Math.round(medianOf(rssPreCp.map((x) => x.maxRssBytes))),
      postRssCompileBytes: Math.round(medianOf(rssPostCp.map((x) => x.maxRssBytes))),
      postRssHitBytes: Math.round(medianOf(rssPostHit.map((x) => x.maxRssBytes))),
      speedupFreshP50: Number((statsMs(preCompileMs).p50Ms / statsMs(postCompileMs).p50Ms).toFixed(3)),
      speedupHitP50: Number((statsMs(preCompileMs).p50Ms / statsMs(postHitMs).p50Ms).toFixed(3)),
      speedupCheckP50: Number((statsMs(preCheckMs).p50Ms / statsMs(postCheckMs).p50Ms).toFixed(3)),
      samples: {preCheckMs, postCheckMs, preCompileMs, postCompileMs, postHitMs, leafMissMs, verifyMs},
    }
    rows.push(row)
    console.log(`STAGE ${e.name}: pre=${row.preCompile.p50Ms}ms -> postFresh=${row.postCompileNoCache.p50Ms}ms (${row.speedupFreshP50}x) -> postHit=${row.postKpcHit.p50Ms}ms (${row.speedupHitP50}x) leafMiss=${row.postKpcLeafMissStore.p50Ms}ms`)
  }
  const fp = path.join(OUT_DIR, 'stage-paired.json')
  fs.writeFileSync(fp, JSON.stringify({schema: 'amu.real-projects-stages-paired.v2', preRevision: PRE_REVISION, postRevision: POST_REVISION, collectedAt: new Date().toISOString(), rows}, null, 2) + '\n')
  console.log(`WROTE ${fp}`)
}

async function main() {
  buildEnvironment()
  for (const proj of PROJECTS) {
    if (LAYERS.has('dev-fresh')) await runFreshLayer(proj, 'dev-fresh', '0', ['clean', 'noop', 'leaf', 'caller'])
    if (LAYERS.has('release-fresh')) await runFreshLayer(proj, 'release-fresh', '2', ['clean', 'leaf', 'caller'])
    if (LAYERS.has('incremental')) await runIncrementalLayer(proj)
    if (LAYERS.has('runtime')) await runRuntimeLayer(proj)
  }
  if (LAYERS.has('stages') || LAYERS.has('paired-pre-post')) await runStagesPaired()
  console.log('DONE')
}

await main()
