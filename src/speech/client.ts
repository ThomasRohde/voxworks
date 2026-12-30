import {
  files,
  verify,
  type Asset,
  languages,
  type Locale,
  type Choice,
  type Pack,
  extensions,
} from '../../shared/languages.ts'
import type { Detected, Event } from '../../shared/asr.ts'
import type { Vocabulary } from '../../shared/corrections.ts'
import { fileSpeech, fileWindows, identifyFile, LanguageGate } from '../../shared/recognition.ts'
import type { Request } from './worker.ts'
import { rate, type AudioSource } from '../../shared/audio.ts'

export interface SpeechOptions {
  language: Choice
  preference: Locale
  pack: (pack: Pack, signal: AbortSignal) => Promise<ArrayBuffer>
  hints: (locale: Locale) => Vocabulary
  bilingual?: boolean
  onLanguage: (lang: Locale, probability?: number) => void
  onEvents: (events: Event[]) => void
  onThreads: (n: number) => void
}
export class Job {
  private worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  private counter = 0
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (reason: Error) => void }>()
  private controller = new AbortController()
  private get signal() {
    return this.controller.signal
  }
  constructor(private options: SpeechOptions) {
    this.worker.onmessage = ({ data: { id, result, error } }) => {
      const response = this.pending.get(id)
      this.pending.delete(id)
      if (error) response?.reject(new Error(error))
      else response?.resolve(result)
    }
    this.worker.onerror = () => this.close(new Error('engineError'))
  }
  private call<T>(message: Request): Promise<T> {
    this.signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const id = ++this.counter
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject })
      const transfer = Object.values(message).filter((v) => v instanceof ArrayBuffer)
      this.worker.postMessage({ id, message }, transfer)
    })
  }
  private async engineAsset(asset: Asset) {
    const response = await fetch('./' + asset.file, { signal: this.signal })
    if (!response.ok) throw new Error('offlineMissing')
    return verify(asset, await response.arrayBuffer())
  }
  private initialized = false
  private hasLid = false
  private loaded = new Set<string>()
  private gate = new LanguageGate()
  private async initialize() {
    if (this.initialized) return
    const [wasm, mt, vad] = await Promise.all([
      this.engineAsset(files['tinyasr.wasm']),
      self.crossOriginIsolated
        ? this.engineAsset(files['tinyasr-mt.wasm']).catch(() => undefined)
        : undefined,
      this.engineAsset(files['silero_vad.onnx.gz']),
    ])
    this.options.onThreads(await this.call<number>({ type: 'init', wasm, mt, vad, extensions }))
    this.initialized = true
  }
  private async detect(sample: Float32Array) {
    const lid = this.hasLid ? undefined : await this.engineAsset(files['tinylid.bin.gz'])
    const result = await this.call<Detected | null>({
      type: 'detect',
      lid,
      sample,
      preference: this.options.preference,
      candidates: this.options.bilingual ? ['da-DK', 'en-GB'] : undefined,
    })
    this.hasLid = true
    return result
  }
  private async activate(mode: 'file' | 'live', lang: Locale, probability?: number) {
    const opts = this.options
    const key = languages[lang].pack
    const [para, pack] = await Promise.all([
      this.loaded.size ? undefined : this.engineAsset(files['tinypar.tpar.gz']),
      this.loaded.has(key) ? undefined : opts.pack(key, this.signal),
    ])
    await this.call({ type: 'start', pack, para, lang, mode, hints: opts.hints(lang) })
    this.loaded.add(key)
    opts.onLanguage(lang, probability)
    this.gate = new LanguageGate()
    return true
  }
  async listen(language: Choice, sample?: Float32Array, retryWeak = false) {
    await this.initialize()
    if (language !== 'auto') return this.activate('live', language)
    if (!sample?.length) return false
    const result = await this.detect(sample)
    if (retryWeak && !this.gate.accept(result)) return false
    if (!result) return false
    return this.activate('live', result.language, result.probability)
  }
  async feed(pcm: Float32Array) {
    const events = await this.call<Event[]>({ type: 'chunk', pcm })
    if (events.length) this.options.onEvents(events)
    return events
  }
  async finish() {
    const events = await this.call<Event[]>({ type: 'finish' })
    this.options.onEvents(events)
  }
  async transcribe(source: AudioSource, progress: (value: number, chunk: Float32Array) => void) {
    await this.initialize()
    const lang = this.options.language
    if (lang === 'auto') {
      const result = await identifyFile(source, (sample) => this.detect(sample), this.signal)
      if (!result) throw new Error('noSpeech')
      await this.activate('file', result.language, result.probability)
    } else await this.activate('file', lang)
    let count = 0
    for await (const pcm of fileWindows(source)) {
      await this.feed(fileSpeech(pcm))
      count += pcm.length
      progress(Math.min(0.99, count / (rate * source.duration)), pcm)
    }
    await this.finish()
  }
  close(reason: Error = new DOMException('Cancelled', 'AbortError')) {
    this.controller.abort(reason)
    this.worker.terminate()
    for (const entry of this.pending.values()) entry.reject(reason)
    this.pending.clear()
  }
}
