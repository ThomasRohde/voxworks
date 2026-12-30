import { rate } from '../../shared/audio.ts'

// A meter measures amplitude, not intelligibility. A level above this floor
// includes music and noise. Never treat it as a decision by the speech model.
export const signalFloor = 1 / 65536

// Quiet microphones can produce intelligible speech below Silero's operating
// range. Lift only the recognizer copy, leaving the meter and retained WAV raw.
export class SpeechGain {
  private envelope = 0
  private previous = 1

  process(pcm: Float32Array, peak: number) {
    // Follow rising peaks immediately, then decay over 1.2 s so individual
    // pauses between syllables don't cause large changes in background level.
    this.envelope = Math.max(peak, this.envelope * Math.exp(-pcm.length / (1.2 * rate)))
    const gain = Math.min(16, Math.max(1, 0.012 / this.envelope))
    const start = Math.min(this.previous, gain)
    this.previous = gain
    if (!peak || gain === 1) return pcm
    const step = (gain - start) / pcm.length
    const copy = new Float32Array(pcm.length)
    for (let i = 0; i < pcm.length; i++) copy[i] = pcm[i] * (start + (i + 1) * step)
    return copy
  }
}
