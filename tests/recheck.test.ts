import test from 'node:test'
import assert from 'node:assert/strict'
import {rate,waveSource,wavBlob,combine,audioSpan,type AudioSource,type Span} from '../shared/audio.ts'
import {stereoWave} from './accuracy/conditions.ts'
import {emptySection,sectionSchema} from '../shared/schema.ts'
import {review,reviewedWords} from '../shared/quality/lens.ts'
import type {Evidence} from '../shared/quality/evidence.ts'

async function read(source:AudioSource,range?:Span) {
  const parts:Float32Array[]=[]
  for await(const p of source.chunks(range))parts.push(p)
  return combine(parts)
}
test('reviewing a late passage reads only aligned local blocks, including stereo phase protection',async()=>{
  const pcm=Float32Array.from({length:rate*12+101},(_,i)=>Math.sin(i*.12)*.17)
  const stereo=stereoWave(pcm,pcm.map(v=>-v))
  const converted=Buffer.from(stereo)
  converted.writeUInt32LE(22050,24)
  converted.writeUInt32LE(22050*4,28)
  for(const blob of [wavBlob([pcm]),new Blob([Uint8Array.from(stereo)]),new Blob([Uint8Array.from(converted)])]){
    const source=await waveSource(blob)
    assert(source)
    const full=await read(source)
    const orig=blob.slice.bind(blob)
    const seeks:number[]=[]
    blob.slice=(a,b,c)=>{seeks.push(a??0);return orig(a,b,c)}
    const a=rate*6-7,b=rate*6+31
    assert.deepEqual(await read(source,{from:a,to:b}),full.slice(a,b))
    assert.equal(seeks.length,2)
    assert(seeks[0]>=4*rate*2)
    assert.deepEqual(await read(source,{from:full.length-75,to:full.length+5}),full.slice(-75))
    assert.equal((await read(source,{from:full.length,to:full.length+10})).length,0)
    assert.deepEqual(await read(source,{from:0,to:10}),full.slice(0,10))
  }
  for(const bad of [{from:-1,to:3},{from:.5,to:2},{from:0,to:0},{from:0,to:Infinity}])
    assert.throws(()=>audioSpan(bad,5),RangeError)
})

test('a requested recheck cannot mutate text by itself or replace original recognition evidence',()=>{
  const words=[{text:'Fifty.',start:.2,end:.8}]
  const item:Evidence={id:'a',language:'en-GB',start:0,end:1,words,from:'Fifty.',flags:['number'],state:'open'}
  const preview={language:'en-GB' as const,words:[{text:'Fifteen.',start:.21,end:.75}]}
  const section={...emptySection(),duration:1,words,evidence:[item],text:'Fifty.',corrected:'Fifty.',original:'Fifty.'}
  assert(!review(section,item,{type:'confirm'})?.evidence?.[0].alternative)
  const other=review(section,item,{type:'edit',text:'15',preview})
  assert(!other?.evidence?.[0].alternative)
  const corrected=sectionSchema.parse(review(section,item,{type:'edit',text:'Fifteen.',preview}))
  assert.equal(corrected.text,'Fifteen.')
  assert.deepEqual(corrected.words,words)
  assert.deepEqual(corrected.evidence?.[0].alternative,preview)
  assert.deepEqual(reviewedWords(corrected),preview.words)
  assert(!section.evidence[0].alternative)
  const back=review(corrected,corrected.evidence![0],{type:'undo'})
  assert.equal(back?.text,'Fifty.')
  assert.deepEqual(reviewedWords(back!),words)
})
