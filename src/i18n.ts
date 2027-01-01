import { useStudio, current } from './store.ts'
import type { Locale } from '../shared/languages.ts'
import labels from './locales/common.txt?raw'
import tools from './locales/tools.txt?raw'
import errors from './locales/errors.txt?raw'
import guidance from './locales/guidance.txt?raw'
import live from './locales/live.txt?raw'
import inputs from './locales/inputs.txt?raw'
import vocabulary from './locales/vocabulary.txt?raw'
import quality from './locales/quality.txt?raw'
import speakers from './locales/speakers.txt?raw'
const order: Locale[] = ['en-GB', 'da-DK', 'sv-SE', 'nb-NO', 'nn-NO', 'lt-LT', 'fi-FI']
const messages = new Map<string, string[]>()
export function registerMessages(file: string) {
  for (const line of file.trim().split(/\r?\n/)) {
    const [id, ...versions] = line.split('|')
    if (id) messages.set(id, versions)
  }
}
for (const file of [labels, tools, errors, guidance, live, inputs, vocabulary, speakers, quality])
  registerMessages(file)
export function translate(key: string, lang: Locale = current().data.settings.ui) {
  const row = messages.get(key)
  return row?.[order.indexOf(lang)] || row?.[0] || key
}
export function useText() {
  const { data } = useStudio()
  return (key: string) => translate(key, data.settings.ui)
}
