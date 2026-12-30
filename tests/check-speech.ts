import assert from 'node:assert/strict'
import { AxeBuilder } from '@axe-core/playwright'
import type { Page } from 'playwright'
import { button, shot } from './harness.ts'

// Run inside an isolated test page with the same-origin release assets.
export async function checkSpeech(page: Page, source: string, exerciseVirtualMic = false) {
  const press = (s: string) => button(page, s).click()
  const document = page.locator('.writing')
  const before = await document.inputValue()
  await page.evaluate(() => {
    let called = 0
    const media = navigator.mediaDevices
    const get = media.getUserMedia.bind(media)
    media.getUserMedia = (a) => {
      called++
      return get(a)
    }
    Reflect.set(window, 'speechMicRequests', () => called)
  })
  const requests = () => page.evaluate(() => Reflect.get(window, 'speechMicRequests')())
  await page.getByRole('button', { name: /^Meeting setup\b/ }).click()
  await press('Soundcheck')
  assert(await button(page, 'Play sample').isEnabled())
  await press('Play sample')
  const rows = page.locator('.check-transcript')
  await rows.locator('em').filter({ hasText: /\p{L}/u }).first().waitFor({ timeout: 30000 })
  const partial = await rows.innerText()
  await button(page, 'Play sample').waitFor({ timeout: 60000 })
  const text = await rows.innerText()
  const languages = await rows.locator('b').allInnerTexts()
  console.log(source, text, languages)
  assert.match(text, /maskiner/i)
  assert.match(text, /machines/i)
  assert.match(languages.join(' '), /^DA.*EN/)
  assert.equal(await requests(), 0)
  await shot(page, 'soundcheck-' + source)
  const audit = async () => {
    const report = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    assert.deepEqual(
      report.violations.map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]),
      [],
    )
  }
  await audit()
  await page.setViewportSize({ width: 360, height: 800 })
  await shot(page, 'soundcheck-mobile-' + source)
  const dialog = page.locator('dialog')
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert((await page.locator('.check-tape .led i:visible').count()) > 0)
  assert(await rows.evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
  await press('Read aloud')
  await audit()
  await page.setViewportSize({ width: 1366, height: 768 })
  await shot(page, 'soundcheck-aloud-' + source)
  assert.equal(await requests(), 0)
  if (exerciseVirtualMic) {
    // This option requires an isolated browser launched with a WAV input.
    await press('Test microphone')
    await rows.filter({ hasText: /vigtig|verber/i }).waitFor({ timeout: 30000 })
    await dialog.getByRole('button', { name: 'Stop', exact: true }).click()
    await page.locator('.check-score').waitFor({ timeout: 30000 })
    assert.equal(await requests(), 1)
    await press('Test microphone')
    await dialog.getByRole('button', { name: 'Stop', exact: true }).waitFor()
    await page.keyboard.press('Escape')
  } else await press('Back')
  await press('Cancel')
  assert.equal(await document.inputValue(), before)
  return { partial, text, languages, sampleMicRequests: 0, documentUnchanged: true }
}
