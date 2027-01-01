import { combine, rate } from '../../shared/audio.ts'
import type { Choice, Locale } from '../../shared/languages.ts'
import type { Event } from '../../shared/asr.ts'
import type { Job } from './client.ts'

export type MeetingLanguage = 'auto' | import('../../shared/language-pair.ts').PairLanguage
export const draftLimits = { after: 12, quiet: 0.08, maximum: 18 }
export type DraftLimits = typeof draftLimits

// Protect the live decoder from re-reading a growing, never-finalized
// phrase. In long stretches such as back-to-back presenters, a punctuation
// guess can keep changing before the engine agrees on a sentence boundary.
// Cut only an unresolved draft. Prefer a short acoustic dip between words.
// No packet is removed, padded or submitted twice at this boundary.
class DraftWindow {
  private start = 0
  private quiet = 0
  private level = 0
  private silence = 0
  private heard = false
  private draftAt?: number

  begin(offset: number) {
    this.start = offset
    this.quiet = this.level = this.silence = 0
    this.heard = false
    this.draftAt = undefined
  }

  private observe(pcm: Float32Array) {
    let energy = 0
    for (const x of pcm) energy += x * x
    const rms = Math.sqrt(energy / Math.max(1, pcm.length))
    if (rms > 1 / 4096) {
      this.heard = true
      this.silence = 0
    } else if (this.heard) this.silence += pcm.length
    this.level = Math.max(rms, this.level * Math.exp(-pcm.length / (2 * rate)))
    this.quiet = rms <= Math.max(1 / 4096, this.level / 16) ? this.quiet + pcm.length : 0
  }

  // A speaker can leave a sentence unfinished and hand over to somebody
  // speaking a different language. Wait beyond both native end-of-turn
  // checks. A relative dip alone or the silence before speech cannot trigger it.
  get handover() {
    return this.silence >= 0.64 * rate
  }

  // At a decoder boundary allow a dip to become a real pause. The old
  // decoder can no longer emit an end-of-turn event after it was flushed.
  resume(pcm: Float32Array) {
    this.observe(pcm)
    return this.quiet >= rate * 0.48 ? 'pause' : this.quiet ? 'wait' : 'continue'
  }

  due(pcm: Float32Array, events: Event[], cursor: number, limits: DraftLimits) {
    this.observe(pcm)
    for (const event of events) {
      if (event.type === 'partial') {
        const first = event.open[0] ?? event.tail[0]
        this.draftAt = first ? this.start + Math.round(first.start * rate) : undefined
      } else if (event.type === 'commit' || event.type === 'replace') {
        this.draftAt = undefined
      }
    }
    if (this.draftAt === undefined) return false
    const span = cursor - this.draftAt
    return (span >= rate * limits.after && this.quiet >= rate * limits.quiet) || span >= rate * limits.maximum
  }
}

// All calls run on the capture queue. The cursor advances only when a packet
// is decoded or aged out of the ID window, never when the wall clock ticks.
export class LiveTurns {
  private waiting: Float32Array[] = []
  private buffered = 0
  private nextProbe = rate * 2.4
  private cursor = 0
  private running = false
  private draft = false
  private window = new DraftWindow()
  private continuation?: Locale
  constructor(
    private decoder: Pick<Job, 'listen' | 'feed' | 'finish'> & Partial<Pick<Job, 'pair'|'recovery'>>,
    private language: Choice,
    private bilingual: boolean,
    private begin: (seconds: number) => void,
    private boundDraft?: () => Locale | undefined,
    private limits: DraftLimits = draftLimits,
    origin = 0,
  ) { this.cursor = origin }
  async boot(retry = false) {
    const language = this.continuation ?? this.language
    if (this.running || (!this.buffered && language === 'auto')) return
    const audio = language === 'auto' ? combine(this.waiting) : undefined
    if (!(await this.decoder.listen(language, audio, retry, this.cursor/rate,this.bilingual&&this.language==='auto'))) return
    this.continuation = undefined
    this.running = true
    this.window.begin(this.cursor)
    this.begin(this.cursor / rate)
    const frames = this.waiting
    this.waiting = []
    this.buffered = 0
    for (const frame of frames) await this.feed(frame, true)
  }
  async feed(pcm: Float32Array, recentSignal: boolean) {
    if (this.continuation && this.bilingual && this.language === 'auto') {
      const after = this.window.resume(pcm)
      if (after === 'wait') {
        this.waiting.push(pcm)
        this.buffered += pcm.length
        return
      }
      if (after === 'pause') this.continuation = undefined
    }
    if (this.continuation) await this.boot()
    if (!this.running) {
      this.waiting.push(pcm)
      this.buffered += pcm.length
      while (this.buffered > rate * 10) {
        const n = this.waiting.shift()!.length
        this.buffered -= n
        this.cursor += n
      }
      const elapsed = this.cursor + this.buffered
      if (recentSignal && elapsed >= this.nextProbe) {
        this.nextProbe = elapsed + rate * 1.6
        await this.boot(true)
      }
      return
    }
    const events = await this.decoder.feed(pcm)
    this.cursor += pcm.length
    // A second acoustic reading can change the next decoder without
    // waiting for an optional review of the opening. Explicit locks win.
    const rescue=this.language==='auto'?this.decoder.recovery:undefined
    if(rescue){
      await this.closeTurn()
      this.decoder.pair?.reset()
      this.continuation=rescue
      return
    }
    const automaticPair = this.bilingual && this.language === 'auto'
    const due = (automaticPair || this.boundDraft) && this.window.due(pcm, events, this.cursor, this.limits)
    if (automaticPair && this.window.handover) {
      await this.closeTurn()
      return
    }
    const keep = due ? this.boundDraft?.() : undefined
    if (keep) {
      // Preserve the active language through this internal boundary. A
      // genuine utterance end can still re-arm bilingual identification.
      await this.closeTurn()
      // An uncertain vote must not silently set the language for the rest
      // of a long call. Re-arm on the next sample, with no duplicate input.
      if (!automaticPair || !this.decoder.pair?.needsConfirmation) this.continuation = keep
      return
    }
    if (!automaticPair) return
    // Without a clear acoustic pause a prefix alone cannot end the turn.
    let committed = false
    for (const ev of events) {
      if (ev.type === 'partial') this.draft = !!(ev.open.length || ev.tail.length)
      else if (ev.type === 'commit') committed = true
    }
    // EOU at 240 ms is only a prediction. A speaker may resume before
    // tinyasr actually freezes the last open word and clears the draft.
    if (committed && !this.draft) await this.closeTurn()
  }
  private async closeTurn(terminal=false) {
    if (this.running) await this.decoder.finish(terminal)
    this.running = this.draft = false
    this.nextProbe = this.cursor + rate * 2.4
  }
  async lock(language: MeetingLanguage) {
    if (this.bilingual) await this.choose(language)
  }
  // An explicit choice in a regular recording is scoped to this take.
  // Leave the two-language controls and their auto-pause rules isolated.
  async select(language: Choice) {
    if (!this.bilingual) await this.choose(language)
  }
  private async choose(language: Choice) {
    if (language === this.language) return
    await this.closeTurn()
    this.continuation = undefined
    this.decoder.pair?.reset()
    this.language = language
    // If the user selects a language during ID, keep the full buffered onset.
    await this.boot()
  }
  async finish(terminal=true) {
    // Replaying the buffered onset may close a short first utterance. Drain
    // any following turn too, without looping on silence or unrecognised noise.
    while (!this.running && this.buffered) {
      const before = this.cursor
      await this.boot()
      if (this.cursor === before) break
    }
    await this.closeTurn(terminal)
  }
}
