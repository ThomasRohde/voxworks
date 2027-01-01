// Atomically swap the source directory of an isolated static test server.
// Both subpath builds are byte-for-byte distributions, without rewriting.
import assert from 'node:assert/strict'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

// The browser poller checks the immediate return value of its predicate.
// A Promise is truthy even if its eventual result is false. Poll the
// resolved boolean from evaluate before closing a persistent profile.
async function until(check:()=>Promise<boolean>, failure:string) {
  const end=performance.now()+60000
  let polls=0
  for (;;) {
    polls++
    if (await check()) return polls
    if (performance.now()>=end) throw Error(failure)
    await delay(100)
  }
}
import {browser,pages,scratch,button,ready} from '../harness.ts'
import {config,sha,state} from '../diarization/host.ts'
import main from '../../shared/assets.json' with {type:'json'}
import speakers from '../../shared/speaker-assets.json' with {type:'json'}
import {storageVersion} from '../../shared/compatibility.ts'

assert(process.argv[2],'Supply the path to the sealed 0.2.0 candidate')
const old=resolve(process.argv[2])
const snapshot=JSON.parse(await readFile(join(old,'snapshot.json'),'utf8'))
assert.equal(snapshot.version,'0.2.0')
let root=join(old,'dist')
assert.equal(sha(await readFile(join(root,'sw.js'))),snapshot.pin.pages)
const target=await readFile('dist/sw.js','utf8')
const entry=(await readFile('dist/index.html','utf8')).match(/index-[A-Za-z0-9_-]+[.]js/)?.[0]
assert(entry,'Missing packed static script')
const pin=sha(target)
assert.notEqual(pin,snapshot.pin.pages)
const rev=target.match(/const current = prefix \+ '([a-f0-9]{16})'/)?.[1]
assert(rev)
const tmp=await scratch()
const profile=join(tmp.dir,'browser')
const host=await pages(()=>root)
const visits=()=>host.visits.map(s=>s.slice(host.base.length))
const errors:string[]=[],external=new Set<string>()
let closed=false
async function start(offline=false){
  const session=await browser(profile)
  session.context.on('request',req=>{
    if(/^https?:/.test(req.url())&&new URL(req.url()).origin!==new URL(host.url).origin)
      external.add(new URL(req.url()).origin)
  })
  session.page.on('pageerror',err=>errors.push(err.message))
  session.page.setDefaultTimeout(45000)
  try{
    if(offline)await session.context.setOffline(true)
    const nav=await session.page.goto(host.url)
    if(offline)assert(nav?.fromServiceWorker())
    await ready(session.page)
    assert.equal(await session.page.evaluate(()=>crossOriginIsolated),false)
    return session
  }catch(e){await session.context.close();throw e}
}
const initial=await start()
const {context,page}=initial
let audio=''
let savedDocument:unknown
const version=async (p:typeof page)=>p.evaluate(()=>new Promise<number>((ok,fail)=>{
  const req=indexedDB.open('voxworks-v1:'+new URL('.',location.href).pathname)
  req.onsuccess=()=>{
    const db=req.result
    const get=db.transaction('studio').objectStore('studio').get('current')
    get.onsuccess=()=>{db.close();ok(get.result?.version)}
    get.onerror=()=>fail(get.error)
  }
  req.onerror=()=>fail(req.error)
}))
const report={previous:snapshot.pin.pages,candidate:pin,entry,installed:0,activated:0,
  before:[] as string[],assetsFetchedOnUpgrade:[] as string[],checks:[] as string[]}
