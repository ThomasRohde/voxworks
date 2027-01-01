// Compare the fast language score actually used by tinylid_detect with
// a padded prediction and its runner-up. The scope rejects all test data.
// See include/tinylid.h and src/lid/mod.rs in the pinned engine revision.
import assert from 'node:assert/strict'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {pilot} from './pilot.ts'
import {family,sha} from './paired.ts'
import {packageBytes} from '../../shared/packages.ts'
import {files,inflate} from '../../shared/languages.ts'
import {Recognizer,single,type Detected} from '../../shared/asr.ts'
import {LanguageGate} from '../../shared/recognition.ts'
import {rate} from '../../shared/audio.ts'
import {SpeechGain,signalFloor} from '../../src/speech/level.ts'

const scope=await pilot(process.argv[2]??'development')
const sample=process.argv[3]==='smoke'
if(sample)assert.equal(scope.stage,'development')
else assert.equal(process.argv.length,3)
const key=scope.stage+(sample?'-smoke':'')
const dir='artifacts/paired/pilots'
await mkdir(dir,{recursive:true})
const wasm=Uint8Array.from(await packageBytes(files['tinyasr.wasm']))
const runtime=single(wasm.buffer)
const vad=await inflate(Uint8Array.from(await packageBytes(files['silero_vad.onnx.gz'])).buffer)
const lid=await inflate(Uint8Array.from(await packageBytes(files['tinylid.bin.gz'])).buffer)
const {x,memory}=runtime
const codes=scope.locales.map(family)
let inventory:string[]=[]
let collectExact=false
type Rank={voiced:number;cost:number;first:string;probability:number;ranked:[string,number][];other:number}
let fast:Rank|undefined,exact:Rank|undefined
function stringAt(p:number){
  assert(p>0)
  const bytes=new Uint8Array(memory.buffer,p,Math.min(96,memory.buffer.byteLength-p))
  const end=bytes.indexOf(0)
  assert(end>0)
  return new TextDecoder().decode(bytes.slice(0,end))
}
function predict(h:number,input:number,n:number,candidates:number,pad:boolean):Rank|undefined{
  const classes=x.tinylid_num_languages(h)
  assert(classes>=codes.length&&classes<2048&&n>0&&n<=rate*12)
  if(!inventory.length){
    inventory=Array.from({length:classes},(_,i)=>stringAt(x.tinylid_language(h,i)))
    for(const code of codes)assert(inventory.includes(code),code+' not found')
  }
  assert.equal(classes,inventory.length)
  const start=performance.now()
  const bytes=4*(n+2*classes)
  const speech=x.tinylid_alloc(bytes)
  assert(speech>0)
  const scores=speech+4*n
  const restricted=scores+4*classes
  try{
    // tinylid_speech returns an i64, hence BigInt through WebAssembly.
    const count=Number(x.tinylid_speech(h,input,n,speech))
    assert(Number.isSafeInteger(count)&&count>=0&&count<=n)
    if(!count)return
    assert.equal(x.tinylid_predict_parallel(h,speech,count,rate,Number(pad),scores),0)
    assert.equal(x.tinylid_restrict(h,scores,candidates,restricted),0)
    const probabilities=new Float32Array(memory.buffer,restricted,classes)
    const ranked=codes.map(c=>[c,probabilities[inventory.indexOf(c)]] as [string,number]).sort((a,b)=>b[1]-a[1])
    assert(ranked.every(([,p])=>Number.isFinite(p)&&p>=0&&p<=1.00001))
    const [first,probability]=ranked[0]
    return {voiced:count/rate,cost:performance.now()-start,first,probability,ranked,
      other:Math.max(0,1-ranked.reduce((s,[,p])=>s+p,0))}
  }finally{
    new Uint8Array(memory.buffer,speech,bytes).fill(0)
    x.tinylid_dealloc(speech,bytes)
  }
}
// Use the existing binding for bytes, labels and memory ownership. Compare
// with its own detection before considering any additional evidence.
runtime.x={...x,tinylid_detect(h,input,n,candidates,out,len,probability){
  const found=x.tinylid_detect(h,input,n,candidates,out,len,probability)
  if(collectExact){exact=predict(h,input,n,candidates,true);return found}
  fast=predict(h,input,n,candidates,false)
  assert.equal(found,Number(!!fast))
  return found
}}
const engine=new Recognizer(runtime)
const rows=[]
function check(pcm:Float32Array){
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
      const data=frames.subarray(0,cursor)
      const vote:Detected|null=engine.detect(data,lid,vad,'en-US')
      if(vote){
        assert(fast)
        assert.equal(fast.first,family(vote.language))
        assert(Math.abs(fast.probability-vote.probability)<1e-5)
      }else assert(!fast)
      const live=fast
      if(decision===-1&&(gate.accept(vote)||end&&vote)){
        decision=trace.length
        collectExact=true
        try{engine.detect(data,lid,vad,'en-US')}finally{collectExact=false}
      }
      trace.push({at:cursor/rate,fast:live??null,exact:decision===trace.length?exact??null:null})
    }
  }finally{frames.fill(0)}
  return {decision,trace}
}
try{
  for(const locale of scope.locales){
    const t=performance.now()
    for await(const {id,pcm} of scope.clips(locale,sample?1:Infinity)){
      rows.push({locale,id,seconds:pcm.length/rate,...check(pcm)})
    }
    const group=rows.filter(r=>r.locale===locale)
    const wrong=(mode:'fast'|'exact')=>group.filter(r=>r.trace[r.decision]?.[mode]?.first!==family(locale)).length
    console.log(locale,group.length,wrong('fast'),wrong('exact'),Math.round(performance.now()-t),'ms')
  }
}finally{engine.dispose()}
const meta={stage:scope.stage,sample,manifest:scope.pin,engine:sha(Buffer.from(wasm)),lid:sha(Buffer.from(lid)),vad:sha(Buffer.from(vad)),
  script:sha(await readFile('tests/accuracy/ranking.ts')),codes,rows}
await writeFile(join(dir,key+'-ranking.json'),JSON.stringify(meta)+'\n',{flag:'wx'})
