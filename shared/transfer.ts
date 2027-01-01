import { z } from 'zod'
import { storageVersion } from './compatibility.ts'
import { sheetFor } from './speakers/document.ts'
import { caption, speakerText, transcript, type Text } from './speakers/transcript.ts'
import { dictionaryOf } from './vocabulary.ts'
import {
  fields,
  newId,
  clock,
  documentText,
  type Studio,
  type Doc,
  type Template,
  type Rule,
  stateSchema,
} from './schema.ts'

export const types = ['allData', 'settings', 'profiles', 'lexicon', 'templates', 'library'] as const
export type Kind = (typeof types)[number]
const schema = z.strictObject({
  format: z.literal('voxworks'),
  version: z.union([z.literal(1),z.literal(2)]),
  kind: z.enum(types),
  data: z.strictObject(fields).partial(),
})
export type Package = z.infer<typeof schema>
const fieldsFor: Record<Kind, (keyof Studio)[]> = {
  allData: ['profiles', 'templates', 'settings', 'documents', 'rules', 'history'],
  settings: ['settings'],
  profiles: ['profiles'],
  templates: ['templates'],
  lexicon: ['rules', 'history'],
  library: ['documents'],
}
export function archive(kind: Kind, s: Studio, only?: Doc | Template): Package {
  const data: Partial<Studio> = {}
  for (const key of fieldsFor[kind]) Object.assign(data, { [key]: s[key] })
  if (data.documents)
    data.documents = data.documents
      .filter((d) => !only || d.id === only.id)
      .map((d) => ({
        ...d,
        sections: d.sections.map((sec) => ({ ...sec, audioId: undefined, audioOffset: undefined })),
      }))
  if (data.profiles) data.profiles = data.profiles.map((p) => ({ ...p, microphone: '' }))
  if (data.templates && only) data.templates = [only as Template]
  if (data.settings) data.settings = { ...data.settings, account: '', model: '' }
  return { format: 'voxworks', version:storageVersion(data), kind, data }
}
export function readArchive(input: string) {
  const pkg = schema.parse(JSON.parse(input))
  if(storageVersion(pkg.data)>pkg.version)throw new Error('badImport')
  const keys = fieldsFor[pkg.kind]
  if (Object.keys(pkg.data).length !== keys.length || keys.some((k) => !pkg.data[k]))
    throw new Error('badImport')
  return pkg
}
// Import is additive. If an ID collides with different data, keep the original and
// remap incoming references as a group. Never elevate network or retention settings.
export function merge(s: Studio, pkg: Package): Studio {
  const { data } = pkg
  type Remap = Map<string, string>
  const map = (ids: Remap, k: string | undefined) => (k ? (ids.get(k) ?? k) : undefined)
  const profileIds: Remap = new Map(),
    templateIds: Remap = new Map(),
    docIds: Remap = new Map(),
    ruleIds: Remap = new Map()
  function append<T extends { id: string }>(
    before: T[],
    incoming: T[] | undefined,
    ids: Remap,
    prepare?: (item: T) => T,
    group?: (item: T) => string | undefined,
  ) {
    const result = [...before]
    for (const item of incoming ?? []) {
      const previous = result.find((r) => r.id === item.id)
      if (previous && JSON.stringify(item) === JSON.stringify(previous)) continue
      const prefix = group?.(item)
      const id = previous ? (prefix ? prefix + '_' : '') + newId() : item.id
      if (previous) ids.set(item.id, id)
      result.push({ ...(prepare?.(item) ?? item), id })
    }
    return result
  }
  const profiles = append(
    s.profiles,
    data.profiles?.map((p) => ({ ...p, microphone: '' })),
    profileIds,
  )
  const templates = append(s.templates, data.templates, templateIds)
  const sections = new Set(s.documents.flatMap((d) => d.sections.map((p) => p.id)))
  const documents = append(
    s.documents,
    data.documents?.map((d) => ({
      ...d,
      profile: map(profileIds, d.profile)!,
      template: map(templateIds, d.template),
      sections: d.sections.map((p) => ({ ...p, audioId: undefined, audioOffset: undefined })),
    })),
    docIds,
    (d) => {
      const scopes = new Map<string, string>()
      const remapped = d.sections.map((p) => {
        const id = sections.has(p.id) ? newId() : p.id
        sections.add(id)
        scopes.set(p.id, id)
        return { ...p, id }
      })
      if (d.kind === 'transcribe') scopes.set(d.id, docIds.get(d.id) ?? d.id)
      return {
        ...d,
        sections: remapped,
        ...(d.speakers
          ? { speakers: d.speakers.map((s) => ({ ...s, scope: scopes.get(s.scope) ?? s.scope })) }
          : {}),
      }
    },
  )
  const relink = (r: Rule) => ({
    ...r,
    document: map(docIds, r.document),
    profile: map(profileIds, r.profile),
  })
  // An import of another copy of a built-in topic must respect a local
  // decision to turn it off. Preserve references from imported Lens hits.
  const refs = new Map<string, string>()
  const ref = (r: Rule) => dictionaryOf(r) && r.profile + ':' + dictionaryOf(r)
  for (const r of s.rules) {
    const key = ref(r)
    if (key) refs.set(key, r.id)
  }
  const incoming = data.rules?.map(relink).filter((r) => {
    const key = ref(r)
    if (!key) return true
    const local = refs.get(key)
    if (local) {
      ruleIds.set(r.id, local)
      return false
    }
    refs.set(key, r.id)
    return true
  })
  const rules = append(s.rules, incoming, ruleIds, undefined, dictionaryOf)
  if (ruleIds.size)
    for (const doc of documents.slice(s.documents.length))
      for (const section of doc.sections)
        section.hits = section.hits.map((h) => ({ ...h, id: map(ruleIds, h.id)! }))
  function historical(r: Rule | null) {
    if (!r) return null
    // A deleted rule may exist only in the import history. Its Undo must never touch a local namesake.
    if (
      !ruleIds.has(r.id) &&
      s.rules.some((local) => local.id === r.id) &&
      !data.rules?.some((item) => item.id === r.id)
    )
      ruleIds.set(r.id, newId())
    return { ...relink(r), id: map(ruleIds, r.id)! }
  }
  const history = [
    ...s.history,
    ...(data.history ?? []).map((h) => ({ ...h, before: historical(h.before), after: historical(h.after) })),
  ].slice(0, 100)
  const original = s.settings
  let settings = original
  if (data.settings) {
    const incoming = data.settings
    const profile = map(profileIds, incoming.profile)
    const active = { ...original.active }
    for (const [kind, id] of Object.entries(incoming.active)) {
      const doc = documents.find((d) => d.id === map(docIds, id) && d.kind === kind)
      if (doc) active[doc.kind] = doc.id
    }
    settings = {
      ...incoming,
      profile: profiles.find((p) => p.id === profile)?.id ?? original.profile,
      active,
      workspace: original.workspace,
      offline: incoming.offline || original.offline,
      saveDocuments: original.saveDocuments,
      saveAudio: original.saveAudio,
      speakers: original.speakers,
      performance: original.performance,
      account: original.account,
      model: original.model,
    }
  }
  return stateSchema.parse({ settings, profiles, templates, documents, rules, history })
}
export function subtitles(doc: Doc, format: 'srt' | 'vtt', t?: Text) {
  const stamp = (sec: number) => {
    const ms = Math.round(sec * 1000)
    return clock(ms / 1000) + (format === 'srt' ? ',' : '.') + String(ms % 1000).padStart(3, '0')
  }
  const cues: string[] = []
  const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const add = (start: number, end: number, text: string) => {
    if (!text.trim() || end <= start) return
    cues.push(
      [cues.length + 1, stamp(start) + ' --> ' + stamp(end), text.replace(/\s+/gu, ' ').trim()].join('\n'),
    )
  }
  for (const s of doc.sections) {
    const sheet = t && sheetFor(doc, doc.kind === 'transcribe' ? doc.id : s.id)
    if (t && sheet) {
      for (const row of transcript([s], sheet)) {
        if (row.start === undefined || row.end === undefined) continue
        const name = escape(caption(sheet, row, t)),
          body = escape(row.text)
        add(row.start, row.end, format === 'vtt' ? '<v ' + name + '>' + body + '</v>' : name + ' — ' + body)
      }
    } else if (s.words.length) add(s.words[0].start, s.words.at(-1)!.end, s.text)
  }
  return (format === 'vtt' ? 'WEBVTT\n\n' : '') + cues.join('\n\n') + '\n'
}
export function exportText(doc: Doc, format: 'txt' | 'md', timestamps: boolean, t?: Text) {
  if (t && doc.speakers?.length) return speakerText(doc, format, timestamps, t)
  if (format === 'txt') return documentText(doc, timestamps)
  return documentText(
    {
      ...doc,
      title: doc.title ? '# ' + doc.title : '',
      sections: doc.sections.map((s) => ({ ...s, prompt: s.prompt ? '## ' + s.prompt : '' })),
    },
    timestamps,
  )
}
