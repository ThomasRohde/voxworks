// Accelerated component isolation. The browser soaks separately include
// rendering, recording and persistence. Do not retain word strings or turns.
import { strict as assert } from 'node:assert'
import { mkdir, writeFile } from 'node:fs/promises'
import { Recognizer, single } from '../../shared/asr.ts'
import { files, packAsset, inflate, languages, type Asset } from '../../shared/languages.ts'
import { packageBytes } from '../../shared/packages.ts'
import { OnlineDiarizer } from '../../shared/speakers/stream.ts'
import { models } from './wasm.ts'
import { mixedSources } from './audio.ts'
import { dest } from './host.ts'

const minutes = Number(process.env.MINUTES ?? 30)
const test = process.argv[2] ?? 'asr'
assert(Number.isInteger(minutes) && minutes > 0 && minutes <= 240)
assert(['asr', 'speakers'].includes(test))
const fixture = await mixedSources()
const mix = fixture.tab.map((a, i) => (a + fixture.mic[i]) * 0.5)
assert.equal(mix.length, 60 * 16000)
const read = async (a: Asset) => Uint8Array.from(await packageBytes(a)).buffer
await mkdir(dest, { recursive: true })
const output = dest + '/memory-' + test + '.json'
const samples = []
const start = performance.now()
let updates = 0,
  labels = 0,
  maxBank = 0,
  asr: Recognizer | undefined,
  stream: OnlineDiarizer | undefined
const model = test === 'speakers' ? await models() : undefined
if (model) {
  stream = new OnlineDiarizer(model, 'both', (update) => {
    if (!update.final) {
      updates++
      labels += update.turns.length
      maxBank = Math.max(maxBank, stream!.profiles)
    }
  })
} else {
  asr = new Recognizer(single(await read(files['tinyasr.wasm'])))
  asr.load(
    await inflate(await read(packAsset(languages['en-GB'].pack))),
    await inflate(await read(files['silero_vad.onnx.gz'])),
    await inflate(await read(files['tinypar.tpar.gz'])),
  )
  asr.start('en-GB', 'live')
}
function point(min: number) {
  const mem = process.memoryUsage()
  const rounded = (bytes: number) => Math.round(bytes / 1048576)
  return {
    min,
    seconds: (performance.now() - start) / 1000,
    updates,
    labels,
    maxBank,
    wasmMiB: asr && rounded(asr.bytes),
    rss: rounded(mem.rss),
    heap: rounded(mem.heapUsed),
    external: rounded(mem.external),
    arrayBuffers: rounded(mem.arrayBuffers),
  }
}
const step = asr ? 640 : 3840
const result = { test, minutes, step, node: process.version }
samples.push(point(0))
for (let min = 0; min < minutes; min++) {
  for (let i = 0; i < mix.length; i += step) {
    if (asr) {
      for (const event of asr.push(mix.subarray(i, i + step)))
        if (event.type === 'commit') {
          updates++
          labels += event.words.length
        }
    } else {
      await stream!.feed(
        min * mix.length + i,
        fixture.mic.subarray(i, i + step),
        fixture.tab.subarray(i, i + step),
      )
    }
  }
  const sample = point(min + 1)
  samples.push(sample)
  console.log(
    test,
    sample.min,
    'min',
    sample.updates,
    'commits',
    sample.labels,
    'units',
    sample.wasmMiB,
    'wasm',
    sample.external,
    'ext',
    sample.rss,
    'rss',
  )
  await writeFile(output, JSON.stringify({ ...result, samples }, null, 2))
}
const before = performance.now()
const final = asr?.finish().map((e) => e.type)
await stream?.finish()
const finishMs = performance.now() - before
const last = point(minutes)
asr?.dispose()
await model?.close()
await writeFile(output, JSON.stringify({ ...result, samples, final, finishMs, last }, null, 2))
assert(updates && labels)
if (stream) assert.equal(stream.profiles, 0)
console.log(test, 'finish', Math.round(finishMs), 'ms', last)
