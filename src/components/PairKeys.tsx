import { useEffect } from 'react'
import { ArrowLeftRight, X } from 'lucide-react'
import { pairLanguage, type PairLanguage } from '../../shared/language-pair.ts'
import type { PairPreference } from '../../shared/schema.ts'
import { languages, type Choice, type Locale } from '../../shared/languages.ts'
import { useText } from '../i18n.ts'
import { manualPair } from '../store.ts'
import { flipLanguage, holdLanguage } from '../speech/controller.ts'
import { pairKey } from '../speech/pair-key.ts'

export function PairKeys({
  pair,
  recording,
  busy,
  lock,
  decoded,
}: {
  pair: PairPreference
  recording: boolean
  busy: boolean
  lock?: Choice
  decoded?: Locale
}) {
  const t = useText()
  const requested = recording && lock && lock !== 'auto' ? lock : pairLanguage(pair)
  const pending = recording && requested !== decoded
  const next = requested === 'da-DK' ? pair.english : 'da-DK'
  const disabled = busy && !recording
  const select = (value: PairLanguage) => {
    if (value === requested || disabled) return
    if (recording) holdLanguage(value)
    else manualPair(true, value)
  }
  useEffect(() => {
    if (!recording) return
    function onKey(e: KeyboardEvent) {
      if (!pairKey(e)) return
      e.preventDefault()
      flipLanguage()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [recording])
  const pick = (language: PairLanguage, label: string) => (
    <button
      type="button"
      disabled={disabled}
      className="pair-choose"
      aria-label={t(label)}
      aria-pressed={requested === language}
      title={languages[language].name}
      onClick={() => select(language)}
    >
      {language === 'da-DK' ? 'DA' : 'EN'}
    </button>
  )
  return (
    <div className="input-language pair-language hand-switch">
      <div role="group" aria-label={t('pairTitle')} className="language-lock">
        {pick('da-DK', 'lockDanish')}
        <button
          type="button"
          disabled={disabled}
          className="pair-swap"
          aria-keyshortcuts={recording ? 'F8' : undefined}
          aria-label={t('pairSwap') + ' · ' + languages[next].name}
          aria-description={t('pairKeys')}
          title={t('pairKeys')}
          onClick={() => select(next)}
        >
          <ArrowLeftRight aria-hidden="true" />
          <kbd>F8</kbd>
        </button>
        {pick(pair.english, 'lockEnglish')}
      </div>
      {!busy && (
        <button
          type="button"
          className="pair-off"
          aria-label={t('pairBack')}
          title={t('pairBack')}
          onClick={() => manualPair(false)}
        >
          <X />
        </button>
      )}
      <span
        className="pair-status"
        role="status"
        aria-atomic="true"
        data-pending={pending}
        data-language={requested}
        data-decoded={recording ? decoded : undefined}
      >
        <span className="sr-only">{t(pending ? 'pairNext' : 'pairActive')} · </span>
        {pending ? t('pairNext') + ' · ' : ''}
        {languages[requested].name}
      </span>
    </div>
  )
}
