import { assets } from './speaker-assets.ts'
import { runEmbedding, type ModelSession, type Ort } from '../../shared/speakers/inference.ts'
import type { FallbackReason } from '../../shared/speakers/types.ts'

// This private worker owns one device. Neither tinyasr nor the CPU tracker
// imports this entry point. Terminating it also handles a stalled provider.
type Command = (...args: unknown[]) => unknown
type Pass = { dispatchWorkgroups: Command; dispatchWorkgroupsIndirect: Command }
type Encoder = { beginComputePass: (...args: unknown[]) => Pass }
type Device = {
  lost: Promise<unknown>
  queue: { submit: Command; onSubmittedWorkDone: () => Promise<void> }
  addEventListener(
    type: 'uncapturederror',
    fn: (e: { error: { constructor: { name: string } } }) => void,
  ): void
  createCommandEncoder: (...args: unknown[]) => Encoder
}
type Adapter = {
  info?: { isFallbackAdapter?: boolean; vendor?: string; architecture?: string }
  isFallbackAdapter?: boolean
  requestDevice(): Promise<Device>
}
export type GpuRequest =
  | { type: 'boot'; base: string; embedding: Uint8Array }
  | { type: 'embed'; features: Float32Array; probe: boolean }
export type GpuResponse =
  | { error: FallbackReason }
  | { ready: true; adapter?: string }
  | { vector: Float32Array; passes: number; dispatches: number; submits: number }
const send = (event: GpuResponse) => self.postMessage(event)
let ort: Ort, session: ModelSession, device: Device
async function start(base: string, model: Uint8Array) {
  const gpu = (navigator as { gpu?: { requestAdapter(): Promise<Adapter | null> } }).gpu
  if (!self.isSecureContext || !gpu) return send({ error: 'blocked' })
  const adapter = await gpu.requestAdapter()
  if (!adapter || adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter)
    return send({ error: 'blocked' })
  device = await adapter.requestDevice()
  void device.lost.then(() => send({ error: 'lost' }))
  device.addEventListener('uncapturederror', (event) =>
    send({ error: event.error.constructor.name === 'GPUOutOfMemoryError' ? 'memory' : 'lost' }),
  )
  const runtime = await assets(base).runtime(true)
  ort = runtime.ort
  ort.env.wasm.numThreads = 1
  ort.env.wasm.proxy = false
  ort.env.wasm.wasmPaths = runtime.modules
  ort.env.wasm.wasmBinary = runtime.bytes
  // Shape operations can stay on WASM. Read back the small result on the CPU
  // for clustering and include it in timings. No remote EPs or graph capture.
  session = await ort.InferenceSession.create(model, {
    executionProviders: [{ name: 'webgpu', device }],
    preferredOutputLocation: 'cpu',
    graphOptimizationLevel: 'all',
    enableMemPattern: false,
    logSeverityLevel: 3,
  })
  // Match the worker's actual selection on hybrid machines. Browsers may
  // withhold these fields. Never request IDs, descriptions or extra access.
  const family = [adapter.info?.vendor, adapter.info?.architecture]
    .filter((name) => name && /^[a-z][a-z0-9._ -]{0,31}$/i.test(name))
    .join(' · ')
  send({ ready: true, adapter: family || undefined })
}
async function run(features: Float32Array) {
  let passes = 0,
    dispatches = 0,
    submits = 0
  // Observe just this worker's private device, including every live embedding.
  // Never change native prototypes. A restricted device continues on CPU.
  const queue = device.queue
  const original = device.createCommandEncoder
  const submit = queue.submit
  const ownEncoder = Object.getOwnPropertyDescriptor(device, 'createCommandEncoder')
  const ownSubmit = Object.getOwnPropertyDescriptor(queue, 'submit')
  try {
    {
      queue.submit = (...args) => {
        const result = submit.apply(queue, args)
        submits++
        return result
      }
      device.createCommandEncoder = (...args) => {
        const encoder = original.apply(device, args)
        const begin = encoder.beginComputePass
        encoder.beginComputePass = (...opts) => {
          const pass = begin.apply(encoder, opts)
          passes++
          for (const method of ['dispatchWorkgroups', 'dispatchWorkgroupsIndirect'] as const) {
            const dispatch = pass[method]
            pass[method] = (...work) => {
              const result = dispatch.apply(pass, work)
              dispatches++
              return result
            }
          }
          return pass
        }
        return encoder
      }
    }
    const vector = await runEmbedding(ort, session, features)
    try {
      await queue.onSubmittedWorkDone()
      send({ vector, passes, dispatches, submits })
    } finally {
      vector.fill(0)
    }
  } finally {
    features.fill(0)
    {
      if (ownEncoder) Object.defineProperty(device, 'createCommandEncoder', ownEncoder)
      else Reflect.deleteProperty(device, 'createCommandEncoder')
      if (ownSubmit) Object.defineProperty(queue, 'submit', ownSubmit)
      else Reflect.deleteProperty(queue, 'submit')
    }
  }
}
self.onmessage = ({ data }: MessageEvent<GpuRequest>) => {
  const task = data.type === 'boot' ? start(data.base, data.embedding) : run(data.features)
  void task.catch((error: unknown) => {
    const text = error instanceof Error ? error.message : ''
    send({
      error: /memory|allocation/i.test(text) ? 'memory' : data.type === 'boot' ? 'unsupported' : 'failed',
    })
  })
}
