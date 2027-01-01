// Compare corroboration from one alternative rendering of the opening.
// Development only. No recognition words, names or true language enter
// any decision. This script uses the unmodified fast ID ABI.
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {packageBytes} from '../../shared/packages.ts'
import {files,inflate} from '../../shared/languages.ts'
import {Recognizer,single,type Detected} from '../../shared/asr.ts'
import {shortlist,type Shortlist} from '../../shared/quality/posterior.ts'
import {LanguageGate} from '../../shared/recognition.ts'
import {SpeechGain,signalFloor} from '../../src/speech/level.ts'
import {waveSource,combine,rate} from '../../shared/audio.ts'
import {transform} from '../../shared/quality/window.ts'
import {pilot} from './pilot.ts'
import {family,sha} from './paired.ts'
assert.equal(process.argv.length,2)
const scope=await pilot('development')
const folder='artifacts/paired/pilots'
await mkdir(folder,{recursive:true})
const raw=await readFile('.scratch/paired/north/manifest.json')
const extra=JSON.parse(raw.toString())
assert.equal(extra.manifest,scope.pin)
assert.equal(extra.group,'development')
assert.equal(extra.split,'dev')
const locked=JSON.parse(await readFile('.scratch/paired/manifest.json','utf8'))
const seen=new Set<string>()
for(const g of locked.groups)for(const r of g.records){
  assert.match(r.id,/^[0-9]+$/)
  if(g.group!=='development')seen.add(r.id)
  seen.add(r.pcm)
  seen.add(r.input)
}
const runtime=single(Uint8Array.from(await packageBytes(files['tinyasr.wasm'])).buffer)
const vad=await inflate(Uint8Array.from(await packageBytes(files['silero_vad.onnx.gz'])).buffer)
const lid=await inflate(Uint8Array.from(await packageBytes(files['tinylid.bin.gz'])).buffer)
const {x,memory}=runtime
let top:Shortlist|null|undefined
let total=0,calls=0
runtime.x={...x,tinylid_detect(h,input,n,candidates,out,len,p){
  const t=performance.now()
  top=shortlist(x,memory,h,input,n,candidates)
  calls++
  total+=performance.now()-t
  assert.notEqual(top,undefined)
  if(!top)return 0
  const label=new TextEncoder().encode(top.first+'\0')
  assert(label.length<=len)
  new Uint8Array(memory.buffer,out,label.length).set(label)
  new Float32Array(memory.buffer,p,1)[0]=top.probability
  return 1
}}
const engine=new Recognizer(runtime)
const options=['slow','quick','repeat','body','tail','pad'] as const
function sample(pcm:Float32Array){
  const gain=new SpeechGain()
  const gate=new LanguageGate()
  const frames=new Float32Array(Math.min(pcm.length,rate*10))
  let cursor=0,last=-Infinity,next=2.4*rate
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
      const audio=frames.subarray(0,cursor)
      const vote:Detected|null=engine.detect(audio,lid,vad,'en-US')
      if(!gate.accept(vote)&&!end)continue
      if(!vote||!top)continue
      const p=top
      assert.equal(p.first,family(vote.language))
      const variants:Partial<Record<typeof options[number],Shortlist|null>>={}
      if((p.first==='no'||p.first==='sv')&&p.probability<.88&&
        (p.second==='sv'||p.second==='no')&&p.alternative>=.04){
        for(const v of options){
          const adjusted=v==='repeat'?combine([audio,audio]).slice(0,rate*12):
            v==='body'?audio.slice(0,-Math.round(.32*rate)):
            v==='tail'?audio.slice(Math.round(.48*rate)):
            transform(audio,{speed:v==='slow'?.94:v==='quick'?1.06:1,gain:1,pad:v==='pad'?.24:0}).samples
          const t=performance.now()
          try{engine.detect(adjusted,lid,vad,'en-US');variants[v]=top}
          finally{adjusted.fill(0)}
          costs.push({v,ms:performance.now()-t})
        }
      }
      return {at:cursor/rate,p,variants}
    }
    throw Error('unrecognized opening')
  }finally{frames.fill(0)}
}
const costs:{v:string;ms:number}[]=[]
const rows=[]
try{
  for(const locale of ['sv-SE','nb-NO'] as const){
    const t=performance.now()
    for await(const {id,pcm} of scope.clips(locale)){
      rows.push({locale,id,group:'development',...sample(pcm)})
    }
    const add=extra.groups.find((g:{locale:string})=>g.locale===locale)
    for(const entry of add.records){
      assert(!seen.has(entry.input)&&!seen.has(entry.prompt))
      assert.match(entry.source,/^\d+\.wav$/)
      const bytes=await readFile(join('.scratch/paired/north',locale,entry.source))
      assert.equal(sha(bytes),entry.input)
      const source=await waveSource(new Blob([Uint8Array.from(bytes)]))
      assert(source)
      const chunks=[]
      for await(const part of source.chunks())chunks.push(part)
      const pcm=combine(chunks)
      const id=sha(Buffer.from(pcm.buffer,pcm.byteOffset,pcm.byteLength))
      assert(!seen.has(id))
      seen.add(id);seen.add(entry.input)
      try{rows.push({locale,id,group:'extra',...sample(pcm)})}finally{pcm.fill(0)}
    }
    console.log(locale,rows.filter(r=>r.locale===locale).length,'elapsed',Math.round(performance.now()-t),'ms')
  }
}finally{engine.dispose()}
assert.equal(new Set(rows.map(r=>r.id)).size,rows.length)
const info={manifest:scope.pin,extra:sha(raw),script:sha(await readFile('tests/accuracy/corroborate.ts')),
  binding:sha(await readFile('shared/quality/posterior.ts')),calls,total,rows,costs}
await writeFile(join(folder,'development-variants.json'),JSON.stringify(info)+'\n',{flag:'wx'})
console.log(calls,'acoustic probes')
