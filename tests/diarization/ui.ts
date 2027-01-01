// Real speech and UI controls only. Use excerpts already licensed for tests
// (see tests/speech/README.md). The names below are fictional correction examples.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { AxeBuilder } from '@axe-core/playwright'
import { closeTestBrowser, button, executablePath, ready, scratch, shot } from '../harness.ts'
import { combine, waveSource, wavBlob, rate } from '../../shared/audio.ts'
import { readArchive } from '../../shared/transfer.ts'
import { dest, edition, prepare, serve, site, state } from './host.ts'

const tmp = await scratch()
const host = await serve(tmp.dir)
const launch = await chromium.launch({
  executablePath,
  headless: true,
  args: ['--disable-audio-output', '--disable-background-networking', '--disable-gpu'],
})
const ctx = await launch.newContext({
  locale: 'en-GB',
  viewport: { width: 1366, height: 850 },
  acceptDownloads: true,
})
const page = await ctx.newPage()
const errors: string[] = [],
  external = new Set<string>()
ctx.on('request', (req) => {
  const url = req.url()
  if (/^https?:/.test(url) && !url.startsWith(host.url)) external.add(new URL(url).origin)
})
page.on('pageerror', (e) => errors.push(e.message))
page.setDefaultTimeout(15000)
const press = (s: string) => button(page, s).click()
const modal = page.locator('dialog[open]')
const field = (s: string) => modal.getByLabel(s, { exact: true })
const saved = () => page.locator('.save-status.saved').waitFor()
const rows = page.locator('article.voice-row')
const keys = page.locator('.voice-key')
const tags = rows.locator('button.voice-tag')
const list = page.locator('.voice-scroll')
const shots: string[] = []
const check = async (name: string) => {
  await shot(page, 'voice-' + edition + '-' + name)
  shots.push(name)
  const audit = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  assert.deepEqual(
    audit.violations.map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]),
    [],
    name,
  )
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth), 'Page overflow in ' + name)
  for (const area of [modal, list, page.locator('.conversation')])
    if (await area.isVisible()) {
      const size = await area.evaluate((el) => [el.className, el.scrollWidth, el.clientWidth] as const)
      assert(size[1] <= size[2] + 1, 'Internal overflow in ' + name + ' ' + size.join(' '))
    }
}
async function clip(file: string) {
  const audio = await waveSource(new Blob([await readFile('tests/speech/' + file + '.wav')]))
  assert(audio)
  const chunks = []
  for await (const chunk of audio.chunks()) chunks.push(chunk)
  return combine(chunks)
}
async function save() {
  await modal.getByRole('button', { name: 'Save', exact: true }).click()
  await modal.waitFor({ state: 'hidden' })
  await saved()
}
const labeled = (name: string) => tags.filter({ hasText: name })
async function exported(ext: string, labels = true) {
  await press('Export')
  await field('Format').selectOption(ext)
  if (ext !== 'json') {
    const toggle = field('Include speaker labels')
    assert.equal(await toggle.getAttribute('aria-checked'), 'true')
    if (!labels) await toggle.click()
  }
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    modal.getByRole('button', { name: 'Download', exact: true }).click(),
  ])
  const content = await readFile(await download.path(), 'utf8')
  await download.delete()
  return content
}
try {
  await prepare(page, host)
  await press('Transcribe')
  const a = await clip('en-US'),
    b = await clip('en-US-2')
  const gap = new Float32Array(2 * rate)
  const buffer = Buffer.from(await wavBlob([a, gap, b, gap, a, gap, b]).arrayBuffer())
  const name = 'Test excerpts.wav'
  await page.locator('input[type=file]').setInputFiles({ name, mimeType: 'audio/wav', buffer })
  await list.waitFor({ timeout: 90000 })
  const read = async () => {
    await saved()
    const doc = (await state(page, host.home)).find((d) => d.source === name)
    assert(doc?.speakers?.length)
    return { sheet: doc.speakers[0], text: doc.sections.map((s) => s.text).join(' ') }
  }
  const initial = await read()
  assert(initial.sheet.turns.length >= 3)
  assert((await rows.count()) >= 3)
  assert.equal(await page.locator('.voice-backend').first().getAttribute('data-backend'), 'cpu')
  assert.equal(await page.locator('.voice-strip svg path').count(), await keys.count())
  await check('conversation')
  await page.locator('.voice-backend .link').first().click()
  const detail = modal.locator('.speaker-performance')
  assert.match(await detail.innerText(), /Latest speaker analysis[\s\S]*CPU/)
  await detail.scrollIntoViewIfNeeded()
  await check('performance')
  await modal.getByRole('button', { name: 'Close', exact: true }).click()
  await press('Later turns')
  assert.equal(await rows.nth(1).getAttribute('data-chosen'), 'true')
  await press('Earlier turns')
  assert.equal(await rows.first().getAttribute('data-chosen'), 'true')
  const timeline = page.locator('.voice-strip input')
  await timeline.press('End')
  assert.equal(await rows.last().getAttribute('data-chosen'), 'true')
  await timeline.press('Home')
  await rows.last().locator('.voice-index button').click()
  await page.waitForFunction(
    () => Number(document.querySelector<HTMLAudioElement>('.player audio')?.currentTime) > 8,
  )
  await press('Pause')
  await keys
    .first()
    .getByRole('button', { name: /Rename throughout/ })
    .click()
  await field('Rename throughout').fill('Nora')
  await check('rename')
  await save()
  const named = await read()
  assert(Object.values(named.sheet.names).includes('Nora'))
  assert((await labeled('Nora').count()) >= 2, 'Rename should span repeated turns')
  const gapRow = rows.filter({ has: page.locator('button.voice-tag:enabled[title="Reassign this turn"]') })
  const unassigned = await gapRow.count()
  if (unassigned) {
    await gapRow.first().locator('.voice-tag').first().click()
    await field('Assign to').selectOption({ label: 'Nora' })
    await save()
    const amended = await read()
    assert.equal(amended.text, named.text)
    assert(amended.sheet.turns.some((t) => t.source === 'manual' && t.manual))
    assert.equal(await gapRow.count(), unassigned - 1)
    await press('Undo')
    await saved()
    assert.deepEqual(await read(), named)
  }
  await keys.first().getByRole('button').first().click()
  assert((await rows.count()) >= 2)
  assert((await rows.allTextContents()).every((t) => t.includes('Nora')))
  await page.locator('.voice-filters').getByRole('button', { name: 'All', exact: true }).click()
  await labeled('Nora').first().click()
  await field('Edit').selectOption('splitVoice')
  await field('Start new turn at').selectOption('2')
  await check('split')
  await save()
  const split = await read()
  assert.equal(split.sheet.order.length, named.sheet.order.length + 1)
  assert(split.sheet.turns.some((t) => t.manual))
  const newLabel = 'Speaker ' + split.sheet.order.length
  await labeled(newLabel).first().click()
  await field('Rename throughout').fill('Alex')
  await save()
  await labeled('Nora').last().click()
  await field('Edit').selectOption('changeVoice')
  await field('Assign to').selectOption({ label: 'Alex' })
  await save()
  assert((await labeled('Alex').count()) >= 2)
  await press('Settings')
  await field('Appearance').selectOption('dark')
  await modal.getByRole('button', { name: 'Close', exact: true }).click()
  await saved()
  await check('dark')
  await page.setViewportSize({ width: 360, height: 800 })
  await check('mobile')
  await labeled('Alex').first().click()
  await field('Edit').selectOption('mergeVoice')
  await field('Assign to').selectOption({ label: 'Nora' })
  await check('merge-mobile')
  await save()
  const result = await read()
  assert(!Object.values(result.sheet.names).includes('Alex'))
  assert.equal(await labeled('Alex').count(), 0)
  assert.equal(initial.text, result.text, 'Speaker edits changed words')
  assert(result.sheet.turns.every((t) => t.source === 'file'))
  await page.setViewportSize({ width: 1366, height: 850 })
  await press('Undo')
  await saved()
  const restored = await read()
  assert.equal(restored.text, initial.text)
  assert(Object.values(restored.sheet.names).includes('Alex'))
  assert((await labeled('Alex').count()) >= 2)
  await press('Redo')
  await saved()
  assert.deepEqual(await read(), result)
  await page.reload()
  await ready(page)
  if (site) assert.equal(await page.evaluate(() => navigator.onLine), false)
  await list.waitFor()
  assert.deepEqual(await read(), result)
  assert.equal(await page.locator('.player audio[src]').count(), 0)
  await press('Edit text')
  await page.locator('.segment').first().getByRole('button', { name: 'Edit', exact: true }).click()
  const editor = page.locator('.writing')
  await editor.fill((await editor.inputValue()) + ' DKKTEST')
  await page.locator('.segment').first().getByRole('button', { name: 'Done', exact: true }).click()
  await saved()
  await press('Conversation')
  const typed = rows.filter({ hasText: 'DKKTEST' })
  assert.match(await typed.innerText(), /Untimed text/)
  assert.equal(await typed.locator('time,button.voice-tag').count(), 0)
  for (const ext of ['txt', 'md', 'srt', 'vtt', 'json']) {
    const value = await exported(ext)
    assert.match(value, /Nora/)
    assert.doesNotMatch(value, /Alex/)
    if (ext === 'json') readArchive(value)
    else assert.doesNotMatch(await exported(ext, false), /Nora/)
    if (['srt', 'vtt'].includes(ext))
      assert.doesNotMatch(value, /DKKTEST/, 'Untimed text leaked into subtitles')
  }
  await press('Meeting review')
  const quotes = modal.locator('.quote')
  const quote = quotes.filter({ has: page.locator('.quote-source').filter({ hasText: 'Nora' }) }).first()
  await quote.getByRole('checkbox').check()
  const decision = quote.getByRole('combobox')
  assert.equal(await decision.inputValue(), 'quoteOnly')
  await decision.selectOption('reviewAction')
  assert(await button(page, 'Create note').isDisabled())
  assert.equal(await field('Confirmed owner').inputValue(), '')
  await field('Confirmed owner').fill('Operations')
  const other = modal.locator('.quote[data-selected=false]').first()
  await other.getByRole('checkbox').check()

  await modal
    .locator('.quote-confirm select')
    .filter({ has: page.locator('option:checked[value=quoteOnly]') })
    .selectOption('reviewDecision')
  await check('review')
  await press('Create note')
  await modal.waitFor({ state: 'hidden' })
  await saved()
  const note = await editor.inputValue()
  assert.match(note, /Nora/)
  assert.match(note, /Confirmed follow-up.*Confirmed owner.*Operations/)
  assert.match(note, /Confirmed decision/)
  assert.equal(await list.count(), 0, 'No cross-document speaker enrollment')
  assert.deepEqual(errors, [])
  assert.deepEqual([...external], [])
  await writeFile(
    join(dest, 'ui-' + edition + '.json'),
    JSON.stringify(
      {
        time: new Date().toISOString(),
        edition,
        pin: host.pin,
        offline: site,
        browser: launch.version(),
        accessibility: shots,
        turns: initial.sheet.turns.length,
        actions: [
          'inspect backend',
          'rename',
          ...(unassigned ? ['assign unlabelled words'] : []),
          'filter',
          'navigate',
          'play',
          'split',
          'reassign',
          'merge',
          'undo',
          'redo',
          'reload',
          'type',
          'exports',
          'confirm',
        ],
        errors,
        external: [...external],
      },
      null,
      2,
    ),
  )
  console.log(
    'PASS',
    edition,
    shots.length,
    'accessibility checks, speaker editing, playback, persistence, exports and confirmation',
  )
} catch (e) {
  await shot(page, 'voice-' + edition + '-failure')
  throw e
} finally {
  await closeTestBrowser(launch)
  await host.close()
  await tmp.cleanup()
}
