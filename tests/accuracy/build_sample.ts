// Optional maintainer operation. Build the short offline soundcheck from the
// two credited CC BY 4.0 development recordings. Never used by the app build.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { combine, waveSource, rate } from '../../shared/audio.ts'

async function clip(file: string, hash: string) {
  const audio = await readFile('.scratch/accuracy/' + file)
  assert.equal(createHash('sha256').update(audio).digest('hex'), hash)
  const src = await waveSource(new Blob([audio]))
  assert(src)
  const chunks = []
  for await (const chunk of src.chunks()) chunks.push(chunk)
  const samples = combine(chunks)
  const peak = samples.reduce((n, x) => Math.max(n, Math.abs(x)), 0)
  return samples.map((v) => (0.45 * v) / peak)
}
const danish = await clip(
  'da-DK/dev/10598537490073721096.wav',
  'ac61ec0ae49bbd9feb824f81cb71eca6f2eba1cbdae67ac9c9d3467edb9a920c',
)
const english = await clip(
  'en-US/dev/10885549230041454053.wav',
  'cce5614bd73b7f31748e06f23577542266b137b505fdb5cd4c51aac98045c60a',
)
const pcm = combine([danish, new Float32Array(3.2 * rate), english, new Float32Array(0.8 * rate)])
const bytes = Buffer.alloc(pcm.length * 2)
pcm.forEach((v, i) => bytes.writeInt16LE(Math.round(v * 32768), 2 * i))
await mkdir('src/samples', { recursive: true })
await writeFile('src/samples/soundcheck.pcm.bin', bytes)
console.log(bytes.length, pcm.length / rate, createHash('sha256').update(bytes).digest('hex'))
