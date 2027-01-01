// Simulate two UI-only Pages deployments. The second update also repairs a
// single corrupted asset. The old active worker must remain usable until the
// last tab closes. No public deployment or real browser profile is involved.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

async function eventually(check: () => Promise<boolean>, message: string) {
  const end = Date.now() + 45000
  while (!(await check())) {
    if (Date.now() > end) throw Error(message)
    await delay(100)
  }
}
import { readFile, writeFile, mkdir, cp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { scratch, pages, browser, button, ready } from '../harness.ts'
import { dest, sha, config } from './host.ts'
import main from '../../shared/assets.json' with { type: 'json' }
import speakers from '../../shared/speaker-assets.json' with { type: 'json' }

const tmp = await scratch()
const path = join(tmp.dir, 'preview')
const profile = join(tmp.dir, 'profile')
await cp('dist', path, { recursive: true })
const host = await pages(path)
const script = join(path, 'sw.js')
const source = await readFile(script, 'utf8')
const expected = Object.values({ ...main.files, ...speakers.files })
  .filter((f) => f.file.startsWith('engine/'))
  .map((a) => a.file)
  .sort()
const visits = () =>
  host.visits.filter((s) => s.startsWith(host.base + 'engine/')).map((s) => s.slice(host.base.length))
const errors: string[] = [],
  outside = new Set<string>()
const changes: { label: string; requests: string[] }[] = []
let shutdown = false
const open = async (offline = false) => {
  const { context, page } = await browser(profile)
  context.on('request', (req) => {
    if (/^https?:/.test(req.url()) && new URL(req.url()).origin !== new URL(host.url).origin)
      outside.add(new URL(req.url()).origin)
  })
  page.on('pageerror', (err) => errors.push(err.message))
  page.setDefaultTimeout(45000)
  try {
    if (offline) await context.setOffline(true)
    await page.goto(host.url)
    await ready(page)
    assert.equal(await page.evaluate(() => crossOriginIsolated), false)
    return { context, page }
  } catch (e) {
    await context.close()
    throw e
  }
}
const cacheNames = async (page: import('playwright').Page) => page.evaluate(async () => caches.keys())
try {
  const { page, context } = await open()
  try {
    assert.deepEqual(visits().sort(), expected)
    await page.getByLabel('Recognition language').selectOption('en-GB')
    await page.locator('.record[aria-label*="Get speech model"]').click()
    await button(page, 'Record').waitFor()
    await config(page, 'cpu')
    // A same-origin page outside the subpath can observe activation after
    // the last controlled document goes away. Avoid racing browser shutdown.
    const watch = await context.newPage()
    const outOfScope = new URL('/lifecycle.html', host.url).href
    await watch.route(outOfScope, (r) =>
      r.fulfill({ contentType: 'text/html', body: '<title>Service worker lifecycle</title>' }),
    )
    await watch.goto(outOfScope)
    for (const [label, revision] of [
      ['clean', '0000000000000001'],
      ['repair', '0000000000000002'],
    ]) {
      const names = await cacheNames(page)
      const store = names.find((n) => n.endsWith('-engine'))
      assert(store)
      const target = speakers.files['segmentation-3.0.onnx'].file
      if (label === 'repair') {
        await page.evaluate(
          async ({ store, target }) => {
            const cache = await caches.open(store)
            const request = (await cache.keys()).find((r) => r.url.includes('/' + target + '?'))
            if (!request) throw Error('Missing asset')
            await cache.put(request, new Response('damaged'))
            if ((await (await cache.match(request))!.text()) !== 'damaged')
              throw Error('Corrupt fixture not written')
          },
          { store, target },
        )
      }
      const updated = source.replace(
        /const current = prefix \+ '[a-f0-9]{16}'/,
        "const current = prefix + '" + revision + "'",
      )
      assert.notEqual(updated, source)
      const before = visits().length
      await writeFile(script, updated)
      await page.evaluate(async () => {
        await (await navigator.serviceWorker.ready).update()
      })
      await eventually(
        () =>
          page.evaluate(async () => {
            const reg = await navigator.serviceWorker.ready
            return !reg.installing && reg.waiting?.state === 'installed'
          }),
        'New service worker did not finish installing',
      )
      const pending = await cacheNames(page)
      assert(pending.some((n) => n.endsWith(revision)))
      assert(
        names.every((n) => pending.includes(n)),
        'Update deleted a cache still used by the active page',
      )
      const requests = visits().slice(before)
      console.log(label, 'downloads', requests, 'pending caches', pending.length)
      assert.deepEqual(requests, label === 'clean' ? [] : [target])
      changes.push({ label, requests })
      await context.setOffline(true)
      const bytes = await page.evaluate(
        async (file) => (await (await fetch('./' + file)).arrayBuffer()).byteLength,
        target,
      )
      assert.equal(bytes, speakers.files['segmentation-3.0.onnx'].size)
      await page.goto('about:blank')
      await eventually(
        () =>
          watch.evaluate(
            async ({ url, revision }) => {
              const reg = await navigator.serviceWorker.getRegistration(url)
              const keys = await caches.keys()
              return (
                !reg?.waiting &&
                !reg?.installing &&
                reg?.active?.state === 'activated' &&
                keys.length === 2 &&
                keys.some((n) => n.endsWith(revision))
              )
            },
            { url: host.url, revision },
          ),
        'New worker failed to activate',
      ).catch(async (e) => {
        console.error('Activation stalled', await cacheNames(watch))
        throw e
      })
      const now = await cacheNames(watch)
      console.log('Active caches', now)
      assert.equal(now.length, 2)
      assert(now.some((n) => n.endsWith(revision)))
      await context.setOffline(false)
      if (label === 'clean') {
        await page.goto(host.url)
        await ready(page)
      }
    }
  } finally {
    await context.close()
  }
  await host.close()
  shutdown = true
  const cold = await open(true)
  try {
    const names = await cacheNames(cold.page)
    assert.equal(names.length, 2)
    assert(names.some((n) => n.endsWith('0000000000000002')))
    await button(cold.page, 'Transcribe').click()
    await cold.page.locator('input[type=file]').setInputFiles(resolve('tests/speech/en-US.wav'))
    await cold.page.locator('.voice-row').filter({ hasText: 'dinosaurs' }).first().waitFor({ timeout: 90000 })
    assert.equal(await cold.page.locator('.voice-backend').first().getAttribute('data-backend'), 'cpu')
    assert.deepEqual(errors, [])
    assert.equal(outside.size, 0)
    await mkdir(dest, { recursive: true })
    const report = {
      browser: cold.context.browser()?.version(),
      pin: sha(source),
      initial: expected.length,
      changes,
      cold: true,
      serverStopped: true,
      external: [...outside],
      errors,
    }
    await writeFile(join(dest, 'cache-pages.json'), JSON.stringify(report, null, 2))
    console.log('PASS', report)
  } finally {
    await cold.context.close()
  }
} finally {
  if (!shutdown) await host.close()
  await tmp.cleanup()
}
