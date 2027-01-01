// e.g. node --import tsx tests/accuracy/comparison.ts frozen rc evaluation
import assert from 'node:assert/strict'
import { readFile,mkdir,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sha } from './paired.ts'
import { both } from './summary.ts'
import type { Row,Mode,Label } from './measure.ts'
import protocol from './protocol.json' with {type:'json'}
import {collection,dataset,lockName,runFolder} from './corpora.ts'
const [from,to,split='development',subset,set='fleurs']=process.argv.slice(2)
const corpus=dataset(set)
const spec=collection[corpus]
for(const name of [from,to])assert(name&&/^[a-z0-9][a-z0-9-]{0,47}$/.test(name))
assert(spec.stages.includes(split))
const languages=subset&&subset!=='all'?subset.split(','):spec.locales
assert(new Set(languages).size===languages.length)
for(const l of languages)assert(spec.locales.includes(l))
const base=join('artifacts','paired')
const bytes=await readFile(join('.scratch/paired',lockName(corpus)))
const data=JSON.parse(bytes.toString())
assert.equal(data.protocol,sha(await readFile('tests/accuracy/protocol.json')))
interface Meta{
  name:string;split:string;corpus:string;protocol:string;manifest:string;pin:string|null;source:string;harness:string;
  version:string;preference:string;modes:Mode[];presets:Label[];cache:boolean;queue:boolean;cap:number;
  cpu:Record<string,string|number>
}
async function load(tag:string){
  const rows:Row[]=[]
  const hashes:Record<string,string>={}
  let meta:Meta|undefined
  for(const lang of languages){
    const file=await readFile(join(base,tag,runFolder(corpus,split),lang+'.jsonl'),'utf8')
    assert(file.endsWith('\n'))
    hashes[lang]=sha(file)
    const [head,...lines]=file.trimEnd().split('\n')
    const {head:info}=JSON.parse(head)
    const m:Meta=info.meta
    if(!meta)meta=m
    else assert.deepEqual(m,meta)
    assert.equal(info.locale,lang)
    assert.equal(m.name,tag)
    assert.equal(m.split,split)
    assert.equal(m.corpus,corpus)
    assert.equal(data.citation.id,spec.id)
    assert.equal(m.protocol,data.protocol)
    assert.equal(m.manifest,sha(bytes))
    const group=data.groups.find((g:{group:string;locale:string})=>g.group===split&&g.locale===lang)
    assert(group&&group.hash===info.group)
    assert.equal(info.n,m.cap?Math.min(m.cap,group.n):group.n)
    assert.equal(lines.length,info.n*m.modes.length*m.presets.length)
    let ix=0
    for(let i=0;i<info.n;i++){
      const clip=group.records[i]
      for(const mode of m.modes)for(const label of m.presets){
        const row:Row=JSON.parse(lines[ix++])
        assert.equal(row.condition,split)
        assert.equal(row.locale,lang)
        assert.equal(row.label,label)
        assert.equal(row.mode,mode)
        assert.equal(row.input,clip.pcm)
        assert.equal(row.referenceHash,clip.referenceHash)
        assert.equal(row.seconds,clip.frames/16000)
        assert.equal(row.scores.normalized.words.n,clip.words)
        assert.equal(row.recording,clip.input)
        assert.equal(row.speaker,clip.speaker)
        assert.equal(row.source,spec.id)
        rows.push(row)
      }
    }
  }
  assert(meta)
  return {meta,hashes,rows}
}
const left=await load(from),right=await load(to)
for(const k of ['cpu','protocol','preference','manifest','cap','queue','harness'] as const){
  assert.deepEqual(left.meta[k],right.meta[k],'Different '+k)
}
assert.equal(left.meta.version,'0.2.0')
assert.equal(right.meta.version,'0.3.0')
assert.deepEqual(left.meta.presets,['baseline'])
const combined=left.meta.cache||right.meta.cache
const comparisons=[]
for(const mode of left.meta.modes){
  if(!right.meta.modes.includes(mode))continue
  for(const label of right.meta.presets){
    const a=left.rows.filter(r=>r.mode===mode),b=right.rows.filter(r=>r.mode===mode&&r.label===label)
    const total=both(a,b,combined)
    const locales=languages.map(locale=>({locale,...both(a.filter(r=>r.locale===locale),b.filter(r=>r.locale===locale),combined)}))
    console.table([...locales,{locale:'all',...total}].map(({locale,final:f,arms})=>({
      mode,label,locale,n:f.n,words:f.normalized.words.before.n,
      before:f.normalized.words.before.macro?.toFixed(3),
      after:f.normalized.words.after.macro?.toFixed(3),
      points:f.normalized.words.macro?.points.toFixed(3),
      ci95:f.normalized.words.macro?.ci95?.map(n=>n.toFixed(2)).join(' to '),
      retries:arms[1].audit.trialsWithRetries,applied:arms[1].audit.applied
    })))
    comparisons.push({mode,label,total,locales})
  }
}
assert(comparisons.length)
const comparison=comparisons.find(v=>v.mode==='auto'&&v.label==='balanced')
const primary=corpus==='fleurs'&&split==='evaluation'&&comparison&&!left.meta.cap&&!combined&&
  languages.length===Object.keys(protocol.languages).length&&left.meta.preference==='en-US'&&
  !!left.meta.pin&&!!right.meta.pin&&!left.meta.queue
