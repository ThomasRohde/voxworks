import lock from './assets.json' with { type: 'json' }
import speakers from './speaker-assets.json' with { type: 'json' }

const nordic = 'nl-sv-no-da-is-af'
const bundled = {
  'da-DK': { name: 'Dansk', code: 'da', id: 'da', pack: nordic },
  'sv-SE': { name: 'Svenska', code: 'sv', id: 'sv', pack: nordic },
  'nb-NO': { name: 'Norsk · Bokmål', code: 'no-Bokmål', id: 'no', pack: nordic },
  'nn-NO': { name: 'Norsk · Nynorsk', code: 'no-Nynorsk', id: 'nn', pack: nordic },
  'lt-LT': { name: 'Lietuvių', code: 'lt', id: 'lt', pack: 'lt-lv' },
  'fi-FI': { name: 'Suomi', code: 'fi', id: 'fi', pack: 'hu-fi-et' },
  'en-GB': { name: 'English (UK)', code: 'en', id: 'en', pack: 'en-ru-uk' },
  'en-US': { name: 'English (US)', code: 'en', id: 'en', pack: 'en-ru-uk' },
} as const
export type Locale = keyof typeof bundled | `${string}-${string}`
export type Choice = Locale | 'auto'
export type Pack = string
export type Language = { name: string; code: string; id: string; pack: Pack }
export const languages: Record<Locale, Language> = { ...bundled }
export type Asset = (typeof lock.files)[keyof typeof lock.files]
export const revision = lock.revision
export const files = { ...lock.files, ...speakers.files }
export const locales = Object.keys(languages) as Locale[]
export const packs = Array.from(new Set(locales.map((l) => languages[l].pack)))
export const automaticPacks = [...packs]
export const builtInLocales = [...locales]
export interface Extension {
  name: string
  version: string
  voxworksSpeech: {
    abi: 10
    pack: string
    size: number
    sha256: string
    languages: { locale: Locale; name: string; code: string }[]
  }
}
const extras = new Map<string, Asset>()
export const extensions: Extension[] = []
export function register(pack: Extension) {
  const { name, version, voxworksSpeech: m } = pack
  const previous = extensions.find((p) => p.name === name)
  if (previous && JSON.stringify(pack) === JSON.stringify(previous)) return
  if (
    previous ||
    packs.includes(m.pack) ||
    m.languages.some(({ locale }) => Object.hasOwn(languages, locale))
  )
    throw new Error('Language or pack already registered')
  extras.set(m.pack, {
    package: name,
    version,
    path: m.pack + '.tzf.gz',
    file: 'models/' + m.pack + '.tzf.bin',
    size: m.size,
    sha256: m.sha256,
  })
  packs.push(m.pack)
  for (const { locale, name, code } of m.languages) {
    languages[locale] = { name, code, id: locale.split('-')[0], pack: m.pack }
    locales.push(locale)
  }
  extensions.push(pack)
}
export const packAsset = (pack: Pack): Asset =>
  extras.get(pack) ?? files[`${pack}.tzf.gz` as keyof typeof files]
export const packLanguages = (pack: Pack) => locales.filter((l) => languages[l].pack === pack)
export function resolveLanguage(value: string): Locale | undefined {
  const match = (s: string) => s.toLowerCase() === value.toLowerCase()
  return locales.find((l) => [l, languages[l].code, languages[l].id, l.split('-')[0]].some(match))
}
export function identifyLocale(code: string, preference: Locale): Locale | undefined {
  if (code === 'en' && preference === 'en-US') return preference
  if (code.startsWith('no') && preference === 'nn-NO') return preference
  return resolveLanguage(code)
}

export async function verify(asset: Asset, bytes: ArrayBuffer) {
  if (bytes.byteLength !== asset.size) throw new Error('integrity')
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  const hex = Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, '0')).join('')
  if (hex !== asset.sha256) throw new Error('integrity')
  return bytes
}
export async function inflate(bytes: ArrayBuffer) {
  return new Uint8Array(
    await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(),
  )
}
