// Real packed 0.2.0 -> 0.3.0 upgrade and two isolated rollback tests.
// No default user home, microphone, public registry or outside network.
import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {mkdir,readFile,writeFile,cp,readdir} from 'node:fs/promises'
import type {Page} from 'playwright'
import {browser,button,ready,scratch} from '../harness.ts'
import {registry} from '../registry.ts'
import {freePort,launcher,sha} from '../diarization/host.ts'
import {initialize,readHome,saveHome} from '../../cli/home.ts'
import {activeProfile,newId,createDocument,type Rule} from '../../shared/schema.ts'
import {readArchive} from '../../shared/transfer.ts'
import {storageVersion} from '../../shared/compatibility.ts'
import {setManualPair} from '../../shared/language-pair.ts'

const previous='0.2.0'
const tmp=await scratch()
const server=await registry(tmp.dir,previous)
const work=join(tmp.dir,'empty')
const home=server.env.VOXWORKS_HOME
const snapshot=join(tmp.dir,'older-copy')
const exported=join(tmp.dir,'voxworks-0.2.json')
const fixture=resolve('tests/speech/en-US.wav')
const sample=await readFile(fixture)
const clip=newId()
const sessionPort=await freePort()
const pulls=()=>server.requests.filter(r=>r.endsWith('.tgz'))
const rows:string[]=[]
let closed=false
let initial=''
async function create(){
  await initialize(home)
  const {revision,state:s}=await readHome(home)
  const p=activeProfile(s)
  p.name='Interview desk'
  const doc=createDocument('transcribe',p)
  const first=doc.sections[0]
  first.original=first.corrected='Dinosaurs'
  first.text='DinoLab'
  first.words=[{text:'Dinosaurs',start:0,end:1}]
  first.audioId=clip
  first.duration=1
  doc.title='Local sample'
  doc.duration=1
  doc.source='en-US.wav'
  doc.speakers=[{scope:doc.id,names:{s:'Rosa'},order:['s'],missed:0,
    turns:[{speaker:'s',start:0,end:1,source:'manual',manual:true}]}]
  initial=doc.id
  s.documents=[doc]
  s.templates=[{id:newId(),name:'Weekly review',kind:'debrief',prompts:['What changed?']}]
  Object.assign(s.settings,{workspace:'transcribe',active:{transcribe:doc.id},
    saveAudio:true,speakers:true,performance:'cpu',theme:'dark'})
  const fix:Rule={id:newId(),kind:'correction',from:'dinosaurs',to:'DinoLab',uses:1,modified:2,enabled:true}
  s.rules=[
    {...fix,id:newId(),kind:'personal',from:'city office',to:'City Office'},
    {...fix,id:newId(),kind:'corporate',from:'core system',to:'Core System'},fix]
  s.history=[{at:2,before:null,after:fix}]
  assert.equal(storageVersion(s),1)
  await writeFile(join(home,'recordings',clip+'.wav'),sample)
  await saveHome(home,revision,s)
}
async function inspect(dir:string,fromArchive=false){
  const {state:s,warnings}=await readHome(dir)
  assert.deepEqual(warnings,[])
  const doc=s.documents.find(d=>d.title==='Local sample')!
  assert(doc)
  assert.deepEqual(doc.speakers?.[0].names,{s:'Rosa'})
  assert.equal(doc.speakers![0].turns[0].manual,true)
  const first=doc.sections[0]
  assert.equal(first.original,'Dinosaurs')
  assert.equal(first.text,'DinoLab')
  assert.equal(first.words[0].end,1)
  assert(s.rules.some(r=>r.to==='DinoLab'&&r.enabled))
  assert(s.rules.some(r=>r.kind==='personal'&&r.to==='City Office'))
  assert(s.rules.some(r=>r.kind==='corporate'&&r.to==='Core System'))
  assert(s.profiles.some(p=>p.name==='Interview desk'))
  assert(s.templates.some(t=>t.prompts[0]==='What changed?'))
  assert(s.history.some(h=>h.after?.to==='DinoLab'))
  if(!fromArchive){
    assert.equal(doc.id,initial)
    assert.equal(s.settings.performance,'cpu')
    assert.equal(s.settings.theme,'dark')
    assert.equal(first.audioId,clip)
    assert.equal(sha(await readFile(join(dir,'recordings',clip+'.wav'))),sha(sample))
  }else{
    assert.equal(first.audioId,undefined)
    assert(!s.rules.some(r=>r.to==='ServiceNow'))
    assert.equal(storageVersion(s),1)
  }
  return s
}
async function addCue(){
  const {revision,state}=await readHome(home)
  const r:Rule={id:newId(),enabled:true,kind:'correction',from:'service now',
    to:'ServiceNow',near:'ticket',uses:0,modified:10}
  state.profiles[0]=setManualPair(state.profiles[0],true,'da-DK')
  state.rules.push(r)
  state.history.push({at:10,before:null,after:r})
  await saveHome(home,revision,state)
}
async function exercise(stage:string,dir:string,args:string[],run:(page:Page)=>Promise<void>){
  const same=dir===home
  const instance=await launcher({...server.env,VOXWORKS_HOME:dir},work,same?sessionPort:await freePort(),args)
  try{
    const {context,page,requests,errors}=await browser(join(tmp.dir,'profile-'+(same?'shared':stage)))
    try{
      await page.goto(instance.url)
      await ready(page)
      await run(page)
      assert.deepEqual(errors,[])
      assert.deepEqual(requests.filter(u=>/^https?:/.test(u)&&!u.startsWith(instance.url)),[])
      rows.push(stage)
    }finally{await context.close()}
  }finally{await instance.end()}
}
async function old(page:Page){
  await button(page,'Settings').click()
  assert.equal(await page.getByLabel('Recognition quality').count(),0)
  await button(page,'Close').click()
}
async function transfer(page:Page){
  await button(page,'Settings').click()
  const dialog=page.locator('dialog[open]')
  await dialog.locator('.command-list button').nth(3).click()
  await dialog.locator('input[accept*="json"]').waitFor({state:'attached'})
  return dialog
}
async function save(page:Page){
  await page.locator('.save-status.saved').waitFor({timeout:45000})
}
async function richer(page:Page){
  await button(page,'Settings').click()
  const quality=page.getByRole('combobox',{name:'Recognition quality'})
  assert.equal(await quality.inputValue(),'balanced')
  await quality.selectOption('precision')
  await button(page,'Close').click()
  await save(page)
  await button(page,'Transcribe').click()
  await page.locator('.editor-bar').getByRole('button',{name:'New document'}).click()
  await page.locator('input[type=file][accept*="audio"]').setInputFiles(fixture)
  await page.locator('.voice-row').filter({hasText:'DinoLab'}).first().waitFor({timeout:60000})
  await save(page)
}
async function exportCopy(page:Page){
  const dialog=await transfer(page)
  await dialog.locator('summary').filter({hasText:'0.2'}).click()
  const download=page.waitForEvent('download')
  await button(page,'Save a 0.2 copy').click()
  await (await download).saveAs(exported)
  const contents=await readFile(exported,'utf8')
  const portable=readArchive(contents)
  assert.equal(storageVersion(portable.data),1)
  assert.doesNotMatch(contents,/ServiceNow|audioId|evidence|quality|languagePair|autoFallback/)
}
async function importCopy(page:Page){
  const dialog=await transfer(page)
  await dialog.locator('input[accept*="json"]').setInputFiles(exported)
  // The Export button is the only primary action until file.text() and
  // the old app's schema validation finish. Wait for the actual import.
  await dialog.getByRole('button',{name:'Import now',exact:true}).click()
  await dialog.waitFor({state:'hidden'})
  await save(page)
}
try{
  assert.equal(server.version,'0.3.0')
  await mkdir(work)
  assert.equal(server.env.npm_config_ignore_scripts,'true')
  await create()
  await exercise('packed-0.2',home,['voxworks'],old)
  await inspect(home)
  const fetched=pulls()
  assert.equal(fetched.length,10)
  assert.deepEqual(await readdir(join(home,'models')),[])
  await cp(home,snapshot,{recursive:true,errorOnExist:true,force:false})
  server.promote()
  await exercise('upgrade',home,['voxworks'],richer)
  const now=await inspect(home)
  assert.equal(now.settings.quality,'precision')
  assert(now.documents.some(d=>d.id!==initial&&d.sections.some(s=>s.text.includes('DinoLab'))))
  const added=pulls().slice(fetched.length)
  assert.deepEqual(added,['voxworks/-/voxworks-0.3.0.tgz'])
  await addCue()
  const count=server.requests.length
  await server.close()
  closed=true
  await exercise('offline-restart',home,['--offline','voxworks'],exportCopy)
  const after=await inspect(home)
  assert(after.rules.some(r=>r.near==='ticket'&&r.to==='ServiceNow'))
  assert.equal(storageVersion(after),2)
  assert.equal(after.settings.quality,'precision')
  assert.deepEqual(after.profiles[0].languagePair,{enabled:true,side:'da',english:'en-GB'})
  const older=['--offline','voxworks@'+previous]
  await exercise('original-backup',snapshot,older,old)
  assert.equal(storageVersion(await inspect(snapshot)),1)
  const portable=join(tmp.dir,'portable')
  await exercise('portable-import',portable,older,importCopy)
  await inspect(portable,true)
  assert.deepEqual(await inspect(home),after)
  assert.equal(server.requests.length,count)
  assert.deepEqual(await readdir(join(home,'models')),[])
  const reused=server.packages.filter(p=>p.name!=='voxworks'&&fetched.includes(p.name+'/-/'+p.file))
  assert.equal(reused.length,9)
  const report={previous,candidate:server.version,
    versions:server.packages.filter(p=>p.name==='voxworks').map(p=>({version:p.version,integrity:p.integrity})),
    stages:rows,scripts:false,previousFetches:fetched,upgradeFetches:added,
    reused:reused.map(p=>p.name),bytesReused:reused.reduce((n,r)=>n+r.bytes,0),
    verified:['recording bytes','timestamp','two dictionaries','automatic correction','manual speaker',
      'template','profile','history','settings','conditional rule','manual language pair','separate portable rollback without audio',
      'original backup rollback with retained audio','no external runtime requests']}
  await mkdir('artifacts/paired',{recursive:true})
  await writeFile('artifacts/paired/upgrade.json',JSON.stringify(report,null,2)+'\n')
  console.log('PASS',report)
}finally{
  if(!closed)await server.close()
  await tmp.cleanup()
}
