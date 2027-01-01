import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspect, path,distribution } from './accuracy/insights.ts'
import { coverage, measure } from './accuracy/measure.ts'
import type { Issue } from '../shared/quality/lens.ts'

const focused:Issue={id:'i',section:'s',language:'en-GB',from:'pay 12',words:[],
  flags:['number'],start:.5,end:2,excerpt:'Pay amount',state:'open'}

test('error attribution uses the scorer tie order and preserves deleted words',()=>{
  const trail=path(['never','send','two'],['send','2'])!
  assert.deepEqual(trail.map(x=>x.op),['del','same','sub'])
  assert.deepEqual(trail.map(x=>x.hyp),[0,0,1])
  assert.deepEqual(path([],['one'])![0],{op:'ins',hyp:0,ref:0})
  assert.equal(path(Array<string>(2000).fill('a'),Array<string>(2000).fill('a')),undefined)
  const detail=inspect('never pay 20 kr','pay 12 kr','en-GB',[focused])
  assert(!detail.tooLong)
  assert.equal(detail.byKind.find(v=>v.kind==='number')!.sub,1)
  assert.equal(detail.byKind.find(v=>v.kind==='negation')!.del,1)
  assert.equal(detail.review.withErrors,1)
  assert.equal(detail.review.errorsCaught,2)
  assert.equal(detail.review.words,2)
})
test('unlocatable or overlapping passages cannot inflate review coverage',()=>{
  const detail=inspect('pay 20 kr','pay 12 kr','en-GB',[focused,{...focused,start:.2,end:1},{...focused,from:'absent'}])
  assert(!detail.tooLong)
  assert.equal(detail.review.judged,2)
  assert.equal(detail.review.unlocated,1)
  assert.equal(detail.review.errorsCaught,1)
  assert.equal(detail.review.words,2)
  assert.equal(detail.review.seconds,1.8)
})
test('timed words are distinct from human speech annotations',()=>{
  const words=[{start:1,end:3,text:'sample'}]
  assert.equal(coverage(6,words).missedMarked,null)
  const details=coverage(6,words,[{start:.5,end:2},{start:1,end:4},{start:5,end:6}])
  assert.equal(details.markedSpeech,4.5)
  assert.equal(details.missedMarked,2.5)
  assert.equal(details.noTimedWord,4)
  assert.deepEqual(distribution([5,4,3,2,1,-1]),{n:5,p50:3,p95:5,max:5})
})
test('an inference failure remains a full deletion and a failed trial',()=>{
  const r=measure({locale:'en-GB',source:'example',recording:'id',condition:'plain',
    input:'a',referenceHash:'b',seconds:10},'five days ago','auto','balanced',undefined,true)
  assert.equal(r.status,'failed')
  assert.equal(r.scores.normalized.words.d,3)
  assert.equal(r.coverage.noTimedWord,10)
  assert.equal(r.selection.correctDecoderSeconds,0)
})
