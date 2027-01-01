import type { Choice, Locale } from './languages.ts'
import type { PairPreference, Profile } from './schema.ts'

export type PairLanguage = 'da-DK' | 'en-GB' | 'en-US'

export function preferredLanguage(profile: Profile): Locale {
  return profile.recognition === 'auto' ? (profile.autoFallback ?? profile.language) : profile.recognition
}

export function asPair(profile: Profile): PairPreference {
  if (profile.languagePair) return profile.languagePair
  const manual = preferredLanguage(profile)
  return {
    enabled: false,
    side: manual === 'da-DK' || (!manual.startsWith('en-') && profile.language === 'da-DK') ? 'da' : 'en',
    english: manual === 'en-US' ? 'en-US' : 'en-GB',
  }
}

export function pairLanguage(pair: PairPreference): PairLanguage {
  return pair.side === 'da' ? 'da-DK' : pair.english
}

export function setRecognition(p: Profile, choice: Choice): Profile {
  const next = { ...p, recognition: choice }
  if (choice === 'auto') next.autoFallback = preferredLanguage(p)
  else delete next.autoFallback
  if (p.languagePair) {
    const english = choice === 'en-US' || choice === 'en-GB' ? choice : p.languagePair.english
    const side = choice === 'da-DK' ? 'da' : choice === english ? 'en' : p.languagePair.side
    next.languagePair = { ...p.languagePair, enabled: false, side, english }
  }
  return next
}

export function setManualPair(profile: Profile, enabled: boolean, lang?: PairLanguage): Profile {
  const pair = asPair(profile)
  const next = { ...profile, languagePair: { ...pair, enabled } }
  if (enabled) {
    next.recognition = preferredLanguage(profile)
    delete next.autoFallback
  }
  if (lang) {
    next.languagePair.side = lang === 'da-DK' ? 'da' : 'en'
    if (lang !== 'da-DK') next.languagePair.english = lang
  }
  return next
}
