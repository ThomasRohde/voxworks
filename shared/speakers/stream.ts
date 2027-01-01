import { horizon, stride, tick, ticks, type Evidence, type SpeakerModels } from './inference.ts'
import { OnlineTracker, defaults, type Calibration } from './tracker.ts'
import type { Channel, SpeakerSource, SpeakerTurn, SpeakerUpdate } from './types.ts'

const rate = tick * ticks

type Lane = { source: Channel; tracker: OnlineTracker; buffer: Float32Array }
export type Analyse = Pick<SpeakerModels, 'analyse'>

// Overlap is a property of an interval, not a claim that we separated the words.
export function markOverlap(turns: SpeakerTurn[]) {
  const sorted = turns.sort((a, b) => a.start - b.start || a.speaker.localeCompare(b.speaker))
  const result: SpeakerTurn[] = []
  for (const t of sorted) {
    const cuts = new Set([t.start, t.end])
    const others = sorted.filter(
      (o) => o.speaker !== t.speaker && Math.min(t.end, o.end) - Math.max(t.start, o.start) >= 0.06,
    )
    for (const o of others) {
      cuts.add(Math.max(t.start, o.start))
      cuts.add(Math.min(t.end, o.end))
    }
    const times = [...cuts].sort((a, b) => a - b)
    for (let i = 1; i < times.length; i++) {
      const start = times[i - 1],
        end = times[i]
      const overlap = others.some((o) => o.start < end && o.end > start)
      result.push({ ...t, start, end, ...(overlap ? { overlap: true } : {}) })
    }
  }
  return result.sort((a, b) => a.start - b.start)
}

// Inference owns only the rolling audio arrays plus a fixed-size bank per
// source. History beyond the revision boundary is ordinary document data.
export class OnlineDiarizer {
  private lanes: Lane[]
  private lookback: number
  private buffered = 0
  private through = 0
  private pending = 0
  private stable = 0
  private seen = 0
  windows = 0
  gap = 0
  constructor(
    private models: Analyse,
    source: SpeakerSource,
    private send: (update: SpeakerUpdate) => void,
    options?: Calibration,
  ) {
    this.lookback = options?.lookback ?? defaults.lookback
    const sources: Channel[] = source === 'both' ? ['mic', 'shared'] : [source]
    this.lanes = sources.map((channel) => ({
      source: channel,
      tracker: new OnlineTracker(channel, options),
      buffer: new Float32Array(tick * horizon),
    }))
  }
  get profiles() {
    return this.lanes.reduce((n, l) => n + l.tracker.size, 0)
  }
  get capacity() {
    return this.lanes.length * horizon * tick
  }
  get position() {
    return this.through
  }
  async feed(offset: number, first: Float32Array, second?: Float32Array) {
    if (offset < this.through || (this.lanes.length === 2 && second?.length !== first.length))
      throw Error('Speaker clock mismatch')
    if (offset > this.through) {
      await this.flush(false)
      const gap = (offset - this.through) / rate
      this.gap += gap
      this.send({ start: this.through / rate, end: offset / rate, stableTo: offset / rate, gap, turns: [] })
      this.buffered = this.pending = 0
      this.stable = offset / rate
      this.through = this.seen = offset
      for (const lane of this.lanes) lane.buffer.fill(0)
    }
    let at = 0
    while (at < first.length) {
      const size = Math.min(stride * tick - this.pending, first.length - at)
      for (let i = 0; i < this.lanes.length; i++) {
        const buf = this.lanes[i].buffer
        buf.set((i ? second! : first).subarray(at, at + size), this.buffered)
      }
      at += size
      this.pending += size
      this.through += size
      this.buffered += size
      if (this.pending === stride * tick) {
        await this.flush(false)
        if (this.buffered === horizon * tick) {
          this.buffered -= stride * tick
          for (const lane of this.lanes) lane.buffer.copyWithin(0, stride * tick)
        }
      }
    }
  }
  private async flush(terminal: boolean) {
    if (!this.pending) return
    const start = this.stable,
      end = this.through / rate
    const turns: SpeakerTurn[] = []
    const aliases: Record<string, string> = {}
    for (const lane of this.lanes) {
      const window = await this.models.analyse(
        lane.buffer.subarray(0, this.buffered),
        Math.round((this.through - this.buffered) / tick),
        Math.round(this.seen / tick),
      )
      for (const turn of lane.tracker.update(window)) {
        turn.start = Math.max(start, turn.start)
        turn.end = Math.min(end, turn.end)
        if (turn.end > turn.start) turns.push(turn)
      }
      Object.assign(aliases, lane.tracker.reconcile(true))
      disposeEvidence(window)
    }
    this.windows++
    this.seen = this.through
    this.pending = 0
    this.stable = terminal ? end : Math.max(start, end - this.lookback)
    this.send({ start, end, stableTo: this.stable, turns: markOverlap(turns), aliases })
  }
  async finish() {
    try {
      await this.flush(true)
      const aliases: Record<string, string> = {}
      for (const lane of this.lanes) Object.assign(aliases, lane.tracker.reconcile())
      this.send({
        start: this.through / rate,
        end: this.through / rate,
        stableTo: this.through / rate,
        turns: [],
        final: true,
        aliases,
      })
    } finally {
      this.clear()
    }
  }
  clear() {
    for (const lane of this.lanes) {
      lane.tracker.clear()
      lane.buffer.fill(0)
    }
  }
}
function disposeEvidence(w: Evidence) {
  for (const obs of w.observations) obs.vector?.fill(0)
}
