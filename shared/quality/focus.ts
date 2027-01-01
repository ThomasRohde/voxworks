// Passage lenses are human review shortcuts. Both the browser and the
// offline measurements use the same definitions. They do not predict WER.
import {flagsFor, type Flag} from './evidence.ts'
import type {Locale} from '../languages.ts'

export const focuses = ['sound','meaning'] as const
export type Focus = typeof focuses[number]
export type Filter = 'all'|Flag|Focus

const emphasis: Record<Focus,ReadonlySet<Flag>> = {
  sound: new Set(['language', 'audio', 'omission', 'disagreement', 'speaker']),
  meaning: new Set(['number', 'currency', 'unit', 'date', 'negation', 'commitment']),
}
export function fits(item:{flags:readonly Flag[]}, filter:Filter) {
  if(filter==='sound'||filter==='meaning')return item.flags.some(f=>emphasis[filter].has(f))
  return filter==='all'||item.flags.includes(filter)
}

// Sum the union within each recording. Dictation sections have their own
// clocks, so 00:04 in one section can never mask 00:04 in another.
export function passageSeconds(rows:readonly {section:string;start:number;end:number}[]) {
  const until=new Map<string,number>()
  let duration=0
  for(const item of rows.slice().sort((a,b)=>a.start-b.start)){
    if(!Number.isFinite(item.end)||!Number.isFinite(item.start)||item.end<=item.start)continue
    const through=until.get(item.section)??0
    duration+=Math.max(0,item.end-Math.max(through,item.start))
    until.set(item.section,Math.max(item.end,through))
  }
  return duration
}

// Reproduce the original string exactly, including combining marks, spacing,
// punctuation and typographic minus. Decoration never enters the editor,
// the comparison, clipboard text, vocabulary or export.
export function details(text:string,language:Locale) {
  const result:{text:string;mark:boolean}[]=[]
  const flags=flagsFor(text,language)
  const relevant=flags.filter(f=>f==='identity'||emphasis.meaning.has(f))
  if(!relevant.length)return [{text,mark:false}]
  let from=0,count=0
  for(const m of text.matchAll(/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*|[+−-]?\p{N}+(?:[.,:/-]\p{N}+)*|[%€£$¥]/gu)){
    const raw=m[0]
    const tags=flagsFor((count?'x ':'')+raw,language)
    if(relevant.includes('unit')&&flagsFor('1 '+raw,language).includes('unit'))tags.push('unit')
    if(raw==='May'&&relevant.includes('date'))tags.push('date')
    count++
    if(!tags.some(f=>relevant.includes(f)))continue
    if(from<m.index)result.push({text:text.slice(from,m.index),mark:false})
    result.push({text:raw,mark:true})
    from=m.index+raw.length
  }
  if(from<text.length)result.push({text:text.slice(from),mark:false})
  return result
}
