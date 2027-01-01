// Browser checks with an isolated home and local licensed fixture. The
// synthetic edit checks persistence only and is never a recognition result.
import assert from 'node:assert/strict'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {AxeBuilder} from '@axe-core/playwright'
import {button,executablePath,ready,scratch,shot} from '../harness.ts'
import {edition,prepare,serve,site,state,sha} from '../diarization/host.ts'
import {readArchive} from '../../shared/transfer.ts'
import {docSchema} from '../../shared/schema.ts'

const tmp=await scratch()
const host=await serve(tmp.dir)
const launch=await chromium.launch({
  executablePath,headless:true,
  args:['--disable-audio-output','--disable-background-networking','--disable-gpu']
})
const ctx=await launch.newContext({locale:'en-GB',viewport:{width:1366,height:850},acceptDownloads:true})
const page=await ctx.newPage()
const errors:string[]=[],outside=new Set<string>()
ctx.on('request',req=>{
  if(/^https?:/.test(req.url())&&!req.url().startsWith(host.url))outside.add(new URL(req.url()).origin)
})
page.on('pageerror',err=>errors.push(err.message))
page.setDefaultTimeout(20000)
const modal=page.locator('dialog[open]')
const field=(s:string)=>modal.getByLabel(s,{exact:true})
const press=(s:string)=>button(page,s).click()
const close=()=>modal.getByRole('button',{name:'Close',exact:true}).click()
const saved=()=>page.locator('.save-status.saved').waitFor()
const snap:string[]=[]
async function check(id:string){
  await shot(page,'quality-'+edition+'-'+id)
  const audit=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()
  assert.deepEqual(audit.violations.map(v=>[v.id,v.nodes[0].target,v.nodes[0].failureSummary]),[],id)
  assert(await page.evaluate(()=>document.body.scrollWidth<=innerWidth),'App overflow '+id)
  for(const area of [modal,page.locator('.qa-scroll'),page.locator('.qa-detail'),page.locator('.qa-toolbar')]){
    if(await area.isVisible()){
      const [width,box]=await area.evaluate(el=>[el.scrollWidth,el.clientWidth])
      assert(width<=box+1,'Internal overflow '+id+' '+width+'/'+box)
    }
  }
  snap.push(id)
}
async function choices(){
  await press('Settings')
  const quality=field('Recognition quality')
  assert.equal(await quality.inputValue(),'balanced')
  await quality.selectOption('live')
  await quality.selectOption('precision')
  await check('settings')
  await quality.selectOption('balanced')
  await close()
  await saved()
}
async function example(){
  await press('Try an offline example')
  await press('Run local test')
  const good=modal.locator('[data-trial=phase]')
  const gap=modal.locator('[data-trial=gap]')
  await good.waitFor({timeout:75000})
  const recovered=await good.locator('.trial-words').innerText()
  const left=await gap.locator('.trial-marked').innerText()
  assert.match(await good.locator('.trial-stamp').textContent()??'',/Words recovered/)
  assert.match(recovered,/maskiner|machines/i)
  assert.match(left,/missing audio/)
  assert(left.replace('missing audio','').trim().length>0)
  assert.equal(await modal.locator('audio').count(),2)
  assert(await modal.locator('audio').evaluateAll(els=>els.every(el=>(el as HTMLAudioElement).paused)))
  await check('example')
  await page.setViewportSize({width:390,height:844})
  await check('example-mobile')
  await page.setViewportSize({width:1366,height:850})
  await close()
  return {phaseRecovery:true,observedCutMarked:true,playedAutomatically:false,
    recoveredWords:recovered.trim().split(/\s+/).length,outputHash:sha(recovered+'\n'+left)}
}
async function agenda(){
  await press('Meeting setup')
  await press('Pick from agenda or file')
  const uploaded=modal.locator('input[accept*=".txt"]')
  const buffer=Buffer.from([
    'Term,Expansion','Nordlys,Internal project','Mette Østergaard,Participant',
    'ServiceNow,Ticket tracker','secret passcode 129094,Private','<script>alert(1)</script>,Never'
  ].join('\n'))
  await uploaded.setInputFiles({name:'agenda.csv',mimeType:'text/csv',buffer})
  await button(page,'Mette Østergaard').waitFor()
  assert.equal(await modal.getByRole('button',{name:/secret|script|passcode|alert/}).count(),0)
  await press('Nordlys')
  await check('agenda')
  await press('Done')
  const chosen=page.getByLabel('Names and terms for this recording')
  assert.equal(await chosen.inputValue(),'Nordlys')
  await chosen.fill('')
  await press('Save')
  await saved()
}
const name='English offline excerpt.wav'
async function doc(){
  await saved()
  const current=(await state(page,host.home)).find(d=>d.source===name)
  assert(current)
  return docSchema.parse(current)
}
async function exportDoc(){
  await press('Export')
  await field('Format').selectOption('json')
  const saved=page.waitForEvent('download')
  await modal.getByRole('button',{name:'Download',exact:true}).click()
  const file=await saved
  const out=readArchive(await readFile(await file.path(),'utf8'))
  await file.delete()
  return out.data.documents![0]
}
const detail=modal.locator('.qa-detail')
const passage=modal.locator('.qa-input textarea')
const selected=()=>modal.locator('.qa-list [aria-current]').textContent()
const rate=field('Playback speed')
const recording=async()=>{
  await press('Transcribe')
  const localDemo=await example()
  const buffer=await readFile('tests/speech/en-US.wav')
  await page.locator('input[accept*="audio"]').setInputFiles({name,mimeType:'audio/wav',buffer})
  await page.locator('.voice-row').filter({hasText:/dinosaurs/i}).first().waitFor({timeout:60000})
  const original=await doc()
  assert(original.speakers?.[0]?.turns.length)
  assert(!original.sections.some(s=>s.audioId))
  await press('Accuracy Lens')
  await detail.waitFor()
  const reason=field('Filter by reason')
  await reason.selectOption('meaning')
  await passage.waitFor()
  assert.match(await modal.locator('.qa-navigation time').innerText(),/^\d{2}:\d{2}:\d{2}$/)
  await reason.selectOption('negation')
  await detail.locator('.qa-reading').first().locator('mark').filter({hasText:/n['’]t|\bnot\b/i}).first().waitFor()
  await passage.waitFor()
  const start=await passage.inputValue()
  assert.match(start,/n['’]t|\bnot\b/i)
  await rate.selectOption('0.75')
  await press('Play passage')
  const audio=detail.locator('audio')
  await page.waitForFunction(()=>!!document.querySelector<HTMLAudioElement>('.qa-detail audio')?.currentTime)
  assert.equal(await audio.evaluate(e=>(e as HTMLAudioElement).playbackRate),.75)
  await audio.evaluate(e=>(e as HTMLAudioElement).pause())
  const recheck=detail.locator('.qa-check')
  await recheck.locator('summary').click()
  const work=recheck.locator('[role=status]')
  await press('Listen again locally')
  await work.filter({hasText:/agree|ready below|No clear reading/}).waitFor()
  assert.equal(await passage.inputValue(),start)
  await check('review')
  const notification=await work.innerText()
  await page.setViewportSize({width:390,height:844})
  await check('mobile')
  await page.setViewportSize({width:1366,height:850})
  const before=await selected()
  const synthetic=start+' (reviewed)'
  await passage.fill(synthetic)
  await reason.selectOption('all')
  const guard=modal.locator('.qa-guard')
  await guard.waitFor()
  assert.equal(await reason.inputValue(),'negation')
  await check('draft')
  await press('Keep editing')
  assert.equal(await passage.inputValue(),synthetic)
  assert(await passage.evaluate(e=>document.activeElement===e))
  await close()
  await guard.waitFor()
  await page.keyboard.press('Escape')
  await guard.waitFor({state:'hidden'})
  assert.equal(await passage.inputValue(),synthetic)
  await reason.selectOption('all')
  await press('Discard change')
  await reason.selectOption('negation')
  assert.equal(await passage.inputValue(),start)
  assert.equal(await rate.inputValue(),'0.75')
  await passage.fill(synthetic)
  await page.keyboard.press('Control+Enter')
  await modal.locator('.qa-switch button').last().click()
  await detail.waitFor()
  assert.equal(await passage.inputValue(),synthetic)
  assert.notEqual(await selected(),before)
  await check('reviewed')
  await close()
  const after=await doc()
  assert.deepEqual(after.speakers,original.speakers)
  assert.deepEqual(after.sections.map(s=>s.original),original.sections.map(s=>s.original))
  assert.deepEqual(after.sections.map(s=>s.words),original.sections.map(s=>s.words))
  assert(after.sections.some(s=>s.text.includes(synthetic)))
  const out=await exportDoc()
  assert.deepEqual(out.sections[0].evidence,after.sections[0].evidence)
  const response=await page.reload()
  if(site)assert(response?.fromServiceWorker())
  await ready(page)
  await press('Accuracy Lens')
  await modal.locator('.qa-switch button').last().click()
  await detail.locator('.qa-no-track').waitFor()
  assert.equal(await passage.inputValue(),synthetic)
  await check('audio-missing')
  await press('Undo revision')
  await modal.locator('.qa-switch button').first().click()
  assert.equal(await passage.inputValue(),start)
  await press('Confirm wording')
  await close()
  const decided=await doc()
  assert.equal(decided.sections[0].text,original.sections[0].text)
  assert(decided.sections.some(s=>s.evidence?.some(e=>e.state==='confirmed')))
  await page.locator('input[accept*="audio"]').setInputFiles({name,mimeType:'audio/wav',buffer})
  await page.locator('.transcript audio').first().waitFor({state:'attached'})
  await press('Accuracy Lens')
  await modal.locator('.qa-switch button').last().click()
  await button(page,'Play passage').waitFor()
  await close()
  return {input:sha(buffer),localDemo,speakers:original.speakers[0].order.length,localRetry:notification,
    words:original.sections.reduce((n,p)=>p.words.length+n,0),manualEdit:true,originalKept:true,
    checkedAtSpeed:.75,undo:true,attachedAgain:true,jsonExport:true}
}
try{
  await prepare(page,host,'all')
  await choices()
  await agenda()
  const result=await recording()
  await press('Settings')
  const settings=modal.getByRole('combobox')
  await settings.nth(1).selectOption('da-DK')
  await field('Genkendelseskvalitet').waitFor()
  await check('danish')
  await page.keyboard.press('Escape')
  await press('Gennemgang af genkendelse')
  await modal.locator('.qa-switch button').last().click()
  await check('danish-review')
  assert.deepEqual(errors,[])
  assert.deepEqual([...outside],[])
  const report={edition,site,pin:host.pin,fixture:'FLEURS, tests/speech/en-US.wav',snap,result,errors,external:[...outside]}
  await mkdir('artifacts/paired',{recursive:true})
  await writeFile(join('artifacts/paired','studio-'+edition+'.json'),JSON.stringify(report,null,2))
  console.log('PASS',report)
}finally{
  await ctx.close()
  await launch.close()
  await host.close()
  await tmp.cleanup()
}
