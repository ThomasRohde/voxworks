// Validate the local study against the sealed release, immutable inputs,
// ordered raw results, rebuilt packages and tests on both distributions.
// Does not confer release approval. A measured miss belongs in the report.
import assert from 'node:assert/strict'
import {readFile,stat,mkdir,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {sourceDigest} from './provenance.ts'
import {sha} from './paired.ts'
import {inspectPair} from './pair-report.mjs'

const [directory,reportFile,selection='study-checks']=process.argv.slice(2)
assert(directory&&reportFile&&['study-checks','qualification'].includes(selection),
  'Supply the frozen 0.2.0 directory and the complete unassisted evaluation JSON')
const baseline=resolve(directory)
const scratch='artifacts/paired'
const speakers='artifacts/diarization'
const version='0.3.0'
const packs=join('artifacts','release-'+version)
const json=async path=>JSON.parse(await readFile(path,'utf8'))
const metadata=await json('package.json')
assert.equal(metadata.version,version)
const packages=await json(join(packs,'packages.json'))
const made=(await stat(join(packs,'packages.json'))).mtimeMs
async function fresh(path){
  assert((await stat(path)).mtimeMs>=made,'Stale evidence '+path)
  return readFile(path)
}
const latest=async key=>JSON.parse((await fresh(join(scratch,key+'.json'))).toString())
const previous=await json(join(baseline,'snapshot.json'))
assert.equal(previous.version,'0.2.0')
const prior=await json(join(baseline,'artifacts/release-0.2.0/packages.json'))
assert.deepEqual(prior,await json('tests/diarization/0.2.0.json'))
const checks=JSON.parse((await fresh(join(speakers,selection+'.json'))).toString())
assert.equal(checks.version,version)
assert.deepEqual(checks.packages,packages)
assert.equal(checks.pin.npx,packages.find(p=>p.name===metadata.name).integrity)
assert.equal(checks.pin.pages,sha(await readFile('dist/sw.js')))
assert.notDeepEqual(checks.pin,previous.pin)
assert(checks.clean.disabledScripts&&checks.clean.staticAssetsMatch)
assert(checks.offline.emptyCache&&checks.offline.scriptsDisabled&&checks.offline.cli&&checks.offline.browser)
assert(checks.upgrade.previous==='0.1.0'&&checks.rebuild.reproducedPackages===packages.length)
const dependencies=packages.filter(p=>p.name!==metadata.name)
assert.deepEqual(dependencies,prior.filter(p=>p.name!==metadata.name))
const install=await latest('upgrade')
assert.equal(install.previous,previous.version)
assert.equal(install.candidate,version)
assert(!install.scripts)
assert.equal(install.versions.find(p=>p.version===previous.version).integrity,previous.pin.npx)
assert.equal(install.versions.find(p=>p.version===version).integrity,checks.pin.npx)
assert.deepEqual(install.upgradeFetches,['voxworks/-/voxworks-0.3.0.tgz'])
assert.equal(install.bytesReused,dependencies.reduce((n,p)=>n+p.bytes,0))
assert.deepEqual(install.reused.slice().sort(),dependencies.map(p=>p.name).sort())
const offline=await latest('pages-update')
assert.equal(offline.previous,previous.pin.pages)
assert.equal(offline.candidate,checks.pin.pages)
for(const rows of [offline.assetsFetchedOnUpgrade,offline.errors,offline.external])assert.deepEqual(rows,[])
assert(offline.checks.length>=6)
assert.match(checks.matrix,/^[a-zA-Z0-9._-]+-browser$/)
const matrix=await fresh(join(speakers,checks.matrix+'.json'))
const browser=JSON.parse(matrix.toString())
for(const key of ['live','bilingual','faults','speech','soak'])assert(browser.suites.includes(key))
const languagePair=await inspectPair(process.env.PAIR_PROOF ?? 'pair-proof')
assert.deepEqual(languagePair.pin,checks.pin)
const ui={}
const endurances={}
for(const edition of ['npx','pages']){
  const test=await latest('studio-'+edition)
  assert.equal(test.edition,edition)
  assert.equal(test.pin,checks.pin[edition])
  assert.equal(test.site,edition==='pages')
  assert.deepEqual(test.errors,[])
  assert.deepEqual(test.external,[])
  const demo=test.result.localDemo
  assert(demo.phaseRecovery&&demo.observedCutMarked&&!demo.playedAutomatically&&demo.recoveredWords)
  assert(test.result.originalKept&&test.result.undo&&test.result.manualEdit&&test.result.attachedAgain&&test.result.jsonExport)
  for(const s of ['settings','agenda','example','review','mobile','reviewed','audio-missing','danish','danish-review'])
    assert(test.snap.includes(s))
  ui[edition]={pin:test.pin,fixture:test.result.input,words:test.result.words,screens:test.snap,example:demo}
  assert.equal(browser.environment[edition].pin,checks.pin[edition])
  const part=browser.runs.filter(r=>r.edition===edition)
  const soak=part.find(r=>r.suite==='soak')
  assert(soak.mode==='cpu'&&soak.wall>=5400&&soak.audioSamples===soak.asrSamples)
  assert(soak.scheduled.stable&&soak.firstScheduled.stable&&soak.words>0)
  assert(!soak.remainingWorkers&&!soak.speakers.droppedSec&&!soak.speakers.gpuCalls)
  endurances[edition]={wall:soak.wall,samples:soak.audioSamples,counts:soak.scheduled,review:soak.review}
  const live=part.filter(r=>r.suite==='live')
  assert.deepEqual(live.map(r=>r.mode).sort(),['auto','cpu','gpu'])
  for(const r of part){
    assert(r.review&&!r.review.errors)
    if(r.speakers)assert(!r.speakers.droppedSec)
  }
  const speech=part.filter(r=>r.suite==='speech')
  assert.equal(speech.length,39)
  for(const lang of ['da-DK','en-US','fi-FI','lt-LT','nb-NO','sv-SE']){
    const rows=speech.filter(r=>r.lang===lang)
    for(const mode of ['off','cpu','auto'])
      assert(rows.some(r=>r.mode===mode&&r.words&&r.asrSame&&r.timingsSame),edition+' '+lang+' '+mode)
  }
  assert.equal(part.filter(r=>r.suite==='faults'&&r.renamePreserved).length,6)
}
assert.equal(ui.npx.fixture,ui.pages.fixture)

const input=await fresh(reportFile)
const result=JSON.parse(input.toString())
const protocol=await readFile('tests/accuracy/protocol.json')
assert.deepEqual(result.protocol,JSON.parse(protocol.toString()))
assert.equal(result.corpus,'fleurs')
assert.equal(result.split,'evaluation')
assert.equal(result.decision.primary,true)
assert.deepEqual(result.languages,Object.keys(result.protocol.languages))
assert.deepEqual(result.runs.map(r=>r.pin),[previous.pin.npx,checks.pin.npx])
assert.equal(result.runs.length,2)
const harness=await sourceDigest('.',['tests/accuracy'])
const manifest=sha(await readFile('.scratch/paired/manifest.json'))
for(const [i,run] of result.runs.entries()){
  assert.match(run.name,/^[a-z0-9][a-z0-9-]{0,47}$/)
  assert.equal(run.version,i===0?previous.version:version)
  assert.equal(run.protocol,sha(protocol))
  assert.equal(run.manifest,manifest)
  assert.equal(run.harness,harness)
  assert.equal(run.source,await sourceDigest(i===0?baseline:'.',['package.json','shared','src/speech']))
  assert(!run.queue&&!run.cache&&!run.cap&&run.preference==='en-US')
  for(const locale of result.languages){
    const path=join(scratch,run.name,'evaluation',locale+'.jsonl')
    assert.equal(result.files[i][locale],sha(await readFile(path)))
  }
}
assert.equal(result.comparisons.length,9)
for(const mode of ['auto','manual','file'])for(const label of ['live','balanced','precision']){
  const study=result.comparisons.find(c=>c.mode===mode&&c.label===label)
  assert(study,'Missing '+mode+' '+label)
  assert.deepEqual(study.locales.map(v=>v.locale),result.languages)
  for(const arm of study.total.arms){
    assert.equal(arm.audit.protectedRevisions,0)
    assert.equal(arm.reuse.frames+arm.reuse.probes,0)
    assert(arm.timing)
  }
}
const chart=await fresh(join(scratch,'recognition.html'))
const chartChecks=await latest('chart-ui')
assert.equal(chartChecks.hash,sha(chart))
assert.equal(chartChecks.n,result.languages.length)
assert.deepEqual(chartChecks.errors,[])
assert.deepEqual(chartChecks.outside,[])
assert(chart.toString().includes('const reportDigest='+JSON.stringify(sha(input))))
const record={
  version,pin:checks.pin,packages,comparator:previous.pin.npx,priorStatic:previous.pin.pages,
  baselineSnapshot:sha(await readFile(join(baseline,'snapshot.json'))),
  manifest,harness,protocol:sha(protocol),evaluation:sha(input),chart:sha(chart),browser:sha(matrix),
  checks,chartChecks,languagePair,ui,endurances,
  upgrade:{versions:install.versions,reused:install.reused,upgradeFetches:install.upgradeFetches,
    bytesReused:install.bytesReused,checks:install.verified,staticChecks:offline.checks},
  decision:result.decision,compressedBelow250MB:checks.packedBytes<250000000,
  automaticRelease:false
}
const folder=join(scratch,'verified')
await mkdir(folder,{recursive:true})
for(const [key,value] of [
  ['qualification.json',JSON.stringify(record,null,2)+'\n'],['evaluation.json',input],
  ['browser.json',matrix],['recognition.html',chart]
]){
  const path=join(folder,key)
  try{await writeFile(path,value,{flag:'wx'})}
  catch(err){
    if(err.code!=='EEXIST')throw err
    assert.equal(sha(await readFile(path)),sha(value),'Preserve earlier trial separately before replacing '+key)
  }
}
console.log('Verified local results for',version,checks.pin,record.decision)
