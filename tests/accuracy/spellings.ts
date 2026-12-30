// Regression screen for unintended substitutions. Run only the deterministic
// spelling pass on reference text, isolated from acoustic decoding and hints.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dictionaryKeys } from '../../shared/vocabulary.ts'
import { selectDictionaries, topicEntries } from '../../shared/catalogue.ts'
import { defaults } from '../../shared/schema.ts'
import { correct } from '../../shared/corrections.ts'
import { score } from '../../shared/score.ts'

const studio = selectDictionaries(defaults(), new Set(dictionaryKeys))
const summary = []
const vocabulary = dictionaryKeys.map((key) => {
  const rows = topicEntries(key)
  return {
    key,
    entries: rows.length,
    hasSpellings: rows.filter((r) => r.spellings.length).length,
    spellings: rows.reduce((n, r) => n + r.spellings.length, 0),
  }
})
const digest = createHash('sha256')
  .update(JSON.stringify(dictionaryKeys.map(topicEntries)))
  .digest('hex')
console.table(vocabulary)
for (const language of ['da-DK', 'en-US'] as const) {
  const ctx = { language, profile: studio.settings.profile, workspace: 'dictate' as const }
  const extra = language === 'da-DK' ? 'ft' : 'calls'
  for (const split of ['test', 'confirm', extra + '-test', extra + '-confirm']) {
    const items: { expected: string }[] = JSON.parse(
      await readFile(join('.scratch', 'accuracy', language, split, 'manifest.json'), 'utf8'),
    )
    const out = {
      language,
      split,
      n: items.length,
      words: 0,
      spellings: 0,
      editDistance: 0,
      rowsChanged: 0,
      changedDigits: 0,
    }
    for (const { expected } of items) {
      const { text, hits } = correct(expected, studio.rules, ctx)
      const { errors, words } = score(expected, text, language)
      out.words += words
      out.spellings += hits.length
      out.editDistance += errors
      if (hits.length) out.rowsChanged++
      if (JSON.stringify(expected.match(/\p{N}+/gu)) !== JSON.stringify(text.match(/\p{N}+/gu)))
        out.changedDigits++
      assert.equal(correct(text, studio.rules, ctx).text, text)
    }
    assert.equal(out.changedDigits, 0)
    summary.push(out)
  }
}
console.table(summary)
await mkdir('artifacts/accuracy', { recursive: true })
await writeFile(
  'artifacts/accuracy/spellings.json',
  JSON.stringify({ digest, vocabulary, summary }, null, 2) + '\n',
)
