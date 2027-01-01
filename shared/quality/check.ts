// Runs in the speech controller. Inference is delegated to the browser
// workers or the offline benchmark adapter. No file, network or UI access.
import type { Detected, Event, Word } from '../asr.ts'
import type { Locale } from '../languages.ts'
import { rate } from '../audio.ts'
import { SwitchWatch, type Handover } from './handover.ts'
import { evidence, inside, reviewOnly, validWords, type Evidence, type Hypothesis } from './evidence.ts'
import { Opening, Window, RetryBudget, inspectSignal, uncovered, sameLanguage, transform, type Quality, type RetryReason, type Treatment } from './window.ts'

export interface RetryEngine {
  detect: (a:Float32Array)=>Promise<Detected|null>
  recognize:(lang:Locale,pcm:Float32Array,signal:AbortSignal)=>Promise<Word[]>
  waiting:()=>number
  report:(r:Finding)=>void
}
export type Finding={item:Evidence;recommend:boolean;attempts:number;elapsed:number}
export type QualityStats={probes:number;tries:number;expired:number;cancelled:number;failed:number;elapsed:number;audited:number}
export const emptyStats=():QualityStats=>({probes:0,tries:0,expired:0,cancelled:0,failed:0,elapsed:0,audited:0})
type Plan={clip:Hypothesis;reason:RetryReason;lang:Locale;treatment:Treatment}
const none:Treatment={gain:1,speed:1,pad:0}
function containsSpeech(pcm:Float32Array) {
  return pcm.length>=rate*.35 && inspectSignal(pcm).inspect
}
// With no adjacent word and no language identification, a steady carrier
// or a uniform noise floor alone is poor evidence of a missed utterance.
// This only authorizes an optional same-language reread. The ASR engine
// still applies its own VAD, and any suggestion requires review.
function varyingLevel(samples: Float32Array) {
  const energy: number[] = []
  for (let start=0; start+320<=samples.length; start+=320) {
    let v=0
    for (let i=start;i<start+320;i++) v+=samples[i]*samples[i]
    energy.push(v)
  }
  energy.sort((a,b)=>a-b)
  return energy.length>=12 && energy[Math.floor(.9*energy.length)]>4*energy[Math.floor(.1*energy.length)]
}

function agreement(words:Word[], other:Word[]) {
  const clean=(w:Word)=>w.text.normalize('NFC').toLowerCase().replace(/\p{P}/gu,'')
  return words.length>0&&words.length===other.length&&words.every((w,i)=>clean(w)===clean(other[i])&&Math.abs(w.start-other[i].start)<.45)
}

export function acceptable(item:Evidence, result:Detected|undefined) {
  // Word confidence is not exposed by the v10 binding. Keep a second
  // reading available for review unless the audio supports a language
  // recovery and its entire replacement is safe and time-aligned.
  if(reviewOnly(item)||!result||!item.alternative||item.reason!=='language')return false
  if(result.probability<.68||!sameLanguage(result.language,item.alternative.language))return false
  const a=item.words,b=item.alternative.words
  if(a.length<2||b.length<3||b.length>2.5*a.length||b.length<.6*a.length)return false
  return Math.abs(a[0].start-b[0].start)<1.2 && Math.abs(a.at(-1)!.end-b.at(-1)!.end)<1.2
}

type Turn={
  audio:Window
  start:number
  lang:Locale
  words:Word[]
  identify: boolean
  opening?:Opening
  follow?:SwitchWatch
  handover?:Handover
  next:number
  switchTo?:Detected
  file:boolean
  nextScan:number
  through:number
}

export class Auditor {
  private turn?:Turn
  private budget:RetryBudget
  private task?:Promise<void>
  private cancel?:AbortController
  private disposed=false
  private paused=false
  private expires?:ReturnType<typeof setTimeout>
  private expiry=0
  readonly stats=emptyStats()
  readonly quality:Quality

