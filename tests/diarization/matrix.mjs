// Run from the source checkout. Each child has its own registry, home and
// browser. Sequential runs avoid benchmarking one browser against another.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const suite = process.argv[2]
const editions = process.argv.slice(3)
if (!editions.length) editions.push('npx', 'pages')
assert(editions.every((e) => ['npx', 'pages'].includes(e)))
assert(process.env.npm_execpath, 'Run with npm run test:speakers:matrix')
const folder = 'artifacts/diarization'
const prefix = process.env.MATRIX ?? 'candidate'
assert(/^[a-zA-Z0-9._-]+$/.test(prefix))
await mkdir(folder, { recursive: true })
const jobs = []
function live(label, mode, props = {}) {
  jobs.push({ label, mode, props, script: 'live' })
}
function files(label, props = {}) {
  jobs.push({ label, mode: 'auto', props, script: 'files' })
}
switch (suite) {
  case 'live':
    for (const mode of ['cpu', 'gpu', 'auto'])
      live('conversation', mode, { CASE: 'vox-eucfa', SPLIT: 'test' })
    break
  case 'bilingual':
    for (const mode of ['cpu', 'gpu', 'auto'])
      live('languages', mode, { CASE: 'dtu-1-quiet-switch', SPLIT: 'bilingual', BILINGUAL: '1' })
    break
  case 'panel':
    for (const mode of ['cpu', 'gpu', 'auto'])
      live('panel', mode, { CASE: 'panel-6-a-quiet-opus', SPLIT: 'panels', BILINGUAL: '1' })
    break
  case 'faults':
    for (const fault of ['lost', 'timeout', 'memory', 'failed', 'unsupported', 'blocked']) {
      live(fault, 'gpu', { FAULT: fault, SECONDS: ['unsupported', 'blocked'].includes(fault) ? '38' : '68' })
    }
    break
  case 'files':
    files('annotated')
    break
  case 'speech':
    files('regression', { CASES: 'languages', MODES: 'off,cpu,auto' })
    break
  case 'soak':
    live('soak', 'cpu', { SECONDS: '5405', FIXTURE_MS: '50' })
    break
  case 'sustained':
    live('sustained', 'gpu', { SECONDS: '1205', FIXTURE_MS: '50' })
    break
  default:
    throw Error(
      'Use live, bilingual, panel, faults, files, speech, soak or sustained. Optionally add npx or pages.',
    )
}
const history = []
const ids = new Map()
for (const edition of editions) {
  for (const { label, mode, props, script } of jobs) {
    const id = [prefix, label, edition, mode].join('-')
    const env = { ...process.env }
    for (const key of ['CASE', 'CASES', 'FAULT', 'MODE', 'MODES', 'SECONDS', 'SPLIT', 'BILINGUAL', 'FIXTURE_MS'])
      delete env[key]
    Object.assign(env, { RUN_ID: id, MODE: mode, ...props })
    const dest = join(folder, (script === 'files' ? 'files-' : '') + id + '.json')
    console.log(new Date().toISOString(), 'Starting', id)
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'tests/diarization/' + script + '.ts', ...(edition === 'pages' ? ['--pages'] : [])],
      { env, stdio: 'inherit', windowsHide: true },
    )
    const [exit, signal] = await once(child, 'exit')
    if (signal) throw Error('Interrupted run ' + id + ' (' + signal + ')')
    const entry = { id, edition, mode, exit }
    history.push(entry)
    if (exit === 0) {
      const run = JSON.parse(await readFile(dest, 'utf8'))
      assert.equal(run.edition, edition)
      const fingerprint = script === 'live' ? run.inputSha : run.records.map((r) => r.input).join(',')
      if (!ids.has(label)) ids.set(label, fingerprint)
      assert.equal(fingerprint, ids.get(label), 'Input changed between comparable runs')
      if (script === 'live') {
        entry.actual = run.stats.backend.active
        entry.dispatches = run.stats.gpuDispatches
        if (suite === 'soak' || suite === 'sustained') {
          const identities = Object.values(run.labels)
          entry.stable =
            identities.length === 3 &&
            identities.every(
              (x) => Object.keys(x).length === 1 && !x.absent && !Object.keys(x)[0].endsWith('-unknown'),
            ) &&
            new Set(identities.flatMap(Object.keys)).size === 3
          entry.labelChecks = identities.flatMap(Object.values).reduce((a, b) => a + b, 0)
        }
        if (suite === 'sustained') entry.hardware = entry.actual === 'gpu' && entry.dispatches > 0
      }
    }
    await writeFile(
      join(folder, [prefix, suite, ...editions].join('-') + '-matrix.json'),
      JSON.stringify(history, null, 2) + '\n',
    )
  }
}
console.table(history)
if (history.some((r) => r.exit !== 0 || r.stable === false || r.hardware === false)) process.exitCode = 1
