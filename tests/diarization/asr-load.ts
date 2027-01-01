import { earlierRoot, voice } from './fixtures.ts'
// Single-thread tinyasr live throughput. Real PCM, accelerated 40 ms sends.
// The virtual queue is the work a real source would accumulate if this were
// the only decoder on the machine. Browser tests measure the actual backlog.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { cpus } from 'node:os'
import { Recognizer, single, joinWords, type Word, type Event } from '../../shared/asr.ts'
import { rate, combine, waveSource } from '../../shared/audio.ts'
import { files, inflate, languages, packAsset, type Asset, type Locale } from '../../shared/languages.ts'
import { packageBytes } from '../../shared/packages.ts'
import { score } from '../../shared/score.ts'
import { SpeechGain } from '../../src/speech/level.ts'
import { LiveTurns, draftLimits, type DraftLimits } from '../../src/speech/turns.ts'
import { dest, percentile, sha } from './host.ts'
import { annotated, mixedSources } from './audio.ts'

const set = process.argv[2] ?? 'pressure'
const run = process.env.RUN_ID ?? set
assert(/^[a-zA-Z0-9._-]+$/.test(run))
const file = join(dest, 'asr-' + run + '.json')
const modes = (process.env.MODES ?? 'standard,economy').split(',')
const trials: Record<string, DraftLimits> = {
  long: { after: 12, quiet: 0.08, maximum: 18 },
  short: { after: 6, quiet: 0.12, maximum: 12 },
  quick: { after: 4, quiet: 0.12, maximum: 8 },
}
assert(
  modes.every(
    (m) =>
      ['standard', 'economy', 'guard', 'both'].includes(m) ||
      (set !== 'test' && Object.hasOwn(trials, m)) ||
      (set === 'quiet' && ['legacy-gain', 'standard-gain'].includes(m)),
  ),
)
const selected = new Set((process.env.TRIAL ?? '').split(',').filter(Boolean))
if (set === 'test') assert(!selected.size && !process.env.LIMIT)
let batch = 0
const read = async (a: Asset) => Uint8Array.from(await packageBytes(a)).buffer
await mkdir(dest, { recursive: true })
const engine = new Recognizer(single(await read(files['tinyasr.wasm'])))
const vad = await inflate(await read(files['silero_vad.onnx.gz']))
const para = await inflate(await read(files['tinypar.tpar.gz']))
const records: Record<string, unknown>[] = []
let loaded = ''
async function compare(id: string, lang: Locale, pcm: Float32Array, reference?: string) {
  if (selected.size && !selected.has(id)) return
  if (loaded !== lang) {
    engine.load(await inflate(await read(packAsset(languages[lang].pack))), vad, para)
    loaded = lang
  }
  const bytes = sha(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength))
  const order = batch++ % 2 ? [...modes].reverse() : modes
  for (const mode of order) {
    // Standard reproduces the older long hold. The development sweeps of
    // draft duration preceded the gain change, so preserve that setup too.
    const release = (mode === 'both' && ['quiet', 'test'].includes(set)) || mode === 'standard-gain'
    const gain = new SpeechGain(release ? undefined : Infinity)
    const frames = []
    for (let i = 0; i < pcm.length; i += 640) {
      const packet = pcm.subarray(i, i + 640)
      frames.push(
        gain.process(
          packet,
          packet.reduce((n, x) => Math.max(n, Math.abs(x)), 0),
        ),
      )
    }
    const limits = Object.hasOwn(trials, mode) ? trials[mode] : draftLimits
    const lowCpu = !['standard', 'guard', 'standard-gain'].includes(mode)
    const guard = !['standard', 'economy', 'standard-gain'].includes(mode)
    const finals: { seconds: number; ms: number; end: number }[] = []
    let sessionStart = 0
    let elapsed = 0,
      queue = 0,
      consumed = 0,
      maxStep = 0,
      firstText = 0,
      commits = 0,
      passes = 0,
      lastText = 0,
      maxPause = 0
    const lags: number[] = []
    const text: string[] = []
    let serviceStart = 0,
      arrival = 0
    let words: Word[] = []
    function apply(events: Event[]) {
      for (const event of events) {
        if (event.type === 'replace') words = event.words
        else if (event.type === 'commit') {
          commits++
          words.push(...event.words)
        }
        if (
          (event.type === 'partial' && (event.open.length || event.tail.length)) ||
          event.type === 'commit'
        ) {
          const time = arrival + (performance.now() - serviceStart) / 1000
          if (!firstText) firstText = time
          if (lastText) maxPause = Math.max(maxPause, time - lastText)
          lastText = time
        }
      }
      return events
    }
    const turns = new LiveTurns(
      {
        listen: async () => {
          engine.start(lang, 'live', '', lowCpu)
          sessionStart = consumed
          passes++
          return true
        },
        feed: async (pcm) => {
          consumed += pcm.length
          return apply(engine.push(pcm))
        },
        finish: async () => {
          const before = performance.now()
          apply(engine.finish())
          finals.push({
            seconds: (consumed - sessionStart) / rate,
            ms: performance.now() - before,
            end: consumed / rate,
          })
          text.push(joinWords(words))
          words = []
        },
      },
      lang,
      false,
      (offset) => assert.equal(offset, consumed / rate),
      () => (guard ? lang : undefined),
      limits,
    )
    const processStart = process.cpuUsage()
    const start = performance.now()
    await turns.boot()
    for (const frame of frames) {
      const t = (serviceStart = performance.now())
      arrival = (consumed + frame.length) / rate + Math.max(0, queue - frame.length / rate)
      await turns.feed(frame, true)
      const step = (performance.now() - t) / 1000
      queue = Math.max(0, queue - frame.length / rate) + step
      maxStep = Math.max(step, maxStep)
      lags.push(queue)
      if (process.env.VERBOSE && consumed % (rate * 10) === 0)
        console.log(
          id,
          mode,
          consumed / rate,
          Math.round(queue * 100) / 100,
          'lag',
          passes,
          'sessions',
          commits,
          'commits',
        )
    }
    const before = (serviceStart = performance.now())
    arrival = consumed / rate + queue
    await turns.finish()
    const finish = (performance.now() - before) / 1000
    elapsed = (performance.now() - start) / 1000
    assert.equal(consumed, pcm.length)
    const cpu = process.cpuUsage(processStart)
    const actual = text.join(' ')
    const r = {
      id,
      lang,
      mode,
      input: bytes,
      policy: { lowCpu, limits: guard ? limits : null, releaseAfterPause: release },
      middleWord: set === 'quiet' ? /dinosaurs/i.test(actual) : undefined,
      cpuSeconds: (cpu.user + cpu.system) / 1e6,
      finals,
      samples: consumed,
      seconds: consumed / rate,
      passes,
      commits,
      firstText,
      maxPause,
      words: actual.trim().split(/\s+/).filter(Boolean).length,
      wer: reference ? score(reference, actual, lang) : undefined,
      elapsed,
      rtf: (rate * elapsed) / consumed,
      p50: percentile(lags, 0.5),
      p95: percentile(lags, 0.95),
      peak: Math.max(...lags),
      maxStep,
      finish,
      stop: queue + finish,
    }
    records.push(r)
    await writeFile(
      file,
      JSON.stringify(
        {
          set,
          group: set === 'pressure' ? null : Number(process.env.GROUP ?? 8),
          node: process.version,
          cpu: cpus()[0].model,
          records,
        },
        null,
        2,
      ),
    )
    console.log(
      id,
      mode,
      r.seconds.toFixed(2),
      's',
      r.words,
      'words',
      passes,
      'sessions',
      r.rtf.toFixed(3),
      'RTF',
      r.peak.toFixed(2),
      'peak',
      r.stop.toFixed(2),
      'stop',
      r.wer,
    )
  }
}
if (set === 'quiet') {
  const load = async (path: string) => {
    const src = await waveSource(new Blob([await readFile(path)]))
    assert(src)
    const sequence = []
    for await (const part of src.chunks()) sequence.push(part)
    return combine(sequence)
  }
  const phrases = JSON.parse(await readFile('tests/accuracy/phrases.json', 'utf8'))['en-US']
  const second = JSON.parse(await readFile('tests/speech/references.json', 'utf8')).find(
    (r: { path: string }) => r.path === 'en-US.wav',
  )
  const reference = [phrases[0], second.expected, phrases[6]].join(' ')
  const first = await load(voice(1))
  const middle = await load('tests/speech/en-US.wav')
  const last = await load(voice(7))
  const silence = (s: number) => new Float32Array(Math.round(s * rate))
  for (const gap of [1.4, 0.6, 0.16]) {
    for (const lead of [1.1, 0.2, 2.1]) {
      await compare(
        'quiet-' + gap + '-' + lead,
        'en-GB',
        combine([silence(lead), first, silence(gap), middle, silence(gap), last, silence(2.1)]),
        reference,
      )
    }
  }
} else if (set === 'pressure') {
  for (const id of ['vox-cwryz', 'ami-TS3004b-Mix-Headset']) {
    await compare(id, 'en-GB', (await annotated(id, 'dev')).tab.subarray(0, 90 * rate))
  }
  const mix = await mixedSources()
  await compare(
    'mixed',
    'en-GB',
    mix.mic.map((x, i) => (x + mix.tab[i]) * 0.5),
  )
} else {
  assert(['dev', 'test'].includes(set))
  const group = Number(process.env.GROUP ?? 8)
  assert(Number.isInteger(group) && group >= 1 && group <= 16)
  for (const lang of ['da-DK', 'en-US'] as const) {
    const root = join(earlierRoot, lang, set)
    const manifest = await readFile(join(root, 'manifest.json'))
    const pins = {
      'da-DK': {
        dev: 'c22c1142e90078cb0ba6dce3dbc4abb5bd492931a229ab2ff9d2a23628e5aa1f',
        test: 'ece1e4bd23ed8f655a638f85314121f0ddbdadc1aff1d4e20a1ccd0f66a3358c',
      },
      'en-US': {
        dev: 'bc1b73685766d34ef619585835fe530439cedef0904165861d150101faddc67d',
        test: 'e84e8130c499e5dd5c671a49ea6d905fc303931ecf4cec037ae011041863b669',
      },
    }
    assert.equal(sha(manifest), pins[lang][set as 'dev' | 'test'])
    const rows = JSON.parse(manifest.toString('utf8')).slice(0, Number(process.env.LIMIT || Infinity))
    for (let i = 0; i < rows.length; i += group) {
      const selection = rows.slice(i, i + group)
      const clips: Float32Array[] = []
      for (const r of selection) {
        assert(/^\d+\.wav$/.test(r.source))
        const b = await readFile(join(root, r.source))
        assert.equal(sha(b), r.sha256)
        const src = await waveSource(new Blob([b]))
        assert(src)
        for await (const part of src.chunks()) clips.push(part)
      }
      await compare(
        lang + '-' + i,
        lang,
        combine(clips),
        selection.map((r: { expected: string }) => r.expected).join(' '),
      )
    }
  }
}
engine.dispose()
