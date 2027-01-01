import type { Rule, Studio } from './schema.ts'
import type { Locale } from './languages.ts'

export const domains = ['banking', 'it', 'meetings'] as const
export type Domain = (typeof domains)[number]
export const tongues = ['da', 'en'] as const
export type Tongue = (typeof tongues)[number]
export const dictionaryKey = (domain: Domain, language: Tongue) => 'vw1_' + domain + '_' + language
export const dictionaryKeys = domains.flatMap((d) => tongues.map((l) => dictionaryKey(d, l)))
export function tongue(lang: Locale) {
  if (lang === 'da-DK') return 'da'
  if (lang === 'en-US' || lang === 'en-GB') return 'en'
}

// One inert, versioned reference per topic and language travels in v1
// Lexicon files. Never trust an imported prefix to hide a custom rule.
export function dictionaryOf(r: Rule) {
  if (
    r.kind !== 'corporate' ||
    !r.profile ||
    !r.language ||
    r.workspace ||
    r.document ||
    r.hint ||
    r.near ||
    !r.id.startsWith('vw1_')
  )
    return
  const key = r.id.slice(0, r.id.lastIndexOf('_'))
  if (
    r.from === key &&
    r.to === key &&
    dictionaryKeys.includes(key) &&
    key.endsWith('_' + tongue(r.language))
  )
    return key
}
export function enabledDictionaries(state: Studio) {
  const selected = new Set<string>()
  for (const r of state.rules) {
    if (r.profile !== state.settings.profile || !r.enabled) continue
    const key = dictionaryOf(r)
    if (key) selected.add(key)
  }
  return selected
}

export function meetingTerms(input: string) {
  const unique = new Map<string, string>()
  for (const raw of input.normalize('NFC').split(/[,;\r\n]/u)) {
    const term = raw
      .replace(/[\x00-\x1f]+/g, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
    if (!term || term.length > 80 || !/\p{L}/u.test(term)) continue
    const key = term.toLowerCase()
    if (!unique.has(key)) unique.set(key, term)
  }
  return [...unique.values()]
}
