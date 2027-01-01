import { speakerRoot } from './fixtures.ts'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cpus, totalmem, version } from 'node:os'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { models } from './wasm.ts'
import { type Evidence, tick, ticks, stride, horizon } from '../../shared/speakers/inference.ts'
import { OnlineDiarizer } from '../../shared/speakers/stream.ts'
import { defaults as production, type Calibration } from '../../shared/speakers/tracker.ts'
import { applyWindow, clip, collapse, projected } from '../../shared/speakers/timeline.ts'
import type { SpeakerTurn } from '../../shared/speakers/types.ts'
import { score, aggregate, activityChange, type Reference } from './score.ts'

const root = speakerRoot
const split = process.argv[2] ?? 'dev'
const initial = process.argv.includes('--initial')
const balance = !initial && !process.argv.includes('--original-levels')
const defaults = initial
  ? { ...production, early: 0, preserve: false, speech: 0, concurrent: 0, onset: 0 }
  : balance
    ? production
    : { ...production, onset: 0 }
assert(balance || initial || split === 'dev')
const early = process.argv.includes('--early')
const timing = process.argv.includes('--timing')
const speakers=process.argv.includes('--speakers')
const sweep = process.argv.includes('--sweep') || early || timing || speakers
assert(!sweep || split === 'dev')
const folder = join(root, split)
const where = new RegExp(process.env.FILTER || '.*')
const dir = 'artifacts/diarization'
await mkdir(dir, { recursive: true })
const init = performance.now()
const model = await models()
const initMs = performance.now() - init
const variants: Calibration[] = []
if(speakers) {
  for(const mask of [0,1,2,4,8,3,5,9,10,12,15]){
    variants.push({...defaults,joint:!!(mask&1),anchors:!!(mask&2),simultaneous:!!(mask&4),complete:!!(mask&8)})
  }
  // Constant guesses, including intentionally wrong values. Never infer
  // or pass a true count from the reference file to the recognizer.
  for(const expected of [2,4,6])variants.push({...defaults,expected,simultaneous:true})
} else if (timing) {
  for (const speech of [0, 0.45, 0.9, 1.35])
    for (const concurrent of [0, 0.45, 0.9, 1.35])
      for (const early of [0.5, 0.56, 0.6]) {
        variants.push({ ...defaults, preserve: true, speech, concurrent, early })
      }
} else if (early) {
  for (const join of [0.35, 0.425])
    for (const admit of [0.48, 0.72])
      for (const lookback of [3, 4.5])
        for (const gate of [0.3, 0.405, 0.48])
          for (const early of [0, 0.5, 0.56, 0.6, 0.65, 0.7]) {
            variants.push({
              ...defaults,
              join,
              admit,
              lookback,
              gate,
              early,
              preserve: true,
              speech: 0,
              concurrent: 0,
            })
          }
} else if (sweep)
  for (const join of [0.35, 0.425, 0.48])
    for (const merge of [0.43, 0.5, 0.58])
      for (const gate of [0.25, 0.35, 0.405, 0.45, 0.49])
        for (const continuity of [0.16, 0.33, 0.6])
          variants.push({ ...defaults, join, merge, gate, continuity })

