import { diffWordsWithSpace } from 'diff'
export interface Region {
  before: string
  after: string
  decision: 'accept' | 'reject' | 'pending' | 'same'
}
export function compare(before: string, after: string): Region[] {
  const changes = diffWordsWithSpace(before, after, { maxEditLength: 1800, timeout: 200 })
  if (!changes) return [{ before, after, decision: 'pending' }]
  const parts: Region[] = []
  for (const c of changes) {
    if (!c.added && !c.removed) parts.push({ before: c.value, after: c.value, decision: 'same' })
    else {
      let part = parts.at(-1)
      if (!part || part.decision === 'same') {
        part = { before: '', after: '', decision: 'pending' }
        parts.push(part)
      }
      if (c.added) part.after += c.value
      else part.before += c.value
    }
  }
  return parts
}
export function reviewed(parts: Region[]) {
  return parts.map((r) => (r.decision === 'accept' ? r.after : r.before)).join('')
}
