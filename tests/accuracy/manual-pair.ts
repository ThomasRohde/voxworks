// Real local browser tab, no microphone, no installed user profile.
// Fixtures are controlled regression material and never enter the WER study.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { button, ready, executablePath, scratch, shot } from '../harness.ts'
import { edition, site, runId, mode, prepare, serve, state, resources } from '../diarization/host.ts'
import { audit, verified } from '../diarization/audit.ts'
import { observedSpeakers } from './observed-backend.ts'
import { sha, compare, tokens } from './paired.ts'
import { joinWords } from '../../shared/asr.ts'
import { languages, type Choice, type Locale } from '../../shared/languages.ts'
import examples from '../speech/references.json' with { type: 'json' }

assert.equal(mode, 'cpu')
assert(/^[a-z0-9-]+$/.test(runId))
const title = 'Voxworks controlled manual pair ' + randomUUID()
const cycles = Number(process.env.PAIR_CYCLES ?? 1)
assert(Number.isSafeInteger(cycles) && cycles >= 1 && cycles <= 120)
const languagesInOrder: Choice[] = ['da-DK', 'en-GB']
const choices = Array.from({ length: 6 * cycles }, (_, i) => languagesInOrder[i % 2])
const audioFor = (choice: Choice): Locale => (choice === 'en-GB' || choice === 'auto' ? 'en-US' : choice)
const samples = await Promise.all(
  languagesInOrder.map(async (choice) => {
    const locale = audioFor(choice)
    const ref = examples.find((v) => v.path === locale + '.wav')!
    assert(ref && ref.lang === locale)
    const bytes = await readFile('tests/speech/' + ref.path)
    return { choice, locale, input: sha(bytes), expected: ref.expected, encoded: bytes.toString('base64') }
  }),
)

const tmp = await scratch()
const host = await serve(tmp.dir).catch(async (e) => {
  await tmp.cleanup()
  throw e
})
const browser = await chromium
  .launch({
    executablePath,
    headless: true,
    ignoreDefaultArgs: ['--mute-audio'],
    args: [
      '--disable-audio-output',
      '--disable-background-networking',
      '--disable-gpu',
      '--auto-select-tab-capture-source-by-title=' + title,
    ],
  })
  .catch(async (e) => {
    await host.close()
    await tmp.cleanup()
    throw e
  })
const ctx = await browser.newContext({ locale: 'en-GB', viewport: { width: 1366, height: 850 } })
const page = await ctx.newPage(),
  source = await ctx.newPage()
const external = new Set<string>(),
  errors: string[] = []
