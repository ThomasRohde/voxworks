import { fbank } from './features.ts'
import { segmentationSignal } from './levels.ts'

// Narrow interface to the pinned ONNX runtime. Web and evaluation
// use exactly the same code, models and WASM. Nothing resolves a hosted path.
type Tensor = { data: Float32Array; dims: readonly number[]; dispose(): void }
export type ModelSession = {
  run(data: Record<string, Tensor>): Promise<Record<string, Tensor>>
  release(): Promise<void>
}
export type Ort = {
  env: {
    wasm: {
      numThreads: number
      wasmPaths: { mjs: string; wasm: string }
      wasmBinary?: Uint8Array
      proxy: boolean
    }
  }
  Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => Tensor
  InferenceSession: { create(bytes: Uint8Array, opts: object): Promise<ModelSession> }
}
export const tick = 320 // sample-accurate 20 ms grid
export const ticks = 50
export const stride = 150
export const horizon = 450
export type Observation = {
  slot: number
  seconds: number
  clean: number
  vector?: Float32Array
}
export type Evidence = {
  start: number
  end: number
  cursor: number
  masks: Uint8Array
  scores?: Float32Array
  observations: Observation[]
}
const classes = [0, 1, 2, 4, 3, 5, 6] // silence, 3 exclusive positions and their three pairs
const sampleRate = 16000

export function unit(x: Float32Array) {
  let ss = 0
  for (const a of x) ss += a * a
  if (!(ss > 1e-12 && Number.isFinite(ss))) return
  const factor = 1 / Math.sqrt(ss)
  for (let i = 0; i < x.length; i++) x[i] *= factor
  return x
}

// SincNet has a 991-sample receptive field and 270-sample stride.
// Map by receptive-field centre, including partial windows at either edge.
export function activity(scores: Float32Array, length: number, speech = 0, concurrent = 0) {
  if (!scores.length || scores.length % 7) throw Error('Bad segmentation dimensions')
  const masks = new Uint8Array(length)
  for (let t = 0; t < length; t++) {
    const row = 7 * Math.min(scores.length / 7 - 1, Math.max(0, Math.round(((t + 0.5) * tick - 495) / 270)))
    let best = 0,
      top = scores[row]
    for (let i = 1; i < 7; i++) {
      const adjusted = scores[row + i] + speech + (i > 3 ? concurrent : 0)
      if (adjusted > top) {
        best = i
        top = adjusted
      }
    }
    masks[t] = classes[best]
  }
  // Suppress isolated, single-frame flips. Keep simultaneous speech.
  for (let i = 1; i < length - 1; i++) if (masks[i - 1] === masks[i + 1]) masks[i] = masks[i - 1]
  return masks
}

export class SpeakerModels {
  private constructor(
    private ort: Ort,
    private segmentation: ModelSession,
    private embedding: ModelSession,
  ) {}
  // A backend change affects only a single idempotent invocation. Segmentation,
  // the sample clock, the speaker bank and the transcript remain in place.
  accelerate?: (features: Float32Array, cpu: () => Promise<Float32Array>) => Promise<Float32Array>
  embed(features: Float32Array) {
    return runEmbedding(this.ort, this.embedding, features)
  }
  static async create(
    ort: Ort,
    modules: { mjs: string; wasm: string },
    bytes: Uint8Array,
    seg: Uint8Array,
    emb: Uint8Array,
  ) {
    ort.env.wasm.numThreads = 1
    ort.env.wasm.proxy = false
    ort.env.wasm.wasmPaths = modules
    ort.env.wasm.wasmBinary = bytes
    const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableMemPattern: false }
    const segmentation = await ort.InferenceSession.create(seg, opts)
    try {
      return new SpeakerModels(ort, segmentation, await ort.InferenceSession.create(emb, opts))
    } catch (error) {
      await segmentation.release()
      throw error
    }
  }
  async close() {
    await Promise.all([this.segmentation.release(), this.embedding.release()])
  }
  private async run(
    session: ModelSession,
    src: Float32Array,
    dims: number[],
    input: string,
    output: string,
    width: number,
  ) {
    const tensor = new this.ort.Tensor('float32', src, dims)
    try {
      const results = await session.run({ [input]: tensor })
      try {
        const out = results[output]
        if (!out || out.dims.at(-1) !== width || !(out.data instanceof Float32Array))
          throw Error('Unexpected model output')
        return out.data.slice()
      } finally {
        for (const value of Object.values(results)) value.dispose()
      }
    } finally {
      tensor.dispose()
    }
  }
  segment(signal: Float32Array) {
    return this.run(this.segmentation, signal, [1, 1, signal.length], 'waveform', 'logits', 7)
  }
  async analyse(pcm: Float32Array, start: number, cursor: number, balance = true): Promise<Evidence> {
    const n = Math.ceil(pcm.length / tick)
    const blank = { start, end: start + n, cursor, masks: new Uint8Array(n), observations: [] }
    let peak = 0
    for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]))
    if (peak < 1 / 32768 || n < 5) return blank
    const signal = pcm.length < sampleRate * 2 ? new Float32Array(sampleRate * 2) : pcm
    if (signal !== pcm) signal.set(pcm)
    const analysis = balance ? segmentationSignal(signal) : signal
    const logits = await this.segment(analysis).finally(() => {
      if (analysis !== pcm) analysis.fill(0)
    })
    const masks = activity(logits, n)
    const observations: Observation[] = []
    for (const slot of [1, 2, 4]) {
      const clean: number[] = [],
        all: number[] = []
      let active = 0,
        fresh = 0
      for (let i = 0; i < n; ++i) {
        if (!(masks[i] & slot)) continue
        active++
        if (i + start >= cursor) fresh++
      }
      if (active < 5) {
        for (let i = 0; i < n; ++i) masks[i] &= ~slot
        continue
      }
      for (let frame = 0; frame * 160 + 400 <= pcm.length; frame++) {
        const i = Math.floor((frame * 160 + 200) / tick)
        if (!(masks[i] & slot)) continue
        all.push(frame)
        if (masks[i] === slot) clean.push(frame)
      }
      const obs: Observation = { slot, seconds: active / ticks, clean: clean.length / 100 }
      // Reuse the previous window's assignments for an old turn. Only a
      // voice with new evidence needs a ResNet pass. Prefer exclusive frames.
      if (fresh >= 3 && all.length >= 36) {
        const rows = (clean.length >= 36 ? clean : all).slice(-400)
        const features = fbank(pcm, rows)
        const cpu = () => this.embed(features)
        try {
          obs.vector = unit(await (this.accelerate ? this.accelerate(features, cpu) : cpu()))
        } finally {
          features.fill(0)
        }
      }
      observations.push(obs)
    }
    return { start, end: start + n, cursor, masks, observations, scores: logits }
  }
}

export async function runEmbedding(ort: Ort, session: ModelSession, features: Float32Array) {
  const tensor = new ort.Tensor('float32', features, [1, features.length / 80, 80])
  try {
    const out = await session.run({ fbank_features: tensor })
    try {
      const data = out.embeddings?.data
      if (!(data instanceof Float32Array) || data.length !== 256 || !data.every(Number.isFinite))
        throw Error('Invalid embedding')
      return data.slice()
    } finally {
      for (const t of Object.values(out)) t.dispose()
    }
  } finally {
    tensor.dispose()
  }
}
