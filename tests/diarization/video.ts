// Real browser media playback, decoder failure and recovery in one tab.
// The only audio is the two attributed Soundcheck readings. No external
// player, desktop, account, media download or device is involved.
import assert from 'node:assert/strict'
import { audit, overlapSamples, verified } from './audit.ts'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { closeTestBrowser, button, executablePath, scratch, shot } from '../harness.ts'
import { dest, edition, prepare, serve, site, state, mode, disableGpu, sha } from './host.ts'

const tmp = await scratch()
const fixture = 'src/samples/soundcheck.pcm.bin'
const title = 'Voxworks local video ' + randomUUID()

async function movie() {
  const target = join(tmp.dir, 'test.webm')
  const raw = await readFile(fixture)
  assert.equal(raw.length, 634880)
  await promisify(execFile)(
    'ffmpeg',
    [
      '-v',
      'error',
      '-nostdin',
      '-f',
      's16le',
      '-ar',
      '16000',
      '-ac',
      '1',
      '-i',
      fixture,
      '-f',
      'lavfi',
      '-i',
      'color=c=0x20312b:s=320x180:r=8',
      '-map',
      '1:v:0',
      '-map',
      '0:a:0',
      '-shortest',
      '-c:v',
      'libvpx',
      '-threads',
      '1',
      '-c:a',
      'libopus',
      '-b:a',
      '32k',
      target,
    ],
    { windowsHide: true, timeout: 30000 },
  )
  return { bytes: await readFile(target), soundcheck: sha(raw) }
}

