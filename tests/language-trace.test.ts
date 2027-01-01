import test from 'node:test'
import assert from 'node:assert/strict'
import { languageCheck } from './diarization/languages.ts'

test('Bilingual timing counts overlapping speech only once and includes an unassigned opening', () => {
  const ref = {
    id: 'check',
    source: 'test',
    sha256: 'sample',
    split: 'bilingual',
    seconds: 181,
    parts: ['sample-da', 'sample-en'],
    turns: [
      { speaker: 'a', start: 5, end: 9 },
      { speaker: 'b', start: 7, end: 10 },
      { speaker: 'a', start: 93, end: 99 },
    ],
  }
  const scores = languageCheck(
    ref,
    [
      { lang: 'da-DK', voiceAt: 7, selectedAt: 9 },
      { lang: 'en-GB', voiceAt: 95, selectedAt: 98 },
    ],
    1,
  )
  assert.equal(scores.scored, 1100)
  assert.equal(scores.matched, 900)
  assert.equal(scores.majority, 2)
  assert.equal(scores.byPart[0].firstMatchMs, 2995)
  assert.equal(scores.byPart[1].firstMatchMs, 3995)
  const stuck = languageCheck(ref, [{ lang: 'da-DK', voiceAt: 6, selectedAt: 9 }], 1)
  assert.equal(stuck.matched, 500)
  assert.equal(stuck.majority, 1)
  assert.equal(stuck.byPart[1].firstMatchMs, null)
})
test('Panel language scoring honours the original duration of each excerpt and the gap', () => {
  const ref = {
    id: 'check',
    source: 'test',
    sha256: 'sample',
    split: 'panels',
    seconds: 12.25,
    parts: [
      ['sample-en', 0, 16000 * 8, 'sha'],
      ['sample-da', 16000, 16000 * 5, 'sha'],
    ],
    turns: [
      { speaker: 'a', start: 2, end: 6 },
      { speaker: 'b', start: 8.25, end: 9.25 },
    ],
  }
  const scores = languageCheck(
    ref,
    [
      { lang: 'en-GB', voiceAt: 0, selectedAt: 3 },
      { lang: 'da-DK', voiceAt: 8.25, selectedAt: 11 },
    ],
    0,
  )
  assert.equal(scores.scored, 500)
  assert.equal(scores.matched, 500)
  assert.equal(scores.majority, 2)
})
