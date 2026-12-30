// Maintainer-only, CPU-intensive comparison. No network access, user profile,
// microphone or reference text is passed to the engine.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Recognizer, single, joinWords, type Word, type Event, type Detected } from '../../shared/asr.ts'
import {
  files,
  revision,
  languages,
  inflate,
  packAsset,
  type Asset,
  type Locale,
} from '../../shared/languages.ts'
import { packageBytes } from '../../shared/packages.ts'
import { combine, waveSource, rate, type AudioSource } from '../../shared/audio.ts'
import { fileSpeech, fileWindows, LanguageGate } from '../../shared/recognition.ts'
import { SpeechGain } from '../../src/speech/level.ts'
import { vocabulary, correct } from '../../shared/corrections.ts'
import { dictionaryKeys } from '../../shared/vocabulary.ts'
import { selectDictionaries } from '../../shared/catalogue.ts'
import { defaults } from '../../shared/schema.ts'
import { score } from '../score.ts'
import smoke from '../speech/references.json' with { type: 'json' }

const [locale, split, variant = 'file'] = process.argv.slice(2)
assert(locale === 'da-DK' || locale === 'en-US', 'Pass da-DK or en-US')
assert(
  [
    'dev',
    'test',
    'confirm',
    'calls-dev',
    'calls-test',
    'calls-confirm',
    'voices-dev',
    'voices-test',
    'ft-test',
    'ft-confirm',
  ].includes(split),
  'Choose a split',
)
assert(['file', 'live', 'topics'].includes(variant), 'Choose file, live or topics')
const folder = join('.scratch', 'accuracy', locale, split)
const sha = (body: Uint8Array) => createHash('sha256').update(body).digest('hex')
type Sample = { id: string; source: string; expected: string; sha256: string; topic?: boolean }
const manifest = await readFile(join(folder, 'manifest.json'))
const items: Sample[] = JSON.parse(manifest.toString('utf8'))
assert.equal(new Set(items.map((x) => x.id)).size, items.length)
const calls = split.startsWith('calls')
if (!calls && !split.startsWith('voices')) {
  const hashes: Record<string, string> = {
    'da-DK/dev': 'c22c1142e90078cb0ba6dce3dbc4abb5bd492931a229ab2ff9d2a23628e5aa1f',
    'en-US/dev': 'bc1b73685766d34ef619585835fe530439cedef0904165861d150101faddc67d',
    'da-DK/test': 'ece1e4bd23ed8f655a638f85314121f0ddbdadc1aff1d4e20a1ccd0f66a3358c',
    'en-US/test': 'e84e8130c499e5dd5c671a49ea6d905fc303931ecf4cec037ae011041863b669',
    'da-DK/confirm': '5fe771c4aa9ba518926127cd1970891db799c68c05db209ae503185f9ca85a15',
    'en-US/confirm': '5ef5c14190a67b1630fb03a50e3350524a9107a41b3d89e57c0eb7e5c1951d4a',
    'da-DK/ft-test': 'fe8c1714fc1b6ebc934963c8407ebf9f9df036f75d5611162df9091bc41ed6bd',
    'da-DK/ft-confirm': '0b8dad028486813f0d9afacbe22e6fd3d2a3671661fd29ae7ffc938979ea4f9d',
  }
  assert.equal(sha(manifest), hashes[locale + '/' + split])
  assert(
    !items.some((x) =>
      smoke.some((s) => s.lang === locale && (s.source === x.source || s.expected === x.expected)),
    ),
  )
}
const previous: Record<string, string[]> = {
  test: ['dev'],
  confirm: ['dev', 'test'],
  'ft-confirm': ['ft-test'],
  'voices-test': ['voices-dev'],
  'calls-test': ['calls-dev'],
  'calls-confirm': ['calls-dev', 'calls-test'],
}
for (const prior of previous[split] ?? []) {
  const dev: Sample[] = JSON.parse(await readFile(join(folder, '..', prior, 'manifest.json'), 'utf8'))
  assert(
    !items.some((x) => dev.some((d) => d.id === x.id || d.sha256 === x.sha256 || d.expected === x.expected)),
  )
}
const asset = async (a: Asset) => inflate(Uint8Array.from(await packageBytes(a)).buffer)
const engine = new Recognizer(single(Uint8Array.from(await packageBytes(files['tinyasr.wasm'])).buffer))
const studio = selectDictionaries(defaults(), new Set(dictionaryKeys))
const vad = await asset(files['silero_vad.onnx.gz'])
const lid = await asset(files['tinylid.bin.gz'])
const para = await asset(files['tinypar.tpar.gz'])
let loaded = ''
async function load(lang: Locale) {
  const id = languages[lang].pack
  if (loaded !== id) engine.load(await asset(packAsset(id)), vad, para)
  loaded = id
}
function hear(pcm: Float32Array) {
  const gain = new SpeechGain()
  const frames = []
  for (let offset = 0; offset < pcm.length; offset += 640) {
    const chunk = pcm.subarray(offset, offset + 640)
    frames.push(gain.process(chunk, Math.max(...chunk.map(Math.abs))))
  }
  return frames
}
function choices(pcm: Float32Array) {
  const gate = new LanguageGate()
  let prev: Locale | undefined
  type Guess = { language: Locale; seconds: number }
  let before: Guess | undefined, after: Guess | undefined
  // The earlier app accepted p >= .25 or two matching guesses. Match both
  // policies on the same live frames, including a final forced probe at Stop.
  for (let end = 38400; ; end += 25600) {
    const n = Math.min(end, pcm.length)
    const u = pcm.subarray(Math.max(0, n - rate * 10), n)
    const result: Detected | null = engine.detect(u, lid, vad, 'en-GB')
    const accept = gate.accept(result)
    if (result) {
      const data = { language: result.language, seconds: n / rate }
      if (n === pcm.length || result.probability >= 0.25 || prev === result.language) before ??= data
      if (n === pcm.length || accept) after ??= data
    }
    prev = result?.language
    if ((before && after) || n === pcm.length) break
  }
  return { before, after }
}
async function decode(
  src: AudioSource,
  lang: Locale,
  modern: boolean,
  frames: Float32Array[],
  topics = false,
) {
  await load(lang)
  let words: Word[] = []
  function apply(events: Event[]) {
    for (const e of events) {
      if (e.type === 'commit') words.push(...e.words)
      else if (e.type === 'replace') words = e.words
    }
  }
  const start = performance.now()
  const ctx = { language: lang, profile: studio.settings.profile, workspace: 'transcribe' as const }
  engine.start(lang, variant === 'live' ? 'live' : 'file', topics ? vocabulary(studio.rules, ctx) : '')
  if (variant === 'live') {
    for (const frame of frames) apply(engine.push(frame))
  } else {
    for await (const packet of modern ? fileWindows(src) : src.chunks())
      apply(engine.push(modern ? fileSpeech(packet) : packet))
  }
  apply(engine.finish())
  const raw = joinWords(words)
  const corrected = topics ? correct(raw, studio.rules, ctx) : { text: raw, hits: [] }
  if (topics) assert.deepEqual(corrected.text.match(/\p{N}+/gu), raw.match(/\p{N}+/gu))
  return { actual: corrected.text, hits: corrected.hits.length, ms: Math.round(performance.now() - start) }
}
type Result = {
  id: string
  source: string
  sha256: string
  topic?: boolean
  seconds: number
  words: number
  before: number
  after: number
  hits?: number
  ms: number[]
  liveID: ReturnType<typeof choices>
}
const results: Result[] = []
const out = 'artifacts/accuracy'
await mkdir(out, { recursive: true })
const path = join(out, [locale, split, variant].join('-') + '.json')
for (const sample of items) {
  assert(/^\d+\.wav$/.test(sample.source))
  const buf = await readFile(join(folder, sample.source))
  assert.equal(sha(buf), sample.sha256)
  const src = await waveSource(new Blob([buf]))
  assert(src)
  const raw = []
  for await (const packet of src.chunks()) raw.push(packet)
  const frames = hear(combine(raw))
  const id = choices(combine(frames))
  const before = variant === 'live' ? id.before?.language : locale
  const after = variant === 'live' ? id.after?.language : locale
  const empty = { actual: '', hits: 0, ms: 0 }
  const a = before ? await decode(src, before, variant === 'topics', frames) : empty
  const b =
    before === after && variant === 'live'
      ? a
      : after
        ? await decode(src, after, true, frames, variant === 'topics')
        : empty
  const base = score(sample.expected, a.actual, locale)
  const next = score(sample.expected, b.actual, locale)
  if (split === 'voices-dev')
    console.log(sample.id, base.errors, next.errors, a.actual, b.actual === a.actual ? '' : '\n' + b.actual)
  results.push({
    id: sample.id,
    source: sample.source,
    sha256: sample.sha256,
    topic: sample.topic,
    seconds: src.duration,
    words: base.words,
    before: base.errors,
    after: next.errors,
    hits: variant === 'topics' ? b.hits : undefined,
    ms: [a.ms, b.ms],
    liveID: id,
  })
  if (results.length % 8 === 0 || calls)
    console.log(locale, split, variant, results.length, '/', items.length)
}
engine.dispose()
const sum = (key: 'before' | 'after' | 'words' | 'seconds') => results.reduce((n, r) => n + r[key], 0)
const stats = (key: 'before' | 'after') => ({
  errors: sum(key),
  wer: (100 * sum(key)) / sum('words'),
  correctInitialLanguage: results.filter((r) => r.liveID[key]?.language.slice(0, 2) === locale.slice(0, 2))
    .length,
  meanProbeSeconds: results.reduce((n, r) => n + (r.liveID[key]?.seconds ?? r.seconds), 0) / results.length,
})
const summary = {
  samples: results.length,
  seconds: sum('seconds'),
  words: sum('words'),
  before: stats('before'),
  after: stats('after'),
  improved: results.filter((r) => r.before > r.after).length,
  worse: results.filter((r) => r.before < r.after).length,
}
console.log(locale, split, variant, summary)
await writeFile(
  path,
  JSON.stringify({ revision, locale, split, variant, manifest: sha(manifest), summary, results }, null, 2) +
    '\n',
)
