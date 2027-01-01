// Maintainer-only CPU harness. Drive the actual Job and LiveTurns classes.
// Replace browser transport with in-process calls to the pinned single-thread
// WASM binding. Does not test tab scheduling, worker startup or UI latency.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { packageBytes } from '../../shared/packages.ts'
import { files as installed, type Locale, type Asset, type Choice } from '../../shared/languages.ts'
import type { Detected, Event, Word, Recognizer } from '../../shared/asr.ts'
import type { Request } from '../../src/speech/worker.ts'
import type { Quality } from '../../shared/quality/window.ts'
import type { Finding } from '../../shared/quality/check.ts'
import type { AudioSource } from '../../shared/audio.ts'
import type { Vocabulary } from '../../shared/corrections.ts'

const hex=(input:Float32Array|Buffer)=>createHash('sha256').update(input).digest('hex')
const clock=()=>performance.now()/1000
type Item={key:string,engine:Recognizer,used:boolean}
type Recorded={signature:string,frames:{pcm:string,result:Event[]}[],finish:Event[]}
type Captured={id:number,message:Request,review?:boolean}

export type DecoderTrial={beam:1|4|8;lowCpu:boolean}
export async function adapter(directory:string, trial?:DecoderTrial) {
  const root=resolve(directory)
  const url=(f:string)=>pathToFileURL(join(root,f)).href
  const pack=JSON.parse(await readFile(join(root,'package.json'),'utf8'))
  assert(pack.name==='voxworks'&&['0.2.0','0.3.0'].includes(pack.version))
  const api:typeof import('../../shared/asr.ts')=await import(url('shared/asr.ts'))
  const assets:typeof import('../../shared/languages.ts')=await import(url('shared/languages.ts'))
  const io:typeof import('../../shared/audio.ts')=await import(url('shared/audio.ts'))
  const {Job}:typeof import('../../src/speech/client.ts')=await import(url('src/speech/client.ts'))
  const {LiveTurns}:typeof import('../../src/speech/turns.ts')=await import(url('src/speech/turns.ts'))
  const {SpeechGain,signalFloor}:typeof import('../../src/speech/level.ts')=await import(url('src/speech/level.ts'))
  // The models in each checkout must be the same ordinary npm packages.
  assert.deepEqual(assets.files,installed)
  const {inflate,files,languages,packAsset}=assets
  const small=new Map<string,Uint8Array<ArrayBuffer>>()
  async function bytes(asset:Asset){
    let binary=small.get(asset.file)
    if(!binary){
      binary=Uint8Array.from(await packageBytes(asset))
      if(binary.length<5000000)small.set(asset.file,binary)
    }
    return binary.buffer
  }
  const exact=new Map(Object.values(files).map(a=>['./'+a.file,a]))
  const outside:string[]=[]
  Reflect.set(globalThis,'self',globalThis)
  Reflect.set(globalThis,'crossOriginIsolated',false)
  Reflect.set(globalThis,'fetch',async(path:unknown)=>{
    const asset=typeof path==='string'?exact.get(path):undefined
    if(!asset){outside.push(typeof path);throw Error('Network disabled for this test')}
    return new Response(await bytes(asset))
  })
  const runtime=api.single(await bytes(files['tinyasr.wasm']))
  // Research only. Keep the product binding and comparator independent
  // of the width trial. Hold the model and all other ABI arguments fixed.
  if(trial){
    assert.equal(pack.version,'0.3.0')
    const native=runtime.x
    const width=()=>{
      assert([1,4,8].includes(trial.beam))
      return trial.beam
    }
    runtime.x={...native,
      tinyasr_file_new:(model,lang,_beam,...rest)=>
        native.tinyasr_file_new(model,lang,width(),...rest),
      tinyasr_session_new:(model,lang,clock,_beam,_low,...rest)=>
        native.tinyasr_session_new(model,lang,clock,width(),Number(trial.lowCpu),...rest),
    }
  }
  const vad=await inflate(await bytes(files['silero_vad.onnx.gz']))
  const lid=await inflate(await bytes(files['tinylid.bin.gz']))
  const para=await inflate(await bytes(files['tinypar.tpar.gz']))
  const detector=new api.Recognizer(runtime)
  const models:Item[]=[]
  let loads=0,loadTime=0
  async function acquire(lang:Locale) {
    const key=languages[lang].pack
    let item=models.find(m=>m.key===key&&!m.used)
    if(!item){
      const start=clock()
      if(models.length>=2){
        const i=models.findIndex(m=>!m.used)
        assert(i>=0,'More than two concurrent decoders')
        models.splice(i,1)[0].engine.dispose()
      }
      const engine=new api.Recognizer(runtime)
      engine.load(await inflate(await bytes(packAsset(key))),vad,para)
      item={key,engine,used:false}
      models.push(item);loads++;loadTime+=clock()-start
    }
    item.used=true
    return item
  }
  const traces:Recorded[]=[]
  const detections=new Map<string,Detected|null>()
  let savedFrames=0,savedProbes=0,decodedFrames=0,freshProbes=0
  let cache=false
  const reset=()=>{
    traces.length=0
    detections.clear()
    savedFrames=savedProbes=decodedFrames=freshProbes=0
  }
  function detect(message:Extract<Request,{type:'detect'}>) {
    const k=JSON.stringify([message.preference,message.candidates,hex(message.sample)])
    if(cache&&detections.has(k)){savedProbes++;return detections.get(k)}
    const result=detector.detect(message.sample,lid,vad,message.preference,message.candidates)
    if(cache&&detections.size<64)detections.set(k,result)
    freshProbes++
    return result
  }

  // Optional paired ablation only. Reuse an event iff language, mode,
  // vocabulary, engine, all preceding packets and this one are identical.
  // Never reuse across clips or releases, or count cache hits as timing.
  class Transport {
    onmessage?:(e:{data:{id:number,result?:unknown,error?:string}})=>void
    onerror?:()=>void
    private stream?:Extract<Request,{type:'start'}>
    private saved?:Recorded
    private current?:Recorded
    private frames:Float32Array[]=[]
    private model?:Item
    private ended=false
    private async start() {
      const o=this.stream!
      const item=await acquire(o.lang)
      if(this.ended){item.used=false;throw Error('Cancelled')}
      this.model=item
      this.model.engine.start(o.lang,o.mode,o.hints,true)
      // A diverging branch must rebuild its state from real PCM.
      for(const frame of this.frames){item.engine.push(frame);decodedFrames++}
      this.frames=[]
      this.saved=undefined
    }
    private async perform(m:Request) {
      switch(m.type) {
        case 'init':return 1
        case 'detect':return detect(m)
        case 'start':{
          assert(!this.stream)
          this.stream=m
          const signature=JSON.stringify([m.lang,m.mode,m.hints])
          this.current={signature,frames:[],finish:[]}
          this.saved=cache?traces.find(t=>t.signature===signature):undefined
          if(!this.saved)await this.start()
          return
        }
        case 'chunk':{
          const pcm=cache?hex(m.pcm):''
          const next=this.saved?.frames[this.current!.frames.length]
          let result:Event[]
          if(next&&next.pcm===pcm){
            this.frames.push(m.pcm.slice())
            result=next.result;savedFrames++
          }else{
            if(!this.model)await this.start()
            result=this.model!.engine.push(m.pcm)
            decodedFrames++
          }
          if(cache)this.current!.frames.push({pcm,result})
          return result
        }
        case 'finish':{
          const t=this.current!
          if(this.saved&&t.frames.length===this.saved.frames.length)t.finish=this.saved.finish
          else{
            if(!this.model)await this.start()
            t.finish=this.model!.engine.finish()
            this.model!.used=false
            this.model=undefined
            if(cache&&traces.length<16)traces.push(t)
          }
          this.frames=[]
          this.current=this.saved=this.stream=undefined
          return t.finish
        }
      }
    }
    postMessage({id,message}:Captured){
      assert(!this.ended)
      this.perform(message).then(result=>{
        if(!this.ended)this.onmessage?.({data:{id,result}})
      },e=>{
        if(!this.ended)this.onmessage?.({data:{id,error:String(e)}})
      })
    }
    terminate(){
      this.ended=true
      if(this.model){
        const i=models.indexOf(this.model)
        if(i>=0)models.splice(i,1)
        this.model.engine.dispose()
        this.model=undefined
      }
      this.frames=[]
    }
  }
  Reflect.set(globalThis,'Worker',Transport)
  type Options={
    mode:'auto'|'manual'|'file'
    quality:Quality
    preference:Locale
    lock:Locale
    reuse?:boolean
    bilingual?:boolean
    hints?:(lang:Locale)=>Vocabulary
    skipQueue?:boolean
    followPair?:boolean
  }
  const blank=()=>({personal:'',priority:'',topics:''})
  async function run(pcm:Float32Array,options:Options) {
    const {mode,preference,quality,lock,bilingual}=options
    if(trial)assert(!options.reuse&&quality==='live'&&mode!=='auto'&&!bilingual)
    const language:Choice=mode==='auto'?'auto':lock
    const file=mode==='file'
    cache=!!options.reuse&&pcm.length<=io.rate*30
    const start=clock()
    const before=process.cpuUsage()
    const previous={loads,loadTime,savedFrames,savedProbes,decodedFrames,freshProbes}
    const findings:Finding[]=[]
    const decisions:{at:number;chosen:number;language:Locale;probability?:number}[]=[]
    const words:Word[]=[]
    const settledAt:number[]=[]
    const queuedAt:number[]=[]
    const delays:number[]=[]
    let selected=lock,offset=0,first=-1,stable=-1,committed=0,samples=0,packetAt=0,firstQueued=-1
    let virtual=0,peak=0,cursor=0,queued=0,processed=0,previousEnd=0
    const time=()=>clock()-start
    const job=new Job({language,preference,quality,bilingual,followPair:options.followPair,
      // Model bytes are acquired separately through packageBytes.
      pack:async()=>new ArrayBuffer(0), hints:options.hints??blank,
      waiting:()=>options.skipQueue?0:queued,
      onThreads:n=>assert.equal(n,1),
      onLanguage:(lang,probability)=>{
        selected=lang
        decisions.push({at:0,chosen:cursor,language:lang,probability})
      },
      onEvents:events=>{
        for(const e of events) {
          const available=Math.max(virtual,cursor)+(packetAt?clock()-packetAt:0)
          if(e.type==='partial'&&(e.open.length||e.tail.length)&&first<0){
            first=cursor
            firstQueued=available
          }
          if(e.type==='commit'||e.type==='replace') {
            if(e.words.length){
              if(first<0){first=cursor;firstQueued=available}
              if(stable<0)stable=cursor
            }
            let at=e.type==='replace'?committed:words.length
            let unchanged=true
            for(const w of e.words) {
              const next={...w,start:w.start+offset,end:w.end+offset}
              const prev=words[at]
              unchanged=unchanged&&!!prev&&prev.text===w.text&&prev.join===w.join&&Math.abs(prev.start-next.start)<.02
              if(!unchanged){settledAt[at]=cursor;queuedAt[at]=available}
              words[at++]=next
            }
            words.length=settledAt.length=queuedAt.length=at
          }
        }
      },onReview:r=>findings.push(r)
    })
    let stop=0
    try{
      if(file) {
        const input:AudioSource={duration:pcm.length/io.rate,async *chunks(){
          for(let k=0;k<pcm.length;k+=2*io.rate){
            const frame=pcm.subarray(k,k+2*io.rate)
            cursor=(k+frame.length)/io.rate
            yield frame
          }
        }}
        packetAt=clock()
        await job.transcribe(input,()=>{})
        samples=pcm.length
      } else {
        const turns=new LiveTurns(job,language,!!bilingual,pos=>{
          offset=pos
          committed=words.length
          decisions.at(-1)!.at=pos
        },()=>selected)
        const gain=new SpeechGain()
        packetAt=clock()
        await turns.boot()
        virtual=clock()-packetAt
        let signal=-Infinity
        for(let i=0;i<pcm.length;i+=640) {
          const raw=pcm.subarray(i,i+640)
          samples+=raw.length
          cursor=samples/io.rate
          const power=raw.reduce((n,x)=>Math.max(n,Math.abs(x)),0)
          if(power>signalFloor)signal=cursor
          const chunk=gain.process(raw,power)
          virtual=Math.max(virtual,cursor)
          queued=Math.max(0,virtual-cursor)
          peak=Math.max(queued,peak)
          if(!options.skipQueue&&queued>=1.5)job.auditor?.overload()
          const t=clock()
          packetAt=t
          await turns.feed(chunk,cursor-signal<=4)
          virtual+=clock()-t
          processed+=raw.length
        }
        previousEnd=virtual
        const t=clock()
        queued=0
        packetAt=t
        await turns.finish()
        await job.auditor?.drain()
        stop=clock()-t
        assert.equal(processed,pcm.length)
      }
    }finally{job.close()}
    const cpu=process.cpuUsage(before)
    assert.equal(outside.length,0)
    const duration=samples/io.rate
    const seconds=time()
    const queuedDelays:number[]=[]
    for(let i=0;i<words.length;i++)if(words[i].text.trim()) {
      delays.push(Math.max(0,settledAt[i]-words[i].end))
      queuedDelays.push(Math.max(0,queuedAt[i]-words[i].end))
    }
    const metrics={seconds,rtf:seconds/duration,loadTime:loadTime-previous.loadTime,
      loads:loads-previous.loads,cpu:(cpu.user+cpu.system)/1e6,rss:process.memoryUsage().rss,
      secondsToFirst:first,secondsToCommit:stable,secondsToStable:settledAt[0]??-1,
      simulatedFirst:firstQueued,simulatedPeak:peak,stop,
      simulatedDrain:Math.max(0,previousEnd-duration)+stop,
      savedFrames:savedFrames-previous.savedFrames,savedProbes:savedProbes-previous.savedProbes,
      decodedFrames:decodedFrames-previous.decodedFrames,freshProbes:freshProbes-previous.freshProbes}
    return {duration,metrics,delays,queuedDelays,words,findings,decisions,audit:job.auditor?.stats}
  }
  // Independent pilot probe trace. No reference enters the adapter.
  function probes(pcm:Float32Array,preference:Locale){
    const gain=new SpeechGain()
    const opening=new Float32Array(Math.min(io.rate*12,pcm.length))
    const result:{at:number;full:Detected|null;tail:Detected|null;terminal:boolean}[]=[]
    let cursor=0,last=-Infinity,next=2.4*io.rate
    try{
      while(cursor<opening.length){
        const raw=pcm.subarray(cursor,Math.min(cursor+640,opening.length))
        const peak=raw.reduce((n,x)=>Math.max(n,Math.abs(x)),0)
        opening.set(gain.process(raw,peak),cursor)
        cursor+=raw.length
        if(peak>signalFloor)last=cursor
        const terminal=cursor===pcm.length
        if((cursor>=next&&cursor-last<=io.rate*4)||terminal){
          const full=detector.detect(opening.subarray(0,cursor),lid,vad,preference)
          const tail=cursor<=4*io.rate?full:detector.detect(opening.subarray(cursor-4*io.rate,cursor),lid,vad,preference)
          result.push({at:cursor/io.rate,full,tail,terminal})
          next=cursor+io.rate*1.6
        }
      }
      return result
    }finally{opening.fill(0)}
  }
  return {version:pack.version,run,reset,io,probes,close(){
    detector.dispose()
    for(const entry of models)entry.engine.dispose()
    reset()
    assert.equal(outside.length,0)
  }}
}
