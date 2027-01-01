// Join diagnostic runs without treating latency overrides as product tests.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import manifest from '../../package.json' with { type: 'json' }
const directory = 'artifacts/diarization'
const tag = process.argv[2]
assert(/^pilot-load-[a-z0-9]+$/.test(tag))
const hash = (b) => createHash('sha256').update(b).digest('hex')
const all = JSON.parse(await readFile('artifacts/release-' + manifest.version + '/packages.json', 'utf8'))
const pins = {
  npx: all.find((p) => p.name === manifest.name).integrity,
  pages: hash(await readFile('dist/sw.js')),
}
const trials = []
let version, seconds, source
const groups = new Map()
for (const file of (await readdir(directory))
  .filter((f) => f.startsWith(tag + '-') && f.endsWith('-mic-tab-markers.json'))
  .sort()) {
  const data = await readFile(join(directory, file))
  const v = JSON.parse(data.toString())
  const { load, edition, diagnosis, lanes } = v
  const { voiceLane, mode } = load
  assert(['npx', 'pages'].includes(edition) && ['gpu', 'cpu'].includes(mode))
  assert.equal(v.pin, pins[edition])
  assert.equal(v.offline, edition === 'pages')
  assert.equal([tag, mode, voiceLane, diagnosis.trial, edition, 'mic-tab-markers.json'].join('-'), file)
  assert.equal(v.version, (version ??= v.version))
  assert.equal(v.seconds, (seconds ??= v.seconds))
  assert.equal(load.hash, (source ??= load.hash))
  assert.equal(v.external.length + v.errors.length, 0)
  assert(v.released && v.words > 0)
  assert.equal(lanes.length, 1)
  const { points, ...p } = lanes[0]
  assert.equal(p.lane, 1 - voiceLane)
  assert.equal(p.observed, points.length)
  assert.equal(p.expected, v.seconds)
  const limitMs = Math.max(500, v.seconds)
  const timed = Math.abs(v.driftMs) < limitMs
  const delivered =
    v.ticks === v.decoded &&
    v.ticks / 16000 === v.through &&
    !v.badLane &&
    !v.gaps &&
    !v.duplicates &&
    !load.dropped
  const measured =
    mode === 'cpu'
      ? load.cpu > 0 && !load.gpu && !load.dispatches
      : load.gpu > 0 && load.dispatches >= load.gpu && load.backend === 'gpu'
  const condition = diagnosis.trial
  const row = {
    file,
    sha256: hash(data),
    edition,
    condition,
    diagnostic: diagnosis.modified,
    inputLatencyMs: v.input.map((i) => i.base * 1000),
    recorderLatencyMs: v.output.base * 1000,
    sampleRate: v.output.rate,
    driftMs: v.driftMs,
    limitMs,
    timed,
    sourceDriftMs: v.sourceDriftMs,
    captured: v.ticks,
    transcribed: v.decoded,
    words: v.words,
    delivered,
    measured,
    ...load,
    pulses: p,
  }
  trials.push(row)
  const key = [edition, mode, voiceLane].join('-')
  if (!groups.has(key)) groups.set(key, [])
  groups.get(key).push(row)
}
assert(trials.length)
const comparison = []
for (const [group, records] of groups) {
  const first = records.find((r) => !r.diagnostic)
  assert(first, 'Each stream needs its own unmodified control')
  for (const r of records) {
    const p = r.pulses
    comparison.push({
      group,
      trial: r.condition,
      backend: r.backend,
      measured: r.measured,
      delivered: r.delivered,
      drift: Math.round(r.driftMs),
      timed: r.timed,
      pulses: p.observed,
      holes: p.interrupted,
      lostPulses: p.expected - p.observed,
      widths: p.unusualWidths,
      p95Spacing: p.p95SpacingMs,
      words: r.words,
      wordCountDelta: r.words - first.words,
      voiceCount: r.speakers,
      firstWords: Math.round(r.firstAsrMs),
      firstVoice: r.firstLabelMs == null ? null : Math.round(r.firstLabelMs),
    })
  }
}
const report = {
  tag,
  browser: version,
  seconds,
  pins,
  comparison,
  trials,
  protocol: [
    'One input plays a fixed mono loop of the synthetic local and two remote fixtures. The other carries 100 ms pulses at one-second intervals. The controlled source tab is shared through the browser. Physical microphone and sound output are disabled.',
    'The trial ID gives requested source and recorder buffer hints in ms. Zero leaves the default unchanged. Measure the actual context latencies separately. Only the unmodified control uses both defaults.',
    'Test effects of ASR and speaker processing on timing. Require actual GPU dispatches for GPU comparisons. Count an interrupted pulse if its signal disappears for over 3 ms, and an unusual width if it falls outside 80 to 120 ms.',
    'The number of timed ASR tokens is diagnostic only. This loop cannot estimate natural WER or speaker accuracy. Do not count this experiment as a successful release test.',
  ],
}
await writeFile(join(directory, tag + '-pulses.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
console.table(comparison)
