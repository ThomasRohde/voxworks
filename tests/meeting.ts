import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'
import { initialize } from '../cli/home.ts'
import { createHost } from '../cli/server.ts'
import { combine, waveSource, rate, wavBlob } from '../shared/audio.ts'
import { button, close, listen, ready, scratch, shot, executablePath, pages } from './harness.ts'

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
const title = 'Synthetic speech fixture ' + randomUUID()
// Isolated test browser. Only the exact, randomly named fixture tab is selected.
// Use a null audio output. Chromium's default --mute-audio also mutes tab capture.
const context = await chromium.launchPersistentContext(join(tmp.dir, 'edge'), {
  executablePath,
  headless: true,
  locale: 'en-GB',
  viewport: { width: 1366, height: 768 },
  ignoreDefaultArgs: ['--mute-audio'],
  args: [
    '--disable-audio-output',
    '--disable-background-networking',
    '--auto-select-tab-capture-source-by-title=' + title,
  ],
})
context.setDefaultTimeout(18000)
const page = context.pages()[0]
const errors: string[] = []
page.on('pageerror', (e) => errors.push(e.message))
const outside: string[] = []
context.on('request', (req) => {
  if (req.url().startsWith('http') && !req.url().startsWith(url)) outside.push(req.url())
})
const report: Record<string, unknown> = {}
async function sample(name: string) {
  const src = await waveSource(new Blob([await readFile('tests/speech/' + name + '.wav')]))
  assert(src)
  const chunks = []
  for await (const chunk of src.chunks()) chunks.push(chunk)
  const pcm = combine(chunks)
  const peak = pcm.reduce((n, x) => Math.max(n, Math.abs(x)), 0)
  return Buffer.from(
    await wavBlob([
      new Float32Array(rate / 4),
      pcm.map((v) => (v * 0.4) / peak),
      new Float32Array(rate),
    ]).arrayBuffer(),
  )
}
async function tab() {
  const source = await context.newPage()
  const wav = await sample('en-US')
  await source.route(url + 'talk.wav', (r) => r.fulfill({ contentType: 'audio/wav', body: wav }))
  await source.route(url + 'fixture', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body:
        '<title>' +
        title +
        '</title><button onclick="document.querySelector(\'audio\').play()">Speak</button><audio preload="auto" src="talk.wav"></audio>',
    }),
  )
  await source.goto(url + 'fixture')
  assert.equal(await source.title(), title)
  await page.bringToFront()
  return source
}
const mode = page.getByRole('combobox', { name: 'Audio input', exact: true })
const draft = page.locator('.page .live-words')
const editor = page.locator('.writing')
const info = () => page.evaluate(() => Reflect.get(window, 'captureState')())
const saved = () => page.locator('.save-status.saved').waitFor()
const tracksEnded = async () => {
  const state = await info()
  assert(state.allEnded, JSON.stringify(state))
}
const stable = async (word: string) =>
  page.waitForFunction(
    (q) => document.querySelector<HTMLTextAreaElement>('.writing')?.value.toLowerCase().includes(q),
    word,
    { timeout: 25000 },
  )
