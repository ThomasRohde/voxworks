// Execute from the 0.3 workspace. Select the comparator with --root.
// No network or provisioning. No evaluator is invoked until each clip's
// outputs are irrevocably selected by the imported application code.
import assert from 'node:assert/strict'
import { appendFile, readFile, mkdir, writeFile } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { cpus, arch, platform, release, totalmem } from 'node:os'
import { createHash } from 'node:crypto'
import { type Locale } from '../../shared/languages.ts'
import { joinWords } from '../../shared/asr.ts'
import { sha } from './paired.ts'
import { measure, type Clip, type Label, type Mode, type Output, type Row } from './measure.ts'
import protocol from './protocol.json' with {type:'json'}
import {dataset,collection,lockName,runFolder,samples} from './corpora.ts'
import { adapter } from './node-engine.ts'
import { sourceDigest } from './provenance.ts'

const {values}=parseArgs({options:{
  root:{type:'string',default:'.'},tag:{type:'string'},corpus:{type:'string',default:'fleurs'},split:{type:'string'},
  locales:{type:'string'},modes:{type:'string',default:'auto,manual,file'},presets:{type:'string'},
  preference:{type:'string',default:'en-US'},limit:{type:'string'},cache:{type:'boolean'},queue:{type:'boolean'},
  debug:{type:'boolean'},resume:{type:'boolean'}
}})
const name=values.tag
assert(name&&/^[a-z0-9][a-z0-9-]{0,47}$/.test(name),'Specify an unused --tag')
const root=resolve(values.root)
const corpus=dataset(values.corpus)
const spec=collection[corpus]
const split=values.split??spec.stages[0]
assert(spec.stages.includes(split))
const locales=(values.locales?.split(',')??spec.locales) as Locale[]
for(const l of locales)assert(spec.locales.includes(l))
const modes=values.modes.split(',') as Mode[]
for(const m of modes)assert(['auto','manual','file'].includes(m))
const preference=values.preference as Locale
if(corpus==='british')assert.equal(preference,'en-GB','Use --preference en-GB for the UK speech sample')
assert(['en-US','en-GB','nb-NO','nn-NO'].includes(preference))
const cap=values.limit?Number(values.limit):0
assert(Number.isSafeInteger(cap)&&cap>=0&&(!cap||split==='development'))
assert(!values.debug||split==='development','Only development recordings can have a textual trace')
const profile=JSON.parse(await readFile(join(root,'package.json'),'utf8'))
const baseline=profile.version==='0.2.0'
assert(baseline||profile.version==='0.3.0','Unexpected application version')
const presets=(values.presets?.split(',')??(baseline?['baseline']:['balanced','live','precision'])) as Label[]
for(const p of presets)assert((baseline?['baseline']:['live','balanced','precision']).includes(p))
for(const a of [presets,modes,locales])assert(a.length>0&&new Set<string>(a).size===a.length)
const directory=resolve('.scratch/paired')
const bytes=await readFile(join(directory,lockName(corpus)))
const manifest=JSON.parse(bytes.toString())
assert.equal(manifest.protocol,sha(await readFile('tests/accuracy/protocol.json')))
if(corpus==='fleurs')assert.deepEqual(manifest.citation,protocol.source)
assert.equal(manifest.citation.id,spec.id)
const target=join('artifacts/paired',name,runFolder(corpus,split))
await mkdir(target,{recursive:true})
const debug=join(directory,'traces',name)
if(values.debug)await mkdir(debug,{recursive:true})
const startup=performance.now()

