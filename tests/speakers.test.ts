import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaults, createDocument, persistent, stateSchema, docSchema } from '../shared/schema.ts'
import { exportText, subtitles, archive, merge, readArchive } from '../shared/transfer.ts'
import {
  assignGap,
  emptySheet,
  participants,
  reassign,
  rename,
  sheetFor,
  updateSheet,
} from '../shared/speakers/document.ts'
import { transcript } from '../shared/speakers/transcript.ts'
import { applyWindow } from '../shared/speakers/timeline.ts'
import { OnlineDiarizer, markOverlap } from '../shared/speakers/stream.ts'
import { OnlineTracker, maxCentres } from '../shared/speakers/tracker.ts'
import { horizon, stride, tick, activity, type Evidence } from '../shared/speakers/inference.ts'
import { type SpeakerTurn, type SpeakerUpdate } from '../shared/speakers/types.ts'
import { EchoGuard } from '../src/speech/echo.ts'
import { score, maximum } from './diarization/score.ts'

const say = (start: number, end: number, speaker = 'a'): SpeakerTurn => ({
  start,
  end,
  source: 'mic',
  speaker,
})
const patch = (turns: SpeakerTurn[], start = 0, end = 3): SpeakerUpdate => ({
  start,
  end,
  turns,
  stableTo: start,
})
const speaker = (i: number) => Float32Array.from({ length: 256 }, (_, j) => Number(j === i))
function segment(origin: number, slot: number, who: number): Evidence {
  return {
    start: origin,
    end: origin + 150,
    cursor: origin,
    masks: new Uint8Array(150).fill(slot),
    observations: [{ slot, clean: 3, seconds: 3, vector: speaker(who) }],
  }
}
test('Speaker tracking uses a bounded bank, independent of language and segmentation position', () => {
  const tracker = new OnlineTracker('shared')
  assert.equal(tracker.update(segment(0, 1, 1))[0].speaker, 'shared-1')
  assert.equal(tracker.update(segment(150, 2, 2))[0].speaker, 'shared-2')
  assert.equal(tracker.update(segment(300, 4, 1))[0].speaker, 'shared-1')
  for (let i = 3; i < 40; i++) tracker.update(segment(150 * i, 2, i))
  assert.equal(tracker.size, maxCentres)
  assert.equal(tracker.update(segment(6000, 2, 120))[0].speaker, 'shared-unknown')
  tracker.clear()
  assert.equal(tracker.size, 0)
})
test('Window revisions wait for enough new evidence before reserving a speaker ID', () => {
  const tracker = new OnlineTracker('shared')
  const revision = segment(0, 1, 1)
  revision.cursor = 145
  assert.equal(tracker.update(revision)[0].speaker, 'shared-unknown')
  assert.equal(tracker.size, 0)
  assert.equal(tracker.update(segment(150, 2, 1))[0].speaker, 'shared-1')
  const partial = segment(300, 4, 1)
  partial.cursor = 445
  assert.equal(tracker.update(partial)[0].speaker, 'shared-1')
  assert.equal(tracker.size, 1)
})
test('Early matches stay separate for active voices and respect names on either side', () => {
  const tracker = new OnlineTracker('shared')
  // Adjacent turns use two local slots for the same voice, with no overlap.
  const window = segment(0, 1, 1)
  window.masks.fill(2, 75)
  window.observations.push({ ...window.observations[0], slot: 2 })
  assert.deepEqual(
    tracker.update(window).map((t) => t.speaker),
    ['shared-1', 'shared-2'],
  )
  assert.deepEqual(tracker.reconcile(true), {})
  const recurring = segment(150, 4, 1)
  tracker.update(recurring)
  const aliases = tracker.reconcile(true)
  assert.deepEqual(aliases, { 'shared-2': 'shared-1' })
  const edit = { ...patch([say(0, 3, 'shared-2')]), aliases }
  assert.equal(applyWindow([], edit)[0].speaker, 'shared-1')
  for (const name of ['shared-1', 'shared-2']) {
    assert.equal(applyWindow([], edit, new Set([name]))[0].speaker, 'shared-2')
  }
  tracker.clear()
})

test('Uncertain revisions preserve only old frames with one unambiguous voice', () => {
  const tracker = new OnlineTracker('mic')
  const original = segment(0, 1, 1)
  original.masks.fill(0, 45)
  tracker.update(original)
  // Too few shared frames for continuity, and no new clean embedding.
  const revision = segment(0, 2, 2)
  revision.cursor = 45
  revision.masks.fill(0, 0, 39)
  revision.observations = [{ slot: 2, clean: 0, seconds: 2.22 }]
  const turns = tracker.update(revision)
  assert.deepEqual(
    turns.map((t) => [t.speaker, t.start, t.end, t.uncertain]),
    [
      ['mic-1', 0.78, 0.9, true],
      ['mic-unknown', 0.9, 3, true],
    ],
  )
})

