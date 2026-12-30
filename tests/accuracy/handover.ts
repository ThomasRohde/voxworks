// An alternating, unlabelled live stream. The scorer sees the reference
// languages and boundaries; the detector receives only successive PCM frames.
import assert from 'node:assert/strict'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import {
  files,
  inflate,
  languages,
  packAsset,
  revision,
  type Asset,
  type Locale,
} from '../../shared/languages.ts'
import { packageBytes } from '../../shared/packages.ts'
import { single, Recognizer, joinWords, type Word, type Event } from '../../shared/asr.ts'
import { combine, rate, waveSource } from '../../shared/audio.ts'
import { LanguageGate } from '../../shared/recognition.ts'
import { LiveTurns } from '../../src/speech/turns.ts'
import { signalFloor, SpeechGain } from '../../src/speech/level.ts'
import { score } from '../../shared/score.ts'

const gap = Number(process.argv[2] ?? 3.2)
const count = Number(process.argv[3] ?? 8)
assert(gap >= 0 && gap <= 6 && Number.isInteger(count) && count >= 1 && count <= 48)
const asset = async (a: Asset) => inflate(Uint8Array.from(await packageBytes(a)).buffer)
const host = single(Uint8Array.from(await packageBytes(files['tinyasr.wasm'])).buffer)
const vad = await asset(files['silero_vad.onnx.gz'])
const lid = await asset(files['tinylid.bin.gz'])
const para = await asset(files['tinypar.tpar.gz'])
const pool = new Map<Locale, Recognizer>()
const locales = ['da-DK', 'en-GB'] as const
const refs: { id: string; lang: Locale; start: number; end: number; expected: string }[] = []
const packets: Float32Array[] = []
let size = 0
for (let i = 0; i < count; i++)
  for (const lang of locales) {
    const root = join('.scratch', 'accuracy', lang === 'en-GB' ? 'en-US' : lang, 'confirm')
    const item = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'))[i]
    const body = await readFile(join(root, item.source))
    assert.equal(createHash('sha256').update(body).digest('hex'), item.sha256)
    const src = await waveSource(new Blob([body]))
    assert(src)
    const start = size / rate
    for await (const chunk of src.chunks()) {
      packets.push(chunk)
      size += chunk.length
    }
    refs.push({ id: item.id, lang, start, end: size / rate, expected: item.expected })
    const quiet = new Float32Array(Math.round(gap * rate))
    packets.push(quiet)
    size += quiet.length
  }
const pcm = combine(packets)
const gain = new SpeechGain()
let current: Locale = 'da-DK'
const detector = new Recognizer(host)
let engine: Recognizer
let gate = new LanguageGate()
let words: Word[] = []
let offset = 0
const spans: { lang: Locale; word: Word; mid: number }[] = []
function apply(events: Event[]) {
  for (const event of events) {
    if (event.type === 'commit') words.push(...event.words)
    if (event.type === 'replace') words = event.words
  }
  return events
}
const turns = new LiveTurns(
  {
    async listen(_, sample, retry) {
      assert(sample)
      const result = detector.detect(sample, lid, vad, 'en-GB', [...locales])
      if (retry && !gate.accept(result)) return false
      if (!result) return false
      current = result.language
      if (!pool.has(current)) {
        const next = new Recognizer(host)
        next.load(await asset(packAsset(languages[current].pack)), vad, para)
        pool.set(current, next)
      }
      engine = pool.get(current)!
      engine.start(current, 'live')
      gate = new LanguageGate()
      words = []
      return true
    },
    async feed(pcm) {
      return apply(engine.push(pcm))
    },
    async finish() {
      apply(engine.finish())
      for (const word of words) spans.push({ word, mid: offset + (word.start + word.end) / 2, lang: current })
      console.log(Math.round(offset), current, words.length, 'words')
    },
  },
  'auto',
  true,
  (t) => {
    offset = t
  },
)
let lastSound = 0
for (let n = 0; n < pcm.length; n += 640) {
  const frame = pcm.subarray(n, n + 640)
  const peak = Math.max(...frame.map(Math.abs))
  if (peak > signalFloor) lastSound = n + frame.length
  await turns.feed(gain.process(frame, peak), lastSound > 0 && n + frame.length - lastSound <= 4 * rate)
}
await turns.finish()
detector.dispose()
for (const x of pool.values()) x.dispose()
const rows = refs.map(({ id, start, end, expected, lang }, i) => {
  const left = i ? start - gap / 2 : 0
  const right = i < refs.length - 1 ? end + gap / 2 : Infinity
  const heard = spans.filter((x) => x.mid >= left && x.mid < right)
  const matched = heard.filter((x) => x.lang === lang).length
  return {
    id,
    start,
    end,
    lang,
    matched,
    recognized: heard.length,
    correctLanguage: matched > heard.length / 2,
    ...score(expected, joinWords(heard.map((x) => x.word)), lang),
  }
})
const summary = {
  gap,
  count: rows.length,
  seconds: size / rate,
  correctLanguage: rows.filter((r) => r.correctLanguage).length,
  ...score(refs.map((r) => r.expected).join(' '), joinWords(spans.map((x) => x.word)), 'da-DK'),
}
console.log(summary)
await mkdir('artifacts/accuracy', { recursive: true })
await writeFile(
  'artifacts/accuracy/handover-' + gap + (count === 8 ? '' : '-' + count) + '.json',
  JSON.stringify({ revision, summary, rows }, null, 2) + '\n',
)