async function verify() {
  const { bytes, soundcheck } = await movie()
  const host = await serve(tmp.dir)
  try {
    const edge = await chromium.launch({
      executablePath,
      headless: true,
      ignoreDefaultArgs: ['--mute-audio'],
      args: [
        '--disable-audio-output',
        '--disable-background-networking',
        '--auto-select-tab-capture-source-by-title=' + title,
        ...(disableGpu ? ['--disable-gpu'] : []),
      ],
    })
    try {
      const ctx = await edge.newContext({ locale: 'en-GB', viewport: { width: 1366, height: 850 } })
      ctx.setDefaultTimeout(40000)
      const errors: string[] = [],
        external = new Set<string>()
      ctx.on('request', (req) => {
        const url = req.url()
        if (/^https?:/.test(url) && !url.startsWith(host.url)) external.add(new URL(url).origin)
      })
      ctx.on('page', (p) => p.on('pageerror', (err) => errors.push(err.message)))
      const page = await ctx.newPage(),
        tab = await ctx.newPage()
      const press = (name: string) => button(page, name).click()
      const counters = () => page.evaluate(() => Reflect.get(window, 'measurements'))
      await page.addInitScript({ path: 'tests/diarization/observe.js' })
      await audit(page)
      await prepare(page, host, true)
      await press('Meeting setup')
      await page.getByRole('switch', { name: 'Danish + English · Auto-switch · Beta' }).click()
      await page.locator('dialog[open]').getByRole('button', { name: 'Save', exact: true }).click()
      await page.getByLabel('Audio input', { exact: true }).selectOption('system')
      await tab.setContent(
        '<title>' + title + '</title><video playsinline controls></video><button>Play</button>',
      )
      assert.equal(await tab.title(), title)
      const video = tab.locator('video')
      await video.evaluate((v, b64) => {
        const media = v as HTMLVideoElement
        const data = Uint8Array.from(atob(b64), (s) => s.charCodeAt(0))
        media.src = media.dataset.good = URL.createObjectURL(new Blob([data], { type: 'video/webm' }))
        document.querySelector('button')!.onclick = () => void media.play()
      }, bytes.toString('base64'))
      const loaded = () => tab.waitForFunction(() => document.querySelector('video')!.readyState >= 2)
      await loaded()
      assert.equal(await video.evaluate((v) => (v as HTMLVideoElement).videoWidth), 320)
      await page.bringToFront()
      await press('Record')
      await button(page, 'Pause').waitFor()
      const play = async () => {
        await tab.bringToFront()
        await button(tab, 'Play').click()
        await page.bringToFront()
      }
      await play()
      await tab.waitForFunction(() => document.querySelector('video')!.currentTime >= 9)
      const failureAt = await video.evaluate((v) => {
        const media = v as HTMLVideoElement
        const at = media.currentTime
        media.src = URL.createObjectURL(new Blob([new Uint8Array([0, 1, 2, 3])], { type: 'video/webm' }))
        return at
      })
      assert(failureAt < 11, 'Missed the controlled interruption')
      await tab.waitForFunction(() => !!document.querySelector('video')!.error)
      const mediaError = await video.evaluate((v) => (v as HTMLVideoElement).error!.code)
      assert(mediaError > 0)
      const quiet = page.getByText('Shared audio is quiet. Check playback.', { exact: true })
      await quiet.waitFor({ timeout: 18000 })
      const before = await counters()
      assert(before.asrUpdates > 0 && before.firstLabel > 0)
      assert.equal(before.micRequests, 0)
      assert.equal(before.captured, 'browser')
      assert.equal(await page.evaluate(() => Reflect.get(window, 'ended')()), false)
      await shot(page, 'video-quiet-' + edition)
      await video.evaluate((v) => {
        const media = v as HTMLVideoElement
        URL.revokeObjectURL(media.src)
        media.src = media.dataset.good!
      })
      await loaded()
      await video.evaluate((v, at) => {
        ;(v as HTMLVideoElement).currentTime = at
      }, failureAt)
      await tab.waitForFunction(() => !document.querySelector('video')!.seeking)
      await play()
      await quiet.waitFor({ state: 'hidden', timeout: 8500 })
      const resumed = await counters()
      await tab.waitForFunction(() => document.querySelector('video')!.ended)
      await page.waitForFunction((n) => Reflect.get(window, 'measurements').asrUpdates > n, before.asrUpdates)
      await press('Stop')
      await button(page, 'Record').waitFor()
      await page.locator('.save-status.saved').waitFor()
      await shot(page, 'video-recovered-' + edition)
      const x = await counters()
      const docs = (await state(page, host.home)).filter((d) => d.kind === 'dictate' && d.speakers?.length)
      assert.equal(docs.length, 1)
      const doc = docs[0],
        section = doc.sections[0],
        sheet = doc.speakers![0]
      const labels = new Set(sheet.turns.map((t) => t.speaker).filter((s) => !s.endsWith('-unknown')))
      assert(sheet.turns.every((t) => t.source === 'shared'))
      assert(!section.audioId && !doc.incomplete)
      assert.equal(x.captured, 'browser')
      assert(x.videoEnded && (await page.evaluate(() => Reflect.get(window, 'ended')())))
      assert.equal(x.micRequests, 0)
      assert.equal(x.shareRequests, 1)
      assert.equal(x.confirmed, 1)
      assert.equal(x.duplicates + x.gaps + x.badLane, 0)
      const packets = await verified(page, x, true)
      // A language-rejected packet must also be outside the speech intervals
      // estimated independently by the speaker worker.
      const expiredInSpeech = overlapSamples(packets.expired, sheet.turns)
      console.log('Expired within detected speech', expiredInSpeech)
      assert.equal(expiredInSpeech, 0)
      assert.equal(x.through, x.samples / 16000)
      assert.equal(section.duration, x.through)
      assert(x.samples > resumed.samples && resumed.samples > before.samples)
      assert(x.samples / 16000 > 26)
      assert(section.words.some((w) => w.start > before.samples / 16000))
      assert.deepEqual(errors, [])
      assert.deepEqual([...external], [])
      const report = {
        edition,
        mode,
        browser: edge.version(),
        pin: host.pin,
        offline: site,
        time: new Date().toISOString(),
        soundcheck,
        container: 'WebM VP8 + Opus',
        bytes: bytes.length,
        mediaError,
        failedAt: failureAt,
        warningAt: before.samples / 16000,
        clearedAt: resumed.samples / 16000,
        seconds: x.through,
        firstWordMs: x.firstAsr,
        firstLabelMs: x.firstLabel,
        labels: labels.size,
        da: /maskiner/i.test(section.text),
        en: /machines/i.test(section.text),
        words: section.words.length,
        updatesBefore: before.asrUpdates,
        updatesAfter: x.asrUpdates - before.asrUpdates,
        tab: x.captured,
        shares: x.shareRequests,
        packets,
        expiredInSpeech,
        mic: x.micRequests,
        gaps: x.gaps,
        duplicates: x.duplicates,
        tracksReleased: true,
        errors,
        external: [...external],
      }
      console.log(report)
      assert(report.da && report.en && report.labels === 2)
      await writeFile(
        join(dest, 'video-' + edition + '-' + mode + '.json'),
        JSON.stringify(report, null, 2) + '\n',
      )
    } finally {
      await closeTestBrowser(edge)
    }
  } finally {
    await host.close()
  }
}
try {
  await verify()
} finally {
  await tmp.cleanup()
}
