// A distant participant can be many dB below another voice on the SAME
// microphone. The segmenter's normalization spans the entire rolling window.
// Balance only sustained, varying low-level passages in that window. Use one
// gain for a passage to preserve its dynamics. No extra lookahead or change
// to the recording, recognizer, echo path or speaker embedding features.
const block = 1600 // 100 ms
const floor = 0.00015
export function segmentationSignal(pcm: Float32Array) {
  const peaks = new Float32Array(Math.ceil(pcm.length / block))
  let highest = 0
  for (let i = 0; i < peaks.length; i++) {
    let high = 0
    const end = Math.min((i + 1) * block, pcm.length)
    for (let j = i * block; j < end; j++) high = Math.max(high, Math.abs(pcm[j]))
    highest = Math.max(highest, high)
    peaks[i] = high
  }
  if (highest < 0.02) return pcm
  // Ignore a lone transient. Require several loud frames and a sustained dip
  // of over 36 dB. A low-level constant signal doesn't qualify.
  let strong = 0
  for (const p of peaks) if (p >= highest / 4) strong++
  if (strong < 3) return pcm
  const soft = highest / 64
  let out: Float32Array | undefined
  for (let i = 0; i < peaks.length;) {
    if (peaks[i] >= soft) {
      i++
      continue
    }
    const start = i
    let high = 0,
      low = Infinity,
      active = 0
    while (i < peaks.length && peaks[i] < soft) {
      const p = peaks[i++]
      if (p >= floor) {
        high = Math.max(high, p)
        low = Math.min(low, p)
        active++
      }
    }
    if (active < 20 || high < 4 * low) continue
    const gain = Math.min(32, highest / (6 * high))
    const end = Math.min(pcm.length, i * block)
    out ??= pcm.slice()
    for (let j = start * block; j < end; j++) {
      const mix = Math.min(1, (j - start * block) / 320, (end - 1 - j) / 320)
      out[j] = pcm[j] * (1 + mix * (gain - 1))
    }
  }
  return out ?? pcm
}
