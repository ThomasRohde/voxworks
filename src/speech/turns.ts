import { combine, rate } from '../../shared/audio.ts'
import type { Choice } from '../../shared/languages.ts'
import type { Job } from './client.ts'

export type MeetingLanguage = 'auto' | 'da-DK' | 'en-GB'

// All calls run on the capture queue. The cursor advances only when a packet
// is decoded or aged out of the ID window, never when the wall clock ticks.
export class LiveTurns {
  private waiting: Float32Array[] = []
  private buffered = 0
  private nextProbe = rate * 2.4
  private cursor = 0
  private running = false
  private draft = false
  constructor(
    private decoder: Pick<Job, 'listen' | 'feed' | 'finish'>,
    private language: Choice,
    private bilingual: boolean,
    private begin: (seconds: number) => void,
  ) {}
  async boot(retry = false) {
    if (this.running || (!this.buffered && this.language === 'auto')) return
    const audio = this.language === 'auto' ? combine(this.waiting) : undefined
    if (!(await this.decoder.listen(this.language, audio, retry))) return
    this.running = true
    this.begin(this.cursor / rate)
    const frames = this.waiting
    this.waiting = []
    this.buffered = 0
    for (const frame of frames) await this.feed(frame, true)
  }
  async feed(pcm: Float32Array, recentSignal: boolean) {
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
    if (!this.bilingual || this.language !== 'auto') return
    // A long turn can also commit a prefix while the speaker is talking.
    // Only re-arm identification when a complete utterance has closed.
    let committed = false
    for (const ev of events) {
      if (ev.type === 'partial') this.draft = !!(ev.open.length || ev.tail.length)
      else if (ev.type === 'commit') committed = true
    }
    // EOU at 240 ms is only a prediction. A speaker may resume before
    // tinyasr actually freezes the last open word and clears the draft.
    if (committed && !this.draft) await this.closeTurn()
  }
  private async closeTurn() {
    if (this.running) await this.decoder.finish()
    this.running = this.draft = false
    this.nextProbe = this.cursor + rate * 2.4
  }
  async lock(language: MeetingLanguage) {
    if (!this.bilingual || language === this.language) return
    await this.closeTurn()
    this.language = language
    // If the user selects a language during ID, keep the full buffered onset.
    await this.boot()
  }
  async finish() {
    // Replaying the buffered onset may close a short first utterance. Drain
    // any following turn too, without looping on silence or unrecognised noise.
    while (!this.running && this.buffered) {
      const before = this.cursor
      await this.boot()
      if (this.cursor === before) break
    }
    await this.closeTurn()
  }
}
