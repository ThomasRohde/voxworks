import { useEffect, useState } from 'react'
import {
  Check,
  ChevronRight,
  Download,
  FolderOpen,
  HardDrive,
  Languages,
  ShieldCheck,
  Plus,
  Trash2,
} from 'lucide-react'
import { pairLanguage, preferredLanguage } from '../../shared/language-pair.ts'
import { activeProfile, newProfile, type Profile, type Workspace } from '../../shared/schema.ts'
import { dictionaryOf } from '../../shared/vocabulary.ts'
import { languages, packs, type Choice } from '../../shared/languages.ts'
import { change, configure, offline, panel, problem, updateProfile, useStudio } from '../store.ts'
import { api, forcedOffline, loopback, observed } from '../platform/service.ts'
import { useMeter } from '../speech/controller.ts'
import { forget } from '../speech/media.ts'
import { useText } from '../i18n.ts'
import { Dialog, IconButton, Language, Picker, Row, Toggle } from './ui.tsx'
import { CaptureMode, MicSelect, InputSelect } from './Recorder.tsx'
import { presets } from '../../shared/quality/window.ts'
import { SpeakerPerformance } from './Speakers.tsx'

interface Install extends Event {
  prompt: () => Promise<unknown>
}
let install: Install | undefined
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault()
  install = e as Install
})
window.addEventListener('appinstalled', () => {
  install = undefined
})

