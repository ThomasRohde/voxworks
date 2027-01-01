// Produce comparable, shareable scores without recordings, transcripts,
// speaker identifiers, precise turn times or feature vectors. All durations
// used in DER are counted in 10 ms frames. Keep the denominators.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { aggregate, type Metrics } from './score.ts'
import type { Calibration } from '../../shared/speakers/tracker.ts'

type Views = { collar: Metrics; strict: Metrics; single: Metrics }
type Entry = {
  id: string
  source: string
  split: string
  seconds: number
  sha256: string
  live: Views
  final: Views
  change: { common: number; changed: number; any: number; different: number }
  profiles: number
  firstLabelSec: number | null
  virtualFirstSec?: number | null
  virtualPeakSec?: number
  virtualStopSec?: number
  ms: number
  cpuMs: number
  rtf: number
  finishMs: number
  stepP95Ms: number
  peakMiB: number
  baseline?: Views & { metrics: { totalProcessingMs: number }; cpuMs: number; peakMiB: number }
}
type Run = {
  defaults: Calibration
  initMs: number
  cpu: string
  node: string
  platform: string
  records: Entry[]
}
const dir = 'artifacts/diarization'
const name = (id: string) => {
  assert(/^[a-zA-Z0-9._-]+$/.test(id))
  return join(dir, id + '.json')
}
const read = async (id: string): Promise<Run> => JSON.parse(await readFile(name(id), 'utf8'))
const args = process.argv.slice(2)
const sources = args.length
  ? args
  : ['dev', 'test', 'confirm', 'series', 'long', 'mix', 'dtu', 'bilingual', 'panels'].map((s) => 'final-' + s)
