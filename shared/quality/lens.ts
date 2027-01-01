import type { Doc, Section, SpeakerSheet } from '../schema.ts'
import type { Finding } from './check.ts'
import type { Locale } from '../languages.ts'
import { joinWords, type Word } from '../asr.ts'
import {sameLanguage} from './window.ts'
import { flagsFor, reviewOnly, spliceWords, validWords, type Evidence, type Flag } from './evidence.ts'

export const maxEvidence=1500
export type Issue=Evidence&{section:string; excerpt:string}
function visibleWord(t:string){return /[\p{L}\p{M}\p{N}]/u.test(t)}
function at(text:string,needle:string,lead?:string,trail?:string) {
  if(!needle){
    if(lead===undefined||trail===undefined)return
    if(!lead&&!trail)return text?undefined:0
    const both=lead+trail
    const p=text.indexOf(both)
    return p<0||text.indexOf(both,p+1)!==-1?undefined:p+lead.length
  }
  let found: number|undefined
  let i=0
  while(i<=text.length) {
    const j=text.indexOf(needle,i)
    if(j<0)break
    const end=j+needle.length
    const left=lead!==undefined?text.slice(0,j).endsWith(lead):!(j>0&&visibleWord(text[j-1])&&visibleWord(needle[0]??''))
    const right=trail!==undefined?text.slice(end).startsWith(trail):!(end<text.length&&visibleWord(text[end])&&visibleWord(needle.at(-1)??''))
    if(left&&right){
      if(found!==undefined)return
      found=j
    }
    i=j+1
  }
  return found
}
// Never search-and-replace a repeated phrase across a meeting. If a
// separate edit touched this specific anchor, make the user resolve it.
export function locate(text:string,e:Evidence) {
  const spoken=e.applied??e.from
  const start=at(text,spoken,e.lead,e.trail)
  return start===undefined?undefined:{start,end:start+spoken.length,spoken}
}
export function attach(section:Section,item:Evidence) {
  const prev=section.evidence??[]
  const exists=prev.some(e=>e.id===item.id)
  if(!exists&&prev.length>=maxEvidence)return section
  return {...section,evidence:exists?prev.map(e=>e.id===item.id?item:e):[...prev,item]}
}
type Action = {type:'undo'|'confirm'|'dismiss'|'restore'}|{type:'edit';text:string;preview?:Evidence['alternative']}
export function review(section:Section,item:Evidence,action:Action):Section|undefined {
  const prior=section.evidence?.find(e=>e.id===item.id)
  if(prior && (prior.state!==item.state||prior.applied!==item.applied))return
  const e: Evidence={...(prior??item)}
  Reflect.deleteProperty(e,'section')
  Reflect.deleteProperty(e,'excerpt')
  if(!prior&&(section.evidence?.length??0)>=maxEvidence)return
  if(action.type==='confirm'||action.type==='dismiss'||action.type==='restore') {
    return attach(section,{...e,state:action.type==='confirm'?'confirmed':action.type==='dismiss'?'dismissed':'open'})
  }
  const span=locate(section.text,e)
  if(!span)return
  let candidate=action.type==='edit'?action.text.trim():e.previous
  if(candidate===undefined||candidate.length>8000||(!candidate&&action.type==='edit'))return
  const left=section.text.slice(0,span.start)
  const right=section.text.slice(span.end)
  if(!span.spoken&&action.type==='edit'){
    if(left&&!/\s$/u.test(left))candidate=' '+candidate
    if(right&&!/^\s|^[.,!?]/u.test(right))candidate+=' '
  }
  // A local preview is transient. Persist the timed reading only after
  // its wording has been deliberately selected, never on a plain confirm.
  if(action.type==='edit'&&action.preview&&!e.alternative&&
    validWords(action.preview.words,e)&&joinWords(action.preview.words).trim()===candidate.trim()){
    e.alternative=action.preview
    const flags=new Set(e.flags)
    flags.add('disagreement')
    if(e.language!==action.preview.language)flags.add('language')
    for(const f of flagsFor(candidate,action.preview.language))flags.add(f)
    e.flags=Array.from(flags)
  }
  const change=action.type==='edit'?{
    state:'corrected' as const,applied:candidate,previous:e.previous??span.spoken,
    lead:left.slice(-28),trail:right.slice(0,28)
  }:{
    state:'open' as const,applied:undefined,previous:undefined,
    lead:left.slice(-28),trail:right.slice(0,28)
  }
  return attach({...section,text:left+candidate+right},{...e,...change})
}

