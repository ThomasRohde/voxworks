import test from 'node:test'
import assert from 'node:assert/strict'
import { LanguageGate, BilingualGate, fileSpeech, fileWindows, identifyFile } from '../shared/recognition.ts'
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
test('A bilingual reversal needs more evidence than two short weak votes', () => {
  const b = new BilingualGate()
  assert(b.choose(en, rate * 4, false))
  assert(b.needsConfirmation)
  assert(b.choose(en, rate * 4, false))
  assert(!b.needsConfirmation)
  assert(!b.choose({ ...da, probability: 0.77 }, rate * 4, false))
  assert(b.choose({ ...da, probability: 0.8 }, rate * 6, false))
  assert(b.needsConfirmation)
  assert(b.choose({ ...en, probability: 0.95 }, rate * 2.4, false))
  assert(!b.needsConfirmation)
  assert.deepEqual(b.choose(da, rate * 5.6, false), { language: en.language })
  assert(b.needsConfirmation)
  assert.deepEqual(b.choose(da, rate * 4, false), da)
  assert.deepEqual(b.choose(en, rate * 2, true), en)
  b.reset()
  assert(b.choose(en, rate * 4, false))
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
  boundDraft?: () => 'en-GB' | 'da-DK' | undefined,
  languageEvidence?: BilingualGate,
) {
  const opened: number[] = [],
    probes: { lang: Choice; n: number; retry?: boolean }[] = [],
    decoded: number[] = []
  const events = new Map<number, Event[]>()
  let finished = 0
  const stream = new LiveTurns(
    {
      pair: languageEvidence,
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
    boundDraft,
  )
  async function send(from: number, to: number, signal = true) {
    for (let i = from; i < to; i++) await stream.feed(new Float32Array(640).fill(i), signal)
  }
  return { stream, opened, probes, decoded, events, finished: () => finished, send }
}

test('take-only choices switch all six languages on the existing sample clock and protect the paired mode',async()=>{
  const h=harness(undefined,false,'auto')
  const languages:Choice[]=['sv-SE','nb-NO','da-DK','en-GB','fi-FI','lt-LT','auto']
  await h.send(0,10)
  for(const [i,lang] of languages.entries()){
    await h.stream.select(lang)
    await h.stream.select(lang)
    await h.send(i*20+10,i*20+30)
  }
  await h.stream.finish()
  assert.deepEqual(h.probes.map(p=>p.lang),languages)
  assert.deepEqual(h.decoded,Array.from({length:150},(_,i)=>i))
  assert.deepEqual(h.opened,[0,30,50,70,90,110,130].map(n=>n/25))
  assert.equal(h.finished(),languages.length)

  const p=harness()
  await p.send(0,14)
  await p.stream.select('lt-LT')
  await p.stream.finish()
  assert.deepEqual(p.probes.map(p=>p.lang),['auto'])
  assert.deepEqual(p.decoded,Array.from({length:14},(_,i)=>i))
})
test('a language override between bounded draft windows supersedes a queued continuation',async()=>{
  const h=harness(undefined,false,'en-US',()=> 'en-GB')
  await h.stream.boot()
  h.events.set(3,[draft])
  await h.send(0,450)
  assert.equal(h.finished(),1)
  await h.stream.select('fi-FI')
  await h.send(450,480)
  await h.stream.finish()
  assert.deepEqual(h.opened,[0,18])
  assert.deepEqual(h.probes.map(p=>p.lang),['en-US','fi-FI'])
  assert.deepEqual(h.decoded,Array.from({length:480},(_,i)=>i))
})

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

test('Uninterrupted drafts close on the sample clock, preserving every frame and the identified language', async () => {
  const h = harness(undefined, false, 'auto', () => 'en-GB')
  h.events.set(5, [draft])
  h.events.set(455, [draft])
  await h.send(0, 918)
  await h.stream.finish()
  assert.deepEqual(h.opened, [0, 18, 36])
  assert.deepEqual(
    h.probes.map((p) => p.lang),
    ['auto', 'en-GB', 'en-GB'],
  )
  assert.deepEqual(
    h.decoded,
    Array.from({ length: 918 }, (_, i) => i),
  )
  assert.equal(h.finished(), 3)
})

test('An ambiguous bilingual choice can be corrected after a draft cut without losing a packet', async () => {
  for (const manual of [true, false]) {
    const b = new BilingualGate()
    b.choose(en, rate * 4, false)
    const h = harness(undefined, true, manual ? 'da-DK' : 'auto', () => (manual ? 'da-DK' : 'en-GB'), b)
    await h.stream.boot()
    h.events.set(5, [draft])
    await h.send(0, 540)
    await h.stream.finish()
    assert.deepEqual(
      h.probes.map((p) => p.lang),
      manual ? ['da-DK', 'da-DK'] : ['auto', 'auto'],
    )
    assert.deepEqual(
      h.decoded,
      Array.from({ length: 540 }, (_, i) => i),
    )
    assert.deepEqual(h.opened, [0, 18])
  }
})

test('A natural dip can end a long draft and an explicit language choice overrides a continuation', async () => {
  const h = harness(undefined, true, 'auto', () => 'en-GB')
  h.events.set(2, [draft])
  await h.send(0, 302)
  assert.equal(h.finished(), 0)
  await h.stream.feed(new Float32Array(640), false)
  assert.equal(h.finished(), 0)
  await h.stream.feed(new Float32Array(640), false)
  assert.equal(h.finished(), 1)
  await h.stream.lock('da-DK')
  await h.send(304, 360)
  await h.stream.finish()
  assert.deepEqual(
    h.probes.map((p) => p.lang),
    ['auto', 'da-DK'],
  )
  assert.deepEqual(h.opened, [0, 304 / 25])
  assert.equal(h.decoded.length, 360)
})

test('Draft protection follows load and can resume through short dips or re-arm bilingual ID', async () => {
  for (const quiet of [1, 14]) {
    let overloaded = false
    const h = harness(undefined, true, 'auto', () => (overloaded ? 'en-GB' : undefined))
    h.events.set(3, [draft])
    await h.send(0, 480)
    assert.equal(h.finished(), 0)
    overloaded = true
    await h.send(480, 481)
    assert.equal(h.finished(), 1)
    for (let i = 0; i < quiet; i++) await h.stream.feed(new Float32Array(640), false)
    await h.send(481, 581)
    await h.stream.finish()
    assert.deepEqual(
      h.probes.map((p) => p.lang),
      ['auto', quiet === 1 ? 'en-GB' : 'auto'],
    )
    assert.deepEqual(h.opened, [0, 481 / 25])
    assert.equal(h.decoded.length, 581 + quiet)
    assert.equal(h.decoded[481 + quiet], 481)
  }
})

test('A long near-silent handover rechecks both languages even when the previous speaker leaves a draft open', async () => {
  for (const [gap, expected] of [
    [6, 1],
    [20, 2],
  ] as const) {
    const h = harness()
    h.events.set(3, [draft])
    h.events.set(69, [{ type: 'eou', at: 2.76, p: 0.1 }])
    await h.send(1, 70)
    for (let i = 0; i < gap; i++) await h.stream.feed(new Float32Array(640).fill(1 / 32768), true)
    await h.send(71, 142)
    await h.stream.finish()
    assert.equal(h.decoded.length, 69 + 71 + gap)
    assert.equal(h.probes.length, expected)
    assert(h.probes.every((p) => p.lang === 'auto'))
    assert.equal(h.opened[0], 0)
    if (expected === 2) assert(h.opened[1] > 69 / 25 && h.opened[1] <= (69 + gap) / 25)
  }
})
test('Long silence alone cannot revoke a manual language lock or split ordinary single-language capture', async () => {
  for (const [pair, choice] of [
    [true, 'en-GB'],
    [false, 'auto'],
  ] as const) {
    const h = harness(undefined, pair, choice)
    await h.stream.boot()
    h.events.set(3, [draft])
    await h.send(1, 80)
    for (let i = 0; i < 35; i++) await h.stream.feed(new Float32Array(640), false)
    await h.send(80, 158)
    await h.stream.finish()
    assert.equal(h.decoded.length, 79 + 35 + 78)
    assert.equal(h.probes.length, 1)
    assert.equal(h.probes[0].lang, choice)
  }
})

test('Stable commits and ordinary pauses never force an extra decoder session', async () => {
  const h = harness(undefined, false, 'en-GB', () => 'en-GB')
  h.events.set(10, [draft])
  h.events.set(55, [commit, clear])
  await h.stream.boot()
  await h.send(0, 900)
  assert.equal(h.finished(), 0)
  await h.stream.finish()
  assert.deepEqual(h.opened, [0])
  assert.equal(h.finished(), 1)
})
