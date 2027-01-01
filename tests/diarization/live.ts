import { reviewStats } from './review-stats.ts'
import { chromium, type Page } from 'playwright'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { appendFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { cpus, totalmem } from 'node:os'
import { closeTestBrowser, button, executablePath, scratch, shot } from '../harness.ts'
import {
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
import { annotated, mixedSources, encoded } from './audio.ts'
import { inject, fault, during } from './fault.ts'
import { score, activityChange, type Reference } from './score.ts'
import { coverage } from './coverage.ts'
import { languageCheck } from './languages.ts'
import { audit, overlapSamples, verified } from './audit.ts'
import type { SpeakerStats, SpeakerTurn } from '../../shared/speakers/types.ts'

const fixture = process.env.CASE ? await annotated(process.env.CASE, process.env.SPLIT) : await mixedSources()
const mixed = !!fixture.mic
// Only synthetic source generators use this option. Never inject changes
// into the application context. Preserve both clocks in the report.
const fixtureMs = Number(process.env.FIXTURE_MS ?? 0)
assert([0,50].includes(fixtureMs))
const bilingual = process.env.BILINGUAL === '1'
const seconds = Number(process.env.SECONDS || (mixed ? 75 : fixture.loop))
assert(seconds >= 12 && seconds <= 4 * 3600)
const tmp = await scratch()
const host = await serve(tmp.dir)
const id = 'Voxworks controlled tab ' + randomUUID()
const log = join(dest, runId + '.jsonl')
const output = join(dest, runId + '.json')
const startTime = new Date().toISOString()
await writeFile(log, '')
const launch = await chromium.launch({
  executablePath,
  headless: true,
  ignoreDefaultArgs: ['--mute-audio'],
  args: [
    '--disable-audio-output',
    '--disable-background-networking',
    '--auto-select-tab-capture-source-by-title=' + id,
    ...(disableGpu ? ['--disable-gpu'] : []),
  ],
})
const browser = await launch.newBrowserCDPSession()
const ctx = await launch.newContext({ locale: 'en-GB', viewport: { width: 1366, height: 768 } })
const page = await ctx.newPage()
const source = await ctx.newPage()
const workers: { name: string; start: number; end?: number }[] = []
page.on('worker', (worker) => {
  const name = worker.url().split('/').pop()!
  const entry: (typeof workers)[number] = { name, start: Date.now() }
  workers.push(entry)
  worker.on('close', () => {
    entry.end = Date.now()
  })
})

let writes = 0,
  bytesPosted = 0
page.setDefaultTimeout(45000)
const outside = new Set<string>(),
  engine = new Set<string>(),
  errors: string[] = []
ctx.on('request', (req) => {
  const url = req.url()
  if (url.startsWith(host.url) && ['POST', 'PUT'].includes(req.method())) {
    writes++
    bytesPosted += Number(req.headers()['content-length'] ?? req.postDataBuffer()?.byteLength ?? 0)
  }
  if (/^https?:/.test(url) && !url.startsWith(host.url)) outside.add(new URL(url).origin)
  if (url.includes('/engine/')) engine.add(url.split('/').pop()!)
})
page.on('pageerror', (e) => errors.push(e.message.slice(0, 110)))
page.on('console', (e) => {
  if (e.type() === 'error') console.log('error', e.text().slice(0, 125))
})
const probe = (p: Page) => p.evaluate(() => Reflect.get(window, 'measurements'))
const readings = async () => {
  const text = await page.locator('.voice-backend').first().getAttribute('data-stats', { timeout: 3000 })
  assert(text, 'Missing speaker status')
  return JSON.parse(text) as SpeakerStats
}
const playAt = async (p: Page, when: number) =>
  p.evaluate((when) => {
    const ctx = Reflect.get(window, 'virtualMic') as AudioContext
    const src = Reflect.get(window, 'playSource') as AudioBufferSourceNode
    const time = ctx.currentTime + (when - (performance.timeOrigin + performance.now())) / 1000
    if (time < ctx.currentTime) throw Error('Missed scheduled start')
    Reflect.set(window, 'sourceStart', time)
    src.start(time)
  }, when)
const clock = (p: Page) =>
  p.evaluate(() => {
    const ctx = Reflect.get(window, 'virtualMic') as AudioContext
    return ctx.currentTime - Number(Reflect.get(window, 'sourceStart'))
  })
const install = async (p: Page, audio: Float32Array) =>
  p.evaluate(
    async (data) => {
      const opts = data.ms ? {latencyHint: data.ms / 1000} : undefined
      const ctx: AudioContext = Reflect.get(window, 'virtualMic') ?? new AudioContext(opts)
      await ctx.resume()
      Reflect.set(window, 'virtualMic', ctx)
      const src = ctx.createBufferSource()
      src.buffer = await ctx.decodeAudioData(Uint8Array.from(atob(data.text), (c) => c.charCodeAt(0)).buffer)
      src.loop = data.loop
      src.connect(Reflect.get(window, 'virtualOutput') ?? ctx.destination)
      Reflect.set(window, 'playSource', src)
      return {rate:ctx.sampleRate,base:ctx.baseLatency}
    },
    { text: await encoded(audio), loop: mixed, ms:fixtureMs },
  )
const samples: Record<string, number>[] = []
function checkLabels(turns: SpeakerTurn[], duration: number, offset: number) {
  const checks: Record<string, Record<string, number>> = {}
  let i = 0
  for (let base = offset; base < duration; base += fixture.loop) {
    for (const src of fixture.talks) {
      const midpoint = base + (src.start + src.end) / 2
      if (midpoint >= duration) continue
      while (i < turns.length && turns[i].end <= midpoint) i++
      // During overlap only the corresponding input can pass a checkpoint.
      const source = src.speaker === 'local' ? 'mic' : 'shared'
      let hit = 'absent'
      for (let j = i; j < turns.length && turns[j].start <= midpoint; j++) {
        const turn = turns[j]
        if (turn.end > midpoint && turn.source === source) {
          hit = turn.speaker.replace(/^[0-9a-f]{16}-/, '')
          if (!hit.endsWith('-unknown')) break
        }
      }
      const slot = (checks[src.speaker] ??= {})
      slot[hit] = (slot[hit] ?? 0) + 1
    }
  }
  return checks
}
try {
  const injected = await inject(tmp.dir)
  let renamed = false
  await page.addInitScript({ path: 'tests/diarization/observe.js' })
  await audit(page, 'delivery')
  if (fault || bilingual) await audit(page)
  await prepare(page, host, bilingual)
  if (bilingual) {
    await button(page, 'Meeting setup').click()
    await page.getByRole('switch', { name: 'Danish + English · Auto-switch · Beta' }).click()
    await page.locator('dialog[open]').getByRole('button', { name: 'Save', exact: true }).click()
  }
  const pageProbe = await ctx.newCDPSession(page)
  assert(await page.evaluate(() => typeof navigator.mediaDevices.getDisplayMedia === 'function'))
  await page.evaluate(({mixed, fixtureMs}) => {
    Reflect.set(window, 'allowFixtureMic', mixed)
    Reflect.set(window, 'fixtureLatency', fixtureMs / 1000)
  }, {mixed, fixtureMs})
  await source.setContent('<title>' + id + '</title><button>Arm authorised test audio</button>')
  await source.locator('button').click()
  const tabClock = await install(source, fixture.tab)
  assert.equal(await source.title(), id)
  await page.bringToFront()
  await page
    .getByRole('combobox', { name: 'Audio input', exact: true })
    .selectOption(mixed ? 'both' : 'system')
  if (mixed) await shot(page, 'speaker-' + edition + '-ready')
  const base = await resources(browser)
  const before = Date.now()
  await button(page, 'Record').click()
  await button(page, 'Pause').waitFor()
  if (fixture.mic) await install(page, fixture.mic)
  await page.waitForFunction(() => Reflect.get(window, 'measurements').start > 0)
  const info = await probe(page)
  assert.equal(info.captured, 'browser')
  assert.equal(info.micRequests, Number(mixed))
  assert.equal(info.shareRequests, 1)
  assert.equal(info.videoEnded, true)
  const when = Date.now() + 1000
  const offset = (when - info.start) / 1000
  await Promise.all([playAt(source, when), mixed ? playAt(page, when) : undefined])
  console.log(
    runId,
    launch.version(),
    new Date(when).toISOString(),
    'scheduled',
    seconds,
    'seconds, warm start',
    offset,
    's',
  )
  const record = async () => {
    const [stats, tab, mic, counters, res, heap, dom] = await Promise.all([
      readings(),
      clock(source),
      mixed ? clock(page) : 0,
      page.evaluate(() => {
        const x = Reflect.get(window, 'measurements')
        return {
          start: x.start,
          samples: x.samples,
          through: x.through,
          asrSamples: x.asrSamples,
          commits: x.asrCommits,
          updates: x.asrUpdates,
          patches: x.patches,
          maxGap: x.longestGap,
          now: performance.timeOrigin + performance.now(),
          tags: document.querySelectorAll('.voice-key').length,
          words: document.querySelector('.metadata')?.textContent?.match(/(\d+) words/)?.[1] ?? '',
        }
      }),
      resources(browser),
      pageProbe.send('Runtime.getHeapUsage'),
      pageProbe.send('Memory.getDOMCounters'),
    ])
    const wall = (counters.now - when) / 1000
    const elapsed = counters.samples / 16000
    const row = {
      wall,
      tab,
      mic,
      elapsed,
      driftMs: 1000 * (elapsed - wall - offset),
      tabSkewMs: 1000 * (tab - wall),
      micSkewMs: mixed ? 1000 * (mic - wall) : 0,
      through: counters.through,
      asr: counters.asrSamples / 16000,
      words: Number(counters.words),
      updates: counters.updates,
      commits: counters.commits,
      patches: counters.patches,
      tags: counters.tags,
      longestPacketGapMs: counters.maxGap,
      queue: stats.queue,
      peakQueue: stats.peakQueue,
      asrPeak: stats.peakAsrQueue,
      dropped: stats.dropped,
      cpuCalls: stats.cpuCalls,
      gpuCalls: stats.gpuCalls,
      ...res,
      jsMiB: Math.round(heap.usedSize / 1048576),
      backingMiB: Math.round(heap.backingStorageSize / 1048576),
      nodes: dom.nodes,
      listeners: dom.jsEventListeners,
      writes,
      postedMiB: Math.round(bytesPosted / 1048576),
    }
    samples.push(row)
    await appendFile(log, JSON.stringify(row) + '\n')
    console.log(
      runId,
      wall.toFixed(1),
      Math.round(row.driftMs) + 'ms',
      row.updates,
      'words updates',
      row.patches,
      'patches',
      row.tags,
      'speakers',
      row.dropped,
      'skipped',
      res.privateMiB,
      'MiB',
      stats.backend.active,
    )
    assert.notEqual(stats.backend.active, 'unavailable')
    assert(row.elapsed > 0)
    if (samples.length > 1) assert(row.elapsed > samples.at(-2)!.elapsed + 0.1, 'Capture stalled')
    if (mixed && samples.length === 2) await shot(page, 'speaker-' + runId + '-live')
  }
  const pace = seconds >= 600 ? 60 : seconds >= 120 ? 15 : 10
  const waits = new Set([
    5,
    12,
    25,
    ...Array.from({ length: Math.floor(seconds / pace) }, (_, i) => (i + 1) * pace),
  ])
  for (const stamp of [...waits].sort((a, b) => a - b)) {
    if (seconds - stamp < 4) continue
    await delay(Math.max(0, when + stamp * 1000 - Date.now()))
    await record()
    if (fault && !renamed && stamp >= 10) {
      await page
        .getByRole('button', { name: /^Rename throughout/ })
        .first()
        .click()
      const edit = page.locator('dialog[open]')
      await edit.getByRole('textbox').fill('Review voice')
      await edit.getByRole('button', { name: 'Save', exact: true }).click()
      await page.locator('.voice-key').filter({ hasText: 'Review voice' }).first().waitFor()
      renamed = true
    }
  }
  await delay(Math.max(0, when + seconds * 1000 - Date.now()))
  const end = await page.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>('.record[aria-label="Stop"]')
    if (!button) throw Error('Recording ended early')
    const x = Reflect.get(window, 'measurements')
    x.seenWhileRecording = x.uiLabel > 0
    x.delivery = Reflect.get(window, 'delivery').summary()
    Reflect.deleteProperty(window, 'delivery')
    const stamp = performance.timeOrigin + performance.now()
    button.click()
    return stamp
  })
  await button(page, 'Record').waitFor({ timeout: 60000 })
  const finishMs = Date.now() - end
  await page.locator('.save-status.saved').waitFor()
  const visibleCursor = await page.locator('.voice-scroll').evaluate((el) => {
    const row = el.querySelector('[data-current=true]')?.getBoundingClientRect()
    const frame = el.getBoundingClientRect()
    return !!row && row.bottom > frame.top && row.top < frame.bottom
  })
  const x = await probe(page)
  const packets = fault || bilingual ? await verified(page, x, bilingual) : undefined
  const stats = await readings()
  const last = await resources(browser)
  // Terminate is asynchronous. Include browser target destruction in the
  // shutdown check, with a bounded wait outside the measured Stop latency.
  const workerTargets = async () =>
    (await browser.send('Target.getTargets')).targetInfos
      .filter((t) => t.type === 'worker')
      .map((t) => t.url.split('/').pop())
  let remaining = await workerTargets()
  const until = Date.now() + 5000
  while ((remaining.length || page.workers().length) && Date.now() < until) {
    await delay(100)
    remaining = await workerTargets()
  }
  const remainingWorkers = page.workers().length
  if (remainingWorkers || remaining.length) console.log('After Stop', workers, remaining)
  // Exercise the long transcript after Stop before the optional heap probe.
  // This also checks that the current turn moves with the virtualized page.
  if (seconds >= 600) {
    const indicator = page.locator('.conversation footer span')
    const pos = (await indicator.innerText()).split(' / ').map(Number)
    assert(pos[0] === pos[1] && pos[1] > 48, 'Expected the last page at Stop')
    const nav = page.locator('.conversation footer button')
    await nav.first().click()
    assert.equal(await indicator.innerText(), pos[1] - 1 + ' / ' + pos[1])
    await nav.last().click()
    assert.equal(await indicator.innerText(), pos.join(' / '))
  }
  if (mixed) await shot(page, 'speaker-' + runId + '-done')
  let released
  // Diagnostic snapshot after Stop, outside all latency and resource measures.
  if (seconds >= 600) {
    await pageProbe.send('HeapProfiler.collectGarbage')
    const heap = await pageProbe.send('Runtime.getHeapUsage')
    const dom = await pageProbe.send('Memory.getDOMCounters')
    released = {
      ...(await resources(browser)),
      jsMiB: Math.round(heap.usedSize / 1048576),
      backingMiB: Math.round(heap.backingStorageSize / 1048576),
      nodes: dom.nodes,
      listeners: dom.jsEventListeners,
    }
  }
  const docs = await state(page, host.home)
  const doc = docs.find((d) => d.kind === 'dictate' && d.speakers?.length)
  assert(doc?.speakers?.length, 'Transcript missing speaker data')
  const turns = doc.speakers[0].turns
  const section = doc.sections[0]
  const wall = (end - when) / 1000
  const real = fixture.reference
  const clip = (turns: SpeakerTurn[]) =>
    turns
      .map((t) => ({ ...t, start: Math.max(0, t.start - offset), end: Math.min(seconds, t.end - offset) }))
      .filter((t) => t.end > t.start)
  const ref: Reference | undefined = real && {
    ...real,
    seconds,
    turns: real.turns.filter((t) => t.start < seconds).map((t) => ({ ...t, end: Math.min(t.end, seconds) })),
  }
  const metrics = (t: SpeakerTurn[]) =>
    ref
      ? {
          collar: score(ref, clip(t)),
          strict: score(ref, clip(t), 0),
          single: score(ref, clip(t), 0.25, false),
        }
      : undefined
  const latency = (v: number[]) => ({
    n: v.length,
    p50: percentile(v, 0.5),
    p95: percentile(v, 0.95),
    max: Math.max(0, ...v),
  })
  const pins = host.pin
  const onset = real?.turns.length
    ? Math.min(...real.turns.map((t) => t.start))
    : Math.min(...fixture.talks.map((t) => t.start))
  const firstLabelAfterSpeechMs = x.firstLabel ? x.firstLabel - 1000 * (offset + onset) : null
  const report = {
    startTime,
    completed: new Date().toISOString(),
    browser: launch.version(),
    graphics: await gpuInventory(browser),
    cpu: cpus()[0].model,
    logical: cpus().length,
    ram: totalmem(),
    mode,
    disableGpu,
    edition,
    pins,
    offline: site,
    isolated: !site,
    case: fixture.reference?.id ?? 'mixed',
    inputSha: sha(new Uint8Array(fixture.tab.buffer)),
    micSha: fixture.mic ? sha(new Uint8Array(fixture.mic.buffer)) : undefined,
    seconds,
    wall,
    offset,
    elapsed: x.samples / 16000,
    source: x.captured,
    clocks: {fixtureMs, tab:tabClock, mic:info.micClock, recorder:info.recorderClock},
    micRequests: x.micRequests,
    videoEnded: x.videoEnded,
    ended: await page.evaluate(() => Reflect.get(window, 'ended')()),
    cpuSeconds: last.cpuSeconds - base.cpuSeconds,
    coreEquivalent: (last.cpuSeconds - base.cpuSeconds) / ((end - before) / 1000),
    base,
    last,
    peakPrivate: Math.max(last.privateMiB, ...samples.map((s) => s.privateMiB)),
    peakRss: Math.max(last.rssMiB, ...samples.map((s) => s.rssMiB)),
    drift: latency(samples.map((r) => Math.abs(r.driftMs))),
    asrUpdates: x.asrUpdates,
    asrCommits: x.asrCommits,
    lastAsrSec: x.lastAsrSec,
    asrThreads: x.asrThreads,
    asrSamples: x.asrSamples,
    review: reviewStats(x.review, doc.sections),
    pcmAudit: packets
      ? {
          ...packets,
          expiredInSpeech: overlapSamples(packets.expired, turns),
          expiredInReference: ref ? overlapSamples(packets.expired, ref.turns, offset) : undefined,
        }
      : undefined,
    samples: x.samples,
    packets: x.packets,
    firstWordMs: x.firstAsr,
    firstLabelMs: x.firstLabel,
    words: section.words.length,
    wordHash: sha(section.original),
    rtf: stats.modelMs / 1000 / stats.seconds,
    stats,
    finishMs,
    firstLabelAfterSpeechMs,
    bilingual,
    languages: x.languages,
    starts: x.starts,
    probes: x.probes,
    languageCheck: bilingual && ref ? languageCheck(ref, x.starts, offset) : undefined,
    writes,
    bytesPosted,
    peakPageJsMiB: Math.max(...samples.map((s) => s.jsMiB)),
    speakerDelayMs: latency(x.delay),
    asrDelayMs: latency(x.asrDelay),
    statuses: x.statuses,
    uiLabelAfterSpeechMs: x.uiLabel ? x.uiLabel - 1000 * (offset + onset) : null,
    deliveryMs: x.delivery,
    speakerPipelineMs: latency(x.speakerPipeline),
    asrPipelineMs: latency(x.asrPipeline),
    workers,
    remainingWorkers,
    remaining,
    released,
    visibleCursor,
    coverage: coverage(doc),
    patches: x.patches,
    through: x.through,
    duplicatePatches: x.duplicates,
    gaps: x.gaps,
    confirmed: x.confirmed,
    turns: turns.length,
    live: metrics(x.live),
    final: metrics(turns),
    labels: mixed ? checkLabels(turns, section.duration, offset) : undefined,
    provisionalLabels: mixed ? checkLabels(x.live, section.duration, offset) : undefined,
    changes: activityChange(
      section.duration,
      x.live,
      turns.map((t) => ({ ...t, speaker: t.speaker.replace(/^[0-9a-f]{16}-/, '') })),
    ),
    injected,
    renamePreserved: renamed ? Object.values(doc.speakers[0].names).includes('Review voice') : undefined,
    registryRequests: host.registryRequests,
    engine: [...engine],
    external: [...outside],
    errors,
  }
  await writeFile(output, JSON.stringify(report, null, 2))
  assert.equal(x.samples, x.asrSamples + (packets?.silenceOmitted ?? 0) + (packets?.nonZeroExpired ?? 0))
  assert.equal(x.samples / 16000, x.through)
  assert.equal(stats.dropped, 0)
  assert(stats.gpuDispatches >= stats.gpuCalls)
  assert.equal(stats.gpuCalls === 0, stats.gpuDispatches === 0)
  assert.equal(x.duplicates + x.gaps + x.badLane, 0)
  assert.equal(x.confirmed, 1)
  assert.equal(report.ended, true)
  assert.deepEqual(remaining, [])
  assert.equal(remainingWorkers, 0)
  assert(visibleCursor, 'Selected position after Stop must be on screen')
  assert(x.seenWhileRecording, 'Speaker not visible during capture')
  assert(x.speakerPipeline.length === x.patches && x.asrPipeline.length > 0, 'Missing packet observations')
  assert(x.delivery.words.n && x.delivery.labelled.n, 'Missing full-window observations')
  assert(section.words.length && turns.length)
  assert.equal(doc.incomplete, false)
  assert(!section.audioId)
  assert.equal(outside.size, 0)
  assert.deepEqual(errors, [])
  assert.equal(section.duration, x.samples / 16000)
  assert(Math.abs(section.duration - offset - wall) < Math.max(0.5, seconds * 0.001))
  if (bilingual) {
    assert.deepEqual([...new Set<string>(x.languages.map((event: { lang: string }) => event.lang))].sort(), [
      'da-DK',
      'en-GB',
    ])
    if (ref?.split === 'bilingual') {
      assert.equal(
        report.languageCheck?.majority,
        2,
        'The expected decoder must handle most speech in each half',
      )
    }
  }
  if (mode === 'cpu') {
    assert.equal(stats.gpuCalls, 0)
    assert(!x.statuses.some((s: { active: string }) => s.active === 'checking'))
    if (!site) assert(![...engine].some((s) => s.includes('asyncify') || s.includes('webgpu')))
  }
  if (fault) {
    assert(report.renamePreserved)
    assert.equal(stats.backend.active, 'cpu')
    assert.equal(stats.backend.reason, fault)
    if (during) {
      assert.equal(stats.gpuCalls, 6)
      assert.equal(stats.replays, 1)
      assert(stats.cpuCalls > 1)
      assert(stats.backend.recoveryMs !== undefined)
      const exit = x.statuses.find((s: { reason: string }) => s.reason === fault)
      assert(x.lastAsrSec > exit.at)
    } else {
      assert.equal(stats.gpuCalls, 0)
      assert.equal(stats.replays, 0)
    }
  }
  if (seconds >= 5400) assert(wall >= 5400)
  console.log('PASS', runId, stats.backend, report.firstLabelMs, report.words, report.labels ?? report.final)
} catch (e) {
  console.error(e)
  if (mixed) await shot(page, 'speaker-' + runId + '-error').catch(() => undefined)
  console.error('diagnostics', await readings().catch(() => undefined), [...engine], [...outside], errors)
  process.exitCode = 1
} finally {
  await closeTestBrowser(launch)
  await host.close()
  await tmp.cleanup()
}