try {
  await page.addInitScript({
    content: `
    const m=navigator.mediaDevices
    const share=m.getDisplayMedia.bind(m)
    const tracks=[]
    let micRequests=0,displayRequests=0,surface,options
    window.captureState=()=>({micRequests,displayRequests,surface,options,allEnded:tracks.every(t=>t.readyState==='ended'),
      video:tracks.filter(t=>t.kind==='video').map(t=>t.readyState),audio:tracks.filter(t=>t.kind==='audio').map(t=>({state:t.readyState,on:t.enabled}))})
    m.getDisplayMedia=async opts=>{
      options=opts
      displayRequests++
      if (window.scenario==='denied') throw new DOMException('Cancelled','NotAllowedError')
      if (window.scenario==='silent'||window.scenario==='late') {
        const stream=document.createElement('canvas').captureStream(1)
        tracks.push(...stream.getTracks())
        if(window.scenario==='late') await new Promise(resolve=>window.releasePicker=resolve)
        return stream
      }
      const stream=await share(opts)
      tracks.push(...stream.getTracks())
      surface=stream.getVideoTracks()[0].getSettings().displaySurface
      if(surface!=='browser'){stream.getTracks().forEach(t=>t.stop());throw new Error('Expected the synthetic test tab only')}
      return stream
    }
    // Never call a physical microphone. Use a second independent local Web Audio source.
    m.getUserMedia=async ()=>{
      micRequests++
      if (window.scenario==='rejectMic') throw new DOMException('Denied','NotAllowedError')
      const audio=new AudioContext()
      await audio.resume()
      const dest=audio.createMediaStreamDestination()
      tracks.push(...dest.stream.getTracks())
      window.speak=async encoded=>{
        const src=audio.createBufferSource()
        src.buffer=await audio.decodeAudioData(Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)).buffer)
        src.connect(dest)
        src.start()
      }
      return dest.stream
    }
  `,
  })
  await page.goto(url)
  await ready(page)
  if (site) {
    await page.locator('.record[aria-label*="Get speech model"]').click()
    await button(page, 'Record').waitFor({ timeout: 30000 })
  }
  await page.locator('.deck-base').getByText('Model ready').waitFor()
  const first = await tab()
  await mode.selectOption('system')
  assert.equal((await info()).displayRequests, 0)
  await shot(page, 'system-ready')
  await button(page, 'Record').click()
  await button(page, 'Pause').waitFor()
  const capturing = await info()
  assert.equal(capturing.micRequests, 0)
  assert.equal(capturing.options.systemAudio, 'include')
  assert.equal(capturing.options.audio.suppressLocalAudioPlayback, false)
  assert.equal(capturing.surface, 'browser')
  assert.deepEqual(capturing.video, ['ended'])
  await first.locator('button').click()
  await draft.filter({ hasText: /many|people|dinosaurs/i }).waitFor()
  await shot(page, 'system-streaming')
  await stable('dinosaurs')
  // An upstream player can stop while the share stays open. Do not silently
  // switch to a microphone. A resumed tab must clear the playback hint.
  const hint = page.getByText('Shared audio is quiet. Check playback.', { exact: true })
  await hint.waitFor({ timeout: 24000 })
  assert.equal((await info()).micRequests, 0)
  await shot(page, 'system-playback-quiet')
  await first.locator('button').click()
  await hint.waitFor({ state: 'hidden' })
  assert.equal((await info()).micRequests, 0)
  await first.close()
  await button(page, 'Record').waitFor()
  await tracksEnded()
  await saved()
  assert.deepEqual(await readdir(join(dir, 'recordings')), [])
  report.tab = {
    during: capturing,
    final: await editor.inputValue(),
    stoppedOnClose: true,
    quietAndResumed: true,
    storedAudio: false,
  }
  console.log('Verified native Edge tab speech, video release, no mic, share-ended cleanup', report.tab)
  await button(page, 'New document').click()
  await mode.selectOption('both')
  const scenario = async (name: string) =>
    page.evaluate((name) => Reflect.set(window, 'scenario', name), name)
  const reject = async (name: string, error: RegExp, attempts: number) => {
    await scenario(name)
    await button(page, 'Record').click()
    await page.locator('.toast').filter({ hasText: error }).waitFor()
    assert.equal((await info()).micRequests, attempts)
    await tracksEnded()
    assert.equal(await editor.inputValue(), '')
    await button(page, 'Close').click()
    report[name] = true
  }
  await reject('denied', /cancelled or blocked/, 0)
  await reject('silent', /No audio shared/, 0)
  await scenario('late')
  await button(page, 'Record').click()
  await button(page, 'Cancel').click()
  await page.evaluate(() => Reflect.get(window, 'releasePicker')())
  await tracksEnded()
  assert.equal((await info()).micRequests, 0)
  report.latePickerReleased = true
  const second = await tab()
  await reject('rejectMic', /Allow microphone/, 1)
  await scenario('')
  await button(page, 'Transcript only').click()
  await page.getByRole('switch', { name: 'Keep recordings' }).click()
  await page.keyboard.press('Escape')
  await saved()
  await button(page, 'Transcript + audio').waitFor()
  await shot(page, 'meeting-ready')
  await page.setViewportSize({ width: 390, height: 844 })
  await shot(page, 'meeting-mobile')
  const micBounds = await page.getByRole('combobox', { name: 'Microphone', exact: true }).boundingBox()
  assert(micBounds && micBounds.width > 80)
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({ width: 1366, height: 768 })
  await button(page, 'Record').click()
  await button(page, 'Mute mic in Voxworks').click()
  assert.equal((await info()).audio.at(-1).on, false)
  await second.locator('button').click()
  await draft.filter({ hasText: /many|people|dinosaurs/i }).waitFor()
  await shot(page, 'meeting-muted')
  await stable('dinosaurs')
  await button(page, 'Pause').click()
  await button(page, 'Resume').click()
  assert.equal((await info()).audio.at(-1).on, false)
  await button(page, 'Unmute mic in Voxworks').click()
  assert.equal((await info()).audio.at(-1).on, true)
  await page.evaluate(
    (encoded) => Reflect.get(window, 'speak')(encoded),
    (await sample('en-US-2')).toString('base64'),
  )
  await draft.filter({ hasText: /cabbage|juice|color/i }).waitFor()
  await shot(page, 'meeting-live')
  await stable('juice')
  await button(page, 'Stop').click()
  await tracksEnded()
  await button(page, 'Record').waitFor({ timeout: 30000 })
  await saved()
  await second.close()
  const final = await editor.inputValue()
  assert.match(final, /dinosaurs/i)
  assert.match(final, /juice/i)
  await page.locator('.audio-review summary').click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.audio-review').getByRole('button', { name: 'Download' }).click(),
  ])
  const bytes = await readFile(await download.path())
  if (!site) {
    const files = await readdir(join(dir, 'recordings'))
    assert.equal(files.length, 1)
    assert.deepEqual(await readFile(join(dir, 'recordings', files[0])), bytes)
  }
  const stored = await waveSource(new Blob([bytes]))
  assert(stored && stored.duration > 6)
  assert.equal(bytes.readUInt32LE(24), rate)
  assert.equal(bytes.readUInt16LE(22), 1)
  report.both = {
    nativeTab: true,
    syntheticMic: true,
    stoppedBoth: true,
    independentMute: true,
    final,
    wavSeconds: stored.duration,
    download: download.suggestedFilename(),
  }
  console.log('Verified mixed audio, mic mute, stop, opt-in and WAV', report.both)
  await page.reload()
  await ready(page)
  assert.equal(await mode.inputValue(), 'mic')
  await page.locator('.audio-review summary').waitFor()
  assert.equal((await info()).displayRequests, 0)
  assert.equal((await info()).micRequests, 0)
  if (!site) {
    // Test a failed recording save while extending an existing recording.
    await page.route(url + 'api/recordings/*', (route) =>
      route.request().method() === 'PUT'
        ? route.fulfill({ status: 507, json: { error: 'quota' } })
        : route.continue(),
    )
    await button(page, 'Record').click()
    await button(page, 'Pause').waitFor()
    await page.evaluate(
      (encoded) => Reflect.get(window, 'speak')(encoded),
      (await sample('en-US')).toString('base64'),
    )
    await draft.filter({ hasText: /many|people/i }).waitFor()
    await button(page, 'Stop').click()
    await page
      .locator('.audio-review summary')
      .filter({ hasText: /Download the WAV/ })
      .click()
    const [backup] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('.audio-review').getByRole('button', { name: 'Download' }).click(),
    ])
    const recovered = await readFile(await backup.path())
    assert(recovered.length > bytes.length)
    assert.deepEqual(recovered.subarray(44, bytes.length), bytes.subarray(44))
    const files = await readdir(join(dir, 'recordings'))
    assert.equal(files.length, 1)
    assert.deepEqual(await readFile(join(dir, 'recordings', files[0])), bytes)
    report.downloadAfterFailedSave = true
  }
  // Exercise an actual tab and an independent mic in different languages.
  // Reopen the retained recording to check the second turn's time and create
  // a note from just that speaker's sentence without retaining the audio twice.
  await page.unroute(url + 'api/recordings/*')
  await page.reload()
  await ready(page)
  await button(page, 'New document').click()
  await mode.selectOption('both')
  await button(page, 'Transcript + audio').waitFor()
  await button(page, 'Meeting setup').click()
  await page.getByRole('switch', { name: 'Danish + English · Auto-switch · Beta' }).click()
  await button(page, 'Select all').click()
  await button(page, 'Save').click()
  await saved()
  // The static site has only fetched English so far. The npm edition must
  // start both languages immediately without this additional interaction.
  if (site) {
    await page.locator('.record[aria-label*="Get speech model"]').click()
    await button(page, 'Record').waitFor({ timeout: 40000 })
    assert.equal(new Set(site.visits.filter((p) => p.includes('/models/'))).size, 2)
  }
  const third = await tab()
  await button(page, 'Record').click()
  await button(page, 'Pause').waitFor()
  assert.equal((await info()).surface, 'browser')
  assert.deepEqual((await info()).video, ['ended'])
  await page.evaluate(
    (encoded) => Reflect.get(window, 'speak')(encoded),
    (await sample('da-DK-2')).toString('base64'),
  )
  await stable('vigtig')
  await page.locator('.live > div span').filter({ hasText: 'Dansk' }).waitFor()
  await third.locator('button').click()
  await stable('dinosaurs')
  await page.locator('.live > div span').filter({ hasText: 'English' }).waitFor()
  await shot(page, 'meeting-bilingual' + (site ? '-pages' : ''))
  await button(page, 'Stop').click()
  await tracksEnded()
  await button(page, 'Record').waitFor({ timeout: 30000 })
  await saved()
  await third.close()
  const bilingual = await editor.inputValue()
  assert.match(bilingual, /vigtig[\s\S]+\n\n[\s\S]*dinosaurs/i)
  await page.reload()
  await ready(page)
  assert.equal(await editor.inputValue(), bilingual)
  await button(page, 'Meeting review').click()
  const excerpt = page.locator('dialog .quote').filter({ hasText: /dinosaurs/i })
  await excerpt.getByRole('button', { name: /^Play 00:/ }).click()
  await page.waitForFunction(
    () => Number(document.querySelector<HTMLAudioElement>('dialog audio')?.currentTime) > 4,
  )
  await excerpt.getByRole('button', { name: /^Stop 00:/ }).click()
  await excerpt.getByRole('checkbox').check()
  await shot(page, 'meeting-bilingual-review' + (site ? '-pages' : ''))
  await button(page, 'Create note').click()
  await page.locator('dialog[open]').waitFor({ state: 'hidden' })
  await saved()
  const note = await editor.inputValue()
  assert.match(note, /^\[00:00:\d\d\].*dinosaurs/i)
  assert.doesNotMatch(note, /vigtig/i)
  assert.equal(await page.locator('.audio-review').count(), 0)
  if (!site) assert.equal((await readdir(join(dir, 'recordings'))).length, 2)
  report.bilingual = {
    danishMic: true,
    englishTab: true,
    transcript: bilingual,
    note,
    replayedAfterReload: true,
  }
  console.log(
    'Verified local Danish, shared English, timestamped replay and source-preserving note',
    report.bilingual,
  )
  assert.deepEqual(errors, [])
  assert.deepEqual(outside, [])
  await mkdir('artifacts', { recursive: true })
  await writeFile(
    site ? 'artifacts/meeting-pages.json' : 'artifacts/meeting.json',
    JSON.stringify({ ...report, outside }, null, 2),
  )
} catch (e) {
  console.log(
    'capture',
    await info().catch(() => null),
    'notice',
    await page.locator('.toast').allInnerTexts(),
  )
  await shot(page, 'meeting-failure')
  throw e
} finally {
  await context.close()
  await site?.close()
  await close(host)
  await tmp.cleanup()
}
