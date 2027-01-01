import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {rate} from '../shared/audio.ts'
import {phaseTrial,splitPractice,lossTrial,markedSpeech} from '../shared/quality/practice.ts'

test('practice uses both attributed voices, a real downmix and a measured gap',async()=>{
  const data=await readFile('src/samples/soundcheck.pcm.bin')
  assert.equal(data.byteLength,634880)
  const pcm=Float32Array.from({length:data.byteLength/2},(_,i)=>data.readInt16LE(2*i)/32768)
  const [a,b]=splitPractice(pcm)
  assert.equal(pcm.length,a.length+b.length)
  assert(a.length>4*rate&&b.length>4*rate)
  const phase=phaseTrial(a)
  assert.equal(phase.check.mode,'phase')
  assert(phase.average.every(x=>x===0))
  assert(phase.sample.every((x,i)=>a[i]===x))
  const lost=lossTrial(b)
  const part=(x:Float32Array)=>x.slice(Math.round(lost.start*rate),Math.round(lost.end*rate))
  assert(part(lost.sample).every(x=>x===0))
  assert(part(b).some(x=>Math.abs(x)>.01))
  const before={text:'yes',start:0,end:.1}
  const missing={text:'no',start:lost.start,end:lost.end}
  const after={text:'maybe',start:lost.end,end:lost.end+.1}
  assert.deepEqual(markedSpeech([before,missing,after],lost),{left:[before],right:[after],during:[missing]})
  assert.throws(()=>splitPractice(Float32Array.of(0)))
})
