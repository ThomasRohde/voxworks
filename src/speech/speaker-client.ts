import { rate, combine } from '../../shared/audio.ts'
import type {
  PerformanceMode,
  SpeakerSource,
  SpeakerStats,
  SpeakerUpdate,
} from '../../shared/speakers/types.ts'
import type { SourceFrame } from './media.ts'
import type { Request, Response } from './speaker-worker.ts'

const clock = () => performance.now()
const maxWaiting = 12 * rate
const batch = rate * 0.24
const slice = 3 * rate
type Options = {
  source: SpeakerSource
  mode: PerformanceMode
  patch: (p: SpeakerUpdate) => void
  status: (stats: SpeakerStats) => void
}

export class SpeakerClient {
  private worker?: Worker
  private samples = 0
  private through = 0
  private queued = 0
  private packets: SourceFrame[] = []
  private inflight = true
  private ending = false
  private ended = false
  private started = clock()
  private stopping = 0
  private lastLoad = -Infinity
  private timer?: ReturnType<typeof setTimeout>
  private wake?: () => void
  private resolve?: () => void
  readonly stats: SpeakerStats
  constructor(private options: Options) {
    const { mode, source } = options
    this.stats = {
      seconds: 0,
      windows: 0,
      modelMs: 0,
      peakQueue: 0,
      queue: 0,
      dropped: 0,
      echoed: 0,
      peakProfiles: 0,
      cpuCalls: 0,
      gpuCalls: 0,
      gpuDispatches: 0,
      replays: 0,
      asrQueue: 0,
      peakAsrQueue: 0,
      startupMs: 0,
      durationMs: 0,
      backend: { mode, active: mode === 'cpu' ? 'cpu' : 'checking' },
    }
    this.report()
    try {
      this.worker = new Worker(new URL('./speaker-worker.ts', import.meta.url), { type: 'module' })
      this.worker.onerror = () => this.failed()
      this.worker.onmessageerror = () => this.failed()
      this.worker.onmessage = ({ data }: MessageEvent<Response>) => this.receive(data)
      this.send({ type: 'init', base: new URL('./', document.baseURI).href, source, mode })
    } catch {
      this.failed()
    }
  }
  private report() {
    this.stats.durationMs = clock() - this.started
    this.options.status({ ...this.stats })
  }
  private send(request: Request, transfer: Transferable[] = []) {
    if (this.ended) return
    this.inflight = true
    this.timer = setTimeout(() => this.failed(), request.type === 'init' ? 25000 : 15000)
    try {
      this.worker!.postMessage(request, transfer)
    } catch {
      this.failed()
    }
  }
  private receive(data: Response) {
    if (this.ended) return
    if (data.type === 'failed') return this.failed()
    const stats = this.stats
    if (data.type === 'status') {
      stats.backend = data.backend
      this.report()
      return
    }
    if (data.type === 'patch') {
      if (!stats.firstLabelMs && data.patch.turns.some((t) => !t.speaker.endsWith('-unknown')))
        stats.firstLabelMs = clock() - this.started
      this.options.patch(data.patch)
      return
    }
    clearTimeout(this.timer)
    if (!stats.startupMs) stats.startupMs = clock() - this.started
    this.inflight = false
    this.through = data.position
    stats.queue = (this.samples - this.through) / rate
    const advanced = data.windows !== stats.windows
    Object.assign(stats, {
      windows: data.windows,
      modelMs: data.modelMs,
      peakProfiles: data.peakProfiles,
      cpuCalls: data.cpuCalls,
      gpuCalls: data.gpuCalls,
      gpuDispatches: data.gpuDispatches,
      replays: data.replays,
    })
    if (data.finished) {
      stats.finishMs = clock() - this.stopping
      this.report()
      return this.close()
    }
    this.wake?.()
    this.wake = undefined
    if (data.position === 0 || advanced || stats.queue > 2 || this.ending) this.report()
    this.drain()
  }
  private drain() {
    if (this.ended || this.inflight) return
    if (!this.queued) {
      if (this.ending) this.send({ type: 'stop', offset: this.samples })
      return
    }
    if (this.queued < batch && !this.ending && this.options.source !== 'file') return
    const offset = this.samples - this.queued
    let size = 0,
      count = 0
    while (count < this.packets.length && size + this.packets[count].first.length <= slice)
      size += this.packets[count++].first.length
    const chunk = this.packets.splice(0, count)
    this.queued -= size
    const first = combine(chunk.map((p) => p.first))
    const second = chunk[0].second ? combine(chunk.map((p) => p.second!)) : undefined
    this.send(
      { type: 'feed', offset, first, second },
      second ? [first.buffer, second.buffer] : [first.buffer],
    )
  }
  feed(packet: SourceFrame, asr: number, signal: boolean) {
    if (this.ending || this.ended) return
    const n = packet.first.length
    this.samples += n
    const stats = this.stats
    stats.asrQueue = asr
    stats.peakAsrQueue = Math.max(stats.peakAsrQueue, asr)
    stats.seconds = this.samples / rate
    if (signal && stats.firstSignal === undefined) stats.firstSignal = (this.samples - n) / rate
    if (packet.echo) stats.echoed += n / rate
    // Input buffers are also used by tinyasr. Only independently owned copies
    // may be transferred to the speaker worker.
    this.packets.push(packet)
    this.queued += n
    stats.queue = (this.samples - this.through) / rate
    stats.peakQueue = Math.max(stats.peakQueue, stats.queue)
    while (this.queued > maxWaiting) {
      const samples = this.packets.shift()!.first.length
      this.queued -= samples
      stats.dropped += samples / rate
    }
    if (this.samples - this.lastLoad >= rate / 2) {
      this.lastLoad = this.samples
      // During a probe this worker has finished its in-flight PCM. Count
      // unsent packets only, so one normal 3 s inference is not backlog.
      this.worker?.postMessage({ type: 'load', asr, lag: this.queued / rate } satisfies Request)
      if (stats.queue > 2 || asr > 1.5) this.report()
    }
    this.drain()
  }
  async file(pcm: Float32Array) {
    for (let i = 0; i < pcm.length && !this.ended; i += slice) {
      while (!this.ended && (this.inflight || this.queued)) await new Promise<void>((ok) => (this.wake = ok))
      this.feed({ first: pcm.subarray(i, i + slice), echo: false }, 0, false)
    }
  }
  finish() {
    if (this.ended) return Promise.resolve()
    this.ending = true
    this.stopping = clock()
    return new Promise<void>((ok) => {
      this.resolve = ok
      this.drain()
    })
  }
  private failed() {
    if (this.ended) return
    this.stats.backend = { ...this.stats.backend, active: 'unavailable', reason: 'failed' }
    this.report()
    this.close()
  }
  close() {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.timer)
    this.worker?.terminate()
    this.packets = []
    this.wake?.()
    this.resolve?.()
  }
}
