// Optional vocabulary is never part of the unassisted six-language score.
// The small known-topic set tests declared prompts on familiar speech.
// The blinded development/validation controls use the same unrelated prompt
// for every clip. Read the held-out evaluation split only through run.ts.
import assert from 'node:assert/strict'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {adapter} from './node-engine.ts'
import {pilot} from './pilot.ts'
import {tokens,compare,sha,paired,type Observation} from './paired.ts'
import {defaults,type Rule} from '../../shared/schema.ts'
import {selectDictionaries} from '../../shared/catalogue.ts'
import {dictionaryKeys} from '../../shared/vocabulary.ts'
import {correct,vocabulary,type Scope} from '../../shared/corrections.ts'
import {suggestions} from '../../shared/quality/context.ts'
import {joinWords} from '../../shared/asr.ts'
import {combine,waveSource,rate} from '../../shared/audio.ts'
import type {Locale} from '../../shared/languages.ts'
import fixtures from '../speech/references.json' with {type:'json'}

const [tag,stage='smoke',max]=process.argv.slice(2)
assert(tag&&/^[a-z0-9][a-z0-9-]{0,47}$/.test(tag))
assert(['smoke','development','validation'].includes(stage))
const cap=max?Number(max):Infinity
assert(!max||Number.isSafeInteger(cap)&&cap>=1)
const store=join('artifacts/paired',tag)
await mkdir(store,{recursive:true})
const unrelated=['Nordlys','ServiceNow','KYC','Mette Østergaard','Azure DevOps','SEPA']
const related:Record<string,string[]>={
  'da-DK':['Finland','sejlere','øhavene'],
  'sv-SE':['Månens'],
  'nb-NO':['Aristoteles'],
  'nn-NO':['åtte','tiltak','betring'],
  'lt-LT':['organizacija','piramidžių','apšviečiamos'],
  'fi-FI':['NextGen','Hongkongin','Yhdysvaltojen'],
  'en-US':['dinosaurs','feathers','cabbage juice','alkaline']
}
const scoped:Rule={id:'pilot',kind:'correction',from:'service now',to:'ServiceNow',
  language:'en-GB',near:'ticket',enabled:true,uses:0,modified:1}
const selected=selectDictionaries(defaults('en-GB'),new Set(dictionaryKeys))
const rules=[...selected.rules,scoped]
const app=await adapter('.')
const pilotInfo=stage==='smoke'?undefined:await pilot(stage)
const locales=pilotInfo?.locales??Array.from(new Set(fixtures.map(r=>r.lang as Locale)))

async function* input(locale:Locale){
  if(pilotInfo){
    yield*pilotInfo.clips(locale,cap)
    return
  }
  for(const record of fixtures.filter(f=>f.lang===locale).slice(0,cap)){
    assert.match(record.path,/^[A-Za-z0-9-]+\.wav$/)
    const file=await readFile(join('tests/speech',record.path))
    const source=await waveSource(new Blob([Uint8Array.from(file)]))
    assert(source)
    const parts:Float32Array[]=[]
    for await(const p of source.chunks())parts.push(p)
    const pcm=combine(parts)
    try{
      yield {id:sha(file),pcm,locale,expected:record.expected,referenceHash:sha(record.expected)}
    }finally{pcm.fill(0)}
  }
}
function contains(text:string,term:string,lang:Locale){
  const key=(value:string)=>' '+tokens(value,lang).join(' ')+' '
  return key(text).includes(key(term))
}
const variants=['none','distractors','known','industry','recent'] as const
type Arm=typeof variants[number]
type Entry=Observation&{arm:Arm;assisted:Observation;substitutions:number;
  expectedTerms:number;recalled:number;inserted:number;netNew:number}
