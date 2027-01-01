// The WeSpeaker model takes 80 log-Mel powers, not audio. Use the Kaldi frame
// geometry of pyannote's wrapper, with snipped edges, no dither or energy bin.
// Sparse triangles and precomputed FFT indices keep the inner loop allocation free.
const n = 512
const width = 400
const hop = 160
const bins = 80
const reverse = Uint16Array.from({ length: n }, (_, i) => {
  let x = 0
  for (let b = 0; b < 9; ++b) {
    x = x * 2 + (i & 1)
    i >>= 1
  }
  return x
})
const cosine = Float64Array.from({ length: n / 2 }, (_, i) => Math.cos((-2 * Math.PI * i) / n))
const sine = Float64Array.from({ length: n / 2 }, (_, i) => Math.sin((-2 * Math.PI * i) / n))
const hamming = Float64Array.from(
  { length: width },
  (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (width - 1)),
)
const mel = (hz: number) => Math.log1p(hz / 700)
const step = (mel(8000) - mel(20)) / (bins + 1)
const filters = Array.from({ length: bins }, (_, i) => {
  const centre = mel(20) + (i + 1) * step
  const weights = []
  let from = 0
  for (let j = 0; j < n / 2; j++) {
    const coefficient = 1 - Math.abs(mel((16000 * j) / n) - centre) / step
    if (coefficient <= 0) continue
    if (!weights.length) from = j
    weights.push(coefficient)
  }
  return { from, weights: Float64Array.from(weights) }
})

function spectrum(pcm: Float32Array, offset: number, x: Float64Array, y: Float64Array) {
  let mean = 0
  for (let i = 0; i < width; i++) mean += pcm[offset + i]
  mean /= width
  let last = pcm[offset] - mean
  x.fill(0)
  y.fill(0)
  for (let i = 0; i < width; ++i) {
    const sample = pcm[offset + i] - mean
    x[reverse[i]] = (sample - 0.97 * last) * hamming[i] * 32768
    last = sample
  }
  for (let size = 2; size <= n; size *= 2) {
    const stride = n / size
    const half = size / 2
    for (let row = 0; row < n; row += size) {
      for (let j = 0; j < half; ++j) {
        const a = row + j
        const b = a + half
        const c = cosine[j * stride]
        const s = sine[j * stride]
        const re = x[b] * c - y[b] * s
        const im = x[b] * s + y[b] * c
        x[b] = x[a] - re
        y[b] = y[a] - im
        x[a] += re
        y[a] += im
      }
    }
  }
  for (let i = 0; i < n / 2; i++) x[i] = x[i] * x[i] + y[i] * y[i]
}

export function fbank(pcm: Float32Array, rows: number[]) {
  const x = new Float64Array(n)
  const y = new Float64Array(n)
  const sums = new Float64Array(bins)
  const out = new Float32Array(rows.length * bins)
  for (let t = 0; t < rows.length; ++t) {
    spectrum(pcm, rows[t] * hop, x, y)
    for (let i = 0; i < bins; ++i) {
      const { from, weights } = filters[i]
      let power = 0
      for (let j = 0; j < weights.length; ++j) power += weights[j] * x[from + j]
      const v = Math.log(Math.max(power, 2 ** -23))
      out[t * bins + i] = v
      sums[i] += v
    }
  }
  for (let i = 0; i < out.length; i++) out[i] -= sums[i % bins] / rows.length
  return out
}
