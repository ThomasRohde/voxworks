// Check the independent replication and recompute the primary estimates.
// Never read the transcripts or sound. Run in the isolated 0.3 workspace.
import assert from 'node:assert/strict'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {clusterPrompts} from './multilingual.ts'
import {errors} from './paired.ts'
import {both} from './summary.ts'
import {sha} from './paired.ts'
import {sourceDigest} from './provenance.ts'

const [directory,main='v',extra='fresh']=process.argv.slice(2)
assert(directory&&main!==extra&&[main,extra].every(t=>/^[a-z0-9-]{1,38}$/.test(t)))
const roots=[resolve(directory),resolve('.')]
const dir='artifacts/paired',out=join(dir,'reports')
const ruleBytes=await readFile('tests/accuracy/confirmation.json')
const rule=JSON.parse(ruleBytes)
const fixed=await readFile('tests/accuracy/protocol.json')
const lock=await readFile('.scratch/paired/manifest.json')
assert.equal(sha(fixed),rule.protocol)
assert.equal(sha(lock),rule.manifest)
const protocol=JSON.parse(fixed),manifest=JSON.parse(lock)
const languages=Object.keys(protocol.languages)
assert.equal(languages.length,6)
assert.equal(manifest.protocol,rule.protocol)
const currentHarness=await sourceDigest('.',['tests/accuracy'])
const current=await Promise.all(roots.map(r=>sourceDigest(r,['package.json','shared','src/speech'])))
const pins=await Promise.all(roots.map(async(root,i)=>{
  const version=rule.versions[i]
  const release=join(root,'artifacts','release-'+version)
  const packs=JSON.parse(await readFile(join(release,'packages.json')))
  const app=packs.find(v=>v.name==='voxworks')
  assert.equal(app.version,version)
  return app.integrity
}))