try{
  try{
    for(const lang of ['fi-FI','lt-LT','da-DK','en-GB']){
      await page.getByLabel('Recognition language').selectOption(lang)
      await page.locator('.record[aria-label*="Get speech model"]').click()
      await button(page,'Record').waitFor()
    }
    await config(page,'cpu')
    await button(page,'Transcribe').click()
    await page.locator('input[accept*="audio"]').setInputFiles(resolve('tests/speech/en-US.wav'))
    await page.locator('.voice-row').filter({hasText:/dinosaurs/i}).first().waitFor()
    await page.locator('.save-status.saved').waitFor()
    const previous=(await state(page,'')).find(d=>d.source==='en-US.wav')!
    assert(previous?.speakers?.length&&previous.sections.some(s=>s.words.length))
    assert.equal(await version(page),1)
    savedDocument=previous
    audio=sha(JSON.stringify(previous))
    report.checks.push('0.2.0 generated transcript and speaker sheet')
    const before=await page.evaluate(()=>caches.keys())
    assert.equal(before.length,2)
    const expected=Object.values({...main.files,...speakers.files})
      .map(x=>x.file).filter(f=>f.startsWith('engine/')).sort()
    const byAsset=()=>visits().filter(x=>/^(?:engine|models)\//.test(x))
    report.before=byAsset()
    assert.deepEqual(report.before.filter(v=>v.startsWith('engine/')).sort(),expected)
    assert.equal(report.before.filter(v=>v.startsWith('models/')).length,4)
    const watch=await context.newPage()
    const outOfScope=new URL('/lifecycle.html',host.url).href
    await watch.route(outOfScope,r=>r.fulfill({contentType:'text/html',body:'<title>Activation</title>'}))
    await watch.goto(outOfScope)
    root=resolve('dist')
    await page.evaluate(async()=>{await (await navigator.serviceWorker.ready).update()})
    report.installed=await until(()=>page.evaluate(async()=>{
      const reg=await navigator.serviceWorker.ready
      return !reg.installing&&reg.waiting?.state==='installed'
    }),'The new shell did not finish installing')
    const pending=await page.evaluate(()=>caches.keys())
    assert(pending.some(n=>n.endsWith(rev)))
    assert(before.every(n=>pending.includes(n)))
    report.assetsFetchedOnUpgrade=byAsset().slice(report.before.length)
    assert.deepEqual(report.assetsFetchedOnUpgrade,[])
    report.checks.push('active 0.2.0 caches held','no transfer of installed engine or models')
    await host.close()
    closed=true
    await context.setOffline(true)
    await page.goto('about:blank')
    report.activated=await until(()=>watch.evaluate(async ({url,rev})=>{
      const reg=await navigator.serviceWorker.getRegistration(url)
      const names=await caches.keys()
      return !reg?.waiting&&!reg?.installing&&reg?.active?.state==='activated'&&
        names.length===2&&names.some(n=>n.endsWith(rev))
    },{url:host.url,rev}),'The new shell did not activate while offline')
    report.checks.push('activated 0.3.0 without network')
  }finally{await context.close()}
  for(const restart of [false,true]){
    const session=await start(true)
    try{
      const p=session.page
      assert.equal(await p.evaluate(()=>navigator.onLine),false)
      const active=await p.evaluate(async()=>({
        entries:Array.from(document.scripts,s=>s.src.split('/').at(-1)).filter(Boolean),
        names:await caches.keys()
      }))
      assert(active.entries.includes(entry),'Offline browser served a stale app')
      assert.equal(active.names.length,2)
      assert(active.names.some(n=>n.endsWith(rev)))
      const library=await state(p,'')
      const original=library.find(d=>d.source==='en-US.wav')!
      // A settings write revalidates the old document with the schema.
      // Compare every key, value and array position, including optional
      // fields. Object property insertion order can change on validation.
      assert.deepEqual(original,savedDocument)
      if(!restart)assert.equal(sha(JSON.stringify(original)),audio)
      assert.equal(storageVersion({documents:library}),1)
      assert.equal(await version(p),restart?2:1)
      await button(p,'Settings').click()
      const mode=p.getByRole('combobox',{name:'Recognition quality'})
      assert.equal(await mode.inputValue(),restart?'precision':'balanced')
      if(!restart)await mode.selectOption('precision')
      await p.locator('dialog[open]').getByRole('button',{name:'Close',exact:true}).click()
      await p.locator('.save-status.saved').waitFor()
      assert.equal(await version(p),2)
      if(restart){
        await button(p,'Dictate').click()
        for(const locale of ['sv-SE','fi-FI','nb-NO','lt-LT','da-DK','en-GB']){
          await p.getByLabel('Recognition language').selectOption(locale)
          await p.locator('.deck-base').getByText('Model ready').waitFor()
        }
      }
      report.checks.push(restart?'cold offline reset with six installed languages':'document and timeline preserved during upgrade')
      if(restart)report.checks.push('all document fields, ordered words and speaker turns after settings save')
    }finally{await session.context.close()}
  }
  assert.deepEqual(errors,[])
  assert.deepEqual([...external],[])
  await mkdir('artifacts/paired',{recursive:true})
  await writeFile('artifacts/paired/pages-update.json',JSON.stringify({...report,errors,external:[...external]},null,2))
  console.log('PASS',report)
}finally{
  if(!closed)await host.close()
  await tmp.cleanup()
}