test('Two channels share one bounded clock with gap signaling, partial final frame, overlap and cleanup', async () => {
  const windows: SpeakerUpdate[] = []
  const vectors: Float32Array[] = []
  let longest = 0
  const stream = new OnlineDiarizer(
    {
      analyse: async (signal, start, cursor) => {
        longest = Math.max(longest, signal.length)
        const length = Math.ceil(signal.length / tick)
        const input = segment(start, 1, 0)
        vectors.push(input.observations[0].vector!)
        return { ...input, start, cursor, end: start + length, masks: new Uint8Array(length).fill(1) }
      },
    },
    'both',
    (p) => windows.push(p),
  )
  const block = new Float32Array(stride * tick).fill(0.15)
  for (let i = 0; i < 80; i++) await stream.feed(i * block.length, block, block)
  assert.equal(stream.capacity, 2 * horizon * tick)
  assert.equal(longest, horizon * tick)
  assert.equal(stream.profiles, 2)
  assert.equal(windows.length, 80)
  assert.deepEqual(
    windows[0].turns.map((t) => t.speaker),
    ['mic-1', 'shared-1'],
  )
  assert(windows[0].turns.every((t) => t.overlap))
  const offset = stream.position + 16000
  await stream.feed(offset, block.subarray(0, 2001), block.subarray(0, 2001))
  assert.equal(stream.gap, 1)
  await assert.rejects(() => stream.feed(0, block, block))
  await assert.rejects(() => stream.feed(stream.position, block, block.subarray(1)))
  await stream.finish()
  assert.equal(windows.at(-3)?.gap, 1)
  assert.equal(windows.at(-2)?.end, (offset + 2001) / 16000)
  assert.equal(windows.at(-1)?.final, true)
  assert.equal(stream.profiles, 0)
  assert(vectors.every((v) => v.every((n) => n === 0)))
})
test('Powerset decoding retains two simultaneous voices and ignores one-frame flips', () => {
  const scores = new Float32Array(60 * 7)
  for (let i = 0; i < 60; i++) scores[i * 7 + (i === 10 ? 0 : 4)] = 3
  const masks = activity(scores, 47)
  assert(masks.every((n) => n === 3))
  assert.throws(() => activity(new Float32Array(6), 1))
})
test('Echo guard suppresses a correlated remote copy but preserves independent simultaneous speech', () => {
  let seed = 127
  const noise = () =>
    Float32Array.from({ length: 640 }, () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 - 0.5)
  const guard = new EchoGuard()
  const a = noise(),
    b = noise(),
    room = noise()
  const original = room.slice()
  assert.equal(guard.clean(room, a), false)
  assert.deepEqual(room, original)
  const copy = a.map((v) => v * 0.36)
  assert.equal(guard.clean(copy, b), true)
  assert(copy.every((v) => v === 0))
  const simultaneous = b.map((v, i) => 0.5 * v + 0.4 * room[i])
  assert.equal(guard.clean(simultaneous, noise()), false)
  guard.reset()
  assert.equal(guard.clean(a.slice(), noise()), false)
  assert.throws(() => guard.clean(room, a.subarray(1)))
})
test('Mutable tail and reconciliation respect names, manual spans, take offsets and separate source IDs', () => {
  const seed = updateSheet(emptySheet('section'), patch([say(0, 2), say(2, 3, 'b')]), 'take', 7)
  let sheet = rename(seed, 'take-a', '  Mia\nO. ')
  assert.equal(sheet.names['take-a'], 'Mia O.')
  sheet = reassign(sheet, 'take-a', 'manual', 7.4, 8.5)
  sheet = updateSheet(sheet, patch([say(0, 3, 'b')]), 'take', 7)
  assert.deepEqual(
    sheet.turns.map((t) => [t.speaker, t.start, t.end]),
    [
      ['take-b', 7, 7.4],
      ['manual', 7.4, 8.5],
      ['take-b', 8.5, 10],
    ],
  )
  const aliasPatch = { ...patch([say(0, 3, 'b')]), aliases: { b: 'a' } }
  const previous = updateSheet(seed, aliasPatch, 'take', 7)
  assert.equal(previous.turns[0].speaker, 'take-a')
  const protectedEdits = updateSheet(sheet, aliasPatch, 'take', 7)
  assert.deepEqual(protectedEdits.turns, sheet.turns)
  const final = updateSheet(sheet, { ...patch([]), final: true, aliases: { b: 'a' } }, 'take', 7)
  assert.deepEqual(final, sheet)
  assert.equal(updateSheet(final, patch([say(0, 3)]), 'other', 10).turns.at(-1)?.speaker, 'other-a')
  const history = applyWindow([say(0, 3), say(21, 24, 'a')], patch([say(22, 25, 'b')], 22, 25))
  assert.deepEqual(
    history.map((t) => [t.start, t.end]),
    [
      [0, 3],
      [21, 22],
      [22, 25],
    ],
  )
})
test('Source labels retain only the chooser category for each shared turn, including after a rename', () => {
  const d = createDocument('dictate', defaults().profiles[0])
  const s = emptySheet(d.sections[0].id)
  const update = patch([say(0, 1), { ...say(1, 3, 'b'), source: 'shared' }])
  const first = updateSheet(s, update, 'first', 0, 'browser')
  const second = updateSheet(first, update, 'second', 3, 'window')
  const third = updateSheet(second, update, 'third', 6, 'untrusted title')
  const sheet = rename(third, 'first-b', 'Remote')
  assert.deepEqual(
    sheet.turns.map((t) => t.surface),
    [undefined, 'browser', undefined, 'window', undefined, undefined],
  )
  assert(!JSON.stringify(sheet).includes('untrusted'))
  assert(docSchema.safeParse({ ...d, speakers: [sheet] }).success)
  const badLocation = (source: string, surface: string) => ({
    ...sheet,
    turns: [{ ...sheet.turns[0], source, surface }],
  })
  assert(!docSchema.safeParse({ ...d, speakers: [badLocation('mic', 'monitor')] }).success)
  assert(!docSchema.safeParse({ ...d, speakers: [badLocation('shared', 'private name')] }).success)
})
test('Overlaps, merges and manually assigned gaps count each person once', () => {
  const sheet = {
    ...emptySheet('scope'),
    order: ['a', 'b'],
    turns: markOverlap([say(0, 3), { ...say(2, 4, 'b'), source: 'shared' }]),
  }
  assert.equal(sheet.turns.filter((t) => t.overlap).length, 2)
  assert.deepEqual(
    participants(sheet).map((p) => p.seconds),
    [3, 2],
  )
  const merged = reassign(sheet, 'b', 'a')
  assert.equal(participants(merged)[0].seconds, 4)
  assert.equal(participants(merged)[0].sources.size, 2)
  assert(merged.turns.every((t) => !t.overlap))
  const fixed = assignGap(merged, 'c', 5, 5.75)
  assert.equal(fixed.turns.at(-1)?.source, 'manual')
  assert.equal(participants(fixed).at(-1)?.seconds, 0.75)
  assert.equal(assignGap(fixed, 'c', 5, 3), fixed)
})
test('A joined word after a tinypar break keeps its own time and speaker in subtitles', () => {
  const doc = createDocument('dictate', defaults().profiles[0])
  const s = doc.sections[0]
  s.original = s.corrected = s.text = 'High-risk.\n\nThe board.'
  s.words = [
    { text: 'High', start: 0, end: 0.4 },
    { text: '-risk.', start: 0.4, end: 1, join: true },
    { text: '\n\n', start: 1, end: 1, join: true },
    { text: 'The', start: 2, end: 2.4, join: true },
    { text: 'board.', start: 2.4, end: 3 },
  ]
  const sheet = { ...emptySheet(s.id), order: ['a', 'b'], turns: [say(0, 1), say(2, 3, 'b')] }
  doc.speakers = [sheet]
  const rows = transcript([s], sheet)
  assert.deepEqual(
    rows.map((r) => [r.text, r.ids, r.start, r.end]),
    [
      ['High-risk.', ['a'], 0, 1],
      ['The board.', ['b'], 2, 3],
    ],
  )
  assert.match(
    subtitles(doc, 'srt', (k) => k),
    /00:00:02,000 --> 00:00:03,000\nspeaker 2 — The board\./,
  )
})
test('Corporate dictionary replacements keep timings, inserted notes stay untimed, exports escape names', () => {
  const s = defaults()
  const doc = createDocument('dictate', s.profiles[0])
  const sec = doc.sections[0]
  sec.original = 'We need know your customer checks.'
  sec.corrected = 'We need KYC checks.'
  sec.text = 'We need KYC checks. New note'
  sec.words = sec.original.split(' ').map((text, i) => ({ text, start: i, end: i + 1 }))
  sec.hits = [{ id: 'corporate', from: 'know your customer', to: 'KYC', offset: 8 }]
  sec.duration = 6
  const sheet = rename(
    { ...emptySheet(sec.id), order: ['a', 'b'], turns: [say(0, 5), say(5, 6, 'b')] },
    'a',
    'Anna <A&B>',
  )
  doc.speakers = [sheet]
  const rows = transcript([sec], sheet)
  assert.deepEqual(
    rows.map((r) => r.text),
    ['We need KYC', 'checks.', 'New note'],
  )
  assert.equal(rows[0].end, 5)
  assert.equal(rows[2].start, undefined)
  const text = (key: string) => key
  assert.match(exportText(doc, 'txt', true, text), /Anna <A&B> — We need KYC/)
  assert.match(exportText(doc, 'md', true, text), /New note/)
  assert.doesNotMatch(exportText(doc, 'txt', true), /Anna/)
  const vtt = subtitles(doc, 'vtt', text)
  assert.match(vtt, /<v Anna &lt;A&amp;B&gt;>We need KYC<\/v>/)
  assert.doesNotMatch(vtt, /New note|know your/)
  assert.match(subtitles(doc, 'srt', text), /00:00:05,000/)
})
test('Older documents remain valid and imports never enable speaker processing or retain voice features', () => {
  const studio = defaults()
  const d = createDocument('dictate', studio.profiles[0])
  studio.documents = [d]
  assert(stateSchema.safeParse(studio).success)
  assert.equal(studio.settings.saveAudio, false)
  d.speakers = [rename({ ...emptySheet(d.sections[0].id), turns: [say(0, 1)], order: ['a'] }, 'a', 'Anna')]
  assert(!docSchema.safeParse({ ...d, speakers: [{ ...d.speakers[0], embedding: [1, 2] }] }).success)
  studio.settings.speakers = true
  studio.settings.performance = 'gpu'
  const pkg = readArchive(JSON.stringify(archive('allData', studio)))
  const target = defaults()
  target.settings.performance = 'cpu'
  const copied = merge(target, pkg)
  assert.equal(sheetFor(copied.documents[0])?.names.a, 'Anna')
  assert.equal(copied.settings.performance, 'cpu')
  assert(!copied.settings.speakers)
  studio.settings.saveDocuments = false
  assert.equal(persistent(studio).documents.length, 0)
})
test('Speaker timelines reject crossed scopes, unsafe IDs, misplaced names and unordered turns', () => {
  const studio = defaults()
  const doc = createDocument('dictate', studio.profiles[0])
  const sheet = {
    ...emptySheet(doc.sections[0].id),
    turns: [say(0, 1), say(1, 2, 'take-mic-unknown')],
    order: ['a'],
  }
  const valid = (patch: Partial<typeof sheet>) =>
    docSchema.safeParse({ ...doc, speakers: [{ ...sheet, ...patch }] }).success
  assert(valid({}))
  assert(!valid({ turns: sheet.turns.slice().reverse() }))
  assert(!valid({ order: ['a', 'a'] }))
  assert(!valid({ order: [] }))
  assert(!valid({ order: ['a', 'constructor'] }))
  assert(!valid({ names: { b: 'Someone' } }))
  assert(!valid({ scope: doc.id }))
  assert(!docSchema.safeParse({ ...doc, speakers: [sheet, sheet] }).success)
})
test('Importing a changed document relinks its own speaker sheet without touching the old one', () => {
  for (const kind of ['dictate', 'transcribe'] as const) {
    const studio = defaults()
    const old = createDocument(kind, studio.profiles[0])
    // Even an identical document and section key must not mix their scopes.
    old.sections[0].id = old.id
    old.speakers = [{ ...emptySheet(old.id), order: ['a'], turns: [say(0, 1)], names: { a: 'First' } }]
    studio.documents.push(old)
    const doc = structuredClone(old)
    doc.speakers![0].names.a = 'Second'
    const result = merge(
      studio,
      readArchive(JSON.stringify(archive('library', { ...studio, documents: [doc] }))),
    )
    assert.equal(result.documents.length, 2)
    const [before, after] = result.documents
    assert.notEqual(before.id, after.id)
    assert.notEqual(before.sections[0].id, after.sections[0].id)
    assert.equal(sheetFor(before)?.names.a, 'First')
    assert.equal(sheetFor(after)?.names.a, 'Second')
  }
})
test('DER uses one global optimal assignment per call, overlap, collar and unassigned speech', () => {
  assert.equal(
    maximum(
      [
        [5, 4],
        [4, 0],
      ],
      2,
    ),
    8,
  )
  const ref = {
    id: 'a',
    source: 'test',
    seconds: 5,
    split: 'dev',
    sha256: '',
    turns: [say(0, 3), say(2, 4, 'b')],
  }
  const result = score(ref, [say(0, 3, '1'), say(3, 4, 'x-unknown'), say(4, 5, '2')], 0)
  assert.deepEqual(
    [result.den, result.miss, result.fa, result.confusion, result.overlap],
    [500, 100, 100, 100, 100],
  )
  assert.equal(result.der, 0.6)
  assert.equal(score(ref, ref.turns).der, 0)
  assert.equal(score(ref, ref.turns, 0.25, false).overlap, 0)
  assert.equal(score({ ...ref, turns: [] }, [], 0).der, null)
})
