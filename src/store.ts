import { useSyncExternalStore } from 'react'
import {
  activeProfile,
  activeDoc,
  createDocument,
  type Studio,
  type Settings,
  type Doc,
  type Section,
  type Profile,
  type Workspace,
  type Template,
  defaults,
} from '../shared/schema.ts'
import { setRecognition, setManualPair, type PairLanguage } from '../shared/language-pair.ts'
import { resolveLanguage } from '../shared/languages.ts'
import * as services from './platform/service.ts'
import type { AudioInput } from './speech/media.ts'

export type Panel =
  | 'settings'
  | 'models'
  | 'library'
  | 'profiles'
  | 'templates'
  | 'privacy'
  | 'commands'
  | 'export'
  | 'lens'
  | 'accuracy'
  | 'copilot'
  | 'remember'
  | 'transfer'
  | 'recording'
  | 'vocabulary'
  | 'meetingReview'
type View = {
  data: Studio
  status: 'saved' | 'saving' | 'error'
  error: string
  notice: string
  panel?: Panel
  focus: boolean
  models: services.Inventory
  modelsChecked: boolean
  busy: boolean
  voiceFocus?: boolean
  audioInput: AudioInput
  bilingual?: boolean
  brief?: { doc: string; profile: string; terms: string[] }
  selected?: { from: string; to: string }
  ready: boolean
  offline: boolean
  installedShell: boolean
}
let view: View = {
  data: defaults(),
  status: 'saved',
  error: '',
  notice: '',
  focus: false,
  models: {},
  modelsChecked: false,
  busy: false,
  audioInput: 'mic',
  ready: false,
  offline: !navigator.onLine,
  installedShell: false,
}
const listeners = new Set<() => void>()
export const current = () => view
export const useStudio = () => useSyncExternalStore(subscribe, current)
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function display(patch: Partial<View>) {
  view = { ...view, ...patch }
  listeners.forEach((fn) => fn())
}
export function panel(id?: Panel) {
  display({ panel: id })
}
let timer: number
export function notify(message: string) {
  clearTimeout(timer)
  display({ notice: message })
  if (message) timer = window.setTimeout(() => display({ notice: '' }), 6500)
}
export function problem(error: unknown, fallback = 'storageError') {
  if (error instanceof Error) {
    if (error.name === 'AbortError') return
    if (error.name === 'QuotaExceededError') return notify('quota')
    if (/^[a-zA-Z]+$/.test(error.message)) return notify(error.message)
  }
  notify(fallback)
}
let revision = ''
let pending: Promise<void> | undefined
let dirty = false
async function drain() {
  try {
    while (dirty) {
      const next = view.data
      dirty = false
      revision = await services.save(revision, next)
    }
    display({ status: 'saved', error: '' })
  } catch (e) {
    dirty = true
    display({
      status: 'error',
      error:
        e instanceof Error && e.name === 'QuotaExceededError'
          ? 'quota'
          : e instanceof Error && ['conflict', 'tooLarge'].includes(e.message)
            ? e.message
            : 'storageError',
    })
  } finally {
    pending = undefined
  }
}
export async function flush() {
  if (!pending && dirty) {
    display({ status: 'saving' })
    pending = drain()
  }
  await pending
  if (view.status === 'error') throw new Error(view.error)
}
export function change(update: (s: Studio) => Studio) {
  const data = update(view.data)
  if (data === view.data) return
  dirty = true
  const switched = data.settings.profile !== view.data.settings.profile
  const workspace = data.settings.workspace
  const active = workspace !== 'lexicon' && activeDoc(data, workspace)
  display({
    data,
    ...(switched ? { bilingual: false } : {}),
    ...(view.brief && (switched || !active || view.brief.doc !== active.id) ? { brief: undefined } : {}),
  })
  if (view.status !== 'error') void flush().catch(() => {})
}
export function configure(patch: Partial<Settings>) {
  change((s) => ({ ...s, settings: { ...s.settings, ...patch } }))
}
export function updateProfile(patch: Partial<Profile>) {
  if (patch.recognition) display({ bilingual: false })
  change((s) => ({
    ...s,
    profiles: s.profiles.map((p) => {
      if (p.id !== s.settings.profile) return p
      const next = { ...p, ...patch }
      if (!patch.recognition) return next
      return setRecognition({ ...next, recognition: p.recognition }, patch.recognition)
    }),
  }))
}
export function manualPair(enabled: boolean, lang?: PairLanguage) {
  // A meeting can follow automatic turns or explicit choices, never both.
  if (enabled && view.bilingual) display({ bilingual: false })
  change(s => ({
    ...s,
    profiles: s.profiles.map(p => p.id === s.settings.profile ? setManualPair(p,enabled,lang) : p),
  }))
}
export function openDoc(doc: Doc) {
  if (view.busy) return
  change((s) => ({
    ...s,
    settings: { ...s.settings, workspace: doc.kind, active: { ...s.settings.active, [doc.kind]: doc.id } },
    documents: s.documents.some((d) => d.id === doc.id) ? s.documents : [doc, ...s.documents],
  }))
  display({ panel: undefined, focus: false, selected: undefined })
}
export function fresh(kind: Workspace, template?: Template) {
  const next = createDocument(kind, activeProfile(view.data), template)
  if (template) next.title = template.name
  openDoc(next)
}
export function navigate(workspace: Settings['workspace']) {
  if (view.busy) return
  const doc = workspace !== 'lexicon' && activeDoc(view.data, workspace)
  if (doc) return openDoc(doc)
  if (workspace === 'dictate' || workspace === 'transcribe') return fresh(workspace)
  configure({ workspace })
  display({ panel: undefined, focus: false, selected: undefined })
}
export function patchDoc(id: string, patch: Partial<Doc> | ((doc: Doc) => Partial<Doc>)) {
  change((s) => ({
    ...s,
    documents: s.documents.map((d) =>
      d.id !== id ? d : { ...d, ...(typeof patch === 'function' ? patch(d) : patch), updated: Date.now() },
    ),
  }))
}
export function patchSection(docId: string, id: string, patch: Partial<Section>) {
  patchDoc(docId, (doc) => ({ sections: doc.sections.map((p) => (p.id === id ? { ...p, ...patch } : p)) }))
}
let scanning: Promise<void> | undefined
export function refreshModels() {
  const scan = services.inventory().then((models) => {
    if (scanning === scan) display({ models, modelsChecked: true })
  })
  scanning = scan
  return scan
}
export async function awaitModels() {
  await scanning
}
export function offline() {
  return services.forcedOffline || view.offline || view.data.settings.offline
}
export async function init() {
  const ui =
    resolveLanguage(navigator.language) ?? resolveLanguage(navigator.language.split('-')[0]) ?? 'en-GB'
  const result = await services.load(ui)
  revision = result.revision
  const scan = refreshModels()
  display({ data: result.state, ready: true })
  if (result.warnings?.length) notify('recovered')
  if (services.loopback) {
    const lang = new URL(location.href).searchParams.get('lang')
    const recognition = lang === 'auto' ? 'auto' : lang && resolveLanguage(lang)
    if (recognition) {
      updateProfile({ recognition })
      history.replaceState(null, '', location.pathname)
    }
  }
  const { workspace } = view.data.settings
  if ((workspace === 'dictate' || workspace === 'transcribe') && !activeDoc(view.data, workspace))
    fresh(workspace)
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    const cached = await navigator.serviceWorker.getRegistration('./')
    if (cached?.active) display({ installedShell: true })
    if (services.loopback || !offline()) {
      navigator.serviceWorker
        .register(services.loopback ? './sw.js?host=loopback' : './sw.js', { scope: './' })
        .then(() => navigator.serviceWorker.ready)
        .then(() => display({ installedShell: true }))
        .catch(() => notify('shellError'))
    }
  }
  await scan
}
window.addEventListener('online', () => display({ offline: false }))
window.addEventListener('offline', () => display({ offline: true }))
window.addEventListener('beforeunload', (event) => {
  if (view.status !== 'saved' || view.busy) {
    event.preventDefault()
    event.returnValue = true
  }
})
