import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { combine, rate } from '../shared/audio.ts'
import { SpeechGain } from '../src/speech/level.ts'

const worklet = await readFile('public/recorder.js', 'utf8')
test('very quiet input gets bounded recognition gain without mutating retained audio or clipping loud returns', () => {
  const gain = new SpeechGain()
  const silent = new Float32Array(640)
  const quiet = new Float32Array(640).fill(0.0004)
  const loud = new Float32Array(640).fill(0.08)
  assert.equal(gain.process(silent, 0), silent)
  const lifted = gain.process(quiet, quiet[0])
  assert.notEqual(lifted, quiet)
  assert(quiet.every((x) => x === Math.fround(0.0004)))
  assert(lifted.every((x) => x > quiet[0] && x <= quiet[0] * 16))
  assert.equal(gain.process(loud, loud[0]), loud)
  assert.equal(gain.process(quiet, quiet[0]), quiet)
})

function record(sampleRate: number) {
  const packets: Float32Array[] = []
  let ended = false
  let node!: { process: (input: Float32Array[][]) => boolean }
  const port = {
    onmessage: (_: { data: string }) => {},
    postMessage(chunk: Float32Array | null) {
      assert(!ended)
      if (chunk) packets.push(chunk)
      else ended = true
    },
  }
  runInNewContext(worklet, {
    sampleRate,
    AudioWorkletProcessor: class {
      port = port
    },
    registerProcessor(name: string, Processor: new () => typeof node) {
      assert.equal(name, 'voxworks-recorder')
      node = new Processor()
    },
  })
  return {
    push(freq: number, seconds: number) {
      const samples = Float32Array.from({ length: Math.round(seconds * sampleRate) }, (_, i) =>
        Math.sin((i * 2 * Math.PI * freq) / sampleRate),
      )
      for (let i = 0; i < samples.length; i += 128) assert(node.process([[samples.subarray(i, i + 128)]]))
    },
    command: (data: string) => port.onmessage({ data }),
    packets,
    ended: () => ended,
  }
}

function rms(samples: Float32Array) {
  let total = 0
  for (const v of samples) total += v * v
  return Math.sqrt(total / samples.length)
}

for (const sr of [8000, 16000, 32000, 44100, 48000, 96000]) {
  test('worklet preserves the speech band and clock at ' + sr + ' Hz', () => {
    const recorder = record(sr)
    recorder.push(1000, 1)
    recorder.command('stop')
    assert(recorder.ended())
    assert.equal(recorder.packets.length, 25)
    assert(recorder.packets.every((p) => p.length === 640))
    const pcm = combine(recorder.packets)
    assert.equal(pcm.length, rate)
    assert(Math.abs(rms(pcm) - Math.SQRT1_2) < 0.01)
    let cycles = 0
    for (let i = 1; i < pcm.length; i++) if (pcm[i - 1] <= 0 && pcm[i] > 0) cycles++
    assert(Math.abs(cycles - 1000) <= 3)
    if (sr < 32000) return
    const noise = record(sr)
    noise.push(12000, 1)
    noise.command('stop')
    assert(rms(combine(noise.packets).subarray(64)) < 0.004, 'reject aliases from above 8 kHz')
  })
}
test('pause flushes a short packet and resume starts clean with no captured gap', () => {
  const recorder = record(48000)
  recorder.push(1000, 0.017)
  recorder.command('pause')
  assert.equal(recorder.packets[0].length, 272)
  recorder.push(1000, 0.2)
  recorder.command('resume')
  recorder.push(0, 0.03)
  recorder.command('stop')
  assert(recorder.ended())
  assert.equal(recorder.packets.length, 2)
  assert.equal(recorder.packets[1].length, 480)
  assert.equal(rms(recorder.packets[1]), 0)
})
