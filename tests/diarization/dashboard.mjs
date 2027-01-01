// Bundle only the already-sanitized aggregate results. The output is a
// complete local HTML document. It can be opened from disk with no server.
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { join } from 'node:path'

const prefix = process.env.MATRIX ?? 'candidate'
assert(/^[a-zA-Z0-9._-]+$/.test(prefix))
const dest = 'artifacts/diarization'
const read = async (p) => (await readFile(p, 'utf8')).replaceAll('\r\n', '\n')
const result = async (key) => JSON.parse(await read(join(dest, key + '.json')))
const [browser, accuracy, quality, installation, traces] = await Promise.all([
  result(prefix + '-browser'),
  result('accuracy'),
  result('live-words'),
  result(process.env.VOX_INTERNAL_BASELINE === '0.2.0' ? 'internal-qualification' : 'qualification'),
  result(prefix + '-traces'),
])
assert.deepEqual(installation.internal, browser.internal)
assert.equal(installation.pin.npx, browser.environment.npx.pin)
assert.equal(installation.pin.pages, browser.environment.pages.pin)
assert.equal(quality.set, 'test')
assert.equal(accuracy.recordings.length, 103)
const runs = browser.runs.filter((r) => !['files', 'speech'].includes(r.suite))
assert.equal(runs.length, 34)
for (const suite of ['soak', 'sustained']) {
  const pair = runs.filter((r) => r.suite === suite)
  assert.equal(pair.length, 2)
  const [a, b] = pair.map((r) => traces[r.id])
  assert.equal(a.length, b.length)
  for (const [index, row] of a.entries())
    assert(Math.abs(row.wall - b[index].wall) < 5, 'Incompatible time axes')
}
// Compare each locale using the exact same fixture set in both editions.
// Word errors use the runs without speaker processing. The other comparisons
// require identical decoded words, segmentation and timestamps within edition.
const tests = browser.runs.filter((r) => r.suite === 'speech')
const speech = [...new Set(tests.map((r) => r.lang))].sort().map((lang) => {
  const cases = tests.filter((r) => r.lang === lang)
  const npx = cases.filter((r) => r.edition === 'npx' && r.mode === 'off')
  const pages = cases.filter((r) => r.edition === 'pages' && r.mode === 'off')
  const labels = cases.filter((r) => r.mode !== 'off')
  const tags = (records) => records.map((r) => r.case).sort()
  const sum = (records, field) => records.reduce((n, r) => n + r.wordErrors[field], 0)
  assert.deepEqual(tags(npx), tags(pages))
  for (const edition of ['npx', 'pages'])
    for (const mode of ['cpu', 'auto'])
      assert.deepEqual(tags(npx), tags(labels.filter((r) => r.edition === edition && r.mode === mode)))
  assert.equal(sum(npx, 'words'), sum(pages, 'words'))
  return {
    lang,
    clips: npx.length,
    words: sum(npx, 'words'),
    npx: sum(npx, 'errors'),
    pages: sum(pages, 'errors'),
    identical: labels.filter((r) => r.asrSame && r.timingsSame).length,
    comparisons: labels.length,
  }
})
assert.equal(speech.length, 7)
assert.equal(
  speech.reduce((n, r) => n + r.clips, 0),
  13,
)
const data = {
  speech,
  version: installation.version,
  environment: browser.environment,
  // The actual WebGPU adapter family is reported per run.
  groups: accuracy.groups,
  runs,
  quality,
  installation,
  traces,
}
const base = 'tests/diarization/dashboard'
const [template, css, js, mark] = await Promise.all(
  ['index.html', 'report.css', 'report.js']
    .map((name) => read(join(base, name)))
    .concat(read('public/icons/mark.svg')),
)
const hash = 'sha256-' + createHash('sha256').update(js).digest('base64')
const page = template
  .replace('__SCRIPT_SHA__', hash)
  .replace('__MARK__', () => mark.replace('<svg ', '<svg aria-hidden="true" '))
  .replace('__STYLE__', () => css)
  .replace('__SCRIPT__', () => js)
  .replace('__DATA__', () => JSON.stringify(data).replaceAll('<', '\\u003c'))
assert(!/__\w+__/.test(page), 'Unexpanded template')
assert(!/\b(?:src|href)\s*=\s*["'](?!#)/i.test(page), 'Unexpected external resource')
const name = join(dest, 'measurements.html')
await writeFile(name, page)
console.log(name, Buffer.byteLength(page), 'bytes', hash)
