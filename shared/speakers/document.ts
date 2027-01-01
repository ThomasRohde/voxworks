import type { Doc, SpeakerSheet } from '../schema.ts'
import type { SpeakerTurn, SpeakerUpdate } from './types.ts'
import { applyWindow, collapse } from './timeline.ts'

export const scopeFor = (doc: Doc) => (doc.kind === 'transcribe' ? doc.id : doc.sections[doc.index].id)
export const sheetFor = (doc: Doc, scope = scopeFor(doc)) => doc.speakers?.find((s) => s.scope === scope)
export const emptySheet = (scope: string): SpeakerSheet => ({
  scope,
  turns: [],
  order: [],
  names: {},
  missed: 0,
})
export const replaceSheet = (doc: Doc, next: SpeakerSheet) => [
  ...(doc.speakers ?? []).filter((s) => s.scope !== next.scope),
  next,
]
export const unknown = (id: string) => id.endsWith('-unknown')
export const numberFor = (s: SpeakerSheet, id: string) => s.order.indexOf(id) + 1
export const labelFor = (sheet: SpeakerSheet, id: string, speaker: string, unsure: string) => {
  const name = Object.hasOwn(sheet.names, id) ? sheet.names[id] : undefined
  return name || (unknown(id) || !numberFor(sheet, id) ? unsure : speaker + ' ' + numberFor(sheet, id))
}

export function updateSheet(
  s: SpeakerSheet,
  patch: SpeakerUpdate,
  take: string,
  offset: number,
  surface?: string,
) {
  const key = (id: string) => take + '-' + id
  const order = s.order.slice()
  const turns = patch.turns.map((t) => {
    const speaker = key(t.speaker)
    if (!order.includes(speaker) && !unknown(speaker)) order.push(speaker)
    const turn = { ...t, speaker, start: t.start + offset, end: t.end + offset }
    // Keep only the kind of surface selected in the chooser, never a title,
    // address, meeting name or device identifier.
    if (t.source === 'shared' && (surface === 'browser' || surface === 'window' || surface === 'monitor'))
      turn.surface = surface
    return turn
  })
  const aliases = Object.fromEntries(Object.entries(patch.aliases ?? {}).map(([a, b]) => [key(a), key(b)]))
  const next = applyWindow(
    s.turns,
    {
      ...patch,
      start: offset + patch.start,
      end: offset + patch.end,
      stableTo: offset + patch.stableTo,
      turns,
      aliases,
    },
    new Set(Object.keys(s.names)),
  )
  return { ...s, turns: next, order, missed: s.missed + (patch.gap ?? 0) }
}

export function rename(s: SpeakerSheet, id: string, value: string) {
  const names = { ...s.names }
  const name = value
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 64)
  if (name) names[id] = name
  else delete names[id]
  return { ...s, names }
}

// Apply a directed reassignment or split at a chosen timestamp. Never edit
// transcript text and never change which capture lane supplied a turn.
export function reassign(s: SpeakerSheet, from: string, to: string, start = 0, end = Infinity): SpeakerSheet {
  if (from === to || end <= start) return s
  const turns: SpeakerTurn[] = []
  let changed = false
  for (const t of s.turns) {
    if (t.speaker !== from || t.end <= start || t.start >= end) {
      turns.push(t)
      continue
    }
    changed = true
    if (t.start < start) turns.push({ ...t, end: start })
    const part = {
      ...t,
      start: Math.max(t.start, start),
      end: Math.min(t.end, end),
      speaker: to,
      manual: true,
    }
    delete part.uncertain
    turns.push(part)
    if (t.end > end) turns.push({ ...t, start: end })
  }
  if (!changed) return s
  // A merge can remove a previous overlap. Recheck intersecting spans only,
  // so two input lanes belonging to the same person no longer count twice.
  const sorted = collapse(turns)
  const concurrent = new Set<SpeakerTurn>()
  let active: SpeakerTurn[] = []
  for (const t of sorted) {
    active = active.filter((o) => o.end > t.start)
    for (const o of active)
      if (o.speaker !== t.speaker && Math.min(o.end, t.end) - t.start >= 0.06) {
        concurrent.add(t)
        concurrent.add(o)
      }
    active.push(t)
  }
  for (const t of sorted) {
    if (concurrent.has(t)) t.overlap = true
    else delete t.overlap
  }
  return { ...s, order: s.order.includes(to) ? s.order : [...s.order, to], turns: sorted }
}

// A timed word can have no segmentation evidence. Its manually assigned
// source stays explicit. Never infer a microphone or tab from a name.
export function assignGap(s: SpeakerSheet, to: string, start: number, end: number): SpeakerSheet {
  if (!to || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return s
  return {
    ...s,
    order: s.order.includes(to) ? s.order : [...s.order, to],
    turns: collapse([...s.turns, { start, end, source: 'manual', speaker: to, manual: true }]),
  }
}

export function participants(s: SpeakerSheet) {
  const map = new Map<
    string,
    {
      id: string
      seconds: number
      end: number
      sources: Set<SpeakerTurn['source'] | NonNullable<SpeakerTurn['surface']>>
    }
  >()
  for (const t of s.turns) {
    let value = map.get(t.speaker)
    if (!value) map.set(t.speaker, (value = { id: t.speaker, seconds: 0, end: 0, sources: new Set() }))
    value.seconds += Math.max(0, t.end - Math.max(value.end, t.start))
    value.end = Math.max(value.end, t.end)
    value.sources.add(t.surface ?? t.source)
  }
  return [...map.values()].sort((a, b) => (numberFor(s, a.id) || Infinity) - (numberFor(s, b.id) || Infinity))
}
