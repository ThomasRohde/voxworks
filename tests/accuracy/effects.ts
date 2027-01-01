// Compare the repeatability of a pinned CPU release and the effect of
// explicit language selection. No audio, reference wording or transcript
// is needed. Analysis uses the verified paired observations only.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {sha,assertPairs,errors,paired,family} from './paired.ts'
import type {Row,Label,Mode} from './measure.ts'
import protocol from './protocol.json' with {type:'json'}

const [old='opening',tag='v',prior='artifacts/paired']=process.argv.slice(2)
for(const name of [old,tag])assert(/^[a-z0-9][a-z0-9-]{0,40}$/.test(name))
const root='artifacts/paired'
const lock=sha(await readFile('.scratch/paired/manifest.json'))
const plan=sha(await readFile('tests/accuracy/protocol.json'))
const languages=Object.keys(protocol.languages)
type Run={cpu:object;name:string;version:string;pin:string;source:string;protocol:string;preference:string;
  queue:boolean;cache:boolean;cap:number;manifest:string;harness:string}
type Bundle={languages:string[];runs:Run[];decision:{primary:boolean};files:Record<string,string>[]}
async function load(label:string,source=root){
  const filename=label+'020-vs-'+label+'030-evaluation.json'
  const bytes=await readFile(join(source,'reports',filename))
  const report:Bundle=JSON.parse(bytes.toString())
  assert(report.decision.primary)
  assert.deepEqual(report.languages,languages)
  assert.deepEqual(report.runs.map(r=>r.version),['0.2.0','0.3.0'])
  const data:Row[][]=[[],[]]
  for(const [i,run] of report.runs.entries()){
    assert.equal(run.name,label+(i?'030':'020'))
    assert.equal(run.manifest,lock)
    assert.equal(run.protocol,plan)
    assert.equal(run.preference,'en-US')
    assert(!run.cap&&!run.cache&&!run.queue&&run.pin)
    for(const name of languages){
      const lines=await readFile(join(source,run.name,'evaluation',name+'.jsonl'))
      assert.equal(sha(lines),report.files[i][name])
      const [head,...obs]=lines.toString().trimEnd().split('\n')
      assert.deepEqual(JSON.parse(head).head.meta,run)
      for(const row of obs)data[i].push(JSON.parse(row))
    }
  }
  return {rows:(i:number,label:Label,mode:Mode='auto')=>data[i].filter(r=>r.label===label&&r.mode===mode),
    filename,sha:sha(bytes),pins:report.runs}
}
const a=await load(old,prior),b=await load(tag)
for(const key of ['pin','cpu','source'] as const)assert.deepEqual(a.pins[0][key],b.pins[0][key])
const initial=a.rows(0,'baseline'),repeat=b.rows(0,'baseline'),live=b.rows(1,'live'),balanced=b.rows(1,'balanced')
const freeze=a.rows(1,'balanced')
for(const arm of [repeat,live,balanced,freeze])assertPairs(initial,arm)
const wrong=(r:Row)=>r.detected==null||family(r.detected)!==family(r.locale)
const e=(r:Row)=>errors(r.scores.normalized.words)
function stat(x:Row[],y:Row[]){
  assertPairs(x,y)
  const r=paired(x,y).normalized.words
  return {n:x.length,words:r.before.n,errors:[r.before.errors,r.after.errors],macro:[r.before.macro,r.after.macro],
    pooled:[r.before.pooled,r.after.pooled],points:r.macro,win:r.improved,loss:r.worse,tie:r.tied,
    changedCount:x.filter((t,i)=>e(t)!==e(y[i])).length,
    changedOpening:x.filter((t,i)=>t.detected!==y[i].detected).length,
    sumAbsoluteEditDelta:x.reduce((n,t,i)=>n+Math.abs(e(t)-e(y[i])),0)}
}
function choice(auto:Row[],locked:Row[]){
  // Different modes with identical recordings. Verify all identities
  // separately. Do not mix the results into any same-mode comparison.
  assert.equal(locked.length,auto.length)
  for(const [i,x] of locked.entries()){
    assert.equal(x.mode,'manual')
    assert.equal(auto[i].mode,'auto')
    for(const k of ['input','referenceHash','locale','recording','seconds','source','speaker','condition'] as const)
      assert.equal(x[k],auto[i][k])
    assert.equal(x.scores.normalized.words.n,auto[i].scores.normalized.words.n)
  }
  function part(missed?:boolean){
    let n=0,words=0,first=0,second=0,better=0,worse=0
    for(const [i,r] of auto.entries()){
      if(missed!==undefined&&wrong(r)!==missed)continue
      n++
      words+=r.scores.normalized.words.n
      first+=e(r)
      second+=e(locked[i])
      if(e(r)>e(locked[i]))better++
      else if(e(r)<e(locked[i]))worse++
    }
    return {n,words,errors:[first,second],wer:words?[first,second].map(c=>100*c/words):null,
      difference:first-second,better,worse,tie:n-better-worse}
  }
  return {all:part(),wrongOrMissing:part(true),correct:part(false)}
}
const baselineManual=b.rows(0,'baseline','manual'),acceptedManual=b.rows(1,'balanced','manual')
const rows=[...languages,'all'].map(locale=>{
  const pick=(data:Row[])=>locale==='all'?data:data.filter(x=>x.locale===locale)
  const a=pick(initial),b=pick(repeat),l=pick(live),f=pick(freeze),c=pick(balanced)
  return {locale,control:stat(a,b),live:stat(b,l),feature:stat(l,c),initial:stat(f,c),
    baselineChoice:choice(b,pick(baselineManual)),candidateChoice:choice(c,pick(acceptedManual))}
})
const info={
  files:[a,b].map(({filename,sha,pins})=>({filename,sha,pins})),
  note:[
    'Control repeats the identical 0.2.0 automatic live release. Input order within each language is identical. Intervening manual and file tests and host scheduling can affect runtime.',
    'Live contrasts 0.2.0 with 0.3.0 Live. Feature contrasts 0.3.0 Live with Balanced. Initial compares the named earlier build with the current candidate. All use automatic language choice.',
    'Counts refer to word edit distances, not transcript identity. Equal distances may hide different words.',
    'Choice compares automatic live with a correct manual language lock. A positive difference means fewer errors with the lock. The opening partition is descriptive. These rows are excluded from the primary comparison.',
    'The application source, package integrity and input checks must match for both repeat runs. Changes to the harness are disclosed through its digests. The same scoring protocol is required.'
  ],rows,
}
await writeFile(join(root,'reports',tag+'-effects.json'),JSON.stringify(info,null,2)+'\n',{flag:'wx'})
console.table(rows.map(({locale,control,live,feature,baselineChoice,candidateChoice})=>({
  locale,repeated:control.changedCount,points:control.points?.points?.toFixed(3),
  live:live.points?.points?.toFixed(3),feature:feature.points?.points?.toFixed(3),
  baselineSavedByLock:baselineChoice.all.difference,candidateSavedByLock:candidateChoice.all.difference,
  openingErrors:candidateChoice.wrongOrMissing.n,
})))
