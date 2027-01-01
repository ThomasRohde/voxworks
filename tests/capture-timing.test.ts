import test from 'node:test'
import assert from 'node:assert/strict'
import { CaptureTiming } from '../shared/quality/timing.ts'
import {copyFor02,storageVersion} from '../shared/compatibility.ts'
import {createDocument,defaults,sectionSchema} from '../shared/schema.ts'

test('No timing warning for long permission waits, input jitter or a pause',()=>{
  const t=new CaptureTiming()
  for(let i=0;i<240;i++)t.observe(64000+i*40+(i%3)*15,i*640)
  t.pause(true)
  t.observe(210000,240*640)
  t.pause(false)
  for(let i=240;i<480;i++)t.observe(240000+i*40,i*640)
  assert.equal(t.sustainedMs,0)
})
test('A delayed burst of packets which catches up cannot prove missing speech',()=>{
  const t=new CaptureTiming()
  t.observe(0,0)
  for(let i=1;i<=180;i++)t.observe(Math.max(i*40,6100),i*640)
  for(let i=181;i<320;i++)t.observe(i*40+405,i*640)
  assert.equal(t.sustainedMs,0)
})
test('Check timing only after sustained disagreement in either direction',()=>{
  for(const sign of [-1,1]){
    const t=new CaptureTiming()
    t.observe(0,0)
    for(let i=100;i<200;i++)t.observe(i*40+sign*800,i*640)
    assert.equal(t.sustainedMs,0)
    assert.equal(t.observe(8000+sign*800,200*640),800)
    t.pause(true)
    t.pause(false)
    assert.equal(t.observe(84000,201*640),800)
    for(let i=202;i<=320;i++)t.observe(84000+(i-201)*40+620,i*640)
    assert.equal(t.sustainedMs,800)
  }
})
test('Recording clock differences can survive review and are omitted from 0.2 copies',()=>{
  const data=defaults()
  const doc=createDocument('dictate',data.profiles[0])
  doc.sections[0].clockGapMs=945
  data.documents=[doc]
  assert(sectionSchema.safeParse(doc.sections[0]).success)
  assert.equal(storageVersion(data),2)
  const copy=copyFor02(data)
  assert.equal(storageVersion(copy),1)
  assert.equal(copy.documents[0].sections[0].clockGapMs,undefined)
  assert.equal(data.documents[0].sections[0].clockGapMs,945)
})
