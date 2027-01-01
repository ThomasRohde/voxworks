import {downmix} from './quality/channels.ts'
export const rate = 16000
// Sample indices use the 16 kHz recognition clock after resampling.
export type Span={from:number;to:number}
export function audioSpan(range:Span|undefined,length:number) {
  if(!range)return {from:0,to:length}
  const {from,to}=range
  if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<=from)
    throw new RangeError('Invalid audio range')
  return {from:Math.min(length,from),to:Math.min(length,to)}
}
export interface AudioSource {
  duration: number
  chunks: (span?:Span) => AsyncGenerator<Float32Array>
}
export function combine(chunks: Float32Array[]) {
  const result = new Float32Array(chunks.reduce((n, c) => n + c.length, 0))
  let index = 0
  for (const chunk of chunks) {
    result.set(chunk, index)
    index += chunk.length
  }
  return result
}
// Read PCM/float WAVE in short windows without a second full decoded copy. Includes extensible WAV.
export async function waveSource(input: Blob): Promise<AudioSource | null> {
  const header = await input.slice(0, 65536).arrayBuffer()
  const view = new DataView(header)
  const id = (offset: number) => String.fromCharCode(...new Uint8Array(header, offset, 4))
  if (header.byteLength < 44 || id(0) !== 'RIFF' || id(8) !== 'WAVE') return null
  let codec = 0,
    channels = 0,
    hz = 0,
    stride = 0,
    bits = 0,
    start = 0,
    bytes = 0
  for (let at = 12; at + 8 <= view.byteLength;) {
    const key = id(at),
      size = view.getUint32(at + 4, true)
    at += 8
    if (key === 'data') {
      start = at
      bytes = Math.min(size, input.size - start)
      break
    }
    if (key === 'fmt ' && size >= 16 && at + size <= view.byteLength) {
      codec = view.getUint16(at, true)
      if (codec === 65534 && size >= 40) codec = view.getUint16(at + 24, true)
      channels = view.getUint16(at + 2, true)
      hz = view.getUint32(at + 4, true)
      stride = view.getUint16(at + 12, true)
      bits = view.getUint16(at + 14, true)
    }
    at += size + (size & 1)
  }
  if (
    !start ||
    !bytes ||
    !channels ||
    channels > 16 ||
    hz < 8000 ||
    hz > 192000 ||
    stride !== (channels * bits) / 8 ||
    !((codec === 1 && [8, 16, 24, 32].includes(bits)) || (codec === 3 && bits === 32))
  )
    return null
  const frames = Math.floor(bytes / stride)
  const duration = frames / hz
  return {
    duration,
    async *chunks(span?:Span) {
      // Preserve the original downmix decision and fractional sample phase
      // at a seek point by reading the same two-second aligned blocks.
      const bounds=audioSpan(span,Math.floor(frames*rate/hz))
      const first=Math.floor(bounds.from/(2*rate))
      if(bounds.from>=bounds.to)return
      for (let base = first*hz*2; base < frames; base += hz * 2) {
        const offset=base/(hz*2)*2*rate
        if(offset>=bounds.to)break
        const count = Math.min(hz * 2, frames - base)
        const d = new DataView(
          await input.slice(start + base * stride, start + (base + count) * stride).arrayBuffer(),
        )
        const pcm = new Float32Array(Math.floor((count * rate) / hz))
        const read = (i: number) =>
          codec === 3
            ? d.getFloat32(i, true)
            : bits === 8
              ? (d.getUint8(i) - 128) / 128
              : bits === 16
                ? d.getInt16(i, true) / 32768
                : bits === 24
                  ? ((d.getInt16(i + 1, true) << 8) + d.getUint8(i)) / 8388608
                  : d.getInt32(i, true) / 2147483648
        const stereo=channels===2?new Float32Array(pcm.length):undefined
        for (let j = 0; j < pcm.length; j++) {
          const from = Math.floor((j * hz) / rate),
            to = Math.max(from + 1, Math.floor(((j + 1) * hz) / rate))
          let sum = 0
          if(stereo){
            let other=0
            for(let i=from*stride;i<to*stride;i+=stride){
              sum+=read(i)
              other+=read(i+bits/8)
            }
            pcm[j]=sum/(to-from)
            stereo[j]=other/(to-from)
          }else{
            for (let i = from * stride; i < to * stride; i += bits / 8) sum += read(i)
            pcm[j] = Math.max(-1, Math.min(1, sum / (channels * (to - from)))) || 0
          }
        }
        if (pcm.length) {
          const samples=stereo?downmix(pcm,stereo):pcm
          if(!span)yield samples
          else yield samples.slice(Math.max(0,bounds.from-offset),bounds.to-offset)
        }
      }
    },
  }
}
function wavHeader(length: number) {
  const header = new DataView(new ArrayBuffer(44))
  const ascii = (at: number, s: string) =>
    [...s].forEach((ch, i) => header.setUint8(at + i, ch.charCodeAt(0)))
  ascii(0, 'RIFF')
  header.setUint32(4, 36 + length, true)
  ascii(8, 'WAVEfmt ')
  header.setUint32(16, 16, true)
  header.setUint16(20, 1, true)
  header.setUint16(22, 1, true)
  header.setUint32(24, rate, true)
  header.setUint32(28, rate * 2, true)
  header.setUint16(32, 2, true)
  header.setUint16(34, 16, true)
  ascii(36, 'data')
  header.setUint32(40, length, true)
  return header.buffer
}

