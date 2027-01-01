// Real local browser tab, no microphone, no installed user profile.
// Fixtures are controlled regression material and never enter the WER study.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'
import { closeTestBrowser,button,ready,executablePath,scratch,shot} from '../harness.ts'
import {edition,site,runId,mode,prepare,serve,state} from '../diarization/host.ts'
import {audit,verified} from '../diarization/audit.ts'
import {observedSpeakers} from './observed-backend.ts'
import {sha,family,compare} from './paired.ts'
import {joinWords} from '../../shared/asr.ts'
import {languages,type Choice,type Locale} from '../../shared/languages.ts'
import examples from '../speech/references.json' with {type:'json'}

assert.equal(mode,'cpu')
assert(/^[a-z0-9-]+$/.test(runId))
const title='Voxworks private language changes '+randomUUID()
const choices:Choice[]=['sv-SE','nb-NO','da-DK','en-GB','fi-FI','lt-LT','sv-SE','auto']
const audioFor=(choice:Choice):Locale=>choice==='en-GB'||choice==='auto'?'en-US':choice
const samples=await Promise.all(choices.map(async choice=>{
  const locale=audioFor(choice)
  const ref=examples.find(v=>v.path===locale+'.wav')!
  assert(ref&&ref.lang===locale)
  const bytes=await readFile('tests/speech/'+ref.path)
  return {choice,locale,input:sha(bytes),expected:ref.expected,encoded:bytes.toString('base64')}
}))

