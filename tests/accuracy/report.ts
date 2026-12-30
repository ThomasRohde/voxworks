// Aggregate edit counts, never averages of percentages. No reference text,
// speech or generated transcript is needed to reproduce this summary.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { revision } from '../../shared/languages.ts'

const dir = 'artifacts/accuracy'
const sets = [
  {
    label: 'Danish · FLEURS',
    locale: 'da-DK',
    splits: ['test', 'confirm'],
    n: [128, 96],
    modes: ['live', 'file'],
  },
  {
    label: 'English · FLEURS',
    locale: 'en-US',
    splits: ['test', 'confirm'],
    n: [128, 96],
    modes: ['live', 'file'],
  },
  {
    label: 'Danish · FT Speech',
    locale: 'da-DK',
    splits: ['ft-test', 'ft-confirm'],
    n: [94, 81],
    modes: ['live', 'topics'],
  },
  {
    label: 'English · Earnings-22',
    locale: 'en-US',
    splits: ['calls-test', 'calls-confirm'],
    n: [7, 6],
    modes: ['live', 'topics'],
  },
  { label: 'Danish · Microsoft voice', locale: 'da-DK', splits: ['voices-test'], n: [12], modes: ['topics'] },
  {
    label: 'English · Microsoft voice',
    locale: 'en-US',
    splits: ['voices-test'],
    n: [12],
    modes: ['topics'],
  },
]
type Probe = { language: string; seconds: number }
type Row = {
  id: string
  sha256: string
  words: number
  seconds: number
  before: number
  after: number
  topic?: boolean
  liveID: { before?: Probe; after?: Probe }
}
const round = (n: number) => Math.round(n * 100) / 100
const summary = []
const seen = new Set<string>()
let words = 0,
  seconds = 0
for (const { label, locale, splits, n, modes } of sets) {
  const read = new Map<string, string>()
  const total = (rows: Row[]) => {
    const tokens = rows.reduce((s, r) => s + r.words, 0)
    const count = (k: 'before' | 'after') => {
      const edits = rows.reduce((s, r) => s + r[k], 0)
      const language = rows.filter((r) => r.liveID[k]?.language.slice(0, 2) === locale.slice(0, 2)).length
      const probe = rows.reduce((s, r) => s + (r.liveID[k]?.seconds ?? r.seconds), 0) / rows.length
      return { edits, wer: round((100 * edits) / tokens), language, probe: round(probe) }
    }
    const before = count('before'),
      after = count('after')
    return {
      n: rows.length,
      words: tokens,
      seconds: round(rows.reduce((s, r) => s + r.seconds, 0)),
      edits: before.edits,
      now: after.edits,
      wer: before.wer,
      werNow: after.wer,
      correctID: before.language,
      correctIDNow: after.language,
      meanIDSeconds: before.probe,
      meanIDSecondsNow: after.probe,
      improved: rows.filter((r) => r.before > r.after).length,
      worse: rows.filter((r) => r.before < r.after).length,
    }
  }
  for (const mode of modes) {
    const rows: Row[] = []
    const ids = new Set<string>()
    const bySplit = []
    for (const [i, split] of splits.entries()) {
      const path = join(dir, [locale, split, mode].join('-') + '.json')
      const data = JSON.parse(await readFile(path, 'utf8'))
      assert.equal(data.revision, revision, path)
      assert.equal(data.locale, locale, path)
      assert.equal(data.split, split, path)
      assert.equal(data.variant, mode, path)
      assert.equal(data.results.length, n[i], path)
      if (read.has(split)) assert.equal(read.get(split), data.manifest, path)
      read.set(split, data.manifest)
      for (const row of data.results as Row[]) {
        assert(!ids.has(row.id), path)
        ids.add(row.id)
        assert([row.words, row.before, row.after].every((x) => Number.isSafeInteger(x) && x >= 0))
        assert(row.words > 0 && row.seconds > 0 && row.sha256.length === 64)
        if (mode === modes[0] && !split.startsWith('voices')) {
          assert(!seen.has(row.sha256))
          seen.add(row.sha256)
          words += row.words
          seconds += row.seconds
        }
        rows.push(row)
      }
      bySplit.push({ split, ...total(data.results) })
    }
    const topicRows = rows.filter((r) => r.topic)
    summary.push({
      label,
      mode,
      ...total(rows),
      bySplit,
      ...(topicRows.length ? { topicSubset: total(topicRows) } : {}),
    })
  }
}
const speech = { recordings: seen.size, words, seconds: round(seconds) }
const result = { revision, speech, summary }
console.log('Public human speech', speech)
console.table(summary.map(({ bySplit, topicSubset, ...r }) => r))
await writeFile(join(dir, 'summary.json'), JSON.stringify(result, null, 2) + '\n')
