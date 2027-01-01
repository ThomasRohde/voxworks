// Import multiple takes without navigation. Compare browser targets with
// worker handles to distinguish shutdown delays from retained test handles.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { closeTestBrowser, button, executablePath, scratch } from '../harness.ts'
import { serve, prepare, config, resources, edition, dest, site, mode, disableGpu } from './host.ts'

const tmp = await scratch()
const host = await serve(tmp.dir)
const launch = await chromium.launch({
  executablePath,
  headless: true,
  args: [
    '--disable-audio-output',
    '--disable-background-networking',
    ...(disableGpu ? ['--disable-gpu'] : []),
  ],
})
try {
  const page = await launch.newPage({ locale: 'en-GB', viewport: { width: 1366, height: 850 } })
  const cdp = await launch.newBrowserCDPSession()
  const records = []
  const outside: string[] = [],
    errors: string[] = []
  page.context().on('request', (req) => {
    const url = req.url()
    if (/^https?:/.test(url) && !url.startsWith(host.url)) outside.push(new URL(url).origin)
  })
  page.on('pageerror', (e) => errors.push(e.message))
  await prepare(page, host)
  const snapshots: Record<string, unknown>[] = []
  const snapshot = async (label: string) => {
    const workers = page.workers().map((w) => w.url().split('/').pop())
    const targets = (await cdp.send('Target.getTargets')).targetInfos
      .filter((t) => t.type === 'worker')
      .map((t) => t.url.split('/').pop())
    const mem = await resources(cdp)
    const result = { label, workers, targets, privateMiB: mem.privateMiB, rssMiB: mem.rssMiB }
    console.log(JSON.stringify(result))
    snapshots.push(result)
    return result
  }
  const created: string[] = [],
    closed: string[] = []
  page.on('worker', (worker) => {
    const file = worker.url().split('/').pop()!
    created.push(file)
    worker.on('close', () => closed.push(file))
  })
  await snapshot('ready')
  for (const [i, choice] of ([mode, 'cpu', mode] as const).entries()) {
    await button(page, 'Dictate').click()
    await config(page, choice)
    await button(page, 'Transcribe').click()
    if (await page.locator('.editor-bar').count())
      await page.locator('.editor-bar').getByRole('button', { name: 'New document' }).click()
    await page.getByLabel('Recognition language').selectOption('en-GB')
    const start = created.length
    await Promise.all([
      page.waitForEvent('worker', { timeout: 7500 }),
      page.locator('input[type=file]').setInputFiles('tests/speech/en-US.wav'),
    ])
    await snapshot('in-flight ' + i)
    await page.locator('.transcript').waitFor({ timeout: 60000 })
    await page.locator('.save-status.saved').waitFor()
    await page.locator('.voice-row').filter({ hasText: 'dinosaurs' }).first().waitFor()
    const first = await snapshot('stop ' + i)
    let last = first
    if (last.workers.length || last.targets.length) {
      await delay(4000)
      last = await snapshot('settled ' + i)
    }
    const names = created.slice(start)
    assert(names.some((w) => w.includes('speaker-worker')))
    if (choice === 'cpu') assert(!names.some((w) => w.includes('gpu-worker')))
    records.push({ i, choice, names, remaining: last })
  }
  const report = {
    edition,
    mode,
    pin: host.pin,
    offline: site,
    browser: launch.version(),
    created,
    closed,
    records,
    snapshots,
    errors,
    external: outside,
  }
  await writeFile(join(dest, 'cycles-' + edition + '-' + mode + '.json'), JSON.stringify(report, null, 2))
  assert.deepEqual(errors, [])
  assert.deepEqual(outside, [])
  assert(records.every((r) => !r.remaining.targets.length))
  assert.deepEqual(created.slice().sort(), closed.slice().sort())
  console.log('PASS', edition, mode, records.length, 'repeated imports', created.length, 'workers stopped')
} finally {
  await closeTestBrowser(launch)
  await host.close()
  await tmp.cleanup()
}
