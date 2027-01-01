// A human opens a permitted video, starts playback and selects a single
// browser tab. No automation or instrumentation runs on the media page.
import { strict as assert } from 'node:assert'
import { writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { scratch, button, executablePath } from '../harness.ts'
import { serve, prepare, site, edition, dest, mode, disableGpu } from './host.ts'

assert(
  process.argv.includes('--interactive') && !site,
  'Requires a person at the keyboard and a packed npx build',
)
const tmp = await scratch()
const host = await serve(tmp.dir)
const launch = await chromium.launch({
  executablePath,
  headless: false,
  ignoreDefaultArgs: ['--mute-audio'],
  args: ['--disable-background-networking', ...(disableGpu ? ['--disable-gpu'] : [])],
})
try {
  const ctx = await launch.newContext({ locale: 'en-GB', viewport: null })
  const page = await ctx.newPage()
  const outside = new Set<string>()
  page.on('request', (req) => {
    const url = req.url()
    if (url.startsWith('http') && !url.startsWith(host.url)) outside.add(new URL(url).origin)
  })
  await page.addInitScript({ path: 'tests/diarization/observe.js' })
  await prepare(page, host)
  await page.evaluate(() => {
    const choose = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getDisplayMedia = async (options) => {
      const stream = await choose({
        ...options,
        video: { displaySurface: 'browser' },
        systemAudio: 'exclude',
      } as DisplayMediaStreamOptions)
      if (stream.getVideoTracks()[0]?.getSettings().displaySurface !== 'browser') {
        stream.getTracks().forEach((t) => t.stop())
        throw new DOMException('Tab only', 'NotAllowedError')
      }
      return stream
    }
  })
  await button(page, 'Settings').click()
  const dialog = page.locator('dialog[open]')
  const docs = dialog.getByRole('switch', { name: 'Save documents locally', exact: true })
  if (await docs.isChecked()) {
    page.once('dialog', (d) => d.accept()) // empty, isolated test home only
    await docs.click()
  }
  assert(!(await docs.isChecked()))
  assert(!(await dialog.getByRole('switch', { name: 'Keep recordings', exact: true }).isChecked()))
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('combobox', { name: 'Audio input', exact: true }).selectOption('system')
  const help = await ctx.newPage()
  await help.setContent(`<!doctype html><meta charset="utf-8"><title>Voxworks · YouTube check</title>
  <style>body{background:#fcfbf8;color:#232826;font:18px/1.6 system-ui;max-width:670px;margin:9vh auto;padding:24px}h1{font:42px/1.05 Georgia}li{margin:12px 0}a{color:#963409}b{color:#144a3a}small{display:block;color:#545856}</style>
  <b>VOXWORKS STUDIO &nbsp; / &nbsp; PRIVATE TEST</b><h1>One tab. Just the interview.</h1>
  <ol><li><a href="https://www.youtube.com/watch?v=gfwKnsHd9WM">Open the interview in this tab</a>. Pause at a spoken exchange after any ads. You can also use another permitted multi-speaker clip. No sign-in needed.</li>
  <li>Go to the Voxworks tab. Click <b>Record</b>, choose the <b>YouTube tab</b> and turn on <b>Share tab audio</b>. Click <b>Share</b>.</li>
  <li>Play the interview. Check the words and labels in Voxworks. After about one minute press <b>Stop</b> and pause the video.</li></ol>
  <p>No microphone. No saved audio or transcript. Only timing and counts are measured. Close this test window to cancel.</p>
  <small>Richard Stallman Interview on the History and Ethics of Free Software · Funkifly, from UCLA Recoding Innovation · advertised as Creative Commons Attribution on YouTube. Keep all other tabs and personal calls out of this check.</small>`)
  await help.bringToFront()
  console.log('READY: manual tab chooser. Microphone and retention disabled.')
  await page.waitForFunction(() => Reflect.get(window, 'measurements').start > 0, undefined, {
    timeout: 20 * 60 * 1000,
  })
  console.log('Capture started')
  await button(page, 'Record').waitFor({ timeout: 15 * 60 * 1000 })
  const report = await page.evaluate(() => {
    const x = Reflect.get(window, 'measurements')
    const s = JSON.parse(document.querySelector('.voice-backend')?.getAttribute('data-stats') || '{}')
    return {
      source: x.captured,
      seconds: x.samples / 16000,
      micRequests: x.micRequests,
      videoEnded: x.videoEnded,
      released: Reflect.get(window, 'ended')(),
      asrSeconds: x.asrSamples / 16000,
      asrUpdates: x.asrUpdates,
      firstWordMs: x.firstAsr,
      firstLabelMs: x.firstLabel,
      labels: document.querySelectorAll('.voice-key').length,
      rows: document.querySelectorAll('article.voice-row').length,
      patches: x.patches,
      gaps: x.gaps,
      duplicates: x.duplicates,
      confirmed: x.confirmed,
      through: x.through,
      stats: s,
    }
  })
  const results = {
    browser: launch.version(),
    edition,
    mode,
    pin: host.pin,
    observed: new Date().toISOString(),
    ...report,
    external: [...outside],
    sourceChoice: 'User-selected browser tab. Video identity requires human confirmation.',
  }
  await writeFile(dest + '/interactive-tab.json', JSON.stringify(results, null, 2))
  console.log('STOP', JSON.stringify(results))
  assert.equal(report.source, 'browser')
  assert.equal(report.micRequests, 0)
  assert(report.videoEnded && report.released)
  assert(report.firstWordMs && report.asrUpdates && report.firstLabelMs && report.rows)
  assert.equal(report.seconds, report.asrSeconds)
  assert.equal(report.seconds, report.through)
  assert.equal(report.gaps + report.duplicates + report.stats.dropped, 0)
  assert.equal(report.confirmed, 1)
  assert.equal(outside.size, 0)
  console.log('PASS actual browser tab. Close the temporary Edge window when done.')
  if (launch.isConnected())
    await new Promise<void>((ok) => {
      const id = setTimeout(ok, 180000)
      launch.once('disconnected', () => {
        clearTimeout(id)
        ok()
      })
    })
} finally {
  await launch.close()
  await host.close()
  await tmp.cleanup()
}
