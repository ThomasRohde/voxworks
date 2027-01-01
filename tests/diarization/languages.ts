import assert from 'node:assert/strict'
import type { Reference } from './score.ts'

// The schedule is available to the scorer only, after Stop. A correct
// decoder does not imply a correct transcript. Each 10 ms speech frame
// counts once, including simultaneous speech in the same language.
type Part = string | [string, number, number, string]
type Activation = { lang: string; selectedAt: number; voiceAt?: number }
export function languageCheck(ref: Reference, starts: Activation[], offset: number) {
  const { parts } = ref as Reference & { parts?: Part[] }
  assert(parts?.length && starts.length)
  const speech = new Uint8Array(Math.round(ref.seconds * 100))
  for (const t of ref.turns)
    speech.fill(1, Math.max(0, Math.ceil(t.start * 100 - 0.5)), Math.ceil(t.end * 100 - 0.5))
  const sessions = starts.filter((s) => s.voiceAt !== undefined)
  let begin = 0,
    cursor = 0
  const byPart = parts.map((p, i) => {
    const name = typeof p === 'string' ? p : p[0]
    const length = typeof p === 'string' ? 90 : (p[2] - p[1]) / 16000
    const end = begin + length
    const lang = name.endsWith('-da') ? 'da-DK' : name.endsWith('-en') ? 'en-GB' : null
    assert(lang)
    let scored = 0,
      matched = 0,
      delay: number | null = null,
      first: number | undefined
    for (let k = Math.round(begin * 100); k < Math.round(end * 100); k++) {
      if (!speech[k]) continue
      const time = offset + (k + 0.5) / 100
      first ??= time
      while (cursor < sessions.length && sessions[cursor].voiceAt! <= time) cursor++
      scored++
      const session = sessions[cursor - 1]
      if (session?.lang === lang) {
        matched++
        delay ??= Math.max(0, Math.round((session.selectedAt - first) * 1000))
      }
    }
    begin = end + (i + 1 < parts.length ? (typeof p === 'string' ? 1 : 0.25) : 0)
    return { lang, scored, matched, firstMatchMs: delay }
  })
  assert(Math.abs(begin - ref.seconds) < 0.001, 'Missing input duration')
  const scored = byPart.reduce((n, r) => n + r.scored, 0)
  const matched = byPart.reduce((n, r) => n + r.matched, 0)
  const majority = byPart.filter((r) => r.matched * 2 > r.scored).length
  assert(scored)
  return { byPart, majority, parts: byPart.length, scored, matched, matchedPct: (100 * matched) / scored }
}