  constructor(quality:Quality,private engine:RetryEngine){
    this.quality=quality
    this.budget=new RetryBudget(quality)
  }
  begin(lang:Locale,start:number,initial?:Detected,file=false,followPair=false) {
    this.releaseTurn()
    if(this.disposed||this.quality==='live')return
    this.turn={
      audio:new Window(this.budget.limits.seconds),lang,start,words:[],file,
      identify: !!initial || followPair,
      opening:!file&&initial?new Opening(initial,false):undefined,
      follow:followPair&&!file?new SwitchWatch(lang):undefined,
      next:5.6,nextScan:4,through:0,
    }
  }
  get switchTo(){return this.turn?.switchTo?.language??this.turn?.handover?.language}
  private remember(turn:Turn,events:Event[]) {
    for(const ev of events) {
      if(ev.type==='replace')turn.words=ev.words.slice(-160)
      if(ev.type==='commit')turn.words=turn.words.concat(ev.words).slice(-160)
    }
  }
  private releaseTurn(){
    if(this.expires)clearTimeout(this.expires)
    this.expires=undefined
    this.expiry=0
    this.turn?.audio.clear()
    this.turn=undefined
  }
  drop(){
    this.cancel?.abort()
    this.releaseTurn()
  }
  private forget(){
    this.cancel?.abort()
    const active=this.turn
    this.releaseTurn()
    if(!active||this.disposed)return
    const through=active.audio.samples/rate
    this.turn={...active,through,words:[],opening:undefined,switchTo:undefined,handover:undefined,
      follow:active.follow?new SwitchWatch(active.lang):undefined,nextScan:through+4}
  }
  pause(suspended:boolean){
    this.paused=suspended
    if(suspended)this.forget()
  }
  overload(){
    if(this.engine.waiting()>=1.5)this.cancel?.abort()
  }
  close(){
    this.disposed=true
    this.drop()
  }
  async drain(){
    await this.task
  }
  private async probe(pcm:Float32Array){
    this.stats.probes++
    try{return await this.engine.detect(pcm)}
    catch {this.stats.failed++;return null}
    finally{pcm.fill(0)}
  }
  async heard(pcm:Float32Array,events:Event[]) {
    const t=this.turn
    if(!t)return
    if(this.paused){t.audio.skip(pcm.length);t.through=t.audio.samples/rate;return}
    this.remember(t,events)
    // A file decoder can release stable words in a 24-second batch.
    // Walk its PCM in bounded pieces so early omissions remain visible
    // even when a batch is longer than our review window.
    const frontier=t.words.at(-1)?.end??0
    const step=t.file?rate*4:pcm.length
    for(let i=0;i<pcm.length;i+=step) {
      t.audio.append(t.file?pcm.subarray(i,i+step):pcm)
      const stop=Math.min(frontier,t.audio.samples/rate)
      if(stop>=t.nextScan&&!t.switchTo&&!this.task&&this.engine.waiting()<.5){
        t.nextScan=stop+4
        // Only inspect gaps before a stable word. An open draft never
        // proves speech was missed and must not be re-decoded as a gap.
        await this.schedule(t,false,stop)
        if(this.disposed||this.turn!==t)return
      }
    }
    if(performance.now()>=this.expiry){
      if(this.expires)clearTimeout(this.expires)
      this.expires=setTimeout(()=>{if(this.turn===t)this.forget()},this.budget.limits.seconds*1000)
      this.expiry=performance.now()+1000
    }
    const seconds=t.audio.samples/rate
    if(t.handover||t.switchTo||this.engine.waiting()>.6)return
    if(!t.opening?.eligible()||t.audio.earliest||seconds>10){
      if(!t.follow||this.task||this.engine.waiting()>.3)return
      const part=t.follow.next(t.audio)
      if(!part)return
      const prediction=await this.probe(part.input)
      if(!this.disposed&&this.turn===t)t.handover=t.follow.accept(part.to,prediction)
      return
    }
    if(seconds<t.next)return
    t.next=seconds+1.6
    const input=t.audio.copy(0,t.audio.samples)
    if(!input)return
    const probe=await this.probe(input)
    if(this.disposed||this.turn!==t)return
    t.switchTo=t.opening.observe(probe,seconds)
  }

