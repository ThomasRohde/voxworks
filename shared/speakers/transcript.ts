import { diffArrays } from 'diff'
import { reviewedWords } from '../quality/lens.ts'
import { clock, type Doc, type Section, type SpeakerSheet } from '../schema.ts'
import { labelFor, sheetFor } from './document.ts'
import type { SpeakerTurn } from './types.ts'

type Token = { value: string; start?: number; end?: number }
export type Utterance = {
  section: string
  start?: number
  end?: number
  ids: string[]
  turns: SpeakerTurn[]
  tokens: Token[]
  text: string
  overlap: boolean
  uncertain: boolean
}
const normalize = (text: string) =>
  text
    .trim()
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^[\p{P}]+|[\p{P}]+$/gu, '')
const split = (text: string) => text.match(/\S+\s*/gu) ?? []

// Word timings are evidence, not a way to restore deleted text. Project the
// recorded dictionary replacements first, then align only unchanged tokens
// after manual editing. This keeps "know your customer" -> "KYC" anchored
// without inventing timestamps for text a user typed into the transcript.
type Passage = Pick<Section, 'id' | 'words' | 'text'> &
  Partial<Pick<Section, 'original' | 'corrected' | 'hits' | 'evidence'>>
const timedCache = new WeakMap<Passage, Token[]>()
function replacements(section: Passage, source: Token[]) {
  const { corrected, hits } = section
  if (!hits?.length || !corrected || !section.original) return source
  const raw = section.original.normalize('NFC')
  const original = [...raw.matchAll(/\S+/gu)]
  if (
    original.length !== source.length ||
    original.some((v, i) => normalize(v[0]) !== normalize(source[i].value))
  )
    return source
  type Range = { start: number; end: number; from: number; to: number; replacement: boolean }
  const ranges: Range[] = []
  let before = 0,
    after = 0
  for (const h of hits) {
    const from = before + h.offset - after
    if (
      h.offset < after ||
      raw.slice(before, from) !== corrected.slice(after, h.offset) ||
      raw.slice(from, from + h.from.length) !== h.from ||
      corrected.slice(h.offset, h.offset + h.to.length) !== h.to
    )
      return source
    if (after < h.offset)
      ranges.push({ start: after, end: h.offset, from: before, to: from, replacement: false })
    after = h.offset + h.to.length
    before = from + h.from.length
    ranges.push({ start: h.offset, end: after, from, to: before, replacement: true })
  }
  if (raw.slice(before) !== corrected.slice(after)) return source
  ranges.push({ start: after, end: corrected.length, from: before, to: raw.length, replacement: false })
  let first = 0,
    last = 0,
    word = 0
  const spans: Token[] = []
  for (const m of corrected.matchAll(/\S+/gu)) {
    const pos = m.index,
      limit = pos + m[0].length
    while (first + 1 < ranges.length && ranges[first].end <= pos) first++
    last = Math.max(last, first)
    while (last + 1 < ranges.length && ranges[last].end < limit) last++
    const a = ranges[first],
      b = ranges[last]
    const from = a.replacement ? a.from : a.from + pos - a.start
    const to = b.replacement ? b.to : b.from + limit - b.start
    while (word + 1 < original.length && original[word + 1].index <= from) word++
    let end = word
    while (end + 1 < original.length && original[end + 1].index < to) end++
    spans.push({ value: m[0], start: source[word]?.start, end: source[end]?.end })
  }
  return spans
}
function aligned(section: Passage): Token[] {
  const cached = timedCache.get(section)
  if (cached) return cached
  const original: Token[] = []
  let separated = true
  for (const w of reviewedWords(section)) {
    const words = split(w.text)
    // tinypar inserts a whitespace-only Word, then sets join on the first
    // word of the next paragraph. That means no *additional* space. Keep
    // the paragraph break and its two neighbouring word times independent.
    if (w.join && !separated && !/^\s/u.test(w.text) && original.length && words.length) {
      const last = original.at(-1)!
      last.value = last.value.trimEnd() + words.shift()!
      last.end = w.end
    }
    for (const value of words) original.push({ value, start: w.start, end: w.end })
    if (w.text) separated = /\s$/u.test(w.text)
    else if (!w.join) separated = true
  }
  const source = replacements(section, original)
  const tokens: Token[] = split(section.text).map((value) => ({ value }))
  const a = source.map((t) => normalize(t.value)),
    b = tokens.map((t) => normalize(t.value))
  const changes =
    a.length === b.length && a.every((v, i) => v === b[i])
      ? [{ count: a.length, added: false, removed: false }]
      : diffArrays(a, b, { maxEditLength: 600, timeout: 80 })
  let src = 0,
    dst = 0
  for (const part of changes ?? []) {
    if (part.removed) src += part.count
    else if (part.added) dst += part.count
    else
      for (let j = 0; j < part.count; j++) {
        const origin = source[src++]
        const target = tokens[dst++]
        if (
          origin.start !== undefined &&
          origin.end !== undefined &&
          origin.end >= origin.start &&
          origin.start >= 0
        )
          Object.assign(target, { start: origin.start, end: origin.end })
      }
  }
  timedCache.set(section, tokens)
  return tokens
}
export function speakersDuring(sheet: SpeakerSheet, from: number, to: number) {
  return sheet.turns.filter((t) => t.start < to && t.end > from)
}

