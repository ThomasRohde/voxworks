import { useEffect, useState } from 'react'
import {
  Check,
  Mic,
  Pause,
  Play,
  Square,
  AudioLines,
  VolumeX,
  MicOff,
  MonitorSpeaker,
  SlidersHorizontal,
  ArrowUpRight,
  Globe2,
  LoaderCircle,
  Download,
  ChevronDown,
} from 'lucide-react'
import { activeProfile, clock, type Doc } from '../../shared/schema.ts'
import { languages, locales, type Choice } from '../../shared/languages.ts'
import { useText } from '../i18n.ts'
import { PairKeys } from './PairKeys.tsx'
import { useStudio, panel, updateProfile, display, manualPair } from '../store.ts'
import {
  cancel,
  pause,
  start,
  stop,
  useMeter,
  downloadBytes,
  muteMic,
  needed,
  holdLanguage,
  takeLanguage,
} from '../speech/controller.ts'
import { signalFloor } from '../speech/level.ts'
import { canShareAudio, type AudioInput } from '../speech/media.ts'
import { IconButton, Language, Picker, size } from './ui.tsx'
import { loopback } from '../platform/service.ts'
import { SpeakerToggle } from './Speakers.tsx'

export function Recognition({ disabled = false }: { disabled?: boolean }) {
  const t = useText()
  const { data } = useStudio()
  return (
    <Language<Choice>
      label={t('recognition')}
      disabled={disabled}
      compact
      auto
      value={activeProfile(data).recognition}
      change={(recognition) => updateProfile({ recognition })}
    />
  )
}
function TakeLanguage({value}:{value:Choice}){
  const t=useText()
  const {models}=useStudio()
  const options:{value:Choice;name:string}[]=[]
  if (!needed('auto',models).length) options.push({value:'auto',name:t('auto')})
  for (const language of locales) {
    if (!needed(language,models).length)
      options.push({value:language,name:languages[language].name})
  }
  return <Picker<Choice> label={t('takeLanguage')} title={t('takeLanguageHint')}
    compact value={value} options={options} disabled={options.length<2} change={takeLanguage}/>
}
export function MicSelect({ disabled = false, activeLabel }: { disabled?: boolean; activeLabel?: string }) {
  const t = useText()
  const { data } = useStudio()
  const { microphone } = activeProfile(data)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  useEffect(() => {
    const refresh = () =>
      navigator.mediaDevices
        ?.enumerateDevices()
        .then((list) => setDevices(list.filter((d) => d.kind === 'audioinput' && d.deviceId)))
        .catch(() => {})
    refresh()
    navigator.mediaDevices?.addEventListener('devicechange', refresh)
    return () => navigator.mediaDevices?.removeEventListener('devicechange', refresh)
  }, [disabled])
  const options = [
    {
      value: '',
      name:
        (!microphone && activeLabel) ||
        devices.find((d) => d.deviceId === 'default')?.label ||
        t('defaultMic'),
    },
    ...devices
      .filter((d) => d.deviceId !== 'default')
      .map((d, i) => ({ value: d.deviceId, name: d.label || t('microphone') + ' ' + (i + 1) })),
  ]
  if (microphone && !options.some((o) => o.value === microphone))
    options.push({ value: microphone, name: t('deviceMissing') })
  return (
    <Picker
      compact
      disabled={disabled}
      label={t('microphone')}
      title={activeLabel || options.find((o) => o.value === microphone)?.name}
      value={microphone}
      options={options}
      change={(microphone) => updateProfile({ microphone })}
    />
  )
}
export function CaptureMode({ compact = false }: { compact?: boolean }) {
  const { busy, voiceFocus, audioInput } = useStudio()
  const t = useText()
  return (
    <Picker
      compact={compact}
      disabled={busy}
      label={t('micMode')}
      title={t('micModeHint')}
      value={(voiceFocus ?? audioInput === 'both') ? 'focus' : 'room'}
      options={[
        { value: 'room', name: t('roomAudio') },
        { value: 'focus', name: t('voiceFocus') },
      ]}
      change={(v) => display({ voiceFocus: v === 'focus' })}
    />
  )
}
export function InputSelect({ compact = false }: { compact?: boolean }) {
  const { busy, audioInput } = useStudio()
  const t = useText()
  return (
    <Picker<AudioInput>
      compact={compact}
      disabled={busy}
      label={t('audioInput')}
      value={audioInput}
      options={[
        { value: 'mic', name: t('microphone') },
        { value: 'system', name: t('systemAudio') },
        { value: 'both', name: t('combinedAudio') },
      ]}
      change={(v) => display({ audioInput: v })}
    />
  )
}
function ShareGuide({ compact }: { compact: boolean }) {
  const t = useText()
  const [more, toggle] = useState(false)
  const { audioInput, data } = useStudio()
  const keeping = data.settings.saveAudio && data.settings.saveDocuments
  if (!canShareAudio())
    return (
      <div className="share-guide" role="status">
        {t('shareUnsupported')}
      </div>
    )
  return (
    <div className="share-guide" role="note">
      <MonitorSpeaker />
      <div>
        {compact && (
          <button className="link share-help" aria-expanded={more} onClick={() => toggle(!more)}>
            {t('shareHelp')}
            <ChevronDown />
          </button>
        )}
        {(!compact || more) && (
          <>
            {audioInput === 'system' && <p>{t('tabGuide')}</p>}
            <p>{t('shareHow')}</p>
          </>
        )}
        <p>
          {t('shareConsent')} {audioInput === 'both' && t('independentMic')}
        </p>
      </div>
      <div className="share-actions">
        <button className="link" onClick={() => panel('settings')} title={t('saveAudio')}>
          <SlidersHorizontal />
          {t(keeping ? 'transcriptAudio' : 'transcriptOnly')}
        </button>
        {audioInput === 'system' && (!compact || more) && (
          <a
            className="practice-link"
            href={
              './#tab-audio/' +
              data.settings.ui +
              '/' +
              (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
            }
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('openPractice')} <ArrowUpRight aria-hidden="true" />
          </a>
        )}
      </div>
    </div>
  )
}
function InputLevel({ label, peak }: { label: string; peak: number }) {
  const value = Math.max(0, Math.min(1, (80 + 20 * Math.log10(peak || 1e-6)) / 70))
  return (
    <span className="input-level">
      {label}
      <span aria-hidden="true">
        <i style={{ transform: 'scaleX(' + value + ')' }} />
      </span>
    </span>
  )
}
export function Recorder({ doc }: { doc: Doc }) {
  const t = useText()
  const { busy, models, data, modelsChecked, audioInput, bilingual } = useStudio()
  const profile = activeProfile(data)
  const {
    phase,
    seconds,
    levels,
    partial,
    handover,
    wordQueue,
    timingWarning,
    hasWords,
    lastSound,
    lastShared,
    micLabel,
    lang,
    probability,
    progress,
    sharing,
    micMuted,
    inputs,
    surface,
    lock,
  } = useMeter()
  const recording = phase === 'recording' || phase === 'paused'
  const share = audioInput !== 'mic'
  const both = audioInput === 'both'
  const sourceName = t(
    surface === 'browser' ? 'tabAudio' : surface === 'window' ? 'windowAudio' : 'systemAudio',
  )
  const stateLabel = t(sharing ? 'shareWaiting' : phase)
  const manual = doc.kind === 'dictate' && profile.languagePair?.enabled ? profile.languagePair : undefined
  const pair = (!!bilingual || !!manual) && doc.kind === 'dictate'
  const ready = needed(profile.recognition, models, pair).length === 0
  const bytes = modelsChecked ? downloadBytes(profile.recognition, models, pair) : 0
  const loading = phase === 'download'
  const label =
    phase === 'idle' ? (bytes ? 'download' : 'record') : phase === 'waiting' || loading ? 'cancel' : 'stop'
  const action = label === 'download' ? t('getModel') + ' · ' + size(bytes) : t(label)
  const elapsed = busy ? seconds : doc.sections[doc.index].duration
  function feedback() {
    // A still-open share may go quiet if playback pauses or the player fails.
    // The browser gives us audio levels, never the source tab's internal state.
    if (share && seconds - lastShared >= 10 && (lastShared > 0 || both)) return 'sharedQuiet'
    if (timingWarning && hasWords) return 'reviewTimer'
    if (!pair && lock==='auto' && lang && probability!==undefined && probability<.7 &&
        seconds<15 && (partial||hasWords)) return 'verifyChoice'
    if (partial) return 'provisional'
    if (!lastSound && !hasWords && seconds >= 2.4) return share ? 'sharedNoInput' : 'noInput'
    if (!lang && lastSound && seconds < 5) return 'identifying'
    if (!hasWords && seconds >= 2.4) return 'waitingSpeech'
    return 'listening'
  }
  const cue = phase === 'recording' ? feedback() : undefined
  const quiet = cue === 'sharedQuiet' || cue === 'sharedNoInput' || cue === 'noInput'
  return (
    <section className="transport" aria-label={t('record')}>
      {share && !busy && <ShareGuide compact={elapsed > 0} />}
      {busy && (
        <div className="live" aria-live="polite">
          <div>
            <i className={phase === 'recording' ? 'pulse' : ''} />
            {stateLabel}
            {loading
              ? ' ' + Math.round(progress * 100) + '%'
              : recording && (
                  <span
                    title={
                      probability!==undefined ? t('languageScore') + ' · ' + Math.round(probability * 100) + '%' : undefined
                    }
                  >
                    · {lang ? languages[lang].name : t('auto')}
                  </span>
                )}
          </div>
          {loading && <progress aria-label={t('download')} max={1} value={progress} />}
          {wordQueue >= 5 && (
            <p className="live-lag">
              {t('asrLag')} · {wordQueue} s
            </p>
          )}
          {cue && (quiet || wordQueue < 5) && (
            <p className={quiet || cue==='reviewTimer' ? 'live-quiet' : undefined}>
              {quiet && <VolumeX size={16} aria-hidden="true" />}
              {t(cue)}
            </p>
          )}
        </div>
      )}
      {recording && manual && handover && (
        <div className="pair-preview" aria-live="off" lang={lock}>
          <span>{t('pairNext')}</span> {handover}
        </div>
      )}
      <div className={'deck ' + phase}>
        <div className="transport-left">
          <button
            className="record"
            aria-label={action}
            title={action + ' · Ctrl+Shift+R'}
            disabled={
              phase === 'processing' || (!loopback && !modelsChecked) || (!busy && share && !canShareAudio())
            }
            onClick={() => (phase === 'idle' ? start(doc) : label === 'cancel' ? cancel() : stop())}
          >
            {phase === 'processing' ? (
              <LoaderCircle className="spin" />
            ) : label === 'download' ? (
              <Download />
            ) : phase === 'idle' && audioInput === 'system' ? (
              <MonitorSpeaker strokeWidth={2.2} />
            ) : phase === 'idle' ? (
              <Mic strokeWidth={2.2} />
            ) : (
              <Square fill="currentColor" size={18} />
            )}
          </button>
          {recording ? (
            <IconButton
              className="deck-pause"
              label={t(phase === 'paused' ? 'resume' : 'pause')}
              onClick={pause}
            >
              {phase === 'paused' ? <Play /> : <Pause />}
            </IconButton>
          ) : (
            <span className="record-label">
              {phase === 'idle' || loading || phase === 'waiting' ? t(label) : stateLabel}
            </span>
          )}
        </div>
        <div className="tape">
          <time>{clock(elapsed)}</time>
          <div className="led" aria-hidden="true">
            {Array.from({ length: 80 }, (_, i) => {
              const peak = levels[levels.length - 80 + i] || 0
              return (
                <i
                  key={i}
                  style={{ height: Math.max(3, Math.min(38, (80 + 20 * Math.log10(peak || 1e-6)) * 0.51)) }}
                  data-lit={peak > signalFloor}
                />
              )
            })}
          </div>
        </div>
        {manual ? (
          <PairKeys pair={manual} recording={recording} busy={busy} lock={lock} decoded={lang}/>
        ) : pair ? (
          <div className="input-language pair-language">
            {recording ? (
              <div className="language-lock" role="group" aria-label={t('recognition')}>
                {(
                  [
                    ['auto', 'pairBeta', t('pairBeta')],
                    ['da-DK', 'lockDanish', 'DA'],
                    ['en-GB', 'lockEnglish', 'EN'],
                  ] as const
                ).map(([v, label, text]) => (
                  <button
                    key={v}
                    title={t(label)}
                    aria-label={t(label)}
                    aria-pressed={lock === v}
                    onClick={() => holdLanguage(v)}
                  >
                    {text}
                  </button>
                ))}
              </div>
            ) : (
              <button
                className="change-pair"
                disabled={busy}
                onClick={() => panel('vocabulary')}
                title={t('bilingual')}
              >
                <Globe2 />
                <span>DA + EN · Beta</span>
                <ChevronDown />
              </button>
            )}
          </div>
        ) : (
          <div className={'input-language' + (!busy && doc.kind === 'dictate' ? ' with-pair' : '')}>
            <Globe2 />
            {recording ? <TakeLanguage value={lock??profile.recognition}/> : <Recognition disabled={busy} />}
            {!busy && doc.kind === 'dictate' &&
              <button type="button" className="pair-enable" title={t('pairHint')+' '+t('pairKeys')}
                aria-label={t('pairTitle')} onClick={() => manualPair(true)}>
                {t('pairTitle')} <span>DA ↔ EN</span>
              </button>}
          </div>
        )}
      </div>
      <div className={'deck-base' + (both && recording ? ' mixing' : '')}>
        <div className="inline source-controls">
          <div className="input-choice">
            {share ? <MonitorSpeaker /> : <AudioLines />}
            <InputSelect compact />
          </div>
          {both && recording ? (
            <div className="mix-controls">
              <InputLevel label={sourceName} peak={inputs.system} />
              <button
                className={'mic-toggle' + (micMuted ? ' muted' : '')}
                onClick={muteMic}
                aria-pressed={micMuted}
                aria-label={t(micMuted ? 'localUnmute' : 'localMute')}
                title={t('independentMic')}
              >
                {micMuted ? <MicOff /> : <Mic />}
                <InputLevel
                  label={t(micMuted ? 'micMuted' : 'microphone')}
                  peak={micMuted ? 0 : inputs.mic}
                />
              </button>
            </div>
          ) : audioInput !== 'system' ? (
            <>
              <span className="divider" />
              <MicSelect disabled={busy} activeLabel={micLabel} />
              <span className="divider" />
              <CaptureMode compact />
            </>
          ) : (
            recording && <span className="shared-name">{sourceName}</span>
          )}
        </div>
        <SpeakerToggle />
        <button className="link" disabled={busy} onClick={() => panel('models')}>
          {!modelsChecked ? <LoaderCircle className="spin" /> : ready ? <Check /> : <Download />}
          {bytes
            ? size(bytes)
            : t(!modelsChecked ? 'loading' : ready ? 'modelReady' : loopback ? 'models' : 'getModel')}
          <ChevronDown />
        </button>
      </div>
    </section>
  )
}
