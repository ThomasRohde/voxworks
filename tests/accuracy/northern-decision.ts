// Keep the small screen and the independent confirmation separate.
// Inputs are the two count-only comparisons and their raw observations.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {readFile,writeFile} from 'node:fs/promises'
import {family,sha} from './paired.ts'
import type {Row} from './measure.ts'

const path='artifacts/paired'
const plan=await readFile('tests/accuracy/northern-confirm.json')
const spec=JSON.parse(plan.toString())
for(const [file,hash] of Object.entries(spec.inputs)){
  assert(/^(?:tests\/accuracy|shared\/quality|\.scratch\/paired)\/[a-z0-9/-]+\.(?:json|py|ts)$/u.test(file))
  assert.equal(sha(await readFile(file)),hash)
}
const alternative=await readFile('tests/accuracy/northern-strict.json')
const strictPlan=JSON.parse(alternative.toString())
for(const [file,hash] of Object.entries(strictPlan.pins)){
  assert(/^(?:tests\/accuracy\/northern-confirm\.json|artifacts\/paired\/(?:confirm|strict)\/shared\/quality\/selection\.ts|\.scratch\/paired\/northfresh\.json)$/u.test(file))
  assert.equal(sha(await readFile(file)),hash)
}
const source:string[]=[]
let machine:object|undefined
async function summary(tag:string,folder:string,n:number){
  const secondary=tag==='strict'
  const base=(secondary?'fixed':tag)+'020-vs-'+tag+'030-'+folder
  const report=await readFile(join(path,'reports',base+'.json'))
  const r=JSON.parse(report.toString())
  const split=folder==='validation'?'validation':'confirm'
  const lock=split==='validation'?'manifest':'northfresh'
  const digest=sha(await readFile('.scratch/paired/'+lock+'.json'))
  assert.equal(r.split,split)
  assert(!r.decision.primary)
  assert.equal(r.runs.length,2)
  assert.equal(r.comparisons.length,1)
  const c=r.comparisons[0]
  assert.equal(c.mode,'auto')
  assert.equal(c.label,'balanced')
  const rows=[]
  for(const locale of ['sv-SE','nb-NO']){
    const item=c.locales.find((v:{locale:string})=>v.locale===locale)
    const words=item.final.normalized.words
    assert.equal(item.final.n,n)
    const observed:Row[][]=[]
    for(const [i,run] of r.runs.entries()){
      assert.equal(run.version,i?'0.3.0':'0.2.0')
      assert.equal(run.manifest,digest)
      assert(!run.queue&&!run.cache&&!run.cap)
      assert.equal(run.protocol,spec.inputs['tests/accuracy/protocol.json'])
      assert.deepEqual(run.cpu,machine??=run.cpu)
      const slot=secondary&&i===1?2:i
      assert.equal(run.source,source[slot]??=run.source)
      if(secondary&&i===1)assert.notEqual(source[slot],source[1])
      const bytes=await readFile(join(path,run.name,folder,locale+'.jsonl'))
      assert.equal(sha(bytes),r.files[i][locale])
      const [headline,...records]=bytes.toString().trimEnd().split('\n')
      assert.deepEqual(JSON.parse(headline).head.meta,run)
      assert.equal(records.length,n)
      observed.push(records.map(s=>JSON.parse(s)))
    }
    const before=observed[0], after=observed[1]
    const wrong=(v:Row)=>!v.selection.atStart||family(v.selection.atStart)!==family(v.locale)
    let corrected=0,harm=0,failure=0
    for(const [i,x] of before.entries()){
      const y=after[i]
      assert.equal(x.input,y.input)
      assert.equal(x.referenceHash,y.referenceHash)
      if(wrong(x)&&!wrong(y))corrected++
      if(!wrong(x)&&wrong(y))harm++
      if(x.status==='failed'||y.status==='failed')failure++
    }
    const w=words.macro
    const errors=[words.before.errors,words.after.errors]
    const rel=w.relativeReduction
    const points=w.points
    const ci=w.ci95
    const wrongStarts=[before.filter(wrong).length,after.filter(wrong).length]
    assert.equal(wrongStarts[0]-wrongStarts[1],corrected-harm)
    rows.push({locale,n,words:words.before.n,errors,before:words.before.macro,after:words.after.macro,
      points,rel,ci,corrected,harm,wrongStarts,failure,net:corrected-harm})
  }
  const [sv,no]=rows
  const gates={
    fewerWrongSwedish:sv.net>=2,
    norwegian:harmFree(no)&&no.points<=0.5,
    swedishWer:split==='validation'?sv.points<=0.5:sv.points<=-2&&sv.ci?.[1]<0,
    complete:rows.every(r=>!r.failure),
    secondarySafety:!secondary||rows.every(r=>!r.harm)
  }
  return {file:base+'.json',report:sha(report),manifest:digest,rows,gates,passed:Object.values(gates).every(Boolean)}
}
function harmFree(v:{net:number;harm:number; n:number}) {
  return v.n===24?v.harm===0:v.net>=0
}
const screen=await summary('north','validation',24)
const confirm=await summary('fixed','northfresh-confirm',160)
const strict=await summary('strict','northfresh-confirm',160)
const rule=confirm.passed?'fixed':strict.passed?'strict':'off'
const data={plan:sha(plan),secondary:sha(alternative),checks:spec.decision,secondaryChecks:strictPlan.test,
  sources:source,machine,screen,confirm,strict,rule,eligibleForMainStudy:rule!=='off',release:false}
await writeFile(join(path,'reports','northern-decision.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx'})
console.log('Screen passed',screen.passed,'independent confirmation passed',confirm.passed,'secondary',strict.passed,'rule',rule)
console.table([...screen.rows,...confirm.rows,...strict.rows].map(({locale,n,words,before,after,points,corrected,harm,failure})=>
  ({locale,n,words,before,after,points,corrected,harm,failure})))
