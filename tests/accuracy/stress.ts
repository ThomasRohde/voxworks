// Supplementary controlled tests. Never pool transformations with
// independent utterances in the primary matched evaluation.
import assert from 'node:assert/strict'
import { join,resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { readFile,mkdir,writeFile,appendFile } from 'node:fs/promises'
import { sha,family } from './paired.ts'
import { samples } from './corpora.ts'
import { adapter } from './node-engine.ts'
import { control,controls,treatment,transformations } from './conditions.ts'
import { type Clip,type Mode,type Output,measure } from './measure.ts'
import { combine,waveSource,rate } from '../../shared/audio.ts'
import type { Locale } from '../../shared/languages.ts'
import protocol from './protocol.json' with {type:'json'}
const {values}=parseArgs({options:{
  root:{type:'string',default:'.'},tag:{type:'string'},split:{type:'string',default:'validation'},
  test:{type:'string',default:'treatment'},quality:{type:'string',default:'balanced'},
  count:{type:'string',default:'2'}
}})
const {tag,split,test}=values
assert(tag&&/^[a-z0-9][a-z0-9-]{0,47}$/.test(tag))
assert(['treatment','controls','switch','continuous'].includes(test))
assert(['development','validation','evaluation'].includes(split))
const quality=values.quality as 'live'|'balanced'|'precision'
assert(['live','balanced','precision'].includes(quality))
const n=Number(values.count)
assert(Number.isSafeInteger(n)&&n>=1&&n<=20)
const location=resolve('.scratch/paired')
const bytes=await readFile(join(location,'manifest.json'))
const manifest=JSON.parse(bytes.toString())
assert.equal(manifest.protocol,sha(await readFile('tests/accuracy/protocol.json')))
const engine=await adapter(values.root)
const label=engine.version==='0.2.0'?'baseline':quality
const packages=await readFile(join(resolve(values.root),'artifacts','release-'+engine.version,'packages.json'),'utf8').catch((e:NodeJS.ErrnoException)=>{
  if(e.code!=='ENOENT'||split==='evaluation'||label==='baseline')throw e
})
const pin=packages?JSON.parse(packages).find((p:{name:string})=>p.name==='voxworks').integrity:null
const out=join('artifacts/paired',tag,'conditions')
await mkdir(out,{recursive:true})
const file=join(out,test+'-'+split+'.jsonl')
const head={manifest:sha(bytes),split,test,n,tag,label,version:engine.version,pin,
  method:sha(await readFile('tests/accuracy/conditions.ts')),runner:sha(await readFile('tests/accuracy/stress.ts'))}
await writeFile(file,JSON.stringify({head})+'\n',{flag:'wx'})
const hash=(v:Float32Array)=>sha(Buffer.from(v.buffer,v.byteOffset,v.byteLength))
type Segment={locale:Locale;start:number;end:number}
async function load(locale:Locale,limit:number){
  const original=manifest.groups.find((x:{group:string;locale:string})=>x.group===split&&x.locale===locale)
  assert(original&&original.n>=limit)
  const {hash:digest,base,rows}=await samples('fleurs',split,locale)
  assert.equal(digest,original.hash)
  const data=[]
  for(let i=0;i<limit;i++){
    const row=rows[i],frozen=original.records[i]
    assert.match(row.source,/^\d+\.wav$/)
    const bytes=await readFile(join(base,row.source))
    assert.equal(sha(bytes),frozen.input)
    assert.equal(sha(row.expected),frozen.referenceHash)
    const input=await waveSource(new Blob([Uint8Array.from(bytes)]))
    assert(input)
    const chunks:Float32Array[]=[]
    for await(const p of input.chunks())chunks.push(p)
    const pcm=combine(chunks)
    assert.equal(hash(pcm),frozen.pcm)
    data.push({locale,pcm,recording:frozen.input,expected:row.expected as string})
  }
  return data
}

function switches(regions:Segment[],x:Output){
  const labels=x.decisions
  return regions.map((ref,index)=>{
    const intervals=labels.flatMap((v,i)=>{
      const a=Math.max(v.at,ref.start),b=Math.min(labels[i+1]?.at??x.duration,ref.end)
      return family(v.language)===family(ref.locale)&&b>a?[{a,b,chosen:v.chosen}]:[]
    })
    return {index,locale:ref.locale,length:ref.end-ref.start,
      delay:intervals.length?Math.max(0,intervals[0].chosen-ref.start):null,
      right:intervals.reduce((s,v)=>s+v.b-v.a,0)}
  })
}
async function recognize(locale:Locale,recording:string,input:Float32Array|Buffer,expected:string,condition:string,mode:Mode,regions?:Segment[]){
  const prepared=Buffer.isBuffer(input)?sha(input):hash(input)
  let pcm:Float32Array
  if(Buffer.isBuffer(input)){
    const source=await engine.io.waveSource(new Blob([Uint8Array.from(input)]))
    assert(source)
    const parts:Float32Array[]=[]
    for await(const p of source.chunks())parts.push(p)
    pcm=combine(parts)
  }else pcm=input
  engine.reset()
  const clip:Clip={locale,source:test==='controls'?'generated':protocol.source.id,
    condition,input:prepared,referenceHash:sha(expected),seconds:pcm.length/rate,recording}
  let x:Output|undefined
  let failed=false
  try{x=await engine.run(pcm,{mode,quality:label==='baseline'?'live':label,preference:regions?'en-GB':'en-US',
    lock:locale,skipQueue:true,bilingual:!!regions})}
  catch(error){
    if(/integrity|disabled for this test|AssertionError|offlineMissing|ENOENT/u.test(String(error)))throw error
    failed=true
    console.error('Failed input',locale,condition,mode)
    process.exitCode=1
  }
  const metrics=measure(clip,expected,mode,label,x,failed)
  await appendFile(file,JSON.stringify({...metrics,decodedPCM:hash(pcm),regions:regions&&x?switches(regions,x):undefined})+'\n')
}
const locales=Object.keys(protocol.languages) as Locale[]
try{
  if(test==='controls'){
    for(const kind of controls){
      const pcm=control(kind)
      for(const locale of locales)await recognize(locale,hash(pcm),pcm,'',kind,'manual')
      await recognize('en-US',hash(pcm),pcm,'',kind,'auto')
    }
  }
  if(test==='treatment'){
    for(const lang of locales){
      const list=await load(lang,n)
      for(const {recording,expected,pcm} of list)
        for(const kind of transformations){
          const result=treatment(pcm,kind)
          await recognize(lang,recording,result,expected,kind,Buffer.isBuffer(result)?'file':'auto')
        }
      console.log(lang,n,'sets of',transformations.length)
    }
  }
  if(test==='switch'){
    const da=await load('da-DK',n),en=await load('en-US',n)
    for(let i=0;i<n;i++)for(const [a,b] of [[da[i],en[i]],[en[i],da[i]]])for(const gap of [.25,.8,2]){
      const silence=new Float32Array(Math.round(gap*rate))
      const pcm=combine([a.pcm,silence,b.pcm])
      const key=sha([a.recording,b.recording].sort().join('|'))
      await recognize(a.locale,key,pcm,a.expected+' '+b.expected,a.locale+'-to-'+b.locale+'-'+gap,'auto',[
        {locale:a.locale,start:0,end:a.pcm.length/rate},
        {locale:b.locale,start:(a.pcm.length+silence.length)/rate,end:pcm.length/rate}
      ])
      console.log(a.locale,b.locale,i,gap)
    }
  }
  if(test==='continuous'){
    for(const locale of locales){
      const list=await load(locale,n)
      const pcm=combine(list.flatMap((row,i)=>i?[new Float32Array(rate*.3),row.pcm]:[row.pcm]))
      const ref=list.map(r=>r.expected).join(' ')
      const key=sha(list.map(r=>r.recording).join('|'))
      for(const mode of ['file','auto'] as const)await recognize(locale,key,pcm,ref,'joined-speech',mode)
      console.log(locale,n,pcm.length/rate)
    }
  }
}finally{engine.close()}