function scores(ref: Reference, turns: SpeakerTurn[]) {
  return { collar: score(ref, turns), strict: score(ref, turns, 0), single: score(ref, turns, 0.25, false) }
}
async function evaluate(ref: Reference) {
  const bytes = await readFile(join(folder, ref.id + '.pcm'))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), ref.sha256)
  const pcm = Float32Array.from(
    new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2),
    (v) => v / 32768,
  )
  assert.equal(pcm.length / 16000, ref.seconds)
  const baseline = await readFile(join(root, 'baseline', ref.id + '.json'), 'utf8')
    .then((json) => {
      const { segments, metrics, cpuMs, peakMiB } = JSON.parse(json)
      return { metrics, cpuMs, peakMiB, ...scores(ref, segments) }
    })
    .catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
  const cache: Evidence[] = []
  // Development sweeps share inference outputs for one recording in RAM.
  // Never write vectors, audio or identifying labels into a benchmark report.
  async function run(tuning: Calibration, replay: boolean) {
    let live: SpeakerTurn[] = [],
      final: SpeakerTurn[] = [],
      cursor = 0
    let profiles = 0,
      firstLabel = 0,
      virtualReady = 0,
      maxLag = 0,
      firstReady: number | null = null,
      ms = 0
    const timings: number[] = []
    let index = 0
    const source = {
      analyse: async (p: Float32Array, s: number, c: number) => {
        if (replay) return structuredClone(cache[index++])
        const window = await model.analyse(p, s, c, balance)
        if (sweep) cache.push(structuredClone(window))
        return window
      },
    }
    const stream = new OnlineDiarizer(
      source,
      'file',
      (e) => {
        if (!firstLabel && e.turns.some((t) => !t.speaker.endsWith('-unknown'))) {
          firstLabel = e.end
        }
        profiles = Math.max(profiles, stream.profiles)
        live.push(...clip(projected(e.turns, e.aliases), cursor))
        cursor = e.end
        final = applyWindow(final, e)
      },
      tuning,
    )
    const cpu = process.cpuUsage()
    const begin = performance.now()
    for (let i = 0; i < pcm.length; i += stride * tick) {
      const start = performance.now()
      await stream.feed(i, pcm.subarray(i, i + stride * tick))
      const step = performance.now() - start
      timings.push(step)
      const available = Math.min(pcm.length, i + stride * tick) / 16000
      virtualReady = Math.max(virtualReady, available) + step / 1000
      maxLag = Math.max(maxLag, virtualReady - available)
      if (firstLabel && firstReady === null) firstReady = virtualReady
    }
    const finish = performance.now()
    await stream.finish()
    ms = performance.now() - begin
    const finishMs = performance.now() - finish
    const usage = process.cpuUsage(cpu)
    live = collapse(live)
    if (replay) return { first: score(ref, live), last: score(ref, final) }
    // Compare against the reference onset only after inference. A label that
    // appeared only during Stop cannot count as a provisional live result.
    const onset = Math.min(...ref.turns.map((turn) => turn.start))
    const output = {
      id: ref.id,
      sha256: ref.sha256,
      source: ref.source,
      split,
      seconds: ref.seconds,
      live: scores(ref, live),
      final: scores(ref, final),
      change: activityChange(ref.seconds, live, final),
      profiles,
      firstLabelSec: firstLabel || null,
      virtualFirstSec: firstReady !== null && Number.isFinite(onset) ? firstReady - onset : null,
      virtualPeakSec: maxLag,
      virtualStopSec: Math.max(0, virtualReady - ref.seconds) + finishMs / 1000,
      ms,
      finishMs,
      cpuMs: (usage.user + usage.system) / 1000,
      rtf: ms / 1000 / ref.seconds,
      peakMiB: process.resourceUsage().maxRSS / 1024,
      stepMaxMs: Math.max(...timings),
      stepP95Ms: timings.sort((a, b) => a - b)[Math.floor(timings.length * 0.95)],
      baseline,
    }
    console.log(
      ref.id,
      ref.seconds,
      's',
      output.final.collar.reference,
      'actual',
      output.final.collar.detected,
      'detected',
      'live',
      output.live.collar.der?.toFixed(3),
      'final',
      output.final.collar.der?.toFixed(3),
      'strict',
      output.final.strict.der?.toFixed(3),
      'rtf',
      output.rtf.toFixed(3),
      'baseline',
      baseline?.collar.der?.toFixed(3),
    )
    return output
  }
  const main = await run(defaults, false)
  assert('live' in main)
  const tuned = []
  for (const param of variants) {
    const val = await run(param, true)
    assert('first' in val)
    tuned.push(val)
  }
  for (const w of cache) for (const obs of w.observations) obs.vector?.fill(0)
  return { main, tuned }
}
const results: Awaited<ReturnType<typeof evaluate>>[] = []
const files = (await readdir(folder)).filter((f) => f.endsWith('.json') && where.test(f)).sort()
assert(files.length, 'Empty benchmark')
for (const file of files) {
  const ref: Reference = JSON.parse(await readFile(join(folder, file), 'utf8'))
  results.push(await evaluate(ref))
  const records = results.map((r) => r.main)
  const sweepScores = variants
    .map((params, i) => {
      const rows = results.map((row) => row.tuned[i])
      const all = aggregate(rows.map((row) => row.last))
      const live = aggregate(rows.map((row) => row.first))
      const count =
        rows.reduce((s, row) => s + Math.abs(row.last.reference - row.last.detected), 0) / rows.length
      const loss = 0.6 * (all.der ?? 1) + 0.4 * (live.der ?? 1) + 0.005 * count
      return {
        params,
        all,
        live,
        count,
        loss,
        per: rows.map((row) => row.last.der),
        first: rows.map((row) => row.first.der),
      }
    })
    .sort((a, b) => a.loss - b.loss)
  const summary = {
    node: process.version,
    platform: version(),
    cpu: cpus()[0].model,
    logical: cpus().length,
    ram: totalmem(),
    initMs,
    speakerModel: 'CPU WASM single-thread',
    tick,
    ticks,
    stride,
    horizon,
    defaults: { ...defaults, balance },
    live: aggregate(records.map((r) => r.live.collar)),
    final: aggregate(records.map((r) => r.final.collar)),
    records,
    sweepScores,
  }
  const id = process.env.RUN_ID || (initial ? 'initial-' : sweep ? 'sweep-' : 'final-') + split
  assert(/^[a-zA-Z0-9._-]+$/.test(id))
  await writeFile(join(dir, id + '.json'), JSON.stringify(summary, null, 2))
}
await model.close()
