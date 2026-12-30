import { browser, button, ready, shot, pages, scratch, liveEnglish } from './harness.ts'
import { AxeBuilder } from '@axe-core/playwright'
import { join, resolve } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { packAsset, packs, locales } from '../shared/languages.ts'
import { readArchive } from '../shared/transfer.ts'
import type { Page } from 'playwright'

const site = await pages()
const tmp = await scratch()
const results: Record<string, unknown> = {}
const scans: Record<string, unknown[]> = {}
const outside: string[] = []
const check = (requests: string[]) =>
  outside.push(...requests.filter((u) => /^https?:/.test(u) && !u.startsWith(site.url)))
async function accessible(page: Page, name: string) {
  const report = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  scans[name] = report.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    targets: v.nodes.map((n) => n.target),
    reason: v.nodes[0]?.failureSummary,
  }))
  console.log(name, JSON.stringify(scans[name]).slice(0, 1200))
}
async function download(page: Page, action: () => Promise<unknown>) {
  const [file] = await Promise.all([page.waitForEvent('download'), action()])
  return readFile(await file.path(), 'utf8')
}
const profile = join(tmp.dir, 'Edge')
async function firstUse() {
  const { page, context, requests, errors } = await browser(join(tmp.dir, 'FirstUse'))
  try {
    await page.addInitScript({
      content: `
      window.micRequests = 0
      navigator.mediaDevices.getUserMedia = async () => {
        window.micRequests++
        throw new DOMException('Denied', 'NotAllowedError')
      }
    `,
    })
    await page.goto(site.url)
    await ready(page)
    const prepare = page.locator('.record[aria-label*="Get speech model"]')
    await prepare.waitFor()
    assert(!requests.some((r) => r.includes('/models/')))
    site.inject.next = 'stall'
    await prepare.click()
    await page.waitForFunction(() => Number(document.querySelector('progress')?.value) > 0)
    await button(page, 'Cancel').click()
    await prepare.click()
    await button(page, 'Record').waitFor({ timeout: 30000 })
    assert.equal(await page.evaluate(() => Reflect.get(window, 'micRequests')), 0)
    await button(page, 'Transcribe').click()
    await page.getByLabel('Recognition language').selectOption('da-DK')
    await page
      .locator('.drop-zone')
      .getByText(/38\.3 MB/)
      .waitFor()
    await page.locator('input[type=file]').setInputFiles(resolve('tests/speech/da-DK.wav'))
    await page.locator('.word').first().waitFor({ timeout: 45000 })
    assert.match(await page.locator('.segments').innerText(), /Finland/)
    assert.equal(await page.locator('dialog[open]').count(), 0)
    assert.deepEqual(errors, [])
    results.firstUse = { cancel: true, microphoneRequests: 0, queuedFile: 'da-DK.wav' }
    console.log('verified direct first use, cancellation, no automatic microphone and queued file')
  } finally {
    check(requests)
    await context.close()
  }
}
async function beforeRestart() {
  const { page, context, requests, errors } = await browser(profile, 'tests/speech/en-US.wav')
  const press = (name: string) => button(page, name).click()
  const field = (label: string) => page.getByLabel(label, { exact: true })
  const dialog = page.locator('dialog[open]')
  const close = () => page.keyboard.press('Escape')
  const saved = () => page.locator('.save-status.saved').waitFor()
  const write = page.locator('.writing')
  const note =
    'The first pilot will run in Aarhus.\n\nWe agreed to test the Danish and Swedish interviews with the support team. Freja will collect their feedback on Friday.'
  const file = page.locator('.drop-zone input[type=file]')
  page.on('dialog', (d) => void d.accept())
  try {
    const time = performance.now()
    await page.goto(site.url)
    await ready(page)
    results.shellReadyMs = Math.round(performance.now() - time)
    results.browser = context.browser()?.version()
    results.base = site.base
    assert.equal(await page.evaluate(() => crossOriginIsolated), false)
    const cdp = await context.newCDPSession(page)
    const install = await cdp.send('Page.getInstallabilityErrors')
    assert.deepEqual(install.installabilityErrors, [])
    results.installability = install
    const mf = await page.evaluate(() =>
      fetch(document.querySelector<HTMLLinkElement>('link[rel=manifest]')!.href).then((r) => r.json()),
    )
    assert.equal(mf.display, 'standalone')
    assert.equal(new URL(mf.start_url, site.url).href, site.url)
    assert.equal(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL), site.url + 'sw.js')
    assert.equal(await button(page, 'Copilot').count(), 0)
    await accessible(page, 'dictate')
    await shot(page, 'welcome')
    await page.keyboard.press('Control+k')
    await page.locator('dialog input:focus').fill('Speech mod')
    await page.keyboard.press('Enter')
    const rows = page.locator('.pack')
    await rows.first().waitFor()
    assert.equal(await rows.count(), 4)
    assert(!site.visits.some((u) => u.includes('/models/')))
    const english = rows.filter({ hasText: 'English' })
    site.inject.next = 'stall'
    await english.getByRole('button', { name: 'Download' }).click()
    await page.waitForFunction(() => Number(document.querySelector('progress')?.value) > 0)
    await press('Cancel')
    await english.getByRole('button', { name: 'Download' }).waitFor()
    assert.equal(await english.locator('.green').count(), 0)
    site.inject.next = 'corrupt'
    await english.getByRole('button', { name: 'Download' }).click()
    await english.getByText(/verification failed/i).waitFor()
    site.inject.next = 'deny'
    await press('Retry')
    await english.getByText(/Could not load/i).waitFor()
    await press('Retry')
    await english.locator('.green').waitFor()
    await english.getByRole('button', { name: /Remove/ }).click()
    await english.getByRole('button', { name: 'Download' }).waitFor()
    const t = performance.now()
    await page.getByRole('button', { name: /Download all languages/ }).click()
    await page.locator('.pack .green').nth(3).waitFor({ timeout: 60000 })
    results.provisionMs = Math.round(performance.now() - t)
    results.received = site.delivered
    assert.deepEqual(
      site.delivered,
      Object.fromEntries(packs.map((p) => [packAsset(p).file, packAsset(p).size])),
    )
    await shot(page, 'packs')
    await accessible(page, 'models')
    await close()
    console.log('verified all packs, cancellation, corrupt download, blocked request and retry')
    await context.grantPermissions([], { origin: site.url })
    await press('Record')
    await page
      .locator('.toast')
      .filter({ hasText: /Allow microphone/ })
      .waitFor()
    await press('Close')
    await press('Settings')
    const picker = dialog.locator('select').nth(1)
    for (const locale of locales) {
      await picker.selectOption(locale)
      await page.waitForFunction((lang) => document.documentElement.lang === lang, locale)
      assert((await dialog.locator('h2').innerText()).length > 2)
    }
    await picker.selectOption('en-GB')
    await dialog.getByLabel('Document language').selectOption('da-DK')
    await dialog.getByLabel('Translate into').selectOption('lt-LT')
    await dialog.getByLabel('Recognition language').selectOption('fi-FI')
    await close()
    await page.locator('.profile').click()
    await field('New profile').fill('Northwind')
    await press('Create')
    assert.equal(await dialog.getByLabel('Translate into').inputValue(), 'lt-LT')
    await dialog.getByLabel('Recognition language').selectOption('en-GB')
    await dialog.getByLabel('Document language').selectOption('en-GB')
    await dialog.locator('.profile-choice').filter({ hasText: 'Personal' }).click()
    assert.equal(await dialog.getByLabel('Recognition language').inputValue(), 'fi-FI')
    await dialog.locator('.profile-choice').filter({ hasText: 'Northwind' }).click()
    await close()
    await press('New document')
    await field('Title').fill('Pilot review')
    await write.fill(note)
    await write.press('Control+z')
    assert.equal(await write.inputValue(), '')
    await write.press('Control+y')
    assert.equal(await write.inputValue(), note)
    await write.blur()
    await saved()
    await shot(page, 'studio')
    await press('Focus mode')
    assert.equal(await page.locator('aside').count(), 0)
    await page.keyboard.press('Escape')
    await press('Interview')
    await page.locator('.template-list button').first().waitFor()
    assert.equal(await page.locator('.template-list button').count(), 5)
    await page.getByText('Application discovery', { exact: true }).click()
    await write.fill('It routes requests from our service desk to the right product team.')
    await press('Next')
    await press('Skip')
    await write.fill('The Helsinki team uses it daily.')
    await press('Move up')
    await saved()
    await page.reload()
    await ready(page)
    assert.equal(await write.inputValue(), 'The Helsinki team uses it daily.')
    await page.locator('.deck-base').getByText('Model ready').waitFor()
    await shot(page, 'interview')
    await accessible(page, 'interview')
    await field('Section').selectOption('5')
    await write.fill('The team can use a manual queue for one day.')
    await press('Finish')
    const article = await page.locator('article').innerText()
    assert.match(article, /Helsinki/)
    assert.match(article, /manual queue/)
    await press('Edit')
    await press('Debrief')
    await page.locator('.template-list button').first().waitFor()
    assert.equal(await page.locator('.template-list button').count(), 6)
    await page.getByText('Architecture review', { exact: true }).click()
    await write.fill('Review offline use at our smaller offices.')
    await press('Next')
    await write.fill('Package the speech models with the application.')
    await page.locator('.rail').getByRole('button', { name: 'Templates' }).click()
    await press('Duplicate Meeting debrief')
    await field('Name').fill('Weekly handover')
    await field('One prompt per line').fill('What changed?\nWho needs to know?')
    await press('Save')
    const json = await download(page, () => press('Export Weekly handover'))
    assert.deepEqual(readArchive(json).data.templates?.[0].prompts, ['What changed?', 'Who needs to know?'])
    await press('Edit Weekly handover')
    await press('Delete')
    await press('Import and export')
    const upload = dialog.locator('input[type=file]')
    await upload.setInputFiles({
      name: 'invalid.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{}'),
    })
    await page.getByText(/valid Voxworks JSON/).waitFor()
    await press('Dismiss')
    await upload.setInputFiles({
      name: 'weekly.json',
      mimeType: 'application/json',
      buffer: Buffer.from(json),
    })
    await press('Import now')
    await page.locator('.rail').getByRole('button', { name: 'Templates' }).click()
    await dialog.getByText('Weekly handover', { exact: false }).first().waitFor()
    await close()
    console.log('verified profiles, locale controls, templates, interview resume and JSON roundtrip')
    await press('Lexicon')
    for (const [from, to] of [
      ['service now', 'ServiceNow'],
      ['di em en', 'DMN'],
      ['power bi', 'Power BI'],
      ['arkitektur forum', 'Arkitekturforum'],
    ]) {
      await press('New rule')
      await field('Recognised').fill(from)
      await field('Preferred spelling').fill(to)
      if (to === 'DMN') {
        await dialog.getByLabel('Category').selectOption('corporate')
        await dialog.getByRole('switch', { name: 'Use as a speech hint' }).click()
      }
      if (to === 'Arkitekturforum') await dialog.getByLabel('Language', { exact: true }).selectOption('da-DK')
      await press('Save')
    }
    await field('Test a phrase').fill('Open service now and forward the di em en report to power bi.')
    await page
      .locator('.lex-test .preview')
      .filter({ hasText: 'Open ServiceNow and forward the DMN report to Power BI.' })
      .waitFor()
    await field('Enabled service now').click()
    assert.match(await page.locator('.lex-test .preview').innerText(), /service now/)
    await press('Rule history')
    await dialog.getByRole('button', { name: 'Undo' }).first().click()
    assert.match(await page.locator('.lex-test .preview').innerText(), /ServiceNow/)
    await press('New rule')
    await field('Recognised').fill('Service now')
    await field('Preferred spelling').fill('Alternative')
    await dialog.getByText(/Also maps to/).waitFor()
    await press('Cancel')
    await saved()
    if (await page.locator('.toast').isVisible()) await page.locator('.toast button').click()
    await accessible(page, 'lexicon')
    await shot(page, 'lexicon')
    await press('Import and export')
    const full = readArchive(await download(page, () => press('Export')))
    assert.equal(full.data.rules?.length, 4)
    assert.equal(full.data.rules?.find((r) => r.to === 'DMN')?.hint, true)
    assert(full.data.templates?.find((t) => t.name === 'Weekly handover'))
    assert(full.data.documents?.find((d) => d.title === 'Pilot review'))
    await close()
    await press('Transcribe')
    await file.setInputFiles({
      name: 'error.mp3',
      mimeType: 'audio/mpeg',
      buffer: Buffer.from('unsupported'),
    })
    await page
      .locator('.toast')
      .filter({ hasText: /Cannot decode/ })
      .waitFor()
    await press('Close')
    await field('Recognition language').selectOption('auto')
    await file.setInputFiles(resolve('tests/speech/da-DK.wav'))
    await press('Cancel')
    await button(page, 'Choose file').waitFor()
    await file.setInputFiles(resolve('tests/speech/da-DK.wav'))
    await page.locator('.word').first().waitFor({ timeout: 30000 })
    assert.equal(await page.locator('.file-title > span:last-of-type').innerText(), 'da-DK')
    await field('Title').fill('Rejsen til Finland')
    await field('Document language').selectOption('da-DK')
    await page.locator('.word').first().focus()
    await page.keyboard.press('ArrowRight')
    assert(
      await page
        .locator('.word')
        .nth(1)
        .evaluate((el) => document.activeElement === el),
    )
    await page.locator('.word').nth(6).click()
    await page.locator('.current-word').first().waitFor()
    await press('Pause')
    assert(await page.locator('audio').evaluate((el: HTMLAudioElement) => el.currentTime > 0))
    await field('Seek').press('Home')
    await field('Seek').press('ArrowRight')
    assert(Number(await field('Seek').inputValue()) > 0)
    await press('Find and replace')
    await field('Search').fill('Finland')
    await field('Replace').fill('Suomi')
    await press('Replace all')
    assert.match(await page.locator('.segments').innerText(), /Suomi/)
    await press('Undo')
    await press('Find and replace')
    assert.match(await page.locator('.segments').innerText(), /Finland/)
    await press('Export')
    await field('Format').selectOption('srt')
    assert.match(
      await download(page, () => dialog.getByRole('button', { name: 'Download' }).click()),
      /00:00:0\d,\d{3} --> /,
    )
    await press('Settings')
    await field('Appearance').selectOption('dark')
    await close()
    await page.setViewportSize({ width: 1920, height: 1080 })
    await accessible(page, 'transcript-dark')
    await page.locator('.word').nth(5).click()
    await shot(page, 'transcript')
    await press('Pause')
    await page.locator('.status-button').click()
    await field('Offline mode').click()
    await close()
    await saved()
    await page.reload()
    await ready(page)
    assert.equal(await page.locator('.status-button').innerText(), 'Offline')
    await press('Speech models')
    await page.locator('.pack .green').nth(3).waitFor()
    await close()
    await page.getByRole('button', { name: /Reconnect original/ }).waitFor()
    await page.locator('.transcript input[type=file]').setInputFiles(resolve('tests/speech/da-DK.wav'))
    await page.locator('.word').first().waitFor()
    await press('Dictate')
    assert.equal(await write.inputValue(), note)
    await saved()
    await shot(page, 'studio-dark')
    await page.setViewportSize({ width: 390, height: 844 })
    await button(page, 'Menu').waitFor()
    await shot(page, 'mobile')
    assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
    await press('Menu')
    await dialog.getByRole('button', { name: 'Settings' }).click()
    await shot(page, 'mobile-settings')
    await close()
    assert.deepEqual(errors, [])
    console.log('verified detection, cancellation, playback, export and mobile')
  } catch (e) {
    await shot(page, 'browser-failure')
    console.error((await page.locator('body').innerText()).slice(-900))
    throw e
  } finally {
    check(requests)
    await context.close()
  }
}
async function afterRestart() {
  const { page, context, requests, errors } = await browser(
    profile,
    'tests/speech/en-US.wav',
    { width: 1240, height: 780 },
    1.5,
  )
  try {
    await context.setOffline(true)
    const response = await page.goto(site.url)
    assert(response?.fromServiceWorker())
    await ready(page)
    await page.locator('.deck-base').getByText('Model ready').waitFor()
    await page.getByText('Northwind', { exact: true }).first().waitFor()
    await shot(page, 'high-dpi')
    const live = await liveEnglish(page)
    assert.match(live.final, /many|people|dinosaurs/i)
    results.offlineLive = live
    await button(page, 'Transcribe').click()
    await page.locator('.editor-bar').getByRole('button', { name: 'New document' }).click()
    await page.getByLabel('Recognition language').selectOption('fi-FI')
    await page.locator('input[type=file]').setInputFiles(resolve('tests/speech/fi-FI.wav'))
    await page.locator('.word').first().waitFor({ timeout: 30000 })
    const transcript = await page.locator('.segments').innerText()
    assert.match(transcript, /Hongkong/i)
    results.offlineRecognition = transcript
    results.fromServiceWorker = response?.fromServiceWorker()
    assert.deepEqual(errors, [])
    console.log('offline cold Edge restart with server stopped', transcript)
  } catch (e) {
    await shot(page, 'restart-failure')
    throw e
  } finally {
    check(requests)
    await context.close()
  }
}
let closed = false
try {
  await beforeRestart()
  await firstUse()
  await site.close()
  closed = true
  await afterRestart()
  assert.deepEqual(outside, [])
  results.requestsOutsideOrigin = outside
  results.axe = scans
  await mkdir('artifacts', { recursive: true })
  await writeFile('artifacts/browser.json', JSON.stringify(results, null, 2))
  assert.equal(Object.values(scans).flat().length, 0, 'Review axe findings in artifacts/browser.json')
} finally {
  if (!closed) await site.close()
  await tmp.cleanup()
}
