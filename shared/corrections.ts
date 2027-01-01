import { nearCue,relevant } from './quality/context.ts'
import type { Rule, Hit, Workspace, Studio } from './schema.ts'
import type { Locale } from './languages.ts'
import { dictionaryOf, tongue, domains, dictionaryKey } from './vocabulary.ts'
import { topicEntries } from './catalogue.ts'

export interface Scope {
  language: Locale
  profile: string
  workspace: Workspace
  document?: string
  recent?: string
}
export function applies(rule: Rule, ctx: Scope) {
  return (
    rule.enabled &&
    (!rule.document || rule.document === ctx.document) &&
    (!rule.profile || rule.profile === ctx.profile) &&
    (!rule.workspace || rule.workspace === ctx.workspace) &&
    (!rule.language ||
      rule.language === ctx.language ||
      (!!dictionaryOf(rule) && tongue(rule.language) === 'en' && tongue(ctx.language) === 'en'))
  )
}
function priority(r: Rule) {
  return (r.near ? 0.5 : 0) + (r.document ? 8 : 0) + (r.profile ? 4 : 0) + (r.workspace ? 2 : 0) + (r.language ? 1 : 0)
}
// Context biasing is separate from deterministic substitution. Only explicitly opted-in
// preferred spellings reach the local decoder, bounded to keep the streaming job responsive.
export function recognitionHints(rules: Rule[], ctx: Scope) {
  const terms = new Set<string>()
  for (const rule of rules
    .filter((r) => r.hint && !r.near && !dictionaryOf(r) && applies(r, ctx))
    .sort((a, b) => priority(b) - priority(a) || b.modified - a.modified)) {
    if (rule.to.length <= 100) terms.add(rule.to.replace(/[\x00-\x1f]+/g, ' '))
    if (terms.size === 64) break
  }
  return [...terms].join('\n')
}
export interface Vocabulary {
  priority: string
  personal: string
  topics: string
}
export function vocabulary(rules: Rule[], ctx: Scope, brief: string[] = []): Vocabulary {
  let personal = recognitionHints(rules, ctx)
  // Promote an explicit personal hint when its spelling or local spoken
  // form recently occurred. Context-dependent corrections never become
  // unconditional decoder prompts. Do not rank unknown or disabled rules.
  if(ctx.recent&&personal){
    const choices=rules.filter(r=>r.hint&&!r.near&&!dictionaryOf(r)&&applies(r,ctx)&&r.to.length<=100)
    const byAlias=new Map<string,string>()
    for(const r of choices.slice(0,256)){
      const term=r.to.replace(/[\x00-\x1f]+/g,' ')
      for(const form of [r.to,r.from])if(!byAlias.has(form))byAlias.set(form,term)
    }
    const selected=relevant(ctx.recent,[...byAlias.keys()],ctx.language).map(v=>byAlias.get(v)!)
    if(selected.length)personal=[...new Set([...selected,...personal.split('\n')])].slice(0,64).join('\n')
  }
  const priority = brief.slice(0, 12).join('\n')
  const lang = tongue(ctx.language)
  const groups = new Map<string, string[]>()
  if (lang) for (const domain of domains) groups.set(dictionaryKey(domain, lang), [])
  for (const r of rules) {
    const key = dictionaryOf(r)
    if (!key || !applies(r, ctx) || !groups.has(key)) continue
    groups.set(
      key,
      topicEntries(key).map((e) => e.to),
    )
  }
  const words = new Set<string>()
  if(ctx.recent&&!priority&&!personal)
    for(const term of relevant(ctx.recent,[...groups.values()].flat(),ctx.language,6))words.add(term)
  const lists = [...groups.values()]
  for (let i = 0; words.size < 32 && lists.some((list) => i < list.length); i++) {
    for (const list of lists) if (list[i] && words.size < 32) words.add(list[i])
  }
  return { priority, personal, topics: [...words].join('\n') }
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const key = (s: string, locale: Locale) =>
  s.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase(locale)
function pattern(from: string, to: string) {
  const phrase = from.normalize('NFC').trim().split(/\s+/u).map(escape).join('[^\\S\\r\\n]+')
  if (!phrase) return []
  const re = new RegExp('(?<![\\p{L}\\p{N}\\p{M}_])' + phrase + '(?![\\p{L}\\p{N}\\p{M}_])', 'giu')
  return [{ re, from, to }]
}
// Only product-owned strings enter this cache. User terms do not outlive
// their scope or remain in memory after a profile is removed.
const builtin = new Map<string, ReturnType<typeof pattern>>()
function patterns(rule: Rule) {
  const group = dictionaryOf(rule)
  if (!group) return pattern(rule.from, rule.to)
  if (!builtin.has(group)) {
    const list = topicEntries(group).flatMap(({ to, spellings }) =>
      spellings.flatMap((from) => pattern(from, to)),
    )
    builtin.set(group, list)
  }
  return builtin.get(group)!
}
export function conflicts(rule: Rule, rules: Rule[]) {
  return rules.filter(
    (r) =>
      r.id !== rule.id &&
      r.enabled &&
      rule.enabled &&
      r.to !== rule.to &&
      (['language', 'workspace', 'profile', 'document'] as const).every(
        (k) => !r[k] || !rule[k] || r[k] === rule[k],
      ) &&
      key(r.from, r.language ?? rule.language ?? 'en-GB') ===
        key(rule.from, r.language ?? rule.language ?? 'en-GB'),
  )
}
// Leftmost, longest match, then most specific, newest and stable ID. Offsets refer to
// corrected text. Every match is against the input, never a previous replacement.
export function correct(raw: string, rules: Rule[], ctx: Scope): { text: string; hits: Hit[] } {
  const text = raw.normalize('NFC')
  const candidates: { rule: Rule; start: number; end: number; value: string; to: string }[] = []
  for (const rule of rules) {
    if (!applies(rule, ctx)) continue
    for (const { from, to, re } of patterns(rule)) {
      for (const match of text.matchAll(re)) {
        if (key(match[0], ctx.language) !== key(from, ctx.language)) continue
        if(rule.near&&!nearCue(text,match.index,match.index+match[0].length,rule.near,ctx.language))continue
        candidates.push({ rule, start: match.index, end: match.index + match[0].length, value: match[0], to })
      }
    }
  }
  // A built-in spelling must never shadow a user's rule, even a shorter one.
  const custom = candidates.filter((c) => !dictionaryOf(c.rule))
  const ranked = candidates.filter(
    (c) => !dictionaryOf(c.rule) || !custom.some((other) => other.start < c.end && other.end > c.start),
  )
  ranked.sort(
    (a, b) =>
      a.start - b.start ||
      b.end - a.end ||
      priority(b.rule) - priority(a.rule) ||
      b.rule.modified - a.rule.modified ||
      (a.rule.id < b.rule.id ? -1 : 1),
  )
  let cursor = 0,
    out = ''
  const hits: Hit[] = []
  for (const c of ranked) {
    if (c.start < cursor) continue
    out += text.slice(cursor, c.start)
    if (c.value !== c.to) hits.push({ id: c.rule.id, from: c.value, to: c.to, offset: out.length })
    out += c.to
    cursor = c.end
  }
  return { text: out + text.slice(cursor), hits }
}
export function changeRule(s: Studio, id: string, next: Rule | null): Studio {
  const before = s.rules.find((r) => r.id === id) ?? null
  const rest = s.rules.filter((r) => r.id !== id)
  return {
    ...s,
    rules: next ? [next, ...rest] : rest,
    history: [{ before, after: next, at: Date.now() }, ...s.history].slice(0, 100),
  }
}
export function countHits(rules: Rule[], hits: Hit[], delta = 1) {
  const usage = new Map<string, number>()
  hits.forEach((h) => usage.set(h.id, (usage.get(h.id) ?? 0) + delta))
  return rules.map((r) => (usage.has(r.id) ? { ...r, uses: Math.max(0, r.uses + usage.get(r.id)!) } : r))
}
// Expand a contiguous edit to word boundaries. Never learn merely because a suggestion exists.
export function suggestion(before: string, after: string) {
  let left = 0,
    right = 0
  while (left < before.length && before[left] === after[left]) left++
  while (
    right < Math.min(before.length, after.length) - left &&
    before[before.length - 1 - right] === after[after.length - 1 - right]
  )
    right++
  const word = /[\p{L}\p{M}\p{N}_]/u
  while (left > 0 && word.test(before[left - 1])) left--
  while (right > 0 && word.test(before[before.length - right])) right--
  const from = before.slice(left, before.length - right).trim()
  const to = after.slice(left, after.length - right).trim()
  if (!from || !to || from === to || from.length > 100 || to.length > 100 || /[\r\n]/.test(from + to))
    return null
  return { from, to }
}
