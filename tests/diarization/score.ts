// Time-domain DER, measured at 10 ms frame centres. All matching is within
// the recording. No speaker mapping or speaker count enters the recognizer.
export type Span = { start: number; end: number; speaker: string }
export type Reference = {
  id: string
  source: string
  seconds: number
  turns: Span[]
  sha256: string
  split: string
}
const unknown = (id: string) => id.endsWith('-unknown')
export const ids = (turns: Span[]) => [...new Set(turns.map((t) => t.speaker))]
function grid(seconds: number, turns: Span[]) {
  const frames = Array.from({ length: Math.round(seconds * 100) }, () => [] as string[])
  for (const t of turns) {
    const from = Math.max(0, Math.ceil(t.start * 100 - 0.5))
    const until = Math.min(frames.length, Math.ceil(t.end * 100 - 0.5))
    for (let i = from; i < until; i++) if (!frames[i].includes(t.speaker)) frames[i].push(t.speaker)
  }
  return frames
}
export function activityChange(seconds: number, a: Span[], b: Span[]) {
  const live = grid(seconds, a),
    final = grid(seconds, b)
  let common = 0,
    changed = 0,
    any = 0,
    different = 0
  for (let i = 0; i < live.length; i++) {
    const x = live[i],
      y = final[i]
    if (x.length || y.length) any++
    if (x.length !== y.length || x.some((id) => !y.includes(id))) different++
    if (x.length === 1 && y.length === 1) {
      common++
      if (x[0] !== y[0]) changed++
    }
  }
  return { common, changed, any, different }
}
// Exact maximum-weight one-to-one assignment via dynamic programming over
// the (small) reference set. Unresolved voice labels get no matching credit.
export function maximum(overlap: number[][], n: number) {
  if (n > 16) throw Error('Use at most 16 reference speakers in this test scorer')
  const dp = new Float64Array(1 << n)
  for (const row of overlap) {
    for (let mask = dp.length - 1; mask >= 0; --mask) {
      for (let j = 0; j < n; ++j)
        if (!(mask & (1 << j))) {
          const to = mask | (1 << j)
          dp[to] = Math.max(dp[to], dp[mask] + row[j])
        }
    }
  }
  return dp[dp.length - 1]
}

export function score(reference: Reference, hypothesis: Span[], collar = 0.25, includeOverlap = true) {
  const refs = ids(reference.turns),
    hyps = ids(hypothesis).filter((id) => !unknown(id))
  const matrix = hyps.map(() => refs.map(() => 0))
  const ref = grid(reference.seconds, reference.turns),
    hyp = grid(reference.seconds, hypothesis)
  const skip = new Uint8Array(ref.length)
  for (const r of reference.turns)
    for (const t of [r.start, r.end]) {
      skip.fill(
        1,
        Math.max(0, Math.ceil((t - collar) * 100 - 0.5)),
        Math.max(0, Math.ceil((t + collar) * 100 - 0.5)),
      )
    }
  let miss = 0,
    fa = 0,
    paired = 0,
    den = 0,
    overlap = 0,
    scored = 0
  for (let i = 0; i < ref.length; i++) {
    const a = ref[i],
      b = hyp[i]
    if (skip[i] || (!includeOverlap && a.length > 1)) continue
    scored++
    if (a.length > 1) overlap++
    miss += Math.max(0, a.length - b.length)
    fa += Math.max(0, b.length - a.length)
    den += a.length
    paired += Math.min(a.length, b.length)
    for (const id of b) if (!unknown(id)) for (const r of a) matrix[hyps.indexOf(id)][refs.indexOf(r)]++
  }
  const confusion = paired - maximum(matrix, refs.length)
  const der = den ? (miss + fa + confusion) / den : null
  return { der, den, miss, fa, confusion, scored, overlap, reference: refs.length, detected: hyps.length }
}
export type Metrics = ReturnType<typeof score>
export function aggregate(all: Metrics[]) {
  const sum = (key: keyof Metrics) => all.reduce((acc, m) => acc + (m[key] || 0), 0)
  const den = sum('den'),
    miss = sum('miss'),
    fa = sum('fa'),
    confusion = sum('confusion')
  return {
    der: den ? (miss + fa + confusion) / den : null,
    den,
    miss,
    fa,
    confusion,
    overlap: sum('overlap'),
    scored: sum('scored'),
  }
}
