import { voice } from './fixtures.ts'
// One recording and one synthetic voice on one microphone, then separate. Inputs are
// fixture audio in a private browser. No real microphone or desktop access.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Page } from 'playwright'
import { closeTestBrowser, button, executablePath, ready, scratch, shot } from '../harness.ts'
import type { SpeakerTurn } from '../../shared/speakers/types.ts'
import { dest, edition, mode, prepare, serve, site, state } from './host.ts'
import { audit, verified } from './audit.ts'

assert.equal(mode, 'cpu')
const tmp = await scratch()
const host = await serve(tmp.dir)
const id = 'Voxworks fixture room ' + randomUUID()
const edge = await chromium.launch({
  executablePath,
  headless: true,
  ignoreDefaultArgs: ['--mute-audio'],
  args: [
    '--disable-background-networking',
    '--disable-audio-output',
    '--disable-gpu',
    '--auto-select-tab-capture-source-by-title=' + id,
  ],
})
const ctx = await edge.newContext({ locale: 'en-GB', viewport: { width: 1366, height: 850 } })
ctx.setDefaultTimeout(45000)
const external = new Set<string>()
const errors: string[] = []
ctx.on('request', (req) => {
  const url = req.url()
  if (/^https?:/.test(url) && !url.startsWith(host.url)) external.add(new URL(url).origin)
})
ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)))
const page = await ctx.newPage()
const press = (s: string) => button(page, s).click()
const count = () => page.evaluate(() => Number(Reflect.get(window, 'measurements').samples))
const activeAudio = () => page.evaluate(() => Reflect.get(window, 'activeAudio')())
const micEnabled = () =>
  page.evaluate(() => Reflect.get(window, 'virtualOutput').stream.getAudioTracks()[0].enabled)
