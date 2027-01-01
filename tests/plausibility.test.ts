import test from 'node:test'
import assert from 'node:assert/strict'
import {anomalies,calibrate,features,stability} from './accuracy/plausibility.ts'
import {interior} from './accuracy/interior.ts'
import type { Locale } from '../shared/languages.ts'

function words(sentence:string,shift=0){
  return sentence.split(' ').map((text,i)=>({text,start:shift+i*.5,end:shift+i*.5+.35}))
}
const speech:[Locale,string][]=[
  ['en-GB','We will meet in the afternoon'],
  ['da-DK','Vi kan mødes i morgen'],
  ['sv-SE','Vi kan ses i morgon'],
  ['nn-NO','Vi kan møtast i morgon'],
  ['fi-FI','Se on jo huomenna'],
  ['lt-LT','Jis yra čia ir dabar']
]
test('development calibration requires sufficient independent readings in every language',()=>{
  const examples=speech.flatMap(([l,text])=>
    Array.from({length:12},(_,i)=>features(words(text),l,4+i/100)))
  assert.throws(()=>calibrate(examples.slice(0,-1)),/Insufficient/)
  const fit=calibrate(examples)
  assert.equal(fit.no.n,12)
  assert.equal(anomalies(features(words(speech[1][1]),'da-DK',4.04),fit),0)
  assert(anomalies(features(words('x x x x'),'da-DK',4.04),fit)>=2)
})
test('matching words at different times fail the boundary check, disagreement counts insertions',()=>{
  const source=words('hello again')
  assert.deepEqual(stability(source,words('Hello AGAIN.'),'en-GB'),{distance:0,aligned:true})
  assert.equal(stability(source,words('hello again',1),'en-GB').aligned,false)
  assert.equal(stability(source,words('oh hello again'),'en-GB').distance,1/3)
  assert.equal(stability([],[],'da-DK').aligned,false)
})

test('short insertion locations are interior, silent and independent of transcript wording',()=>{
  const a=new Float32Array(64000)
  assert.equal(interior(a),undefined)
  a.fill(.4,3200,60800)
  assert.equal(interior(a),undefined)
  a.fill(0,30400,33600)
  assert.equal(interior(a),32000)
  a.fill(.3,30400,33600)
  a.fill(0,32160,32640)
  assert.equal(interior(a),undefined)
})
