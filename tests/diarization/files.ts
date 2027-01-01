import { reviewStats } from './review-stats.ts'
import { speakerRoot } from './fixtures.ts'
// Matched WAV imports in a local Chromium browser. Identical encoded bytes for every
// mode and edition. Only account for ASR using word counts and digests.
import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import { writeFile, readFile } from 'node:fs/promises'
import { cpus, totalmem } from 'node:os'
import { chromium } from 'playwright'
import { closeTestBrowser, button, executablePath, scratch, ready } from '../harness.ts'
import {
  config,
  dest,
  serve,
  mode,
  edition,
  site,
  prepare,
  percentile,
  resources,
  gpuInventory,
  runId,
  disableGpu,
  state,
  sha,
} from './host.ts'
import { annotated } from './audio.ts'
import { score, activityChange } from './score.ts'
import { coverage } from './coverage.ts'
import type { PerformanceMode, SpeakerStats } from '../../shared/speakers/types.ts'
import { wavBlob } from '../../shared/audio.ts'
import { score as wer } from '../../shared/score.ts'
import samples from '../speech/references.json' with { type: 'json' }

type Choice = PerformanceMode | 'off'
const cases =
  process.env.CASES === 'languages'
    ? samples.map((x) => 'speech/' + x.path.slice(0, -4))
    : (
        process.env.CASES ??
        'speech/en-US,speech/da-DK,test/vox-eazeq,test/vox-eucfa,test/vox-gkiki,test/ami-EN2002d-Mix-Headset'
      ).split(',')
const modes = (process.env.MODES?.split(',') ??
  (disableGpu ? ['off', 'cpu'] : ['off', 'cpu', 'gpu', 'auto'])) as Choice[]
assert(modes.every((m) => ['cpu', 'auto', 'gpu', 'off'].includes(m)))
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
const browser = await launch.newBrowserCDPSession()
const ctx = await launch.newContext({ locale: 'en-GB', viewport: { width: 1366, height: 850 } })
const page = await ctx.newPage()
const errors: string[] = [],
  outside = new Set<string>()
