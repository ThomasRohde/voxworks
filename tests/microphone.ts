import { browser, button, ready, shot, scratch, listen, close } from './harness.ts'
import { join, resolve } from 'node:path'
import { initialize } from '../cli/home.ts'
import { createHost } from '../cli/server.ts'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'

const tmp = await scratch()
const dir = join(tmp.dir, 'home')
await initialize(dir)
const probe = createServer()
const port = await listen(probe)
await close(probe)
const server = createHost({ dir, dist: resolve('dist'), port, offline: true })
server.listen(port, '127.0.0.1')
const { context, page, errors, requests } = await browser(join(tmp.dir, 'profile'), 'tests/speech/en-US.wav')
const tracks = () =>
  page.evaluate(
    () => (window as Window & { testTracks?: MediaStreamTrack[] }).testTracks?.map((t) => t.readyState) ?? [],
  )
const recordings = () => readdir(join(dir, 'recordings'))
const saved = () => page.locator('.save-status.saved').waitFor()
const dismiss = () => page.keyboard.press('Escape')
const toggle = () => page.getByRole('switch', { name: 'Keep recordings' }).click()
page.on('dialog', (d) => void d.accept())
try {
  const url = 'http://127.0.0.1:' + port + '/'
  await page.addInitScript(() => {
    // Observe only the fake audio device connected to this isolated profile.
    const media = navigator.mediaDevices
    const get = media.getUserMedia.bind(media)
    const list: MediaStreamTrack[] = []
    Object.assign(window, { testTracks: list })
    media.getUserMedia = async (options) => {
      const stream = await get(options)
      list.push(...stream.getAudioTracks())
      return stream
    }
  })
  await context.grantPermissions(['microphone'], { origin: url })
  await page.goto(url)
  await ready(page)
  await page.locator('.deck-base').getByText('Model ready').waitFor()
  assert.deepEqual(await tracks(), [])
  const workers: string[] = []
  page.on('worker', (worker) => workers.push(worker.url()))
  const start = Date.now()
  await button(page, 'Record').click()
  const writing = page.locator('.writing')
  await page
    .locator('.page .live-words')
    .filter({ hasText: /many|people|think/i })
    .waitFor()
  const firstPartialMs = Date.now() - start
  assert.equal(await writing.inputValue(), '')
  assert(await button(page, 'Stop').isVisible())
  assert.equal(
    await page.locator('.page .live-words').evaluate((el) => getComputedStyle(el).textDecorationLine),
    'underline',
  )
  console.log('First words visible in document after', firstPartialMs, 'ms')
  await page
    .locator('.page .live-words')
    .filter({ hasText: /dinosaurs|feathers/i })
    .waitFor()
  await shot(page, 'streaming')
  await button(page, 'Pause').click()
  const paused = await page.locator('time').innerText()
  await page.waitForTimeout(500)
  assert.equal(await page.locator('time').innerText(), paused)
  await writing.fill('Manually typed during capture. ')
  await writing.press('Home')
  await button(page, 'Resume').click()
  await page.waitForFunction(
    () => document.querySelector('.writing')?.textContent?.toLowerCase().includes('feathers'),
    null,
    { timeout: 16000 },
  )
  console.log(
    'paused',
    paused,
    'workers',
    workers,
    'isolation',
    await page.evaluate(() => crossOriginIsolated),
  )
  await button(page, 'Stop').click()
  assert.deepEqual(await tracks(), ['ended'])
  await button(page, 'Record').waitFor()
  const final = await writing.inputValue()
  assert.equal(await page.locator('.live-words').innerText(), '')
  console.log('Committed:', final)
  assert.match(final, /^Manually typed during capture/)
  assert.match(final, /feathers/i)
  assert.equal(await writing.evaluate((el: HTMLTextAreaElement) => el.selectionStart), 0)
  assert.deepEqual(await recordings(), [])
  assert.equal(errors.length, 0)
  assert(!requests.some((r) => r.startsWith('http') && !r.startsWith(url)))
  await saved()
  await page.reload()
  await writing.waitFor()
  assert.equal(await writing.inputValue(), final)
  await shot(page, 'mic-final')
  await button(page, 'Settings').click()
  await toggle()
  await dismiss()
  await saved()
  await button(page, 'Record').click()
  await page
    .locator('.page .live-words')
    .filter({ hasText: /many|people|think/i })
    .waitFor()
  await page.evaluate(() => {
    const track = (window as Window & { testTracks?: MediaStreamTrack[] }).testTracks![0]
    track.stop()
    track.dispatchEvent(new Event('ended'))
  })
  await page
    .locator('.toast')
    .filter({ hasText: /disconnected/ })
    .waitFor()
  await saved()
  assert.equal((await recordings()).length, 1)
  const part = JSON.parse(await readFile(join(dir, 'documents', 'library.json'), 'utf8')).data[0].sections[0]
  assert(part.audioOffset > 0)
  await page.reload()
  await page.locator('.audio-review summary').click()
  await page.locator('.audio-words .word:enabled').first().waitFor()
  assert((await page.locator('.audio-words .word:disabled').count()) > 0)
  await page.locator('.audio-words .word:enabled').first().click()
  await button(page, 'Pause').click()
  await button(page, 'Settings').click()
  await toggle()
  await dismiss()
  await saved()
  assert.deepEqual(await recordings(), [])
  assert.equal(await page.locator('.audio-review').count(), 0)
  assert.deepEqual(errors, [])
  assert(!requests.some((r) => r.startsWith('http') && !r.startsWith(url)))
  const report = {
    fakeAudioDevice: 'en-US.wav',
    firstPartialMs,
    provisionalInDocument: true,
    isolation: await page.evaluate(() => crossOriginIsolated),
    workers: workers.map((w) => new URL(w).pathname),
    preservedEdit: final,
    immediateRelease: true,
    simulatedDisconnection: true,
    retentionOptIn: true,
    reloadedOffset: part.audioOffset,
    removed: true,
  }
  await mkdir('artifacts', { recursive: true })
  await writeFile('artifacts/microphone.json', JSON.stringify(report, null, 2))
  console.log('Verified cursor, immediate release, disconnect, retention, offset and deletion')
} catch (e) {
  await shot(page, 'mic-failure')
  throw e
} finally {
  await context.close()
  await close(server)
  await tmp.cleanup()
}
