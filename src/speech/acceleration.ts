import type { BackendStatus, FallbackReason, PerformanceMode } from '../../shared/speakers/types.ts'
import { unit, type SpeakerModels } from '../../shared/speakers/inference.ts'
import { fbank } from '../../shared/speakers/features.ts'
import type { GpuRequest, GpuResponse } from './gpu-worker.ts'

const clock = () => performance.now()
const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const similarity = (a: Float32Array, b: Float32Array) => {
  if (!unit(a) || !unit(b)) return 0
  return a.reduce((acc, v, i) => acc + v * b[i], 0)
}
export function choose(
  mode: PerformanceMode,
  probe: {
    cpuMs: number
    gpuMs: number
    passes: number
    dispatches: number
    submits: number
    parity: number
  },
  busy: boolean,
): FallbackReason | undefined {
  if (![probe.passes, probe.dispatches, probe.submits].every((n) => Number.isSafeInteger(n) && n > 0))
    return 'unverified'
  if (!(probe.parity >= 0.9995)) return 'precision'
  if (busy) return 'busy'
  if (
    ![probe.cpuMs, probe.gpuMs].every((n) => Number.isFinite(n) && n > 0) ||
    probe.gpuMs >= 1800 ||
    probe.gpuMs > probe.cpuMs * (mode === 'auto' ? 0.9 : 1)
  )
    return 'slower'
}
// Acoustic texture generated on the device. Never use a user's voice as a
// benchmark. Vary duration to include the cost of dynamic model inputs.
function fixture() {
  let seed = 127
  return Float32Array.from({ length: 16000 * 9 }, (_, i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return 0.1 * Math.sin(i * (0.05 + 0.01 * Math.cos(i / 4000))) + 0.03 * (seed / 4294967296 - 0.5)
  })
}

