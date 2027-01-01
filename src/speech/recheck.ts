// User-initiated retry of a local recording. This is separate from the
// live queue. It never writes a document or requests model provisioning.
import {combine,rate,waveSource,type AudioSource} from '../../shared/audio.ts'
import type {Word} from '../../shared/asr.ts'
import type {Locale} from '../../shared/languages.ts'
import {spliceWords,distinct,type Evidence} from '../../shared/quality/evidence.ts'
import {limits} from '../../shared/quality/window.ts'
import {getPack} from '../platform/service.ts'
import {decode,type Playback} from './media.ts'
import {Job} from './client.ts'

export const retryLimitMs=limits.precision.ms
const MAX=limits.precision.seconds
export function recheckRange(track:Pick<Playback,'duration'|'offset'>,item:Pick<Evidence,'start'|'end'>){
  const from=Math.round((item.start-track.offset)*rate)
  const to=Math.round((item.end-track.offset)*rate)
  const length=Math.floor(track.duration*rate)
  if(![from,to,length].every(Number.isSafeInteger)||from<0||to<=from||from>=length||
    to>length+.25*rate||to-from>MAX*rate)return
  const pad=Math.min(Math.floor((MAX*rate-to+from)/2),Math.floor(.8*rate))
  return {from:Math.max(0,from-pad),to:Math.min(length,to+pad)}
}
export async function excerpt(track:Playback,item:Evidence,signal:AbortSignal){
  signal.throwIfAborted()
  const span=recheckRange(track,item)
  if(!span)throw Error('recheckLimit')
  let source=await waveSource(track.blob)
  if(!source){
    // decodeAudioData needs the entire compressed input. Never feed an
    // hour-long meeting through it to check one phrase.
    if(track.duration>120||track.blob.size>12*1024*1024)throw Error('recheckFormat')
    signal.throwIfAborted()
    source=await decode(track.blob)
  }
  signal.throwIfAborted()
  const chunks:Float32Array[]=[]
  try{
    let samples=0
    for await(const part of source.chunks(span)){
      chunks.push(part)
      signal.throwIfAborted()
      samples+=part.length
      if(samples>span.to-span.from)throw Error('recheckLimit')
    }
    if(!samples)throw Error('audioMissing')
    return {start:track.offset+span.from/rate,pcm:combine(chunks)}
  }finally{for(const p of chunks)p.fill(0)}
}

export async function recheck(track:Playback,item:Evidence,language:Locale,context:Word[],signal:AbortSignal){
  if(item.alternative)throw Error('recheckAlready')
  const src=await excerpt(track,item,signal)
  let job:Job|undefined
  let words:Word[]=[]
  const cancel=()=>job?.close()
  try{
    signal.throwIfAborted()
    job=new Job({language,preference:language,reviewWorker:true,quality:'live',
      pack:getPack,hints:()=>({personal:'',priority:'',topics:''}),
      onThreads:()=>{},onLanguage:()=>{},
      onEvents:events=>{
        for(const e of events){
          if(e.type==='commit')words.push(...e.words)
          if(e.type==='replace')words=e.words
        }
      }
    })
    signal.addEventListener('abort',cancel,{once:true})
    const part:AudioSource={duration:src.pcm.length/rate,async *chunks(){yield src.pcm}}
    await job.transcribe(part,()=>{})
    signal.throwIfAborted()
    const timed=words.map(w=>({...w,start:w.start+src.start,end:w.end+src.start}))
    const aligned=spliceWords(context,timed,item)
    if(!aligned)return 'recheckNone' as const
    if(!distinct(item.words,aligned.words))return 'recheckSame' as const
    return {language,words:aligned.words}
  }finally{
    signal.removeEventListener('abort',cancel)
    job?.close()
    src.pcm.fill(0)
  }
}