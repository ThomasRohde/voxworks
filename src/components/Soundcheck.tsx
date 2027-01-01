import { useEffect, useRef, useState } from 'react'
import { AudioLines, Check, Mic, Play, ShieldCheck, Square } from 'lucide-react'
import { languages } from '../../shared/languages.ts'
import { activeProfile, clock } from '../../shared/schema.ts'
import { score } from '../../shared/score.ts'
import { registerMessages, useText } from '../i18n.ts'
import messages from '../locales/soundcheck.txt?raw'
import { loopback } from '../platform/service.ts'
import { cancel, downloadBytes, needed, provision, useMeter } from '../speech/controller.ts'
import { emptyCheck, Soundcheck } from '../speech/soundcheck.ts'
import { offline, useStudio } from '../store.ts'
import { Dialog, size } from './ui.tsx'

registerMessages(messages)
const readAloud = [
  'Vi skal opdatere vores kreditpolitik for erhvervskunder inden næste kvartal.',
  'Our security team is reviewing privileged access and identity management.',
]

export function SoundcheckDialog({ close }: { close: () => void }) {
  const t = useText()
  const { data, models, voiceFocus, busy, modelsChecked } = useStudio()
  const { progress } = useMeter()
  const [mode, choose] = useState<'sample' | 'mic'>('sample')
  const [state, paint] = useState(emptyCheck)
  const ref = useRef<Soundcheck | null>(null)
  const missing = needed('auto', models, true)
  const bytes = downloadBytes('auto', models, true)
  const finished = state.status === 'done'
  const running = !!ref.current && !finished
  const usingMic = mode === 'mic'
  const spoken = state.turns.map((r) => r.text).join(' ')
  const result = finished && usingMic && spoken ? score(readAloud.join(' '), spoken, 'da-DK') : undefined
  useEffect(
    () => () => {
      ref.current?.close()
    },
    [],
  )
  function leave() {
    ref.current?.close()
    if (busy) cancel()
    close()
  }
  function start() {
    ref.current?.close()
    const run = (ref.current = new Soundcheck(paint))
    paint({ ...emptyCheck })
    if (usingMic) void run.microphone(activeProfile(data).microphone, voiceFocus ?? false)
    else void run.play()
  }
  return (
    <Dialog wide title={t('soundcheck')} close={leave}>
      <div className="check-options">
        {(['sample', 'mic'] as const).map((value) => (
          <button
            key={value}
            aria-pressed={mode === value}
            disabled={running || busy}
            onClick={() => {
              if (value !== mode) {
                ref.current = null
                choose(value)
                paint(emptyCheck)
              }
            }}
          >
            {value === 'mic' ? <Mic /> : <AudioLines />}
            {t(value === 'mic' ? 'readAloud' : 'soundSample')}
          </button>
        ))}
      </div>
      <div className="check-intro">
        <strong>{t('bilingual')}</strong>
        <p>{t(usingMic ? 'readIntro' : 'sampleIntro')}</p>
        {usingMic && (
          <div className="check-prompts">
            {readAloud.map((text, i) => (
              <div key={i}>
                <b>{i ? 'EN' : 'DA'}</b>
                <p lang={i ? 'en' : 'da'}>{text}</p>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="check-tape">
        <time>{clock(state.seconds)}</time>
        <div className="led" aria-hidden="true">
          {Array.from({ length: 44 }, (_, i) => {
            const peak = state.levels[state.levels.length - 44 + i] ?? 0
            return (
              <i
                key={i}
                style={{ height: Math.min(32, 3 + Math.sqrt(peak) * 60) }}
                data-lit={peak > 1 / 65536}
              />
            )
          })}
        </div>
        <span>{running ? t(state.status) : 'DA + EN'}</span>
      </div>
      <div className="check-transcript" role="status" aria-label={t('checkWords')}>
        {!state.turns.length && !state.error && (
          <p className="check-empty">{t(running ? 'listening' : 'checkEmpty')}</p>
        )}
        {state.turns.map((row, i) => (
          <div key={i} lang={row.language}>
            <b>{languages[row.language].code.toUpperCase()}</b>
            <p>
              {row.text}
              {row.text && row.draft ? ' ' : ''}
              <em>{row.draft}</em>
            </p>
          </div>
        ))}
        {state.error && <p className="danger">{t(state.error)}</p>}
      </div>
      {result && (
        <div className="check-score">
          <strong>
            {result.errors} / {result.words}
          </strong>{' '}
          {t('checkScore')}
        </div>
      )}
      <div className="check-foot">
        <small>
          <ShieldCheck />
          {t('dryRun')}
        </small>
        {!usingMic && <small>FLEURS · Conneau et al. · CC BY 4.0 · {t('levelled')}</small>}
      </div>
      <div className="actions wrap">
        <button className="bordered" onClick={leave}>
          {t('back')}
        </button>
        {busy ? (
          <>
            <progress value={progress} aria-label={t('download')} />
            <button className="bordered" onClick={cancel}>
              {t('cancel')}
            </button>
          </>
        ) : !modelsChecked ? (
          <small>{t('loading')}</small>
        ) : missing.length ? (
          loopback || offline() ? (
            <small>{t(loopback ? 'needModel' : 'offlineMissing')}</small>
          ) : (
            <button className="primary" onClick={() => void provision(missing, false)}>
              {t('getModel')} · {size(bytes)}
            </button>
          )
        ) : running ? (
          <button
            className="primary"
            disabled={state.status === 'processing'}
            onClick={() => {
              if (state.status === 'waiting') {
                ref.current?.close()
                ref.current = null
                paint({ ...emptyCheck })
              } else void ref.current?.finish()
            }}
          >
            <Square />
            {t(state.status === 'waiting' ? 'cancel' : 'stop')}
          </button>
        ) : (
          <button className="primary" onClick={start}>
            {finished ? <Check /> : usingMic ? <Mic /> : <Play />}
            {t(usingMic ? 'testMic' : 'playSample')}
          </button>
        )}
      </div>
    </Dialog>
  )
}
