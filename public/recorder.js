// Run Web Audio at the device rate. Only the recognizer and saved WAV use 16 kHz.
// A bank of fractional-delay low-pass filters removes aliasing when downsampling.
// Carry the integer clock and input history across arbitrary render quantum sizes.
const rate = 16000
const phases = 128
const taps = 2 * Math.ceil(8 * Math.max(1, sampleRate / rate))
function coefficients(phase) {
  const cutoff = 0.88 * Math.min(1, rate / sampleRate)
  const filter = new Float32Array(taps)
  let sum = 0
  for (let i = 0; i < taps; i++) {
    const x = i - (taps / 2 - 1 + phase / phases)
    const sinc = x === 0 ? cutoff : Math.sin(Math.PI * x * cutoff) / (Math.PI * x)
    const window = 0.5 + 0.5 * Math.cos((2 * Math.PI * x) / taps)
    sum += filter[i] = sinc * window
  }
  for (let i = 0; i < taps; i++) filter[i] /= sum
  return filter
}
const filters = sampleRate === rate ? null : Array.from({ length: phases }, (_, i) => coefficients(i))

class Recorder extends AudioWorkletProcessor {
  constructor() {
    super()
    this.frames = new Float32Array(rate / 25) // 40 ms
    this.used = 0
    this.history = new Float32Array(2 * taps)
    this.head = 0
    this.phase = 0
    this.paused = false
    this.port.onmessage = ({ data }) => {
      if (data !== 'resume') {
        this.flush()
        this.history.fill(0)
        this.phase = 0
      }
      this.paused = data !== 'resume'
      if (data === 'stop') this.port.postMessage(null)
    }
  }
  flush() {
    if (!this.used) return
    const packet = this.frames.slice(0, this.used)
    this.port.postMessage(packet, [packet.buffer])
    this.used = 0
  }
  emit(value) {
    this.frames[this.used++] = value
    if (this.used === this.frames.length) this.flush()
  }
  process(inputs) {
    const mono = inputs[0]?.[0]
    if (!mono || this.paused) return true
    if (!filters) {
      for (let i = 0; i < mono.length; i++) this.emit(mono[i])
      return true
    }
    const history = this.history
    for (let i = 0; i < mono.length; i++) {
      // Mirror the circular buffer to keep each convolution contiguous.
      if (--this.head < 0) this.head = taps - 1
      history[this.head] = history[this.head + taps] = mono[i]
      this.phase += rate
      while (this.phase >= sampleRate) {
        this.phase -= sampleRate
        const filter = filters[Math.floor((this.phase * phases) / rate)]
        let value = 0
        for (let k = 0; k < taps; k++) value += history[this.head + k] * filter[k]
        this.emit(value)
      }
    }
    return true
  }
}
registerProcessor('voxworks-recorder', Recorder)