// Keep opted-in takes as encoded PCM, never as an array of every float packet.
// The display envelope coarsens as a take grows, keeping at most 2400 bins.
export class WaveRecording {
  private block = new Int16Array(rate * 4)
  private parts: Blob[] = []
  private used = 0
  private count = 0
  private stride = 32
  private peaks: number[] = []

  push(pcm: Float32Array) {
    for (let i = 0; i < pcm.length; i++) {
      const sample = pcm[i]
      this.block[this.used++] = Math.min(32767, Math.max(-32768, Math.round(sample * 32768)))
      if (this.used === this.block.length) this.flush()
      const at = Math.floor(this.count++ / this.stride)
      this.peaks[at] = Math.max(this.peaks[at] ?? 0, Math.abs(sample))
      if (this.count === this.stride * 2400) {
        for (let j = 0; j < 1200; j++) this.peaks[j] = Math.max(this.peaks[j * 2], this.peaks[j * 2 + 1])
        this.peaks.length = 1200
        this.stride *= 2
      }
    }
  }
  private flush() {
    if (!this.used) return
    this.parts.push(new Blob([this.block.subarray(0, this.used)]))
    this.used = 0
  }
  finish(previous?: { blob: Blob; peaks: number[] }) {
    this.flush()
    // Voxworks always writes the same 44-byte PCM header. Reuse an existing
    // take's payload without decoding the meeting again after a short addition.
    const prefix = previous ? [previous.blob.slice(44)] : []
    const oldBytes = prefix[0]?.size ?? 0
    const bytes = oldBytes + this.count * 2
    const blob = new Blob([wavHeader(bytes), ...prefix, ...this.parts], { type: 'audio/wav' })
    if (!previous) return { blob, peaks: this.peaks }
    const split = Math.round((1200 * oldBytes) / bytes)
    const resize = (peaks: number[], size: number) =>
      Array.from({ length: size }, (_, i) =>
        Math.max(
          0,
          ...peaks.slice(Math.floor((peaks.length * i) / size), Math.ceil((peaks.length * (i + 1)) / size)),
        ),
      )
    return { blob, peaks: [...resize(previous.peaks, split), ...resize(this.peaks, 1200 - split)] }
  }
}

export function wavBlob(chunks: Float32Array[]) {
  const recording = new WaveRecording()
  for (const chunk of chunks) recording.push(chunk)
  return recording.finish().blob
}
