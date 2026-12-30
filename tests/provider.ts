import { browser, button, ready, shot, scratch, listen, close } from './harness.ts'
import { join, resolve } from 'node:path'
import { initialize } from '../cli/home.ts'
import { provider } from '../cli/provider.ts'
import { createHost, type External } from '../cli/server.ts'
import { createServer } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { AxeBuilder } from '@axe-core/playwright'

const tmp = await scratch()
const dir = join(tmp.dir, 'home')
await initialize(dir)
process.env.VOXWORKS_HOME = dir
process.env.VOXWORKS_COPILOT_DIR = join(tmp.dir, 'absent')
const probe = createServer()
const port = await listen(probe)
await close(probe)
const selected = 'We use serveNow and powerBee.'
const original = 'Private heading. ' + selected + ' Keep this local.'
const account = { account: 'test-writer', host: 'github.com', auth: 'gh-cli' }
const model = { id: 'review-fixture', provider: 'copilot', multiplier: 1 }
const requestsToAdapter: { route: string; input: unknown }[] = []
let mode = 'absent'
let aborted = false
const external: External = async (route, input, signal) => {
  requestsToAdapter.push({ route, input })
  if (mode === 'absent') return provider(route, input, signal)
  if (mode === 'denied') throw new Error('copilotDenied')
  if (mode === 'account') throw new Error('accountMismatch')
  if (mode === 'model') throw new Error('modelMismatch')
  if (mode === 'blocked') throw new Error('copilotFailed')
  if (mode === 'stall')
    return new Promise((_, fail) =>
      signal.addEventListener(
        'abort',
        () => {
          aborted = true
          fail(new Error('aborted'))
        },
        { once: true },
      ),
    )
  if (route.endsWith('status')) return { ...account, models: [model] }
  if ((input as { action: string }).action === 'populate')
    return { text: JSON.stringify(['Weekly briefing', 'Local pilot', 'Agreed', 'Review today', '']) }
  return { text: 'We use ServiceNow and PowerBI.' }
}
const server = createHost({ dir, dist: resolve('dist'), port, offline: false, external })
server.listen(port, '127.0.0.1')
await once(server, 'listening')
const { context, page, errors, requests } = await browser(join(tmp.dir, 'profile'))
const click = (s: string) => button(page, s).click()
const dialog = page.locator('dialog[open]')
const field = (label: string) => dialog.getByLabel(label, { exact: true })
const editor = page.locator('.writing')
const url = 'http://127.0.0.1:' + port + '/'
const begin = async () => {
  await editor.focus()
  await editor.evaluate((e: HTMLTextAreaElement, text: string) => {
    const a = e.value.indexOf(text)
    e.setSelectionRange(a, a + text.length)
  }, selected)
  await page.keyboard.press('Tab')
  await click('Copilot')
}
const status = () => click('Check Copilot access')
const send = () => click('Send to Copilot')
const dismiss = () => page.keyboard.press('Escape')
try {
  await page.goto(url)
  await ready(page)
  await editor.fill(original)
  await begin()
  assert.equal(requestsToAdapter.length, 0)
  await status()
  await dialog.getByText(/Optional SDK missing/).waitFor()
  mode = 'denied'
  await status()
  await dialog.getByText(/Copilot access denied/).waitFor()
  mode = 'fixture'
  await status()
  await dialog.locator('.outbound').waitFor()
  assert.equal(await dialog.locator('.outbound').textContent(), selected)
  assert(await button(page, 'Send to Copilot').isDisabled())
  assert.equal(await field('Action').locator('option').count(), 11)
  await field('Model').selectOption(model.id)
  await field('Action').selectOption('terms')
  await click('Cancel')
  assert(
    requestsToAdapter.every(
      (r) => r.route.endsWith('status') && JSON.stringify(r.input) === '{"confirmed":true}',
    ),
  )
  assert.equal(await editor.inputValue(), original)
  await begin()
  await status()
  await field('Model').selectOption(model.id)
  await field('Action').selectOption('terms')
  mode = 'account'
  await send()
  await dialog.getByText(/account changed/).waitFor()
  mode = 'model'
  await send()
  await dialog.getByText(/model or provider changed/).waitFor()
  mode = 'blocked'
  await send()
  await dialog.getByText(/Copilot unavailable/).waitFor()
  mode = 'fixture'
  await send()
  await dialog.locator('.review-row').first().waitFor()
  assert.deepEqual(requestsToAdapter.at(-1)?.input, {
    ...account,
    confirmed: true,
    text: selected,
    action: 'terms',
    target: 'da-DK',
    model: model.id,
    provider: model.provider,
  })
  assert.equal(await dialog.locator('.review-row').count(), 2)
  assert.equal(await editor.inputValue(), original)
  await click('Reject all')
  assert.equal(await editor.inputValue(), original)
  await begin()
  await status()
  await field('Model').selectOption(model.id)
  await send()
  await dialog.getByRole('button', { name: 'Accept', exact: true }).first().click()
  await dialog.getByRole('button', { name: 'Reject', exact: true }).last().click()
  await shot(page, 'copilot-review')
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  await click('Apply changes')
  assert.equal(await editor.inputValue(), original.replace('serveNow', 'ServiceNow'))
  await click('Undo')
  assert.equal(await editor.inputValue(), original)
  await begin()
  await status()
  await send()
  await dialog.locator('.review-row textarea').last().fill('Power BI')
  await click('Accept all')
  await dialog.getByRole('checkbox').first().check()
  await click('Apply changes')
  await field('Scope').selectOption('global')
  await click('Save')
  assert.equal(
    await editor.inputValue(),
    original.replace('serveNow', 'ServiceNow').replace('powerBee', 'Power BI'),
  )
  await click('Correction lens')
  await dialog.getByText('Copilot', { exact: true }).waitFor()
  await dismiss()
  await click('Undo')
  assert.equal(await editor.inputValue(), original)
  await begin()
  await status()
  await dialog.locator('.outbound').waitFor()
  mode = 'stall'
  await send()
  await dialog.locator('.spin').waitFor()
  for (let n = 0; n < 40 && !requestsToAdapter.at(-1)?.route.endsWith('propose'); n++)
    await new Promise((resolve) => setTimeout(resolve, 50))
  await dismiss()
  for (let n = 0; n < 40 && !aborted; n++) await new Promise((resolve) => setTimeout(resolve, 50))
  assert(aborted)
  mode = 'fixture'
  await click('Debrief')
  await page.getByText('Meeting debrief', { exact: true }).click()
  await editor.fill('Weekly briefing on our local pilot. We agreed to review today.')
  await click('Next')
  await editor.fill('Keep this answer private.')
  await click('Back')
  await click('Copilot')
  await status()
  await field('Action').selectOption('populate')
  const content = await dialog.locator('.outbound').innerText()
  assert.equal(JSON.parse(content).prompts.length, 5)
  assert(!content.includes('Keep this answer private.'))
  await send()
  await click('Accept all')
  await dialog.getByRole('button', { name: 'Reject', exact: true }).nth(1).click()
  await click('Apply changes')
  assert.equal(await editor.inputValue(), 'Weekly briefing')
  await click('Next')
  assert.equal(await editor.inputValue(), 'Keep this answer private.')
  await click('Undo')
  await click('Back')
  assert.match(await editor.inputValue(), /agreed to review today/)
  await click('Settings')
  await field('Offline mode').click()
  await dismiss()
  await page.locator('.save-status.saved').waitFor()
  const before = requestsToAdapter.length
  await click('Copilot')
  await dialog.getByText(/Offline mode blocks/).waitFor()
  assert.equal(await button(page, 'Check Copilot access').count(), 0)
  assert.equal(before, requestsToAdapter.length)
  assert.deepEqual(errors, [])
  assert(!requests.some((r) => r.startsWith('http') && !r.startsWith(url)))
  const violations = axe.violations.map((v) => [
    v.id,
    v.nodes.map((n) => n.target),
    v.nodes[0]?.failureSummary,
  ])
  const report = {
    liveInference: false,
    simulation: 'In-process deterministic adapter except for absent SDK',
    denied: true,
    cancelled: aborted,
    selectionOnly: true,
    identityChange: true,
    modelChange: true,
    offline: true,
    review: 'accept / reject / edit / apply / remember / undo',
    violations,
  }
  await mkdir('artifacts', { recursive: true })
  await writeFile('artifacts/provider.json', JSON.stringify(report, null, 2))
  console.log(report)
  assert.deepEqual(violations, [])
} catch (e) {
  console.error((await dialog.allInnerTexts()).join(' ').slice(-800))
  await shot(page, 'provider-failure')
  throw e
} finally {
  await context.close()
  await close(server)
  await tmp.cleanup()
}
