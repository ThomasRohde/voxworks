export type Channel = 'mic' | 'shared' | 'file'
export type SpeakerTurn = {
  start: number
  end: number
  speaker: string
  source: Channel | 'manual'
  surface?: 'browser' | 'window' | 'monitor'
  uncertain?: boolean
  overlap?: boolean
  manual?: boolean
}
// Generated IDs and times only. No inference vectors, input names or audio in these messages.
export type SpeakerUpdate = {
  start: number
  end: number
  stableTo: number
  turns: SpeakerTurn[]
  final?: boolean
  aliases?: Record<string, string>
  gap?: number
}
export type PerformanceMode = 'auto' | 'gpu' | 'cpu'
export type FallbackReason =
  | 'blocked'
  | 'unsupported'
  | 'timeout'
  | 'lost'
  | 'memory'
  | 'slower'
  | 'precision'
  | 'busy'
  | 'unverified'
  | 'failed'
export type BackendStatus = {
  mode: PerformanceMode
  active: 'checking' | 'cpu' | 'gpu' | 'unavailable'
  reason?: FallbackReason
  adapter?: string
  cpuMs?: number
  gpuMs?: number
  warmupMs?: number
  initMs?: number
  parity?: number
  passes?: number
  dispatches?: number
  submits?: number
  recoveryMs?: number
}
export type SpeakerStats = {
  seconds: number
  windows: number
  cpuCalls: number
  gpuCalls: number
  gpuDispatches: number
  replays: number
  startupMs: number
  asrQueue: number
  peakAsrQueue: number
  queue: number
  backend: BackendStatus
  modelMs: number
  peakQueue: number
  dropped: number
  echoed: number
  peakProfiles: number
  durationMs: number
  firstLabelMs?: number
  firstSignal?: number
  finishMs?: number
}
export type SpeakerSource = Channel | 'both'
