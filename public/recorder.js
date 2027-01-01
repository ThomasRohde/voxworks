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
  constructor(options) {
    super()
    // A single phase accumulator for both sources. A missing or muted lane is
    // rendered as silence and never shortens the other lane's time base.
    this.dual = options?.numberOfInputs === 2
    this.stereo = options?.processorOptions?.stereo === true
    this.clearPower()
    this.frames = new Float32Array(rate / 25) // 40 ms
    this.shared = this.dual ? new Float32Array(this.frames.length) : null
    this.used = 0
    this.history = new Float32Array(2 * taps)
    this.other = this.dual ? new Float32Array(2 * taps) : null
    this.head = 0
    this.phase = 0
    this.paused = false
    this.port.onmessage = ({ data }) => {
      if (data !== 'resume') {
        this.flush()
        this.history.fill(0)
        this.other?.fill(0)
        this.clearPower()
        this.phase = 0
      }
      this.paused = data !== 'resume'
      if (data === 'stop') this.port.postMessage(null)
    }
  }
  flush() {
    if (!this.used) return
    const packet = this.frames.slice(0, this.used)
    if (this.dual) {
      const second = this.shared.slice(0, this.used)
      this.port.postMessage([packet, second], [packet.buffer, second.buffer])
    } else this.port.postMessage(packet, [packet.buffer])
    this.used = 0
  }
  emit(value, second) {
    if (this.dual) this.shared[this.used] = second
    this.frames[this.used++] = value
    if (this.used === this.frames.length) this.flush()
  }
  clearPower() {
    this.ll = this.lr = this.rr = this.badLeft = this.badRight = 0
    this.left = this.right = 0.5
  }
  // Inspect the approved tab before a mono mix can cancel opposite signals.
  // Keep ~80 ms of running power and clip counts, never previous audio blocks.
  // A single channel is not evidence that there is a single speaker.
  stereoGains(l, r) {
    if (!r || r.length !== l?.length) {
      this.clearPower()
      this.left = 1
      this.right = 0
      return
    }
    const fall = Math.exp(-l.length / (0.08 * sampleRate))
    let ll = this.ll * fall, lr = this.lr * fall, rr = this.rr * fall
    let badLeft = this.badLeft * fall, badRight = this.badRight * fall
    for (let i=0; i<l.length; i++) {
      const a = l[i], b = r[i]
      ll += a*a
      lr += a*b
      rr += b*b
      if (Math.abs(a)>=0.999) badLeft++
      if (Math.abs(b)>=0.999) badRight++
    }
    this.ll = ll
    this.lr = lr
    this.rr = rr
    this.badLeft = badLeft
    this.badRight = badRight
    const scale = Math.sqrt(ll*rr)
    const limit = Math.max(2, 0.00032 * sampleRate)
    let left = 0.5, right = 0.5
    if (ll > rr*10000) { left=1; right=0 }
    else if (rr > ll*10000) { left=0; right=1 }
    else if (lr < -0.95 * scale) {
      const useRight = rr>ll*100 || badLeft>limit && badLeft>6*badRight
      left=useRight?0:1
      right=useRight?-1:0
    } else if (lr > 0.94 * scale) {
      if (badLeft>limit && badLeft>6*badRight && rr>0.01*ll) { left=0; right=1 }
      else if (badRight>limit && badRight>6*badLeft && ll>0.01*rr) { left=1; right=0 }
    }
    this.left = left
    this.right = right
  }
  process(inputs) {
    if (this.paused) return true
    const mono = inputs[0]?.[0]
    const shared = inputs[1]?.[0]
    const count = mono?.length || shared?.length || 0
    const right = this.stereo && inputs[this.dual?1:0]?.[1]
    if (this.stereo) this.stereoGains(this.dual?shared:mono,right)
    const micRight = this.dual && inputs[0]?.[1]
    const firstGain = micRight ? .5 : right && !this.dual ? this.left : 1
    const secondGain = right && this.dual ? this.left : 1
    const firstOther = micRight || (!this.dual && right)
    const firstMix = micRight ? .5 : this.right
    const sharedOther = this.dual && right
    // Keep both lanes on the original integer input clock. No allocations
    // inside the per-sample or fractional delay loops.

    const history = this.history,
      other = this.other
    for (let i = 0; i < count; i++) {
      const firstSample = (mono?.[i] ?? 0)*firstGain + (firstOther ? firstOther[i]*firstMix : 0)
      const secondSample = (shared?.[i] ?? 0)*secondGain + (sharedOther ? sharedOther[i]*this.right : 0)
      if (!filters) {
        this.emit(firstSample,secondSample)
        continue
      }
      if (--this.head < 0) this.head = taps - 1
      history[this.head] = history[this.head + taps] = firstSample
      if (other) other[this.head] = other[this.head + taps] = secondSample
      this.phase += rate
      while (this.phase >= sampleRate) {
        this.phase -= sampleRate
        const filter = filters[Math.floor((this.phase * phases) / rate)]
        let value = 0,
          second = 0
        for (let k = 0; k < taps; k++) {
          value += history[this.head + k] * filter[k]
          if (other) second += other[this.head + k] * filter[k]
        }
        this.emit(value, second)
      }
    }
    return true
  }
}
registerProcessor('voxworks-recorder', Recorder)
