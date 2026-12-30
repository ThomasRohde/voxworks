import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { writeFile, mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { AxeBuilder } from '@axe-core/playwright'
import { browser, button, close, listen, pages, ready, scratch, shot } from './harness.ts'
import { initialize, readHome } from '../cli/home.ts'
import { createHost } from '../cli/server.ts'

const tmp = await scratch()
const dir = join(tmp.dir, 'home')
await initialize(dir)
const probe = createServer()
const port = await listen(probe)
await close(probe)
const host = createHost({ dir, dist: resolve('dist'), port, offline: true })
host.listen(port, '127.0.0.1')
const site = process.argv.includes('--pages') ? await pages() : undefined
const url = site?.url ?? 'http://127.0.0.1:' + port + '/'
const { context, page, errors, requests } = await browser(join(tmp.dir, 'Edge'))
const press = (s: string) => button(page, s).click()
const filter = (s: string) => page.locator('.quote-tabs').getByRole('button', { name: s }).click()
const saved = () => page.locator('.save-status.saved').waitFor()
const editor = page.locator('.writing')
const title = page.locator('.doc-title')
const dialog = page.locator('dialog[open]')
const box = dialog.getByRole('checkbox')
const find = dialog.getByRole('searchbox')
const screen = async (name: string) => {
  await shot(page, name + (site ? '-pages' : ''))
  const check = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  assert.deepEqual(
    check.violations.map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]),
    [],
  )
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert(
    await dialog
      .locator('.quote-tabs button')
      .evaluateAll((nodes) => nodes.every((el) => el.scrollWidth <= el.clientWidth + 1)),
  )
  assert(await button(page, 'Create note').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight))
}
const lines = [
  'Vi har ikke godkendt ændringen på 2,75 procent.',
  'We agreed to pilot the new API gateway in Aarhus.',
  'Mette will send the updated risk assessment by Friday.',
  'Hvem følger op på adgangen til Azure DevOps?',
  'Vi afventer svar fra sikkerhedsteamet.',
  'The first group includes 25 colleagues.',
  'Thank you for joining.',
]
const original = lines.join('\n')
const note = lines[0] + '\n\n' + lines[2]
const suffix = site ? '-pages' : ''
try {
  await page.goto(url)
  await ready(page)
  await title.fill('Project Nordlys')
  await editor.fill(original)
  await editor.blur()
  await saved()
  await press('Meeting review')
  await find.waitFor()
  assert.equal(await box.count(), lines.length)
  assert.equal(await dialog.locator('audio[src]').count(), 0)
  assert(await button(page, 'Create note').isDisabled())
  await filter('Figures')
  assert.equal(await box.count(), 2)
  await box.first().check()
  await filter('Follow-ups')
  await dialog.getByRole('checkbox', { name: lines[2] }).check()
  await filter('Decision cues')
  assert.equal(await box.count(), 2)
  await filter('Risks')
  assert.equal(await box.count(), 2)
  await filter('Questions')
  assert.equal(await box.count(), 1)
  await filter('Selected')
  assert.equal(await box.count(), 2)
  await filter('All')
  await find.fill('aZUrE')
  assert.equal(await box.count(), 1)
  await find.fill('Unknown')
  assert.equal(await box.count(), 0)
  await find.fill('')
  await screen('meeting-review')
  await page.setViewportSize({ width: 360, height: 800 })
  await screen('meeting-review-mobile')
  await page.setViewportSize({ width: 1366, height: 768 })
  await press('Create note')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await editor.inputValue(), note)
  assert.equal(await title.inputValue(), 'Meeting excerpts · Project Nordlys')
  await saved()
  await page.reload()
  await ready(page)
  assert.equal(await editor.inputValue(), note)
  await press('Documents')
  await dialog
    .locator('.library-item')
    .filter({ hasText: 'Project Nordlys', hasNotText: 'Meeting excerpts' })
    .click()
  assert.equal(await editor.inputValue(), original)
  await press('Transcribe')
  await page.getByLabel('Recognition language').selectOption('en-GB')
  await page.locator('.drop-zone input[type=file]').setInputFiles(resolve('tests/speech/en-US.wav'))
  await page.locator('.word').first().waitFor({ timeout: 45000 })
  await press('Meeting review')
  const excerpt = dialog.locator('.quote').filter({ hasText: /dinosaurs/i })
  await excerpt.getByRole('button', { name: /^Play 00:/ }).click()
  await page.waitForFunction(
    () => Number(document.querySelector<HTMLAudioElement>('dialog audio')?.currentTime) > 0.25,
  )
  await excerpt.getByRole('button', { name: /^Stop 00:/ }).click()
  assert.equal(await dialog.locator('audio').evaluate((el) => (el as HTMLAudioElement).paused), true)
  await excerpt.getByRole('checkbox').check()
  await screen('meeting-audio')
  await press('Create note')
  await editor.waitFor()
  const timed = await editor.inputValue()
  assert.match(timed, /^\[00:00:\d{2}\].+dinosaurs/i)
  await saved()
  if (!site) {
    const { state } = await readHome(dir)
    assert(state.documents.some((d) => d.sections[0].text === original))
    assert(state.documents.some((d) => d.sections[0].text === note))
    assert(state.documents.some((d) => d.sections[0].text === timed))
    assert(state.documents.some((d) => d.kind === 'transcribe' && d.sections[0].words.length))
  }
  assert.deepEqual(errors, [])
  const outside = requests.filter((u) => /^https?:/.test(u) && !u.startsWith(url))
  assert.deepEqual(outside, [])
  const report = {
    filters: 7,
    originalPreserved: true,
    notes: 2,
    timed,
    replayed: true,
    accessible: true,
    outside,
  }
  console.log(report)
  await mkdir('artifacts', { recursive: true })
  await writeFile('artifacts/meeting-review' + suffix + '.json', JSON.stringify(report, null, 2) + '\n')
} catch (error) {
  await shot(page, 'failure-review' + suffix)
  throw error
} finally {
  await context.close()
  await close(host)
  await site?.close()
  await tmp.cleanup()
}
