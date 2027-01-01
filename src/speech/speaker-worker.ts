import { SpeakerModels } from '../../shared/speakers/inference.ts'
import { OnlineDiarizer } from '../../shared/speakers/stream.ts'
import type {
  BackendStatus,
  PerformanceMode,
  SpeakerSource,
  SpeakerUpdate,
} from '../../shared/speakers/types.ts'
import { Acceleration } from './acceleration.ts'
import { assets } from './speaker-assets.ts'

export type Request =
  | { type: 'init'; base: string; source: SpeakerSource; mode: PerformanceMode }
  | { type: 'load'; asr: number; lag: number }
  | { type: 'feed'; offset: number; first: Float32Array; second?: Float32Array }
  | { type: 'stop'; offset: number }
export type Response =
  | { type: 'status'; backend: BackendStatus }
  | { type: 'patch'; patch: SpeakerUpdate }
  | { type: 'failed' }
  | {
      type: 'ack'
      finished: boolean
      position: number
      windows: number
      modelMs: number
      peakProfiles: number
      cpuCalls: number
      gpuCalls: number
      gpuDispatches: number
      replays: number
    }

const send = (event: Response) => self.postMessage(event)
let models: SpeakerModels, stream: OnlineDiarizer, accel: Acceleration
let modelMs = 0,
  peakProfiles = 0,
  overloaded = false,
  live = true
async function handle(request: Exclude<Request, { type: 'load' }>) {
  let finished = false
  if (request.type === 'init') {
    const { base, source, mode } = request
    live = source !== 'file'
    const { get, runtime } = assets(base)
    const [cpu, segmentation, embedding] = await Promise.all([
      runtime(false),
      get('segmentation-3.0.onnx'),
      get('embedding-resnet34.onnx'),
    ])
    models = await SpeakerModels.create(cpu.ort, cpu.modules, cpu.bytes, segmentation, embedding)
    accel = new Acceleration(
      mode,
      (backend) => send({ type: 'status', backend }),
      () => overloaded,
    )
    models.accelerate = (features, run) => accel.embed(features, run)
    stream = new OnlineDiarizer(models, source, (patch) => {
      peakProfiles = Math.max(peakProfiles, stream.profiles)
      send({ type: 'patch', patch })
    })
    accel.startProbe(base, embedding)
  } else {
    const t = performance.now()
    if (request.type === 'feed') {
      try {
        await stream.feed(request.offset, request.first, request.second)
        await accel.calibrate(models, live)
      } finally {
        request.first.fill(0)
        request.second?.fill(0)
      }
    } else {
      // Account for even a final dropped interval with no subsequent packet.
      if (stream.position < request.offset)
        await stream.feed(request.offset, new Float32Array(), new Float32Array())
      await stream.finish()
      accel.finish()
      await models.close()
      finished = true
    }
    modelMs += performance.now() - t
  }
  send({
    type: 'ack',
    finished,
    position: stream.position,
    windows: stream.windows,
    modelMs,
    peakProfiles,
    cpuCalls: accel.cpuCalls,
    gpuCalls: accel.gpuCalls,
    gpuDispatches: accel.gpuDispatches,
    replays: accel.replays,
  })
}
self.onmessage = ({ data }: MessageEvent<Request>) => {
  if (data.type === 'load') {
    overloaded = live && (data.asr > 1.5 || data.lag > 3.5)
    return
  }
  // The client sends exactly one inference request at a time.
  void handle(data).catch(() => {
    stream?.clear()
    accel?.close()
    send({ type: 'failed' })
  })
}
