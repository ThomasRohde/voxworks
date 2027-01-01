import { voice, speakerRoot } from './fixtures.ts'
import { readFile } from 'node:fs/promises'
import { combine, waveSource, rate, wavBlob } from '../../shared/audio.ts'
import type { Reference, Span } from './score.ts'
import { sha } from './host.ts'
export const encoded = async (data: Float32Array) =>
  Buffer.from(await wavBlob([data]).arrayBuffer()).toString('base64')
async function load(path: string) {
  const audio = await waveSource(new Blob([await readFile(path)]))
  if (!audio) throw Error('Missing fixture ' + path)
  const pcm = []
  for await (const part of audio.chunks()) pcm.push(part)
  const samples = combine(pcm)
  const gain =
    0.42 /
    Math.max(
      0.01,
      samples.reduce((n, x) => Math.max(n, Math.abs(x)), 0),
    )
  return samples.map((x) => x * gain)
}
export async function mixedSources() {
  const loop = 60
  const mic = new Float32Array(rate * loop),
    tab = new Float32Array(rate * loop)
  const talks: Span[] = []
  // Two independent remote recordings and one local synthetic voice. Speech
  // is deliberately interrupted by gaps, brief overlap, and changing topics.
  for (const [at, path, id] of [
    [0.5, '1', 'local'],
    [6.4, 'en-US', 'remote1'],
    [12.4, 'reader', 'remote2'],
    [17.8, '7', 'local'],
    [26.5, 'reader', 'remote2'],
    [34.1, '2', 'local'],
    [41, 'en-US', 'remote1'],
    [44.5, '11', 'local'],
  ] as const) {
    const local = id === 'local'
    const pcm =
      path === 'reader'
        ? (await load(speakerRoot + '/readers/en-US/1003119935936341070.wav')).slice(16000, 7 * 16000)
        : await load(local ? voice(path) : 'tests/speech/' + path + '.wav')
    ;(local ? mic : tab).set(pcm, Math.round(at * rate))
    talks.push({ speaker: id, start: at, end: at + pcm.length / rate })
  }
  return { mic, tab, loop, talks, reference: undefined }
}
export async function annotated(name: string, split = 'test') {
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name) ||
    !['test', 'dev', 'mix', 'series', 'confirm', 'long', 'dtu', 'bilingual', 'panels'].includes(split)
  )
    throw Error('Bad case')
  const root = speakerRoot + '/' + split + '/' + name
  const reference: Reference = JSON.parse(await readFile(root + '.json', 'utf8'))
  const raw = await readFile(root + '.pcm')
  if (reference.sha256 !== sha(raw)) throw Error('Fixture digest mismatch')
  const tab = Float32Array.from(
    new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2),
    (x) => x / 32768,
  )
  return { tab, mic: undefined, loop: reference.seconds, talks: reference.turns, reference }
}
