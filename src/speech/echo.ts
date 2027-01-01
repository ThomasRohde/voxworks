import { rate } from '../../shared/audio.ts'

// A conservative guard for delayed digital copies in combined capture.
// Keep mixed/uncorrelated room speech. Browser acoustic cancellation and
// headphones remain useful for reverberant or non-linear speaker feedback.
export class EchoGuard {
  private lag = Math.round(0.32 * rate)
  private history = new Float32Array(this.lag + rate / 25)
  private previous = 0
  reset() {
    this.history.fill(0)
    this.previous = 0
  }
  clean(mic: Float32Array, shared: Float32Array) {
    if (mic.length !== shared.length || mic.length > rate / 25) throw Error('capture clock mismatch')
    const n = mic.length
    const history = this.history
    history.copyWithin(0, this.previous, this.lag + this.previous)
    this.previous = n
    history.set(shared, this.lag)
    if (n < 160) return false
    let micEnergy = 0
    for (let i = 0; i < n; ++i) micEnergy += mic[i] * mic[i]
    if (micEnergy < n * 1e-8) return false
    // First pass over all lags at sparse sample positions. Confirm the
    // strongest candidate using every sample before suppressing a packet.
    let best = 0,
      index = 0
    const step = Math.max(2, Math.floor(n / 64))
    let smallEnergy = 0
    for (let i = 0; i < n; i += step) smallEnergy += mic[i] * mic[i]
    for (let start = 0; start <= this.lag; start++) {
      let dot = 0,
        energy = 0
      for (let i = 0; i < n; i += step) {
        const x = history[start + i]
        dot += mic[i] * x
        energy += x * x
      }
      if (energy <= smallEnergy * 0.12) continue
      const sim = (dot * dot) / (energy * smallEnergy)
      if (sim > best) {
        best = sim
        index = start
      }
    }
    if (best < 0.6) return false
    let dot = 0,
      energy = 0
    for (let i = 0; i < n; i++) {
      const x = history[index + i]
      dot += mic[i] * x
      energy += x * x
    }
    if (energy <= micEnergy * 0.12 || dot * dot < 0.84 * energy * micEnergy) return false
    mic.fill(0)
    return true
  }
}
