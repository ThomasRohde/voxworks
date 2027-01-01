// Bind the deployment exercise to the two measured builds. This uses
// the repeated browser controls, never extra independently scored clips.
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const [directory, takeTag='take-check', tabTag='check-six', mode='cpu'] = process.argv.slice(2)
assert(directory && ['cpu','auto','gpu'].includes(mode))
for(const tag of [takeTag,tabTag]) assert(/^[a-z0-9-]{1,48}$/.test(tag))
const hash = data => createHash('sha256').update(data).digest('hex')
const digest = {}
async function read(path, key) {
  const b = await readFile(path)
  digest[key] = hash(b)
  return JSON.parse(b)
}
const previous = await read(join(directory,'snapshot.json'),'comparator')
const candidate = await read('artifacts/study-inputs-0.3.0.json','candidate')
assert.equal(previous.version,'0.2.0')
assert.equal(candidate.version,'0.3.0')
assert.notDeepEqual(previous.pin,candidate.pin)
const source = await read('.scratch/paired/manifest.json','manifest')
const locales = ['da-DK','en-US','fi-FI','lt-LT','nb-NO','sv-SE']
const fixtures = new Map()
for(const locale of locales) {
  const filename = 'tests/speech/'+locale+'.wav'
  const value = hash(await readFile(filename))
  assert.equal(candidate.files[filename].sha256,value)
  assert.equal(previous.records[filename].sha256,value)
  fixtures.set(locale,value)
}
const root = 'artifacts/paired'
const name = tabTag+'-'+mode+'-report'
const tab = await read(join(root,'tabs',name+'.json'),name)
assert.equal(tab.tag,tabTag)
assert.equal(tab.mode,mode)
assert.equal(tab.split,'evaluation')
assert.equal(tab.manifest,digest.manifest)
assert.equal(Object.keys(tab.files).length,4)
assert.equal(tab.rows.length,24)
const take = []
const tabs = []
const refs = new Map()
const total = (list,key) => list.reduce((n,x)=>n+x[key],0)
const quantiles = list => {
  const values = list.filter(x=>x!=null && Number.isFinite(x)).sort((a,b)=>a-b)
  const q = p => values[Math.ceil(p*values.length)-1] ?? null
  return {valid:values.length, missing:list.length-values.length, p50:q(.5), p95:q(.95)}
}
const signatures = new Map()
const addSignature = (key,v) => {
  const text = JSON.stringify(v)
  if(signatures.has(key)) assert.equal(signatures.get(key),text)
  else signatures.set(key,text)
}
const tally = rows => {
  const n = total(rows,'n'),s = total(rows,'s'),d = total(rows,'d'),i = total(rows,'i')
  assert(n>0)
  return {n,s,d,i,wer:100*(s+d+i)/n}
}
for(const edition of ['npx','pages']) {
  const id = takeTag+'-'+edition
  const side = await read(join(root,'takes',id+'.json'),id)
  assert.equal(side.edition,edition)
  assert.equal(side.site,edition==='pages')
  assert.equal(side.pin,candidate.pin[edition])
  assert.equal(side.mode,'cpu')
  assert.equal(side.errors.length+side.external.length,0)
  const {details:t,points}=side
  assert(side.passed && t.stable && t.ended && t.backend==='cpu')
  assert(t.execution.cpuCalls>0&&t.execution.gpuCalls===0&&t.execution.gpuDispatches===0)
  assert.equal(t.sharings,1)
  assert.equal(t.microphones+t.workers+t.checks.nonZeroExpired,0)
  assert.equal(t.confirmed,1)
  assert.equal(t.decoded+t.checks.silenceOmitted,t.samples)
  assert.equal(points.length,8)
  assert.deepEqual(points.map(p=>p.choice),['sv-SE','nb-NO','da-DK','en-GB','fi-FI','lt-LT','sv-SE','auto'])
  assert.deepEqual(points.filter(p=>p.paused).map(p=>p.choice),['en-GB'])
  assert.equal(t.labels.length,8)
  assert.deepEqual([...new Set(t.labels.map(l=>l.locale))].sort(),locales)
  for(const sample of t.labels) {
    assert(sample.words>0)
    assert.equal(sample.input,fixtures.get(sample.locale))
  }
  assert(t.labels[0].speaker&&t.labels[0].speaker===t.labels[6].speaker)
  assert.deepEqual(t.runs.slice(0,7).map(r=>r.language),points.slice(0,7).map(p=>p.choice))
  assert.match(t.runs.at(-1).language,/^en-/)
  take.push({edition,passed:side.passed,stable:t.stable,execution:t.execution,shares:t.sharings,microphones:t.microphones,
    samples:t.samples,decoded:t.decoded,silenceSkipped:t.checks.silenceOmitted,workers:t.workers,
    choices:points.map(({choice,paused,waitMs})=>({choice,paused,waitMs})),words:t.labels.map(r=>r.words)})
  for(const build of [previous,candidate]) {
    const key=[tabTag,build.version,edition,mode].join('-')
    const data=await read(join(root,'tabs',key+'.json'),key)
    assert.equal(tab.files[key],digest[key])
    assert.equal(data.edition,edition)
    assert.equal(data.mode,mode)
    assert.equal(data.browser,tab.browser)
    assert.equal(data.version,build.version)
    assert.equal(data.pin,build.pin[edition])
    assert.equal(data.split,tab.split)
    assert.equal(data.manifest,tab.manifest)
    assert.equal(data.errors.length+data.outside.length,0)
    assert(data.complete && data.rows.length===12)
    for(const choice of ['manual','auto']) {
      const rows=data.rows.filter(r=>r.choice===choice)
      assert.deepEqual(rows.map(r=>r.locale).sort(),locales)
      const byBackend={}
      for(const row of rows) {
        const {locale}=row
        const recordings=source.groups.find(g=>g.group===tab.split&&g.locale===locale).records
        assert.deepEqual(row.inputs,recordings.slice(0,2).map(r=>r.input))
        if(!refs.has(locale))refs.set(locale,row.referenceHash)
        assert.equal(row.referenceHash,refs.get(locale))
        assert.equal(row.source,'browser')
        assert(row.ended && row.videoStopped && row.shares===1)
        assert.equal(row.micRequests+row.gaps+row.duplicates+row.badLane+row.workersAfterStop,0)
        assert.equal(row.captured,row.decoded+row.silenceSkipped+row.expired)
        assert.equal(row.backend,row.execution.active)
        assert(row.execution.windows>0 && row.execution.cpuCalls+row.execution.gpuCalls>0)
        if(mode==='cpu')assert(row.backend==='cpu'&&!row.execution.gpuCalls&&!row.execution.gpuDispatches)
        if(row.execution.gpuCalls)assert(row.execution.gpuDispatches>0)
        byBackend[row.backend]=(byBackend[row.backend]??0)+1
        const listed=tab.rows.find(r=>r.edition===edition&&r.choice===choice&&r.locale===locale)
        const arm=listed[build===previous?'before':'after']
        const original=row.model.normalized.words,display=row.display.normalized.words
        addSignature(locale,[original.n,display.n])
        assert.equal(listed.words,original.n)
        assert.equal(arm.driftMs,row.driftMs)
        assert.equal(arm.backend,row.backend)
        assert.equal(arm.matched,!!row.correct)
        assert(Math.abs(arm.raw-tally([original]).wer)<1e-7)
        assert(Math.abs(arm.display-tally([display]).wer)<1e-7)
      }
      const model=tally(rows.map(row=>row.model.normalized.words))
      const display=tally(rows.map(row=>row.display.normalized.words))
      const timing=Object.fromEntries(['firstAsrMs','firstUIVoiceMs','stopMs','p95AsrMs','p95SpeakerMs'].map(field=>
        [field,quantiles(rows.map(r=>r[field]))]))
      const outsideLimit=rows.filter(r=>Math.abs(r.driftMs)>=r.limitMs).map(r=>r.locale)
      tabs.push({version:build.version,edition,choice,passedRun:data.passed,model,display,timing,byBackend,
        wrongStart:rows.filter(r=>!r.correct).map(r=>r.locale),
        live:rows.filter(r=>r.firstBeforeStop).length,missingSpeakers:rows.filter(r=>!r.voiceCount).length,
        outsideLimit,worstDriftMs:Math.max(...rows.map(r=>Math.abs(r.driftMs))),
        expiredSamples:total(rows,'expired'),capturedSamples:total(rows,'captured'),skippedSilence:total(rows,'silenceSkipped')})
    }
  }
}
const passed = !!tab.passed && tabs.every(row=>row.passedRun && row.live===6 && !row.missingSpeakers &&
  !row.expiredSamples && !row.outsideLimit.length && (row.choice!=='manual'||!row.wrongStart.length))
const data={digest,comparator:previous.pin,candidate:candidate.pin,mode,checked:tab.split,browser:tab.browser,
  description:'Local tab sharing, including a separate microphone-off CPU exercise of all six languages in one take. First two evaluation recordings per language reused across versions and editions. Quantiles describe six tab sessions per group. No new independent word or speaker evidence. No claim about YouTube or Teams.',
  take,tabs,passed,releaseAuthorized:false}
const folder=join(root,'reports')
await mkdir(folder,{recursive:true})
const path=join(folder,'deployment-'+takeTag+'-'+tabTag+'-'+mode+'.json')
const text=JSON.stringify(data,null,2)+'\n'
try {await writeFile(path,text,{flag:'wx'})}
catch(error) {
  if(error.code!=='EEXIST')throw error
  assert.equal(hash(await readFile(path)),hash(text),'Prior deployment evidence changed')
}
console.table(tabs.map(r=>({version:r.version,edition:r.edition,choice:r.choice,live:r.live,
  expired:r.expiredSamples,driftFailures:r.outsideLimit.length,wrong:r.wrongStart.length,rawWER:r.model.wer})))
console.log(path,hash(text),passed)
if(!passed)process.exitCode=1
