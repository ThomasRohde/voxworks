import { combine, rate, type AudioSource } from './audio.ts'
import type { Detected } from './asr.ts'
import type { Locale } from './languages.ts'

// Keep the first ambiguous vowel from setting the language for the whole call.
// This score comes from tinyLID's restricted candidate set, which may
// allocate probability to other languages as well. It is not word confidence.
export class LanguageGate {
  private last?: Locale
  private attempts = 0

  accept(result: Detected | null) {
    if (!result) {
      this.last = undefined
      this.attempts = 0
      return false
    }
    const agrees = this.last === result.language
    const first = !this.last
    this.last = result.language
    this.attempts++
    return result.probability >= (first ? 0.7 : 0.9) || agrees || this.attempts >= 3
  }
}

// A soft pause can be the middle of an accented sentence. Give a
// conflicting short vote one more look before changing the decoder.
export class BilingualGate {
  private previous?: Detected
  private tentative = false

  choose(
    result: Detected,
    length: number,
    final: boolean,
  ): { language: Locale; probability?: number } | undefined {
    const prior = this.previous
    const changed = prior && prior.language !== result.language
    if (!final && changed && result.probability < 0.9 && length < rate * 5.6) return
    // A weak reversal after a clear identification gets one continuation.
    // The opposing vote is not a probability for the language we keep.
    if (!final && changed && prior.probability >= 0.8 && result.probability < 0.7) {
      this.reset()
      this.tentative = true
      return { language: prior.language }
    }
    this.tentative = result.probability < 0.85 && (!prior || !!changed)
    this.previous = result
    return result
  }
  get needsConfirmation() {
    return this.tentative
  }
  reset() {
    this.previous = undefined
    this.tentative = false
  }
}

// A recording often starts quietly. Draining tinyasr at every short I/O read
// can discard the start of a sentence before the voice detector fires. Supply
// a full 20 s decoder window with lookahead, bounded even for long meetings.
export async function* fileWindows(source: AudioSource) {
  const capacity = rate * 24
  const parts: Float32Array[] = []
  let used = 0
  for await (const chunk of source.chunks()) {
    for (let i = 0; i < chunk.length;) {
      const n = Math.min(capacity - used, chunk.length - i)
      parts.push(chunk.subarray(i, i + n))
      i += n
      used += n
      if (used === capacity) {
        yield combine(parts)
        used = 0
        parts.length = 0
      }
    }
  }
  if (used) yield combine(parts)
}

// Scale only quiet recognition copies. Do not alter the original file, waveform
// or timestamps. Avoid amplifying digital silence and numerical residue.
export function fileSpeech(pcm: Float32Array) {
  let peak = 0
  for (const v of pcm) {
    peak = Math.max(peak, Math.abs(v))
    if (peak >= 0.002) return pcm
  }
  if (peak < 1 / 65536) return pcm
  const scale = Math.min(16, 0.012 / peak)
  return pcm.map((v) => v * scale)
}

// A presenter can join a call long after the recorder starts. Search forward
// through silence without dropping it from the real transcription timeline.
export async function identifyFile(
  source: AudioSource,
  detect: (sample: Float32Array) => Promise<Detected | null>,
  signal?: AbortSignal,
) {
  for await (const pcm of fileWindows(source)) {
    signal?.throwIfAborted()
    const result = await detect(fileSpeech(pcm))
    if (result) return result
  }
  return null
}
