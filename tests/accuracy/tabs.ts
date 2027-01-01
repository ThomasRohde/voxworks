// End-to-end deployment check. Two frozen human utterances per locale,
// same bytes for both editions, a separate browser tab and the default
// input picker logic. These repetitions never expand the WER test set.
import assert from 'node:assert/strict'
import {observedSpeakers} from './observed-backend.ts'
import {randomUUID} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium,type Page} from 'playwright'
import { closeTestBrowser,button,ready,executablePath,pages,scratch} from '../harness.ts'
import {registry,packageCount} from '../registry.ts'
import {
  mode,edition,site,runId,disableGpu,serve,launcher,freePort,prepare,state,percentile
} from '../diarization/host.ts'
import {audit,verified} from '../diarization/audit.ts'
import {reviewStats} from '../diarization/review-stats.ts'
import {compare,rate,sha,family} from './paired.ts'
import {samples,collection} from './corpora.ts'
import type {Locale} from '../../shared/languages.ts'
import pkg from '../../package.json' with {type:'json'}

const previous=process.argv.includes('--previous')
const root=previous?resolve(process.argv[process.argv.indexOf('--previous')+1]):resolve('.')
const version=previous?'0.2.0':'0.3.0'
assert.equal(pkg.version,'0.3.0')
assert.equal(JSON.parse(await readFile(join(root,'package.json'),'utf8')).version,version)
assert(/^[a-z0-9-]+$/.test(runId))
const split=process.argv.includes('--confirm')?'evaluation':'validation'
const choices=['auto','manual'] as const
const manifest=await readFile('.scratch/paired/manifest.json')
const frozen=JSON.parse(manifest.toString())
const target=join('artifacts/paired/tabs',runId+'-'+version+'-'+edition+'-'+mode+'.json')
if(split==='evaluation')await readFile('artifacts/paired/reports/v020-vs-v030-evaluation.json')
await mkdir('artifacts/paired/tabs',{recursive:true})
const name='Voxworks private language sample '+randomUUID()

async function start(dir:string):Promise<Awaited<ReturnType<typeof serve>>>{
  if(!previous)return serve(dir)
  if(site){
    const pin=sha(await readFile(join(root,'dist','sw.js')))
    const server=await pages(join(root,'dist'))
    let closing:Promise<void>|undefined
    return {pin,url:server.url,close:()=>closing??=server.close(),registryRequests:[],home:''}
  }
  const packages=await readFile(join(root,'artifacts/release-0.2.0/packages.json'))
  const fromRegistry=JSON.parse(await readFile('tests/diarization/0.2.0.json','utf8'))
  assert.deepEqual(JSON.parse(packages.toString()),fromRegistry)
  const pin=fromRegistry.find((p:{name:string})=>p.name==='voxworks').integrity
  const repo=await registry(dir,'0.2.0')
  try {
    assert.equal(repo.env.npm_config_ignore_scripts,'true')
    const empty=join(dir,'empty')
    await mkdir(empty)
    const v=await launcher(repo.env,empty,await freePort(),['voxworks@0.2.0'])
    return {pin,url:v.url,close:v.end,registryRequests:repo.requests.filter(s=>s.endsWith('.tgz')),home:repo.env.VOXWORKS_HOME!}
  }finally{await repo.close()}
}

async function pair(locale:Locale){
  const group=frozen.groups.find((g:{group:string;locale:string})=>g.locale===locale&&g.group===split)
  const {base,hash,rows}=await samples('fleurs',split,locale)
  assert(group?.n>=2&&group.hash===hash)
  const clips:string[]=[],inputs:string[]=[],words:string[]=[]
  for(const [i,s] of rows.slice(0,2).entries()){
    assert.match(s.source,/^\d+\.wav$/)
    const bytes=await readFile(join(base,s.source))
    assert.equal(sha(bytes),group.records[i].input)
    assert.equal(sha(s.expected),group.records[i].referenceHash)
    inputs.push(sha(bytes))
    words.push(s.expected)
    clips.push(bytes.toString('base64'))
  }
  assert.notEqual(inputs[0],inputs[1])
  return {clips,inputs,reference:words.join(' ')}
}

