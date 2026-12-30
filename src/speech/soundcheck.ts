import sampleUrl from '../samples/soundcheck.pcm.bin?url'
import { Job } from './client.ts'
import { LiveTurns } from './turns.ts'
import { SpeechGain, signalFloor } from './level.ts'
import { getPack } from '../platform/service.ts'
import { maxLevel, capture, captureFailure } from './media.ts'
import { rate } from '../../shared/audio.ts'
import { joinWords, type Event, type Word } from '../../shared/asr.ts'
import type { Locale } from '../../shared/languages.ts'

export type CheckTurn = { language: Locale; text: string; draft: string }
export type CheckState = {
  status: 'waiting' | 'recording' | 'playing' | 'processing' | 'done'
  seconds: number
  levels: number[]
  turns: CheckTurn[]
  error?: string
}
export const emptyCheck: CheckState = { status: 'waiting', seconds: 0, levels: [], turns: [] }

// Intentionally isolated from documents, speech hints, saved audio and the
// user's dictionary. The two sources feed the same live decoder as Dictate.
export class Soundcheck {
  private ctrl = new AbortController()
  private session: Job
  private turns: LiveTurns
  private gain = new SpeechGain()
  private state = emptyCheck
  private queue = Promise.resolve()
  private mic?: Awaited<ReturnType<typeof capture>>
  private samples = 0
  private lastSound = 0
  private words: Word[] = []
  private lang: Locale = 'da-DK'
  private playing?: AudioContext
  private interval?: number
  private deadline?: number
  private stopping = false
  constructor(private render: (state: CheckState) => void) {
    this.session = new Job({
      language: 'auto',
      preference: 'en-GB',
      pack: getPack,
      bilingual: true,
      hints: () => ({ priority: '', personal: '', topics: '' }),
      onLanguage: (lang) => {
        this.lang = lang
      },
      onEvents: (events) => this.events(events),
      onThreads: () => {},
    })
    this.turns = new LiveTurns(this.session, 'auto', true, () => {
      this.words = []
      this.update({ turns: [...this.state.turns, { language: this.lang, text: '', draft: '' }] })
    })
  }
  private update(patch: Partial<CheckState>) {
    if (this.ctrl.signal.aborted) return
    this.state = { ...this.state, ...patch }
    this.render(this.state)
  }
  private events(events: Event[]) {
    if (!events.length) return
    const turns = [...this.state.turns]
    const row = { ...turns.pop()! }
    for (const ev of events) {
      if (ev.type === 'partial') row.draft = joinWords([...ev.open, ...ev.tail])
      if (ev.type === 'commit' || ev.type === 'replace') {
        this.words = ev.type === 'commit' ? this.words.concat(ev.words) : ev.words
        row.text = joinWords(this.words)
        row.draft = ''
      }
    }
    this.update({ turns: [...turns, row] })
  }
  private submit = (pcm: Float32Array) => {
    if (this.ctrl.signal.aborted) return
    const peak = maxLevel(pcm)
    this.samples += pcm.length
    if (peak > signalFloor) this.lastSound = this.samples
    const recent = this.lastSound > 0 && this.samples - this.lastSound <= rate * 4
    this.update({ seconds: this.samples / rate, levels: [...this.state.levels.slice(-43), peak] })
    const frame = this.gain.process(pcm, peak)
    this.queue = this.queue
      .then(async () => {
        if (!this.ctrl.signal.aborted) await this.turns.feed(frame, recent)
      })
      .catch(() => this.fail('engineError'))
    if (this.mic && this.samples >= 45 * rate) void this.finish()
  }
  async microphone(deviceId: string, voiceFocus: boolean) {
    try {
      this.mic = await capture(
        { deviceId, voiceFocus, input: 'mic' },
        this.ctrl.signal,
        this.submit,
        (reason) => this.fail(reason),
        () => {},
      )
      this.ctrl.signal.throwIfAborted()
      this.update({ status: 'recording' })
      this.deadline = window.setTimeout(() => void this.finish(), 45000)
    } catch (error) {
      this.fail(captureFailure(error))
    }
  }
  async play() {
    try {
      // The reference is locally bundled mono PCM16 LE, two real speakers
      // with silence between them. The playback clock controls delivery.
      const context = (this.playing = new AudioContext())
      await context.resume()
      const response = await fetch(sampleUrl, { signal: this.ctrl.signal })
      if (!response.ok) throw new Error('offlineMissing')
      const data = new DataView(await response.arrayBuffer())
      this.ctrl.signal.throwIfAborted()
      if (data.byteLength !== 634880) throw new Error('audioError')
      const pcm = Float32Array.from(
        { length: data.byteLength / 2 },
        (_, i) => data.getInt16(i * 2, true) / 32768,
      )
      const buffer = context.createBuffer(1, pcm.length, rate)
      buffer.copyToChannel(pcm, 0)
      const src = context.createBufferSource()
      src.buffer = buffer
      src.connect(context.destination)
      const start = context.currentTime
      let sent = 0
      const step = rate / 25
      const sendTo = (limit: number) => {
        while (sent < pcm.length && sent + step <= limit) {
          this.submit(pcm.subarray(sent, sent + step))
          sent += step
        }
      }
      this.update({ status: 'playing' })
      this.interval = window.setInterval(() => sendTo(rate * (context.currentTime - start)), 40)
      src.onended = () => {
        if (this.stopping || this.ctrl.signal.aborted) return
        sendTo(pcm.length)
        void this.finish()
      }
      src.start(start)
    } catch (e) {
      this.fail(e instanceof Error && e.message === 'offlineMissing' ? 'offlineMissing' : 'audioError')
    }
  }
  private stopPlayback() {
    window.clearInterval(this.interval)
    window.clearTimeout(this.deadline)
    if (this.playing && this.playing.state !== 'closed') void this.playing.close().catch(() => {})
    this.playing = undefined
  }
  async finish() {
    if (this.stopping || this.ctrl.signal.aborted) return
    this.stopping = true
    this.stopPlayback()
    this.update({ status: 'processing' })
    try {
      await this.mic?.stop()
      await this.queue
      this.ctrl.signal.throwIfAborted()
      await this.turns.finish()
      const spoken = this.state.turns.filter((t) => t.text)
      this.update({ status: 'done', turns: spoken, error: spoken.length ? undefined : 'noSpeech' })
    } catch {
      this.fail('engineError')
    } finally {
      this.close()
    }
  }
  private fail(error: string) {
    this.update({ status: 'done', error })
    this.close()
  }
  close() {
    if (this.ctrl.signal.aborted) return
    this.ctrl.abort()
    this.stopPlayback()
    this.session.close()
  }
}
