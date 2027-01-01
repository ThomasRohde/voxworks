// Bindings to tinyasr v10. Adapted from dkaraush/tinyasr web/index.html (Apache-2.0).
// The caller owns one engine per job. Never retain a JS view across WASM calls that can grow memory.
import { languages, builtInLocales, type Locale, identifyLocale } from './languages.ts'
import type { Vocabulary } from './corrections.ts'

export type Word = { text: string; start: number; end: number; join?: boolean }
export type Event =
  | { type: 'partial'; open: Word[]; tail: Word[] }
  | { type: 'commit' | 'replace'; words: Word[] }
  | { type: 'eou'; at: number; p: number }
export type Detected = {
  language: Locale
  probability: number
  second?: { language: Locale; probability: number; voiced: number }
}
export function joinWords(words: Word[]) {
  return words.map((w, i) => (i && !w.join && !words[i - 1].text.endsWith('\n') ? ' ' : '') + w.text).join('')
}
export type Abi = Record<string, (...args: number[]) => number>
export interface Runtime {
  x: Abi
  memory: WebAssembly.Memory
  threads: number
}
export function single(binary: ArrayBuffer): Runtime {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(binary), {
    env: { now: () => performance.now() / 1000 },
  })
  return { x: instance.exports as Abi, memory: instance.exports.memory as WebAssembly.Memory, threads: 1 }
}
export class Recognizer {
  private x: Abi
  private memory: WebAssembly.Memory
  readonly threads: number
  private model = 0
  private identifier?: { handle: number; lid: Uint8Array; vad: Uint8Array }
  private stream = 0
  private file = 0
  constructor(runtime: Runtime) {
    this.x = runtime.x
    this.memory = runtime.memory
    this.threads = runtime.threads
    if (this.x.tinyasr_version() !== 10) throw new Error('Incompatible tinyasr runtime')
  }
  get bytes() {
    return this.memory.buffer.byteLength
  }
  private read(p: number) {
    if (!p) return ''
    const view = new Uint8Array(this.memory.buffer)
    let end = p
    while (view[end]) end++
    return new TextDecoder().decode(view.slice(p, end))
  }
  private alloc<T>(input: Uint8Array | Float32Array | string | number, run: (p: number, n: number) => T): T {
    const value = typeof input === 'string' ? new TextEncoder().encode(input + '\0') : input
    const size = typeof value === 'number' ? value : value.byteLength
    const p = this.x.tinyasr_alloc(size)
    try {
      const view = new Uint8Array(this.memory.buffer, p, size)
      if (typeof value === 'number') view.fill(0)
      else view.set(new Uint8Array(value.buffer, value.byteOffset, size))
      return run(p, size)
    } finally {
      this.x.tinyasr_dealloc(p, size)
    }
  }
  private checked(f: (p: number, n: number) => number) {
    return this.alloc(512, (p, n) => {
      const result = f(p, n)
      if (!result) throw new Error(this.read(p) || 'Invalid model or language')
      return result
    })
  }
  // Detection is read-only in the v10 C ABI. Reuse its weights and Silero
  // across probes and pauses in a job. Audio never becomes part of this key.
  private identifyWith(lid: Uint8Array, vad: Uint8Array) {
    if (this.identifier?.lid === lid && this.identifier.vad === vad) return this.identifier.handle
    const x = this.x
    if (this.identifier) {
      x.tinylid_free(this.identifier.handle)
      this.identifier = undefined
    }
    const h = this.alloc(lid, (p, n) => x.tinylid_load(p, n))
    if (!h) throw new Error('Invalid identification model')
    try {
      if (this.alloc(vad, (p, n) => x.tinylid_set_vad(h, p, n)) !== 0)
        throw new Error('Invalid voice detector')
      if (this.threads > 1) x.tinylid_set_parallel_for(h, x.tinyasr_web_parallel_for(), 0, this.threads)
      this.identifier = { handle: h, lid, vad }
      return h
    } catch (error) {
      x.tinylid_free(h)
      throw error
    }
  }
  detect(
    audio: Float32Array,
    lid: Uint8Array,
    vad: Uint8Array,
    preference: Locale,
    candidates: Locale[] = builtInLocales,
  ): Detected | null {
    const x = this.x
    const h = this.identifyWith(lid, vad)
    const choices = [...new Set(candidates.map((l) => languages[l].code))].join(',')
    return this.alloc(audio, (p) =>
      this.alloc(choices, (langs) =>
        this.alloc(36, (out) => {
          const ok = x.tinylid_detect(h, p, audio.length, langs, out, 32, out + 32)
          const language = ok === 1 ? identifyLocale(this.read(out), preference) : undefined
          return language
            ? { language, probability: new Float32Array(this.memory.buffer, out + 32, 1)[0] }
            : null
        }),
      ),
    )
  }
  load(pack: Uint8Array, vad: Uint8Array, para: Uint8Array) {
    this.dispose()
    const x = this.x
    this.model = this.alloc(pack, (a, an) =>
      this.alloc(vad, (v, vn) => this.checked((e, n) => x.tinyasr_load(a, an, v, vn, e, n))),
    )
    this.alloc(para, (p, pn) => this.checked((e, n) => x.tinyasr_set_para(this.model, p, pn, e, n)))
    if (this.threads > 1)
      x.tinyasr_set_parallel_for(this.model, x.tinyasr_web_parallel_for(), 0, this.threads)
    return Array.from({ length: x.tinyasr_lang_count(this.model) }, (_, i) =>
      this.read(x.tinyasr_lang(this.model, i)),
    )
  }
  start(lang: Locale, mode: 'live' | 'file', hints: Vocabulary | string = '', lowCpu = false) {
    if (!this.model || this.stream || this.file) throw new Error('Invalid engine state')
    const x = this.x
    this.alloc(languages[lang].code, (l) => {
      if (mode === 'file') this.file = this.checked((e, n) => x.tinyasr_file_new(this.model, l, 4, e, n))
      else
        this.stream = this.checked((e, n) =>
          x.tinyasr_session_new(this.model, l, x.tinyasr_clock(), 4, Number(lowCpu), e, n),
        )
    })
    const { priority, personal, topics } =
      typeof hints === 'string' ? { priority: '', personal: hints, topics: '' } : hints
    // tinyasr v10 uses one score per context graph. Prioritise temporary
    // names and personal hints at normal strength. Do not mix in hundreds
    // of general terms at that strength. Use a softer bias for topics alone.
    const explicit = !!(priority || personal)
    const score = explicit ? 0 : 0.5
    if (explicit || topics)
      this.alloc(priority, (title) =>
        this.alloc(personal, (caption) =>
          this.alloc(explicit ? '' : topics, (description) => {
            if (this.stream) x.tinyasr_session_set_context(this.stream, title, description, caption, score)
            else x.tinyasr_file_set_context(this.file, title, description, caption, score)
          }),
        ),
      )
  }
  private drain(): Event[] {
    const result: Event[] = []
    for (let p; (p = this.x.tinyasr_file_next(this.file));)
      result.push({ type: 'commit', words: JSON.parse(this.read(p)) })
    return result
  }
  push(input: Float32Array): Event[] {
    const x = this.x
    return this.alloc(input, (p) => {
      if (this.stream) return JSON.parse(this.read(x.tinyasr_session_push(this.stream, p, input.length)))
      if (!this.file) throw new Error('No active transcription')
      x.tinyasr_file_push(this.file, p, input.length)
      return this.drain()
    })
  }
  finish(): Event[] {
    const x = this.x
    if (this.stream) {
      const events = JSON.parse(this.read(x.tinyasr_session_finish(this.stream)))
      x.tinyasr_session_free(this.stream)
      this.stream = 0
      return events
    }
    if (!this.file) throw new Error('No active transcription')
    x.tinyasr_file_finish(this.file)
    const result = this.drain()
    x.tinyasr_file_free(this.file)
    this.file = 0
    return result
  }
  dispose() {
    if (this.identifier) this.x.tinylid_free(this.identifier.handle)
    this.identifier = undefined
    if (this.file) this.x.tinyasr_file_free(this.file)
    if (this.stream) this.x.tinyasr_session_free(this.stream)
    if (this.model) this.x.tinyasr_free(this.model)
    this.file = this.stream = this.model = 0
  }
}
