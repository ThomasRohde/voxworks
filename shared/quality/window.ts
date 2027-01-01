import type { Detected, Word } from '../asr.ts'
import type { Locale } from '../languages.ts'
import { rate } from '../audio.ts'

export const presets = ['live','balanced','precision'] as const
export type Quality = typeof presets[number]
// The budget caps *extra* work. Time is counted even when an attempt
// fails. A live queue always wins over a second pass.
export const limits = {
  live:      {seconds:0,passes:0,ms:0,interval:0},
  balanced:  {seconds:12,passes:1,ms:4500,interval:30},
  precision: {seconds:20,passes:3,ms:10500,interval:18},
} as const

export class Window {
  private pcm:Float32Array
  private through=0
  private valid=0
  constructor(seconds:number){
    if(!Number.isFinite(seconds)||seconds<0||seconds>30)throw RangeError('Review window')
    this.pcm = new Float32Array(Math.round(seconds*rate))
  }
  get samples(){return this.through}
  get earliest(){return this.through-this.valid}
  get capacity(){return this.pcm.length}
  append(chunk:Float32Array) {
    const n=this.capacity
    this.through+=chunk.length
    if(!n)return
    const v=chunk.subarray(Math.max(0,chunk.length-n))
    const offset=(this.through-v.length)%n
    const first=Math.min(n-offset,v.length)
    this.pcm.set(v.subarray(0,first),offset)
    if(v.length>first)this.pcm.set(v.subarray(first))
    this.valid=Math.min(n,this.valid+v.length)
  }
  copy(from:number,to:number){
    if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<this.earliest||to>this.through||from>=to)return
    const samples=new Float32Array(to-from)
    const offset=from%this.capacity
    const first=Math.min(this.capacity-offset,samples.length)
    samples.set(this.pcm.subarray(offset,offset+first))
    if(first<samples.length)samples.set(this.pcm.subarray(0,samples.length-first),first)
    return samples
  }
  // The recorder can be paused while a final few packets that have
  // already been captured are still in the live recognition queue.
  skip(n:number){
    if(!Number.isSafeInteger(n)||n<0)throw RangeError('Review gap')
    if(this.valid)this.clear()
    this.through+=n
  }
  clear(){
    this.pcm.fill(0)
    this.valid=0
  }
}

export function code(lang:string) {return lang.split('-')[0].replace(/^n[bn]$/u,'no')}
export const sameLanguage=(a:string,b:string)=>code(a)===code(b)

// One hypothesis may challenge a weak opening guess. An isolated foreign
// word, a single low-score reading or a manual language lock cannot switch it.
export class Opening {
  private challenger?: Detected
  private last=0
  private rejected=false
  private probes=0
  constructor(readonly initial:Detected|undefined,private locked:boolean){}
  eligible() {
    return !!this.initial && this.initial.probability<.88 && !this.locked && !this.rejected && this.probes<3
  }
  lock(){this.locked=true;this.challenger=undefined}
  observe(probe:Detected|null,seconds:number) {
    if(!this.eligible() || seconds<5.6 || seconds<this.last+1.1)return
    this.last=seconds
    this.probes++
    if(!probe || !Number.isFinite(probe.probability) || probe.probability<.32)return
    if(sameLanguage(probe.language,this.initial!.language)){
      this.rejected=true
      return
    }
    const previous=this.challenger
    if(!previous){
      this.challenger=probe
      return
    }
    this.rejected=true
    if(!sameLanguage(previous.language,probe.language))return
    const low=Math.min(previous.probability,probe.probability)
    const high=Math.max(previous.probability,probe.probability)
    const required=Math.max(.68,this.initial!.probability+.12)
    return low>=.4 && high>=required ? probe : undefined
  }
}
export type Range = {start:number;end:number}
// A gap in word timestamps is only a reason to check for sound. It does
// not prove an omission. Silences, gaps and retry budgets are independent.
export function uncovered(words:Word[],start:number,end:number,min=1.1) {
  let cursor=start
  const gaps:Range[]=[]
  for(const w of words) {
    if(w.end<=start)continue
    if(w.start>=end)break
    if(w.start-cursor>=min)gaps.push({start:cursor,end:w.start})
    cursor=Math.max(cursor,w.end)
  }
  if(end-cursor>=min)gaps.push({start:cursor,end})
  return gaps
}

export function inspectSignal(samples:Float32Array){
  let peak=0,clips=0,active=0,frames=0,rms=0
  for(let i=0;i<samples.length;i+=320){
    const end=Math.min(i+320,samples.length)
    let sum=0
    for(let j=i;j<end;j++){
      const v=Math.abs(samples[j])
      peak=Math.max(peak,v)
      clips+=Number(v>=.999)
      sum+=v*v
    }
    rms+=sum
    if(Math.sqrt(sum/(end-i))>1/16384)active++
    frames++
  }
  return {peak,rms:Math.sqrt(rms/Math.max(1,samples.length)),active,frames,
    clipping:clips/Math.max(1,samples.length),inspect:active>=12&&peak>=1/4096}
}

// Resample only a short diagnostic candidate. An original second stays
// a second on the meeting clock even if the decoder received more frames.
export interface Treatment {
  speed:number
  gain:number
  pad:number
}
export function transform(input:Float32Array,t:Treatment) {
  if(!(t.speed>=.94&&t.speed<=1.06&&t.gain>=.5&&t.gain<=16&&t.pad>=0&&t.pad<=1)) throw RangeError('Review transform')
  const pad=Math.round(t.pad*rate)
  const n=Math.round(input.length/t.speed)
  const samples=new Float32Array(n+2*pad)
  for(let i=0;i<n;i++){
    const p=i*t.speed,j=Math.floor(p)
    const a=input[j]??0,b=input[j+1]??a
    samples[i+pad]=Math.min(1,Math.max(-1,(a+(b-a)*(p-j))*t.gain))
  }
  const time=(v:number)=>Math.max(0,Math.min(input.length/rate,(v-pad/rate)*t.speed))
  const align=(words:Word[],offset=0)=>words.flatMap(w=>{
    const start=time(w.start),end=time(w.end)
    return end>start && w.text.trim()?[{...w,start:offset+start,end:offset+end}]:[]
  })
  return {samples,align}
}

export class RetryBudget {
  private last=-Infinity
  private attempts=0
  private spent=0
  private active=false
  readonly limits:typeof limits[Quality]
  constructor(public readonly quality:Quality){this.limits=limits[quality]}
  remaining(at:number) {
    const fresh=at>=this.last+this.limits.interval
    return {passes:this.limits.passes-(fresh?0:this.attempts), ms:Math.max(0,this.limits.ms-(fresh?0:this.spent))}
  }
  begin(at:number,backlog:number,signal:AbortSignal){
    if(signal.aborted||this.active||!Number.isFinite(at)||at<0||!(backlog<.5))return
    const budget=this.remaining(at)
    if(budget.ms<250||!budget.passes)return
    if(at>=this.last+this.limits.interval){this.last=at;this.attempts=this.spent=0}
    this.attempts++
    this.active=true
    const start=performance.now()
    let released=false
    return {ms:budget.ms,finish:()=>{
      if(released)return
      this.spent+=performance.now()-start
      this.active=false
      released=true
    }}
  }
}

export type RetryReason = 'language'|'omission'|'audio'|'disagreement'
export interface RetryPlan extends Range {
  language:Locale
  reason:RetryReason
  treatment:Treatment
}