// A decoder choice describes a span of speech, never a speaker or a
// nationality. Save only changes, preserving single-language v1 documents.
type Runs=NonNullable<Section['languageRuns']>
export function languageRuns(base:Pick<Section,'language'|'languageRuns'|'words'>,lang:Locale,start:number):Section['languageRuns']{
  if(!base.words.length||!base.language||start<=0||!Number.isFinite(start))return base.languageRuns
  const rows=base.languageRuns??[{language:base.language,start:0}]
  const last=rows.at(-1)!
  if(last.language===lang||last.start>=start)return base.languageRuns
  return [...rows,{start,language:lang}]
}

export function clipLanguages(choices:{at:number;language:Locale}[]):Section['languageRuns']{
  const result:Runs=[]
  for(const entry of choices){
    const previous=result.at(-1)
    if(!previous)result.push({start:0,language:entry.language})
    else if(entry.language!==previous.language&&entry.at>previous.start)
      result.push({start:entry.at,language:entry.language})
  }
  return result.length>1?result:undefined
}

// Prefix ends allow long overlapping turns to begin arbitrarily far
// before the passage. A multi-speaker edit always needs human review.
function speakerRisk(sheet:SpeakerSheet|undefined){
  if(!sheet?.turns.length)return (_start:number,_end:number,_crossing=false)=>false
  const turns=sheet.turns
  const ends=new Float64Array(turns.length)
  for(let i=0;i<turns.length;i++)ends[i]=Math.max(turns[i].end,ends[i-1]??0)
  return (start:number,end:number,crossing=false)=>{
    let lo=0,hi=ends.length
    while(lo<hi){
      const mid=(lo+hi)>>1
      if(ends[mid]<=start)lo=mid+1
      else hi=mid
    }
    let speaker:string|undefined
    for(let i=lo;i<turns.length&&turns[i].start<end;i++){
      const t=turns[i]
      if(t.end<=start)continue
      if(t.uncertain||t.overlap||t.speaker.endsWith('-unknown')||(crossing&&speaker&&speaker!==t.speaker))return true
      speaker=t.speaker
    }
    return false
  }
}
export function placeInGap(section:Section,item:Evidence){
  if(item.from||item.reason!=='omission')return item
  const preceding=section.words.filter(w=>w.end<=item.start+.05).slice(-4)
  const following=section.words.filter(w=>w.start>=item.end-.05).slice(0,4)
  const lead=joinWords(preceding).trim(),trail=joinWords(following).trim()
  if(!lead&&!trail&&section.text)return item
  const j=lead?at(section.text,lead):0
  if(j===undefined)return item
  const insert=j+lead.length
  if(trail&&!section.text.slice(insert).trimStart().startsWith(trail))return item
  if(!trail&&section.text.slice(insert).trim())return item
  return {...item,lead:section.text.slice(Math.max(0,insert-28),insert),trail:section.text.slice(insert,insert+28)}
}

// Keep the original engine timing in the document. For a selected
// alternative, project its own timed tokens for speaker review and export.
export function reviewedWords(s:Pick<Section,'text'|'words'|'evidence'>) {
  let words=s.words
  for(const item of s.evidence??[]){
    if(!item.alternative||!item.applied||item.applied.trim()!==joinWords(item.alternative.words).trim()||!locate(s.text,item))continue
    const next=spliceWords(words,item.alternative.words,item)
    if(next)words=next.result
  }
  return words
}

