// Aggregate an A/B test over the same adjacent groups of held-out FLEURS
// sentences. Keep the paired counts so short and long groups get the right
// weight. No transcripts, file names or per-speaker information enter this file.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const folder = 'artifacts/diarization'
const name = process.argv[2] ?? 'quality'
const preferred = process.argv[3] ?? 'both'
assert(/^[a-zA-Z0-9._-]+$/.test(name))
const { set, group, node, cpu, records } = JSON.parse(
  await readFile(join(folder, 'asr-' + name + '.json'), 'utf8'),
)
assert.equal(set, 'test')
assert.equal(group, 8)
assert(['both', 'guard', 'economy'].includes(preferred))
assert.equal(records.length, 64)
function totals(rows) {
  const sum = (f) => rows.reduce((s, r) => s + f(r), 0)
  const seconds = sum((r) => r.seconds)
  const errors = sum((r) => r.wer.errors),
    reference = sum((r) => r.wer.words)
  const peak = (key) => Math.max(...rows.map((r) => r[key]))
  return {
    groups: rows.length,
    seconds,
    errors,
    reference,
    werPct: (100 * errors) / reference,
    rtf: sum((r) => r.elapsed) / seconds,
    wallSeconds: sum((r) => r.elapsed),
    cpuSeconds: sum((r) => r.cpuSeconds),
    passes: sum((r) => r.passes),
    maxLag: peak('peak'),
    meanStop: sum((r) => r.stop) / rows.length,
    worstStop: peak('stop'),
    groupsLagging: rows.filter((r) => r.rtf > 1).length,
    groupsOverThirty: rows.filter((r) => r.peak >= 30).length,
  }
}
const results = {}
for (const lang of ['da-DK', 'en-US']) {
  const find = (mode) =>
    Array.from({ length: 16 }, (_, i) => {
      const rows = records.filter(
        (r) => r.lang === lang && r.mode === mode && r.id === lang + '-' + i * group,
      )
      assert.equal(rows.length, 1)
      const r = rows[0]
      assert.equal(r.samples, Math.round(r.seconds * 16000))
      assert(r.policy && r.cpuSeconds > 0 && r.passes === r.finals.length)
      assert.equal(r.policy.lowCpu, ['both', 'economy'].includes(mode))
      assert.equal(r.policy.releaseAfterPause, mode === 'both')
      assert.equal(!!r.policy.limits, ['both', 'guard'].includes(mode))
      assert(r.wer.words > 0 && r.words > 0 && r.elapsed > 0)
      return r
    })
  const before = find('standard'),
    after = find(preferred)
  const pairs = before.map((a, i) => {
    const b = after[i]
    assert.equal(a.input, b.input)
    assert.equal(a.samples, b.samples)
    assert.equal(a.wer.words, b.wer.words)
    assert.deepEqual(b.policy, after[0].policy)
    assert.deepEqual(a.policy, before[0].policy)
    const metrics = (r) => ({
      errors: r.wer.errors,
      passes: r.passes,
      rtf: r.rtf,
      p95Lag: r.p95,
      peakLag: r.peak,
      stop: r.stop,
      cpuSeconds: r.cpuSeconds,
      firstText: r.firstText,
      maxStep: r.maxStep,
      worstFinal: Math.max(...r.finals.map((f) => f.ms)) / 1000,
    })
    return {
      group: i,
      sha256: a.input,
      samples: a.samples,
      reference: a.wer.words,
      before: metrics(a),
      after: metrics(b),
    }
  })
  const first = totals(before),
    second = totals(after)
  const omit = pairs.map((p) => {
    const remaining = second.reference - p.reference
    return (100 * (second.errors - p.after.errors - (first.errors - p.before.errors))) / remaining
  })
  results[lang] = {
    policy: after[0].policy,
    before: first,
    after: second,
    deltaPercentagePoints: second.werPct - first.werPct,
    omitOneDeltaPoints: { min: Math.min(...omit), max: Math.max(...omit) },
    fewerErrors: pairs.filter((p) => p.after.errors < p.before.errors).length,
    moreErrors: pairs.filter((p) => p.after.errors > p.before.errors).length,
    pairs,
  }
  console.table({ [lang + ' standard']: first, [lang + ' ' + preferred]: second })
}
const report = {
  method:
    'Single-thread WASM, 40 ms frames, accelerated. Simulated lag and stop in seconds. No speaker worker. Fixed groups of eight adjacent FLEURS test sentences per run. WER pools word counts, ignoring punctuation and case.',
  node,
  cpu,
  set,
  group,
  preferred,
  results,
}
await writeFile(
  join(folder, 'live-words.json'),
  JSON.stringify(report, (_, v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v), 2) + '\n',
)
