// Word scoring has no access to the decoder's decision loop. Call only
// after recognizing the entire clip. No text is retained in the output.
import { joinWords, type Word } from '../../shared/asr.ts'
import type { Locale } from '../../shared/languages.ts'
import type { Doc, Section } from '../../shared/schema.ts'
import { lens, reviewedWords, settle,clipLanguages } from '../../shared/quality/lens.ts'
import { reviewOnly } from '../../shared/quality/evidence.ts'
import { emptyStats } from '../../shared/quality/check.ts'
import { type Quality, uncovered } from '../../shared/quality/window.ts'
import { compare, errors, family, type Observation } from './paired.ts'
import { inspect } from './insights.ts'
import type { adapter } from './node-engine.ts'

export type Output=Awaited<ReturnType<Awaited<ReturnType<typeof adapter>>['run']>>
export type Label=Quality|'baseline'
export type Clip = {
  source:string; locale:Locale; recording:string; condition:string; seconds:number
  input:string; referenceHash:string; speaker?:string; speech?:{start:number;end:number}[]
}
export type Mode='auto'|'manual'|'file'
type Timing={start:number;end:number}

// Keep hand-labelled speech coverage separate from a raw timestamp gap.
// Neither acoustic energy nor word timestamps are a perfect VAD oracle.
export function coverage(seconds:number,words:Word[],speech?:Timing[]) {
  const gaps=uncovered(words,0,seconds,.001)
  const annotations=speech?.slice().sort((a,b)=>a.start-b.start)
  let missed=0,marked=0
  if(annotations){
    let stop=0
    for(const v of annotations) {
      const start=Math.max(v.start,stop),end=Math.min(v.end,seconds)
      if(end>start){
        for(const gap of gaps)missed+=Math.max(0,Math.min(end,gap.end)-Math.max(start,gap.start))
        marked+=end-start
        stop=end
      }
    }
  }
  return {
    timedWords: words.length, gapsAboveOneSecond:gaps.filter(g=>g.end-g.start>1).length,
    longestGap:gaps.reduce((v,r)=>Math.max(v,r.end-r.start),0),
    noTimedWord:gaps.reduce((v,r)=>v+r.end-r.start,0),
    markedSpeech:annotations?marked:null,missedMarked:annotations?missed:null,
    invalidWords:words.filter((w,i)=>w.start<0||w.end<w.start||!Number.isFinite(w.end)||w.start>seconds+.5||
      (i&&w.start<words[i-1].start-.1)).length,
  }
}

export function asDocument(wordList:Word[],duration:number,current:Locale,mode:Mode,findings:Output['findings'],choices:Output['decisions']=[]){
  const text=joinWords(wordList).trim()
  const original:Section={id:'a',language:current,languageRuns:clipLanguages(choices),prompt:'',text,original:text,corrected:text,hits:[],duration,words:wordList}
  // Score one isolated, unedited clip with empty personal vocabulary.
  // File pagination and speaker constraints are exercised in the browser.
  const final=settle(original,findings,mode!=='file')
  const doc:Doc={
    id:'b',kind:mode==='file'?'transcribe':'dictate',profile:'a',title:'',sections:[final],
    language:current,index:0,created:0,updated:0,duration
  }
  return {doc,final}
}
export function measure(
  clip:Clip,expected:string,mode:Mode,label:Label,output:Output|undefined,failed=false
){
  const words=output?.words??[]
  const decisions=output?.decisions??[]
  const findings=output?.findings??[]
  const lang=decisions.at(-1)?.language??clip.locale
  const {doc,final}=asDocument(words,clip.seconds,lang,mode,findings,decisions)
  const raw=compare(expected,final.original,clip.locale)
  const scores=final.text===final.original?raw:compare(expected,final.text,clip.locale)
  const emitted=scores.normalized.emitted
  const timings=reviewedWords(final)
  const issues=label==='baseline'?[]:lens(doc)
  const details=inspect(expected,final.text,clip.locale,issues)
  const initial=mode==='auto'?decisions[0]?.language:undefined
  const changed=final.evidence?.filter(r=>r.state==='changed')??[]
  const before=errors(raw.normalized.words)
  const after=errors(scores.normalized.words)
  // The target label enters only here. Never choose between hypotheses
  // with the reference, even for an apparently obvious improvement.
  let right=0,switched=0,firstMatch:number|null=null
  for(let i=0;i<decisions.length;i++){
    const d=decisions[i]
    if(i&&family(d.language)!==family(decisions[i-1].language))switched++
    if(family(d.language)===family(clip.locale)){
      const until=decisions[i+1]?.at??clip.seconds
      right+=Math.max(0,Math.min(clip.seconds,until)-d.at)
      firstMatch??=d.chosen
    }
  }
  const obs:Observation={
    source:clip.source,locale:clip.locale,condition:clip.condition,mode,recording:clip.recording,
    speaker:clip.speaker,input:clip.input,referenceHash:clip.referenceHash,seconds:clip.seconds,
    status:failed?'failed':emitted?'ok':'empty',detected:initial,scores
  }
  return {
    ...obs,label,raw,metrics:output?.metrics,delays:output?.delays??[],queuedDelays:output?.queuedDelays??[],
    selection:{atStart:initial,atEnd:decisions.at(-1)?.language,
      switched,firstMatch,correctDecoderSeconds:right},
    audit:output?.audit??emptyStats(),
    revisions:{findings:findings.length,alternatives:findings.filter(r=>r.item.alternative).length,
      applied:changed.length,violation:changed.filter(reviewOnly).length,
      helped:Math.max(0,before-after),hurt:Math.max(0,after-before),
      omission:findings.filter(f=>f.item.reason==='omission').length,
      uncertain:findings.filter(f=>!f.recommend).length},
    coverage:coverage(clip.seconds,timings,clip.speech),
    details
  }
}
export type Row=ReturnType<typeof measure>
