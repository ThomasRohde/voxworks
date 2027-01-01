import test from 'node:test'
import assert from 'node:assert/strict'
import type {Locale} from '../shared/languages.ts'
import {estimate,policies,initial,type Probe} from './accuracy/probe-rules.ts'
function sample(at:number,language:Locale,probability:number):Probe {
  const full={language,probability}
  return {at,full,tail:full,terminal:false}
}
test('pilot policies have no label or transcript access',()=>{
  const examples=[sample(2.4,'en-US',.73),sample(4,'da-DK',.6),sample(5.6,'da-DK',.94),sample(7.2,'da-DK',.96)]
  assert.deepEqual(estimate(examples,'initial'),{language:'en-US',at:2.4})
  assert.deepEqual(estimate(examples,'repeat'),{language:'da-DK',at:7.2})
  assert.equal(estimate(examples,'mixed')?.at,5.6)
  assert.equal(estimate(examples.slice(0,3),'repeat')?.language,'en-US')
  for(const policy of policies)assert.equal(estimate([],policy),null)
})
test('a late guess cannot change earlier recognition metrics',()=>{
  const trace=[
    sample(2.4,'en-US',.22),sample(4,'da-DK',.64),sample(5.6,'en-US',.81),
    sample(12,'da-DK',1)]
  assert.equal(initial(trace),2)
  for(const policy of policies)assert.equal(estimate(trace,policy)?.language,'en-US')
  assert.equal(initial([{...sample(1,'lt-LT',.4),terminal:true}]),0)
})
