import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attributed,type Stream } from './accuracy/attributed.ts'

test('cpWER aligns speakers globally, never once per sentence',()=>{
  const reference=[{id:'one',text:'red'},{id:'two',text:'green'},{id:'one',text:'blue'}]
  const hypothesis:Stream[]=[{id:'y',text:'red'},{id:'x',text:'green'},{id:'y',text:'blue'}]
  assert.equal(attributed(reference,hypothesis,'en-GB').errors,0)
  hypothesis[2].id='x'
  assert.equal(attributed(reference,hypothesis,'en-GB').errors,2)
  assert.equal(attributed(reference,hypothesis.slice(0,2),'en-GB').errors,1)
  hypothesis[1].id=null
  hypothesis[2].id='y'
  const scored=attributed(reference,hypothesis,'en-GB')
  assert.equal(scored.cpWER,0)
  assert.equal(scored.unassigned,1)
  assert.equal(scored.strictErrors,2)
})
test('unmatched extra speakers, missing speakers and silence count correctly',()=>{
  const x={id:'x',text:'tre tusind'}
  const y={id:'y',text:'lige nu'}
  assert.equal(attributed([x],[x,y],'da-DK').errors,2)
  assert.equal(attributed([x,y],[x],'da-DK').errors,2)
  assert.equal(attributed([],[x],'da-DK').cpWER,null)
  assert.equal(attributed([],[x],'da-DK').errors,2)
  assert.equal(attributed([x],[],'da-DK').cpWER,100)
})
