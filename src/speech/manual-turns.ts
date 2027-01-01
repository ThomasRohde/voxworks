import type { PairLanguage } from '../../shared/language-pair.ts'
import type { Event } from '../../shared/asr.ts'
import { joinWords } from '../../shared/asr.ts'
import { rate } from '../../shared/audio.ts'
import { emptyStats, type QualityStats } from '../../shared/quality/check.ts'
import type { SpeechOptions, Job } from './client.ts'
import { LiveTurns } from './turns.ts'

type Decoder = Pick<Job, 'prepareLanguage' | 'listen' | 'feed' | 'finish' | 'close' | 'auditor' | 'setOrigin'>
type Item = { at: number; events: Event[] }
type Turn = {
  language: PairLanguage
  start: number
  until: number
  stream: LiveTurns
  lane: Lane
  output: Item[]
  done: boolean
}
type Lane = {
  job: Decoder
  queue: Promise<void>
  current?: Turn
  threads: number
  reserved: number
}
type Callbacks = {
  begin: (language: PairLanguage, seconds: number) => void
  preview: (text: string) => void
  fail: (error: unknown) => void
}

// Two primary recognizers, one per language. A slow native finish on the
// outgoing worker must not block the first packet of the incoming language.
// Session owns capture, speakers and the common sample clock. Only ordered
// events can modify a document, even when the second worker finishes first.
export class ManualTurns {
  private lanes = new Map<PairLanguage, Lane>()
  private reserve?: { language: PairLanguage; lane: Lane; ready: boolean }
  private reserveFailed = false
  private timer?: ReturnType<typeof setTimeout>
  private order: Turn[] = []
  private active?: Turn
  private closed = false
  private cursor = 0

  constructor(
    private initial: PairLanguage,
    english: 'en-GB' | 'en-US',
    private options: SpeechOptions,
    private callbacks: Callbacks,
    private create: (options: SpeechOptions) => Decoder,
    private canReserve = false,
  ) {
    try {
      for (const language of ['da-DK', english] as const) {
        const lane = this.makeLane(language)
        this.lanes.set(language, lane)
      }
    } catch (e) {
      this.close()
      throw e
    }
  }

