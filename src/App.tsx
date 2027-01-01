import { lazy, Suspense, useEffect, useState } from 'react'
import {
  Mic,
  AudioLines,
  NotebookPen,
  MessagesSquare,
  BookOpenText,
  FolderOpen,
  PanelLeft,
  Settings,
  SlidersHorizontal,
  ShieldCheck,
  Search,
  Plus,
  ChevronDown,
  HardDrive,
  FileText,
  Check,
  TriangleAlert,
  WifiOff,
  ArrowUpRight,
  PanelLeftClose,
} from 'lucide-react'
import { activeDoc, activeProfile, type Settings as Preferences, type Workspace } from '../shared/schema.ts'
import {
  current,
  useStudio,
  panel,
  navigate,
  display,
  openDoc,
  fresh,
  flush,
  offline,
  type Panel,
} from './store.ts'
import { useText } from './i18n.ts'
import { Dialog, DocRow, IconButton } from './components/ui.tsx'
import { Dictate } from './components/Editor.tsx'
import { Transcribe } from './components/Transcribe.tsx'
import { start, stop, useCapturePhase, cancel } from './speech/controller.ts'
import { Supporting } from './components/Workspaces.tsx'

const Models = lazy(async () => ({ default: (await import('./components/Models.tsx')).Models }))
const Guided = lazy(async () => ({ default: (await import('./components/Guided.tsx')).Guided }))
const Lexicon = lazy(async () => ({ default: (await import('./components/Lexicon.tsx')).Lexicon }))

