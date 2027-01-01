import { Recognizer, type Runtime } from '../../shared/asr.ts'
import type { Vocabulary } from '../../shared/corrections.ts'
import { inflate, type Locale, register, type Extension, languages } from '../../shared/languages.ts'
import { runtime } from './runtime.ts'

export type Request =
  | { type: 'init'; wasm: ArrayBuffer; mt?: ArrayBuffer; vad: ArrayBuffer; extensions: Extension[] }
  | { type: 'prepare'; lang: Locale; pack: ArrayBuffer; para?: ArrayBuffer }
  | { type: 'detect'; lid?: ArrayBuffer; sample: Float32Array; preference: Locale; candidates?: Locale[] }
  | {
      type: 'start'
      pack?: ArrayBuffer
      para?: ArrayBuffer
      lang: Locale
      mode: 'file' | 'live'
      origin?: number
      hints: Vocabulary
    }
  | { type: 'chunk'; pcm: Float32Array; origin?: number }
  | { type: 'finish' }

let engine: Recognizer
let nextSample: number | undefined
let detector: Recognizer
let host: Runtime
let vad: Uint8Array
let lid: Uint8Array | undefined
let para: Uint8Array | undefined
const engines = new Map<string, Recognizer>()
async function model(message: Extract<Request, {type:'start'|'prepare'}>) {
  const key = languages[message.lang].pack
  if (message.para) para = await inflate(message.para)
  let next = engines.get(key)
  if (!next) {
    if (!message.pack || !para) throw new Error('Missing language model')
    next = new Recognizer(host)
    next.load(await inflate(message.pack), vad, para)
    engines.set(key, next)
  }
  return next
}
async function handle(message: Request) {
  switch (message.type) {
    case 'init':
      for (const pack of message.extensions) register(pack)
      host = await runtime(message.wasm, message.mt)
      detector = new Recognizer(host)
      vad = await inflate(message.vad)
      return host.threads
    case 'prepare':
      await model(message)
      return
    case 'detect':
      if (message.lid) lid = await inflate(message.lid)
      if (!lid) throw new Error('Missing language identifier')
      return detector.detect(message.sample, lid, vad, message.preference, message.candidates)
    case 'start': {
      // Reuse a single WASM runtime and its thread pool across Danish/English
      // turns. A monolingual recording never loads a second language model.
      engine = await model(message)
      nextSample=message.origin
      // Single-thread live decoding can exceed real time on continuous
      // speech. tinyasr's economy mode still uses beam 4 at utterance end.
      engine.start(message.lang, message.mode, message.hints, host.threads === 1)
      return
    }
    case 'chunk':
      if (message.origin!==nextSample) throw new Error('Discontinuous decoder input')
      if (nextSample!==undefined) nextSample+=message.pcm.length
      return engine.push(message.pcm)
    case 'finish':
      return engine.finish()
  }
}
self.onmessage = async ({ data: { id, message } }: MessageEvent<{ id: number; message: Request }>) => {
  try {
    postMessage({ id, result: await handle(message) })
  } catch (error) {
    postMessage({ id, error: String(error) })
  }
}