const releasePath=join(root,'artifacts','release-'+profile.version,'packages.json')
const packages=await readFile(releasePath,'utf8').catch((err:NodeJS.ErrnoException)=>{
  if(err.code!=='ENOENT')throw err
  return undefined
})
if(baseline||split==='evaluation'||split==='reserve')assert(packages,'Run this final comparison on a packed release')
const pin=packages?JSON.parse(packages).find((p:{name:string})=>p.name==='voxworks').integrity:null
const source=await sourceDigest(root,['package.json','shared','src/speech'])
const harness=await sourceDigest(resolve(import.meta.dirname,'../..'),['tests/accuracy'])
const meta={
  schema:1,name,split,corpus,protocol:manifest.protocol,manifest:sha(bytes),pin,source,harness,
  version:profile.version,preference:corpus==='npsc'?'matched Norwegian written standard':preference,modes,presets,cache:!!values.cache,queue:!!values.queue,cap,
  cpu:{platform:platform(),arch:arch(),release:release(),model:cpus()[0]?.model,logical:cpus().length,
    totalmem:totalmem(),node:process.version,threads:1,backend:'tinyasr WASM, sequential 40 ms frames'},
}
const engine=await adapter(root)
assert.equal(engine.version,meta.version)
const startupMs=performance.now()-startup
let failures=0
for(const locale of locales){
  const filename=join(target,locale+'.jsonl')
  const rows:Row[]=[]
  const group=manifest.groups.find((x:{group:string;locale:string})=>x.group===split&&x.locale===locale)
  assert(group)
  const {base,hash,rows:inputs}=await samples(corpus,split,locale)
  assert.equal(hash,group.hash)
  assert(group.n>0&&group.n===inputs.length,'Missing recordings for '+locale)
  const n=cap?Math.min(cap,group.n):group.n
  const head={meta,locale,n,group:group.hash}
  const keys=new Map<string,Row>()
  let loaded=false
  if(values.resume) {
    const raw=await readFile(filename,'utf8').catch((err:NodeJS.ErrnoException)=>{
      if(err.code!=='ENOENT')throw err
      return ''
    })
    if(raw){
      assert(raw.endsWith('\n'),'Interrupted line. Preserve and rerun with a fresh tag.')
      const lines=raw.trimEnd().split('\n')
      const first=JSON.parse(lines[0])
      assert.deepEqual(first.head,head,'Inconsistent code or dataset on resume')
      for(const line of lines.slice(1)){
        const row=JSON.parse(line)
        const key=row.input+'|'+row.mode+'|'+row.label
        assert(!keys.has(key))
        keys.set(key,row)
      }
      loaded=true
    }
  }
  if(!loaded)await writeFile(filename,JSON.stringify({head,startupMs})+'\n',{flag:'wx'})
  console.log(name,split,locale,n,'utterances',keys.size,'existing observations')
  for(let i=0;i<n;i++){
    engine.reset()
    const sample=inputs[i],frozen=group.records[i]
    assert.equal(sample.sha256,frozen.input)
    assert.match(sample.source,/^\d+\.wav$/)
    assert.equal(sha(sample.expected),frozen.referenceHash)
    const bytes=await readFile(join(base,sample.source))
    assert.equal(sha(bytes),frozen.input)
    const source=await engine.io.waveSource(new Blob([bytes]))
    assert(source)
    const chunks:Float32Array[]=[]
    for await(const r of source.chunks())chunks.push(r)
    const pcm=engine.io.combine(chunks)
    assert.equal(pcm.length,frozen.frames)
    assert.equal(createHash('sha256').update(pcm).digest('hex'),frozen.pcm)
    const clip:Clip={locale,source:spec.id,recording:frozen.input,speaker:frozen.speaker,condition:split,
      seconds:pcm.length/engine.io.rate,input:frozen.pcm,referenceHash:frozen.referenceHash}
    for(const mode of modes)for(const label of presets){
      const key=clip.input+'|'+mode+'|'+label
      const prior=keys.get(key)
      if(prior){
        rows.push(prior)
        keys.delete(key)
        if(prior.status==='failed')failures++
        continue
      }
      const lock:Locale=locale==='en-US'&&preference==='en-GB'?'en-GB':
        corpus==='fleurs'&&locale==='nb-NO'&&preference==='nn-NO'?'nn-NO':locale
      let failure:string|undefined
      let output:Output|undefined
      try{
        output=await engine.run(pcm,{mode,quality:label==='baseline'?'live':label,preference:corpus==='npsc'?locale:preference,lock,
          reuse:!!values.cache,skipQueue:!values.queue})
      }catch(error){
        if(/integrity|disabled for this test|AssertionError|Invalid engine state|offlineMissing|ENOENT/u.test(String(error)))throw error
        failure=error instanceof Error?error.name:'unhandled'
        console.error(locale,i,mode,label,failure)
        failures++
      }
      const row=measure(clip,sample.expected,mode,label,output,!!failure)
      assert.equal(row.revisions.violation,0)
      if(!values.cache&&output)assert.equal(output.metrics.savedFrames+output.metrics.savedProbes,0)
      await appendFile(filename,JSON.stringify({...row,failure})+'\n')
      if(values.debug&&output){
        const {words,findings,decisions}=output
        await appendFile(join(debug,locale+'.jsonl'),JSON.stringify({
          id:i,input:clip.input,mode,label,raw:joinWords(words),findings,decisions
        })+'\n')
      }
      rows.push(row)
    }
    pcm.fill(0)
    if(i%10===9||i===n-1)console.log(locale,i+1,'/',n,'elapsed seconds',Math.round((performance.now()-startup)/1000))
  }
  assert.equal(keys.size,0)
  assert.equal(rows.length,n*modes.length*presets.length)
}
engine.close()
if(failures)throw Error(failures+' failed observations counted as deletions. Review the run.')
