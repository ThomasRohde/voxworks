import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import {
  correct,
  conflicts,
  suggestion,
  changeRule,
  countHits,
  recognitionHints,
  type Scope,
} from '../shared/corrections.ts'
import {
  activeProfile,
  defaults,
  createDocument,
  persistent,
  type Rule,
  documentText,
  newId,
  stateSchema,
} from '../shared/schema.ts'
import { reviewed, compare } from '../shared/review.ts'
import { archive, readArchive, merge, subtitles, exportText } from '../shared/transfer.ts'
import { waveSource, rate, wavBlob, combine, WaveRecording } from '../shared/audio.ts'
import { resolveLanguage, identifyLocale, packLanguages, packs, languages } from '../shared/languages.ts'
import { tasks } from '../shared/intelligence.ts'

const scope: Scope = { language: 'da-DK', workspace: 'dictate', profile: 'work', document: 'demo' }
const rule = (from: string, to: string, patch: Partial<Rule> = {}): Rule => ({
  id: newId(),
  kind: 'personal',
  enabled: true,
  uses: 0,
  modified: 0,
  from,
  to,
  ...patch,
})
test('multilingual word boundaries, punctuation, casing and normalized spacing', () => {
  const rules = [
    rule('øresund', 'Øresund'),
    rule('di em en', 'DMN'),
    rule('ål', 'Ål'),
    rule('C++', 'C plus plus'),
  ]
  const input = 'øresund. DI\tEM EN i a\u030al, stål. C++! XC++, xål, ålø, 3ål, _ål, di\nem en'
  const result = correct(input, rules, scope)
  assert.equal(result.text, 'Øresund. DMN i Ål, stål. C plus plus! XC++, xål, ålø, 3ål, _ål, di\nem en')
  assert.equal(result.hits.length, 4)
  for (const hit of result.hits)
    assert.equal(result.text.slice(hit.offset, hit.offset + hit.to.length), hit.to)
  assert.equal(
    correct('ŽODIS žodis', [rule('žodis', 'Žodis')], { ...scope, language: 'lt-LT' }).text,
    'Žodis Žodis',
  )
  assert.equal(
    correct(
      'På arkitektur forum bruger vi power bi.',
      [rule('arkitektur forum', 'Arkitekturforum'), rule('power bi', 'Power BI')],
      scope,
    ).text,
    'På Arkitekturforum bruger vi Power BI.',
  )
})
test('leftmost longest, scope precedence, tie breaks, conflicts and no cascading', () => {
  const base = rule('service now', 'ServiceNow')
  const scoped = rule('SERVICE now', 'Admin', { language: 'da-DK' })
  const doc = rule('service now', 'Document', { document: 'demo' })
  const rules = [
    base,
    rule('now', 'Never'),
    rule('service', 'X', { document: 'demo' }),
    rule('ServiceNow', 'New'),
    scoped,
    doc,
    rule('service now', 'Disabled', { enabled: false }),
    rule('service now', 'Elsewhere', { workspace: 'debrief' }),
  ]
  assert.equal(correct('service now ServiceNow', rules, scope).text, 'Document New')
  assert.equal(correct('service now', rules.reverse(), { ...scope, document: 'else' }).text, 'Admin')
  assert.equal(
    correct('service now', rules, { ...scope, document: 'else', language: 'fi-FI' }).text,
    'ServiceNow',
  )
  assert.equal(conflicts(base, [scoped, doc]).length, 2)
  assert.equal(conflicts(scoped, [{ ...doc, language: 'fi-FI' }]).length, 0)
  const loop = [rule('A', 'B'), rule('B', 'A')]
  assert.equal(correct('A B A', loop, scope).text, 'B A B')
  const tie = [rule('ABC', 'Second', { id: 'b' }), rule('abc', 'First', { id: 'a' })]
  assert.equal(correct('ABC', tie, scope).text, 'First')
  assert.equal(correct('ABC', tie.reverse(), scope).text, 'First')
})
test('manual edit suggestion has no side effects, rule changes are reversible', () => {
  assert.equal(
    recognitionHints(
      [
        rule('a', 'Hidden'),
        rule('di em en', 'DMN', { hint: true }),
        rule('other', 'Wrong profile', { hint: true, profile: 'away' }),
        rule('a', 'Off', { hint: true, enabled: false }),
      ],
      scope,
    ),
    'DMN',
  )
  assert.deepEqual(suggestion('Use service now.', 'Use ServiceNow.'), {
    from: 'service now',
    to: 'ServiceNow',
  })
  assert.equal(suggestion('', 'A private note'), null)
  assert.equal(suggestion('a', 'a'), null)
  const original = defaults()
  const item = rule('di em en', 'DMN')
  const edited = changeRule(original, item.id, item)
  assert.equal(original.rules.length, 0)
  assert.equal(edited.history[0].before, null)
  const used = countHits(edited.rules, correct('di em en. di em en.', edited.rules, scope).hits)
  assert.equal(used[0].uses, 2)
  const removed = changeRule(edited, item.id, null)
  assert.equal(changeRule(removed, item.id, removed.history[0].before).rules[0].id, item.id)
})
test('one detected language, explicit forms, four unique packs', () => {
  assert.equal(packs.length, 4)
  assert.equal(packLanguages(languages['sv-SE'].pack).length, 4)
  assert.equal(resolveLanguage('no'), 'nb-NO')
  assert.equal(resolveLanguage('nn'), 'nn-NO')
  assert.equal(resolveLanguage('en-US'), 'en-US')
  assert.equal(resolveLanguage('dk'), undefined)
  assert.equal(identifyLocale('no', 'nn-NO'), 'nn-NO')
  assert.equal(identifyLocale('en', 'en-US'), 'en-US')
  assert.equal(resolveLanguage('lv'), undefined)
})
test('archive format preserves text and cross-references, never re-enables access or audio', () => {
  const local = defaults()
  local.settings.offline = true
  const other = defaults('lt-LT')
  other.settings.saveAudio = true
  other.settings.account = 'hidden'
  other.profiles[0].microphone = 'device-value'
  const doc = createDocument('dictate', other.profiles[0])
  doc.id = 'duplicate'
  doc.sections[0].text = 'Būklė · Rīga'
  doc.sections[0].audioId = newId()
  other.documents = [doc]
  other.settings.active.dictate = doc.id
  local.documents = [{ ...structuredClone(doc), title: 'existing' }]
  const original = rule('term', 'Personal')
  local.rules = [original]
  const incoming = rule('term', 'Shared', {
    profile: other.profiles[0].id,
    document: doc.id,
    id: original.id,
  })
  const pkg = archive('allData', changeRule(other, incoming.id, incoming))
  const json = JSON.stringify(pkg)
  assert(
    !json.includes('hidden') && !json.includes('device-value') && !json.includes(doc.sections[0].audioId),
  )
  const combined = merge(local, readArchive(json))
  assert(combined.settings.offline && !combined.settings.saveAudio)
  assert.equal(combined.documents.length, 2)
  assert.equal(combined.rules[0].to, 'Personal')
  assert.notEqual(combined.rules[1].id, original.id)
  assert.equal(combined.history[0].after?.id, combined.rules[1].id)
  assert.notEqual(combined.documents[1].sections[0].id, local.documents[0].sections[0].id)
  assert.equal(combined.rules[1].document, combined.documents[1].id)
  assert.equal(combined.rules[1].profile, activeProfile(combined).id)
  assert.equal(combined.settings.active.dictate, combined.documents[1].id)
  assert.equal(combined.documents[1].sections[0].text, 'Būklė · Rīga')
  assert(stateSchema.safeParse(combined).success)
  assert.throws(() => readArchive(JSON.stringify({ ...pkg, kind: 'profiles' })))
  assert.throws(() => readArchive(JSON.stringify({ ...pkg, version: 5 })))
  assert.throws(() => readArchive(JSON.stringify({ ...pkg, extra: 1 })))
})
test('session-only persistence discards local documents and their rule history', () => {
  const s = defaults()
  const doc = createDocument('dictate', activeProfile(s))
  const r = rule('name', 'Name', { document: doc.id })
  s.documents = [doc]
  s.settings.active.dictate = doc.id
  s.settings.saveDocuments = false
  const safe = persistent(changeRule(s, r.id, r))
  assert.deepEqual([safe.documents, safe.history, safe.rules, safe.settings.active], [[], [], [], {}])
})
test('editable text, markdown headings and subtitle clock rollover', () => {
  const d = createDocument('interview', activeProfile(defaults()), {
    id: 'a',
    kind: 'interview',
    name: 'Review',
    prompts: ['Who?', 'What?'],
  })
  d.title = 'Interview'
  const first = d.sections[0]
  first.text = 'Elsa'
  first.words = [{ text: 'Elsa', start: 59.9998, end: 61.5 }]
  assert.match(documentText(d), /Who\?\nElsa/)
  assert.match(exportText(d, 'md', false), /## Who\?/)
  assert.match(subtitles(d, 'vtt'), /^WEBVTT\n\n1\n00:01:00\.000 --> 00:01:01\.500\nElsa/)
  assert.match(subtitles(d, 'srt'), /00:01:00,000 --> /)
})
test('review does not apply pending or rejected edits', () => {
  const diff = compare('Open x and y.', 'Open X and Y.')
  assert.equal(reviewed(diff), 'Open x and y.')
  const changed = diff.filter((v) => v.decision !== 'same')
  changed[0].decision = 'accept'
  changed[0].after = 'Z'
  changed[1].decision = 'reject'
  assert.equal(reviewed(diff), 'Open Z and y.')
})
test('WAV processing bounds every PCM chunk to two seconds', async () => {
  const source = new Float32Array(rate * 5 + 127).fill(0.25)
  const stream = await waveSource(wavBlob([source]))
  assert(stream)
  const chunks = []
  for await (const part of stream.chunks()) {
    assert(part.length <= 2 * rate)
    chunks.push(part)
  }
  assert.deepEqual(combine(chunks), source)
  assert.equal(await waveSource(new Blob(['bad media'])), null)
})
test('one hour of retained audio keeps a bounded waveform and appends without re-encoding', async () => {
  const recorder = new WaveRecording()
  const packet = Float32Array.from({ length: 640 }, (_, i) => Math.sin((i * Math.PI) / 20) * 0.4)
  for (let i = 0; i < 3600 * 25; i++) recorder.push(packet)
  const first = recorder.finish()
  assert.equal(first.blob.size, 44 + rate * 3600 * 2)
  assert.equal((await waveSource(first.blob))?.duration, 3600)
  assert(first.peaks.length <= 2400 && first.peaks.every((v) => v > 0.39))
  const next = new WaveRecording()
  next.push(new Float32Array([0.5, -1, 1]))
  const joined = next.finish(first)
  assert.equal(joined.blob.size, first.blob.size + 6)
  assert.deepEqual(
    new Int16Array(await joined.blob.slice(-6).arrayBuffer()),
    new Int16Array([16384, -32768, 32767]),
  )
  assert.deepEqual(
    await joined.blob.slice(-1286, -6).arrayBuffer(),
    await first.blob.slice(-1280).arrayBuffer(),
  )
  assert.equal((await waveSource(joined.blob))?.duration, 3600 + 3 / rate)
})
test('all seven interface columns are complete and lookup keys resolve', async () => {
  const keys = new Set<string>()
  for (const file of await readdir('src/locales')) {
    const text = await readFile('src/locales/' + file, 'utf8')
    for (const line of text.split(/\r?\n/).filter(Boolean)) {
      const row = line.split('|')
      assert.equal(row.length, 8, 'Missing translation ' + row[0])
      assert(
        row.every((cell) => cell.trim()),
        row[0],
      )
      assert(!keys.has(row[0]), 'Duplicate ' + row[0])
      keys.add(row[0])
    }
  }
  for (const id of Object.keys(tasks)) assert(keys.has(id), id)
  for (const file of await readdir('src', { recursive: true })) {
    if (!file.endsWith('.tsx')) continue
    const body = await readFile(joinSrc(file), 'utf8')
    for (const match of body.matchAll(/\b(?:t|notify)\('([a-zA-Z]+)'\)/g))
      assert(keys.has(match[1]), file + ' ' + match[1])
  }
  function joinSrc(file: string) {
    return 'src/' + file
  }
})