ctx.on('request', (req) => {
  if (/^https?:/.test(req.url()) && new URL(req.url()).origin !== new URL(host.url).origin)
    external.add(new URL(req.url()).origin)
})
for (const p of [page, source]) p.on('pageerror', (err) => errors.push(err.name))
const press = async (label: string) => button(page, label).click()
const details: Record<string, unknown> = {}
const report = 'artifacts/paired/switches/' + runId + '-' + edition + '.json'
let passed = false
await mkdir('artifacts/paired/switches', { recursive: true })
try {
  await page.addInitScript({ path: 'tests/diarization/observe.js' })
  await audit(page, 'delivery')
  await audit(page)
  await page.goto(host.url)
  await ready(page)
  const freshLanguage = await page.getByLabel('Recognition language', { exact: true }).inputValue()
  assert.equal(freshLanguage, 'en-GB', 'A fresh en-GB profile must not start on Auto')
  await prepare(page, host, 'all')
  if (site) assert.equal(await page.evaluate(() => navigator.onLine), false)
  await source.setContent('<title>' + title + '</title><button>Arm authorised samples</button>')
  await source.locator('button').click()
  assert.equal(await source.title(), title)
  const lengths = await source.evaluate(
    async (encoded) => {
      const audio = new AudioContext()
      await audio.resume()
      const clips = await Promise.all(
        encoded.map((t) => audio.decodeAudioData(Uint8Array.from(atob(t), (c) => c.charCodeAt(0)).buffer)),
      )
      Reflect.set(
        window,
        'sample',
        (index: number) =>
          new Promise<void>((resolve) => {
            const player = audio.createBufferSource()
            player.buffer = clips[index]
            player.connect(audio.destination)
            player.onended = () => {
              player.disconnect()
              resolve()
            }
            player.start(audio.currentTime + 0.18)
          }),
      )
      return clips.map((v) => v.duration)
    },
    samples.map((s) => s.encoded),
  )
  await page.bringToFront()
  const profile = page.getByLabel('Recognition language', { exact: true })
  const record = button(page, 'Record')
  const deck = page.locator('.transport')
  const active = page.locator('.pair-status')
  const pair = button(page, 'Language Pair DA ↔ EN')
  const saved = async () => page.locator('.save-status.saved').waitFor()
  const reload = async () => {
    await saved()
    const result = await page.reload()
    if (site) assert(result?.fromServiceWorker())
    await ready(page)
  }
  assert.equal(await profile.inputValue(), 'en-GB')
  const options = await profile
    .locator('option')
    .evaluateAll((nodes) => nodes.map((el) => [(el as HTMLOptionElement).value, el.textContent]))
  assert(options.find(([k]) => k === 'auto')?.[1]?.includes('Beta'))
  for (const locale of ['fi-FI', 'sv-SE', 'nb-NO', 'lt-LT', 'da-DK', 'en-GB', 'en-US', 'nn-NO'])
    assert(options.some(([k]) => k === locale))
  await press('Meeting setup')
  const dialog = page.locator('dialog[open]')
  const automatic = dialog.getByRole('switch', { name: 'Danish + English · Auto-switch · Beta' })
  assert.equal(await automatic.getAttribute('aria-checked'), 'false')
  assert.equal(
    await dialog.getByRole('switch', { name: 'Language Pair' }).getAttribute('aria-checked'),
    'false',
  )
  await shot(page, 'pair-' + edition + '-setup')
  await page.keyboard.press('Escape')
  // Auto is a deliberate profile choice. Confirm a fresh reload preserves
  // explicit opt-in and entering Language Pair disables it again.
  await profile.selectOption('da-DK')
  await profile.selectOption('auto')
  await reload()
  assert.equal(await profile.inputValue(), 'auto')
  await pair.click()
  assert.equal(await active.getAttribute('data-language'), 'da-DK')
  await press('Use one language')
  assert.equal(await profile.inputValue(), 'da-DK')
  await shot(page, 'pair-' + edition + '-default')
  // Use two saved profiles. Selecting a manual pair never opts into detection.
  await profile.selectOption('da-DK')
  await pair.click()
  assert.equal(await active.getAttribute('data-language'), 'da-DK')
  await page.locator('.profile').click()
  await dialog.getByLabel('New profile').fill('Review')
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  const second = dialog.getByLabel('Recognition language')
  assert.notEqual(await second.inputValue(), 'auto')
  await second.selectOption('fi-FI')
  await page.keyboard.press('Escape')
  assert.equal(await profile.inputValue(), 'fi-FI')
  await reload()
  assert.equal(await profile.inputValue(), 'fi-FI')
  await page.locator('.profile').click()
  await dialog.locator('.profile-choice').filter({ hasText: 'Personal' }).click()
  await page.keyboard.press('Escape')
  await reload()
  assert.equal(await active.getAttribute('data-language'), 'da-DK')
  await page.getByRole('combobox', { name: 'Audio input', exact: true }).selectOption('system')
  assert.equal(await button(page, 'Speakers').getAttribute('aria-pressed'), 'true')
  await shot(page, 'pair-' + edition + '-ready')
  // Timestamps below use performance.now() from the same Studio page.
  // Read only controls, message types, language, IDs and packet counts.
  await page.evaluate(await readFile('tests/accuracy/observe-pair.js', 'utf8'))
  let lidFetches = 0
  ctx.on('request', (req) => {
    if (req.url().includes('tinylid')) lidFetches++
  })
  const cdp = cycles > 1 ? await browser.newBrowserCDPSession() : undefined
  const timeline = []
  const startUse = cdp ? await resources(cdp) : undefined
  await press('Record')
  const pause = button(page, 'Pause')
  await pause.waitFor()
  await page.waitForFunction(() => Reflect.get(window, 'pairLog').requests[0]?.ready > 0, null, {
    timeout: 45000,
  })
  // Focus the app after the browser has finished showing the chosen tab.
  await page.bringToFront()
  const editor = page.locator('.writing').first()
  if (await editor.isVisible()) {
    await editor.focus()
    await page.keyboard.press('F8')
    assert.equal(await active.getAttribute('data-language'), 'da-DK')
  }
  await pause.focus()
  await page.keyboard.press('Shift+F8')
  assert.equal(await active.getAttribute('data-language'), 'da-DK')
  assert.equal(await page.locator('.pair-swap').getAttribute('aria-keyshortcuts'), 'F8')
  const points = []
  const marker = '[Review 483]'
  for (const [index, choice] of choices.entries()) {
    if (index) {
      if (index === 3) {
        await press('Pause')
        await page.locator('.pair-swap').click()
        await press('Resume')
      } else if (index === 2) {
        await page.keyboard.down('F8')
        await page.keyboard.down('F8')
        await page.keyboard.up('F8')
      } else await page.keyboard.press('F8')
    }
    assert.equal(await active.getAttribute('data-language'), choice)
    // Do not wait for the decoder before playing the next voice.
    const at = await page.evaluate(() => Reflect.get(window, 'measurements').samples / 16000)
    const played = source.evaluate((i) => Reflect.get(window, 'sample')(i), index % 2)
    if (cdp && index % 6 === 4) {
      // Only after the one intentional Pause. Drift between these samples
      // does not charge a paused application for wall time.
      const clock = await page.evaluate(() => {
        const x = Reflect.get(window, 'measurements')
        return {
          stamp: performance.now(),
          seconds: x.samples / 16000,
          waiting: (x.samples - x.asrSamples) / 16000,
          speakerWaiting: x.samples / 16000 - x.through,
          gaps: x.gaps,
          duplicates: x.duplicates,
        }
      })
      const usage = await resources(cdp)
      const row = { ...clock, ...usage, index }
      timeline.push(row)
      console.log('Pair clock', JSON.stringify(row))
    }
    if (index === 0) {
      await delay(3500)
      await shot(page, 'pair-' + edition + '-live')
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 })
        await shot(page, 'pair-' + edition + '-mobile-' + width)
        const fit = await deck.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 &&
            el.querySelector('.hand-switch')!.getBoundingClientRect().right <= innerWidth,
        )
        assert(fit, 'The live control must fit at ' + width)
        const toolbar = await page
          .locator('.editor-bar')
          .evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
        assert(toolbar, 'The editing toolbar must fit at ' + width)
      }
      await page.setViewportSize({ width: 1366, height: 850 })
      await press('Edit text')
      await editor.focus()
      await page.keyboard.press('F8')
      assert.equal(await active.getAttribute('data-language'), 'da-DK')
      await page.keyboard.press('Control+Home')
      await page.keyboard.insertText(marker + ' ')
      await press('Conversation')
      await pause.focus()
    }
    await played
    points.push({ at, choice, duration: lengths[index % 2] })
    await delay(220)
    assert(await pause.isVisible())
  }
  const stop = performance.now()
  await press('Stop')
  await record.waitFor({ timeout: 75000 })
  await saved()
  const stopMs = performance.now() - stop
  const { metrics, ended, log } = await page.evaluate(() => ({
    metrics: Reflect.get(window, 'measurements'),
    ended: Reflect.get(window, 'ended')(),
    log: Reflect.get(window, 'pairLog'),
  }))
  const checked = await verified(page, metrics)
  const execution = await observedSpeakers(page, mode, metrics.statuses)
  const doc = (await state(page, host.home)).find((d) => d.kind === 'dictate' && d.speakers?.length)
  assert(doc && !doc.incomplete)
  const sheet = doc.speakers![0],
    section = doc.sections[0]
  const words = section.words
  const runs = section.languageRuns ?? []
  log.requests.sort((a: any, b: any) => a.sample - b.sample)
  const boundaries = log.changes.map((change: any, i: number) => {
    const step = log.requests[i + 1]
    return {
      method: i === 2 ? 'paused-button' : 'F8',
      to: change.label,
      sample: change.sample,
      queued: change.queued,
      visible: change.visible,
      focus: change.focus,
      flush: log.requests[i]?.flush - change.at,
      flushed: log.requests[i]?.flushed - change.at,
      prepared: step?.lang,
      routedSample: step?.sample,
      feedback: change.feedback - change.at,
      frame: change.frame - change.at,
      sent: step?.sent - change.at,
      ready: step?.ready - change.at,
      packet: step?.firstPacket - change.at,
      firstWords: step?.firstWords - change.at,
    }
  })
  const labels = points.map(({ at, duration }, i) => {
    const start = at + 0.18,
      end = start + duration
    const voices = new Map<string, number>()
    for (const t of sheet.turns) {
      const seconds = Math.min(t.end, end) - Math.max(t.start, start)
      if (seconds > 0 && !t.speaker.endsWith('-unknown'))
        voices.set(t.speaker, (voices.get(t.speaker) ?? 0) + seconds)
    }
    const who = [...voices.entries()].sort((a, b) => b[1] - a[1])[0]
    const group = words.filter(
      (w) =>
        (w.start + w.end) / 2 >= (runs[i]?.start ?? at) &&
        (w.start + w.end) / 2 < (runs[i + 1]?.start ?? Infinity),
    )
    const { locale, input, expected } = samples[i % 2]
    const target = tokens(expected, locale)
    const actual = tokens(joinWords(group), locale)
    const edges = [target[0], target.at(-1)]
    return {
      locale,
      input,
      words: group.length,
      speaker: who?.[0],
      voiced: who?.[1],
      scores: compare(expected, joinWords(group), locale),
      exactEdges: actual[0] === edges[0] && actual.at(-1) === edges[1],
      copies: edges.map((w) => actual.filter((k) => k === w).length),
    }
  })
  const stable =
    labels.every((a, i) => a.speaker && a.speaker === labels[i % 2].speaker) &&
    labels[0].speaker !== labels[1].speaker
  const until = Date.now() + 5000
  while (page.workers().length && Date.now() < until) await delay(60)
  Object.assign(details, {
    checks: checked,
    runs,
    labels,
    stable,
    sharings: metrics.shareRequests,
    microphones: metrics.micRequests,
    samples: metrics.samples,
    decoded: metrics.asrSamples,
    workers: page.workers().length,
    ended,
    lidFetches,
    preload: log.preload,
    probes: log.probes,
    firstReady: log.requests[0].ready - log.began,
    boundaries,
    backend: execution.active,
    cycles,
    stopMs,
    timeline,
    startUse,
    clock: metrics.languages,
    threads: metrics.asrThreads,
    freshLanguage,
    confirmed: metrics.confirmed,
    profilePersistence: true,
    siteOffline: site,
    engine: browser.version(),
  })
  console.table(boundaries.slice(-5))
  console.table(
    labels.slice(-6).map(({ locale, words, voiced, exactEdges, copies }) => ({
      locale: languages[locale].name,
      words,
      voiced,
      exactEdges,
      copies,
    })),
  )
  assert.equal(page.workers().length, 0)
  assert(ended && metrics.videoEnded && metrics.captured === 'browser')
  assert.equal(metrics.shareRequests, 1)
  assert.equal(
    metrics.micRequests +
      metrics.gaps +
      metrics.duplicates +
      metrics.badLane +
      metrics.review.errors +
      checked.nonZeroExpired,
    0,
  )
  assert.equal(metrics.confirmed, 1)
  assert.equal(metrics.through, metrics.samples / 16000)
  assert.equal(execution.active, 'cpu')
  assert.equal(log.probes + metrics.review.probes + metrics.probes.length + lidFetches, 0)
  assert.deepEqual([...new Set(log.preload)].sort(), ['da-DK', 'en-GB'])
  assert(log.preload.length >= 2 && log.preload.length <= 3)
  assert.equal(section.text.split(marker).length, 2, 'A typed edit must survive all switches')
  assert(!section.original.includes(marker), 'The original ASR evidence must remain intact')
  for (const [i, requested] of log.requests.entries()) {
    assert.equal(requested.firstAt, requested.sample)
    assert.equal(requested.end, log.requests[i + 1]?.sample ?? metrics.samples)
  }
  assert(!doc.sections.some((s) => s.audioId))
  assert(labels.every((v) => v.words > 0))
  assert(words.every((w, i) => w.start >= 0 && w.end > w.start && (!i || w.start >= words[i - 1].start)))
  assert.deepEqual(
    runs.map((r) => r.language),
    choices,
  )
  assert.equal(boundaries.length, choices.length - 1)
  for (const [i, change] of boundaries.entries()) {
    assert.equal(change.visible, 'visible')
    assert(change.focus, 'The foreground window must have focus when changing language')
    assert.equal(change.sample, change.routedSample)
    assert.equal(change.routedSample, Math.round(runs[i + 1].start * 16000))
    assert.equal(change.prepared, change.to)
    for (const field of ['feedback', 'frame', 'sent', 'ready', 'packet', 'firstWords'])
      assert(Number.isFinite(change[field]) && change[field] >= 0, field)
  }
  assert(runs.every((r, i) => !i || r.start > runs[i - 1].start))
  await reload()
  assert.equal(await active.getAttribute('data-language'), 'en-GB')
  await press('Use one language')
  assert.equal(await profile.inputValue(), 'da-DK')
  const reopened = (await state(page, host.home)).find((d) => d.id === doc.id)
  assert.deepEqual(reopened?.sections[0].languageRuns, runs)
  assert.equal(reopened?.sections[0].text, section.text)
  Object.assign(details, { manualEditPreserved: true })
  assert.deepEqual(reopened?.speakers, doc.speakers)
  await press('Settings')
  await dialog.getByLabel('Appearance', { exact: true }).selectOption('dark')
  await dialog.getByLabel('Interface language', { exact: true }).selectOption('da-DK')
  await page.keyboard.press('Escape')
  await press('Sprogpar DA ↔ EN')
  assert.equal(await active.getAttribute('data-language'), 'en-GB')
  await press('Lås til dansk')
  await page.keyboard.press('F8')
  assert.equal(await active.getAttribute('data-language'), 'da-DK', 'The shortcut is inactive outside a take')
  await page.setViewportSize({ width: 390, height: 844 })
  await shot(page, 'pair-' + edition + '-dansk')
  assert(await active.isVisible())
  Object.assign(details, { danishDarkMode: true, betaOptInAndExit: true })
  assert.equal(errors.length + external.size, 0)
  assert(stable, 'Two recurring voices must keep their IDs')
  assert(
    labels.every((r) => r.exactEdges && r.copies.every((n) => n === 1)),
    'Each opening and closing word must occur exactly once',
  )
  passed = true
  console.log(edition, 'manual pair, one share, no identifier', metrics.samples, 'samples')
} catch (e) {
  await shot(page, 'pair-' + edition + '-inspect').catch(() => {})
  console.error(
    'Stage',
    page.url().startsWith(host.url),
    await page.locator('dialog[open]').count(),
    await page.locator('.pair-status').count(),
  )
  throw e
} finally {
  await ctx.close()
  await browser.close()
  await host.close()
  await tmp.cleanup()
  await writeFile(
    report,
    JSON.stringify(
      {
        edition,
        site,
        pin: host.pin,
        mode,
        passed,
        details,
        errors,
        external: [...external],
        note: 'Controlled human read speech repeated in one manual take. Each switch is measured from the event in Studio. Frame is the next animation frame. First words include the source gap. The button was tested while paused. Timing is descriptive.',
      },
      null,
      2,
    ) + '\n',
    { flag: 'wx' },
  )
}
