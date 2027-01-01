// Compare hypotheses without using references to choose the decoder. A
// suffix vote can represent a language switch, so keep it a separate arm.
import type {Detected} from '../../shared/asr.ts'
import {LanguageGate} from '../../shared/recognition.ts'
import {Opening,sameLanguage} from '../../shared/quality/window.ts'
import type {Locale} from '../../shared/languages.ts'

export type Probe={at:number;full:Detected|null;tail:Detected|null;terminal:boolean}
export const policies=['initial','repeat','strong','mixed','tail','full','delayed'] as const
export type Policy=typeof policies[number]
export function initial(rows:Probe[]){
  const gate=new LanguageGate()
  return rows.findIndex(r=>gate.accept(r.full)||!!r.full&&r.terminal)
}
export function estimate(trace:Probe[],policy:Policy){
  const first=initial(trace)
  if(first<0)return null
  const chosen=trace[first].full!
  const start={language:chosen.language,at:trace[first].at}
  const opening=new Opening(chosen,false)
  let other:Detected|undefined
  let prev=0
  for(let i=policy==='repeat'?first:first+1;i<trace.length;i++){
    const {at,full,tail}=trace[i]
    if(at<5.6||at>10||at-prev<1.1)continue
    prev=at
    let language:Locale|undefined
    const agrees=full&&tail&&sameLanguage(full.language,tail.language)
    const changed=full&&!sameLanguage(chosen.language,full.language)
    if(policy==='repeat')language=opening.observe(full,at)?.language
    if(policy==='strong'&&chosen.probability<.88&&changed&&full.probability>=.95)
      language=full.language
    if(policy==='mixed'&&chosen.probability<.92&&changed&&agrees&&full.probability>.78&&tail.probability>.72)
      language=full.language
    if(policy==='full'&&other&&changed&&sameLanguage(other.language,full.language)
        &&Math.min(other.probability,full.probability)>.66&&Math.max(other.probability,full.probability)>.90)
      language=full.language
    if(policy==='tail'&&other&&tail&&!sameLanguage(chosen.language,tail.language)&&
       sameLanguage(other.language,tail.language)&&Math.min(other.probability,tail.probability)>.75)
      language=tail.language
    if(policy==='delayed'&&at>=7.2&&chosen.probability<.70&&full?.probability&&full.probability>.6)
      language=full.language
    if(language)return {language,at}
    other=(policy==='tail'?tail:full)??undefined
  }
  return start
}
