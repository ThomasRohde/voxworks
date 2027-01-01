// Offline playback through the browser's real own-tab sharing path.
// A unique chooser title limits capture to a test-owned page in a new profile.
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { AxeBuilder } from '@axe-core/playwright'
import { closeTestBrowser, button, executablePath, scratch, shot } from '../harness.ts'
import { dest, edition, prepare, serve, site, state, mode, disableGpu } from './host.ts'

const tmp = await scratch()
const host = await serve(tmp.dir)
const id = 'Voxworks controlled tab ' + randomUUID()
const edge = await chromium.launch({
  executablePath,
  headless: true,
  ignoreDefaultArgs: ['--mute-audio'],
  args: [
    '--disable-audio-output',
    '--disable-background-networking',
    '--auto-select-tab-capture-source-by-title=' + id,
    ...(disableGpu ? ['--disable-gpu'] : []),
  ],
})
const ctx = await edge.newContext({ locale: 'en-GB', viewport: { width: 1366, height: 850 } })
const page = await ctx.newPage()
const errors: string[] = [],
  external = new Set<string>()
ctx.setDefaultTimeout(45000)
ctx.on('request', (req) => {
  const url = req.url()
  if (/^https?:/.test(url) && !url.startsWith(host.url)) external.add(new URL(url).origin)
})
ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)))
page.on('pageerror', (e) => errors.push(e.message))
const press = (s: string) => button(page, s).click()
try {
  await ctx.addInitScript({ path: 'tests/diarization/observe.js' })
  await prepare(page, host, true)
  await press('Meeting setup')
  await page.getByRole('switch', { name: 'Danish + English · Auto-switch · Beta' }).click()
  await page.locator('dialog[open]').getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByLabel('Audio input', { exact: true }).selectOption('system')
  await shot(page, 'practice-guide-' + edition)
  assert((await page.locator('.share-guide').innerText()).includes('YouTube'))
  const [tab] = await Promise.all([
    ctx.waitForEvent('page'),
    page.getByRole('link', { name: 'Open practice tab' }).click(),
  ])
  const sample = button(tab, 'Play sample')
  await sample.waitFor({ timeout: 12000 }).catch(async (e) => {
    console.error(
      'Playback tab',
      tab.url(),
      errors,
      await tab.evaluate(() => ({
        state: document.readyState,
        ready: !!navigator.serviceWorker?.controller,
        title: document.title,
        content: document.body?.innerText.slice(0, 125),
        resources: performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname),
      })),
    )
    await shot(tab, 'practice-unavailable-' + edition)
    throw e
  })
  await tab.waitForFunction(() => !!document.querySelector<HTMLAudioElement>('audio')?.duration)
  assert.equal(await tab.title(), 'Voxworks · Practice tab')
  assert.equal(await tab.evaluate(() => window.opener), null)
  if (site) assert.equal(await tab.evaluate(() => navigator.onLine), false)
  for (const [width, height] of [
    [1366, 850],
    [360, 800],
  ]) {
    await tab.setViewportSize({ width, height })
    await shot(tab, 'practice-' + width + '-' + edition)
    const audit = await new AxeBuilder({ page: tab })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    assert.deepEqual(
      audit.violations.map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]),
      [],
    )
    assert(await tab.evaluate(() => document.body.scrollWidth <= innerWidth))
  }
  await tab.evaluate((name) => {
    document.title = name
  }, id)
  await page.bringToFront()
  await press('Record')
  await button(page, 'Pause').waitFor()
  await tab.bringToFront()
  await sample.click()
  await tab.waitForFunction(() => document.querySelector<HTMLAudioElement>('audio')?.currentTime! > 0.1)
  await page.bringToFront()
  await page.locator('.live-words').filter({ hasText: /\p{L}/u }).first().waitFor()
  await tab.waitForFunction(() => document.querySelector<HTMLAudioElement>('audio')?.ended)
  const onSource = await tab.evaluate(() => Reflect.get(window, 'measurements'))
  assert.equal(onSource.shareRequests + onSource.micRequests, 0)
  assert.equal(
    await tab.evaluate(() => performance.getEntriesByType('resource').some((e) => e.name.includes('/api/'))),
    false,
  )
  await press('Stop')
  await button(page, 'Record').waitFor()
  await page.locator('.save-status.saved').waitFor()
  const fallback = disableGpu && mode !== 'cpu'
  await shot(page, 'practice-result-' + edition + (fallback ? '-disabled' : ''))
  const status = page.locator('.voice-backend').first()
  const stats = JSON.parse((await status.getAttribute('data-stats'))!)
  assert.equal(stats.backend.mode, mode)
  if (disableGpu) {
    assert.equal(stats.backend.active, 'cpu')
    assert.equal(stats.gpuCalls + stats.gpuDispatches, 0)
    assert(stats.cpuCalls > 0)
    if (fallback) {
      assert(
        ['blocked', 'unsupported'].includes(stats.backend.reason),
        'Expected genuine GPU unavailability, saw ' + JSON.stringify(stats.backend),
      )
      assert.match(await status.innerText(), /WebGPU unavailable/)
    } else assert(!stats.backend.reason)
  }
  const events = await page.evaluate(() => Reflect.get(window, 'measurements'))
  assert.equal(events.micRequests, 0)
  assert.equal(events.shareRequests, 1)
  assert.equal(events.captured, 'browser')
  assert(events.videoEnded && (await page.evaluate(() => Reflect.get(window, 'ended')())))
  const doc = (await state(page, host.home)).find((d) => d.kind === 'dictate' && d.speakers?.length)
  assert(doc && !doc.sections[0].audioId)
  const sheet = doc.speakers![0]
  assert(sheet.turns.every((t) => t.source === 'shared' && t.surface === 'browser'))
  assert.match(await page.locator('.voice-scroll').innerText(), /Tab audio/)
  const labels = new Set(sheet.turns.map((t) => t.speaker).filter((s) => !s.endsWith('-unknown')))
  const text = doc.sections[0].text
  const report = {
    edition,
    mode,
    disableGpu,
    backend: stats.backend,
    gpuCalls: stats.gpuCalls,
    cpuCalls: stats.cpuCalls,
    offline: site,
    browser: edge.version(),
    pin: host.pin,
    completed: new Date().toISOString(),
    seconds: events.samples / 16000,
    speakerSeconds: events.through,
    mic: events.micRequests,
    tab: events.captured,
    da: /maskiner/i.test(text),
    en: /machines/i.test(text),
    firstWordMs: events.firstAsr,
    words: doc.sections[0].words.length,
    labels: labels.size,
    firstLabelMs: events.firstLabel,
    patches: events.patches,
    turns: sheet.turns.length,
    gaps: events.gaps,
    duplicates: events.duplicates,
    external: [...external],
    errors,
  }
  console.log(report)
  await writeFile(
    join(dest, 'practice-' + edition + '-' + mode + (fallback ? '-disabled' : '') + '.json'),
    JSON.stringify(report, null, 2),
  )
  assert(report.da && report.en, 'Both languages should be recognised')
  assert.equal(report.labels, 2)
  assert.equal(report.seconds, report.speakerSeconds)
  assert.equal(events.gaps + events.duplicates, 0)
  assert.deepEqual(errors, [])
  assert.equal(external.size, 0)
  console.log('PASS', edition, 'practice tab')
} catch (error) {
  await shot(page, 'practice-error-' + edition)
  throw error
} finally {
  await closeTestBrowser(edge)
  await host.close()
  await tmp.cleanup()
}