function Preferences() {
  const { data } = useStudio()
  const p = activeProfile(data)
  const t = useText()
  return (
    <>
      <Row label={t('recognition')} note={p.languagePair?.enabled
        ? t('pairTitle')+' · '+languages[pairLanguage(p.languagePair)].name+' · F8'
        : p.recognition === 'auto' ? t('autoHint') : undefined}>
        <Language<Choice>
          label={t('recognition')}
          auto
          value={p.recognition}
          change={(recognition) => updateProfile({ recognition })}
        />
      </Row>
      <Row label={t('documentLanguage')} note={t('newDocs')}>
        <Language
          label={t('documentLanguage')}
          value={p.language}
          change={(language) => updateProfile({ language })}
        />
      </Row>
      <Row label={t('target')}>
        <Language label={t('target')} value={p.target} change={(target) => updateProfile({ target })} />
      </Row>
      <Row label={t('microphone')}>
        <MicSelect />
      </Row>
    </>
  )
}
export function Profiles() {
  const { data } = useStudio()
  const t = useText()
  const profile = activeProfile(data)
  const [name, setName] = useState('')
  function select(p: Profile) {
    configure({ profile: p.id })
  }
  return (
    <Dialog title={t('profiles')}>
      {data.profiles.map((p) => (
        <div className="row" key={p.id}>
          <button className="profile-choice" onClick={() => select(p)} aria-pressed={p.id === profile.id}>
            <span className="avatar">{p.name[0]}</span>
            {p.name} {profile.id === p.id && <Check />}
          </button>
          <IconButton
            label={t('delete') + ' ' + p.name}
            disabled={
              profile.id === p.id ||
              data.rules.some((r) => r.profile === p.id && !dictionaryOf(r)) ||
              data.documents.some((d) => d.profile === p.id)
            }
            onClick={() => {
              if (confirm(t('confirmDelete')))
                change((s) => ({
                  ...s,
                  profiles: s.profiles.filter((q) => q.id !== p.id),
                  rules: s.rules.filter((rule) => rule.profile !== p.id || !dictionaryOf(rule)),
                }))
            }}
          >
            <Trash2 />
          </IconButton>
        </div>
      ))}
      <form
        className="inline"
        onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim()) return
          const next = {
            ...newProfile(name.trim(), profile.language),
            recognition: preferredLanguage(profile),
            target: profile.target,
          }
          change((s) => ({
            ...s,
            profiles: [...s.profiles, next],
            settings: { ...s.settings, profile: next.id },
          }))
          setName('')
        }}
      >
        <input
          required
          value={name}
          aria-label={t('newProfile')}
          maxLength={70}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('newProfile')}
        />
        <button
          disabled={!name.trim() || data.profiles.some((p) => p.name === name.trim())}
          className="bordered"
        >
          <Plus />
          {t('create')}
        </button>
      </form>
      <hr />
      <label>
        {t('name')}
        <input
          key={profile.id}
          defaultValue={profile.name}
          maxLength={70}
          onBlur={(e) => {
            if (e.target.value.trim()) updateProfile({ name: e.target.value.trim() })
            else e.target.value = profile.name
          }}
        />
      </label>
      <Preferences />
      <Row label={t('audioInput')}>
        <InputSelect />
      </Row>
    </Dialog>
  )
}
function Retention() {
  const { data, busy } = useStudio()
  const t = useText()
  const config = data.settings
  function changeRetention(saveDocuments: boolean, saveAudio: boolean) {
    if (
      ((!saveDocuments && config.saveDocuments) || (!saveAudio && config.saveAudio)) &&
      !confirm(t(!saveDocuments ? 'deleteSaved' : 'deleteAudio'))
    )
      return
    change((s) => ({
      ...s,
      settings: { ...s.settings, saveDocuments, saveAudio },
      documents: saveAudio
        ? s.documents
        : s.documents.map((d) => ({
            ...d,
            sections: d.sections.map((sec) => {
              forget(sec.id)
              return { ...sec, audioId: undefined, audioOffset: undefined }
            }),
          })),
    }))
  }
  return (
    <>
      <Row
        label={t('offlineMode')}
        note={t(forcedOffline ? 'forced' : loopback ? 'offlineLocal' : 'offlineHint')}
      >
        <Toggle
          disabled={busy || forcedOffline}
          label={t('offlineMode')}
          checked={config.offline || forcedOffline}
          change={(offline) => configure({ offline })}
        />
      </Row>
      <Row label={t('saveDocs')} note={t(config.saveDocuments ? 'localDocs' : 'sessionDocs')}>
        <Toggle
          disabled={busy}
          label={t('saveDocs')}
          checked={config.saveDocuments}
          change={(on) => changeRetention(on, on && config.saveAudio)}
        />
      </Row>
      <Row label={t('saveAudio')} note={t('audioHint')}>
        <Toggle
          disabled={busy || !config.saveDocuments}
          label={t('saveAudio')}
          checked={config.saveAudio}
          change={(on) => changeRetention(config.saveDocuments, on)}
        />
      </Row>
    </>
  )
}
export function Settings() {
  const { data } = useStudio()
  const t = useText()
  const meter=useMeter()
  const quality=data.settings.quality??'balanced'
  const [canInstall, setCanInstall] = useState(!!install)
  useEffect(() => {
    const update = () => setCanInstall(!!install)
    window.addEventListener('beforeinstallprompt', update)
    return () => window.removeEventListener('beforeinstallprompt', update)
  }, [])
  return (
    <Dialog title={t('settings')}>
      <Row label={t('theme')}>
        <Picker
          label={t('theme')}
          value={data.settings.theme}
          options={(['light', 'dark', 'system'] as const).map((value) => ({ value, name: t(value) }))}
          change={(theme) => configure({ theme })}
        />
      </Row>
      <Row label={t('interface')}>
        <Language label={t('interface')} value={data.settings.ui} change={(ui) => configure({ ui })} />
      </Row>
      <hr />
      <Preferences />
      <Row label={t('wordMode')} note={t('modeInfo-'+quality)}>
        <Picker label={t('wordMode')} value={quality}
        change={quality=>configure({quality})}
        options={presets.map(value=>({value,name:t('mode-'+value)}))}/>
      </Row>
      {meter.lowMemory?<small>{t('qualityLow')}</small>:!!meter.qualityStats&&
        <small>{t('qualityExtra')} · {meter.qualityStats.tries} · {(meter.qualityStats.elapsed/1000).toFixed(2)} s</small>}
      <Row label={t('speakers')} note={t('speakerHelp')}>
        <Toggle
          label={t('speakers')}
          checked={!!data.settings.speakers}
          change={(speakers) => configure({ speakers })}
        />
      </Row>
      <Row label={t('performance')} note={t('computeHelp')}>
        <Picker
          label={t('performance')}
          value={data.settings.performance ?? 'auto'}
          change={(performance) => configure({ performance })}
          options={[
            { value: 'auto', name: t('autoShort') },
            { value: 'gpu', name: t('preferGpu') },
            { value: 'cpu', name: t('cpuOnly') },
          ]}
        />
      </Row>
      <SpeakerPerformance />
      <Row label={t('micMode')} note={t('micModeHint')}>
        <CaptureMode />
      </Row>
      <hr />
      <Retention />
      <hr />
      <div className="command-list">
        {(['profiles', 'models', 'privacy', 'transfer'] as const).map((id, i) => {
          const Icon = [Languages, HardDrive, ShieldCheck, Download][i]
          return (
            <button key={id} onClick={() => panel(id)}>
              <Icon />
              {t(id)}
              <span className="grow" />
              <ChevronRight />
            </button>
          )
        })}
        {loopback && (
          <button onClick={() => void api('open', { method: 'POST' }).catch((e) => problem(e))}>
            <FolderOpen />
            {t('home')}
            <span className="grow" />
          </button>
        )}
        {canInstall && (
          <button
            onClick={() => {
              void install?.prompt()
              install = undefined
              setCanInstall(false)
            }}
          >
            <Download />
            {t('install')}
            <span className="grow" />
          </button>
        )}
      </div>
      <small>
        Voxworks Studio · {loopback ? 'npx' : 'PWA'} ·{' '}
        <a href="./notices/NOTICE.txt" target="_blank" rel="noreferrer">
          {t('notices')}
        </a>
      </small>
    </Dialog>
  )
}
export function Privacy() {
  const t = useText()
  const { models, data, installedShell, audioInput } = useStudio()
  const { phase, file, threads, lang, sharing, micMuted } = useMeter()
  const currentLanguage = activeProfile(data).recognition
  const workspace = data.settings.workspace as Workspace
  const last = data.documents.find((d) => d.id === data.settings.active[workspace])?.sections[0]?.language
  return (
    <Dialog title={t('privacy')}>
      <h3 className="inline">
        <ShieldCheck className="green" />
        {t('local')} · tinyasr
      </h3>
      <p>{t('privacyHint')}</p>
      <Row label={t('recognition')} note={'WebAssembly · ' + threads + '× CPU'}>
        {lang
          ? languages[lang].name
          : last
            ? languages[last].name
            : currentLanguage === 'auto'
              ? t('auto')
              : languages[currentLanguage].name}
      </Row>
      <Row label={t('models')}>
        <button className="bordered" onClick={() => panel('models')}>
          {Object.values(models).filter((s) => s === 'ready').length}/{packs.length}
          <ChevronRight />
        </button>
      </Row>
      <Row label={t('shell')}>{t(installedShell ? 'ready' : 'missing')}</Row>
      <Row
        label={t('audioInput')}
        note={t(
          audioInput === 'mic' ? 'microphone' : audioInput === 'system' ? 'systemAudio' : 'combinedAudio',
        )}
      >
        {t(
          file || phase === 'idle' || phase === 'processing' || phase === 'download'
            ? 'disabled'
            : sharing
              ? 'shareWaiting'
              : phase,
        )}
        {micMuted && ' · ' + t('micMuted')}
      </Row>
      <hr />
      <Retention />
      <hr />
      <Row label="Copilot" note={t('noAuto')}>
        {t(!loopback || offline() ? 'disabled' : 'onRequest')}
      </Row>
      <Row label={t('observed')} note={t('requestHint')}>
        <small>
          {t('models')} · {observed.downloads}
          <br />
          Copilot · {observed.copilot}
        </small>
      </Row>
    </Dialog>
  )
}
