// Run an unmodified packed npx build with a disposable home. The user opens
// the link in their usual browser. Do not attach to that browser or its tabs.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { scratch, button, browser } from '../harness.ts'
import { serve, prepare, site } from './host.ts'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
assert(!site && process.argv.includes('--interactive'))
const tmp = await scratch()
const host = await serve(tmp.dir)
try {
  const { context, page } = await browser(join(tmp.dir, 'setup'))
  try {
    await prepare(page, host)
    await button(page, 'Settings').click()
    const dialog = page.locator('dialog[open]')
    const docs = dialog.getByRole('switch', { name: 'Save documents locally', exact: true })
    if (await docs.isChecked()) {
      page.once('dialog', (d) => d.accept())
      await docs.click()
    }
    assert(!(await docs.isChecked()))
    assert(!(await dialog.getByRole('switch', { name: 'Keep recordings', exact: true }).isChecked()))
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await page.locator('.save-status.saved').waitFor()
  } finally {
    await context.close()
  }
  const settings = JSON.parse(await readFile(join(host.home, 'config.json'), 'utf8')).data
  assert(settings.speakers && !settings.saveDocuments && !settings.saveAudio)
  console.log(
    'READY for a manual browser test. Choose System audio in the input menu before recording.',
    host.url,
  )
  // Temporary local session, no permanent listener or user home.
  await delay(45 * 60000)
} finally {
  await host.close()
  await tmp.cleanup()
}
