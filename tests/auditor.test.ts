// Scheduling tests use a deterministic fake detector. Actual quality is
// established independently on the frozen evaluation corpus and in Edge.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Detected, Event, Word } from '../shared/asr.ts'
import { Auditor, type Finding } from '../shared/quality/check.ts'
import { rate } from '../shared/audio.ts'
import { channels, downmix } from '../shared/quality/channels.ts'
import { settle, reviewedWords, review } from '../shared/quality/lens.ts'
import { sectionSchema, type Section } from '../shared/schema.ts'

const tone=(seconds:number,peak=.08)=>Float32Array.from({length:Math.round(seconds*rate)},(_,i)=>peak*Math.sin(i/9))
const en:Detected={language:'en-US',probability:.94}
const da:Detected={language:'da-DK',probability:.41}
const original:Word[]=[{text:'here',start:.3,end:.7},{text:'is',start:.75,end:1},{text:'quite',start:1.2,end:1.5},{text:'well',start:2,end:2.4}]
const alternate=original.map((w,i)=>({...w,text:['her','er','ret','godt'][i]}))
const base:Section={id:'a',text:'here is quite well',original:'here is quite well',corrected:'here is quite well',
  prompt:'',words:original,hits:[],duration:7.2}
const live:Event[]=[{type:'commit',words:original}]
function state(result:Detected|null=da){
  const events:Finding[]=[]
  const probes:number[]=[]
  const retry:number[]=[]
  const settings={waiting:0,answer:alternate,delay:false}
  const job=new Auditor('balanced',{
    detect:async p=>{probes.push(p.length);return result},
    recognize:async(_,x,signal)=>{
      retry.push(x.length)
      if(settings.delay)await new Promise<void>((_,reject)=>{
        signal.addEventListener('abort',()=>reject(Error('test abort')),{once:true})
      })
      return settings.answer
    },
    report:e=>events.push(e),
    waiting:()=>settings.waiting,
  })
  return {events,retry,job,probes,settings}
}

test('weak opening uses two acoustic checks, one bounded pass, no change during speech and reversible final text',async()=>{
  const {job,probes,retry,events}=state({...da,probability:.96})
  job.begin('en-US',0,{...en,probability:.37})
  try{
    await job.heard(tone(5.6),live)
    assert.equal(job.switchTo,undefined)
    await job.heard(tone(1.64),[])
    assert.equal(job.switchTo,'da-DK')
    assert.equal(events.length,0)
    await job.finish([],false)
    await job.drain()
    assert.equal(probes.length,2)
    assert.equal(retry.length,1)
    assert.equal(events.length,1)
    assert(events[0].recommend)
    const section=settle(base,events,true)
    assert.equal(section.text,'her er ret godt')
    assert.equal(section.original,base.original)
    assert.deepEqual(reviewedWords(section),alternate)
    assert.equal(sectionSchema.parse(section).evidence![0].state,'changed')
    assert.equal(review(section,section.evidence![0],{type:'undo'})!.text,base.text)
    const manual={...base,text:'manually changed'}
    assert.equal(settle(manual,events,true).text,manual.text)
    assert.equal(settle(base,events,false).text,base.text)
  }finally{job.close()}
})

test('interior file omissions are bounded and review-only, never pasted over neighbouring words',async()=>{
  const {job,retry,events,settings}=state(en)
  settings.answer=[{text:'example',start:.8,end:1.2}]
  job.begin('en-US',100,undefined,true)
  const words=[{text:'left',start:0,end:1},{text:'right',start:3,end:3.5},{text:'then',start:4,end:4.4}]
  try{
    await job.heard(tone(24),[{type:'commit',words}])
    await job.drain()
    await job.finish([],true)
    assert.equal(retry.length,1)
    assert.equal(retry[0],Math.round(2.72*rate))
    assert.equal(events[0].item.reason,'omission')
    assert.equal(events[0].item.start,101)
    assert.equal(events[0].item.end,103)
    assert(!events[0].recommend)
    assert(Math.abs(events[0].item.alternative!.words[0].start-101.44)<.001)
  }finally{job.close()}
})
test('overload cancels an active retry and never commits its late result',async()=>{
  const {job,retry,settings,events}=state(en)
  settings.delay=true
  job.begin('da-DK',0,da)
  try{
    await job.heard(tone(5.6),live)
    await job.heard(tone(1.64),[])
    await job.finish([],false)
    assert.equal(retry.length,1)
    settings.waiting=2;job.overload()
    await job.drain()
    assert.equal(job.stats.cancelled,1)
    assert.equal(events.length,0)
  }finally{job.close()}
})
test('zero samples, rejected VAD and loaded live queues cannot fabricate a second reading',async()=>{
  for(const [mute,waiting,detection] of [[true,0,en],[false,0,null],[false,1,en]] as const){
    const {job,retry,settings,events}=state(detection)
    settings.waiting=waiting
    job.begin('en-US',0)
    try{
      await job.heard(tone(4,mute?0:.1),[])
      await job.finish([],true)
      assert.equal(retry.length,0)
      assert.equal(events.length,0)
    }finally{job.close()}
  }
})
test('pause or a language lock prevents queued sound from becoming a switch',async()=>{
  const {job,probes}=state(en)
  job.begin('da-DK',0,da)
  try{
    await job.heard(tone(5.6),live)
    job.pause(true)
    await job.heard(tone(.2),[])
    job.pause(false)
    await job.heard(tone(2),[])
    assert.equal(probes.length,1)
    assert.equal(job.switchTo,undefined)
    job.begin('da-DK',8)
    await job.heard(tone(8),[])
    assert.equal(job.switchTo,undefined)
  }finally{job.close()}
})
test('channel decisions are about signal integrity, never people',()=>{
  const a=tone(2),b=a.map(x=>-x),quiet=new Float32Array(a.length)
  assert.equal(channels(a,a).mode,'dual-mono')
  assert.equal(channels(a,b).mode,'phase')
  assert.deepEqual(downmix(a,b),a)
  assert.equal(channels(a,quiet).mode,'left')
  assert.equal(channels(quiet,a).mode,'right')
  const x=a.slice(),y=b.slice()
  x.fill(0,0,rate)
  y.fill(0,rate)
  assert.equal(channels(x,y).mode,'different')
  const clipped=a.map(x=>Math.max(-1,Math.min(1,x*15)))
  assert.equal(channels(clipped,a.map(x=>x*10)).mode,'right')
  assert.throws(()=>channels(a,a.subarray(0,2)))
})