const tmp=await scratch()
const host=await serve(tmp.dir).catch(async e=>{await tmp.cleanup();throw e})
const browser=await chromium.launch({
  executablePath,headless:true,ignoreDefaultArgs:['--mute-audio'],
  args:['--disable-audio-output','--disable-background-networking','--disable-gpu',
    '--auto-select-tab-capture-source-by-title='+title]
}).catch(async e=>{await host.close();await tmp.cleanup();throw e})
const ctx=await browser.newContext({locale:'en-GB',viewport:{width:1366,height:850}})
const page=await ctx.newPage(),source=await ctx.newPage()
const external=new Set<string>(),errors:string[]=[]
ctx.on('request',req=>{
  if(/^https?:/.test(req.url())&&new URL(req.url()).origin!==new URL(host.url).origin)
    external.add(new URL(req.url()).origin)
})
for(const p of [page,source])p.on('pageerror',err=>errors.push(err.name))
const press=async (label:string)=>button(page,label).click()
const points:{at:number;choice:Choice;duration:number;waitMs:number;paused:boolean}[]=[]
const details:Record<string,unknown>={}
const report='artifacts/paired/takes/'+runId+'-'+edition+'.json'
let passed=false
await mkdir('artifacts/paired/takes',{recursive:true})
try{
  await page.addInitScript({path:'tests/diarization/observe.js'})
  await audit(page,'delivery')
  await audit(page)
  await prepare(page,host,'all')
  if(site)assert.equal(await page.evaluate(()=>navigator.onLine),false)
  await source.setContent('<title>'+title+'</title><button>Arm authorised samples</button>')
  await source.locator('button').click()
  assert.equal(await source.title(),title)
  const lengths=await source.evaluate(async encoded=>{
    const audio=new AudioContext()
    await audio.resume()
    const clips=await Promise.all(encoded.map(t=>audio.decodeAudioData(Uint8Array.from(atob(t),c=>c.charCodeAt(0)).buffer)))
    Reflect.set(window,'sample',(index:number)=>new Promise<void>(resolve=>{
      const player=audio.createBufferSource()
      player.buffer=clips[index]
      player.connect(audio.destination)
      player.onended=()=>{player.disconnect();resolve()}
      player.start(audio.currentTime+.18)
    }))
    return clips.map(v=>v.duration)
  },samples.map(s=>s.encoded))
  await page.bringToFront()
  const profile=page.getByLabel('Recognition language',{exact:true})
  await profile.selectOption('auto')
  await page.getByRole('combobox',{name:'Audio input',exact:true}).selectOption('system')
  assert.equal(await button(page,'Speakers').getAttribute('aria-pressed'),'true')
  await press('Record')
  await button(page,'Pause').waitFor()
  await page.waitForFunction(()=>Reflect.get(window,'measurements').start>0)
  const selector=page.getByLabel('Language for next words',{exact:true})
  assert.equal(await selector.inputValue(),'auto')
  const options=await selector.locator('option').evaluateAll(list=>list.map(v=>(v as HTMLOptionElement).value))
  for(const lang of ['auto','en-US','en-GB','sv-SE','da-DK','lt-LT','fi-FI','nb-NO','nn-NO'])assert(options.includes(lang))
  details.options=options
  for(const [index,choice] of choices.entries()){
    const paused=index===3
    if(paused)await press('Pause')
    const start=performance.now()
    await selector.selectOption(choice)
    if(choice!=='auto')await page.waitForFunction(lang=>Reflect.get(window,'measurements').languages.at(-1)?.lang===lang,choice,{timeout:45000})
    assert.equal(await selector.inputValue(),choice)
    if(paused)await press('Resume')
    const waitMs=performance.now()-start
    if(index===1)await shot(page,'take-'+edition)
    const at=await page.evaluate(()=>Reflect.get(window,'measurements').samples/16000)
    await source.evaluate(i=>Reflect.get(window,'sample')(i),index)
    points.push({at,choice,duration:lengths[index],waitMs,paused})
    await delay(700)
    assert(await button(page,'Pause').isVisible())
  }
  await press('Stop')
  await button(page,'Record').waitFor({timeout:75000})
  await page.locator('.save-status.saved').waitFor()
  assert.equal(await profile.inputValue(),'auto')
  const {metrics,ended}=await page.evaluate(()=>({metrics:Reflect.get(window,'measurements'),ended:Reflect.get(window,'ended')()}))
  const checked=await verified(page,metrics,true)
  const execution=await observedSpeakers(page,mode,metrics.statuses)
  const doc=(await state(page,host.home)).find(d=>d.kind==='dictate'&&d.speakers?.length)
  assert(doc&&!doc.incomplete)
  const sheet=doc.speakers![0],section=doc.sections[0]
  const words=section.words
  const runs=section.languageRuns??[]
  const labels=points.map(({at,duration},i)=>{
    const start=at+.18,end=start+duration
    const voices=new Map<string,number>()
    for(const t of sheet.turns){
      const seconds=Math.min(t.end,end)-Math.max(t.start,start)
      if(seconds>0&&!t.speaker.endsWith('-unknown'))
        voices.set(t.speaker,(voices.get(t.speaker)??0)+seconds)
    }
    const who=[...voices.entries()].sort((a,b)=>b[1]-a[1])[0]
    const group=words.filter(w=>(w.start+w.end)/2>=at&& (w.start+w.end)/2<(points[i+1]?.at??Infinity))
    const {locale,input,expected}=samples[i]
    return {locale,input,words:group.length,speaker:who?.[0],voiced:who?.[1],scores:compare(expected,joinWords(group),locale)}
  })
  const stable=!!labels[0].speaker&&labels[0].speaker===labels[6].speaker
  const until=Date.now()+5000
  while(page.workers().length&&Date.now()<until)await delay(60)
  Object.assign(details,{checks:checked,runs,labels,stable,sharings:metrics.shareRequests,microphones:metrics.micRequests,
    samples:metrics.samples,decoded:metrics.asrSamples,workers:page.workers().length,ended,
    backend:execution.active,execution,clock:metrics.languages,confirmed:metrics.confirmed})
  assert.equal(page.workers().length,0)
  assert(ended&&metrics.videoEnded&&metrics.captured==='browser')
  assert.equal(metrics.shareRequests,1)
  assert.equal(metrics.micRequests+metrics.gaps+metrics.duplicates+metrics.badLane+metrics.review.errors+checked.nonZeroExpired,0)
  assert.equal(metrics.confirmed,1)
  assert.equal(metrics.through,metrics.samples/16000)
  assert.equal(execution.active,'cpu')
  assert(!doc.sections.some(s=>s.audioId))
  assert(labels.every(v=>v.words>0))
  assert(words.every((w,i)=>w.start>=0&&w.end>w.start&&(!i||w.start>=words[i-1].start)))
  assert.deepEqual(runs.slice(0,7).map(r=>r.language),choices.slice(0,7))
  assert.equal(family(runs.at(-1)!.language),'en')
  assert(runs.every((r,i)=>!i||r.start>runs[i-1].start))
  console.table(labels.map(({locale,words,voiced})=>({locale:languages[locale].name,words,voiced})))
  const after=await page.reload()
  if(site)assert(after?.fromServiceWorker())
  await ready(page)
  assert.equal(await profile.inputValue(),'auto')
  const reopened=(await state(page,host.home)).find(d=>d.id===doc.id)
  assert.deepEqual(reopened?.sections[0].languageRuns,runs)
  assert.deepEqual(reopened?.speakers,doc.speakers)
  assert.equal(errors.length+external.size,0)
  assert(stable,'The first speaker did not keep their ID on replay')
  console.log(edition,'one share, all six languages, one paused change, return to automatic and reload',metrics.samples,'samples')
  passed=true
}finally{
  await closeTestBrowser(browser)
  await host.close()
  await tmp.cleanup()
  await writeFile(report,JSON.stringify({edition,site,pin:host.pin,mode,passed,points,details,errors,external:[...external],
    note:'Controlled packaged excerpts with one repeated speaker. Diagnostic scores and timing are separate from the independent word study.'},null,2)+'\n',{flag:'wx'})
}
