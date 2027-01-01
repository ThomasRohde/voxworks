import test from 'node:test'
import assert from 'node:assert/strict'
import { compare, tokens, edits, errors, paired, sha, type Observation } from './accuracy/paired.ts'

test('normalization preserves diacritics, negation, numerals and decimal separators',()=>{
  const examples = [
    ['da-DK','Øresund, åben, 7,5 %!','øresund åben 7,5 %'],
    ['nb-NO','GÅ ikke.','gå ikke'],
    ['nn-NO','Eg veit ikkje','eg veit ikkje!'],
    ['sv-SE','LÅN – ej godkänt','lån ej godkänt'],
    ['fi-FI','Älä maksa.','älä maksa'],
    ['lt-LT','Šįryt Žinau.','šįryt žinau'],
    ['en-GB','We CAN’T.','we can\'t'],
    ['en-US','Or, €−13.25?','or €-13.25']
  ]
  for (const [locale,a,b] of examples) {
    const s = compare(a,b,locale)
    assert.equal(errors(s.normalized.words),0)
    assert(errors(s.strict.words)>0)
  }
  assert.notDeepEqual(tokens('før','da-DK'),tokens('for','da-DK'))
  assert.notDeepEqual(tokens('7,5','da-DK'),tokens('75','da-DK'))
  assert.notDeepEqual(tokens('−12','da-DK'),tokens('12','da-DK'))
})

test('insertion, substitution and dropout counts agree with the token lengths',()=>{
  assert.deepEqual(edits(['one','two'],[]),{n:2,s:0,d:2,i:0})
  assert.deepEqual(edits([],['noise']),{n:0,s:0,d:0,i:1})
  assert.deepEqual(edits(['no','more'],['no','less','today']),{n:2,s:1,d:0,i:1})
  const words=['a','b','c']
  const all=[[],...words.map(x=>[x]),...words.flatMap(x=>words.map(y=>[x,y]))] as string[][]
  function d(a:string[],b:string[]):number {
    if(!a.length||!b.length)return a.length+b.length
    return Math.min(Number(a[0]!==b[0])+d(a.slice(1),b.slice(1)),1+d(a.slice(1),b),1+d(a,b.slice(1)))
  }
  for(const a of all)for(const b of all)assert.equal(errors(edits(a,b)),d(a,b))
})
function observation(n:number,a:string,b:string,locale='en-GB'):Observation{
  return {source:'test',locale,condition:'dry',mode:'live',recording:String(n),
  speaker:'s'+(n%2),input:sha(String(n)),referenceHash:sha(a),seconds:10,status:b?'ok':'empty',scores:compare(a,b,locale)}
}
test('paired analysis rejects changed inputs and duplicated recordings',()=>{
  const a=observation(1,'okay','okay')
  const b=observation(2,'okay','okay')
  assert.throws(()=>paired([a],[b]))
  assert.throws(()=>paired([a,a],[a,a]))
  assert.throws(()=>paired([a],[{...a,referenceHash:'different'}]))
  assert.throws(()=>paired([a],[{...a,status:'failed'}]))
  assert.throws(()=>paired([a],[]))
})
test('paired analysis resamples speakers and distinguishes equal language and equal word weighting',()=>{
  const a=[observation(0,'first word','first'),observation(1,'any order','order'),observation(2,'god jul i år','','da-DK'),observation(3,'den står på bordet','','da-DK')]
  const b=[observation(0,'first word','first word'),a[1],a[2],observation(3,'den står på bordet','den står på bordet','da-DK')]
  const report=paired(a,b,100)
  assert.deepEqual(report,paired(a,b,100))
  assert.equal(report.strata[0].unit,'speaker')
  const v=report.normalized.words
  assert.equal(v.before.macro,75)
  assert.equal(v.after.macro,37.5)
  assert.equal(v.before.pooled,1000/12)
  assert.equal(v.improved,2)
  assert.equal(v.tied,2)
  assert.equal(v.macro?.relativeReduction,50)
  assert.equal(report.arm[0].empty,2)
  const p=paired(a,a,100).normalized.words
  assert.deepEqual(p.pooled?.ci95,[0,0])
  assert.equal(p.worse,0)
})