async function arm(source:Page,clips:string[]){
  await source.setContent('<title>'+name+'</title><button>Arm authorised test audio</button>')
  await source.locator('button').click()
  assert.equal(await source.title(),name)
  return source.evaluate(async encoded=>{
    const a=new AudioContext()
    await a.resume()
    const sources:AudioBufferSourceNode[]=[]
    let total=0
    for(const text of encoded){
      const b=a.createBufferSource()
      b.buffer=await a.decodeAudioData(Uint8Array.from(atob(text),c=>c.charCodeAt(0)).buffer)
      total+=b.buffer.duration
      b.connect(a.destination)
      sources.push(b)
    }
    const gap=.6
    Reflect.set(window,'beginExamples',()=>{
      const when=performance.timeOrigin+performance.now()
      let at=a.currentTime+.4
      sources.at(-1)!.onended=()=>Reflect.set(window,'endedAt',performance.timeOrigin+performance.now())
      for(const s of sources){
        s.start(at)
        at+=s.buffer!.duration+gap
      }
      return when+400
    })
    return {seconds:total+gap,rate:a.sampleRate,base:a.baseLatency}
  },clips)
}
const tmp=await scratch()
const host=await start(tmp.dir).catch(async e=>{await tmp.cleanup();throw e})
const browser=await chromium.launch({
  executablePath,headless:true,ignoreDefaultArgs:['--mute-audio'],
  args:['--disable-audio-output','--disable-background-networking',
    '--auto-select-tab-capture-source-by-title='+name,...(disableGpu?['--disable-gpu']:[])]
}).catch(async e=>{await host.close();await tmp.cleanup();throw e})
const seen=new Set<string>()
const outside=new Set<string>(),errors:string[]=[]
const rows:Record<string,unknown>[]=[]
const ctx=await browser.newContext({locale:'en-GB',viewport:{width:1366,height:850}})
const page=await ctx.newPage()
const started=new Date().toISOString()
let passed=false
const meta={version,split,mode,edition,disabled: disableGpu,started,browser:browser.version(),
  pin:host.pin,packages:host.registryRequests.length,manifest:sha(manifest),rows}
ctx.on('request',req=>{
  const u=req.url()
  if(/^https?:/.test(u)&&!u.startsWith(host.url))outside.add(new URL(u).origin)
})
page.on('pageerror',e=>errors.push(e.name))

