import { rate, waveSource, type AudioSource } from '../../shared/audio.ts'
import { getAudio } from '../platform/service.ts'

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
      async *chunks() {
        for (let i = 0; i < decoded.length; i += 2 * rate) {
          const chunk = new Float32Array(Math.min(decoded.length - i, 2 * rate))
          for (const channel of channels)
            for (let k = 0; k < chunk.length; k++) chunk[k] += channel[i + k] / channels.length
          yield chunk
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
  onPCM: (pcm: Float32Array, levels: InputLevels) => void,
  onEnd: (reason: EndReason) => void,
  onMicRequest: () => void,
) {
  // Keep the browser's native capture clock. The worklet converts to the model rate.
  const context = new AudioContext({ latencyHint: 'interactive' })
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
      channelCount: 1,
      channelCountMode: 'explicit',
      numberOfOutputs: 0,
    })
    sink.onprocessorerror = () => ended('audioError')
    let complete: () => void = () => {}
    function connect(track?: MediaStreamTrack) {
      if (!track) return () => 0
      const source = context.createMediaStreamSource(new MediaStream([track]))
      connections.push(source)
      if (input !== 'both') {
        source.connect(sink)
        return () => 0
      }
      // Sum at a common clock, with headroom for simultaneous speakers.
      // No node connects to the audio output, avoiding a playback feedback loop.
      const level = context.createAnalyser()
      const attenuate = context.createGain()
      attenuate.gain.value = 0.5
      source.connect(level).connect(attenuate).connect(sink)
      connections.push(level, attenuate)
      const window = new Float32Array(level.fftSize)
      return () => {
        level.getFloatTimeDomainData(window)
        return maxLevel(window)
      }
    }
    const micLevel = connect(mic)
    const systemLevel = connect(shared)
    sink.port.onmessage = ({ data }) => {
      if (data) onPCM(data, { mic: micLevel(), system: systemLevel() })
      else complete()
    }
    return {
      label: mic?.label,
      surface,
      muteMic: (mute: boolean) => {
        if (mic && shared) mic.enabled = !mute
      },
      pause: (paused: boolean) => sink.port.postMessage(paused ? 'pause' : 'resume'),
      stop: async () => {
        stopInputs()
        await new Promise<void>((resolve) => {
          complete = resolve
          sink.port.postMessage('stop')
          setTimeout(resolve, 200)
        })
        sink.port.close()
        release()
      },
    }
  } catch (e) {
    release()
    throw e
  }
}
