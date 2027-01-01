import { z } from 'zod'
import { flags } from './quality/evidence.ts'
import { presets } from './quality/window.ts'
import { locales, type Locale } from './languages.ts'

const key = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/)
const label = z.string().trim().min(1).max(500)
export const locale = z.custom<Locale>(
  (v) => typeof v === 'string' && locales.includes(v as Locale),
  'Unsupported Voxworks locale',
)
export const workspace = z.enum(['dictate', 'transcribe', 'debrief', 'interview'])
export type Workspace = z.infer<typeof workspace>
const pairPreference = z.strictObject({
  enabled: z.boolean(),
  side: z.enum(['da', 'en']),
  english: z.enum(['en-GB', 'en-US']),
})
export type PairPreference = z.infer<typeof pairPreference>
export const profileSchema = z.strictObject({
  id: key,
  name: label,
  recognition: z.union([locale, z.literal('auto')]),
  // Only an explicit Beta choice records its previous manual language.
  autoFallback: locale.optional(),
  languagePair: pairPreference.optional(),
  language: locale,
  target: locale,
  microphone: z.string().max(512).default(''),
}).transform(p => p.recognition === 'auto' && !p.autoFallback ? { ...p, recognition: p.language } : p)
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
  speakers: z.boolean().optional(),
  performance: z.enum(['auto', 'gpu', 'cpu']).optional(),
  quality: z.enum(presets).optional(),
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
  near: z.string().trim().min(1).max(80).regex(/^[\p{L}\p{N}\p{M}]+(?: +[\p{L}\p{M}\p{N}]+){0,3}$/u).optional(),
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
const readingSchema=z.strictObject({
  id:key,start:z.number().nonnegative(),end:z.number().positive(),
  language:locale,from:z.string().max(8000),words:z.array(wordSchema).max(128),
  alternative:z.strictObject({language:locale,words:z.array(wordSchema).min(1).max(128)}).optional(),
  flags:z.array(z.enum(flags)).min(1).max(flags.length),
  state:z.enum(['open','changed','confirmed','corrected','dismissed']),
  reason:z.enum(['language','omission','audio','disagreement']).optional(),
  applied:z.string().max(8000).optional(),previous:z.string().max(8000).optional(),
  lead:z.string().max(64).optional(),trail:z.string().max(64).optional()
}).refine(r=>r.end>r.start && r.end-r.start<=32)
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
  languageRuns:z.array(z.strictObject({start:z.number().nonnegative(),language:locale}))
    .min(2).refine(rows=>rows.every((r,i)=>i===0?r.start===0:r.start>rows[i-1].start)).optional(),
  clockGapMs:z.number().int().positive().optional(),
  evidence: z.array(readingSchema).max(1500).refine(unique).optional(),
})
export type Section = z.infer<typeof sectionSchema>
const speakerKey = key.refine((id) => !Object.hasOwn(Object.prototype, id))
const turnSchema = z
  .strictObject({
    start: z.number().nonnegative(),
    end: z.number().positive(),
    source: z.enum(['mic', 'shared', 'file', 'manual']),
    surface: z.enum(['browser', 'window', 'monitor']).optional(),
    speaker: speakerKey,
    manual: z.boolean().optional(),
    uncertain: z.boolean().optional(),
    overlap: z.boolean().optional(),
  })
  .refine(
    (t) =>
      t.end > t.start &&
      (t.source !== 'manual' || t.manual === true) &&
      (!t.surface || t.source === 'shared'),
  )
const speakerSheetSchema = z
  .strictObject({
    scope: key,
    turns: z.array(turnSchema),
    order: z.array(speakerKey),
    names: z.record(
      speakerKey,
      z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[^\r\n]+$/),
    ),
    missed: z.number().nonnegative(),
  })
  .refine((sheet) => {
    const registered = new Set(sheet.order)
    return (
      registered.size === sheet.order.length &&
      sheet.order.every((id) => !id.endsWith('-unknown')) &&
      Object.keys(sheet.names).every((id) => registered.has(id)) &&
      sheet.turns.every(
        (t, i) =>
          (registered.has(t.speaker) || t.speaker.endsWith('-unknown')) &&
          (i === 0 || t.start >= sheet.turns[i - 1].start),
      )
    )
  }, 'Invalid speaker references or timeline order')
export type SpeakerSheet = z.infer<typeof speakerSheetSchema>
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
    speakers: z.array(speakerSheetSchema).optional(),
  })
  .refine((d) => d.index < d.sections.length && unique(d.sections), 'Invalid document sections')
  .refine((d) => {
    if (!d.speakers?.length) return true
    const scopes = new Set(d.kind === 'transcribe' ? [d.id] : d.sections.map((section) => section.id))
    return d.speakers.every((sheet) => scopes.delete(sheet.scope))
  }, 'Duplicate or unrelated speaker timeline')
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
