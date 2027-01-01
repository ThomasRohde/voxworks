import assert from 'node:assert/strict'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {family,sha} from './paired.ts'
import {distribution} from './insights.ts'
import {estimate,policies,type Probe,type Policy} from './probe-rules.ts'
import protocol from './protocol.json' with {type:'json'}

const stage=process.argv[2]??'development'
assert(['development','validation'].includes(stage))
const folder='artifacts/paired/pilots'
await mkdir(folder,{recursive:true})
const raw=await readFile(join(folder,stage+'-language.json'))
const info=JSON.parse(raw.toString())
assert.equal(info.stage,stage)
assert.equal(info.manifest,sha(await readFile('.scratch/paired/manifest.json')))
type Row={id:string;locale:string;trace:Probe[];seconds:number}
const rows:Row[]=info.logs.flatMap((group:{locale:string;rows:Row[]})=>
  group.rows.map(r=>({...r,locale:group.locale})))
const seen=new Set(rows.map(r=>r.id))
assert.equal(seen.size,rows.length)
assert.deepEqual([...new Set(rows.map(r=>r.locale))].sort(),Object.keys(protocol.languages).sort())
function summary(policy:Policy,locale?:string){
  const set=rows.filter(r=>!locale||r.locale===locale)
  let missed=0,wrong=0,harm=0,rescued=0,changes=0
  let seconds=0,tailGain=0
  const delays=[]
  for(const row of set){
    const from=estimate(row.trace,'initial')
    const pick=estimate(row.trace,policy)
    seconds+=row.seconds
    if(!from||!pick){missed++;continue}
    const was=family(from.language)===family(row.locale)
    const good=family(pick.language)===family(row.locale)
    if(!good)wrong++
    if(family(from.language)===family(pick.language))continue
    changes++
    delays.push(pick.at)
    const span=Math.max(0,row.seconds-pick.at)
    if(was&&!good){harm++;tailGain-=span}
    if(!was&&good){rescued++;tailGain+=span}
  }
  return {policy,locale:locale??'all',n:set.length,seconds,missed,wrong,rescued,harm,changes,
    correctedTrailingSeconds:tailGain,when:distribution(delays)}
}
const totals=policies.map(p=>summary(p))
const perLocale=Object.keys(protocol.languages).flatMap(locale=>policies.map(p=>summary(p,locale)))
await writeFile(join(folder,stage+'-policies.json'),JSON.stringify({
  stage,manifest:info.manifest,input:sha(raw),selector:sha(await readFile('tests/accuracy/probe-rules.ts')),
  note:'Acoustic selection on isolated single-language recordings. A correct final choice can come too late to improve any words. No decoding or WER claim. Exact live packet scheduling tested separately.',
  totals,perLocale
},null,2)+'\n',{flag:'wx'})
console.table(totals)
