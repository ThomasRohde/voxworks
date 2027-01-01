import type { SpeakerTurn, SpeakerUpdate } from './types.ts'

// Clip by absolute sample time. Overlay replaces the mutable tail only.
// Edits are explicit intervals; an automatic pass cannot write through them.
export function clip(turns: SpeakerTurn[], from: number, to = Infinity) {
  return turns
    .filter((t) => t.end > from && t.start < to)
    .map((t) => ({ ...t, start: Math.max(t.start, from), end: Math.min(t.end, to) }))
}

export function collapse(turns: SpeakerTurn[]) {
  const result: SpeakerTurn[] = []
  const latest = new Map<string, SpeakerTurn>()
  for (const t of turns.sort((a, b) => a.start - b.start || a.speaker.localeCompare(b.speaker))) {
    const old = latest.get(t.speaker)
    if (
      old &&
      t.end - old.start <= 15 &&
      !old.manual &&
      !t.manual &&
      old.source === t.source &&
      old.surface === t.surface &&
      t.start - old.end <= 0.08 &&
      t.uncertain === old.uncertain &&
      t.overlap === old.overlap
    ) {
      old.end = Math.max(old.end, t.end)
    } else {
      const copy = { ...t }
      result.push(copy)
      latest.set(t.speaker, copy)
    }
  }
  return result
}

export function projected(turns: SpeakerTurn[], map?: Record<string, string>, pinned = new Set<string>()) {
  if (!map || !Object.keys(map).length) return turns
  return turns.map((t) => {
    const to = map[t.speaker]
    if (t.manual || !to || pinned.has(t.speaker) || pinned.has(to)) return t
    return { ...t, speaker: to }
  })
}
export function applyWindow(existing: SpeakerTurn[], patch: SpeakerUpdate, pinned = new Set<string>()) {
  if (patch.final) {
    const next = projected(existing, patch.aliases, pinned)
    return next === existing ? existing : collapse(next)
  }
  // Online patches consist of <=9 s observations. Collapse caps merged spans
  // at 15 s, so only the sorted tail can straddle the revision boundary.
  let at = existing.length
  while (at > 0 && existing[at - 1].start >= patch.start - 15.1) at--
  const tail = existing.slice(at)
  const left = clip(tail, 0, patch.start)
  const fixed = clip(tail, patch.start, patch.end).filter((t) => t.manual)
  let fresh = projected(patch.turns, patch.aliases, pinned)
  for (const edit of fixed) {
    fresh = fresh.flatMap((t) =>
      t.source !== edit.source || t.start >= edit.end || t.end <= edit.start
        ? [t]
        : [...clip([t], 0, edit.start), ...clip([t], edit.end)],
    )
  }
  return existing.slice(0, at).concat(collapse([...left, ...fixed, ...fresh, ...clip(tail, patch.end)]))
}
