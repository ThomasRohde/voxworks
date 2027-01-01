import sampleUrl from '../samples/soundcheck.pcm.bin?url'
import {rate} from '../../shared/audio.ts'
import {splitPractice,phaseTrial,lossTrial,markedSpeech} from '../../shared/quality/practice.ts'
import {joinWords,type Word} from '../../shared/asr.ts'
import type {Locale} from '../../shared/languages.ts'
import {Job} from './client.ts'
import {getPack} from '../platform/service.ts'

async function read(pcm:Float32Array,signal:AbortSignal){
  signal.throwIfAborted()
  let words:Word[]=[]
  let language:Locale|undefined
  const job=new Job({
    language:'auto',preference:'en-GB',quality:'live',reviewWorker:true,
    hints:()=>({personal:'',priority:'',topics:''}),pack:getPack,
    onLanguage:locale=>{language=locale},onThreads:()=>{},
    onEvents:events=>{
      for(const event of events){
        if(event.type==='replace')words=event.words
        if(event.type==='commit')words.push(...event.words)
      }
    }
  })
  const cancel=()=>job.close()
  try{
    signal.addEventListener('abort',cancel,{once:true})
    await job.transcribe({duration:pcm.length/rate,async *chunks(){yield pcm}},()=>{})
  }catch(error){
    if(!(error instanceof Error&&error.message==='noSpeech'))throw error
  }finally{signal.removeEventListener('abort',cancel);cancel()}
  signal.throwIfAborted()
  return {language,words,text:joinWords(words)}
}
export async function examples(signal:AbortSignal,progress:(value:number)=>void){
  const res=await fetch(sampleUrl,{signal,mode:'same-origin',redirect:'error'})
  if(!res.ok)throw Error('audioError')
  const data=new DataView(await res.arrayBuffer())
  if(data.byteLength!==634880)throw Error('audioError')
  const pcm=Float32Array.from({length:data.byteLength/2},(_,i)=>data.getInt16(i*2,true)/32768)
  const [a,b]=splitPractice(pcm)
  const phase=phaseTrial(a)
  const lost=lossTrial(b)
  progress(1)
  const mono=await read(phase.average,signal)
  progress(2)
  const recovered=await read(phase.sample,signal)
  progress(3)
  const gap=await read(lost.sample,signal)
  const {left,right,during}=markedSpeech(gap.words,lost)
  return {
    a:{before:mono,after:recovered,sample:phase.sample,mix:phase.average,check:phase.check},
    b:{...lost,raw:gap,left:joinWords(left),right:joinWords(right),unsure:during.length}
  }
}
export type Example=Awaited<ReturnType<typeof examples>>