  private async plan(t:Turn,terminal:boolean,frontier?:number):Promise<Plan|undefined> {
    const start=Math.max(t.through,t.audio.earliest/rate),end=frontier??t.audio.samples/rate
    if(frontier&&t.opening?.eligible()&&end<10)return
    if(end-start<.5)return
    const words=t.words.filter(w=>inside(w,{start,end}))
    const clip={language:t.lang,words,start,end}
    if(t.switchTo&&start===0&&(!words.length||validWords(words,clip)))
      return {clip,reason:words.length?'language':'omission',lang:t.switchTo.language,treatment:none}
    if(t.handover){
      // A later change may fall inside a window. Offer a local reading
      // of the trailing speech only. This never rewrites an earlier turn.
      const cut=Math.max(start,t.handover.start)
      if(end-cut<.6)return
      const tail=words.filter(w=>inside(w,{start:cut,end}))
      return {clip:{language:t.lang,words:tail,start:cut,end},reason:tail.length?'language':'omission',
        lang:t.handover.language,treatment:{...none,pad:.16}}
    }
    if(!terminal&&!frontier)return
    const gaps=uncovered(words,start,end,1.35).filter(g=>!frontier||g.end<frontier).sort((a,b)=>(b.end-b.start)-(a.end-a.start))
    for(const gap of gaps.slice(0,2)) {
      if((!words.length&&t.audio.earliest)||(t.through&&gap.start===t.through))continue
      // Exclude the neighbouring spoken edges from the diagnostic.
      const probe=t.audio.copy(Math.round(rate*(gap.start+.12)),Math.round(rate*(gap.end-.12)))
      if(!probe)continue
      const data=inspectSignal(probe)
      if(!data.inspect){probe.fill(0);continue}
      // A manual language must not run identification, even indirectly
      // during a gap check. Only a same-language reread can provide words.
      if(t.identify){
        const heard=await this.probe(probe)
        if(this.disposed||t!==this.turn)return
        if(!heard)continue
      } else {
        const inspect=words.length>0 || varyingLevel(probe)
        probe.fill(0)
        if (!inspect) continue
      }
      const treatment={...none,gain:Math.min(16,Math.max(1,.024/data.peak)),pad:.36}
      return {clip:{...clip,...gap,words:[]},reason:'omission',lang:t.lang,treatment}
    }
    if(!terminal||!validWords(words,clip))return
    const sample=t.audio.copy(Math.round(start*rate),t.audio.samples)
    if(!sample)return
    const data=inspectSignal(sample)
    sample.fill(0)
    if(!data.inspect)return
    if(data.clipping>.012 || data.peak<.01)
      return {clip,lang:t.lang,reason:'audio',treatment:{...none,pad:.24,gain:data.clipping>.012?.7:Math.min(8,.03/data.peak)}}
    if(this.quality==='precision'&&end-start>=2 && (words.length/(end-start)<1.25||words.length/(end-start)>3.6))
      return {clip,lang:t.lang,reason:'disagreement',treatment:{...none,pad:.32}}
  }
  async finish(events:Event[],terminal:boolean) {
    const t=this.turn
    if(!t)return
    this.remember(t,events)
    try{
      await this.schedule(t,terminal)
    }finally{
      if(t===this.turn)this.releaseTurn()
    }
    if(terminal)await this.drain()
  }
  private async schedule(t:Turn,terminal:boolean,frontier?:number){
    const at=t.start+t.audio.samples/rate
    if(this.paused||this.task||this.disposed||this.engine.waiting()>=.5||!this.budget.remaining(at).passes)return
    try{
      const p=await this.plan(t,terminal,frontier)
      if(!p||this.disposed||this.turn!==t||this.engine.waiting()>=.5)return
      const pcm=t.audio.copy(Math.round(rate*p.clip.start),Math.round(rate*p.clip.end))
      if(!pcm)return
      if(!containsSpeech(pcm)){pcm.fill(0);return}
      t.through=p.clip.end
      this.stats.audited++
      const ctrl=new AbortController()
      this.cancel=ctrl
      this.task=this.run(t,p,pcm,at,ctrl)
        .catch(()=>{this.stats.failed++})
        .finally(()=>{
          pcm.fill(0)
          this.cancel=undefined
          this.task=undefined
        })
    }catch{this.stats.failed++}
  }
  private async run(t:Turn,p:Plan,pcm:Float32Array,at:number,ctrl:AbortController) {
    const original=p.clip
    const choices:Word[][]=[]
    const first=performance.now()
    const variants=[p.treatment]
    if(this.quality==='precision')variants.push({...none,pad:.2,speed:.98},{...none,pad:.2,speed:1.02})
    for(const trial of variants){
      const permit=this.budget.begin(at,this.engine.waiting(),ctrl.signal)
      if(!permit)break
      this.stats.tries++
      const since=performance.now()
      const alarm=setTimeout(()=>{this.stats.expired++;ctrl.abort()},permit.ms)
      const candidate=transform(pcm,trial)
      try{
        const words=await this.engine.recognize(p.lang,candidate.samples,ctrl.signal)
        if(!ctrl.signal.aborted&&performance.now()-since>permit.ms){this.stats.expired++;ctrl.abort()}
        if(ctrl.signal.aborted)break
        const shifted=candidate.align(words,original.start)
        if(validWords(shifted,original))choices.push(shifted)
        if(choices.length===2&&agreement(choices[0],choices[1]))break
      }catch{
        if(!ctrl.signal.aborted)this.stats.failed++
        break
      }finally{
        clearTimeout(alarm)
        permit.finish()
        candidate.samples.fill(0)
      }
    }
    const elapsed=performance.now()-first
    this.stats.elapsed+=elapsed
    if(this.disposed||ctrl.signal.aborted){this.stats.cancelled++;return}
    const selected=choices.find((v,i)=>choices.some((w,j)=>i!==j&&agreement(v,w)))??choices[0]
    const move=(h:Hypothesis)=>({language:h.language,start:t.start+h.start,end:t.start+h.end,
      words:h.words.map(w=>({...w,start:t.start+w.start,end:t.start+w.end}))})
    const item=evidence(move(original),p.reason,selected?move({...original,language:p.lang,words:selected}):undefined)
    if(!item||item.from.length>8000||item.words.length>128)return
    const recommend=!t.handover&&acceptable(item,t.switchTo)
    this.engine.report({item,recommend,attempts:choices.length,elapsed})
  }
}
