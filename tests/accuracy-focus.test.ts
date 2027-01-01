import assert from 'node:assert/strict'
import { test } from 'node:test'
import { details, fits, passageSeconds } from '../shared/quality/focus.ts'
import { inspect } from './accuracy/insights.ts'
import type { Issue } from '../shared/quality/lens.ts'

test('review focuses expose actual reasons and never infer acoustic certainty from a name',()=>{
  assert.equal(fits({flags:['identity']},'meaning'),false)
  assert.equal(fits({flags:['identity']},'sound'),false)
  assert(fits({flags:['identity']},'all'))
  assert(fits({flags:['currency']},'meaning'))
  assert(fits({flags:['date','speaker']},'sound'))
  assert(fits({flags:['negation','identity']},'negation'))
  assert(fits({flags:['language']},'sound'))
  assert(fits({flags:['omission']},'sound'))
  assert(fits({flags:['disagreement']},'sound'))
})
test('overlapping review spans count distinct recorded time independently for each section',()=>{
  assert.equal(passageSeconds([
    {section:'x',start:3,end:6},{section:'x',start:2,end:4},
    {section:'y',start:1,end:5},{section:'y',start:1,end:4},
    {section:'z',start:4,end:2},{section:'q',start:2,end:NaN}
  ]),8)
})
test('decorating a financial detail preserves the complete source string',()=>{
  for(const [language,input,check] of [
    ['da-DK','Vi betaler ikke 1.200,50 kr. til Åse.','ikke'],
    ['en-GB','We won’t pay −2.50% to ServiceNow.\n  The  reason…','won’t'],
    ['sv-SE','Det gäller inte 24 maj.','inte'],
    ['fi-FI','Ei nyt. 29.5.2026','29.5.2026'],
    ['lt-LT','Jis sumokėjo 22,40 €.','22,40'],
    ['nb-NO','Vi vil ikke øke beløpet.','ikke'],
    ['nn-NO','Dette gjeld ikkje no.','ikkje'],
    ['da-DK','\tVed Aarhus – a\u030a, 2027\u00a0kr.\n\n','2027']
  ] as const){
    const render=details(input,language)
    assert.equal(render.map(x=>x.text).join(''),input)
    assert(render.some(part=>part.mark&&part.text===check),language+' '+check)
  }
  assert.equal(details('Noah went first.','en-US').some(x=>x.mark),false)
})
test('several reasons do not inflate the number of words, edits or seconds covered',()=>{
  const base:Issue={id:'a',section:'x',language:'en-GB',from:'pay 12',words:[],
    flags:['number','commitment','disagreement'],start:5,end:7,excerpt:'Pay amount',state:'open'}
  const result=inspect('never pay 20 kr','pay 12 kr','en-GB',[base,
    {...base,id:'b',flags:['number','currency','speaker'],start:6,end:8},
    {...base,id:'c',flags:['identity'],from:'kr',start:8,end:9}])
  assert(!result.tooLong)
  assert.equal(result.review.words,3)
  for(const focus of result.focus){
    assert.equal(focus.words,2)
    assert.equal(focus.passages,2)
    assert.equal(focus.withErrors,2)
    assert.equal(focus.errorsCaught,2)
    assert.equal(focus.seconds,3)
  }
})
