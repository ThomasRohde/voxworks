import {downmix} from '../../shared/quality/channels.ts'
import { rate, waveSource, audioSpan, type Span, type AudioSource } from '../../shared/audio.ts'
import { getAudio } from '../platform/service.ts'
import { EchoGuard } from './echo.ts'

export async function decode(input: Blob): Promise<AudioSource> {
  const wave = await waveSource(input)
  if (wave) return wave
  // decodeAudioData needs the complete compressed buffer. Do not silently try to decode huge videos.
  if (input.size > 256 * 1024 * 1024) throw new Error('largeMedia')
  const context = new OfflineAudioContext(1, 1, rate)
  try {
    const decoded = await context.decodeAudioData(await input.arrayBuffer())
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i))
    return {
      duration: decoded.duration,
      async *chunks(span?:Span) {
        const bounds=audioSpan(span,decoded.length)
        if(bounds.from>=bounds.to)return
        for (let i = Math.floor(bounds.from/(2*rate))*2*rate; i < bounds.to; i += 2 * rate) {
          const select=(c:Float32Array)=>span?c.slice(Math.max(0,bounds.from-i),bounds.to-i):c
          if(channels.length===2){
            const end=Math.min(decoded.length,i+2*rate)
            yield select(downmix(channels[0].subarray(i,end),channels[1].subarray(i,end)))
            continue
          }
          const chunk = new Float32Array(Math.min(decoded.length - i, 2 * rate))
          for (const channel of channels)
            for (let k = 0; k < chunk.length; k++) chunk[k] += channel[i + k] / channels.length
          yield select(chunk)
        }
      },
    }
  } catch {
    throw new Error('unsupported')
  }
}
export function maxLevel(chunk: Float32Array) {
  let peak = 0
  for (const value of chunk) peak = Math.max(peak, Math.abs(value))
  return peak
}
// A short fixed-width envelope, including for multi-hour WAV recordings.
export function addPeaks(peaks: number[], pcm: Float32Array, base: number, total: number) {
  const step = Math.max(1, Math.floor(total / peaks.length))
  for (let i = 0; i < pcm.length;) {
    const pos = Math.min(peaks.length - 1, Math.floor((i + base) / step))
    const end = Math.min(pcm.length, i + step - ((i + base) % step))
    peaks[pos] = Math.max(peaks[pos], maxLevel(pcm.subarray(i, end)))
    i = end
  }
}
export type Playback = { blob: Blob; peaks: number[]; duration: number; offset: number; unsaved?: boolean }
const media = new Map<string, Playback>()
export function forget(id: string) {
  media.delete(id)
}
export function rememberAudio(id: string, p: Playback) {
  media.set(id, p)
}
export async function playback(id: string, audioId?: string, offset = 0): Promise<Playback | undefined> {
  const ready = media.get(id)
  if (ready || !audioId) return ready
  const blob = await getAudio(audioId)
  if (!blob) return
  const source = await decode(blob)
  const peaks = Array<number>(1200).fill(0)
  let n = 0
  for await (const c of source.chunks()) {
    addPeaks(peaks, c, n, source.duration * rate)
    n += c.length
  }
  const result = { blob, peaks, duration: source.duration, offset }
  media.set(id, result)
  return result
}
export type AudioInput = 'mic' | 'system' | 'both'
export type InputLevels = { mic: number; system: number }
export type SourceFrame = { first: Float32Array; second?: Float32Array; echo: boolean }
export type EndReason = 'device' | 'shareEnded' | 'audioError'
export function canShareAudio() {
  return typeof navigator.mediaDevices?.getDisplayMedia === 'function'
}
const sharedErrors = new Set([
  'device',
  'shareUnsupported',
  'shareDenied',
  'shareSilent',
  'shareEnded',
  'shareFailed',
  'audioError',
])
export function captureFailure(error: unknown) {
  if (error instanceof Error && sharedErrors.has(error.message)) return error.message
  const name = error instanceof Error ? error.name : ''
  if (['NotAllowedError', 'SecurityError'].includes(name)) return 'permission'
  if (['NotFoundError', 'OverconstrainedError', 'NotReadableError'].includes(name)) return 'device'
  return 'micError'
}

