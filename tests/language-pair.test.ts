import test from 'node:test'
import assert from 'node:assert/strict'
import { defaults, profileSchema, stateSchema, newProfile } from '../shared/schema.ts'
import {
  setRecognition,
  setManualPair,
  preferredLanguage,
  asPair,
  pairLanguage,
} from '../shared/language-pair.ts'
import { copyFor02, storageVersion } from '../shared/compatibility.ts'
import { LiveTurns } from '../src/speech/turns.ts'
import { Auditor } from '../shared/quality/check.ts'
import type { Choice } from '../shared/languages.ts'
import { rate } from '../shared/audio.ts'

test('fresh and legacy profiles start in a specific language until an explicit Beta choice', () => {
  const studio = defaults('da-DK'),
    p = studio.profiles[0]
  assert.equal(p.recognition, 'da-DK')
  assert.equal(storageVersion(studio), 1)
  assert.equal(asPair(p).enabled, false)
  assert.equal(profileSchema.parse({ ...p, recognition: 'auto' }).recognition, 'da-DK')
  const manual = setRecognition(p, 'lt-LT')
  const beta = setRecognition(manual, 'auto')
  const reloaded = profileSchema.parse(JSON.parse(JSON.stringify(beta)))
  assert.equal(reloaded.recognition, 'auto')
  assert.equal(preferredLanguage(reloaded), 'lt-LT')
  const copy = newProfile('Team', preferredLanguage(reloaded))
  assert.equal(copy.recognition, 'lt-LT')
  assert.equal(asPair(copy).enabled, false)
  const pair = setManualPair(reloaded, true, 'da-DK')
  assert.equal(pair.recognition, 'lt-LT')
  assert.equal(pair.autoFallback, undefined)
  assert.equal(pairLanguage(asPair(pair)), 'da-DK')
  assert.equal(setManualPair(pair, false).recognition, 'lt-LT')
})
test('the two local languages, current side and US preference survive a restart and an older copy', () => {
  const s = defaults('en-US')
  const [p] = s.profiles
  const other = newProfile('Call', 'fi-FI')
  s.profiles = [setManualPair(p, true, 'da-DK'), other]
  assert.equal(storageVersion(s), 2)
  const saved = stateSchema.parse(JSON.parse(JSON.stringify(s)))
  const pair = asPair(saved.profiles[0])
  assert.equal(pair.enabled, true)
  assert.equal(pair.english, 'en-US')
  assert.equal(pairLanguage(pair), 'da-DK')
  assert.equal(pairLanguage(asPair(setManualPair(saved.profiles[0], true, pair.english))), 'en-US')
  assert.equal(asPair(saved.profiles[1]).enabled, false)
  const single = setRecognition(saved.profiles[0], 'sv-SE')
  assert.equal(asPair(single).enabled, false)
  assert.equal(single.recognition, 'sv-SE')
  const portable = copyFor02(saved)
  assert.equal(storageVersion(portable), 1)
  assert.deepEqual(portable.profiles, [p, other])
  assert.equal(saved.profiles[0].languagePair?.enabled, true)
  assert(!profileSchema.safeParse({ ...p, languagePair: { ...pair, english: 'fi-FI' } }).success)
})
test('an explicit switch is ordered between packets and never invokes the identifier', async () => {
  let turn: Choice | undefined
  const cuts: number[] = [],
    audio: [Choice, number][] = []
  let finished = 0
  const job = {
    async listen(choice: Choice, sample?: Float32Array) {
      assert(!sample)
      assert.notEqual(choice, 'auto')
      assert.equal(turn, undefined)
      turn = choice
      return true
    },
    async feed(pcm: Float32Array) {
      assert(turn)
      audio.push([turn, pcm[0]])
      return []
    },
    async finish() {
      assert(turn)
      turn = undefined
      finished++
    },
  }
  const clock = new LiveTurns(job, 'da-DK', true, (at) => cuts.push(at))
  await clock.boot()
  const plan = ['da-DK', 'en-GB', 'da-DK', 'en-GB', 'da-DK'] as const
  for (const [i, l] of plan.entries()) {
    await clock.lock(l)
    await clock.lock(l)
    for (let k = 0; k < 8; k++) await clock.feed(new Float32Array(640).fill(i * 8 + k), true)
  }
  await clock.finish()
  assert.equal(finished, 5)
  assert.deepEqual(cuts, [0, 0.32, 0.64, 0.96, 1.28])
  assert.deepEqual(
    audio,
    Array.from({ length: 40 }, (_, i) => [plan[Math.floor(i / 8)], i]),
  )
})
test('gap review on a locked turn uses only the chosen decoder, in live and file modes', async () => {
  for (const file of [false, true]) {
    let probes = 0,
      recognitions = 0
    const auditor = new Auditor('balanced', {
      detect: async () => {
        probes++
        throw Error('Must never run')
      },
      recognize: async (lang) => {
        assert.equal(lang, 'da-DK')
        recognitions++
        return []
      },
      waiting: () => 0,
      report: () => {},
    })
    auditor.begin('da-DK', 0, undefined, file)
    const pcm = Float32Array.from(
      { length: 3 * rate },
      (_, k) => 0.1 * Math.sin(0.07 * k) * Math.sin(0.002 * k),
    )
    await auditor.heard(pcm, [])
    await auditor.finish([], true)
    assert.equal(probes, 0)
    assert.equal(auditor.stats.probes, 0)
    assert.equal(recognitions, 1)
    auditor.close()
  }
})

test('opt-in language checks still honor a rejected VAD and cannot invent words', async () => {
  let detections = 0,
    retries = 0,
    reported = 0
  const auditor = new Auditor('balanced', {
    detect: async () => {
      detections++
      return null
    },
    recognize: async () => {
      retries++
      return []
    },
    waiting: () => 0,
    report: () => {
      reported++
    },
  })
  auditor.begin('da-DK', 0, { language: 'da-DK', probability: 0.98 })
  await auditor.heard(
    Float32Array.from({ length: 3 * rate }, (_, k) => 0.1 * Math.sin(0.07 * k)),
    [],
  )
  await auditor.finish([], true)
  assert.equal(detections, 1)
  assert.equal(retries + reported, 0)
  auditor.close()
})
