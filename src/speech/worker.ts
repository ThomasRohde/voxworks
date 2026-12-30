import { Recognizer, type Runtime } from '../../shared/asr.ts'
import type { Vocabulary } from '../../shared/corrections.ts'
import { inflate, type Locale, register, type Extension, languages } from '../../shared/languages.ts'
import { runtime } from './runtime.ts'

export type Request =
  | { type: 'init'; wasm: ArrayBuffer; mt?: ArrayBuffer; vad: ArrayBuffer; extensions: Extension[] }
  | { type: 'detect'; lid?: ArrayBuffer; sample: Float32Array; preference: Locale; candidates?: Locale[] }
  | {
      type: 'start'
      pack?: ArrayBuffer
      para?: ArrayBuffer
      lang: Locale
      mode: 'file' | 'live'
      hints: Vocabulary
    }
  | { type: 'chunk'; pcm: Float32Array }
  | { type: 'finish' }

let engine: Recognizer
let detector: Recognizer
let host: Runtime
let vad: Uint8Array
let lid: Uint8Array | undefined
let para: Uint8Array | undefined
const engines = new Map<string, Recognizer>()
async function handle(message: Request) {
  switch (message.type) {
    case 'init':
      for (const pack of message.extensions) register(pack)
      host = await runtime(message.wasm, message.mt)
      detector = new Recognizer(host)
      vad = await inflate(message.vad)
      return host.threads
    case 'detect':
      if (message.lid) lid = await inflate(message.lid)
      if (!lid) throw new Error('Missing language identifier')
      return detector.detect(message.sample, lid, vad, message.preference, message.candidates)
    case 'start': {
      // Reuse a single WASM runtime and its thread pool across Danish/English
      // turns. A monolingual recording never loads a second language model.
      const key = languages[message.lang].pack
      if (message.para) para = await inflate(message.para)
      let next = engines.get(key)
      if (!next) {
        if (!message.pack || !para) throw new Error('Missing language model')
        next = new Recognizer(host)
        next.load(await inflate(message.pack), vad, para)
        engines.set(key, next)
      }
      engine = next
      engine.start(message.lang, message.mode, message.hints)
      return
    }
    case 'chunk':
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
