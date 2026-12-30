import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { packageBytes } from '../shared/packages.ts'
import { cpus, totalmem } from 'node:os'
import assert from 'node:assert/strict'
import {
  type Asset,
  type Locale,
  languages,
  files,
  packAsset,
  inflate,
  verify,
  revision,
  packLanguages,
} from '../shared/languages.ts'
import { Recognizer, single, joinWords, type Word, type Event } from '../shared/asr.ts'
import { waveSource, combine } from '../shared/audio.ts'
import { fileSpeech, fileWindows } from '../shared/recognition.ts'
import samples from './speech/references.json' with { type: 'json' }

async function asset(a: Asset) {
  return verify(a, Uint8Array.from(await packageBytes(a)).buffer)
}
const engine = new Recognizer(single(await asset(files['tinyasr.wasm'])))
const [lid, vad, para] = await Promise.all(
  [files['tinylid.bin.gz'], files['silero_vad.onnx.gz'], files['tinypar.tpar.gz']].map(async (a) =>
    inflate(await asset(a)),
  ),
)
import { score } from './score.ts'
const results = []
let stream: { events: string[]; finalEvents: string[]; actual: string; ms: number } | undefined
let paragraph: { passes: number; words: number; seconds: number; ms: number; final: string[] } | undefined
let previous = ''
for (const sample of samples) {
  const lang = sample.lang as Locale
  const pack = languages[lang].pack
  const src = await waveSource(new Blob([await readFile('tests/speech/' + sample.path)]))
  assert(src)
  const chunks = []
  for await (const c of fileWindows(src)) chunks.push(c)
  const audio = combine(chunks)
  const detected = engine.detect(fileSpeech(audio), lid, vad, 'en-GB')
  const load = performance.now()
  if (previous !== pack) {
    const codes = engine.load(await inflate(await asset(packAsset(pack))), vad, para)
    for (const l of packLanguages(pack)) assert(codes.includes(languages[l].code), JSON.stringify(codes))
    console.log(pack, codes)
  }
  const loadMs = previous !== pack ? Math.round(performance.now() - load) : 0
  previous = pack
  const start = performance.now()
  engine.start(lang, 'file')
  let words: Word[] = []
  function processEvents(events: Event[]) {
    for (const event of events) {
      if (event.type === 'commit') words.push(...event.words)
      if (event.type === 'replace') words = event.words
    }
  }
  for (const c of chunks) processEvents(engine.push(fileSpeech(c)))
  processEvents(engine.finish())
  const recognitionMs = Math.round(performance.now() - start)
  assert(words.some((w) => w.start >= 0 && w.end > w.start))
  const actual = joinWords(words)
  const result = {
    ...sample,
    actual,
    ...score(sample.expected, actual, lang),
    detected,
    seconds: src.duration,
    loadMs,
    recognitionMs,
    wasmMiB: engine.bytes / 1048576,
  }
  console.log(sample.path, actual, result.errors + '/' + result.words, detected)
  results.push(result)
  if (sample.path === 'en-US.wav') {
    const liveStart = performance.now()
    engine.start('en-GB', 'live', 'dinosaurs\nfeathers')
    words = []
    const events = new Set<string>()
    for (let i = 0; i < audio.length; i += 1600) {
      const ev = engine.push(audio.subarray(i, i + 1600))
      ev.forEach((e) => events.add(e.type))
      processEvents(ev)
    }
    const last = engine.finish()
    last.forEach((e) => events.add(e.type))
    processEvents(last)
    stream = {
      events: [...events],
      finalEvents: last.map((e) => e.type),
      actual: joinWords(words),
      ms: Math.round(performance.now() - liveStart),
    }
    console.log('Streaming', events, joinWords(words))
    assert(events.has('partial') && events.has('commit') && words.length >= 5)
    // tinypar emits a full-context replacement only on a multi-sentence session.
    const before = performance.now()
    engine.start('en-GB', 'live')
    words = []
    const passes = 5
    for (let i = 0; i < passes; i++) {
      for (let j = 0; j < audio.length; j += 2560) processEvents(engine.push(audio.subarray(j, j + 2560)))
      processEvents(engine.push(new Float32Array(16000)))
    }
    const end = engine.finish()
    processEvents(end)
    paragraph = {
      passes,
      words: words.length,
      seconds: passes * (src.duration + 1),
      ms: Math.round(performance.now() - before),
      final: end.map((e) => e.type),
    }
    console.log('Full-context paragraph pass', paragraph)
    assert(end.some((e) => e.type === 'replace') && words.length > passes * 8)
  }
}
engine.dispose()
await mkdir('artifacts', { recursive: true })
await writeFile(
  'artifacts/speech.json',
  JSON.stringify(
    { revision, node: process.version, cpu: cpus()[0].model, memory: totalmem(), stream, paragraph, results },
    null,
    2,
  ) + '\n',
)
assert(
  results.every((r) => r.errors / r.words < 0.7),
  'Severe transcript mismatch',
)
const primary = (locale: string) => locale.replace(/^(nb|nn)-/, 'no-').split('-')[0]
assert(results.every((r) => r.detected && primary(r.detected.language) === primary(r.lang)))
