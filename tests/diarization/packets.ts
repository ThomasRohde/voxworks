// Optional test probe for controlled source audio ONLY. Compare every PCM
// value sent to each worker with its expected value, in order. Never return
// audio, signal fingerprints or names to the runner. The browser test clears
// this bounded reference FIFO on Stop. This file is not an app entry point.

import { SpeechGain } from '../../src/speech/level.ts'
import { EchoGuard } from '../../src/speech/echo.ts'

type Pair = [Float32Array, Float32Array?]
type Signal = { pcm: Float32Array; offset: number; level: number; rejected?: boolean }
const peak = (pcm: Float32Array) => pcm.reduce((n, x) => Math.max(n, Math.abs(x)), 0)

export class PacketAudit {
  private gain = new SpeechGain()
  private echo = new EchoGuard()
  private expected: Signal[] = []
  private probes = new Map<number, Signal[]>()
  private unexamined = 0
  // The detector can reject a noisy pause on the last language probe. Match
  // its input exactly before accepting that explanation for a missing packet.
  detect(id: number, pcm: Float32Array) {
    if (this.failed) return
    const hits: Signal[] = []
    let cursor = 0
    for (let i = 0; i < pcm.length; i += 640) {
      const samples = pcm.subarray(i, i + 640)
      if (!peak(samples)) continue
      while (cursor < this.expected.length) {
        const h = this.expected[cursor++]
        if (h.pcm.length === samples.length && samples.every((x, j) => x === h.pcm[j])) {
          hits.push(h)
          break
        }
      }
    }
    this.probes.set(id, hits)
  }
  response(id: number, result: unknown) {
    const hits = this.probes.get(id)
    if (!hits) return
    if (result === null) for (const p of hits) p.rejected = true
    this.probes.delete(id)
  }
  private expired: { start: number; end: number; peak: number }[] = []
  private unprocessed = 0
  private discard() {
    const p = this.expected.shift()!
    if (!p.rejected) this.unexamined += p.pcm.length
    let span = this.expired.at(-1)
    if (!span || span.end !== p.offset) {
      this.expired.push((span = { start: p.offset, end: p.offset, peak: 0 }))
    }
    span.end += p.pcm.length
    span.peak = Math.max(span.peak, p.level)
    this.unprocessed += p.pcm.length
  }
  private lanes: Pair[] = []
  private frames = 0
  private sent = 0
  private zero = 0
  private lastGap = 0
  private passedZero = 0
  private mismatches = 0
  private compared = 0
  private laneCompared = 0
  private max = 0
  private failed = false
  capture(data: Float32Array | Pair) {
    if (this.failed) return
    const first = (Array.isArray(data) ? data[0] : data).slice()
    const second = Array.isArray(data) ? data[1]?.slice() : undefined
    if (second) this.echo.clean(first, second)
    const mix = second ? first.map((x, i) => (x + second[i]) * 0.5) : first
    this.frames += first.length
    this.lanes.push([first, second])
    const level = peak(mix)
    const wanted = this.gain.process(mix, level)
    if (!Number.isFinite(level)) this.failed = true
    if (level === 0) this.zero += mix.length
    else this.expected.push({ pcm: wanted, offset: this.frames - mix.length, level })
    // Forty seconds bounds the app queues. Allow room for one current packet.
    this.max = Math.max(this.max, this.expected.length, this.lanes.length)
    if (this.max > 25 * 42) this.failed = true
  }
  // Independent lane workers may receive packets out of order. Reassemble
  // only by the explicit sample address before comparing against every
  // captured value. Any reuse, overlap, hole or out-of-range address fails.
  private inFlight = new Map<number, Float32Array>()
  decoder(pcm: Float32Array, origin?: number) {
    if (origin===undefined) return this.ordered(pcm)
    if (!Number.isSafeInteger(origin)||origin<this.sent||!pcm.length||
        origin+pcm.length>this.frames||this.inFlight.has(origin)||this.inFlight.size>=25*42) {
      this.failed=true
      return
    }
    this.inFlight.set(origin,pcm)
    while(!this.failed && this.inFlight.has(this.sent)) {
      const first=this.inFlight.get(this.sent)!
      this.inFlight.delete(this.sent)
      this.ordered(first)
    }
    return origin+pcm.length
  }
  private ordered(pcm: Float32Array) {
    if (this.failed) return
    this.sent += pcm.length
    // Account separately for digital silence and for non-silent packets
    // tested by language identification but rejected by its voice detector.
    if (peak(pcm) === 0) {
      this.passedZero += pcm.length
      return
    }
    const match = this.expected.findIndex(
      (head) => head.pcm.length === pcm.length && pcm.every((x, i) => x === head.pcm[i]),
    )
    if (match < 0) {
      this.mismatches++
      return
    }
    for (let i = 0; i < match; i++) this.discard()
    const head = this.expected.shift()!
    const gap = head.offset - (this.sent - pcm.length)
    // Dropping silence can advance the sample cursor. It cannot move it
    // backwards. In a fixed language there must be no offset at all.
    if (gap < this.lastGap) this.mismatches++
    this.lastGap = gap
    this.compared += pcm.length
    return head.offset + pcm.length
  }
  speaker(offset: number, first: Float32Array, second?: Float32Array) {
    if (this.failed) return
    if (offset !== this.laneCompared || (second && first.length !== second.length)) this.mismatches++
    let at = 0
    while (at < first.length) {
      const packet = this.lanes.shift()
      if (!packet) {
        this.mismatches++
        return
      }
      const [a, b] = packet
      if (
        !a.every((x, i) => x === first[at + i]) ||
        !!b !== !!second ||
        (b && !b.every((x, i) => x === second![at + i]))
      )
        this.mismatches++
      at += a.length
    }
    this.laneCompared += at
  }
  finish() {
    while (this.expected.length) this.discard()
    const omitted = this.zero - this.passedZero
    if (this.lastGap > omitted + this.unprocessed) this.mismatches++
    const outcome = {
      samples: this.frames,
      decoded: this.sent,
      matchedNonSilent: this.compared,
      digitalSilence: this.zero,
      silenceOmitted: omitted,
      expired: this.expired,
      nonZeroExpired: this.unprocessed,
      unexamined: this.unexamined,
      matchedLanes: this.laneCompared,
      mismatches: this.mismatches,
      peakPackets: this.max,
      pending: this.expected.length + this.lanes.length + this.probes.size + this.inFlight.size,
      overflow: this.failed,
    }
    this.expected.length = this.lanes.length = 0
    this.inFlight.clear()
    this.echo.reset()
    return outcome
  }
}
if (typeof window !== 'undefined') Reflect.set(window, 'packetAudit', new PacketAudit())
