// Derive a compact, content-free account of the real wall-clock runs. Keep
// startup, steady-state, transcript growth and post-Stop cleanup separate.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const prefix = process.env.MATRIX ?? 'candidate'
assert(/^[a-zA-Z0-9._-]+$/.test(prefix))
const root = 'artifacts/diarization'
const read = async (name) => JSON.parse(await readFile(join(root, name + '.json'), 'utf8'))
const input = await read(prefix + '-browser'),
  series = await read(prefix + '-traces')
const rows = input.runs.filter((r) => ['soak', 'sustained'].includes(r.suite))
assert.equal(rows.length, 4)
const round = (n) => Math.round(n * 1000) / 1000
const median = (xs) => {
  assert(xs.length && xs.every((n) => Number.isFinite(n)))
  const sorted = xs.slice().sort((a, b) => a - b)
  return round((sorted[Math.floor((xs.length - 1) / 2)] + sorted[Math.floor(xs.length / 2)]) / 2)
}
function trend(points, property) {
  const values = points.map((row) => row[property])
  const slopes = []
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const minutes = (points[j].wall - points[i].wall) / 60
      if (minutes >= 4.5) slopes.push((values[j] - values[i]) / minutes)
    }
  }
  return {
    firstFiveMedian: median(values.slice(0, 5)),
    lastFiveMedian: median(values.slice(-5)),
    minimum: Math.min(...values),
    maximum: Math.max(...values),
    medianSlopePerMinute: median(slopes),
  }
}
function describe(run) {
  const data = series[run.id]
  const minutes = run.suite === 'soak' ? 90 : 20
  assert(run.wall >= minutes * 60 && data.length >= minutes)
  const steady = data.filter((row) => row.wall >= 299)
  assert(steady.length >= minutes - 4)
  assert.equal(run.audioSamples, run.asrSamples)
  assert.equal(run.remainingWorkers, 0)
  assert(run.scheduled.stable && run.scheduled.checks >= minutes * 8)
  const indexed = steady.filter((_, i) => i > 0)
  const increments = (key) => indexed.map((row, i) => row[key] - steady[i][key])
  assert(increments('updates').every((n) => n > 0))
  assert(increments('patches').every((n) => n > 0))
  assert(steady.every((row) => !row.dropped))
  const counters = [
    'privateMiB',
    'rssMiB',
    'renderMiB',
    'browserMiB',
    'gpuMiB',
    'jsMiB',
    'backingMiB',
    'nodes',
    'listeners',
    'postedMiB',
  ]
  return {
    id: run.id,
    edition: run.edition,
    requested: run.mode,
    active: run.speakers.backend.active,
    wallSeconds: run.wall,
    seconds: run.elapsed,
    words: run.words,
    identities: run.scheduled,
    first: run.firstScheduled,
    allSamples: run.audioSamples,
    updates: run.asrUpdates,
    patches: run.patches,
    minimumUpdates: Math.min(...increments('updates')),
    minimumPatches: Math.min(...increments('patches')),
    peakPrivateMiB: run.peakPrivateMiB,
    peakWorkingSetMiB: run.peakWorkingSetMiB,
    afterStop: run.afterStop,
    steadySamples: steady.length,
    trend: Object.fromEntries(counters.map((key) => [key, trend(steady, key)])),
    medianMinuteCpu: median(
      increments('cpuSeconds').map((delta, i) => delta / (indexed[i].wall - steady[i].wall)),
    ),
    clockDriftMs: run.driftMs,
    relativeSkewMs: run.worstRelativeSkewMs,
    peakWordQueue: run.speakers.maxAsrQueueSec,
    peakSpeakerQueue: run.speakers.maxQueueSec,
    finishMs: run.finishMs,
    remainingWorkers: run.remainingWorkers,
  }
}
const results = rows.map(describe)
const payload = {
  method:
    'Real-time instrumented browser totals. Exclude startup until minute 5. Show median of first and last five remaining samples, and median slope over every pair at least 4.5 minutes apart. Private and working set include all processes in the dedicated browser. These samples do not bound every allocation between observations. Post-Stop includes a test-only garbage collection. Posted MiB is cumulative local API traffic, not retained bytes.',
  results,
}
await writeFile(join(root, prefix + '-endurance.json'), JSON.stringify(payload, null, 2) + '\n')
console.table(
  results.map((r) => ({
    id: r.id,
    checks: r.identities.checks,
    privateRate: r.trend.privateMiB.medianSlopePerMinute,
    jsRate: r.trend.jsMiB.medianSlopePerMinute,
    afterMiB: r.afterStop.privateMiB,
  })),
)
