import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Delivery } from './diarization/delivery.ts'

const clock = (sample: number) => sample / 16
const word = (end: number) => ({ start: end - 0.1, end, text: 'example' })

test('Capture timing includes window fill, counts overlap once and ignores later corrections', () => {
  const meter = new Delivery()
  meter.patch(
    0,
    0.5,
    [
      { start: 0, end: 0.2, speaker: 'a' },
      { start: 0.1, end: 0.3, speaker: 'b' },
      { start: 0.25, end: 0.4, speaker: 'mic-unknown' },
    ],
    1200,
    clock,
  )
  meter.patch(0.5, 1, [{ start: 0, end: 0.6, speaker: 'c' }], 1500, clock)
  assert.deepEqual(meter.summary().labelled, { n: 4, missing: 0, p50: 950, p95: 1150, max: 1150 })
  assert.equal(meter.summary().unknown, 1)
})

test('Word progress uses the latest advancing end per message, including the offset of a resumed turn', () => {
  const meter = new Delivery()
  meter.begin()
  meter.chunk(16000, 16000)
  meter.progress([{ type: 'partial', open: [word(0.5)], tail: [word(0.75)] }], 1500, clock)
  meter.progress([{ type: 'commit', words: [word(0.75)] }], 2100, clock)
  meter.progress([{ type: 'replace', words: [word(0.8)] }], 2200, clock)
  meter.begin()
  meter.chunk(16000, 80000)
  meter.progress([{ type: 'commit', words: [word(0.5)] }], 5500, clock)
  assert.deepEqual(meter.summary().words, { n: 2, missing: 0, p50: 750, p95: 1000, max: 1000 })
})

test('Out-of-range and unobserved timing data are counted separately from the percentiles', () => {
  const meter = new Delivery()
  meter.patch(0, 0.1, [{ start: 0, end: 0.1, speaker: 'a' }], 50000, clock)
  meter.patch(0.1, 0.2, [{ start: 0, end: 0.2, speaker: 'b' }], 60000, () => undefined)
  assert.deepEqual(meter.summary().labelled, { n: 0, missing: 2, p50: null, p95: null, max: null })
})
