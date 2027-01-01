import assert from 'node:assert/strict'
import { readFile, mkdir, writeFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { AxeBuilder } from '@axe-core/playwright'
import { initialize, readHome } from '../cli/home.ts'
import { createHost } from '../cli/server.ts'
import { rate, combine, wavBlob, waveSource } from '../shared/audio.ts'
import { activeDoc } from '../shared/schema.ts'
import { enabledDictionaries } from '../shared/vocabulary.ts'
import { checkSpeech } from './check-speech.ts'
import { browser, button, ready, shot, pages, scratch, listen, close } from './harness.ts'

// Only this isolated browser receives the fake microphone. No desk audio,
// Teams session, private vocabulary or developer home is used.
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
const fixture = join(tmp.dir, 'handover.wav')
const quiet = (t: number) => new Float32Array(t * rate)
async function phrase(name: string) {
  const src = await waveSource(new Blob([await readFile('tests/speech/' + name + '.wav')]))
  assert(src)
  const chunks = []
  for await (const chunk of src.chunks()) chunks.push(chunk)
  const clip = combine(chunks)
  const peak = clip.reduce((p, x) => Math.max(p, Math.abs(x)), 0)
  return clip.map((v) => (0.35 * v) / peak)
}
const first = await phrase('da-DK-2')
const second = await phrase('en-US')
const third = await phrase('da-DK')
await writeFile(
  fixture,
  new Uint8Array(
    await wavBlob([quiet(0.25), first, quiet(3.2), second, quiet(3.2), third, quiet(60)]).arrayBuffer(),
  ),
)
const { page, context, errors, requests } = await browser(join(tmp.dir, 'test'), fixture)
const press = (s: string) => button(page, s).click()
const on = (s: string) => page.getByRole('switch', { name: s, exact: true })
const editor = page.locator('.writing')
const saved = () => page.locator('.save-status.saved').waitFor()
const audit = async () => {
  const report = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  assert.deepEqual(
    report.violations.map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]),
    [],
  )
}
const suffix = site ? '-pages' : ''
const report: Record<string, unknown> = {}
try {
  await context.grantPermissions(['microphone'], { origin: new URL(url).origin })
  await page.goto(url)
  await ready(page)
  await press('Meeting setup')
  assert.equal(await on('Danish + English · Auto-switch · Beta').getAttribute('aria-checked'), 'false')
  await on('Danish + English · Auto-switch · Beta').click()
  await press('Select all')
  await press('Banking')
  await page.getByLabel('Language', { exact: true }).filter({ visible: true }).last().selectOption('da')
  await page.getByRole('searchbox').fill('realkredit')
  await press('Prioritise this term realkreditlån')
  await shot(page, 'vocab-browse')
  await audit()
  await press('Done')
  const field = page.getByLabel('Names and terms for this recording')
  assert.equal(await field.inputValue(), 'realkreditlån')
  await press('Pick from agenda or file')
  const paste = page.getByLabel('Paste names or agenda text')
  await paste.fill(
    'Attendees: Mette Østergaard <example@example.invalid>, Faisal Khan\nProject Nordlys · KYC, AML, Azure DevOps, FinOps, realkreditlån\nAgenda: payment initiation and cloud migration',
  )
  await press('Mette Østergaard')
  await press('Project Nordlys')
  await press('Azure DevOps')
  assert.equal(
    await page
      .locator('dialog')
      .getByRole('button', { name: /example|invalid/ })
      .count(),
    0,
  )
  await shot(page, 'vocab-agenda')
  await audit()
  await press('Done')
  assert.equal(await field.inputValue(), 'realkreditlån, Mette Østergaard, Project Nordlys, Azure DevOps')
  await press('Pick from agenda or file')
  assert.equal(await paste.inputValue(), '')
  await press('Cancel')
  await shot(page, 'vocab-setup')
  await audit()
  await page.setViewportSize({ width: 390, height: 844 })
  await shot(page, 'vocab-mobile')
  await audit()
  await page.setViewportSize({ width: 1366, height: 768 })
  await press('Save')
  await saved()
  await audit()
  if (site) {
    await page.locator('.record[aria-label*="Get speech model"]').click()
    await button(page, 'Record').waitFor({ timeout: 40000 })
    assert.equal(new Set(site.visits.filter((p) => p.includes('/models/'))).size, 2)
    await context.setOffline(true)
  }
  await page.locator('.deck-base').getByText('Model ready').waitFor()
  const seen: string[] = []
  await page.locator('.transport').evaluate((el) => {
    const log: string[] = []
    Reflect.set(window, 'languagesSeen', log)
    new MutationObserver(() => {
      const current = el.querySelector('.live > div span')?.textContent?.trim() ?? ''
      if (current && current !== log.at(-1)) log.push(current)
    }).observe(el, { childList: true, subtree: true, characterData: true })
  })
  await press('Record')
  const waitFor = async (q: string) => {
    await page.waitForFunction(
      (value) => document.querySelector<HTMLTextAreaElement>('.writing')?.value.toLowerCase().includes(value),
      q,
      { timeout: 55000 },
    )
    console.log(q, await page.locator('.deck time').innerText())
  }
  await waitFor('vigtig')
  await waitFor('dinosaurs')
  await page.setViewportSize({ width: 390, height: 844 })
  assert(await button(page, 'Lock to English').isVisible())
  await shot(page, 'vocab-live-mobile')
  await page.setViewportSize({ width: 1366, height: 768 })
  await waitFor('finland')
  await shot(page, 'vocab-live')
  await press('Pause')
  await press('Lock to English')
  assert.equal(await button(page, 'Lock to English').getAttribute('aria-pressed'), 'true')
  await press('Lock to Danish')
  await press('Auto · Beta')
  await press('Stop')
  await button(page, 'Record').waitFor({ timeout: 45000 })
  await saved()
  const transcript = await editor.inputValue()
  seen.push(...(await page.evaluate(() => Reflect.get(window, 'languagesSeen'))))
  console.log(transcript, seen)
  assert.match(transcript, /vigtig[\s\S]+dinosaurs[\s\S]+Finland/i)
  assert.equal(transcript.match(/dinosaurs/gi)?.length, 1)
  assert.match(seen.join(' '), /Dansk.*English.*Dansk/)
  Object.assign(report, { seen, transcript })
  if (!site) {
    const { state } = await readHome(dir)
    assert.equal(enabledDictionaries(state).size, 6)
    assert(!/Nordlys|Østergaard|Faisal|example@/i.test(JSON.stringify(state)))
    const words = activeDoc(state, 'dictate')!.sections[0].words
    const times = ['vigtig', 'dinosaurs', 'finland'].map(
      (term) => words.find((w) => w.text.toLowerCase().includes(term))!.start,
    )
    assert(
      times[0] < 6 && times[1] > 8 && times[1] < 15 && times[2] > 15 && times[2] < 23,
      JSON.stringify(times),
    )
    assert.deepEqual(await readdir(join(dir, 'recordings')), [])
    Object.assign(report, { times, audioStored: false })
  }
  await page.getByRole('button', { name: 'Meeting setup 6', exact: true }).click()
  assert.equal(await field.inputValue(), '')
  await press('Cancel')
  await page.reload()
  await ready(page)
  assert.equal(await editor.inputValue(), transcript)
  report.soundcheck = await checkSpeech(page, site ? 'pages' : 'loopback', !site)
  await saved()
  if (!site) {
    const { state } = await readHome(dir)
    assert.equal(activeDoc(state, 'dictate')!.sections[0].text, transcript)
    assert.deepEqual(await readdir(join(dir, 'recordings')), [])
  }
  await press('Lexicon')
  await page.locator('.vocab-open.full').waitFor()
  await audit()
  await page.getByRole('button', { name: /^Dictionaries\b/ }).click()
  await button(page, 'Deselect all').waitFor()
  assert.equal(await page.locator('dialog .vocab-grid').getByRole('switch', { checked: true }).count(), 6)
  await press('Deselect all')
  await press('Save')
  await saved()
  assert.deepEqual(errors, [])
  const outside = requests.filter((u) => /^https?:/.test(u) && !u.startsWith(url))
  assert.deepEqual(outside, [])
  Object.assign(report, { outside, configurationRetained: true, briefCleared: true, accessible: true })
  await mkdir('artifacts', { recursive: true })
  await writeFile('artifacts/international' + suffix + '.json', JSON.stringify(report, null, 2) + '\n')
} catch (error) {
  console.log(
    await editor.inputValue().catch(() => ''),
    await page.evaluate(() => Reflect.get(window, 'languagesSeen')).catch(() => []),
  )
  await shot(page, 'failure-international' + suffix)
  throw error
} finally {
  await context.close()
  await close(host)
  await site?.close()
  await tmp.cleanup()
}
