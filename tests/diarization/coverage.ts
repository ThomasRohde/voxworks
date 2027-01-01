import type { Doc } from '../../shared/schema.ts'
import { transcript } from '../../shared/speakers/transcript.ts'
import { unknown } from '../../shared/speakers/document.ts'

// Count the transcript presented to the user after corrections. These are
// whitespace-delimited tokens, not the model's word pieces. Labels on an
// overlap do not tell us which voice produced the recognised word.
export function coverage(doc: Doc) {
  const sheets = doc.speakers
  if (!sheets?.length) return
  let tokens = 0,
    untimed = 0,
    unassigned = 0,
    single = 0,
    overlap = 0,
    uncertain = 0
  for (const sheet of sheets) {
    const sections =
      doc.kind === 'transcribe' ? doc.sections : doc.sections.filter((s) => s.id === sheet.scope)
    for (const row of transcript(sections, sheet)) {
      const n = row.tokens.length
      tokens += n
      if (row.start === undefined) untimed += n
      else if (row.overlap) overlap += n
      else if (!row.ids.length || row.ids.some(unknown)) unassigned += n
      else {
        single += n
        if (row.uncertain) uncertain += n
      }
    }
  }
  return { tokens, untimed, unassigned, single, overlap, uncertain }
}