function unique(clips,k){
  const values=clips.map(r=>r[k])
  assert(values.every(x=>typeof x==='string'&&x))
  return new Set(values)
}
const other=[],holdout=[]
for(const group of manifest.groups){
  const list=group.group===rule.independent?holdout:other
  list.push(...group.records)
}
const coverage={}
for(const k of ['id','input','pcm','referenceHash']){
  const used=unique(other,k),fresh=unique(holdout,k)
  assert(!Array.from(fresh).some(v=>used.has(v)),'Overlap on '+k)
  if(k!=='id')assert.equal(fresh.size,holdout.length,'Repeated recording or reference in independent sample')
  coverage[k]={other:used.size,fresh:fresh.size,overlap:0}
}
assert.equal(holdout.length,languages.length*protocol.splits.reserve.min)
const round=value=>JSON.parse(JSON.stringify(value,(_k,v)=>typeof v==='number'&&!Number.isInteger(v)?Number(v.toFixed(7)):v))
let machine
async function audit(tag,split){
  const filename=tag+'020-vs-'+tag+'030-'+split+'.json'
  const raw=await readFile(join(out,filename))
  const report=JSON.parse(raw)
  assert.equal(report.split,split)
  assert.equal(report.corpus,'fleurs')
  assert.equal(report.decision.primary,split===rule.main)
  assert.deepEqual(report.protocol,protocol)
  assert.deepEqual(report.languages,languages)
  assert.equal(report.runs.length,2)
  const trial=report.comparisons.filter(x=>x.mode===rule.primaryMode&&x.label===rule.labels[1])
  assert.equal(trial.length,1)
  const comparison=trial[0],all=[[],[]],rows=[],blocks=[]
  const describe=(locale,expected,a,b)=>{
    const actual=round(both(a,b))
    assert.deepEqual(actual,expected,'Recomputed observations disagree for '+locale)
    const {final,arms}=actual
    const w=final.normalized.words
    assert(w.macro&&w.macro.ci95)
    assert(arms.every(r=>r.timing&&r.reuse.frames+r.reuse.probes===0))
    return {locale,clips:final.n,hours:final.hours,referenceWords:w.before.n,
      errors:[w.before.errors,w.after.errors],wer:[w.before.macro,w.after.macro],
      points:w.macro.points,interval:w.macro.ci95,relativeReduction:w.macro.relativeReduction,
      relativeInterval:w.macro.relativeCI95,pooled:[w.before.pooled,w.after.pooled],
      better:w.improved,worse:w.worse,tied:w.tied,
      failures:final.arm.map(x=>x.failed),empty:final.arm.map(x=>x.empty),
      language:arms.map(a=>a.selection),cost:arms.map(a=>({
        rtf:a.timing.rtf,cpu:a.timing.cpuSeconds,wall:a.timing.seconds,
        first:a.timing.simulatedFirst,stable:a.timing.simulatedWordDelay,
        finish:a.timing.simulatedEnd,maxRss:a.timing.maxObservedPostTrialRss
      })),protectedRevisions:arms[1].audit.protectedRevisions}
  }
  for(const locale of languages){
    const group=manifest.groups.filter(g=>g.group===split&&g.locale===locale)
    assert.equal(group.length,1)
    const [{n,hash,records}]=group
    const pair=[]
    for(const [i,arm] of report.runs.entries()){
      assert.equal(arm.name,tag+(i?'030':'020'))
      assert.equal(arm.version,rule.versions[i])
      assert.equal(arm.protocol,rule.protocol)
      assert.equal(arm.manifest,rule.manifest)
      assert.equal(arm.harness,currentHarness)
      assert.equal(arm.source,current[i])
      assert.equal(arm.pin,pins[i])
      assert(!arm.cap&&!arm.queue&&!arm.cache&&arm.preference==='en-US'&&arm.cpu.threads===1)
      assert.deepEqual(arm.cpu,machine??=arm.cpu)
      const bytes=await readFile(join(dir,arm.name,split,locale+'.jsonl'))
      assert.equal(sha(bytes),report.files[i][locale])
      const [first,...rr]=bytes.toString().trimEnd().split('\n')
      const head=JSON.parse(first).head
      assert.equal(head.n,n)
      assert.equal(head.group,hash)
      assert.deepEqual(head.meta,arm)
      assert.equal(rr.length,n*arm.modes.length*arm.presets.length)
      const list=rr.map(line=>JSON.parse(line)).filter(r=>r.mode===rule.primaryMode&&r.label===rule.labels[i])
      assert.equal(list.length,n)
      for(const [i,row] of list.entries()){
        const clip=records[i]
        assert.equal(row.locale,locale)
        assert.equal(row.input,clip.pcm)
        assert.equal(row.recording,clip.input)
        assert.equal(row.referenceHash,clip.referenceHash)
        assert.equal(row.seconds,clip.frames/16000)
        assert.equal(row.scores.normalized.words.n,clip.words)
      }
      pair.push(list)
      all[i].push(...list)
    }
    for(const [k,r] of records.entries())blocks.push({
      locale,id:r.id,words:r.words,before:errors(pair[0][k].scores.normalized.words),
      after:errors(pair[1][k].scores.normalized.words)
    })
    const view=comparison.locales.find(l=>l.locale===locale)
    assert(view)
    const {locale:key,...expected}=view
    rows.push(describe(key,expected,...pair))
  }
  const combined=describe('all',comparison.total,...all)
  const sensitivity=round(clusterPrompts(blocks,protocol.bootstrap,protocol.seed))
  assert(Math.abs(sensitivity.point.points-combined.points)<1e-6)
  assert(Math.abs(sensitivity.point.relativeReduction-combined.relativeReduction)<1e-6)
  const tolerance=protocol.targets.maximumRegressionPoints
  const goal=protocol.targets.relativeReductionPercent
  return {filename,sha256:sha(raw),split,rows,combined,sensitivity,
    observed:{target:goal,achieved:combined.relativeReduction>=goal,
      directionSupported:combined.interval[1]<0,tolerance,
      regressions:rows.filter(r=>r.points>0).map(r=>r.locale),
      material:rows.filter(r=>r.points>tolerance).map(r=>r.locale),
      short:rows.filter(r=>r.clips<100||r.referenceWords<2000).map(r=>r.locale),
      failures:combined.failures,protectedRevisions:combined.protectedRevisions}}
}
const evaluation=await audit(main,rule.main)
const reserve=await audit(extra,rule.independent)
const result={rule,ruleSha256:sha(ruleBytes),pins,machine,current,currentHarness,
  coverage,evaluation,reserve,releaseAuthorized:false}
const path=join(out,main+'-'+extra+'-replication.json')
await mkdir(out,{recursive:true})
const content=JSON.stringify(result,null,2)+'\n'
try {await writeFile(path,content,{flag:'wx'})}
catch(error){
  if(error.code!=='EEXIST')throw error
  assert.equal(sha(await readFile(path)),sha(content),'Prior evidence changed. Keep reports separate.')
}
for(const v of [evaluation,reserve]){
  console.log(v.split,v.observed)
  console.table([...v.rows,v.combined].map(({locale,clips,referenceWords,wer,points,relativeReduction,worse})=>
    ({locale,clips,referenceWords,before:wer[0],after:wer[1],points,relativeReduction,worse})))
}
console.log(path,sha(content))