async function measure(locale:Locale,choice:typeof choices[number]){
  const {clips,inputs,reference}=await pair(locale)
  const source=await ctx.newPage()
  source.on('pageerror',e=>errors.push(e.name))
  try{
    if(rows.length){
      const response=await page.reload()
      if(site)assert(response?.fromServiceWorker())
      await ready(page)
      await button(page,'Dictate').click()
      await page.locator('.editor-bar').getByRole('button',{name:'New document'}).click()
    }
    if(site)assert.equal(await page.evaluate(()=>navigator.onLine),false)
    const audio=await arm(source,clips)
    await page.bringToFront()
    await page.getByLabel('Recognition language').selectOption(choice==='manual'?locale:'auto')
    await page.getByRole('combobox',{name:'Audio input',exact:true}).selectOption('system')
    assert.equal(await button(page,'Speakers').getAttribute('aria-pressed'),'true')
    await button(page,'Record').click()
    await button(page,'Pause').waitFor()
    await page.waitForFunction(()=>Reflect.get(window,'measurements').start>0)
    const begin=await source.evaluate(()=>Reflect.get(window,'beginExamples')())
    await source.waitForFunction(()=>!!Reflect.get(window,'endedAt'),undefined,{timeout:audio.seconds*1500+15000})
    const end=await source.evaluate(()=>Number(Reflect.get(window,'endedAt')))
    await delay(1200)
    const stop=await page.evaluate(()=>{
      const control=document.querySelector<HTMLButtonElement>('.record[aria-label="Stop"]')
      if(!control)throw Error('Capture stopped prematurely')
      const at=performance.timeOrigin+performance.now()
      control.click()
      return at
    })
    await button(page,'Record').waitFor({timeout:60000})
    const drained=await page.evaluate(()=>performance.timeOrigin+performance.now())
    await page.locator('.save-status.saved').waitFor()
    const {x,ended,delivery}=await page.evaluate(()=>({
      x:Reflect.get(window,'measurements'),ended:Reflect.get(window,'ended')(),
      delivery:Reflect.get(window,'delivery').summary()
    }))
    const checked=await verified(page,x,choice==='auto')
    const execution=await observedSpeakers(page,mode,x.statuses)
    const docs=await state(page,host.home)
    const newDocs=docs.filter(d=>d.kind==='dictate'&&d.speakers?.length&&!seen.has(d.id))
    assert.equal(newDocs.length,1,'Expected a new document with speaker metadata')
    const doc=newDocs[0]
    seen.add(doc.id)
    assert(!doc.incomplete&&!doc.sections.some(s=>s.audioId))
    const raw=doc.sections.map(s=>s.original).join(' ')
    const final=doc.sections.map(s=>s.text).join(' ')
    const model=compare(reference,raw,locale)
    const display=compare(reference,final,locale)
    const drift=x.samples/16-(stop-x.start)
    const nr=doc.speakers![0].order.length
    const code=x.languages.at(0)?.lang as Locale|undefined
    const lag=(ms:number)=>ms>0?ms-(begin-x.start):null
    const until=Date.now()+5000
    while(page.workers().length&&Date.now()<until)await delay(80)
    const pending=page.workers().length
    const result={
      locale,choice,inputs,referenceHash:sha(reference),audio,
      initial:code,correct:code&&family(code)===family(locale),languageChanges:x.languages.length,
      captureMs:stop-x.start,driftMs:drift,limitMs:Math.max(500,audio.seconds),
      playbackDriftMs:end-begin-audio.seconds*1000,
      stopMs:drained-stop,firstAsrMs:lag(x.firstAsr),firstUIVoiceMs:lag(x.uiLabel),
      voiceCount:nr,backend:execution.active,execution,
      speechThreads:x.asrThreads,review:reviewStats(x.review,doc.sections),delivery,
      captured:x.samples,decoded:x.asrSamples,silenceSkipped:checked.silenceOmitted,expired:checked.nonZeroExpired,
      gaps:x.gaps,duplicates:x.duplicates,badLane:x.badLane,
      model,display,wer:rate(display.normalized.words),
      firstBeforeStop:x.firstAsr>0&&x.firstAsr<stop-x.start,
      p95AsrMs:percentile(x.asrPipeline,.95),p95SpeakerMs:percentile(x.speakerPipeline,.95),
      micRequests:x.micRequests,shares:x.shareRequests,source:x.captured,ended,
      videoStopped:x.videoEnded,workersAfterStop:pending
    }
    rows.push(result)
    console.log(edition,version,locale,choice,result.initial,result.wer,result.firstAsrMs,result.driftMs)
    assert.equal(pending+checked.nonZeroExpired,0)
    assert(ended&&x.videoEnded&&x.captured==='browser')
    assert.equal(x.shareRequests,1)
    assert.equal(x.micRequests+x.gaps+x.duplicates+x.badLane+x.review.errors,0)
    assert.equal(x.through,x.samples/16000)
    assert.equal(x.confirmed,1)
    assert(x.asrSamples>0&&x.samples>=x.asrSamples)
    if(choice==='manual')assert.equal(x.asrSamples,x.samples)
    if(mode==='cpu')assert.equal(execution.active,'cpu')
    assert.equal(outside.size+errors.length,0)
  }finally{await source.close()}
}
try{
  assert.equal(host.registryRequests.length,site?0:packageCount)
  await page.addInitScript({path:'tests/diarization/observe.js'})
  await audit(page,'delivery')
  await audit(page)
  await prepare(page,host,'all')
  for(const locale of collection.fleurs.locales as Locale[]){
    for (const choice of choices)await measure(locale,choice)
  }
  assert.equal(rows.length,12)

  assert(rows.every(r=>(r.model as ReturnType<typeof compare>).normalized.emitted>0&&Number(r.voiceCount)>0),'Missing ASR or voices')
  assert(rows.every(r=>r.choice!=='manual'||r.correct),'Manual lock changed')
  assert(rows.every(r=>r.firstBeforeStop),'Missing live updates')
  assert(rows.every(r=>Math.abs(Number(r.driftMs))<Number(r.limitMs)),'One or more recordings exceeded the drift tolerance')
  passed=true
}finally{
  await closeTestBrowser(browser)
  await host.close()
  await tmp.cleanup()
  await writeFile(target,JSON.stringify({...meta,outside:[...outside],errors,passed,complete:rows.length===12},null,2)+'\n',{flag:'wx'})
}
