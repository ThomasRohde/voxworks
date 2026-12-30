import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { correct } from '../shared/corrections.ts'
import { activeProfile, createDocument, defaults } from '../shared/schema.ts'
import { merge, readArchive } from '../shared/transfer.ts'

test('the published format examples import and produce the documented Danish text and interview', async () => {
  const guide = await readFile('docs/FORMATS.md', 'utf8')
  const examples = Array.from(guide.matchAll(/```json\r?\n([\s\S]*?)```/g), (m) => readArchive(m[1]))
  assert.deepEqual(
    examples.map((x) => x.kind),
    ['lexicon', 'templates'],
  )
  const data = examples.reduce(merge, defaults('da-DK'))
  const profile = activeProfile(data)
  const result = correct('Vi mødes i arkitektur forum om service now.', data.rules, {
    language: profile.language,
    workspace: 'dictate',
    profile: profile.id,
  })
  assert.equal(result.text, 'Vi mødes i Arkitekturforum om ServiceNow.')
  const doc = createDocument('interview', profile, data.templates[0])
  assert.equal(doc.sections.length, 3)
  assert.equal(doc.sections[2].prompt, 'Who owns the next rehearsal?')
})
