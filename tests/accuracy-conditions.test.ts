import test from 'node:test'
import assert from 'node:assert/strict'
import {combine,rate,waveSource} from '../shared/audio.ts'
import {control,controls,treatment,transformations} from './accuracy/conditions.ts'

test('supplementary controls never borrow speech and preserve duration',()=>{
  const length=2
  for(const kind of controls){
    const sample=control(kind,length)
    assert.equal(sample.length,rate*length)
    assert.deepEqual(sample,control(kind,length))
    assert.equal(sample.some(x=>x!==0),kind!=='silence')
  }
})

test('derived treatments are deterministic and never modify the original waveform',async()=>{
  const input=Float32Array.from({length:rate+1},(_,i)=>.3*Math.sin(2*Math.PI*880*i/rate))
  const saved=input.slice()
  for(const key of transformations){
    const a=treatment(input,key)
    assert.deepEqual(a,treatment(input,key))
    assert.deepEqual(input,saved)
    if(Buffer.isBuffer(a)){
      const io=await waveSource(new Blob([Uint8Array.from(a)]))
      assert(io)
      const parts:Float32Array[]=[]
      for await(const part of io.chunks())parts.push(part)
      const signal=combine(parts)
      assert.equal(signal.length,input.length)
      assert(signal.some(v=>Math.abs(v)>.1),'cancelled stereo '+key)
    }else{
      const length=key==='fast'?Math.round(input.length/1.2):
        key==='slow'?Math.round(input.length/.85):key==='post-silence'?input.length+rate*12:input.length
      assert.equal(a.length,length)
      assert(a.every(v=>Number.isFinite(v)&&Math.abs(v)<=1))
      if(key==='post-silence'){
        assert(a.subarray(0,rate*12).every(v=>v===0))
        assert.deepEqual(a.subarray(rate*12),input)
      }
    }
  }
})
