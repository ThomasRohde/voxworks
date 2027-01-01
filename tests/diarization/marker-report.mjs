// Summarise all diagnostic conditions. This is a timing experiment with
// known non-speech pulses. Overrides cannot count as product qualification.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import manifest from '../../package.json' with { type: 'json' }
const directory = 'artifacts/diarization'
const tag = process.argv[2]
assert(/^pilot-[a-z0-9-]+$/.test(tag))
const conditions = ['0-0', '0-50', '50-50', '50-0', '0-30', '30-30']
const hash = (b) => createHash('sha256').update(b).digest('hex')
const all = JSON.parse(await readFile('artifacts/release-' + manifest.version + '/packages.json', 'utf8'))
const pins = {
  npx: all.find((p) => p.name === manifest.name).integrity,
  pages: hash(await readFile('dist/sw.js')),
}
const trials = []
let version, seconds
for (const edition of ['pages', 'npx']) {
  for (const name of edition === 'pages' ? conditions : conditions.slice().reverse()) {
    const id = [tag, name, edition, 'mic-tab-markers'].join('-')
    const bytes = await readFile(join(directory, id + '.json'))
    const v = JSON.parse(bytes.toString())
    assert.equal(v.edition, edition)
    assert.equal(v.pin, pins[edition])
    assert.equal(v.offline, edition === 'pages')
    assert.equal(v.diagnosis.trial, name)
    assert.equal(v.diagnosis.modified, name !== '0-0')
    assert.equal(v.input.length, 2)
    assert.equal(v.lanes.length, 2)
    assert.equal(v.version, (version ??= v.version))
    assert.equal(v.seconds, (seconds ??= v.seconds))
    assert.equal(v.external.length + v.errors.length, 0)
    assert(v.released)
    const limit = Math.max(500, v.seconds)
    const lanes = v.lanes.map(({ points, ...lane }) => {
      assert.equal(lane.observed, points.length)
      assert.equal(lane.expected, v.seconds)
      return lane
    })
    trials.push({
      id,
      sha256: hash(bytes),
      edition,
      condition: name,
      diagnostic: v.diagnosis.modified,
      requestedInputMs: v.diagnosis.inputMs,
      requestedRecorderMs: v.diagnosis.captureMs,
      inputLatencyMs: v.input.map((i) => i.base * 1000),
      recorderLatencyMs: v.output.base * 1000,
      sampleRate: v.output.rate,
      driftMs: v.driftMs,
      limitMs: limit,
      sourceDriftMs: v.sourceDriftMs,
      passedTime: Math.abs(v.driftMs) < limit,
      captured: v.ticks,
      transcribed: v.decoded,
      words: v.words,
      sampleMatch:
        v.ticks === v.decoded && v.ticks / 16000 === v.through && !v.badLane && !v.gaps && !v.duplicates,
      scheduled: 2 * v.seconds,
      observed: lanes[0].observed + lanes[1].observed,
      exactCounts: lanes.every((s) => s.observed === v.seconds),
      lanes,
    })
  }
}
function summary(test) {
  const rows = trials.filter((t) => test.includes(t.condition))
  assert.equal(rows.length, 2 * test.length)
  return {
    conditions: test,
    count: rows.length,
    passTime: rows.filter((r) => r.passedTime).length,
    worstDriftMs: Math.max(...rows.map((t) => Math.abs(t.driftMs))),
    observed: rows.reduce((n, r) => n + r.observed, 0),
    allLanesComplete: rows.every((r) => r.exactCounts && r.sampleMatch),
    phantomWords: rows.reduce((n, r) => n + r.words, 0),
    longestSpacingErrorMs: Math.max(...rows.flatMap((r) => r.lanes.map((l) => l.worstSpacingMs))),
    worstP95Ms: Math.max(...rows.flatMap((r) => r.lanes.map((l) => l.p95SpacingMs ?? Infinity))),
    interrupted: rows.flatMap((r) => r.lanes).reduce((n, l) => n + l.interrupted, 0),
    unusualWidths: rows.flatMap((r) => r.lanes).reduce((n, l) => n + l.unusualWidths, 0),
  }
}
const results = conditions.map((key) => summary([key]))
const candidates = [30, 50].map((ms) => {
  const result = summary(['0-' + ms, ms + '-' + ms])
  return {
    ...result,
    ms,
    review:
      result.passTime === result.count &&
      result.allLanesComplete &&
      !result.phantomWords &&
      result.worstP95Ms <= 50 &&
      result.unusualWidths <= result.observed * 0.05,
  }
})
const report = {
  version: manifest.version,
  tag,
  browser: version,
  seconds,
  pins,
  results,
  candidates,
  trials,
  protocol: [
    'One distinct 100 ms pulse per second in each input. A scheduled tab pulse starts 420 ms after each microphone pulse. Both are measured at the worklet before mixing.',
    'Pairs denote the requested input and recorder hints in ms. Zero uses the defaults. Pages runs in the listed order and npx in reverse. Record actual base latency separately. Only 0-0 uses the unchanged application and default inputs.',
    'Capture follows the sample clock. Compare the elapsed wall time at Stop. A change to a browser hint is a diagnostic only. Never change the audio speed, timer or thresholds to meet a goal.',
    'Check for an interval with no signal longer than 3 ms inside a pulse and for measured widths outside 80 to 120 ms. These are engineering diagnostics. Timing changes alone do not prove that a word was lost.',
    'Review a candidate if wall time passes on both editions with default and matched inputs, every marker is present, all captured samples reached both engines, no words were emitted, worst per-lane p95 spacing deviation is at most 50 ms, and no more than 5% of widths are unusual. Prefer the smaller hint among comparable results. Confirm with new controls and real speech before adopting.',
  ],
}
await writeFile(join(directory, tag + '-pulses.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
console.table(results.concat(candidates))
