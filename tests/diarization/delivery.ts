// Capture-to-result timings in the controlled live harness only. A last-packet
// stopwatch alone hides the wait to fill an inference window. Sample the full
// wait as well. These accumulators never retain any audio, words or identities.
import type { Event } from '../../shared/asr.ts'
import type { Span } from './score.ts'

const rate = 16000
class Histogram {
  private bins = new Uint32Array(42001)
  private n = 0
  private missing = 0
  private max = 0

  add(now: number, arrival?: number) {
    const ms = arrival === undefined ? NaN : Math.round(now - arrival)
    if (!Number.isFinite(ms) || ms < 0 || ms >= this.bins.length) {
      this.missing++
      return
    }
    this.n++
    this.bins[ms]++
    this.max = Math.max(this.max, ms)
  }

  summary() {
    const rank = (q: number) => {
      if (!this.n) return null
      let needed = Math.ceil(q * this.n)
      for (let i = 0; i <= this.max; i++) if ((needed -= this.bins[i]) <= 0) return i
      throw Error('Invalid latency histogram')
    }
    return {
      n: this.n,
      missing: this.missing,
      p50: rank(0.5),
      p95: rank(0.95),
      max: this.n ? this.max : null,
    }
  }
}

type Stamp = (sample: number) => number | undefined
export class Delivery {
  private utterance = 0
  private supplied = 0
  private advance = 0
  private unknown = 0
  private words = new Histogram()
  private labelled = new Histogram()
  begin() {
    this.supplied = 0
  }
  chunk(n: number, absoluteEnd: number) {
    this.supplied += n
    // A bilingual turn can discard silence while waiting for identification.
    // The test packet audit locates each voiced chunk on the original clock.
    this.utterance = Math.max(this.utterance, absoluteEnd - this.supplied)
  }
  progress(events: Event[], now: number, stamp: Stamp) {
    let edge = this.advance
    for (const e of events) {
      const last =
        e.type === 'commit' ? e.words.at(-1) : e.type === 'partial' ? (e.tail.at(-1) ?? e.open.at(-1)) : null
      if (last && last.end > 0) edge = Math.max(edge, this.utterance + Math.round(last.end * rate))
    }
    if (edge === this.advance) return
    this.advance = edge
    this.words.add(now, stamp(edge))
  }
  patch(previous: number, end: number, turns: Span[], now: number, stamp: Stamp) {
    // At most one observation per 100 ms cell in newly covered audio. Exclude
    // silence, count concurrent voices once and leave unknowns in a separate bin.
    const stop = Math.round(end * rate)
    for (let i = Math.ceil((Math.round(previous * rate) - 800) / 1600); i * 1600 + 800 < stop; i++) {
      const sample = i * 1600 + 800
      let detected = false
      let named = false
      for (const t of turns) {
        if (sample < Math.round(t.start * rate) || sample >= Math.round(t.end * rate)) continue
        detected = true
        if (!t.speaker.endsWith('-unknown')) named = true
      }
      if (named) this.labelled.add(now, stamp(sample))
      else if (detected) this.unknown++
    }
  }
  summary() {
    return { words: this.words.summary(), labelled: this.labelled.summary(), unknown: this.unknown }
  }
}
if (typeof window !== 'undefined') Reflect.set(window, 'delivery', new Delivery())
