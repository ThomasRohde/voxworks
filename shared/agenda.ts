import { topicEntries } from './catalogue.ts'
import { dictionaryKeys } from './vocabulary.ts'

// Build suggestions only. Never copy a pasted invitation into a profile,
// decoder prompt or transcript. The user must choose each individual term.
const known = new Map<string, string>()
for (const key of dictionaryKeys)
  for (const { to, spellings } of topicEntries(key)) {
    for (const spelling of spellings) known.set(spelling.toLowerCase(), to)
    known.set(to.toLowerCase(), to)
  }
const ignore = new Set(
  'agenda møde mødet mødeindkaldelse dagsorden vedr mødedeltagere deltagere mødeleder mødeindhold invitation deltag join attendee attendees participants microsoft teams meeting meetings topic topics item items subject emne re fw sv fwd to cc from fra til sent send ert date time when where location tidspunkt dato sted on for ved med og with of and om or eller i på in the of via notes update review status welcome velkommen intro discussion minutes follow opfølgning discussion through decision beslutning punkt åben åbne event working title microsoft outlook monday tuesday wednesday thursday friday saturday sunday mandag tirsdag onsdag torsdag fredag lørdag søndag'.split(
    ' ',
  ),
)
const token = /[\p{L}\d]+(?:[./'’+-][\p{L}\d]+)*/gu
const name = /^\p{Lu}[\p{Ll}\p{M}]+(?:[-'’]\p{Lu}?[\p{Ll}\p{M}]+)*$/u
const abbr = /^\p{Lu}[\p{Lu}\d/-]{1,14}$/u
const camel = /^\p{L}[\p{L}\d]*\p{Ll}\p{Lu}[\p{L}\d]+$/u
const normal = (s: string) => s.toLowerCase()
export function agendaSuggestions(text: string) {
  const hints = new Map<string, string>()
  const add = (phrase: string) => {
    const key = normal(phrase)
    if (!ignore.has(key) && phrase.length <= 80 && !hints.has(key)) hints.set(key, phrase)
  }
  for (const raw of text.slice(0, 12000).normalize('NFC').split(/\r?\n/)) {
    // Skip boilerplate, invitations' connection details and web links.
    // These are usability filters, not a redaction or secret scanner.
    if (
      /\b(?:passcode|password|passphrase|adgangskode|adgangskod|kodeord|møde-id|meeting id|conference id|dial-in|pin|join now|join the meeting)\b/i.test(
        raw,
      )
    )
      continue
    const line = raw.replace(
      /(?:https?:\/\/|www\.)\S+|\S*@\S+|\S+\.(?:dk|com|net|org|io|se|no|fi|lt)\b\S*/gi,
      ',',
    )
    const tokens = [...line.matchAll(token)]
    for (let i = 0; i < tokens.length && hints.size < 48;) {
      const start = tokens[i].index
      const word = tokens[i][0]
      let matched = 0
      for (let span = Math.min(5, tokens.length - i); span > 0; span--) {
        const last = tokens[i + span - 1]
        const phrase = line.slice(start, last.index + last[0].length).replace(/\s+/g, ' ')
        const term = known.get(normal(phrase))
        if (term) {
          add(term)
          matched = span
          break
        }
      }
      if (matched) {
        i += matched
        continue
      }
      const candidate = (w: string) => name.test(w) && !ignore.has(normal(w)) && !known.has(normal(w))
      if (candidate(word)) {
        let end = i
        while (
          end + 1 < tokens.length &&
          end - i < 2 &&
          candidate(tokens[end + 1][0]) &&
          /^\s+$/.test(line.slice(tokens[end].index + tokens[end][0].length, tokens[end + 1].index))
        )
          end++
        if (end > i || word.length >= 4)
          add(
            tokens
              .slice(i, end + 1)
              .map((t) => t[0])
              .join(' '),
          )
        i = end
      } else if (abbr.test(word) || camel.test(word)) add(word)
      i++
    }
  }
  return [...hints.values()]
}