type DeviceWorker = Pick<Worker, 'onmessage' | 'onerror' | 'postMessage' | 'terminate'>
export class Acceleration {
  private worker?: DeviceWorker
  private pending?: { ok: (r: GpuResponse) => void; fail: () => void }
  private timer?: ReturnType<typeof setTimeout>
  private ready = false
  private probe?: {
    audio: Float32Array
    cpu: number[]
    gpu: number[]
    passes: number
    dispatches: number
    submits: number
    parity: number
    step: number
  }
  private status: BackendStatus
  private start = clock()
  private measuredMs = 0
  private slow = 0
  private unavailable = false
  cpuCalls = 0
  gpuCalls = 0
  gpuDispatches = 0
  replays = 0
  constructor(
    private mode: PerformanceMode,
    private report: (status: BackendStatus) => void,
    private busy: () => boolean,
  ) {
    this.status = { active: mode === 'cpu' ? 'cpu' : 'checking', mode }
  }
  get backend() {
    return this.status
  }
  private update(patch: Partial<BackendStatus>) {
    this.status = { ...this.status, ...patch }
    this.report(this.status)
  }
  private fallback(reason: FallbackReason) {
    if (this.unavailable) return
    this.close()
    this.update({ active: 'cpu', reason })
  }
  finish() {
    // A very short file or take can finish before calibration has enough
    // evidence. Report the execution backend, never a pending probe.
    if (this.status.active === 'checking' || (this.status.active === 'gpu' && !this.gpuCalls))
      this.update({ active: 'cpu' })
    this.close()
  }
  close() {
    this.unavailable = true
    this.ready = false
    this.probe = undefined
    clearTimeout(this.timer)
    this.worker?.terminate()
    this.worker = undefined
    this.pending?.fail()
    this.pending = undefined
  }
  private call(request: GpuRequest, timeout: number) {
    return new Promise<GpuResponse>((ok, fail) => {
      if (!this.worker || this.pending) return fail()
      this.pending = { ok, fail }
      this.timer = setTimeout(() => this.fallback('timeout'), timeout)
      // Keep exactly this input until a successful result, so even a device
      // loss during the run can be retried on WASM with identical input.
      this.worker.postMessage(
        request,
        request.type === 'boot' ? [request.embedding.buffer as ArrayBuffer] : [],
      )
    })
  }
  startProbe(
    base: string,
    model: Uint8Array,
    create = (): DeviceWorker => new Worker(new URL('./gpu-worker.ts', import.meta.url), { type: 'module' }),
  ) {
    if (this.mode === 'cpu' || this.unavailable || this.worker) return
    try {
      this.start = clock()
      this.worker = create()
      this.worker.onmessage = ({ data }: MessageEvent<GpuResponse>) => {
        if ('error' in data) return this.fallback(data.error)
        const result = this.pending
        this.pending = undefined
        clearTimeout(this.timer)
        result?.ok(data)
      }
      this.worker.onerror = () => this.fallback('unsupported')
      void this.call({ type: 'boot', base, embedding: model }, 12000)
        .then((response) => {
          if (this.unavailable) return
          if (!('ready' in response)) return this.fallback('unsupported')
          this.ready = true
          this.update({ initMs: clock() - this.start, adapter: response.adapter })
        })
        .catch(() => this.fallback('unsupported'))
    } catch {
      this.fallback('blocked')
    }
  }
  // Give live speech a chance to drain between measurements. Warm-up and
  // each paired measurement are serialized with a single capture batch.
  // Import backpressure allows calibrating in one go on the file path.
  async calibrate(models: Pick<SpeakerModels, 'segment' | 'embed'>, live = false) {
    if (!this.ready || this.unavailable) return
    // Loading an ASR pack and replaying its opening frames can occupy
    // most of the first few seconds. Pausing an unfinished calibration
    // costs no inference. Bound both the work and the time we keep the
    // idle device, and never retry a failed or completed probe.
    if (live && (clock() - this.start > 24000 || this.measuredMs + (this.status.initMs ?? 0) > 12000))
      return this.fallback('busy')
    if (this.busy()) {
      // A transient queue at a speech boundary can drain before the next
      // packet. Keep CPU active, without starting another device or probe.
      if (live) return
      return this.fallback('busy')
    }
    const p = (this.probe ??= {
      audio: fixture(),
      cpu: [],
      gpu: [],
      passes: Infinity,
      dispatches: Infinity,
      submits: Infinity,
      parity: 1,
      step: 0,
    })
    const sizes = [400, 160, 300, 400]
    try {
      do {
        if (this.unavailable) return
        const i = p.step++
        const rows = Array.from({ length: sizes[i] }, (_, k) => k)
        const t = clock()
        await models.segment(p.audio)
        const common = clock() - t
        // Both totals include segmentation, feature extraction and delivery
        // back to the tracker, including worker copies and GPU readback.
        const first = clock()
        const a = await models.embed(fbank(p.audio, rows))
        const mid = clock()
        const r = await this.call(
          { type: 'embed', features: fbank(p.audio, rows), probe: true },
          i === 0 ? 3500 : 1500,
        )
        if (!('vector' in r)) throw Error()
        const end = clock()
        this.measuredMs += end - t
        if (live && (end - this.start > 24000 || this.measuredMs + (this.status.initMs ?? 0) > 12000))
          return this.fallback('busy')
        p.parity = Math.min(p.parity, similarity(a, r.vector))
        p.passes = Math.min(p.passes, r.passes)
        p.dispatches = Math.min(p.dispatches, r.dispatches)
        p.submits = Math.min(p.submits, r.submits)
        if (i === 0) this.update({ warmupMs: end - t })
        else {
          p.cpu.push(common + mid - first)
          p.gpu.push(common + end - mid)
        }
        if (live && p.step < sizes.length) return
        if (this.busy()) return this.fallback('busy')
      } while (p.step < sizes.length)
      this.probe = undefined
      this.ready = false
      const result = {
        cpuMs: median(p.cpu),
        gpuMs: median(p.gpu),
        passes: p.passes,
        dispatches: p.dispatches,
        submits: p.submits,
        parity: p.parity,
      }
      this.update(result)
      const reason = choose(this.mode, result, this.busy())
      if (reason) this.fallback(reason)
      else if (!this.unavailable) this.update({ active: 'gpu' })
    } catch {
      this.fallback('failed')
    }
  }
  async embed(features: Float32Array, cpu: () => Promise<Float32Array>) {
    if (this.status.active !== 'gpu' || this.unavailable) {
      this.cpuCalls++
      return cpu()
    }
    const t = clock()
    try {
      const response = await this.call({ type: 'embed', features, probe: false }, 1500)
      if (
        !('vector' in response) ||
        response.vector.length !== 256 ||
        !response.vector.every(Number.isFinite) ||
        !response.vector.some((x) => Math.abs(x) > 1e-8)
      )
        throw Error()
      if (
        ![response.passes, response.dispatches, response.submits].every(
          (n) => Number.isSafeInteger(n) && n > 0,
        )
      ) {
        this.fallback('unverified')
        throw Error('No observed GPU work')
      }
      this.gpuCalls++
      this.gpuDispatches += response.dispatches
      this.slow = clock() - t > 750 ? this.slow + 1 : 0
      if (this.slow >= 2) this.fallback('slower')
      return response.vector
    } catch {
      this.fallback('failed')
      this.cpuCalls++
      this.replays++
      const result = await cpu()
      this.update({ recoveryMs: clock() - t })
      return result
    }
  }
}
