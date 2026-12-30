import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { initialize } from '../cli/home.ts'
import { createHost } from '../cli/server.ts'
import { combine, waveSource, rate, wavBlob } from '../shared/audio.ts'
import { browser, button, close, listen, ready, scratch, shot } from './harness.ts'
import samples from './speech/references.json' with { type: 'json' }
import { score } from './score.ts'

const tmp = await scratch()
const results: Record<string, unknown> = {}
const quiet = (seconds: number) => new Float32Array(seconds * rate)
const tone = (seconds: number) =>
  quiet(seconds).map((_, i) => 0.012 * Math.sin((i * 2 * Math.PI * 400) / rate))
async function clip(name: string) {
  const file = await waveSource(new Blob([await readFile('tests/speech/' + name + '.wav')]))
  assert(file)
  const pcm = []
  for await (const chunk of file.chunks()) pcm.push(chunk)
  return combine(pcm)
}

type Setup = Awaited<ReturnType<typeof browser>>
async function take(name: string, pcm: Float32Array[], check: (setup: Setup) => Promise<void>) {
  const dir = join(tmp.dir, name)
  await initialize(dir)
  const probe = createServer()
  const port = await listen(probe)
  await close(probe)
  const server = createHost({ dir, dist: resolve('dist'), port, offline: true })
  server.listen(port, '127.0.0.1')
  const url = 'http://127.0.0.1:' + port + '/'
  const path = join(tmp.dir, name + '.wav')
  await writeFile(path, new Uint8Array(await wavBlob(pcm).arrayBuffer()))
  const setup = await browser(join(tmp.dir, name + '-profile'), path)
  const { context, page, errors, requests } = setup
  try {
    await page.addInitScript({
      content: `
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = options => {
        window.testCapture = options.audio
        return get(options)
      }
      const Native = window.AudioContext
      window.AudioContext = class extends Native {
        constructor(options) {
          super(options)
          window.testRate = { requested: options?.sampleRate, actual: this.sampleRate }
        }
      }
    `,
    })
    await context.grantPermissions(['microphone'], { origin: url })
    await page.goto(url)
    await ready(page)
    await page.locator('.deck-base').getByText('Model ready').waitFor()
    await check(setup)
    const { audio, clock } = await page.evaluate(() => ({
      audio: Reflect.get(window, 'testCapture'),
      clock: Reflect.get(window, 'testRate'),
    }))
    assert.equal(clock.requested, undefined)
    assert(clock.actual >= 8000)
    assert.equal(audio.sampleRate, undefined)
    for (const key of ['echoCancellation', 'autoGainControl', 'noiseSuppression']) {
      assert.equal(audio[key].ideal, name === 'silence')
    }
    results[name] = { ...(results[name] as object), nativeHz: clock.actual }
    assert.deepEqual(errors, [])
    assert.deepEqual(
      requests.filter((r) => r.startsWith('http') && !r.startsWith(url)),
      [],
    )
    await page.locator('.save-status.saved').waitFor()
    assert.deepEqual(await readdir(join(dir, 'recordings')), [])
    console.log(name, results[name])
  } catch (e) {
    await shot(page, 'failure-' + name)
    throw e
  } finally {
    await context.close()
    await close(server)
  }
}