const runs = await Promise.all(sources.map(read))
const all = runs.flatMap((r) => r.records)
const round = (v: number) => Math.round(v * 1e6) / 1e6
const pct = (n: number, d: number) => (d ? round((100 * n) / d) : null)
const totals = (rows: Entry[], value: (r: Entry) => number) => rows.reduce((sum, r) => sum + value(r), 0)
const max = (rows: Entry[], value: (r: Entry) => number) => round(Math.max(...rows.map(value)))
const median = (values: number[]) => {
  const a = values.sort((a, b) => a - b)
  return a.length ? round((a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2) : null
}
const measures = (a: Metrics[]) => {
  const { den, miss, fa, confusion, overlap, scored } = aggregate(a)
  return {
    den,
    miss,
    fa,
    confusion,
    overlap,
    scored,
    derPct: pct(miss + fa + confusion, den),
    missPct: pct(miss, den),
    falseAlarmPct: pct(fa, den),
    confusionPct: pct(confusion, den),
  }
}
// Show dependence on individual recordings. This descriptive range makes
// no assumptions about independence between recordings of the same people.
function excludingOne(scores: Metrics[]) {
  if (scores.length < 2) return
  const rest = scores
    .map((_, i) => measures(scores.filter((_, k) => k !== i)).derPct)
    .filter((v) => v !== null)
  if (rest.length === scores.length) return { min: Math.min(...rest), max: Math.max(...rest) }
}
const summary = (rows: Entry[]) => {
  const seconds = totals(rows, (r) => r.seconds)
  const ref = rows.filter((r) => r.baseline)
  const referenceSpeech = rows.filter((r) => r.final.collar.reference)
  const first = referenceSpeech.flatMap((r) => (r.virtualFirstSec == null ? [] : [r.virtualFirstSec]))
  const hist = (which: 'live' | 'final') => ({
    collar: measures(rows.map((r) => r[which].collar)),
    omitOneDerPct: excludingOne(rows.map((r) => r[which].collar)),
    strictPct: measures(rows.map((r) => r[which].strict)).derPct,
    singlePct: measures(rows.map((r) => r[which].single)).derPct,
    correctCount: rows.filter((r) => r[which].collar.detected === r[which].collar.reference).length,
    countMae: round(
      totals(rows, (r) => Math.abs(r[which].collar.detected - r[which].collar.reference)) / rows.length,
    ),
  })
  return {
    n: rows.length,
    seconds: round(seconds),
    live: hist('live'),
    final: hist('final'),
    sameActivityIdChangedPct: pct(
      totals(rows, (r) => r.change.changed),
      totals(rows, (r) => r.change.common),
    ),
    anyActivityChangedPct: pct(
      totals(rows, (r) => r.change.different),
      totals(rows, (r) => r.change.any),
    ),
    rtf: round(totals(rows, (r) => r.ms) / 1000 / seconds),
    worstRtf: max(rows, (r) => r.rtf),
    peakMiB: max(rows, (r) => r.peakMiB),
    cpuSeconds: round(totals(rows, (r) => r.cpuMs) / 1000),
    finishMedianMs: median(rows.map((r) => r.finishMs)),
    finishMaxMs: max(rows, (r) => r.finishMs),
    capacityPeak: max(rows, (r) => r.profiles),
    ...(rows.every((r) => r.virtualPeakSec != null)
      ? {
          simulated: {
            speechInputs: referenceSpeech.length,
            firstWithinTen: first.filter((t) => t >= 0 && t <= 10).length,
            beforeSpeech: first.filter((t) => t < 0).length,
            noLiveLabel: referenceSpeech.length - first.length,
            firstMedianSec: median(first.filter((t) => t >= 0)),
            firstMaxSec: first.length ? round(Math.max(...first)) : null,
            peakSec: max(rows, (r) => r.virtualPeakSec!),
            stopSec: max(rows, (r) => r.virtualStopSec!),
          },
        }
      : {}),
    ...(ref.length === rows.length
      ? {
          batch: {
            collar: measures(ref.map((r) => r.baseline!.collar)),
            strictPct: measures(ref.map((r) => r.baseline!.strict)).derPct,
            rtf: round(totals(ref, (r) => r.baseline!.metrics.totalProcessingMs) / 1000 / seconds),
            cpuSeconds: round(totals(ref, (r) => r.baseline!.cpuMs) / 1000),
            peakMiB: max(ref, (r) => r.baseline!.peakMiB),
          },
        }
      : {}),
  }
}
const groups: Record<string, ReturnType<typeof summary>> = {}
function group(label: string, rows: Entry[]) {
  if (!rows.length) return
  const g = (groups[label] = summary(rows))
  console.log(
    label,
    g.n,
    g.seconds.toFixed(2),
    g.live.collar.derPct,
    g.final.collar.derPct,
    g.final.correctCount,
    g.rtf,
  )
}
assert(all.length)
for (const r of runs) assert.deepEqual(r.defaults, runs[0].defaults, 'Mixing calibrations')
assert.equal(new Set(all.map((r) => r.id)).size, all.length)
for (const row of all) {
  assert(/^[a-zA-Z0-9-]+$/.test(row.id) && /^[a-f0-9]{64}$/.test(row.sha256))
  assert(row.profiles <= 16 && row.seconds > 0 && row.ms > 0)
}
for (const split of new Set(all.map((r) => r.split))) {
  const rows = all.filter((r) => r.split === split)
  group(split, rows)
  if (['dev', 'test', 'confirm', 'series', 'long'].includes(split)) {
    for (const n of [2, 3, 4, 6])
      group(
        split + '/' + n,
        rows.filter((r) => r.final.collar.reference === n),
      )
    for (const src of ['AMI', 'VoxConverse'])
      group(
        split + '/' + src,
        rows.filter((r) => r.source === src),
      )
  }
  if (split === 'panels') {
    // All eight pairs of versions have identical timings and reference voices.
    // Report PCM and Opus separately. They repeat conversations.
    assert.equal(rows.length, 16)
    for (const n of [4, 6])
      for (const codec of ['pcm', 'opus']) {
        const subset = rows.filter(
          (r) => r.id.startsWith('panel-' + n + '-') && r.id.endsWith('-opus') === (codec === 'opus'),
        )
        assert.equal(subset.length, 4)
        assert(subset.every((r) => r.final.collar.reference === n))
        if (codec === 'pcm')
          for (const original of subset) {
            const compressed = rows.find((r) => r.id === original.id + '-opus')
            assert(compressed && compressed.sha256 !== original.sha256)
            assert.equal(compressed.seconds, original.seconds)
            assert.equal(compressed.final.collar.den, original.final.collar.den)
          }
        group('panels/' + n + '/' + codec, subset)
        for (const condition of ['quiet', 'noise'])
          group(
            'panels/' + n + '/' + codec + '/' + condition,
            subset.filter((r) => r.id.includes(condition)),
          )
      }
  }
  if (split === 'dtu') {
    for (const lang of ['da', 'en']) {
      const subset = rows.filter((r) => r.id.endsWith('-' + lang))
      group('dtu/' + lang, subset)
      for (const conditions of ['quiet', 'noise'])
        group(
          'dtu/' + lang + '/' + conditions,
          subset.filter((r) => r.id.includes(conditions)),
        )
    }
  }
  if (split === 'mix') for (const r of rows) group('mix/' + r.id, [r])
}
if (groups.test && groups.confirm) {
  const clips = all.filter((r) => ['test', 'confirm'].includes(r.split) && !r.id.includes('Array1'))
  group('unique', clips)
  for (const src of ['AMI', 'VoxConverse']) {
    const subset = clips.filter((r) => r.source === src)
    group('unique/' + src, subset)
    for (const n of [2, 3, 4, 6])
      group(
        'unique/' + src + '/' + n,
        subset.filter((r) => r.final.collar.reference === n),
      )
  }
  for (const n of [2, 3, 4, 6])
    group(
      'unique/' + n,
      clips.filter((r) => r.final.collar.reference === n),
    )
}
const detail = ({ collar, strict, single }: Views) => ({
  speakers: collar.detected,
  der: pct(collar.miss + collar.fa + collar.confusion, collar.den),
  den: collar.den,
  miss: collar.miss,
  fa: collar.fa,
  confusion: collar.confusion,
  strictPct: pct(strict.miss + strict.fa + strict.confusion, strict.den),
  singlePct: pct(single.miss + single.fa + single.confusion, single.den),
})
const recordings = all.map((r) => ({
  split: r.split,
  id: r.id,
  sha256: r.sha256,
  seconds: r.seconds,
  reference: r.final.collar.reference,
  profiles: r.profiles,
  live: detail(r.live),
  final: detail(r.final),
  change: r.change,
  ...(r.baseline ? { batch: detail(r.baseline), batchMs: round(r.baseline.metrics.totalProcessingMs) } : {}),
  firstLabelAudioSec: r.firstLabelSec,
  ...(r.virtualPeakSec != null
    ? {
        virtualFirstSec: r.virtualFirstSec == null ? null : round(r.virtualFirstSec),
        virtualPeakSec: round(r.virtualPeakSec),
        virtualStopSec: round(r.virtualStopSec!),
      }
    : {}),
  rtf: round(r.rtf),
  ms: round(r.ms),
  cpuMs: round(r.cpuMs),
  stepP95Ms: round(r.stepP95Ms),
  finishMs: round(r.finishMs),
  peakMiB: round(r.peakMiB),
}))
const report = {
  method:
    'CPU WASM. 10 ms frames. ±250 ms collar with overlap. Strict has no collar. Single excludes overlap. DER as percent.',
  node: runs[0].node,
  cpu: runs[0].cpu,
  platform: runs[0].platform,
  calibration: runs[0].defaults,
  startupMs: runs.map((r) => round(r.initMs)),
  groups,
  recordings,
}
await writeFile(name(process.env.REPORT ?? 'accuracy'), JSON.stringify(report, null, 2) + '\n')
