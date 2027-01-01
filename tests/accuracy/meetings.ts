// Supplementary paired AMI word and attribution evaluation. Only a single
// Mix-Headset channel per meeting. The diarization and ASR tracks are
// scheduled sequentially here. Concurrent real-time measurements are separate.
import assert from 'node:assert/strict'
import { readFile,mkdir,writeFile } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { score,activityChange,type Reference } from '../diarization/score.ts'
import { sha,compare } from './paired.ts'
import { adapter } from './node-engine.ts'
import { attributed,type Stream } from './attributed.ts'
import { asDocument,coverage } from './measure.ts'
import { joinWords } from '../../shared/asr.ts'
import type { SpeakerTurn } from '../../shared/speakers/types.ts'
import { settle } from '../../shared/quality/lens.ts'
const {values}=parseArgs({options:{
  root:{type:'string',default:'.'},speakers:{type:'string'},tag:{type:'string'},
  split:{type:'string',default:'test'},modes:{type:'string',default:'manual,file'}
}})
const {tag,split}=values
assert(values.speakers&&tag&&/^[a-z0-9][a-z0-9-]{0,47}$/.test(tag))
assert(['test','dev','confirm','series'].includes(split))
const dir=resolve(values.speakers)
const modes=values.modes.split(',') as ('auto'|'manual'|'file')[]
assert(modes.every(v=>['manual','auto','file'].includes(v)))
const source=resolve(values.root)
const module=(path:string)=>pathToFileURL(join(source,path)).href
const speech:typeof import('../../shared/speakers/stream.ts')=await import(module('shared/speakers/stream.ts'))
const ui:typeof import('../../shared/speakers/document.ts')=await import(module('shared/speakers/document.ts'))
const words:typeof import('../../shared/speakers/transcript.ts')=await import(module('shared/speakers/transcript.ts'))
const preload:typeof import('../diarization/wasm.ts')=await import(module('tests/diarization/wasm.ts'))
const manifest=await readFile('.scratch/paired/ami/manifest.json')
const data=JSON.parse(manifest.toString())
assert(data.license==='CC-BY-4.0'&&data.revision==='1.6.2'&&data.rows.length)
const packs=await preload.models()
const recognizer=await adapter(source)
const label=recognizer.version==='0.2.0'?'live':'balanced'
const observations=[]
const dest=join('artifacts','paired',tag,'ami')
await mkdir(dest,{recursive:true})
const version=recognizer.version
const packages=JSON.parse(await readFile(join(source,'artifacts','release-'+version,'packages.json'),'utf8'))
const pin=packages.find((r:{name:string})=>r.name==='voxworks').integrity
type Token={who:number;word:string;start:number;end:number}
try{
  for(const [index,item] of data.rows.entries()){
    if(item.split!==split)continue
    assert.match(item.id,/^ami-[A-Z]{2}\d{4}[a-z]-Mix-Headset$/)
    const path=join(dir,split,item.id)
    const ref:Reference&{rttmSha:string}=JSON.parse(await readFile(path+'.json','utf8'))
    const bytes=await readFile(path+'.pcm')
    assert.equal(ref.sha256,item.sha256)
    assert.equal(ref.rttmSha,item.rttm)
    assert.equal(sha(bytes),item.sha256)
    const pcm=Float32Array.from({length:bytes.length/2},(_,i)=>bytes.readInt16LE(i*2)/32768)
    assert.equal(item.seconds,pcm.length/16000)
    const timed:Token[]=item.words
    const reference=timed.map((w):Stream=>({id:String(w.who),text:w.word}))
    const target=reference.map(v=>v.text).join(' ')
    let sheet=ui.emptySheet('a'),front=0
    const first:SpeakerTurn[]=[]
    const stream=new speech.OnlineDiarizer(packs,'file',patch=>{
      for(const row of patch.turns){
        const start=Math.max(front,row.start)
        const speaker=patch.aliases?.[row.speaker]??row.speaker
        if(start<row.end)first.push({...row,start,speaker:'take-'+speaker})
      }
      front=patch.end
      sheet=ui.updateSheet(sheet,patch,'take',0)
    })
    try{
      for(let at=0;at<pcm.length;at+=16000)await stream.feed(at,pcm.subarray(at,at+16000))
      await stream.finish()
    }finally{stream.clear()}
    const both=(t:SpeakerTurn[])=>({overlap:score(ref,t),strict:score(ref,t,0),nonoverlap:score(ref,t,.25,false)})
    const turns={live:both(first),final:both(sheet.turns),stability:activityChange(ref.seconds,first,sheet.turns)}
    for(const mode of modes){
      recognizer.reset()
      const out=await recognizer.run(pcm,{mode,quality:label,preference:'en-GB',lock:'en-GB',skipQueue:true})
      const {final:unrevised}=asDocument(out.words,ref.seconds,'en-GB',mode,[])
      const section=settle(unrevised,out.findings,mode!=='file',sheet)
      const cp=(t:SpeakerTurn[])=>{
        const lines=words.transcript([section],{...sheet,turns:t})
        const spans=lines.map(r=>{
          const id=r.ids.length===1&&!ui.unknown(r.ids[0])?r.ids[0]:null
          return {id,text:r.text}
        })
        return attributed(reference,spans,'en-GB')
      }
      const row={index,mode,input:ref.sha256,annotation:item.rttm,seconds:ref.seconds,turns,
        annotations:sha(JSON.stringify(timed)),
        first:cp(first),final:cp(sheet.turns),
        raw:compare(target,joinWords(out.words),'en-GB'),scores:compare(target,section.text,'en-GB'),
        overlapCoverage:coverage(ref.seconds,out.words,timed),metrics:out.metrics,retries:out.audit}
      observations.push(row)
      console.log(index,mode,row.final.n,row.final.cpWER,row.final.unassignedAsExtra)
    }
    pcm.fill(0)
  }
  assert(observations.length)
  await writeFile(join(dest,split+'.json'),JSON.stringify({
    version,pin,manifest:sha(manifest),source:data.source,annotationsDigest:data.digest,split,label,
    limitations:'One channel, original 60–240 s interval. Shared recordings with speaker benchmarks. Words assigned by timestamp midpoint. Editorial punctuation is not scored in cpWER. First labels are scored with final words, before speaker reconciliation. Unknown or grouped speech is scored as one separate stream with a second, conservative no-credit score.',
    observations
  },null,2)+'\n',{flag:'wx'})
}finally{
  await packs.close()
  recognizer.close()
}