try {
  const speech = await clip('en-US')
  // Deliberately keep a low-level real voice. Mix a distant, quiet continuous hum.
  const noisy = speech.map((v, i) => v + 0.00006 * Math.sin((i * 2 * Math.PI * 120) / rate))
  const phrase = [noisy, quiet(1.6)]
  const long = [quiet(3.6), tone(8.4), ...Array(7).fill(phrase).flat()]
  await take('room', long, async ({ page }) => {
    const editor = page.locator('.writing')
    const lidRequests: string[] = []
    // Count the app's fetch only. Context traffic also includes the service
    // worker's installation and the loopback forwarding of that same fetch.
    page.on('request', (req) => {
      if (req.url().includes('tinylid')) lidRequests.push(req.url())
    })
    await page.getByLabel('Recognition language').selectOption('auto')
    await button(page, 'Record').click()
    await page
      .locator('.live p')
      .filter({ hasText: /No input signal/ })
      .waitFor()
    assert.equal(await editor.getAttribute('placeholder'), 'Listening…')
    await page
      .locator('.live p')
      .filter({ hasText: /Sound received/ })
      .waitFor()
    assert.equal(await editor.inputValue(), '')
    assert((await page.locator('.led i[data-lit=true]').count()) > 0)
    await shot(page, 'waiting-speech')
    const draft = page.locator('.page .live-words')
    await draft.filter({ hasText: /many|people|dinosaurs|feathers/i }).waitFor({ timeout: 26000 })
    const heardAt = await page.locator('.deck time').innerText()
    assert(await button(page, 'Stop').isVisible())
    await page
      .locator('.live > div')
      .filter({ hasText: /English/ })
      .waitFor()
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLTextAreaElement>('.writing')?.value.toLowerCase().includes('dinosaurs'),
      null,
      { timeout: 16000 },
    )
    const stableAt = await page.locator('.deck time').innerText()
    await page.setViewportSize({ width: 390, height: 844 })
    await draft.filter({ hasText: /many|people|dinosaurs|feathers/i }).waitFor()
    await shot(page, 'mobile-live')
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert((await page.locator('.deck .led').boundingBox())!.width > 40)
    await page.setViewportSize({ width: 1366, height: 768 })
    await page
      .locator('.deck time')
      .filter({ hasText: /00:00:4[3-9]/ })
      .waitFor({ timeout: 47000 })
    const whileRecording = await editor.inputValue()
    assert((whileRecording.match(/dinosaurs/gi) || []).length >= 2, whileRecording)
    await shot(page, 'long-take')
    await button(page, 'Stop').click()
    await button(page, 'Record').waitFor({ timeout: 30000 })
    const final = await editor.inputValue()
    assert.match(final, /dinosaurs/i)
    assert.equal(await draft.innerText(), '')
    assert.equal(lidRequests.length, 1, JSON.stringify(lidRequests))
    results.room = { heardAt, stableAt, whileRecording, final, sameOrigin: true, storedAudio: false }
  })
  for (const [label, wav, expected] of [
    ['silence', quiet(6), /No input signal/],
    ['tone', tone(6), /Sound received/],
  ] as const) {
    await take(label, [wav], async ({ page }) => {
      if (label === 'silence') await page.getByLabel('Microphone mode').selectOption('focus')
      await button(page, 'Record').click()
      await page.locator('.live p').filter({ hasText: expected }).waitFor()
      await button(page, 'Stop').click()
      await page.locator('.toast').filter({ hasText: expected }).waitFor()
      assert.equal(await page.locator('.writing').inputValue(), '')
      results[label] = { message: await page.locator('.toast').innerText() }
    })
  }
  await take('short', [speech.subarray(0, rate * 2), quiet(14)], async ({ page }) => {
    await page.getByLabel('Recognition language').selectOption('auto')
    await button(page, 'Record').click()
    await page.waitForFunction(() =>
      /many|people|think/i.test(
        [
          document.querySelector('.live-words')?.textContent,
          document.querySelector<HTMLTextAreaElement>('.writing')?.value,
        ].join(' '),
      ),
    )
    assert(await button(page, 'Stop').isVisible())
    const seenAt = await page.locator('.deck time').innerText()
    await button(page, 'Stop').click()
    await button(page, 'Record').waitFor()
    const final = await page.locator('.writing').inputValue()
    assert.match(final, /people/i)
    results.short = { seenAt, final }
  })
  for (const sample of samples.filter((s) => !s.path.includes('-2.'))) {
    const raw = await clip(sample.path.slice(0, -4))
    // Include an English example well below the old level threshold.
    const source = sample.lang === 'en-US' ? raw.map((s) => s / 8) : raw
    await take(sample.lang, [source, quiet(12)], async ({ page }) => {
      await page.getByLabel('Recognition language').selectOption(sample.lang)
      const before = Date.now()
      await button(page, 'Record').click()
      const draft = page.locator('.page .live-words')
      await draft.filter({ hasText: /\p{L}/u }).waitFor({ timeout: 24000 })
      const firstPartialMs = Date.now() - before
      assert(await button(page, 'Pause').isVisible())
      // Wait until the end of one clip plus enough quiet for a stable commit.
      const elapsed = Math.ceil(source.length / rate) + 2
      await page.waitForFunction(
        (min) => {
          const clock = document.querySelector('.deck time')?.textContent || ''
          return (
            Number(clock.split(':').at(-1)) >= min &&
            !!document.querySelector<HTMLTextAreaElement>('.writing')?.value
          )
        },
        elapsed,
        { timeout: 30000 },
      )
      const stable = await page.locator('.writing').inputValue()
      await button(page, 'Stop').click()
      await button(page, 'Record').waitFor({ timeout: 30000 })
      const final = await page.locator('.writing').inputValue()
      const measured = score(sample.expected, final, sample.lang)
      assert(measured.errors / measured.words < 0.7, final)
      assert(stable.length > 5)
      results[sample.lang] = {
        firstPartialMs,
        stable,
        final,
        ...measured,
        source: sample.path,
        attenuation: source === raw ? 1 : 0.125,
      }
    })
  }
  await mkdir('artifacts', { recursive: true })
  await writeFile('artifacts/live.json', JSON.stringify(results, null, 2))
} finally {
  await tmp.cleanup()
}
