import { diffArrays } from 'diff'
import { clock, createDocument, type Doc, type Profile, type Section } from './schema.ts'

// These are search cues, never assertions that an agreement was reached,
// a risk exists or an owner was appointed. Keep the entire source sentence.
const edge = (inside: string) =>
  new RegExp('(?<![\\p{L}\\p{M}\\p{N}])(?:' + inside + ')(?![\\p{L}\\p{M}\\p{N}])', 'iu')
const categories = {
  figures: edge(
    String.raw`\d[\d.,:/-]*|DKK|SEK|NOK|EUR|GBP|USD|krone(?:r|rs)?|kr|euro|dollars?|million(?:er|s)?|milliard(?:er)?|billion(?:s)?|procent(?:point)?|percent(?:age)?|basis ?point(?:s)?|bps`,
  ),
  actions: edge(
    String.raw`opfølgning|følger op|følge op|næste skridt|handlingsplan|opgave(?:r|n)?|ansvarlig(?:e)?|frist(?:en)?|vi skal|jeg (?:sender|tager|sørger|vender tilbage|vil)|vil (?:sende|afklare|undersøge)|action (?:item|point)s?|next steps?|follow[- ]?up|deadline|due by|responsible for|(?:we|i)['’]ll|will (?:share|send|review|confirm|prepare|check|follow|update|report)|assigned to|needs? to`,
  ),
  decisions: edge(
    String.raw`beslutning(?:er|en)?|beslutte(?:r|de|t)?|godkend(?:er|t|te)|aftal(?:er|te|t)|enige om|vedta(?:get|ger|g)|decision(?:s)?|decided|agreed|approve(?:d)?|go[- ]ahead|sign(?:ed)?[- ]off|rejected`,
  ),
  risks: edge(
    String.raw`risiko\p{L}*|afventer|afhængig\p{L}*|forsinkel\p{L}*|udestående\p{L}*|bekymr\p{L}*|sårbar\p{L}*|nedbrud|hændelse\p{L}*|risk(?:s)?|block(?:er|ers|ed)|incident(?:s)?|dependenc(?:y|ies)|delay(?:ed|s)?|concern(?:s|ed)?|vulnerabilit(?:ies|y)|outage(?:s)?|unresolved`,
  ),
  questions: /[?？]|^(?:who|what|when|where|why|how|hvem|hvad|hvor(?:dan|for|når)?)\s/iu,
}
export type Cue = keyof typeof categories
export const cues = Object.keys(categories) as Cue[]
export interface Excerpt {
  id: string
  text: string
  categories: Cue[]
  start?: number
  end?: number
}
const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []

// Only an unbroken run of agreeing tokens gets a time. Never estimate an
// amount's position or claim a recording for manually inserted material.
function timed(section: Section, lang: string) {
  const segmenter = new Intl.Segmenter(lang, { granularity: 'sentence' })
  const rows = [...segmenter.segment(section.text)]
    .map(({ index, segment }) => ({
      id: section.id + '-' + index,
      text: segment.trim(),
      tokens: words(segment),
    }))
    .filter((r) => !!r.text)
  const source = section.words.flatMap((w) =>
    words(w.text).map((token) => ({ token, start: w.start, end: w.end })),
  )
  const targets = rows.flatMap((r) => r.tokens)
  const anchors: number[] = []
  if (source.length) {
    const changes = diffArrays(
      source.map((w) => w.token),
      targets,
      { maxEditLength: 500, timeout: 140 },
    )
    let pos = 0
    for (const c of changes ?? []) {
      if (c.removed) pos += c.count
      else for (let j = 0; j < c.count; j++) anchors.push(c.added ? -1 : pos++)
    }
  }
  let cursor = 0
  return rows.map(({ id, text, tokens }): Excerpt => {
    const index = anchors[cursor]
    const anchored =
      !!tokens.length && index >= 0 && tokens.every((_, j) => anchors[cursor + j] === index + j)
    cursor += tokens.length
    const tags = cues.filter((k) => categories[k].test(text))
    const row: Excerpt = { id, text, categories: tags }
    if (anchored) {
      const start = source[index].start
      const end = source[index + tokens.length - 1].end
      if (start >= 0 && end > start) Object.assign(row, { start, end })
    }
    return row
  })
}
export function excerpts(doc: Doc) {
  return doc.sections.flatMap((section) => timed(section, section.language ?? doc.language))
}

export function meetingNote(doc: Doc, profile: Profile, title: string, rows: Excerpt[]) {
  const note = createDocument('dictate', profile)
  note.language = doc.language
  note.title = (title + (doc.title ? ' · ' + doc.title : '')).slice(0, 500)
  note.sections[0].text = rows
    .map((row) => (row.start === undefined ? '' : '[' + clock(row.start) + '] ') + row.text)
    .join('\n\n')
  return note
}