export function transcript(sections: Passage[], sheet: SpeakerSheet) {
  const rows: Utterance[] = []
  const turns = sheet.turns
  let cursor = 0,
    last = -1
  for (const section of sections) {
    for (const token of aligned(section)) {
      const { start, end } = token
      let spans: SpeakerTurn[] = []
      if (start !== undefined && end !== undefined) {
        if (start < last) cursor = 0
        last = start
        while (cursor < turns.length && turns[cursor].end <= start) cursor++
        for (let i = cursor; i < turns.length && turns[i].start < end; i++)
          if (turns[i].end > start) spans.push(turns[i])
        if (spans.length > 1) {
          const time = (start + end) / 2
          const middle = spans.filter((t) => t.start <= time && t.end > time)
          if (middle.length) spans = middle
          else
            spans
              .sort(
                (a, b) =>
                  Math.min(end, b.end) -
                  Math.max(start, b.start) -
                  (Math.min(end, a.end) - Math.max(start, a.start)),
              )
              .splice(1)
        }
      }
      const ids = [...new Set(spans.map((t) => t.speaker))].sort()
      const overlap = ids.length > 1 || spans.some((t) => t.overlap)
      let row = rows.at(-1)
      if (
        !row ||
        row.section !== section.id ||
        row.ids.join('/') !== ids.join('/') ||
        row.overlap !== overlap ||
        (start === undefined) !== (row.start === undefined) ||
        row.text.endsWith('\n') ||
        (start !== undefined && row.start !== undefined && (start - row.end! > 1.3 || start - row.start > 14))
      ) {
        row = {
          section: section.id,
          start,
          end,
          ids,
          turns: [],
          tokens: [],
          text: '',
          overlap,
          uncertain: !ids.length,
        }
        rows.push(row)
      }
      for (const t of spans) if (!row.turns.includes(t)) row.turns.push(t)
      row.uncertain ||= spans.some((t) => t.uncertain === true)
      row.tokens.push(token)
      row.text += token.value
      row.end = end
    }
  }
  for (const row of rows) row.text = row.text.trim()
  return rows
}

export type Text = (key: string) => string
export function describe(sheet: SpeakerSheet, ids: string[], t: Text) {
  return ids.length
    ? ids.map((id) => labelFor(sheet, id, t('speaker'), t('unclear'))).join(' + ')
    : t('unclear')
}
export function caption(sheet: SpeakerSheet, row: Utterance, t: Text) {
  const signals = [
    row.overlap ? t('together') : '',
    row.uncertain && row.ids.length ? t('checkSpeaker') : '',
  ].filter(Boolean)
  const name = row.start === undefined ? t('editedNote') : describe(sheet, row.ids, t)
  return [name, ...signals].join(' · ')
}
export function speakerText(doc: Doc, format: 'txt' | 'md', timestamps: boolean, t: Text) {
  const md = format === 'md'
  const result: string[] = []
  if (doc.title) result.push((md ? '# ' : '') + doc.title)
  const file = doc.kind === 'transcribe'
  const groups = file ? [doc.sections] : doc.sections.map((s) => [s])
  for (const sections of groups) {
    const sheet = sheetFor(doc, file ? doc.id : sections[0].id)
    if (sections[0].prompt) result.push((md ? '## ' : '') + sections[0].prompt)
    if (!sheet) {
      result.push(...sections.map((s) => s.text))
      continue
    }
    for (const row of transcript(sections, sheet)) {
      const time = timestamps && row.start !== undefined ? '[' + clock(row.start) + '] ' : ''
      const name = caption(sheet, row, t)
      result.push(time + (md ? '**' + name.replace(/[\\*_[\]<>]/g, '\\$&') + '**' : name) + ' — ' + row.text)
    }
  }
  return result.filter(Boolean).join('\n\n')
}
