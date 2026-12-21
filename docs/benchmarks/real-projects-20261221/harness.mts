// External stopwatch harness for KOTOBA-1064 real multi-module project comparison.
// Pure typed TypeScript executed directly with Node v26 (zero .sh, zero .mjs).
// Usage:
//   node harness.mts --amu <amu-cli-path> --rustc <rustc-path> --cargo <cargo-path> \
//     --projects <projects-dir> --repo-src <repo-src-dir> --out <out-dir> \
//     [--reps 24] [--layers dev-fresh,release-fresh,incremental,runtime,stages,scale]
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
const AMU = path.resolve(args.amu ?? 'bin/amu')
const RUSTC = path.resolve(args.rustc ?? 'rustc')
const CARGO = path.resolve(args.cargo ?? 'cargo')
const CLANG = args.clang ?? '/usr/bin/clang'
const PROJECTS_DIR = path.resolve(args.projects ?? 'projects')
const REPO_SRC = path.resolve(args['repo-src'] ?? 'src')
const OUT_DIR = path.resolve(args.out ?? 'out')
const REPS = Number(args.reps ?? '24')
const LAYERS = new Set((args.layers ?? 'dev-fresh,release-fresh,incremental,runtime,stages,scale').split(','))
const WORK_ROOT = path.resolve(args.work ?? path.join(OUT_DIR, '_work'))
const REVISION = args.revision ?? 'e7de972b4778920f06ea9386e63af488c2c954fd'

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
  // Exact 23rd of 24 order statistic convention matching native-dev-20261221 for p95
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1))
  return sorted[idx]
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

