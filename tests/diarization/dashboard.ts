import { chromium } from 'playwright'
import { AxeBuilder } from '@axe-core/playwright'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { executablePath, shot } from '../harness.ts'

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--disable-gpu', '--disable-background-networking'],
})
const issues: string[] = []
try {
  const ctx = await browser.newContext({
    locale: 'en-GB',
    offline: true,
    viewport: { width: 1366, height: 900 },
  })
  const page = await ctx.newPage()
  ctx.on('request', (req) => {
    if (/^https?:/.test(req.url())) issues.push('External resource')
  })
  page.on('pageerror', (err) => issues.push(err.message))
  page.on('console', (message) => {
    if (message.type() === 'error') issues.push(message.text().slice(0, 200))
  })
  const path = resolve('artifacts/diarization/measurements.html')
  const raw = await readFile(path, 'utf8')
  assert(!raw.includes('https://') && !raw.includes('http://127.0.0.1'))
  await page.goto(pathToFileURL(path).href)
  assert.deepEqual(issues, [])
  const press = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const check = async (id: string) => {
    assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth + 1))
    const audit = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    assert.deepEqual(
      audit.violations.map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]),
      [],
    )
    assert.deepEqual(issues, [])
    await shot(page, 'results-' + id)
  }
  assert.equal(await page.locator('#items article').count(), 3)
  assert.equal(await page.locator('#bars .chartrow').count(), 12)
  assert.equal(await page.locator('#video tbody tr').count(), 2)
  assert.equal(await page.locator('#languages tbody tr').count(), 7)
  assert.equal(await page.locator('#controls tbody tr').count(), 2)
  assert.equal(await page.locator('#graph path').count(), 2)
  assert.equal(await page.locator('#samples tbody tr').count(), 93)
  assert.equal(await page.locator('#faults tbody tr').count(), 6)
  assert.equal(await page.locator('#pack-table tbody tr').count(), 10)
  await check('desktop')
  await press('Offline Pages')
  await page.locator('#source').selectOption('bilingual')
  assert.match(await page.locator('#source-note').innerText(), /Offline Pages.*languages/)
  await page.locator('#source').selectOption('panel')
  assert.match(await page.locator('#source-note').innerText(), /Offline Pages.*Simulated panel/)
  assert.equal(await page.locator('#items article').count(), 3)
  assert.equal(await page.locator('#recovery-edition').innerText(), 'Offline Pages')
  await press('First labels')
  assert.equal(await page.getByRole('button', { name: 'First labels' }).getAttribute('aria-pressed'), 'true')
  await page.locator('#duration').selectOption('sustained')
  assert.equal(await page.locator('#samples tbody tr').count(), 23)
  for (const key of ['rssMiB', 'queue', 'lag', 'driftMs', 'updates', 'privateMiB']) {
    await page.locator('#metric').selectOption(key)
    await page.locator('#point').press('Home')
    const first = await page.locator('#values').innerText()
    await page.locator('#point').press('End')
    assert.notEqual(await page.locator('#values').innerText(), first)
    assert(!/NaN|undefined|Infinity/.test(await page.locator('#graph').innerHTML()))
  }
  await page.locator('.plot').scrollIntoViewIfNeeded()
  await check('chart')
  await page.setViewportSize({ width: 360, height: 800 })
  await page.evaluate(() => {
    for (const panel of document.querySelectorAll('details')) panel.open = true
    scrollTo(0, 0)
  })
  await check('mobile')
  assert(!/NaN|undefined|Infinity/.test(await page.locator('body').innerText()))
  await ctx.close()
  console.log('PASS offline interactive report, both editions, comparisons, chart navigation and mobile')
} finally {
  await browser.close()
}
