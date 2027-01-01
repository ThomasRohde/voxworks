// Test the final generated document with Chromium completely offline.
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import {AxeBuilder} from '@axe-core/playwright'
import {executablePath,shot} from '../harness.ts'

const screens:string[]=[]
const target=resolve(process.argv[2]??'artifacts/paired/recognition.html')
const digest=()=>readFile(target).then(bytes=>createHash('sha256').update(bytes).digest('hex'))
const hash=await digest()
const browser=await chromium.launch({executablePath,headless:true,args:['--disable-gpu','--disable-background-networking']})
const context=await browser.newContext({offline:true,viewport:{width:1366,height:970}})
const page=await context.newPage()
const errors:string[]=[],outside:string[]=[]
page.on('pageerror',err=>errors.push(err.message))
context.on('request',req=>{if(/^https?:/.test(req.url()))outside.push(new URL(req.url()).origin)})
page.setDefaultTimeout(10000)
async function check(id:string){
  assert(await page.evaluate(()=>document.body.scrollWidth<=innerWidth))
  assert(!/NaN|undefined|Infinity/.test(await page.locator('body').innerText()))
  const audit=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze()
  assert.deepEqual(audit.violations.map(v=>[v.id,v.nodes[0].target,v.nodes[0].failureSummary]),[])
  await shot(page,'study-'+id)
  screens.push(id)
}
try{
  await page.goto(pathToFileURL(target).href)
  await page.locator('#rows button').first().waitFor()
  const n=await page.locator('#rows button').count()
  assert(n>0)
  await check('main')
  for(const name of ['mode','quality','layer','score','mean']){
    const select=page.locator('#'+name)
    const length=await select.locator('option').count()
    for(let i=0;i<length;i++){
      await select.selectOption({index:i})
      assert.equal(await page.locator('#rows button').count(),n)
      assert.equal(await page.locator('#rows [aria-pressed=true]').count(),1)
      assert.equal(await page.locator('#counts tr').count(),5)
    }
  }
  for(const b of await page.locator('#rows button').all()){
    await b.click()
    assert.equal(await b.getAttribute('aria-pressed'),'true')
    assert((await page.locator('#detail').innerText()).includes((await b.locator('.language').innerText()).split('\n')[0]))
  }
  const modes=await page.locator('#mode option').evaluateAll(nodes=>nodes.map(el=>(el as HTMLOptionElement).value))
  if(modes.includes('auto')&&modes.includes('manual')){
    assert(await page.locator('#settings').isVisible())
    assert.equal(await page.locator('#settings-body tr').count(),modes.length)
    await page.locator('#settings').scrollIntoViewIfNeeded()
    await check('settings')
  }else assert(!(await page.locator('#settings').isVisible()))
  if(await page.locator('#focus').isVisible()){
    const data=await page.locator('#counts').innerText()
    for(const filter of ['sound','meaning','all']){
      await page.locator('#focus').selectOption(filter)
      if(filter!=='all')assert.match(await page.locator('#limits').innerText(),/Filters overlap/)
      assert.equal(await page.locator('#counts').innerText(),data)
      assert(!/NaN|undefined|Infinity/.test(await page.locator('#review').innerText()))
    }
  }
  await page.locator('summary').first().click()
  await page.locator('summary').last().click()
  await check('detail')
  for(const width of [980,775,390,320]){
    await page.setViewportSize({width,height:844})
    await check('screen-'+width)
  }
  assert.deepEqual(outside,[])
  assert.deepEqual(errors,[])
  assert.equal(hash,await digest())
  await mkdir('artifacts/paired',{recursive:true})
  await writeFile('artifacts/paired/chart-ui.json',JSON.stringify({hash,n,screens,errors,outside,engine:browser.version()},null,2)+'\n')
  console.log('PASS offline study report',n,'language rows')
}finally{
  await context.close()
  await browser.close()
}