function buildEnvironment() {
  const amuDir = path.dirname(AMU)
  const driverDylib = fs.readdirSync(path.resolve(path.dirname(RUSTC), '../lib')).find((f) => f.startsWith('librustc_driver-') && f.endsWith('.dylib'))
  const env = {
    schema: 'amu.real-projects-env.v1',
    collectedAt: new Date().toISOString(),
    baseRevision: REVISION,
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
    amu: {
      cliPath: AMU,
      cliSha256: sha256File(AMU),
      fullRootSha256: fs.existsSync(path.join(amuDir, 'amu-full-root.macho')) ? sha256File(path.join(amuDir, 'amu-full-root.macho')) : null,
      packagerRootSha256: fs.existsSync(path.join(amuDir, 'kotoba-packager-root.macho')) ? sha256File(path.join(amuDir, 'kotoba-packager-root.macho')) : null,
    },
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
      const r = runCmd(AMU, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', outBin], wd)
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
        if (lang === 'amu') mem = rssMeasure(AMU, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', outBin], wd)
        else if (lang === 'c') mem = rssMeasure(CLANG, ['-std=c17', `-O${optLevel}`, ...proj.cSources, '-o', outBin], wd)
        else mem = rssMeasure(RUSTC, ['--edition=2021', '-C', `opt-level=${optLevel}`, proj.rustMain, '-o', outBin], wd, rEnv)
        for (const sc of scenarios) {
          rssProbes.push({lang, scenario: sc, ...mem})
        }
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
      // Prepare prior binary for noop/leaf/caller so workspace matches real edit loop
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
    schema: 'amu.real-projects-layer.v1',
    project: proj.name,
    modules: proj.modules,
    topology: proj.topology,
    layer: layerName,
    optPolicy: layerName === 'dev-fresh'
      ? {amu: 'compile (ordinary; no -O0 multi-module flag)', c: '-std=c17 -O0 (unity)', rs: '--edition=2021 -C opt-level=0 (fresh)'}
      : {amu: 'compile (ordinary optimizer)', c: '-std=c17 -O2 (unity)', rs: '--edition=2021 -C opt-level=2 (fresh)'},
    startedAt, endedAt, loadStart, loadEnd,
    quietBefore, quietAfter,
    reps: REPS, scenarios,
    summary, rssProbes, trials, excluded,
  }
  const fp = path.join(OUT_DIR, `${proj.name}.${layerName}.json`)
  fs.writeFileSync(fp, JSON.stringify(record, null, 2) + '\n')
  console.log(`WROTE ${fp} (trials=${trials.length}, quiet=${quietBefore.quiet && quietAfter.quiet})`)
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

  // Warmup cargo & split C once
  {
    const wd = path.join(WORK_ROOT, `warm-inc-${proj.name}`)
    fs.rmSync(wd, {recursive: true, force: true})
    copyDir(projDir, wd)
    const cRes = splitCBuild(proj, wd, path.join(wd, 'out-c'), '0', null)
    assert.equal(cRes.status, 0, cRes.stderr)
    const rRes = runCmd(CARGO, ['build', '--offline'], path.join(wd, 'rust'), rEnv)
    assert.equal(rRes.status, 0, rRes.stderr)
    const aRes = runCmd(AMU, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', path.join(wd, 'out-amu')], wd)
    assert.equal(aRes.status, 0, aRes.stderr)
    fs.rmSync(wd, {recursive: true, force: true})
  }

  // RSS probe for clean incremental builds
  {
    const wd = path.join(WORK_ROOT, `rss-inc-${proj.name}`)
    for (let k = 0; k < 3; k++) {
      fs.rmSync(wd, {recursive: true, force: true})
      copyDir(projDir, wd)
      const a = rssMeasure(AMU, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', path.join(wd, 'out-amu')], wd)
      const r = rssMeasure(CARGO, ['build', '--offline'], path.join(wd, 'rust'), rEnv)
      const c = rssMeasure(CLANG, ['-std=c17', '-O0', '-c', proj.cLeafUnit, '-o', path.join(wd, 'leaf.o')], wd)
      for (const sc of scenarios) {
        rssProbes.push({lang: 'amu', scenario: sc, ...a})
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
      if (lang === 'amu') {
        // Amu has no multi-module cache and refuses existing -o (EOUTPUT)
        if (sc !== 'clean') fs.rmSync(amuBin, {force: true})
        const r = runCmd(AMU, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', amuBin], wd)
        wallNs = r.ns; ok = r.status === 0; err = r.stderr; binPath = amuBin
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
        loadBefore: lb, loadAfter: la, cUnitsCompiled, cLinked, cargoFresh, ok: true,
      })
    }

    // 1. Clean (fresh build dir)
    for (const lang of perm) runStep('clean', 'base', lang, null)
    // 2. No-op (unchanged sources; split C & Cargo reuse, Amu rebuilds fresh)
    for (const lang of perm) runStep('noop', 'base', lang, new Set())
    // 3. Leaf edit (apply leaf edit; restore clean copy for caller edit next)
    const leafBackup = new Map<Lang, {fp: string; orig: string}>()
    for (const lang of perm) {
      const fp = path.join(wd, leafEdit.replacements[editKey(lang)].file)
      leafBackup.set(lang, {fp, orig: fs.readFileSync(fp, 'utf8')})
      applyEdit(wd, leafEdit, lang)
    }
    for (const lang of perm) runStep('leaf', 'leaf', lang, new Set([proj.cLeafUnit]))
    // Restore leaf and warm rebuild back to base before caller edit so caller edit measures ONLY caller rebuild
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
    schema: 'amu.real-projects-layer.v1',
    project: proj.name,
    modules: proj.modules,
    topology: proj.topology,
    layer: 'incremental',
    optPolicy: {
      amu: 'compile (ordinary; no multi-module incremental cache — rebuilds fresh)',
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
  console.log(`WROTE ${fp} (trials=${trials.length}, quiet=${quietBefore.quiet && quietAfter.quiet})`)
}

async function runRuntimeLayer(proj: ProjectSpec) {
  const projDir = path.join(PROJECTS_DIR, proj.name)
  const expected: ExpectedSpec = JSON.parse(fs.readFileSync(path.join(projDir, 'expected.json'), 'utf8'))
  const wd = path.join(WORK_ROOT, `rt-${proj.name}`)
  fs.rmSync(wd, {recursive: true, force: true})
  copyDir(projDir, wd)
  const rEnv = rustEnv()

  const bins: Record<string, string> = {
    amu: path.join(wd, 'bin-amu'),
    c: path.join(wd, 'bin-c-o2'),
    rs: path.join(wd, 'bin-rs-o2'),
    cO0: path.join(wd, 'bin-c-o0'),
    rsO0: path.join(wd, 'bin-rs-o0'),
  }
  assert.equal(runCmd(AMU, ['compile', proj.kotobaEntry, '--source-path', 'kotoba', '-o', bins.amu], wd).status, 0)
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
    // 2nd warm run + RSS probe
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
  // Reference -O0 / opt-level=0 runtime (12 rounds each)
  const devRef: Record<string, {p50Ms: number; p95Ms: number; samplesMs: number[]}> = {}
  for (const k of ['cO0', 'rsO0']) {
    const samples: number[] = []
    for (let i = 0; i < 12; i++) {
      const r = runCmd(bins[k], [], wd)
      assert.equal(r.status, 0)
      assert.equal(r.stdout, expected.stdout.base)
      samples.push(Number((r.ns / 1e6).toFixed(3)))
    }
    const s = [...samples].sort((a, b) => a - b)
    devRef[k] = {p50Ms: Number(percentile(s, 0.5).toFixed(3)), p95Ms: Number(percentile(s, 0.95).toFixed(3)), samplesMs: samples}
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
    schema: 'amu.real-projects-runtime.v1',
    project: proj.name,
    startedAt, endedAt, loadStart, loadEnd, quietBefore, quietAfter,
    reps: REPS,
    coldFirstExecMs,
    sizes, hashes, rss,
    summary, devRef, trials,
  }
  const fp = path.join(OUT_DIR, `${proj.name}.runtime.json`)
  fs.writeFileSync(fp, JSON.stringify(record, null, 2) + '\n')
  console.log(`WROTE ${fp} (amu=${summary.amu.p50Ms}ms c=${summary.c.p50Ms}ms rs=${summary.rs.p50Ms}ms)`)
}

async function runStagesAndScale() {
  const entries: Array<{name: string; modules: number; entry: string; sourcePath: string; amuOnly: boolean}> = [
    ...PROJECTS.map((p) => ({name: p.name, modules: p.modules, entry: path.join(PROJECTS_DIR, p.name, p.kotobaEntry), sourcePath: path.join(PROJECTS_DIR, p.name, 'kotoba'), amuOnly: false})),
    {name: 'native-project-cli', modules: 8, entry: path.join(REPO_SRC, 'kotoba/compiler/native_project_cli.kotoba'), sourcePath: REPO_SRC, amuOnly: true},
  ]
  const rows: Array<Record<string, unknown>> = []
  for (const e of entries) {
    const wd = path.join(WORK_ROOT, `stage-${e.name}`)
    fs.rmSync(wd, {recursive: true, force: true})
    fs.mkdirSync(wd, {recursive: true})
    // Warmup
    assert.equal(runCmd(AMU, ['check', e.entry, '--source-path', e.sourcePath], wd).status, 0)
    const wb = path.join(wd, 'warm-bin')
    assert.equal(runCmd(AMU, ['compile', e.entry, '--source-path', e.sourcePath, '-o', wb], wd).status, 0)
    const binBytes = fs.statSync(wb).size
    const binSha = sha256File(wb)

    const quietBefore = await waitQuiet()
    const loadStart = loadAvg()
    const checkMs: number[] = []
    const compileMs: number[] = []
    const verifyMs: number[] = []
    for (let i = 0; i < REPS; i++) {
      const ck = runCmd(AMU, ['check', e.entry, '--source-path', e.sourcePath], wd)
      assert.equal(ck.status, 0)
      checkMs.push(Number((ck.ns / 1e6).toFixed(3)))
      const out = path.join(wd, `b-${i}`)
      const cp = runCmd(AMU, ['compile', e.entry, '--source-path', e.sourcePath, '-o', out], wd)
      assert.equal(cp.status, 0)
      compileMs.push(Number((cp.ns / 1e6).toFixed(3)))
      const cs = runCmd('/usr/bin/codesign', ['--verify', '--strict', out], wd)
      assert.equal(cs.status, 0)
      verifyMs.push(Number((cs.ns / 1e6).toFixed(3)))
      fs.rmSync(out, {force: true})
    }
    const rssCheck = [0, 1, 2].map(() => rssMeasure(AMU, ['check', e.entry, '--source-path', e.sourcePath], wd))
    const rssCompile = [0, 1, 2].map((k) => {
      const out = path.join(wd, `rss-${k}`)
      const m = rssMeasure(AMU, ['compile', e.entry, '--source-path', e.sourcePath, '-o', out], wd)
      fs.rmSync(out, {force: true})
      return m
    })
    // Probe compile-dev refusal on multi-module
    const cd = runCmd(AMU, ['compile-dev', e.entry, '--source-path', e.sourcePath, '-o', path.join(wd, 'dev-out')], wd)
    const loadEnd = loadAvg()
    const quietAfter = await waitQuiet(2)
    fs.rmSync(wd, {recursive: true, force: true})

    const sck = [...checkMs].sort((a, b) => a - b)
    const scp = [...compileMs].sort((a, b) => a - b)
    const svf = [...verifyMs].sort((a, b) => a - b)
    rows.push({
      project: e.name,
      modules: e.modules,
      amuOnly: e.amuOnly,
      reps: REPS,
      binBytes,
      binSha256: binSha,
      loadStart, loadEnd, quietBefore, quietAfter,
      checkP50Ms: Number(percentile(sck, 0.5).toFixed(3)),
      checkP95Ms: Number(percentile(sck, 0.95).toFixed(3)),
      compileP50Ms: Number(percentile(scp, 0.5).toFixed(3)),
      compileP95Ms: Number(percentile(scp, 0.95).toFixed(3)),
      codesignVerifyP50Ms: Number(percentile(svf, 0.5).toFixed(3)),
      postCheckDeltaP50Ms: Number((percentile(scp, 0.5) - percentile(sck, 0.5)).toFixed(3)),
      checkRssBytes: Math.round(medianOf(rssCheck.map((x) => x.maxRssBytes))),
      compileRssBytes: Math.round(medianOf(rssCompile.map((x) => x.maxRssBytes))),
      compileDevMultiModuleStatus: cd.status,
      compileDevMultiModuleStderr: cd.stderr.trim(),
      samples: {checkMs, compileMs, verifyMs},
    })
    console.log(`STAGE ${e.name}: check=${percentile(sck, 0.5).toFixed(2)}ms compile=${percentile(scp, 0.5).toFixed(2)}ms bin=${binBytes}B`)
  }
  const fp = path.join(OUT_DIR, 'stage-breakdown.json')
  fs.writeFileSync(fp, JSON.stringify({schema: 'amu.real-projects-stages.v1', collectedAt: new Date().toISOString(), rows}, null, 2) + '\n')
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
  if (LAYERS.has('stages') || LAYERS.has('scale')) await runStagesAndScale()
  console.log('DONE')
}

await main()
