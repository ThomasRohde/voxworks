import { patchDoc, current, display } from './store.ts'
import { suggestion } from '../shared/corrections.ts'
import type { Doc, Section, SpeakerSheet } from '../shared/schema.ts'
import { replaceSheet, scopeFor, sheetFor } from '../shared/speakers/document.ts'

type Frame = { texts: Record<string, string>; reviews: Record<string,Section['evidence']>; at: number; group: string } | { sheet: SpeakerSheet }
const history = new Map<string, { back: Frame[]; forward: Frame[] }>()
function timeline(d: Doc) {
  if (!history.has(d.id)) history.set(d.id, { back: [], forward: [] })
  return history.get(d.id)!
}
export function clearEdits(id: string) {
  history.delete(id)
}
export function canUndo(d: Doc, forward = false) {
  return !!timeline(d)[forward ? 'forward' : 'back'].length
}
function frame(d: Doc, group = ''): Frame {
  return { reviews:Object.fromEntries(d.sections.map(p=>[p.id,p.evidence])),texts: Object.fromEntries(d.sections.map((p) => [p.id, p.text])), at: Date.now(), group }
}
export function checkpoint(d: Doc, group = '') {
  const h = timeline(d)
  const last = h.back.at(-1)
  const now = Date.now()
  if (!group || !last || 'sheet' in last || last.group !== group || now - last.at > 950) {
    h.back.push(frame(d, group))
    if (h.back.length > 60) h.back.shift()
  }
  h.forward = []
}
// Speaker history is local to this editor session. Keep it separate from
// text snapshots so a label correction can never discard a user's words.
export function checkpointSpeakers(d: Doc, sheet: SpeakerSheet) {
  const h = timeline(d)
  h.back.push({ sheet })
  if (h.back.length > 60) h.back.shift()
  h.forward = []
}
export function checkpointTake(d: Doc) {
  const h = timeline(d)
  // Older assignments predate this take and cannot safely replace its turns.
  const scope = scopeFor(d)
  h.back = h.back.filter((frame) => !('sheet' in frame) || frame.sheet.scope !== scope)
  checkpoint(d)
}
export function undo(d: Doc, forward = false) {
  const h = timeline(d)
  const next = (forward ? h.forward : h.back).pop()
  if (!next) return
  const reverse = forward ? h.back : h.forward
  if ('sheet' in next) {
    const sheet = sheetFor(d, next.sheet.scope)
    if (!sheet) return
    reverse.push({ sheet })
    patchDoc(d.id, { speakers: replaceSheet(d, next.sheet) })
  } else {
    reverse.push(frame(d))
    patchDoc(d.id, { sections: d.sections.map((s) => ({ ...s, text: next.texts[s.id] ?? s.text,evidence: Object.hasOwn(next.reviews,s.id)?next.reviews[s.id]:s.evidence })) })
  }
  display({ selected: undefined })
}
export function edit(doc: Doc, section: Section, text: string, group = true) {
  if (text === section.text) return
  checkpoint(doc, group ? section.id : '')
  const proposal = section.original ? suggestion(section.corrected, text) : null
  const recent = suggestion(section.text, text)
  const match =
    recent && section.corrected.includes(recent.from) && recent.from.length > 1 ? recent : proposal
  if (section.original) display({ selected: match ?? undefined })
  patchDoc(doc.id, {
    sections: doc.sections.map((p) => (p.id === section.id ? { ...p, text, skipped: false } : p)),
  })
}
export function findDoc(id: string) {
  const d = current().data.documents.find((d) => d.id === id)
  if (!d) throw new Error('missing')
  return d
}
