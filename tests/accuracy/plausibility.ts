// Development experiment only. No language model and no generated text.
// The thresholds describe actual decoder output on development recordings.
// They are neither token probabilities nor a substitute for listening.
import assert from 'node:assert/strict'
import {joinWords, type Word} from '../../shared/asr.ts'
import type { Locale } from '../../shared/languages.ts'
import { family,tokens,errors,edits } from './paired.ts'

const anchors:Record<string,string>={
  da:'af at da de den der det en er et for fra har han hun i ikke jeg kan man med og om på som til var ved vi vil så',
  en:'a an and are as at be by can do for from has have he his i in is it not of on or that the this to was were with you',
  sv:'att av den det de en ett för från han har hon i inte jag kan man med och om på som till var vi vid är',
  no:'av at de den det der ei eg ein eit en er et for fra frå han har hun i ikkje ikke jeg kan man med og om på som til var vi',
  fi:'ei että hän ja jo joka myös mutta niin oli on ovat se sen sekä sitä tai kuin kun kunnes voisi jota mukaan jossa tämä vain',
  lt:'apie ar bei bet buvo iš ir yra į jis ji kad kaip kai kurie kuris ne o pagal per po su taip tai tik tuo už šis'
}
const known=new Map(Object.entries(anchors).map(([k,v])=>[k,new Set(v.split(' '))]))
export function features(words:Word[],locale:Locale,seconds:number) {
  const language=family(locale)
  const dictionary=known.get(language)
  assert(dictionary)
  const tokensInText=tokens(joinWords(words),locale)
  const letters=tokensInText.reduce((n,w)=>n+Array.from(w).length,0)
  const common=tokensInText.filter(t=>dictionary.has(t)).length
  const n=tokensInText.length
  const repetitions=tokensInText.filter((w,i)=>i>0&&w===tokensInText[i-1]).length
  let voiced=0,cursor=0
  for(const w of words){
    const from=Math.max(cursor,w.start),to=Math.min(seconds,w.end)
    if(to>from)voiced+=to-from
    cursor=Math.max(cursor,to)
  }
  return {language,n,anchors:common/Math.max(1,n),density:letters/seconds,voiced:voiced/seconds,
    repeats:repetitions/Math.max(n,1)}
}
type Reading=ReturnType<typeof features>
function quantiles(samples:number[]){
  const data=samples.slice().sort((a,b)=>a-b)
  return [data[Math.floor((data.length-1)*.1)],data[Math.floor((data.length-1)*.9)]]
}
export function calibrate(prepared:Reading[]){
  const languages=Array.from(known.keys())
  return Object.fromEntries(languages.map(code=>{
    const rows=prepared.filter(x=>x.language===code&&x.n>=3)
    assert(rows.length>=12,'Insufficient independent calibration readings for '+code)
    return [code,{n:rows.length,anchors:quantiles(rows.map(r=>r.anchors)),
      density:quantiles(rows.map(r=>r.density)),voiced:quantiles(rows.map(r=>r.voiced)),
      repeats:quantiles(rows.map(r=>r.repeats))}] as const
  }))
}
export function anomalies(value:Reading,fit:ReturnType<typeof calibrate>){
  const base=fit[value.language]
  assert(base)
  return Number(value.n<3)+Number(value.anchors<base.anchors[0])+
    Number(value.density<base.density[0]||value.density>base.density[1])+
    Number(value.voiced<base.voiced[0])+Number(value.repeats>base.repeats[1])
}
export function stability(left:Word[],right:Word[],language:Locale){
  const a=tokens(joinWords(left),language),b=tokens(joinWords(right),language)
  const drift=errors(edits(a,b))
  return {distance:drift/Math.max(1,a.length,b.length),
    aligned:!!left.length&&!!right.length&&Math.abs(left[0].start-right[0].start)<.45&&
      Math.abs(left.at(-1)!.end-right.at(-1)!.end)<.45}
}