const synthetic = (clip: number) => readFile(voice(clip), 'base64')
const [first, returning, suppressed] = await Promise.all([synthetic(1), synthetic(7), synthetic(4)])
const second = await readFile('tests/speech/en-US.wav', 'base64')
async function play(p: Page, clip: string, limit = 0) {
  await p.evaluate(
    async ({ text, limit, tab }) => {
      const ac: AudioContext = tab ? new AudioContext() : Reflect.get(window, 'virtualMic')
      await ac.resume()
      const out = ac.createBufferSource()
      out.buffer = await ac.decodeAudioData(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer)
      out.connect(tab ? ac.destination : Reflect.get(window, 'virtualOutput'))
      await new Promise<void>((resolve) => {
        out.onended = () => resolve()
        out.start(0, 0, limit || out.buffer!.duration)
      })
      out.disconnect()
      if (tab) await ac.close()
    },
    { text: clip, limit, tab: p !== page },
  )
}
type Sample = { source: 'mic' | 'shared'; start: number; end: number }
const samples: Sample[] = []
async function sample(p: Page, clip: string, muted = false) {
  await delay(1100)
  const start = await count()
  await Promise.all([play(p, clip), muted ? play(page, suppressed) : null])
  await delay(280)
  samples.push({ source: p === page ? 'mic' : 'shared', start: start / 16000, end: (await count()) / 16000 })
}
function dominant(turns: SpeakerTurn[], interval: Sample) {
  const votes = new Map<string, number>()
  for (const t of turns) {
    const common = Math.min(t.end, interval.end) - Math.max(t.start, interval.start)
    if (common <= 0.02) continue
    assert.equal(t.source, interval.source, 'Wrong source or audio leaked through mute')
    if (!t.speaker.endsWith('-unknown')) votes.set(t.speaker, (votes.get(t.speaker) ?? 0) + common)
  }
  const top = [...votes].sort((a, b) => b[1] - a[1])[0]
  assert(top && top[1] > 1, 'Expected one second of assigned speech for each reader')
  return top[0]
}
const previous = new Set<string>()
async function run(both: boolean) {
  samples.length = 0
  let tab
  if (both) {
    tab = await ctx.newPage()
    await tab.setContent('<title>' + id + '</title><button>Arm authorised test audio</button>')
    await tab.locator('button').click()
    await page.bringToFront()
  }
  const old = new Set((await state(page, host.home)).filter((d) => d.speakers?.length).map((d) => d.id))
  await page.evaluate(() => {
    Reflect.set(window, 'allowFixtureMic', true)
    // Peak level and energy on each 40 ms packet. Diagnostics only for this
    // controlled fixture. The app never writes a recording for this test.
    const audit = Reflect.get(window, 'packetAudit')
    const signals = (Reflect.get(window, 'measurements').levels = [] as number[][])
    const decode = audit.decoder.bind(audit)
    const capture = audit.capture.bind(audit)
    let offset = 0,
      index = 0
    audit.capture = (data: Float32Array | [Float32Array, Float32Array]) => {
      const pcm = Array.isArray(data) ? data[0].map((x, i) => (x + data[1][i]) * 0.5) : data
      signals.push([
        offset,
        pcm.length,
        pcm.reduce((n, v) => Math.max(n, Math.abs(v)), 0),
        pcm.reduce((n, v) => n + v * v, 0),
      ])
      offset += pcm.length
      capture(data)
    }
    audit.decoder = (pcm: Float32Array) => {
      signals[index++].push(
        pcm.reduce((n, v) => Math.max(n, Math.abs(v)), 0),
        pcm.reduce((n, v) => n + v * v, 0),
      )
      return decode(pcm)
    }
  })
  await page.getByLabel('Audio input', { exact: true }).selectOption(both ? 'both' : 'mic')
  await press('Record')
  await button(page, 'Pause').waitFor()
  await page.waitForFunction(() => Reflect.get(window, 'measurements').samples > 0)
  await sample(page, first)
  await page.locator('.voice-key').first().waitFor()
  assert.equal(await activeAudio(), both ? 2 : 1)
  if (tab) {
    await press('Mute mic in Voxworks')
    assert.equal(await micEnabled(), false)
    assert.equal(await activeAudio(), 1)
  }
  await press('Pause')
  await button(page, 'Resume').waitFor()
  assert.equal(await activeAudio(), 0)
  await delay(420)
  const paused = await count()
  // A deliberately strong 1 kHz marker on the isolated virtual mic
  // distinguishes buffered audio from the much quieter next sentence.
  const marker = await page.evaluate(async () => {
    const ac: AudioContext = Reflect.get(window, 'virtualMic')
    const signal = ac.createBuffer(1, Math.round(1.8 * ac.sampleRate), ac.sampleRate)
    const pcm = signal.getChannelData(0)
    for (let i = 0; i < pcm.length; i++) pcm[i] = 0.3 * Math.sin((2 * Math.PI * 1000 * i) / ac.sampleRate)
    const out = ac.createBufferSource()
    out.buffer = signal
    out.connect(Reflect.get(window, 'virtualOutput'))
    await new Promise<void>((resolve) => {
      out.onended = () => resolve()
      out.start()
    })
    out.disconnect()
    return true
  })
  assert(marker)
  if (tab) await play(tab, second, 1.8)
  assert.equal(await count(), paused, 'Studio should not clock either source during pause')
  await press('Resume')
  assert.equal(await activeAudio(), 1)
  if (tab) {
    assert.equal(await micEnabled(), false)
    await sample(tab, second, true)
    assert.equal(await micEnabled(), false)
    await press('Unmute mic in Voxworks')
    assert.equal(await micEnabled(), true)
  } else await sample(page, second)
  await sample(page, returning)
  await delay(1800)
  if (tab) await tab.close()
  else await press('Stop')
  await button(page, 'Record').waitFor()
  await page.locator('.save-status.saved').waitFor()
  assert(await page.evaluate(() => Reflect.get(window, 'ended')()))
  const x = await page.evaluate(() => Reflect.get(window, 'measurements'))
  assert.equal(x.captured, both ? 'browser' : '')
  assert.equal(x.micRequests, 1)
  assert.equal(x.shareRequests, Number(both))
  assert.equal(x.confirmed, 1)
  assert.equal(x.start > 0 && x.uiLabel > 0 && x.asrUpdates > 0, true)
  assert.equal(x.badLane + x.gaps + x.duplicates, 0)
  assert.equal(x.samples, x.asrSamples)
  assert.equal(x.through, x.samples / 16000)
  const audit = await verified(page, x)
  const doc = (await state(page, host.home)).find((d) => d.speakers?.length && !old.has(d.id))
  assert(doc?.speakers?.length)
  const section = doc.sections[0]
  assert(!doc.incomplete && !section.audioId)
  assert.equal(section.duration, x.through)
  const phrases = samples.map((s) => {
    const stats = (x.levels as number[][]).filter((r) => r[0] >= 16000 * s.start && r[0] < 16000 * s.end)
    const rms = (i: number) =>
      Math.sqrt(stats.reduce((n, r) => n + r[i], 0) / stats.reduce((n, r) => n + r[1], 0))
    const peak = (i: number) => Math.max(...stats.map((r) => r[i]))
    const words = section.words.filter((w) => w.start >= s.start - 0.2 && w.start < s.end).length
    return { ...s, words, rawPeak: peak(2), rawRms: rms(3), peak: peak(4), rms: rms(5) }
  })
  console.table(phrases)
  assert(phrases.every((p) => Number.isFinite(p.rms) && p.peak > 0))
  const secondLevel = phrases[1]
  const spikes = (x.levels as number[][]).filter(
    (r) => r[0] >= paused && r[0] < secondLevel.end * 16000 && r[2] > 0.01,
  )
  if (spikes.length) console.log('Unexpected spike after pause', paused, spikes.slice(0, 6))
  assert.equal(spikes.length, 0, 'Loud audio appeared in the quiet interval')
  assert(secondLevel.peak > 0.006, 'Insufficient level for the quiet reader')
  assert.match(section.text, /dinosaurs/i)
  assert.match(section.text, /risk|capital|committee/i)
  assert.match(section.text, /privileged|security|identity/i)
  assert.doesNotMatch(section.text, /liquidity|quarter|margin/i)
  const turns = doc.speakers[0].turns
  const labels = samples.map((s) => dominant(turns, s))
  assert.equal(labels[0], labels[2])
  assert.notEqual(labels[0], labels[1])
  assert(labels.every((id) => !previous.has(id)))
  labels.forEach((id) => previous.add(id))
  const record = {
    seconds: x.through,
    samples: audit.samples,
    words: section.words.length,
    updates: x.asrUpdates,
    phrases,
    assignedReaders: new Set(labels).size,
    sources: [...new Set(turns.map((t) => t.source))],
    pauseExcluded: true,
    disabledDuringPause: true,
    markerAfterResume: spikes.length,
    muteSurvivedPause: both,
    recurringReader: true,
    ended: true,
    stoppedOnShareClose: both,
    independentMute: both,
    retained: false,
    noUnmatchedSamples: !audit.pending && !audit.mismatches && audit.decoded === audit.matchedLanes,
  }
  console.log(edition, both ? 'both' : 'mic', record)
  return record
}

try {
  await page.addInitScript({ path: 'tests/diarization/observe.js' })
  await audit(page)
  await prepare(page, host)
  const room = await run(false)
  await page.reload()
  await ready(page)
  await press('New document')
  const combined = await run(true)
  assert.deepEqual(errors, [])
  assert.deepEqual([...external], [])
  const report = {
    edition,
    pin: host.pin,
    browser: edge.version(),
    offline: site,
    room,
    combined,
    errors,
    external: [...external],
  }
  await writeFile(join(dest, 'room-' + edition + '.json'), JSON.stringify(report, null, 2) + '\n')
} catch (error) {
  await shot(page, 'room-' + edition + '-error')
  throw error
} finally {
  await closeTestBrowser(edge)
  await host.close()
  await tmp.cleanup()
}