// Apply a finding once, after all live commits are settled. Editing, existing
// replacements, ambiguity or overlap each veto automatic substitution.
export function settle(section:Section,findings:Finding[],allow:boolean,sheet?:SpeakerSheet) {
  let result=section
  const risk=speakerRisk(sheet)
  const safe=allow&&section.text===section.corrected&&!section.hits.length
  for(const {item:raw,recommend} of findings){
    const item={...placeInGap(result,raw)}
    if(risk(item.start,item.end,true)&&!item.flags.includes('speaker'))
      item.flags=[...item.flags,'speaker']
    if(safe&&recommend&&item.alternative&&!reviewOnly(item)&&item.state==='open'){
      const updated=review(result,item,{type:'edit',text:joinWords(item.alternative.words)})
      if(updated){
        result={...updated,evidence:updated.evidence?.map(e=>e.id===item.id?{...e,state:'changed'}:e)}
        continue
      }
    }
    result=attach(result,item)
  }
  return result
}

function sections(section:Section,lang:Locale,sheet:SpeakerSheet|undefined) {
  const issues:Issue[]=[]
  const risk=speakerRisk(sheet)
  const runs=section.languageRuns??[]
  let run=0,change=false,language=runs[0]?.language??lang
  const shown=reviewedWords(section)
  // Repeated phrases are safe to locate only if their neighbouring
  // characters disambiguate them. Compute them in one pass on the
  // unchanged transcript. A manual edit invalidates positional guesses.
  const text=section.text
  const compact=(s:string)=>s.replace(/\s+/gu,' ').trim()
  let timed=compact(joinWords(shown))===compact(text)
  let cursor=0
  const recorded=section.evidence??[]
  const append=(item:Evidence)=>{
    const span=locate(section.text,item)
    const excerpt=span?section.text.slice(Math.max(0,span.start-55),span.end+55):item.applied??item.from
    issues.push({...item,section:section.id,excerpt})
  }
  for(const item of recorded)append(item)
  let group:Word[]=[]
  const flush=(i:number)=>{
    if(!group.length)return
    const words=group
    group=[]
    const changed=change
    change=false
    const from=joinWords(words).trim()
    if(timed)while(cursor<text.length&&/\s/u.test(text[cursor]))cursor++
    const offset=cursor
    timed=timed&&text.startsWith(from,cursor)
    if(timed)cursor+=from.length
    const start=Math.max(0,words[0].start)
    const end=words.at(-1)!.end
    if(end<=start||end-start>32)return
    const flags:Flag[]=flagsFor(from,language)
    if(changed)flags.push('language')
    if(risk(start,end))flags.push('speaker')
    if(!from||from.length>8000||!flags.length)return
    const id='word-'+i+'-'+Math.round(start*1000)
    if(recorded.some(r=>r.id===id||r.start<=start&&r.end>=end&&flags.every(f=>r.flags.includes(f))))return
    const item:Evidence={id,language,start,end,from,words,flags,state:'open'}
    const j=timed?offset:text.indexOf(from)
    if(j!==-1&&text.startsWith(from,j)&&(timed||text.lastIndexOf(from)===j)){
      item.lead=section.text.slice(Math.max(0,j-28),j)
      item.trail=section.text.slice(j+from.length,j+from.length+28)
    }
    append(item)
  }
  for(let i=0;i<shown.length;i++){
    const w=shown[i]
    while(run+1<runs.length&&runs[run+1].start<=(w.start+w.end)/2){
      flush(i)
      const next=runs[++run].language
      change=change||!sameLanguage(language,next)
      language=next
    }
    if(group.length&&(group.length>=10||w.start-group.at(-1)!.end>.9||w.end-group[0].start>7))flush(i)
    group.push(w)
    if(/[.!?…]$/u.test(w.text))flush(i+1)
  }
  flush(shown.length)
  return issues.sort((a,b)=>a.start-b.start)
}
export function lens(doc:Doc) {
  return doc.sections.flatMap(s=>sections(s,s.language??doc.language,
    doc.speakers?.find(t=>t.scope===(doc.kind==='transcribe'?doc.id:s.id))))

}
