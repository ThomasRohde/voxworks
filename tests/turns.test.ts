import test from 'node:test'
import assert from 'node:assert/strict'
import { LanguageGate, fileSpeech, fileWindows, identifyFile } from '../shared/recognition.ts'
import { rate, combine, type AudioSource } from '../shared/audio.ts'
import type { Detected, Event } from '../shared/asr.ts'
import type { Choice } from '../shared/languages.ts'
import { LiveTurns } from '../src/speech/turns.ts'

const da: Detected = { language: 'da-DK', probability: 0.45 }
const en: Detected = { language: 'en-GB', probability: 0.3 }
test('Auto waits for evidence, caps retries, and resets after silence', () => {
  const gate = new LanguageGate()
  assert(!gate.accept(en))
  assert(!gate.accept(null))
  assert(!gate.accept(en))
  assert(gate.accept(en))
  const switcher = new LanguageGate()
  assert(!switcher.accept(en))
  assert(!switcher.accept({ ...da, probability: 0.76 }))
  assert(switcher.accept(da))
  assert(new LanguageGate().accept({ ...en, probability: 0.72 }))
  const unsure = new LanguageGate()
  assert(!unsure.accept(da))
  assert(!unsure.accept(en))
  assert(unsure.accept(da))
  const strong = new LanguageGate()
  assert(!strong.accept(en))
  assert(strong.accept({ ...da, probability: 0.96 }))
})
test('grouped file reads neither trim nor duplicate any input, even over multiple boundaries', async () => {
  const samples = Float32Array.from({ length: rate * 51 + 4 }, (_, i) => (i % 1024) / 2048)
  const src: AudioSource = {
    duration: samples.length / rate,
    async *chunks() {
      yield samples.subarray(0, 333)
      yield samples.subarray(333, rate * 50)
      yield samples.subarray(rate * 50)
    },
  }
  const blocks = []
  for await (const x of fileWindows(src)) blocks.push(x)
  assert.deepEqual(
    blocks.map((x) => x.length),
    [rate * 24, rate * 24, rate * 3 + 4],
  )
  assert.deepEqual(combine(blocks), samples)
  assert.equal(fileSpeech(samples), samples)
  const tiny = Float32Array.of(0, -1 / 32768, 1 / 32768)
  assert.deepEqual(fileSpeech(tiny), Float32Array.of(0, -1 / 2048, 1 / 2048))
  assert.equal(tiny[1], -1 / 32768)
  const silence = Float32Array.of(0, 1e-8, 0)
  assert.equal(fileSpeech(silence), silence)
})
test('file language identification can start after a long silent lead-in or be aborted', async () => {
  const src: AudioSource = {
    duration: 72,
    async *chunks() {
      yield new Float32Array(rate * 48)
      yield new Float32Array(rate * 24).fill(0.3)
    },
  }
  let probes = 0
  assert.equal(
    await identifyFile(src, async (pcm) => {
      probes++
      return pcm[0] > 0.2 ? da : null
    }),
    da,
  )
  assert.equal(probes, 3)
  const ctrl = new AbortController()
  await assert.rejects(
    identifyFile(
      src,
      async () => {
        ctrl.abort()
        return null
      },
      ctrl.signal,
    ),
    { name: 'AbortError' },
  )
})
const word = { text: 'ord', start: 0, end: 0.3 }
const commit: Event = { type: 'commit', words: [word] }
const clear: Event = { type: 'partial', open: [], tail: [] }
const draft: Event = { ...clear, open: [word], type: 'partial' }
function harness(
  accept: (n: number, retry?: boolean) => boolean = () => true,
  pair = true,
  choice: Choice = 'auto',
) {
  const opened: number[] = [],
    probes: { lang: Choice; n: number; retry?: boolean }[] = [],
    decoded: number[] = []
  const events = new Map<number, Event[]>()
  let finished = 0
  const stream = new LiveTurns(
    {
      async listen(lang, sample, retry) {
        probes.push({ lang, n: sample?.length ?? 0, retry })
        return accept(probes.length, retry)
      },
      async feed(pcm) {
        decoded.push(pcm[0])
        return events.get(pcm[0]) ?? []
      },
      async finish() {
        finished++
      },
    },
    choice,
    pair,
    (n) => opened.push(n),
  )
  async function send(from: number, to: number, signal = true) {
    for (let i = from; i < to; i++) await stream.feed(new Float32Array(640).fill(i), signal)
  }
  return { stream, opened, probes, decoded, events, finished: () => finished, send }
}
test('EOU prediction and a prefix commit cannot discard a pending bilingual draft', async () => {
  const h = harness()
  h.events.set(3, [draft, { type: 'eou', at: 0.24, p: 0.9 }])
  h.events.set(30, [commit, draft])
  h.events.set(64, [commit, clear])
  await h.send(0, 63)
  assert.equal(h.finished(), 0)
  await h.send(63, 80)
  assert.equal(h.finished(), 1)
  await h.stream.finish()
  assert.deepEqual(h.opened, [0, 65 / 25])
  assert.equal(h.finished(), 2)
  assert.deepEqual(
    h.decoded,
    Array.from({ length: 80 }, (_, i) => i),
  )
})
test('rolling detection keeps absolute timestamps after silence, retries and drains a short final turn', async () => {
  const h = harness((n) => n > 1)
  await h.send(0, 300, false)
  assert.equal(h.probes.length, 0)
  await h.send(300, 342)
  assert.deepEqual(h.opened, [91 / 25])
  assert.equal(h.decoded[0], 91)
  assert.equal(h.probes[1].n, rate * 10)
  await h.stream.finish()
  assert.equal(h.finished(), 1)
  const short = harness()
  short.events.set(9, [commit, clear])
  await short.send(0, 18)
  await short.stream.finish()
  assert.deepEqual(short.opened, [0, 0.4])
  assert.equal(short.probes[0].retry, false)
  assert.deepEqual(
    short.decoded,
    Array.from({ length: 18 }, (_, i) => i),
  )
  const empty = harness(() => false)
  await empty.send(0, 8, false)
  await empty.stream.finish()
  assert.equal(empty.finished(), 0)
})
test('manual lock includes the buffered onset, keeps the selected language across pauses and returns to auto', async () => {
  const h = harness()
  await h.send(0, 12)
  await h.stream.lock('da-DK')
  h.events.set(15, [commit, clear])
  await h.send(12, 40)
  await h.stream.lock('da-DK')
  await h.stream.lock('en-GB')
  await h.send(40, 60)
  await h.stream.lock('auto')
  await h.send(60, 70)
  await h.stream.finish()
  assert.deepEqual(h.opened, [0, 40 / 25, 60 / 25])
  assert.deepEqual(
    h.probes.map((r) => r.lang),
    ['da-DK', 'en-GB', 'auto'],
  )
  assert.deepEqual(
    h.decoded,
    Array.from({ length: 70 }, (_, i) => i),
  )
  const single = harness(undefined, false, 'da-DK')
  await single.stream.boot()
  single.events.set(1, [commit, clear])
  await single.send(0, 12)
  await single.stream.lock('en-GB')
  await single.stream.finish()
  assert.deepEqual(single.opened, [0])
  assert.equal(single.finished(), 1)
})
