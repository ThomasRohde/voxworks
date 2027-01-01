// Frozen acoustic-only alternatives. No references or ASR words enter a rule.
// Stratify by language and reject a switch to an unrelated third decoder.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {family,sha} from './paired.ts'
import {distribution} from './insights.ts'
import protocol from './protocol.json' with {type:'json'}
const path='artifacts/paired/pilots'
const stage=process.argv[2]
assert(['development','validation'].includes(stage))
const bytes=await readFile(join(path,stage+'-ranking.json'))
type Scores={first:string;probability:number;ranked:[string,number][];cost:number;other:number;voiced:number}
type Trial={locale:string;id:string;seconds:number;decision:number;trace:{at:number;fast:Scores|null;exact:Scores|null}[]}
const input:{stage:string;manifest:string;script:string;rows:Trial[]}=JSON.parse(bytes.toString())
assert.equal(stage,input.stage)
assert.equal(input.script,sha(await readFile('tests/accuracy/ranking.ts')))
const self=sha(await readFile('tests/accuracy/rank-report.ts'))
const lock=await readFile('.scratch/paired/manifest.json')
assert.equal(input.manifest,sha(lock))
const languages=Object.keys(protocol.languages)
const set=JSON.parse(lock.toString()).groups.filter((g:{group:string})=>g.group===stage)
for(const locale of languages){
  const clips=set.find((g:{locale:string})=>g.locale===locale)
  assert.deepEqual(input.rows.filter(r=>r.locale===locale).map(r=>r.id),clips.records.map((r:{pcm:string})=>r.pcm))
}
if(stage==='validation'){
  const prior=JSON.parse(await readFile(join(path,'development-rules.json'),'utf8'))
  assert.equal(prior.self,self)
  assert.equal(prior.manifest,input.manifest)
}
const candidates=['current','padded','paired','cautious','extra','nordic','early','delayed','two-votes'] as const
type Policy=typeof candidates[number]
function choose(row:Trial,rule:Policy){
  const {decision:i,trace}=row
  const p=trace[i]?.fast,t=trace[i]?.at
  if(!p)return
  const result=(code:string,at=t,cost=0)=>({code,at,cost})
  const current=result(p.first)
  if(rule==='current')return current
  const alt=trace[i].exact
  const northern=['no','sv','da'].includes(p.first)
  const ambiguous=p.probability<.88
  const bothNorthern=northern&&['no','sv','da'].includes(p.ranked[1][0])
  if(rule==='padded'||rule==='paired'||rule==='cautious'||rule==='extra'||rule==='nordic'){
    if(!alt)return current
    if(rule==='cautious'&&(!ambiguous||!bothNorthern))return current
    if(rule==='extra'&&!ambiguous)return current
    if(rule==='nordic'&&!bothNorthern)return current
    const code=alt.first===p.ranked[1][0]&&alt.probability>p.probability?alt.first:p.first
    return result(rule==='padded'?alt.first:code,t,alt.cost)
  }
  if(!ambiguous||!trace[i+1])return current
  const next=trace[i+1]
  if(rule==='early'&&(!bothNorthern||t>=5.6))return current
  const update=next.fast
  if(rule==='delayed'||rule==='early'){
    return result(update?.first===p.ranked[1][0]&&update.probability>=.45?update.first:p.first,next.at,update?.cost)
  }
  const last=trace[i+2]
  if(!last||!update||!last.fast||!bothNorthern)return current
  const total=last.fast.cost+update.cost
  const recover=update.first===p.ranked[1][0]&&update.first===last.fast.first&&
    Math.min(update.probability,last.fast.probability)>.35
  return result(recover?last.fast.first:p.first,last.at,total)
}
const wrong=(r:Trial,p:Policy)=>choose(r,p)?.code!==family(r.locale)
function summarize(policy:Policy,locale?:string){
  const rows=input.rows.filter(r=>!locale||r.locale===locale)
  const extra:number[]=[],cpu:number[]=[]
  let fixed=0,harm=0,errors=0,none=0
  for(const row of rows){
    const from=choose(row,'current'),pick=choose(row,policy)
    if(!from||!pick){none++;errors++;continue}
    const was=wrong(row,'current')
    const bad=wrong(row,policy)
    if(bad)errors++
    if(was&&!bad)fixed++
    if(!was&&bad)harm++
    extra.push(pick.at-from.at);cpu.push(pick.cost)
  }
  return {policy,locale:locale??'all',n:rows.length,errors,none,fixed,harm,extra:distribution(extra),
    averageWait:extra.reduce((n,r)=>n+r,0)/rows.length,cost:distribution(cpu),
    meanCost:cpu.reduce((n,r)=>n+r,0)/rows.length}
}
const totals=candidates.map(k=>summarize(k))
const byLocale=languages.flatMap(locale=>candidates.map(k=>summarize(k,locale)))
const choices=input.rows.map(r=>{
  const frame=r.trace[r.decision]
  const p=frame?.fast
  const other=frame?.exact
  return {language:r.locale,at:frame?.at,wrong:wrong(r,'current'),code:p?.first,runner:p?.ranked[1][0],
    expectedRank:p?p.ranked.findIndex(([c])=>c===family(r.locale))+1:null,
    first:p?.probability,second:p?.ranked[1][1],other:p?.other,exact:other?.first,exactProbability:other?.probability,
    byTime:r.trace.map(t=>t.fast?.first)}
})
const data={stage,manifest:input.manifest,raw:sha(bytes),self,totals,byLocale,choices,
  note:'Acoustic selection only. Wait is added audio needed to choose, not measured word latency. Extra cost includes VAD, allocation, prediction and restriction with a warm model in the same process.'}
await writeFile(join(path,stage+'-rules.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx'})
console.table(totals.map(({policy,n,errors,none,fixed,harm,averageWait,extra,meanCost,cost})=>({
  policy,n,errors,none,fixed,harm,wait:averageWait.toFixed(2),p95:extra.p95,ms:meanCost.toFixed(1),ms95:cost.p95?.toFixed(1)
})))
