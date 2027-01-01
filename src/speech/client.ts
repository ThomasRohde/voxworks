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
import type { Detected, Event, Word } from '../../shared/asr.ts'
import type { Vocabulary } from '../../shared/corrections.ts'
import {
  fileSpeech,
  fileWindows,
  identifyFile,
  LanguageGate,
  BilingualGate,
} from '../../shared/recognition.ts'
import type { Request } from './worker.ts'
import { rate, type AudioSource } from '../../shared/audio.ts'

import type { Quality } from '../../shared/quality/window.ts'
import { Auditor, type Finding, type QualityStats } from '../../shared/quality/check.ts'

export interface SpeechOptions {
  language: Choice
  preference: Locale
  pack: (pack: Pack, signal: AbortSignal) => Promise<ArrayBuffer>
  hints: (locale: Locale) => Vocabulary
  bilingual?: boolean
  followPair?:boolean
  reviewWorker?: boolean
  quality?: Quality
  offset?: number
  waiting?: () => number
  onReview?: (event:Finding)=>void
  onQuality?: (stats:QualityStats)=>void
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
  readonly auditor?: Auditor
  get recovery() { return this.auditor?.switchTo }
  constructor(private options: SpeechOptions) {
    if(options.quality&&options.quality!=='live'&&!options.reviewWorker) {
      this.auditor=new Auditor(options.quality,{
        detect:(samples)=>this.detect(samples,true),
        recognize:(language,pcm,signal)=>this.retry(language,pcm,signal),
        waiting:options.waiting??(()=>0),
        report:(event)=>{if(!this.signal.aborted)this.options.onReview?.(event)}
      })
    }
    this.worker.onmessage = ({ data: { id, result, error } }) => {
      const response = this.pending.get(id)
      this.pending.delete(id)
      if (error) response?.reject(new Error(error))
      else response?.resolve(result)
    }
    this.worker.onerror = () => this.close(new Error('engineError'))
  }
  private async retry(language:Locale,pcm:Float32Array,signal:AbortSignal){
    signal.throwIfAborted()
    let words:Word[]=[]
    // A separate single-thread worker makes cancellation immediate. A retry
    // can never take the place of the active microphone recognizer.
    const extra=new Job({...this.options,
      reviewWorker:true,quality:'live',language,bilingual:false,
      onEvents:events=>{
        for(const e of events) {
          if(e.type==='commit')words.push(...e.words)
          if(e.type==='replace')words=e.words
        }
      },onThreads:()=>{},onLanguage:()=>{}
    })
    const cancel=()=>extra.close()
    signal.addEventListener('abort',cancel,{once:true})
    try{
      await extra.initialize()
      await extra.activate('file',language)
      await extra.feed(pcm)
      await extra.finish()
      return words
    }finally{
      signal.removeEventListener('abort',cancel)
      extra.close()
    }
  }
  private call<T>(message: Request,review=false): Promise<T> {
    this.signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const id = ++this.counter
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject })
      const transfer = Object.values(message).filter((v) => v instanceof ArrayBuffer)
      this.worker.postMessage({ id, message, review:review||this.options.reviewWorker }, transfer)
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
  private prepared?: { key: Pack; bytes: ArrayBuffer }
  // An explicit mid-take change must leave the active decoder intact
  // if the selected asset has been evicted since the inventory check.
  async prepareChoice(language: Choice) {
    this.prepared = undefined
    if (language === 'auto') return
    const key = languages[language].pack
    if (this.loaded.has(key)) return
    const bytes = await this.options.pack(key, this.signal)
    this.signal.throwIfAborted()
    this.prepared = { key, bytes }
  }
  private gate = new LanguageGate()
  readonly pair = new BilingualGate()
  private async initialize() {
    if (this.initialized) return
    const [wasm, mt, vad] = await Promise.all([
      this.engineAsset(files['tinyasr.wasm']),
      self.crossOriginIsolated && !this.options.reviewWorker
        ? this.engineAsset(files['tinyasr-mt.wasm']).catch(() => undefined)
        : undefined,
      this.engineAsset(files['silero_vad.onnx.gz']),
    ])
    this.options.onThreads(await this.call<number>({ type: 'init', wasm, mt, vad, extensions }))
    this.initialized = true
  }
  // A manual pair uses one decoder per pack. On a constrained device the
  // same helper warms both models in one worker and serializes handovers.
  async prepareLanguage(lang: import('../../shared/language-pair.ts').PairLanguage) {
    await this.initialize()
    const key = languages[lang].pack
    if (this.loaded.has(key)) return
    const [pack,para] = await Promise.all([
      this.options.pack(key,this.signal),
      this.loaded.size ? undefined : this.engineAsset(files['tinypar.tpar.gz']),
    ])
    await this.call({type:'prepare',lang,pack,para})
    this.loaded.add(key)
  }
  async preparePair(english: 'en-GB' | 'en-US') {
    await this.prepareLanguage('da-DK')
    await this.prepareLanguage(english)
  }
  private frameOrigin?: number
  setOrigin(sample: number) {
    this.frameOrigin=sample
  }
  private async detect(sample: Float32Array,review=false) {
    const lid = this.hasLid ? undefined : await this.engineAsset(files['tinylid.bin.gz'])
    const result = await this.call<Detected | null>({
      type: 'detect',
      lid,
      sample,
      preference: this.options.preference,
      candidates: this.options.bilingual ? ['da-DK', 'en-GB'] : undefined,
    },review)
    this.hasLid = true
    return result
  }
  private async activate(mode: 'file' | 'live', lang: Locale, probability?: number) {
    const opts = this.options
    const key = languages[lang].pack
    const prepared = this.prepared
    this.prepared = undefined
    const [para, pack] = await Promise.all([
      this.loaded.size ? undefined : this.engineAsset(files['tinypar.tpar.gz']),
      this.loaded.has(key) ? undefined : prepared?.key === key ? prepared.bytes : opts.pack(key, this.signal),
    ])
    await this.call({ type: 'start', pack, para, lang, mode, hints: opts.hints(lang), origin:this.frameOrigin })
    this.loaded.add(key)
    opts.onLanguage(lang, probability)
    this.gate = new LanguageGate()
    return true
  }
  async listen(language: Choice, sample?: Float32Array, retryWeak = false, offset=0, automaticPair=false) {
    await this.initialize()
    const followPair=!!(this.options.followPair&&this.options.bilingual&&automaticPair)
    if (language !== 'auto') {
      this.auditor?.begin(language,offset+(this.options.offset??0),undefined,false,followPair)
      return this.activate('live', language)
    }
    if (!sample?.length) return false
    const result = await this.detect(sample)
    if (retryWeak && !this.gate.accept(result)) return false
    if (!result) return false
    const chosen = this.options.bilingual ? this.pair.choose(result, sample.length, !retryWeak) : result
    if (!chosen) return false
    this.auditor?.begin(chosen.language,offset+(this.options.offset??0),chosen.probability===undefined?undefined:result,false,followPair)
    return this.activate('live', chosen.language, chosen.probability)
  }
  async feed(pcm: Float32Array) {
    const origin=this.frameOrigin
    if (origin!==undefined) this.frameOrigin=origin+pcm.length
    const events = await this.call<Event[]>({ type: 'chunk', pcm, origin })
    if (events.length) this.options.onEvents(events)
    if(this.auditor)await this.auditor.heard(pcm,events)
    return events
  }
  async finish(terminal=false) {
    const events = await this.call<Event[]>({ type: 'finish' })
    this.options.onEvents(events)
    if(this.auditor){
      await this.auditor.finish(events,terminal)
      this.options.onQuality?.({...this.auditor.stats})
    }
  }
  async transcribe(
    source: AudioSource,
    progress: (value: number, chunk: Float32Array) => void | Promise<void>,
  ) {
    await this.initialize()
    const lang = this.options.language
    if (lang === 'auto') {
      const result = await identifyFile(source, (sample) => this.detect(sample), this.signal)
      if (!result) throw new Error('noSpeech')
      this.auditor?.begin(result.language,0,result,true)
      await this.activate('file', result.language, result.probability)
    } else {
      this.auditor?.begin(lang,0,undefined,true)
      await this.activate('file', lang)
    }
    let count = 0
    for await (const pcm of fileWindows(source)) {
      count += pcm.length
      await Promise.all([
        this.feed(fileSpeech(pcm)),
        progress(Math.min(0.99, count / (rate * source.duration)), pcm),
      ])
    }
    await this.finish(true)
  }
  close(reason: Error = new DOMException('Cancelled', 'AbortError')) {
    this.auditor?.close()
    this.prepared = undefined
    this.controller.abort(reason)
    this.worker.terminate()
    for (const entry of this.pending.values()) entry.reject(reason)
    this.pending.clear()
  }
}
