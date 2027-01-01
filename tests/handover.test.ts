import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rate } from '../shared/audio.ts'
import { Window } from '../shared/quality/window.ts'
import { SwitchWatch } from '../shared/quality/handover.ts'
import { Auditor,type Finding } from '../shared/quality/check.ts'
import type { Detected } from '../shared/asr.ts'
const samples=2.8*rate
const sound=()=>Float32Array.from({length:samples},(_,i)=>.1*Math.sin(i/9))
const en:Detected={language:'en-GB',probability:.92}
const da:Detected={language:'da-DK',probability:.91}

test('Two distinct windows, never one name or a reused reading',()=>{
  const watch=new SwitchWatch('da-DK')
  const window=new Window(12)
  window.append(sound())
  const one=watch.next(window)!
  assert.equal(one.to,samples)
  assert.equal(watch.next(window),undefined)
  assert.equal(watch.accept(one.to,en),undefined)
  // Fresh silence clears the first vote.
  window.append(new Float32Array(samples))
  assert.equal(watch.next(window),undefined)
  window.append(sound())
  assert.equal(watch.accept(watch.next(window)!.to,en),undefined)
  window.append(sound())
  const jump=watch.accept(watch.next(window)!.to,en)
  assert.deepEqual(jump,{language:'en-GB',start:5.6,end:11.2})
})
test('Keep the original language on weak, competing or stale evidence',()=>{
  const watch=new SwitchWatch('da-DK')
  const weak={...en,probability:.62}
  for(const [i,v]of [weak,weak,da,en,null,en,{...en,probability:.38},en].entries()){
    assert.equal(watch.accept((i+1)*samples,v),undefined)
  }
  assert.equal(watch.accept(samples*11,en),undefined)
  assert.equal(watch.accept(samples*12,{language:'sv-SE',probability:.99}),undefined)
})
test('Later handovers offer only a trailing interpretation and never alter earlier text',async()=>{
  const seen:Finding[]=[]
  let probes=0,waiting=0
  const spy=new Auditor('balanced',{
    detect:async()=>++probes<3?da:en,waiting:()=>waiting,report:v=>seen.push(v),
    recognize:async()=>[{start:.4,end:1,text:'it'},{start:1,end:1.6,text:'will'},{start:1.6,end:2.6,text:'work'}]
  })
  spy.begin('da-DK',12,da,false,true)
  for(let i=0;i<4;i++)await spy.heard(sound(),[])
  assert.equal(spy.switchTo,'en-GB')
  await spy.finish([{type:'commit',words:[
    {start:1,end:1.25,text:'før'},{start:6,end:6.4,text:'her'},
    {start:7,end:7.6,text:'var'},{start:7.6,end:8.2,text:'det'}]}],false)
  await spy.drain()
  assert.equal(seen.length,1)
  assert.equal(seen[0].recommend,false)
  assert.equal(seen[0].item.start,17.6)
  assert(!seen[0].item.from.includes('før'))
  assert.equal(seen[0].item.reason,'language')
  // An explicit choice and a busy ASR queue both suppress the added work.
  spy.begin('da-DK',31)
  await spy.heard(sound(),[])
  waiting=2
  spy.begin('da-DK',34,da,false,true)
  await spy.heard(sound(),[])
  assert.equal(probes,4)
  spy.close()
})
test('A pause invalidates a pending vote, even if the worker replies later',async()=>{
  let returnReading:((v:Detected)=>void)|undefined
  const engine=new Auditor('balanced',{
    detect:async()=>new Promise<Detected>(r=>{returnReading=r}),
    waiting:()=>0,report:()=>assert.fail(),recognize:async()=>[]
  })
  engine.begin('da-DK',0,da,false,true)
  const pending=engine.heard(sound(),[])
  assert(returnReading)
  engine.pause(true)
  returnReading(en)
  await pending
  engine.pause(false)
  const next=engine.heard(sound(),[])
  returnReading(en)
  await next
  assert.equal(engine.switchTo,undefined)
  engine.close()
})
