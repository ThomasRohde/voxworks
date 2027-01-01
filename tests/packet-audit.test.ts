import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PacketAudit } from './diarization/packets.ts'
import { overlapSamples } from './diarization/audit.ts'

test('rejected samples in speech count overlapping talkers once and account for scheduled lead-in', () => {
  const turns = [
    { start: 1.2, end: 1.8 },
    { start: 0.5, end: 1.5 },
  ]
  const missing = [
    { start: 16000, end: 32000 },
    { start: 64000, end: 80000 },
  ]
  assert.equal(overlapSamples(missing, turns), 12800)
  assert.equal(overlapSamples(missing, turns, 1), 8000)
  assert.equal(overlapSamples(missing, turns, 2), 0)
})

const a = Float32Array.of(0.13, 0.18)
const b = Float32Array.of(-0.15, 0.22)
const zero = new Float32Array(2)

test('browser probe accounts for bilingual digital silence and exact samples on the speaker clock', () => {
  const meter = new PacketAudit()
  for (const packet of [a, zero, b]) meter.capture(packet)
  meter.speaker(0, new Float32Array([...a, ...zero, ...b]))
  meter.decoder(a)
  meter.decoder(b)
  const r = meter.finish()
  assert.equal(r.mismatches + r.pending, 0)
  assert.equal(r.matchedNonSilent, 4)
  assert.equal(r.matchedLanes, 6)
  assert.equal(r.silenceOmitted, 2)
  assert.equal(r.samples, r.decoded + r.silenceOmitted)
})

test('matching sample counts do not hide reordered speech, duplicate packets or a shifted pause', () => {
  for (const packets of [
    [a, zero, a],
    [b, zero, a],
    [a, b, zero],
    [zero, a, b],
  ]) {
    const meter = new PacketAudit()
    for (const packet of [a, zero, b]) meter.capture(packet)
    meter.speaker(0, new Float32Array([...a, ...zero, ...b]))
    for (const packet of packets) meter.decoder(packet)
    const r = meter.finish()
    assert.equal(r.decoded, r.samples)
    assert(r.mismatches > 0)
  }
})

test('the browser probe distinguishes changed channels even when their mean stays unchanged', () => {
  for (const swap of [false, true]) {
    const meter = new PacketAudit()
    meter.capture([a, b])
    meter.speaker(0, swap ? b : a, swap ? a : b)
    meter.decoder(a.map((x, i) => (x + b[i]) / 2))
    const r = meter.finish()
    assert.equal(r.pending, 0)
    assert.equal(r.mismatches, Number(swap))
  }
})

test('only an exact language probe followed by a null result can account for rejected audio', () => {
  for (const reason of ['missing', 'other', 'match', 'no voice']) {
    const meter = new PacketAudit()
    const frame = Float32Array.from({ length: 640 }, (_, i) => i / 640)
    meter.capture(frame)
    meter.speaker(0, frame)
    if (reason !== 'missing') {
      meter.detect(1, reason === 'other' ? frame.slice().reverse() : frame)
      meter.response(1, reason === 'match' ? { language: 'da-DK' } : null)
    }
    const r = meter.finish()
    assert.equal(r.nonZeroExpired, 640)
    assert.equal(r.silenceOmitted, 0)
    assert.equal(r.pending, 0)
    assert.equal(r.unexamined, reason === 'no voice' ? 0 : 640)
  }
})
