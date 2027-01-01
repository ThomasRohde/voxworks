import { test } from 'node:test'
import assert from 'node:assert/strict'
import { segmentationSignal } from '../shared/speakers/levels.ts'

const block = 1600
function scene(levels: number[]) {
  return Float32Array.from(
    { length: levels.length * block },
    (_, i) => levels[Math.floor(i / block)] * Math.sin(i * 0.075),
  )
}

test('A faint varying passage is lifted for segmentation only, without modifying input or clipping', () => {
  const high = [0.55, 0.6, 0.48]
  const quiet = [0.0005, 0.005, 0.001, 0.003, 0.001, 0.002, 0.004, 0.001]
  const source = scene([...high, 0, ...quiet, ...quiet, ...quiet, 0, ...high])
  const base = source.slice()
  const changed = segmentationSignal(source)
  assert.deepEqual(source, base)
  assert.notEqual(changed, source)
  assert.equal(changed.length, source.length)
  assert.deepEqual(changed.subarray(0, 4 * block), source.subarray(0, 4 * block))
  assert.deepEqual(changed.slice(-4 * block), source.slice(-4 * block))
  for (let i = 0; i < changed.length; i++) {
    assert(Math.abs(changed[i]) <= 1)
    assert(Math.abs(changed[i]) <= 32 * Math.abs(source[i]))
  }
  assert(Math.abs(changed[block * 5 + 10]) > Math.abs(source[block * 5 + 10]) * 15)
})

test('Silence, isolated clicks, steady hum and ordinary dynamics bypass balancing', () => {
  const quiet = [0.0005, 0.005, 0.001, 0.002, 0.003, 0.001, 0.004, 0.002]
  for (const peaks of [
    [0, 0, 0],
    [1, ...quiet, ...quiet, ...quiet],
    [...quiet],
    [0.4, 0.6, 0.5, ...Array(28).fill(0.002)],
    [0.4, 0.6, 0.5, ...quiet],
    [0.4, 0.6, 0.5, ...Array(15).fill([0.002, 0.005]).flat()],
    [0.1, 0.3, 0.5, 0.03, 0.1, 0.2, 0.05, 0.02],
  ]) {
    const source = scene(peaks)
    assert.equal(segmentationSignal(source), source)
  }
})