let requests: string[] = []
ctx.on('request', (req) => {
  const url = req.url()
  if (/^https?:/.test(url) && !url.startsWith(host.url)) outside.add(new URL(url).origin)
  if (url.includes('/engine/') || url.includes('worker')) requests.push(url.split('/').pop()!)
})
page.on('pageerror', (e) => errors.push(e.message.slice(0, 100)))
page.on('console', (e) => {
  if (e.type() === 'error') console.log('browser', e.text().slice(0, 150))
})
page.setDefaultTimeout(45000)
const output = join(dest, 'files-' + runId + '.json')
const records: Record<string, unknown>[] = []
const report = {
  start: new Date().toISOString(),
  edition,
  pin: host.pin,
  mode,
  disableGpu,
  modes,
  offline: site,
  isolated: !site,
  browser: launch.version(),
  graphics: undefined as Awaited<ReturnType<typeof gpuInventory>>,
  cpu: cpus()[0].model,
  logical: cpus().length,
  ram: totalmem(),
  records,
  errors,
  external: [] as string[],
}
try {
  await page.addInitScript({ path: 'tests/diarization/observe.js' })
  await prepare(page, host, cases.some((x) => /^speech\/(lt|fi)-/.test(x)) ? 'all' : true)
  for (const entry of cases) {
    const [split, name] = entry.split('/')
    const sample = split === 'speech' ? samples.find((s) => s.path === name + '.wav') : undefined
    const natural = sample ? undefined : await annotated(name, split)
    const ref = natural?.reference
    let buffer: Buffer
    if (sample) buffer = await readFile(join('tests/speech', sample.path))
    else {
      assert(natural)
      buffer = Buffer.from(await wavBlob([natural.tab]).arrayBuffer())
      const pcm = await readFile(join(speakerRoot, split, name + '.pcm'))
      assert.equal(buffer.length, pcm.length + 44)
      pcm.copy(buffer, 44)
      assert.equal(sha(buffer.subarray(44)), ref?.sha256)
    }
    const input = sha(buffer)
    const lang = sample?.lang ?? (name.startsWith('clean-da') || name.endsWith('-da') ? 'da-DK' : 'en-GB')
    let asrReference = '',
      timeReference = ''
    for (const choice of modes) {
      console.log('begin', edition, entry, choice)
      await button(page, 'Dictate').click()
      await config(page, choice === 'off' ? 'cpu' : choice, choice !== 'off')
      await page.reload()
      await ready(page)
      if (site) assert.equal(await page.evaluate(() => navigator.onLine), false)
      await button(page, 'Transcribe').click()
      if (await page.locator('.editor-bar').count())
        await page.locator('.editor-bar').getByRole('button', { name: 'New document' }).click()
      await page.getByLabel('Recognition language').selectOption(lang)
      await page.locator('.save-status.saved').waitFor()
      requests = []
      const base = await resources(browser)
      const usage = [base]
      let active: Promise<void> | undefined
      const interval = setInterval(() => {
        if (!active)
          active = resources(browser)
            .then((result) => {
              usage.push(result)
            })
            .finally(() => {
              active = undefined
            })
      }, 5000)
      const start = Date.now()
      await page.evaluate(() => {
        const x = Reflect.get(window, 'measurements')
        x.start = performance.timeOrigin + performance.now()
        x.file = true
      })
      const filename = name + '-' + choice + '.wav'
      let ms: number
      try {
        await page
          .locator('input[type=file]')
          .setInputFiles({ name: filename, mimeType: 'audio/wav', buffer })
        await page.locator('.transcript').waitFor({ timeout: Math.max(90000, (ref?.seconds ?? 0) * 5000) })
        ms = Date.now() - start
        await page.locator('.save-status.saved').waitFor()
      } finally {
        clearInterval(interval)
        await active
      }
      const last = await resources(browser)
      usage.push(last)
      const x = await page.evaluate(() => Reflect.get(window, 'measurements'))
      const doc = (await state(page, host.home)).find((d) => d.source === filename)
      assert(doc?.duration && doc.sections.length, 'No saved transcript')
      const words = doc.sections.map((s) => s.original).join(' ')
      const textHash = sha(words)
      const timedHash = sha(JSON.stringify(doc.sections.map((s) => s.words)))
      if (!asrReference) asrReference = textHash
      if (!timeReference) timeReference = timedHash
      const turns = doc.speakers?.[0]?.turns ?? []
      const stats: SpeakerStats | undefined =
        choice !== 'off'
          ? JSON.parse((await page.locator('.voice-backend').first().getAttribute('data-stats'))!)
          : undefined
      const cpuSeconds = last.cpuSeconds - base.cpuSeconds
      const evaluation = (t: typeof turns) =>
        ref && { collar: score(ref, t), strict: score(ref, t, 0), single: score(ref, t, 0.25, false) }
      const rec = {
        entry,
        choice,
        lang,
        input,
        seconds: doc.duration,
        textHash,
        timedHash,
        words: doc.sections.reduce((n, s) => n + s.words.length, 0),
        asrSame: asrReference === textHash,
        timingsSame: timeReference === timedHash,
        asrThreads: x.asrThreads,
        asrSamples: x.asrSamples,
        review: reviewStats(x.review,doc.sections),
        wer: sample ? wer(sample.expected, words, lang) : undefined,
        ms,
        rtf: ms / 1000 / doc.duration,
        firstWordMs: x.firstAsr || null,
        firstLabelMs: x.firstLabel || null,
        finalPatchMs: x.lastPatch,
        patchIntervalMs: {
          n: x.speakerTimes.length,
          p50: percentile(x.speakerTimes, 0.5),
          p95: percentile(x.speakerTimes, 0.95),
        },
        statuses: x.statuses,
        patches: x.patches,
        gaps: x.gaps,
        duplicates: x.duplicates,
        stats,
        live: evaluation(x.live),
        final: evaluation(turns),
        coverage: coverage(doc),
        changes: stats
          ? activityChange(
              doc.duration,
              x.live,
              turns.map((t) => ({ ...t, speaker: t.speaker.replace(/^[0-9a-f]{16}-/, '') })),
            )
          : undefined,
        cpuSeconds,
        coreEquivalent: cpuSeconds / (ms / 1000),
        peakPrivate: Math.max(...usage.map((r) => r.privateMiB)),
        peakRss: Math.max(...usage.map((r) => r.rssMiB)),
        nSamples: usage.length,
        assets: [...new Set(requests)],
      }
      if (stats?.gpuCalls && !report.graphics) report.graphics = await gpuInventory(browser)
      records.push(rec)
      report.external = [...outside]
      await writeFile(output, JSON.stringify({ ...report, updated: new Date().toISOString() }, null, 2))
      console.log(
        edition,
        entry,
        choice,
        stats?.backend.active,
        stats?.backend.reason,
        rec.words,
        'words',
        rec.ms,
        'ms',
        rec.final?.collar.der?.toFixed(4),
        stats?.gpuCalls,
        'GPU calls',
        rec.asrSame ? 'same words' : 'WORDS DIFFER',
      )
      assert.equal(x.micRequests + x.shareRequests, 0)
      assert.equal(x.asrSamples, Math.round(doc.duration * 16000))
      assert(rec.words > 0)
      assert.equal(x.gaps + x.duplicates, 0)
      if (stats) {
        assert(turns.length)
        assert(stats.backend.active !== 'unavailable')
        assert.equal(stats.dropped, 0)
        assert(stats.gpuDispatches >= stats.gpuCalls)
        assert.equal(stats.gpuCalls === 0, stats.gpuDispatches === 0)
        assert.equal(x.confirmed, 1)
        assert.equal(x.through, doc.duration)
        if (choice === 'cpu') {
          assert.equal(stats.gpuCalls, 0)
          assert(!x.statuses.some((s: { active: string }) => s.active === 'checking'))
          assert(!requests.some((r) => /asyncify|gpu-worker|ort\.webgpu/.test(r)))
        }
      } else assert(!doc.speakers?.length && x.patches === 0)
      assert.deepEqual(errors, [])
      assert.equal(outside.size, 0)
    }
  }
  assert(
    records.every((r) => r.asrSame),
    'ASR regression between modes',
  )
  assert(
    records.every((r) => r.timingsSame),
    'Changed word timestamps between modes',
  )
  console.log('PASS', edition, records.length, 'matched ASR imports without external resources')
} finally {
  await closeTestBrowser(launch)
  await host.close()
  await tmp.cleanup()
}
