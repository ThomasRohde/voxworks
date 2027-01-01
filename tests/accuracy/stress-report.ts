// Compare supplemental conditions in isolation. Never promote a perturbed
// recording to another independent sample or pool a repeated control.
import assert from 'node:assert/strict'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {distribution} from './insights.ts'
import {controls,transformations} from './conditions.ts'
import {assertPairs,percent,sha} from './paired.ts'
import {both} from './summary.ts'
import type {Row} from './measure.ts'
import protocol from './protocol.json' with {type:'json'}

const [baseline,current,split='validation',test='treatment']=process.argv.slice(2)
for(const name of [baseline,current])assert(name&&/^[a-z0-9][a-z0-9-]{0,47}$/.test(name))
assert(baseline!==current)
assert(['development','validation','evaluation'].includes(split))
assert(['controls','switch','treatment','continuous'].includes(test))
const folder='artifacts/paired'
const languages=Object.keys(protocol.languages)
type Region={index:number;locale:string;length:number;right:number;delay:number|null}
type Entry=Row&{decodedPCM:string;regions?:Region[]}
async function load(tag:string){
  const payload=await readFile(join(folder,tag,'conditions',test+'-'+split+'.jsonl'))
  const [head,...lines]=payload.toString().trim().split('\n')
  const h=JSON.parse(head).head
  assert.equal(h.tag,tag)
  assert.equal(h.test,test)
  assert.equal(h.split,split)
  assert.equal(h.method,sha(await readFile('tests/accuracy/conditions.ts')))
  assert(Number.isSafeInteger(h.n)&&h.n>0)
  const rows:Entry[]=lines.map(x=>JSON.parse(x))
  const n=languages.length
  assert.equal(rows.length,{
    treatment:n*h.n*transformations.length,controls:controls.length*(n+1),
    switch:h.n*6,continuous:n*2
  }[test],'Incomplete treatment set')
  assert(rows.every(x=>languages.includes(x.locale)&&x.label===h.label))
  return {h,rows,log:sha(payload)}
}
const [a,b]=await Promise.all([load(baseline),load(current)])
for(const field of ['manifest','method','runner','split','n','test'])assert.equal(a.h[field],b.h[field],field)
if(split==='evaluation')assert(a.h.pin&&b.h.pin)
const keys=(r:Entry)=>r.condition+';'+r.mode+';'+r.locale
const groups=Array.from(new Set(a.rows.map(keys)))
assert.deepEqual(groups,Array.from(new Set(b.rows.map(keys))))
function compareSwitch(rows:Entry[]) {
  // Segment lengths include natural endpoint silence from the source clips.
  // Time assigned to a language and actual decision availability differ.
  return [0,1].map(index=>{
    const segments=rows.flatMap(r=>r.regions?.filter(v=>v.index===index)??[])
    const delays=segments.flatMap(v=>v.delay===null?[]:[v.delay])
    const seconds=segments.reduce((n,r)=>n+r.length,0)
    const right=segments.reduce((n,r)=>n+r.right,0)
    return {index,locale:segments[0]?.locale??null,missing:rows.length-segments.length,
      noMatchingDecoder:segments.length-delays.length,delays:distribution(delays),
      seconds,right,correctPercent:percent(right,seconds)}
  })
}
function falseWords(rows:Entry[]){
  return {probes:rows.length,seconds:rows.reduce((s,r)=>s+r.seconds,0),
    failures:rows.filter(r=>r.status==='failed').length,
    raw:rows.reduce((s,r)=>s+r.raw.normalized.emitted,0),
    final:rows.reduce((s,r)=>s+r.scores.normalized.emitted,0),
    retries:rows.reduce((s,r)=>s+r.audit.tries,0),
    changes:rows.reduce((s,r)=>s+r.revisions.applied,0)}
}
function describe(key:string){
  const select=(rows:Entry[])=>rows.filter(r=>keys(r)===key)
  const left=select(a.rows),right=select(b.rows)
  const {condition,mode,locale}=left[0]
  assertPairs(left,right)
  assert.equal(left.length,test==='treatment'||test==='switch'?a.h.n:1)
  const inputChanges=left.filter((r,i)=>r.decodedPCM!==right[i].decodedPCM).length
  if(inputChanges)assert(test==='treatment'&&mode==='file','Only a stereo downmix may change')
  if(test==='controls'){
    assert(left.every(r=>!r.scores.normalized.words.n))
    return {condition,mode,locale,falseWords:[falseWords(left),falseWords(right)]}
  }
  const scores=both(left,right)
  return {condition,mode,locale,inputChanges,scores,
    switches:test==='switch'?[compareSwitch(left),compareSwitch(right)]:undefined}
}
const results=groups.map(describe)
const dest=join(folder,'reports')
await mkdir(dest,{recursive:true})
const name=[baseline,current,test,split].join('-')
await writeFile(join(dest,name+'.json'),JSON.stringify({
  note:'Derived or generated conditions, report within condition only. Clock estimates are accelerated replay. CIs from few independent clusters have limited precision. Post-silence delay includes the gap. Deterministic chord control does not represent recorded music.',
  baseline:{...a.h,log:a.log},candidate:{...b.h,log:b.log},results
},null,2)+'\n',{flag:'wx'})
console.log(name,results.length,'paired groups')
