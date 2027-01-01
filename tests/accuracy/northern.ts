// Offline, development-only acoustic sample. The extra clips have no
// accessible transcripts. Check the same primary code and score from the
// unmodified ABI before using a second score. Evaluation is never allowed.
import { readFile,writeFile,mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { pilot } from './pilot.ts'
import { sha, family } from './paired.ts'
import { rate, combine, waveSource } from '../../shared/audio.ts'
import { files, inflate } from '../../shared/languages.ts'
import { packageBytes } from '../../shared/packages.ts'
import { LanguageGate } from '../../shared/recognition.ts'
import { Recognizer, single } from '../../shared/asr.ts'
import { shortlist, type Shortlist } from '../../shared/quality/posterior.ts'
import { SpeechGain, signalFloor } from '../../src/speech/level.ts'

assert.equal(process.argv.length,2)
const scope=await pilot('development')
const base='.scratch/paired/north'
const lock=await readFile(join(base,'manifest.json'))
const meta=JSON.parse(lock.toString())
assert.equal(meta.manifest,scope.pin)
assert.equal(meta.group,scope.stage)
assert.equal(meta.split,'dev')
assert.deepEqual(meta.groups.map((g:{locale:string})=>g.locale),['sv-SE','nb-NO'])
const pinned=JSON.parse(await readFile('.scratch/paired/manifest.json','utf8'))
const seen=new Set<string>()
const prompts=new Set<string>()
for(const group of pinned.groups)for(const r of group.records){
  seen.add(r.pcm); seen.add(r.input)
  assert.equal(typeof r.id,'string')
  if(group.group==='development') seen.add(group.locale+':'+r.id)
  else prompts.add(r.id)
}
const dir='artifacts/paired/pilots'
await mkdir(dir,{recursive:true})
const wasm=Uint8Array.from(await packageBytes(files['tinyasr.wasm']))
const runtime=single(wasm.buffer)
const vad=await inflate(Uint8Array.from(await packageBytes(files['silero_vad.onnx.gz'])).buffer)
const lid=await inflate(Uint8Array.from(await packageBytes(files['tinylid.bin.gz'])).buffer)
const {x,memory}=runtime
let top:Shortlist|null|undefined
let calls=0,total=0
runtime.x={...x,tinylid_detect(h,input,n,candidates,out,len,p){
  const found=x.tinylid_detect(h,input,n,candidates,out,len,p)
  const t=performance.now()
  top=shortlist(x,memory,h,input,n,candidates)
  calls++
  total+=performance.now()-t
  assert.notEqual(top,undefined)
  assert.equal(Number(!!top),found)
  return found
}}
const engine=new Recognizer(runtime)
function probe(pcm:Float32Array){
  const gain=new SpeechGain()
  const gate=new LanguageGate()
  const frames=new Float32Array(Math.min(pcm.length,rate*10))
  let cursor=0,last=-Infinity,next=2.4*rate
  const trace=[]
  let decision=-1
  try{
    while(cursor<frames.length){
      const raw=pcm.subarray(cursor,Math.min(frames.length,cursor+640))
      const peak=raw.reduce((a,b)=>Math.max(a,Math.abs(b)),0)
      frames.set(gain.process(raw,peak),cursor)
      cursor+=raw.length
      if(peak>signalFloor)last=cursor
      const end=cursor===pcm.length
      if(!(cursor>=next&&cursor-last<=rate*4)&&!end)continue
      next=cursor+rate*1.6
      const vote=engine.detect(frames.subarray(0,cursor),lid,vad,'en-US')
      if(vote){
        assert(top)
        assert.equal(top.first,family(vote.language))
        assert(Math.abs(top.probability-vote.probability)<1e-5)
      }else assert(!top)
      if(decision===-1&&(gate.accept(vote)||end&&vote))decision=trace.length
      trace.push({at:cursor/rate,rank:top})
      if(decision>=0&&trace.length>=decision+3)break
    }
    return {decision,trace}
  }finally{frames.fill(0)}
}
const rows=[]
try{
  for(const {locale,records} of meta.groups){
    assert(records.length>=24)
    const start=performance.now()
    for(const entry of records){
      assert.match(entry.source,/^\d+\.wav$/)
      const bytes=await readFile(join(base,locale,entry.source))
      assert.equal(sha(bytes),entry.input)
      const source=await waveSource(new Blob([Uint8Array.from(bytes)]))
      assert(source)
      const chunks=[]
      for await(const part of source.chunks())chunks.push(part)
      const pcm=combine(chunks)
      const id=sha(Buffer.from(pcm.buffer,pcm.byteOffset,pcm.byteLength))
      // Translated prompts can recur across the two development locales.
      // Keep those pairs in one group. Forbid repeats WITHIN a locale,
      // identical audio across locales or shared prompts with held-out sets.
      assert(!prompts.has(String(entry.prompt)))
      for(const identity of [entry.input,id,locale+':'+entry.prompt]){
        assert(!seen.has(identity),'repeated prompt or recording')
        seen.add(identity)
      }
      try{rows.push({locale,id,prompt:entry.prompt,seconds:pcm.length/rate,...probe(pcm)})}
      finally{pcm.fill(0)}
    }
    const group=rows.filter(r=>r.locale===locale)
    const wrong=group.filter(r=>r.trace[r.decision]?.rank?.first!==family(locale))
    console.log(locale,group.length,wrong.length,'wrong in',Math.round(performance.now()-start),'ms')
  }
}finally{engine.dispose()}
const out={stage:scope.stage,manifest:scope.pin,extra:sha(lock),engine:sha(Buffer.from(wasm)),lid:sha(Buffer.from(lid)),vad:sha(Buffer.from(vad)),
  script:sha(await readFile('tests/accuracy/northern.ts')),binding:sha(await readFile('shared/quality/posterior.ts')),calls,total,rows}
await writeFile(join(dir,'development-north-checked.json'),JSON.stringify(out)+'\n',{flag:'wx'})
console.log(calls,'matching scores',Math.round(total/calls),'ms/call')