  private makeLane(language: PairLanguage) {
    const job = this.create({
      ...this.options,
      language,
      bilingual: false,
      onThreads: (n) => {
        lane.threads = n
        this.options.onThreads(n)
      },
      onLanguage: (lang) => {
        if (lane.current === this.active && !this.closed) this.options.onLanguage(lang)
      },
      onQuality: () => this.options.onQuality?.(this.stats()),
      onEvents: (events) => {
        if (lane.current && !this.closed) this.emit(lane.current, events)
      },
    })
    const lane: Lane = { job, queue: Promise.resolve(), threads: 1, reserved: 0 }
    return lane
  }
  private *all() {
    yield* this.lanes.values()
    if (this.reserve) yield this.reserve.lane
  }
  // With enough CPU and memory an outgoing native finish can overlap a
  // very short reply. Warm one extra decoder only if actual delay warrants
  // it. Never register the spare until its pack and runtime are verified.
  private anticipate(turn: Turn) {
    if (
      !this.canReserve ||
      turn.lane.threads > 1 ||
      this.reserve ||
      this.reserveFailed ||
      this.timer ||
      turn.until - turn.start < rate
    )
      return
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (this.closed || turn.done || this.reserve) return
      try {
        const { language } = turn
        const lane = this.makeLane(language)
        const extra = { language, lane, ready: false }
        this.reserve = extra
        lane.queue = lane.job
          .prepareLanguage(language)
          .then(() => {
            if (!this.closed) extra.ready = true
          })
          .catch(() => {
            if (this.closed) return
            lane.job.close()
            this.reserve = undefined
            this.reserveFailed = true
          })
      } catch {
        this.reserveFailed = true
      }
    }, 350)
  }
  stats() {
    const total = emptyStats()
    for (const { job } of this.all()) {
      if (!job.auditor) continue
      for (const k of Object.keys(total) as (keyof QualityStats)[]) total[k] += job.auditor.stats[k]
    }
    return total
  }

  private schedule(lane: Lane, task: () => Promise<void>) {
    lane.queue = lane.queue
      .then(async () => {
        if (!this.closed) await task()
      })
      .catch((error) => {
        if (!this.closed) {
          this.close()
          this.callbacks.fail(error)
        }
      })
  }
  warm() {
    for (const [language, lane] of this.lanes) {
      this.schedule(lane, () => lane.job.prepareLanguage(language))
    }
  }

  private emit(turn: Turn, events: Event[]) {
    const item = turn.output.at(-1)
    if (!item) throw new Error('Missing language boundary')
    if (this.order[0] === turn) {
      this.options.onEvents(events)
      return
    }
    // Keep only the newest draft in each unresolved segment. Do not copy
    // audio here. A provisional caption is visible until ordered delivery.
    for (const event of events) {
      if (event.type === 'eou') continue
      if (item.events.at(-1)?.type === 'partial') item.events.pop()
      item.events.push(event)
      if (this.active === turn) {
        const words = event.type === 'partial' ? [...event.open, ...event.tail] : event.words
        if (words.length) this.callbacks.preview(joinWords(words.slice(-18)))
      }
    }
  }
  private promote() {
    while (this.order[0]?.done) {
      this.order.shift()
      const next = this.order[0]
      if (!next) break
      if (next === this.active) this.callbacks.preview('')
      for (const item of next.output) {
        this.callbacks.begin(next.language, item.at)
        if (item.events.length) this.options.onEvents(item.events)
      }
      if (next.output.length) next.output = [{ at: next.output.at(-1)!.at, events: [] }]
    }
  }
  boot(language: PairLanguage = this.initial) {
    if (this.closed || this.active?.language === language) return
    const primary = this.lanes.get(language)
    if (!primary) throw new Error('Unknown language')
    const extra = this.reserve
    const lane =
      primary.reserved && extra?.ready && extra.language === language && !extra.lane.reserved
        ? extra.lane
        : primary
    if (this.active) {
      this.anticipate(this.active)
      this.end(this.active, false)
    }
    lane.reserved++
    const start = this.cursor
    const stream = new LiveTurns(
      lane.job,
      language,
      false,
      (seconds) => {
        if (this.closed) return
        const item: Item = { at: seconds, events: [] }
        if (this.order[0] === turn) {
          turn.output = [item]
          this.callbacks.begin(language, seconds)
        } else turn.output.push(item)
      },
      () => (lane.threads === 1 || (this.options.waiting?.() ?? 0) >= 3 ? language : undefined),
      undefined,
      start,
    )
    const turn: Turn = { language, start, until: start, stream, lane, output: [], done: false }
    this.active = turn
    this.order.push(turn)
    this.callbacks.preview('')
    this.schedule(lane, async () => {
      lane.current = turn
      lane.job.setOrigin(start)
      await stream.boot()
    })
  }
  feed(pcm: Float32Array, complete: () => void) {
    if (this.closed) return
    if (!this.active) this.boot()
    const turn = this.active!
    this.cursor += pcm.length
    turn.until = this.cursor
    this.schedule(turn.lane, async () => {
      try {
        await turn.stream.feed(pcm, true)
      } finally {
        complete()
      }
    })
  }
  private end(turn: Turn, terminal: boolean) {
    this.schedule(turn.lane, async () => {
      if (!terminal) turn.lane.job.auditor?.drop()
      await turn.stream.finish(terminal)
      if (this.closed) return
      turn.done = true
      turn.lane.reserved--
      turn.lane.current = undefined
      this.promote()
    })
  }
  // A slow finalization can block ordered display despite very little PCM
  // waiting on the new worker. Bound both the pending time and turn count.
  get overloaded() {
    const first = this.order[0]
    return (
      this.order.length > 64 || !!(first && first !== this.active && this.cursor - first.until > 30 * rate)
    )
  }
  pause(paused: boolean) {
    for (const { job } of this.all()) job.auditor?.pause(paused)
  }
  overload() {
    for (const { job } of this.all()) job.auditor?.overload()
  }
  async finish() {
    clearTimeout(this.timer)
    if (this.active) this.end(this.active, true)
    await Promise.all([...this.all()].map((lane) => lane.queue))
    await Promise.all([...this.all()].map((lane) => lane.job.auditor?.drain()))
    if (!this.closed && this.order.length) throw new Error('Unsettled language boundary')
  }
  close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    for (const lane of this.all()) {
      lane.job.close()
      lane.current = undefined
    }
    this.order.length = 0
    this.active = undefined
  }
}