const workspaces = {
  dictate: Mic,
  transcribe: AudioLines,
  debrief: NotebookPen,
  interview: MessagesSquare,
  lexicon: BookOpenText,
}
const spaces = Object.keys(workspaces) as Preferences['workspace'][]
const extra = {
  library: FolderOpen,
  templates: FileText,
  models: HardDrive,
  profiles: SlidersHorizontal,
  privacy: ShieldCheck,
  settings: Settings,
}
const panels = Object.keys(extra) as (keyof typeof extra)[]
function Commands() {
  const t = useText()
  const [query, setQuery] = useState('')
  const { data, focus } = useStudio()
  const hasDoc = !!activeDoc(data, data.settings.workspace as Workspace)
  const choices = [...spaces, ...panels, 'new', ...(hasDoc ? ['focus', 'export', 'lens','accuracy'] : [])].filter((k) =>
    t(k).toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  )
  function run(id: string) {
    panel()
    if (spaces.includes(id as Preferences['workspace'])) navigate(id as Preferences['workspace'])
    else if (id === 'focus') display({ focus: !focus })
    else if (id === 'new') fresh('dictate')
    else panel(id as Panel)
  }
  return (
    <Dialog title={t('commands')}>
      <input
        data-start
        aria-label={t('search')}
        autoComplete="off"
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && choices[0]) {
            e.preventDefault()
            run(choices[0])
          }
        }}
        placeholder={t('search')}
      />
      <div className="command-list">
        {choices.map((id) => {
          return (
            <button key={id} onClick={() => run(id)}>
              {t(id)}
              <ArrowUpRight />
            </button>
          )
        })}
      </div>
    </Dialog>
  )
}
function Navigation({ close }: { close: () => void }) {
  const { data, busy } = useStudio()
  const workspace = data.settings.workspace
  const profile = activeProfile(data)
  const t = useText()
  const name = profile.id === 'personal' && profile.name === 'Personal' ? t('personal') : profile.name
  const recent = data.documents
    .filter((d) => d.title || d.sections.some((s) => s.text))
    .sort((a, b) => b.updated - a.updated)
    .slice(0, 5)
  const action = (task: () => void) => {
    close()
    task()
  }
  return (
    <>
      <div className="brand">
        <img alt="" src="./icons/mark.svg" height={32} width={32} />
        Voxworks
        <IconButton className="mobile-only" label={t('close')} onClick={close}>
          <PanelLeftClose />
        </IconButton>
      </div>
      <div className="rail-main">
        <button className="new-doc" disabled={busy} onClick={() => action(() => fresh('dictate'))}>
          <Plus />
          {t('new')}
        </button>
        <nav aria-label={t('workspaces')}>
          {spaces.map((k) => {
            const Icon = workspaces[k]
            return (
              <button
                key={k}
                className="nav-item"
                disabled={busy}
                aria-current={k === workspace ? 'page' : undefined}
                onClick={() => action(() => navigate(k))}
              >
                <Icon />
                {t(k)}
              </button>
            )
          })}
        </nav>
        <div className="rail-divider" />
        {(['library', 'templates'] as const).map((k) => {
          const Icon = extra[k]
          return (
            <button key={k} className="nav-item" disabled={busy} onClick={() => action(() => panel(k))}>
              <Icon />
              {t(k)}
            </button>
          )
        })}
        {!!recent.length && (
          <div className="recent">
            <div className="rail-caption">{t('recent')}</div>
            {recent.map((d) => (
              <DocRow key={d.id} doc={d} onClick={() => action(() => openDoc(d))} />
            ))}
          </div>
        )}
      </div>
      <div className="rail-footer">
        <button className="nav-item" onClick={() => action(() => panel('models'))}>
          <HardDrive />
          {t('models')}
        </button>
        <button className="nav-item" disabled={busy} onClick={() => action(() => panel('settings'))}>
          <Settings />
          {t('settings')}
        </button>
        <button
          className="profile"
          disabled={busy}
          onClick={() => action(() => panel('profiles'))}
          aria-label={name + ' · ' + t('profiles')}
        >
          <span aria-hidden="true" data-initial={name[0].toLocaleUpperCase()} className="avatar" />
          <span>{name}</span>
          <ChevronDown />
        </button>
      </div>
    </>
  )
}
function App() {
  const { data, ready, status, focus, panel: modal, notice, busy, error } = useStudio()
  const { workspace, ui, theme } = data.settings
  const doc = workspace !== 'lexicon' ? activeDoc(data, workspace) : undefined
  const t = useText()
  const [drawer, setDrawer] = useState(false)
  // Keep the 25 Hz meter local to the recorder. Re-rendering the editor and
  // navigation for every audio packet becomes expensive on a long call.
  const phase = useCapturePhase()
  const active = phase === 'recording' || phase === 'paused'
  useEffect(() => {
    document.documentElement.lang = ui
    const dark = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const value = theme === 'system' ? (dark.matches ? 'dark' : 'light') : theme
      document.documentElement.dataset.theme = value
      document
        .querySelector('meta[name=theme-color]')
        ?.setAttribute('content', value === 'dark' ? '#202322' : '#fcfbf8')
    }
    apply()
    dark.addEventListener('change', apply)
    return () => dark.removeEventListener('change', apply)
  }, [theme, ui])
  useEffect(() => {
    function handle(e: KeyboardEvent) {
      if (document.querySelector('dialog[open]')) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (!current().busy) panel('commands')
      }
      if (e.key === 'Escape') display({ focus: false })
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'r' && doc && doc.kind !== 'transcribe') {
        e.preventDefault()
        if (!busy) start(doc)
        else if (active) stop()
        else if (phase === 'waiting' || phase === 'shareWaiting' || phase === 'download') cancel()
      }
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [doc, active, busy, phase])
  if (!ready)
    return (
      <div className="boot">
        <img src="./icons/mark.svg" alt="" width="50" />
        {error ? t(error) : t('loading')}
        {error && (
          <button className="bordered" onClick={() => location.reload()}>
            {t('retry')}
          </button>
        )}
      </div>
    )
  const Icon = workspaces[workspace]
  return (
    <div className={'app' + (focus ? ' focus' : '')}>
      {!focus && (
        <aside className="rail">
          <Navigation close={() => setDrawer(false)} />
        </aside>
      )}
      {drawer && (
        <Dialog title={t('menu')} close={() => setDrawer(false)}>
          <div className="drawer">
            <Navigation close={() => setDrawer(false)} />
          </div>
        </Dialog>
      )}
      <div className="main">
        {!focus && (
          <header className="top">
            <IconButton className="mobile-only" label={t('menu')} onClick={() => setDrawer(true)}>
              <PanelLeft />
            </IconButton>
            <span className="breadcrumb">
              <Icon />
              {t(workspace)}
            </span>
            <span className="divider" />
            <span className={'save-status ' + status}>
              {status === 'saved' && <Check />}
              {t(!data.settings.saveDocuments && workspace !== 'lexicon' ? 'session' : status)}
            </span>
            <span className="grow" />
            <button
              className="status-button"
              onClick={() => panel('privacy')}
              aria-label={t(offline() ? 'offline' : 'local') + ' · ' + t('privacy')}
            >
              {offline() ? <WifiOff /> : <ShieldCheck />}
              <span>{t(offline() ? 'offline' : 'local')}</span>
            </button>
            <button
              className="command"
              aria-keyshortcuts="Control+k"
              aria-label={t('commands') + ' · Ctrl K'}
              disabled={busy}
              onClick={() => panel('commands')}
            >
              <Search />
              <kbd>Ctrl K</kbd>
            </button>
          </header>
        )}
        {error && (
          <div className="error-banner" role="alert">
            <TriangleAlert />
            {t(error)}
            <button className="link" onClick={() => void flush().catch(() => {})}>
              {t('retry')}
            </button>
            <button className="link" onClick={() => panel('transfer')}>
              {t('export')}
            </button>
          </div>
        )}
        {doc?.incomplete && !busy && <div className="error-banner">{t('interrupted')}</div>}
        {workspace === 'dictate' && doc && <Dictate doc={doc} />}
        {workspace === 'transcribe' && doc && <Transcribe key={doc.id} doc={doc} />}
        <Suspense fallback={<div role="status">{t('loading')}</div>}>
          {(workspace === 'debrief' || workspace === 'interview') && (
            <Guided key={doc?.id ?? workspace} doc={doc} kind={workspace} />
          )}
          {workspace === 'lexicon' && <Lexicon />}
        </Suspense>
      </div>
      <Suspense fallback={<div role="status">{t('loading')}</div>}>
        {modal === 'models' ? (
          <Models />
        ) : modal === 'commands' ? (
          <Commands />
        ) : (
          modal && <Supporting key={modal} modal={modal} doc={doc} />
        )}
      </Suspense>
      {!modal && notice && (
        <div className="toast" role="status">
          {t(notice)}
          <button aria-label={t('close')} onClick={() => display({ notice: '' })}>
            ×
          </button>
        </div>
      )}
    </div>
  )
}
export default App