// Browser capture always presents a chooser. No desktop source is remembered,
// and the browser is free to offer only a subset of the requested surfaces.
async function requestSharedAudio() {
  if (!canShareAudio()) throw new Error('shareUnsupported')
  try {
    const options = {
      video: { frameRate: { ideal: 1 } },
      audio: {
        suppressLocalAudioPlayback: false,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      selfBrowserSurface: 'exclude',
      systemAudio: 'include',
      windowAudio: 'window',
      surfaceSwitching: 'exclude',
    } as const
    return await navigator.mediaDevices.getDisplayMedia(options)
  } catch (e) {
    const name = e instanceof Error ? e.name : ''
    if (['NotAllowedError', 'AbortError', 'SecurityError'].includes(name)) throw new Error('shareDenied')
    if (name === 'NotSupportedError') throw new Error('shareUnsupported')
    throw new Error('shareFailed')
  }
}

export async function capture(
  { input, deviceId, voiceFocus }: { input: AudioInput; deviceId: string; voiceFocus: boolean },
  signal: AbortSignal,
  onPCM: (pcm: Float32Array, levels: InputLevels, sources: SourceFrame) => void,
  onEnd: (reason: EndReason) => void,
  onMicRequest: () => void,
) {
  // Give the recorder some scheduling margin under concurrent CPU work.
  // This is a latency hint only. Use the actual clock and native sample
  // rate. Never manufacture packets to make wall time and audio agree.
  const context = new AudioContext({ latencyHint: 0.05 })
  const tracks = new Set<MediaStreamTrack>()
  const connections: AudioNode[] = []
  let mic: MediaStreamTrack | undefined
  let shared: MediaStreamTrack | undefined
  let ending = false
  let surface = ''
  const stopInputs = () => {
    ending = true
    tracks.forEach((t) => {
      t.onended = null
      t.stop()
    })
  }
  const release = () => {
    stopInputs()
    connections.forEach((n) => n.disconnect())
    if (context.state !== 'closed') void context.close().catch(() => {})
  }
  const ended = (reason: EndReason) => {
    if (ending || signal.aborted) return
    // Stop the other source too, even if a permission prompt is still open.
    stopInputs()
    onEnd(reason)
  }
  function accept(stream: MediaStream, fromShare: boolean) {
    // Register late permissions before checking cancellation so all tracks
    // are released even if the user cancelled while the picker was open.
    for (const track of stream.getTracks()) tracks.add(track)
    signal.throwIfAborted()
    const audio = stream.getAudioTracks().find((t) => t.readyState === 'live')
    if (fromShare) {
      surface = stream.getVideoTracks()[0]?.getSettings().displaySurface ?? ''
      for (const video of stream.getVideoTracks()) video.stop()
    }
    if (!audio || audio.readyState !== 'live') throw new Error(fromShare ? 'shareSilent' : 'device')
    audio.onended = () => ended(fromShare ? 'shareEnded' : 'device')
    return audio
  }
  signal.addEventListener('abort', release, { once: true })
  try {
    signal.throwIfAborted()
    // Both operations must begin in the Record gesture. Ask for the share first
    // so cancelling or omitting its audio can never silently open the mic.
    const pending = context.resume().then(
      () => true,
      () => false,
    )
    if (input !== 'mic') shared = accept(await requestSharedAudio(), true)
    if (input !== 'system') {
      if (!navigator.mediaDevices?.getUserMedia)
        throw new DOMException('Microphone unavailable', 'NotAllowedError')
      onMicRequest()
      mic = accept(
        await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: deviceId ? { exact: deviceId } : undefined,
            channelCount: { ideal: 1 },
            echoCancellation: { ideal: voiceFocus },
            noiseSuppression: { ideal: voiceFocus },
            autoGainControl: { ideal: voiceFocus },
          },
        }),
        false,
      )
    }
    if (!(await pending)) throw new Error('audioError')
    signal.throwIfAborted()
    await context.audioWorklet.addModule('./recorder.js')
    signal.throwIfAborted()
    const sink = new AudioWorkletNode(context, 'voxworks-recorder', {
      // Web Audio would otherwise destroy opposite-phase speech before
      // our processor can inspect either side of the approved share.
      channelCount: shared ? 2 : 1,
      processorOptions: { stereo: !!shared },
      channelCountMode: 'explicit',
      numberOfInputs: input === 'both' ? 2 : 1,
      numberOfOutputs: 0,
    })
    sink.onprocessorerror = () => ended('audioError')
    let complete: () => void = () => {}
    const guard = input === 'both' ? new EchoGuard() : undefined
    function connect(track: MediaStreamTrack | undefined, index: number) {
      if (!track) return
      const source = context.createMediaStreamSource(new MediaStream([track]))
      connections[index] = source
      source.connect(sink, 0, index)
    }
    connect(mic, 0)
    connect(shared, input === 'both' ? 1 : 0)
    sink.port.onmessage = ({ data }) => {
      if (!data) return complete()
      if (Array.isArray(data)) {
        const [first, second] = data as [Float32Array, Float32Array]
        const echo = guard!.clean(first, second)
        const mix = new Float32Array(first.length)
        for (let i = 0; i < mix.length; i++) mix[i] = (first[i] + second[i]) * 0.5
        onPCM(mix, { mic: maxLevel(first), system: maxLevel(second) }, { first, second, echo })
      } else {
        const level = maxLevel(data)
        onPCM(data, { mic: mic ? level : 0, system: shared ? level : 0 }, { first: data, echo: false })
      }
    }
    let paused = false
    let micMuted = false
    // A discontinuous MediaStream in Chromium can emit its buffered tail
    // with the next sound, even after disabled frames. Recreate only the
    // Web Audio input node on re-enable, retaining the approved track and
    // the shared recorder clock. Never re-prompt or substitute an input.
    function setTrack(track: MediaStreamTrack | undefined, index: number, enabled: boolean) {
      if (!track || track.enabled === enabled || track.readyState !== 'live') return
      if (!enabled) {
        track.enabled = false
        return
      }
      connections[index].disconnect()
      track.enabled = true
      connect(track, index)
    }
    function enableTracks() {
      if (ending || signal.aborted) return
      try {
        setTrack(mic, 0, !paused && !micMuted)
        setTrack(shared, input === 'both' ? 1 : 0, !paused)
      } catch {
        stopInputs()
        queueMicrotask(() => onEnd('audioError'))
      }
    }
    return {
      label: mic?.label,
      surface,
      muteMic: (mute: boolean) => {
        if (!mic || !shared) return
        micMuted = mute
        enableTracks()
      },
      pause: (next: boolean) => {
        paused = next
        enableTracks()
        guard?.reset()
        sink.port.postMessage(paused ? 'pause' : 'resume')
      },
      stop: async () => {
        stopInputs()
        await new Promise<void>((resolve) => {
          complete = resolve
          sink.port.postMessage('stop')
          setTimeout(resolve, 200)
        })
        guard?.reset()
        sink.port.close()
        release()
      },
    }
  } catch (e) {
    release()
    throw e
  }
}