const rows:Entry[]=[]
const started=performance.now()
const active=stage==='smoke'?variants:variants.filter(k=>k!=='known')
try{
  for(const locale of locales){
    let n=0
    const language:Locale=locale==='en-US'?'en-GB':locale
    const ctx:Scope={language,profile:selected.settings.profile,workspace:'dictate'}
    const topic=related[locale]??[]
    for await(const {id,pcm,expected,referenceHash} of input(locale)){
      app.reset()
      let control=''
      for(const arm of active){
        const enabled=arm==='industry'||arm==='recent'
        const terms=arm==='known'?topic:arm==='distractors'?unrelated:[]
        const table=new TextEncoder().encode('Term\n'+terms.join('\n'))
        // Simulate explicit approval of the preview in the agenda dialog.
        const chosen=suggestions('topics.csv',table,language).terms
        const local=enabled?rules:[]
        const recent=arm==='recent'?'Earlier topic was Azure DevOps, branches and ServiceNow tickets.':undefined
        const hints=()=>vocabulary(local,{...ctx,recent},chosen)
        const out=await app.run(pcm,{mode:'manual',quality:'live',preference:language,lock:language,
          skipQueue:true,hints})
        const text=joinWords(out.words).trim()
        if(arm==='none')control=text
        const cleaned=correct(text,local,ctx)
        const score=(value:string):Observation=>{
          const scores=compare(expected,value,locale)
          return {recording:id,source:stage==='smoke'?'FLEURS smoke':'FLEURS '+stage,locale,
            condition:'optional context',mode:'manual',input:id,referenceHash,seconds:pcm.length/rate,
            scores,status:scores.normalized.emitted?'ok':'empty'}
        }
        const target=stage==='smoke'?topic:[]
        const positives=target.filter(t=>contains(expected,t,locale))
        const negative=unrelated.filter(t=>!contains(expected,t,locale))
        const unexpected=negative.filter(t=>contains(text,t,locale))
        rows.push({...score(text),arm,assisted:score(cleaned.text),substitutions:cleaned.hits.length,
          expectedTerms:positives.length,recalled:positives.filter(t=>contains(text,t,locale)).length,
          inserted:unexpected.length,netNew:unexpected.filter(t=>!contains(control,t,locale)).length})
      }
      n++
    }
    console.log(locale,n,'recordings',active.length,'arms')
  }
}finally{app.close()}
function summarize(arm:Arm,locale?:Locale){
  const subset=(key:Arm)=>rows.filter(r=>r.arm===key&&(!locale||r.locale===locale))
  const before=subset('none'),after=subset(arm)
  const sum=(field:'substitutions'|'expectedTerms'|'recalled'|'inserted'|'netNew')=>
    after.reduce((n,r)=>n+r[field],0)
  return {arm,locale:locale??'all',decoder:paired(before,after),
    includingRules:paired(before,after.map(r=>r.assisted)),replacements:sum('substitutions'),
    expectedTerms:sum('expectedTerms'),recalled:sum('recalled'),distractors:sum('inserted'),newDistractors:sum('netNew')}
}
const report={tag,stage,count:rows.length/active.length,cap:cap===Infinity?null:cap,
  version:app.version,duration:(performance.now()-started)/1000,manifest:pilotInfo?.pin??sha(await readFile('tests/speech/references.json')),
  source:sha(await readFile('tests/accuracy/vocabulary.ts')),
  note:'Known terms were selected using the familiar smoke references. Never combine with blind tests. Distractors are fixed names and banking or IT terms. Industry uses enabled glossaries with optional conditional correction. Recent uses an unrelated fixed preceding topic. Only English and Danish have built-in industry glossaries. Other languages serve as negative controls. Term counts are per clip and term. Nynorsk is a preference smoke test here.',
  totals:active.map(arm=>summarize(arm)),
  byLocale:locales.flatMap(locale=>active.map(arm=>summarize(arm,locale)))}
await writeFile(join(store,'context-'+stage+'.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'})
console.table(report.totals.map(r=>({arm:r.arm,wer:r.decoder.normalized.words.after.macro,
  assisted:r.includingRules.normalized.words.after.macro,recalled:r.recalled,distractors:r.distractors,new:r.newDistractors})))
