import test from 'node:test'
import assert from 'node:assert/strict'
import { agendaSuggestions } from '../shared/agenda.ts'
import { defaults, stateSchema, newProfile, newId, createDocument, type Rule } from '../shared/schema.ts'
import { selectDictionaries, topicEntries } from '../shared/catalogue.ts'
import { dictionaryKeys, dictionaryOf, enabledDictionaries, meetingTerms } from '../shared/vocabulary.ts'
import { correct, countHits, vocabulary, type Scope } from '../shared/corrections.ts'
import { archive, merge, readArchive } from '../shared/transfer.ts'

const topics = new Set(dictionaryKeys)
const studio = () => selectDictionaries(defaults(), topics)
const dk: Scope = { profile: 'personal', language: 'da-DK', workspace: 'dictate' }
const en: Scope = { ...dk, language: 'en-GB' }
const us: Scope = { ...en, language: 'en-US' }
const override: Rule = {
  from: 'K Y C',
  to: 'KycLab',
  enabled: true,
  hint: true,
  id: newId(),
  kind: 'personal',
  modified: 1,
  uses: 0,
}

test('clean start, 613 curated entries mounted via six compact profile references', () => {
  const base = defaults()
  assert.equal(enabledDictionaries(base).size, 0)
  assert.equal(selectDictionaries(base, new Set()), base)
  assert.deepEqual(vocabulary(base.rules, dk), { priority: '', personal: '', topics: '' })
  const configured = stateSchema.parse(studio())
  assert.equal(configured.rules.length, 6)
  assert(JSON.stringify(configured.rules).length < 2048)
  assert.deepEqual(enabledDictionaries(configured), topics)
  assert.deepEqual(
    dictionaryKeys.map((k) => topicEntries(k).length),
    [120, 121, 128, 134, 54, 56],
  )
  for (const key of topics) {
    const rows = topicEntries(key)
    assert.equal(new Set(rows.map((r) => r.to.toLowerCase())).size, rows.length)
    for (const entry of rows) {
      assert(entry.to.trim() === entry.to && entry.from.trim() === entry.from)
      assert(!/[\r\n]/.test(entry.from + entry.to))
    }
  }
  assert.equal(selectDictionaries(configured, topics), configured)
  const off = selectDictionaries(configured, new Set())
  assert.equal(correct('K Y C og realkredit lån', off.rules, dk).hits.length, 0)
  assert.equal(vocabulary(off.rules, dk).topics, '')
  assert.deepEqual(selectDictionaries(off, topics), configured)
  assert(!dictionaryOf({ ...configured.rules[0], to: 'This is a user rule' }))
})
test('every shipping spelling preserves digits, is reversible in the lens, and stabilises in one pass', () => {
  const { rules } = studio()
  for (const key of dictionaryKeys) {
    const ctx = key.endsWith('_en') ? en : dk
    const phrases = topicEntries(key).flatMap(({ to, spellings }) => spellings.map((from) => ({ from, to })))
    const raw = phrases.map((p) => p.from).join('\n')
    const expected = phrases.map((p) => p.to).join('\n')
    const { text, hits } = correct(raw, rules, ctx)
    assert.equal(text, expected, key)
    assert.deepEqual(text.match(/\p{N}+/gu), raw.match(/\p{N}+/gu))
    assert.deepEqual(correct(text, rules, ctx), { text, hits: [] }, key)
    let restored = text
    for (const h of hits.reverse()) {
      assert.equal(restored.slice(h.offset, h.offset + h.to.length), h.to)
      restored = restored.slice(0, h.offset) + h.from + restored.slice(h.offset + h.to.length)
    }
    assert.equal(restored, raw)
  }
})
test('conservative exact aliases, personal overrides and human-review offsets', () => {
  const { rules } = studio()
  const original = 'Hvis kunde kendskab og K Y C, så realkredit lån. A P I.'
  const result = correct(original, rules, dk)
  assert.equal(result.text, 'Hvis kundekendskab og KYC, så realkreditlån. API.')
  assert.equal(result.hits.length, 4)
  const brands = correct('kyc, aml, A P I, azure devops, github, mitid og gdpr.', rules, dk)
  assert.equal(brands.text, 'KYC, AML, API, Azure DevOps, GitHub, MitID og GDPR.')
  assert.equal(brands.hits.length, 7)
  assert.equal(
    correct('kundekendtskab og transaktionsovervandring', rules, dk).text,
    'kundekendskab og transaktionsovervågning',
  )
  assert.equal(correct('realkreditloven og kundekendskab', rules, dk).hits.length, 0)
  assert.deepEqual(correct(brands.text, rules, dk), { text: brands.text, hits: [] })
  assert.equal(correct('swift, Dora, REST, target, IT, Kr. 3,00.', rules, en).hits.length, 0)
  assert.equal(correct('IT and KYC and kyc123', rules, en).hits.length, 0)
  for (const hit of result.hits) {
    assert.equal(result.text.slice(hit.offset, hit.offset + hit.to.length), hit.to)
    assert(rules.some((r) => r.id === hit.id))
  }
  const increment = countHits(rules, result.hits)
  assert.equal(
    increment.reduce((n, r) => n + r.uses, 0),
    4,
  )
  assert.deepEqual(countHits(increment, result.hits, -1), rules)
  const noGuess =
    'Dora, swift, rest, IT, konto 1234 567890, 4,25 %, DKK 12.349,60. K Y\nC. K Y C42. Xrealkredit lån.'
  assert.deepEqual(correct(noGuess, rules, dk), { text: noGuess, hits: [] })
  for (const ctx of [en, us]) {
    assert.equal(correct('K Y C, S S O, realkredit lån', rules, ctx).text, 'KYC, SSO, realkredit lån')
    assert.equal(correct('K Y C', [...rules, override], ctx).text, 'KycLab')
    assert.equal(correct('K Y C', [...rules, { ...override, from: 'Y C' }], ctx).text, 'K KycLab')
    assert.equal(
      correct('project orion', [...rules, { ...override, from: 'Project Orion', to: 'Project Orion' }], ctx)
        .text,
      'Project Orion',
    )
  }
  assert(!correct('K Y C', rules, { ...dk, language: 'sv-SE' }).hits.length)
})
test('Danish and English vocabulary remain scoped across profile switches and imports', () => {
  const first = studio()
  const second = newProfile('Risk', 'en-US')
  first.profiles.push(second)
  first.settings.profile = second.id
  assert.equal(enabledDictionaries(first).size, 0)
  assert.equal(vocabulary(first.rules, { ...us, profile: second.id }).topics, '')
  const both = selectDictionaries(first, new Set(['vw1_it_en']))
  assert.equal(both.rules.length, 7)
  const sec = { ...us, profile: second.id }
  assert.equal(correct('K Y C + A P I', both.rules, sec).text, 'K Y C + API')
  const transferred = merge(defaults(), readArchive(JSON.stringify(archive('allData', both))))
  assert.deepEqual(enabledDictionaries(transferred), new Set(['vw1_it_en']))
  assert.equal(correct('K Y C + A P I', transferred.rules, sec).text, 'K Y C + API')
  assert.equal(correct('K Y C + A P I', transferred.rules, dk).text, 'KYC + API')
})
test('an imported topic cannot silently re-enable a disabled local topic, Lens links travel with it', () => {
  const mine = selectDictionaries(studio(), new Set())
  const other = studio()
  const doc = createDocument('dictate', other.profiles[0])
  doc.sections[0].hits = correct('K Y C', other.rules, en).hits
  other.documents.push(doc)
  const combined = merge(mine, readArchive(JSON.stringify(archive('allData', other))))
  assert.equal(combined.rules.length, 6)
  assert.equal(enabledDictionaries(combined).size, 0)
  assert.equal(combined.documents[0].sections[0].hits[0].id, mine.rules[1].id)
  const incoming = archive('allData', other)
  incoming.data.profiles![0] = { ...other.profiles[0], name: 'Remote settings' }
  const collision = merge(mine, readArchive(JSON.stringify(incoming)))
  assert.equal(collision.rules.length, 12)
  assert.deepEqual(enabledDictionaries(collision), topics)
  assert.equal(collision.documents[0].sections[0].hits[0].id, collision.rules[7].id)
})
test('temporary meeting names are bounded, deduplicated and separate from profile hints', () => {
  const s = studio()
  const names = meetingTerms(' Ægir , ægir; FinOps \n Project   Orion, 123, ,\r\n x' + 'a'.repeat(90))
  assert.deepEqual(names, ['Ægir', 'FinOps', 'Project Orion'])
  const { priority, personal, topics } = vocabulary([...s.rules, override], dk, names)
  assert.equal(priority, 'Ægir\nFinOps\nProject Orion')
  assert.equal(personal, 'KycLab')
  assert.equal(topics.split('\n').length, 32)
  assert(
    topics.includes('kapitalkrav') && topics.includes('adgangsstyring') && topics.includes('styregruppe'),
  )
  assert(!topics.includes('KycLab'))
  assert.equal(vocabulary(s.rules, en).topics, vocabulary(s.rules, us).topics)
  assert.equal(
    vocabulary(
      s.rules,
      us,
      Array.from({ length: 18 }, (_, i) => 'Team ' + i),
    ).priority.split('\n').length,
    12,
  )
  assert(!JSON.stringify(archive('allData', s)).includes('Ægir'))
})
test('an agenda offers canonical terms, compounds and Nordic names without guessing contact details', () => {
  const text =
    'Mødedeltagere: Mette Østergaard <mette@example.invalid>, Faisal Khan\nProject Nordlys · KYC, K Y C, Azure DevOps, data beskyttelse, cloud migration\nhttps://teams.invalid/JoinHere\nPasscode: XJQE\nMeeting ID: 123 456 789\nmail@example.com'
  assert.deepEqual(agendaSuggestions(text), [
    'Mette Østergaard',
    'Faisal Khan',
    'Project Nordlys',
    'KYC',
    'Azure DevOps',
    'databeskyttelse',
    'cloud migration',
  ])
  assert.deepEqual(agendaSuggestions('12345, 04/10, 12.000'), [])
  assert(agendaSuggestions(Array.from({ length: 60 }, (_, i) => 'PRJ' + i).join('\n')).length <= 48)
})
