import { z } from 'zod'
import { locales, type Locale } from './languages.ts'

const key = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/)
const label = z.string().trim().min(1).max(500)
export const locale = z.custom<Locale>(
  (v) => typeof v === 'string' && locales.includes(v as Locale),
  'Unsupported Voxworks locale',
)
export const workspace = z.enum(['dictate', 'transcribe', 'debrief', 'interview'])
export type Workspace = z.infer<typeof workspace>
export const profileSchema = z.strictObject({
  id: key,
  name: label,
  recognition: z.union([locale, z.literal('auto')]),
  language: locale,
  target: locale,
  microphone: z.string().max(512).default(''),
})
export type Profile = z.infer<typeof profileSchema>
export const settingsSchema = z.strictObject({
  ui: locale,
  theme: z.enum(['light', 'dark', 'system']),
  profile: key,
  offline: z.boolean(),
  saveDocuments: z.boolean(),
  saveAudio: z.boolean(),
  workspace: z.union([workspace, z.literal('lexicon')]),
  active: z.partialRecord(workspace, key),
  model: z.string().max(160).default(''),
  account: z.string().max(160).default(''),
})
export type Settings = z.infer<typeof settingsSchema>

export const templateSchema = z.strictObject({
  id: key,
  name: label,
  kind: z.enum(['debrief', 'interview']),
  prompts: z.array(label).min(1).max(100),
})
export type Template = z.infer<typeof templateSchema>
export const ruleSchema = z.strictObject({
  id: key,
  from: label,
  to: label,
  enabled: z.boolean(),
  kind: z.enum(['personal', 'corporate', 'correction']),
  language: locale.optional(),
  profile: key.optional(),
  document: key.optional(),
  workspace: workspace.optional(),
  uses: z.number().int().nonnegative(),
  modified: z.number().nonnegative(),
  hint: z.boolean().optional(),
})
export type Rule = z.infer<typeof ruleSchema>
export const historySchema = z.strictObject({
  at: z.number(),
  before: ruleSchema.nullable(),
  after: ruleSchema.nullable(),
})
const hitSchema = z.strictObject({
  id: key,
  from: z.string(),
  to: z.string(),
  offset: z.number().int().nonnegative(),
})
export type Hit = z.infer<typeof hitSchema>
const wordSchema = z.object({
  text: z.string(),
  start: z.number(),
  end: z.number(),
  join: z.boolean().optional(),
})
export const sectionSchema = z.strictObject({
  id: key,
  prompt: z.string(),
  text: z.string(),
  original: z.string(),
  corrected: z.string(),
  hits: z.array(hitSchema),
  words: z.array(wordSchema),
  duration: z.number().nonnegative(),
  audioId: z.uuid().optional(),
  audioOffset: z.number().nonnegative().optional(),
  language: locale.optional(),
  ai: z.string().optional(),
  skipped: z.boolean().optional(),
})
export type Section = z.infer<typeof sectionSchema>
export const docSchema = z
  .strictObject({
    id: key,
    title: z.string().max(500),
    kind: workspace,
    profile: key,
    language: locale,
    created: z.number(),
    updated: z.number(),
    sections: z.array(sectionSchema).min(1),
    index: z.number().int().nonnegative(),
    template: key.optional(),
    finished: z.boolean().optional(),
    source: z.string().optional(),
    duration: z.number().nonnegative().optional(),
    incomplete: z.boolean().optional(),
  })
  .refine((d) => d.index < d.sections.length && unique(d.sections), 'Invalid document sections')
export type Doc = z.infer<typeof docSchema>
function unique(rows: { id: string }[]) {
  return new Set(rows.map((r) => r.id)).size === rows.length
}
export const fields = {
  settings: settingsSchema,
  profiles: z.array(profileSchema).min(1).refine(unique),
  templates: z.array(templateSchema).refine(unique),
  documents: z.array(docSchema).refine(unique),
  rules: z.array(ruleSchema).refine(unique),
  history: z.array(historySchema),
}
export const stateSchema = z
  .strictObject(fields)
  .refine((s) => s.profiles.some((p) => p.id === s.settings.profile), 'Unknown active profile')
export type Studio = z.infer<typeof stateSchema>
export const snapshotSchema = z.strictObject({ version: z.literal(1), data: stateSchema })
export type Snapshot = z.infer<typeof snapshotSchema>
export const newId = () => crypto.randomUUID()
export function newProfile(name: string, language: Locale): Profile {
  return {
    id: newId(),
    name,
    recognition: language,
    language,
    target: language === 'en-GB' ? 'da-DK' : 'en-GB',
    microphone: '',
  }
}
export function emptySection(prompt = ''): Section {
  return { id: newId(), prompt, text: '', original: '', corrected: '', hits: [], words: [], duration: 0 }
}
export function createDocument(kind: Workspace, p: Profile, template?: Template): Doc {
  const now = Date.now()
  return {
    id: newId(),
    title: '',
    kind,
    profile: p.id,
    language: p.language,
    created: now,
    updated: now,
    sections: template?.prompts.map(emptySection) ?? [emptySection()],
    index: 0,
    template: template?.id,
  }
}
export function defaults(ui: Locale = 'en-GB'): Studio {
  const profile = { ...newProfile('Personal', ui), id: 'personal' }
  return {
    settings: {
      ui,
      theme: 'light',
      profile: profile.id,
      offline: false,
      saveDocuments: true,
      saveAudio: false,
      workspace: 'dictate',
      active: {},
      model: '',
      account: '',
    },
    profiles: [profile],
    templates: [],
    rules: [],
    documents: [],
    history: [],
  }
}
// Session documents must never reach either persistence adapter. Audio references are optional.
export function persistent(s: Studio): Studio {
  const save = s.settings.saveDocuments
  const docs = save ? s.documents : []
  const retained = new Set(docs.map((d) => d.id))
  const keep = (r: Rule | null) => !r?.document || retained.has(r.document)
  return {
    ...s,
    documents: docs,
    settings: save ? s.settings : { ...s.settings, active: {} },
    rules: s.rules.filter(keep),
    history: s.history.filter((h) => keep(h.before) && keep(h.after)),
  }
}
export function activeProfile(s: Studio) {
  return s.profiles.find((p) => p.id === s.settings.profile) ?? s.profiles[0]
}
export function activeDoc(s: Studio, kind: Workspace) {
  return s.documents.find((d) => d.kind === kind && d.id === s.settings.active[kind])
}
export function documentText(doc: Doc, timestamps = false) {
  const parts = doc.sections.map((s) => {
    const time = timestamps && s.words.length ? '[' + clock(s.words[0].start) + '] ' : ''
    return s.prompt ? s.prompt + '\n' + s.text : time + s.text
  })
  return [doc.title, ...parts].filter(Boolean).join('\n\n')
}
export function clock(seconds: number) {
  const n = Math.max(0, Math.floor(seconds)) || 0
  return [Math.floor(n / 3600), Math.floor((n % 3600) / 60), n % 60]
    .map((x) => String(x).padStart(2, '0'))
    .join(':')
}
