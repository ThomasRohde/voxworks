import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cues, excerpts, meetingNote } from '../shared/meeting.ts'
import { createDocument, docSchema, newProfile } from '../shared/schema.ts'

const profile = newProfile('Review', 'da-DK')
function transcript(lines: string[], timed = false) {
  const doc = createDocument('dictate', profile)
  const s = doc.sections[0]
  s.text = lines.join('\n')
  if (timed) s.words = s.text.split(/\s+/).map((text, i) => ({ text, start: i + 0.5, end: i + 0.9 }))
  return doc
}
test('Review keeps full sentences and negation across Danish and English', () => {
  const text = [
    'Vi har ikke godkendt ændringen på 2,75 procent.',
    'We agreed to check the EUR 1.2 million exposure.',
    'Who will review the outage risk?',
    'Jeg sender handlingsplanen inden fredag.',
    'Hvem er ansvarlig for hændelsen?',
    'OK.',
  ]
  const rows = excerpts(transcript(text))
  assert.deepEqual(
    rows.map((r) => r.text),
    text,
  )
  assert.deepEqual(
    rows.map((r) => r.categories),
    [
      ['figures', 'decisions'],
      ['figures', 'decisions'],
      ['actions', 'risks', 'questions'],
      ['actions'],
      ['actions', 'risks', 'questions'],
      [],
    ],
  )
  assert.equal(new Set(rows.map((r) => r.id)).size, text.length)
  assert.ok(rows.every((r) => r.start === undefined))
  assert.equal(new Set(rows.flatMap((r) => r.categories)).size, cues.length)
})
test('Review includes currency and basis points without converting or inferring figures', () => {
  const rows = excerpts(
    transcript([
      'Ti millioner kroner.',
      'Twenty basis points.',
      'Vi afventer svaret.',
      'Forsinkelser kan opstå.',
      'The brisket arrived.',
      'Betalingsfristen er i morgen.',
      'Hvordan følger vi op?',
      'Pris 1.250,50 DKK.',
    ]),
  )
  assert.deepEqual(
    rows.filter((r) => r.categories.includes('figures')).map((r) => r.text),
    ['Ti millioner kroner.', 'Twenty basis points.', 'Pris 1.250,50 DKK.'],
  )
  assert.deepEqual(
    rows.filter((r) => r.categories.includes('risks')).map((r) => r.text),
    ['Vi afventer svaret.', 'Forsinkelser kan opstå.'],
  )
  assert.deepEqual(excerpts(transcript(['', '   '])), [])
})
test('Timestamps require contiguous recognised words and are removed after changing an amount', () => {
  const doc = transcript(['The exposure is 12 million.', 'Vi afventer en beslutning.'], true)
  const original = excerpts(doc)
  assert.equal(original[0].start, 0.5)
  assert.equal(original[0].end, 4.9)
  assert.equal(original[1].start, 5.5)
  doc.sections[0].text = 'The exposure is 21 million.\nVi afventer en beslutning.\nWe agreed later.'
  const updated = excerpts(doc)
  assert.deepEqual(
    updated.map((x) => x.start),
    [undefined, 5.5, undefined],
  )
  doc.sections[0].text = 'The exposure is million.'
  assert.equal(excerpts(doc)[0].start, undefined)
})
test('A selected note has its own identity without source audio, unselected speech or generated facts', () => {
  const doc = transcript(['Private text.', 'We did not approve the release.', 'Risikoen er uændret.'], true)
  doc.title = 'X'.repeat(500)
  const source = structuredClone(doc)
  const note = meetingNote(doc, profile, 'Review', excerpts(doc).slice(1))
  assert.deepEqual(source, doc)
  docSchema.parse(note)
  assert.notEqual(note.id, doc.id)
  assert.notEqual(note.sections[0].id, doc.sections[0].id)
  assert.equal(
    note.sections[0].text,
    '[00:00:02] We did not approve the release.\n\n[00:00:08] Risikoen er uændret.',
  )
  assert.equal(note.sections[0].audioId, undefined)
  assert.deepEqual(note.sections[0].words, [])
  assert.equal(note.title.length, 500)
})
