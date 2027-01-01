// Controlled transformations of the already-distributed CC BY 4.0
// soundcheck. No reference transcript or expected words enter the demo.
import {rate} from '../audio.ts'
import type {Word} from '../asr.ts'
import {downmix,channels} from './channels.ts'
import {inside,type Evidence} from './evidence.ts'

export function splitPractice(pcm:Float32Array){
  const step=Math.round(.02*rate)
  let begin=0,count=0,maximum=0,middle=0
  for(let i=0;i<pcm.length;i+=step){
    let high=0
    for(let j=i;j<Math.min(pcm.length,i+step);j++)high=Math.max(high,Math.abs(pcm[j]))
    if(high>1/16384){begin=i+step;count=0;continue}
    count+=step
    const centre=begin+Math.round(count/2)
    if(count>maximum&&centre>pcm.length*.2&&centre<pcm.length*.8){
      maximum=count
      middle=centre
    }
  }
  if(maximum<rate*.25)throw Error('audioError')
  return [pcm.slice(0,middle),pcm.slice(middle)]
}
export function phaseTrial(source:Float32Array){
  const right=source.map(v=>-v)
  const average=source.map((v,i)=>(v+right[i])/2)
  const sample=downmix(source,right)
  const check=channels(source,right)
  return {sample,average,check}
}
export function lossTrial(source:Float32Array){
  // Select an energetic central region. The caller knows where the
  // deliberate outage is. Other recordings have no such ground truth.
  const length=Math.min(Math.round(rate*1.65),Math.round(source.length*.33))
  const step=Math.round(rate*.08)
  let at=0,max=0
  for(let first=Math.round(source.length*.25);first+length<=source.length*.75;first+=step){
    let sum=0
    for(let i=first;i<first+length;i+=8)sum+=source[i]*source[i]
    if(sum>max){at=first;max=sum}
  }
  if(!max)throw Error('audioError')
  const sample=source.slice()
  sample.fill(0,at,at+length)
  return {sample,start:at/rate,end:(at+length)/rate}
}
export function markedSpeech(words:Word[],span:Pick<Evidence,'start'|'end'>){
  const left:Word[]=[],right:Word[]=[],during:Word[]=[]
  for(const w of words) {
    if(inside(w,span))during.push(w)
    else if((w.start+w.end)/2<span.start)left.push(w)
    else right.push(w)
  }
  return {left,right,during}
}