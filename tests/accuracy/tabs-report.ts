// Pair by locale, input digests and requested language mode. The same
// recordings in two editions are repetitions, never independent samples.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {compare,sha,add,zero,rate} from './paired.ts'
import {collection} from './corpora.ts'
type Compare=ReturnType<typeof compare>
interface Row{
  locale:string
  choice:'auto'|'manual'
  inputs:string[]
  referenceHash:string
  model:Compare
  display:Compare
  firstBeforeStop:boolean
  micRequests:number
  shares:number
  gaps:number
  expired:number
  duplicates:number
  badLane:number
  workersAfterStop:number
  source:string
  ended:boolean
  videoStopped:boolean
  driftMs:number
  limitMs:number
  firstAsrMs:number
  firstUIVoiceMs:number|null
  voiceCount:number
  stopMs:number
  correct:boolean
  backend:string
}
interface File{
  manifest:string
  version:string
  split:string
  pin:string
  edition:string
  mode:string
  browser:string
  rows:Row[]
  packages:number
  outside:string[]
  errors:string[]
  complete:boolean
  passed:boolean
}
const [tag,mode='cpu']=process.argv.slice(2)
assert(/^[a-z0-9-]+$/.test(tag)&&['cpu','auto','gpu'].includes(mode))
const folder='artifacts/paired/tabs'
const manifest=sha(await readFile('.scratch/paired/manifest.json'))
const rows:Record<string,unknown>[]=[]
const files:Record<string,string>={}
const speech=new Map<string,string>()
const summaries:Record<string,unknown>[]=[]
let browser:string|undefined,split:string|undefined
let passed=true
for(const edition of ['npx','pages']){
  let earlier:File|undefined
  for(const version of ['0.2.0','0.3.0']){
    const name=[tag,version,edition,mode].join('-')
    const bytes=await readFile(join(folder,name+'.json'))
    files[name]=sha(bytes)
    const v:File=JSON.parse(bytes.toString())
    const {pin}=v
    assert.equal(v.edition,edition)
    assert.equal(v.version,version)
    assert.equal(v.mode,mode)
    assert.equal(v.manifest,manifest)
    assert.equal(v.split,split??=v.split)
    assert.equal(v.browser,browser??=v.browser)
    assert(v.complete&&v.rows.length===12)
    assert.equal(v.errors.length+v.outside.length,0)
    assert.equal(v.packages,edition==='pages'?0:10)
    if(!v.passed)passed=false
    const id=(r:Row)=>r.locale+'-'+r.choice
    const summariesFor=(choice:string)=>{
      const model=zero(),display=zero()
      const chosen=v.rows.filter(r=>r.choice===choice)
      assert.equal(chosen.length,6)
      const langs=[...collection.fleurs.locales]
      for(const locale of langs){
        const r=chosen.find(s=>s.locale===locale)
        assert(r)
        const signature=JSON.stringify([r.inputs,r.referenceHash])
        if(!speech.has(locale))speech.set(locale,signature)
        assert.equal(speech.get(locale),signature)
        assert.equal(r.source,'browser')
        assert(r.ended&&r.videoStopped&&r.shares===1)
        assert.equal(r.micRequests+r.gaps+r.duplicates+r.badLane+r.workersAfterStop,0)
        if(mode==='cpu')assert.equal(r.backend,'cpu')
        if(!r.firstBeforeStop||!r.voiceCount||!r.model.normalized.emitted||r.expired||
          Math.abs(r.driftMs)>=r.limitMs||r.choice==='manual'&&!r.correct)passed=false
        add(model,r.model.normalized.words)
        add(display,r.display.normalized.words)
        const old=earlier?.rows.find(s=>id(s)===id(r))
        if(old){
          assert.equal(old.model.normalized.words.n,r.model.normalized.words.n)
          const measure=(s:Row)=>({
            raw:rate(s.model.normalized.words),display:rate(s.display.normalized.words),
            ms:s.firstAsrMs,shutdown:s.stopMs,firstSpeaker:s.firstUIVoiceMs,voices:s.voiceCount,
            driftMs:s.driftMs,matched:!!s.correct,backend:s.backend
          })
          rows.push({edition,choice,locale,words:r.model.normalized.words.n,
            before:measure(old),after:measure(r)})
        }
      }
      return {version,pin,edition,choice,model,wer:rate(model),display,shown:rate(display),
        wrong:chosen.filter(r=>!r.correct).length,
        live:chosen.filter(r=>r.firstBeforeStop).length,
        maxAbsDrift:Math.max(...chosen.map(r=>Math.abs(r.driftMs)))}
    }
    for(const choice of ['auto','manual'])summaries.push(summariesFor(choice))
    earlier=v
  }
}
assert.equal(rows.length,24)
const description='Two consecutive FLEURS clips per language with 600 ms between them. Real browser tab playback. Source digests match. The browser may resample audio differently in each run. Word errors from this small repeated subset are diagnostic only. The main WER experiment remains separate.'
await writeFile(join(folder,tag+'-'+mode+'-report.json'),JSON.stringify({
  tag,browser,mode,manifest,split,description,files,passed,summaries,rows},null,2)+'\n',{flag:'wx'})
console.table(summaries.map(({pin,model,display,...small})=>small))
assert(passed,'Browser speech check failed. The complete comparison includes all observed failures.')