const goal=protocol.targets
function decision(){
  if(!primary||!comparison)return {primary:false}
  const {total,locales}=comparison
  const difference=total.final.normalized.words.macro
  assert(difference)
  const regressions=locales.filter(r=>(r.final.normalized.words.macro?.points??Infinity)>goal.maximumRegressionPoints)
  const thin=locales.filter(r=>r.final.n<100||r.final.normalized.words.before.n<2000)
  return {
    primary:true,target:goal.relativeReductionPercent,
    targetMet:(difference.relativeReduction??-Infinity)>=goal.relativeReductionPercent,
    observedReduction:difference.relativeReduction,improved:difference.points<0,
    ciExcludesZeroInFavor:!!difference.ci95&&difference.ci95[1]<0,
    regressionTolerance:goal.maximumRegressionPoints,regressions:regressions.map(r=>r.locale),
    coverageGaps:thin.map(r=>r.locale),failed:total.final.arm.map(v=>v.failed),
    protectedRevisions:total.arms[1].audit.protectedRevisions
  }
}
const report={
  protocol,corpus,source:data.citation,split,languages,files:[left.hashes,right.hashes],runs:[left.meta,right.meta],decision:decision(),
  methods:[
    'Sequential single-thread CPU using the pinned WASM and actual live turn and job code. Cold browser load, source capture and concurrent speaker measurements are separate.',
    'Reference is withheld until recognition. Final is the automatic unedited reading. Unassisted uses raw words before optional automatic text revisions, including the selected language. Compare Live for the cost of language recovery itself.',
    'Points are after minus before. Relative reduction is positive for improvements. CIs are paired and stratified by language. No FLEURS speaker IDs. Speaker dependence and repeated prompts across languages may narrow intervals.',
    'Timing for in-process offline decoding includes the per-trial asset fetch shim, checksum work, packet handling and any model loads. A warm decoder may be reused across utterances. No timing is reported for reused event traces.',
    'Stable audio times are clip positions when the surviving prefix was first committed. Simulated latency uses sequential compute and a virtual capture clock. End compute is a live-only measure. RSS is sampled after runs and is a lower bound on peak memory.',
    'Flags are heuristic. Review precision counts located passages containing normalized errors. Review burden is the union of word ranges. Capitalization is a proxy for names. It is not ground truth. Without annotated timestamps, the gap measure includes silence and is not omitted speech.',
  ], comparisons
}
const stamp=from+'-vs-'+to+'-'+runFolder(corpus,split)+(subset&&subset!=='all'?'-'+languages.join('-'):'')
await mkdir(join(base,'reports'),{recursive:true})
const content=JSON.stringify(report,(_k,v)=>typeof v==='number'&&!Number.isInteger(v)?Number(v.toFixed(7)):v,2)+'\n'
await writeFile(join(base,'reports',stamp+'.json'),content,{flag:'wx'})
console.log(stamp,sha(content),report.decision)
