// Development probes for a faint voice after a loud turn. These are repeated
// placements of the same words, not independent samples of meeting accuracy.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const folder = 'artifacts/diarization'
const read = async (file) => JSON.parse(await readFile(join(folder, file), 'utf8'))
const input = await read('levels.json')
const { set, records } = await read('asr-quiet.json')
assert.equal(set, 'quiet')
assert.equal(input.length, 54)
assert.equal(records.length, 36)
const find = (rows, f) => {
  const match = rows.filter(f)
  assert.equal(match.length, 1)
  assert(/^[a-f0-9]{64}$/.test(match[0].input))
  return match[0]
}
const offsets = [0.2, 1.1, 2.1]
const segmenter = []
const decoder = []
const total = (rows, f) => rows.reduce((sum, r) => sum + f(r), 0)
for (const id of ['quiet', 'gain12', 'gain24', 'near', 'same', 'white', 'pulses', 'fan', 'silence']) {
  const trials = offsets.map((start) => {
    const row = (flag) => find(input, (r) => r.id === id && r.start === start && r.balance === flag)
    const a = row(false),
      b = row(true)
    assert.equal(a.input, b.input)
    assert.equal(a.kind, b.kind)
    assert.equal(a.contrast, b.contrast)
    const measure = (r) => ({
      live: r.live.ok,
      final: r.final.ok,
      liveMiddleSeconds: r.live.middle,
      finalMiddleSeconds: r.final.middle,
      returned: r.final.returns,
      voices: r.final.voices,
    })
    return { start, sha256: a.input, original: measure(a), balanced: measure(b) }
  })
  const { kind, contrast } = input.find((r) => r.id === id)
  const totals = (key) => ({
    livePass: total(trials, (r) => Number(r[key].live)),
    finalPass: total(trials, (r) => Number(r[key].final)),
    finalMiddleSeconds: +total(trials, (r) => r[key].finalMiddleSeconds).toFixed(2),
  })
  segmenter.push({
    id,
    kind,
    contrastDb: contrast,
    original: totals('original'),
    balanced: totals('balanced'),
    trials,
  })
}
for (const [mode, base, candidate] of [
  ['standard', 'standard', 'standard-gain'],
  ['lowCPUWithDraftLimits', 'legacy-gain', 'both'],
]) {
  const trials = [0.16, 0.6, 1.4].flatMap((gap) =>
    offsets.map((start) => {
      const row = (m) => find(records, (r) => r.id === ['quiet', gap, start].join('-') && r.mode === m)
      const a = row(base),
        b = row(candidate)
      assert.equal(a.input, b.input)
      assert.equal(a.samples, b.samples)
      assert.equal(a.wer.words, b.wer.words)
      assert.equal(a.wer.words, 40)
      assert.equal(a.policy.lowCpu, b.policy.lowCpu)
      assert.deepEqual(a.policy.limits, b.policy.limits)
      assert(!a.policy.releaseAfterPause && b.policy.releaseAfterPause)
      const score = (r) => ({ errors: r.wer.errors, keyword: r.middleWord })
      return { gap, start, sha256: a.input, original: score(a), afterPause: score(b) }
    }),
  )
  const totals = (key) => ({
    errors: total(trials, (r) => r[key].errors),
    keywordHits: total(trials, (r) => Number(r[key].keyword)),
  })
  decoder.push({
    mode,
    referenceWordsPerTrial: 40,
    original: totals('original'),
    afterPause: totals('afterPause'),
    trials,
  })
}
for (const s of segmenter) console.log(s.id, s.original, s.balanced)
for (const d of decoder) console.log(d.mode, d.original, d.afterPause)
await writeFile(
  join(folder, 'quiet-voice.json'),
  JSON.stringify(
    {
      method:
        'Controlled development audio, repeated placements of the same sentences. Compare activity, returning voice and speaker count separately from word errors and recovery of a middle keyword. No independent meeting samples.',
      segmenter,
      decoder,
    },
    null,
    2,
  ) + '\n',
)
