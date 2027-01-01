import assert from 'node:assert/strict'
import { test } from 'node:test'
import { joint } from '../shared/speakers/assignment.ts'
import { defaults,OnlineTracker } from '../shared/speakers/tracker.ts'
import type { Evidence } from '../shared/speakers/inference.ts'

const cell=(slot:number,id:string,score:number)=>({obs:{slot},centre:{id},score})

test('one-to-one joint assignment can preserve a second, more constrained voice',()=>{
  const results=joint([cell(1,'a',.91),cell(1,'b',.86),cell(2,'a',.80),cell(2,'b',.39)])
  assert.deepEqual(results.map(r=>r.centre.id),['b','a'])
  assert.deepEqual(joint([cell(1,'x',.7),cell(2,'x',.6)]).map(r=>r.obs.slot),[1])
  assert.deepEqual(joint([]),[])
  assert.throws(()=>joint([1,2,4,8].map(slot=>cell(slot,String(slot),.1))))
  assert.throws(()=>joint([cell(1,'x',NaN)]))
})

test('confirmed simultaneous tracks survive Stop even for similar representations',()=>{
  const t=new OnlineTracker('shared',{...defaults,simultaneous:true,anchors:true,joint:true})
  const masks=Uint8Array.from({length:450},(_,i)=>i<170?1:i>=260?2:3)
  const obs=(slot:number,x:number,y:number)=>({slot,seconds:5.2,clean:2.8,vector:Float32Array.of(x,y)})
  const sample:Evidence={start:0,end:450,cursor:0,masks,observations:[obs(1,1,0),obs(2,.8,.6)]}
  const turns=t.update(sample)
  assert.equal(new Set(turns.map(r=>r.speaker)).size,2)
  assert.deepEqual(t.reconcile(),{})
  t.clear()
  assert.equal(t.size,0)
})
