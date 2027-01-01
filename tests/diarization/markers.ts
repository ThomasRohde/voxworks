// End-to-end timing control with no personal audio. Send distinguishable,
// interleaved pulses through a real captured tab and a synthetic microphone.
// Measure onsets directly on each raw lane before the mix and recognition.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright'
import { closeTestBrowser, button, executablePath, scratch } from '../harness.ts'
import { mixedSources, encoded } from './audio.ts'
import type { SpeakerStats } from '../../shared/speakers/types.ts'
import { mode, runId, edition, prepare, serve, dest, percentile, state, site, sha } from './host.ts'

const n = Number(process.env.MARKERS ?? 90)
const voiceLane = Number(process.env.MARKER_TALKER ?? -1)
assert([-1, 0, 1].includes(voiceLane))
const speaking = voiceLane >= 0
assert((mode === 'cpu' || (speaking && mode === 'gpu')) && Number.isInteger(n) && n >= 30 && n <= 300)
if (speaking) assert(runId.startsWith('pilot-load-') && n % 60 === 0)
const voices = speaking ? await mixedSources() : undefined
// The existing synthetic microphone and two remote fixtures form a
// 60-second mono speech loop for one input. Only the other lane emits
// pulses. No personal microphone or non-test tab is ever available.
const wav = voices ? await encoded(voices.mic.map((x, i) => x + voices.tab[i])) : undefined
assert(/^[a-zA-Z0-9_-]+$/.test(runId))
// Optional diagnostic overrides apply only to this pulse experiment. There
// is no clock substitution or elapsed-time correction. 0 means unmodified.
// The actual candidate verification in live.ts never imports this file.
const trial = process.env.MARKER_TRIAL ?? '0-0'
assert(/^(?:0|20|30|40|50|80|100)-(?:0|20|30|40|50|80|100)$/.test(trial))
const [inputMs, captureMs] = trial.split('-').map(Number)
if (inputMs || captureMs) assert(runId.startsWith('pilot-'), 'Diagnostic runs must be labelled')
if (!site) assert(process.env.npm_execpath, 'Run with npm exec --offline -- tsx tests/diarization/markers.ts')
const slot = [0.2, 0.62]
const id = 'Voxworks marker control ' + randomUUID()
const tmp = await scratch()
const host = await serve(tmp.dir).catch(async (e) => {
  await tmp.cleanup()
  throw e
})
const launch = await chromium.launch({
  executablePath,
  headless: true,
  ignoreDefaultArgs: ['--mute-audio'],
  args: [
    '--disable-audio-output',
    ...(mode === 'cpu' ? ['--disable-gpu'] : []),
    '--disable-background-networking',
    '--auto-select-tab-capture-source-by-title=' + id,
  ],
})

async function arm(p: Page, lane: number) {
  return p.evaluate(
    async ({ lane, count, offset, inputMs, voice }) => {
      const mic = lane === 0
      const c: AudioContext = mic
        ? Reflect.get(window, 'virtualMic')
        : new AudioContext(inputMs ? { latencyHint: inputMs / 1000 } : undefined)
      await c.resume()
      const rate = c.sampleRate
      if (voice) {
        const src = c.createBufferSource()
        src.buffer = await c.decodeAudioData(Uint8Array.from(atob(voice), (u) => u.charCodeAt(0)).buffer)
        src.loop = true
        src.connect(mic ? Reflect.get(window, 'virtualOutput') : c.destination)
        Reflect.set(window, 'sourceClock', c)
        Reflect.set(window, 'sourcePulse', src)
        return { rate, base: c.baseLatency }
      }
      const buffer = c.createBuffer(1, Math.ceil(rate * (count + 1)), rate)
      const bytes = buffer.getChannelData(0)
      // Each second carries a 100 ms pulse. The tab lags the mic by 420 ms.
      for (let i = 0; i < count; i++) {
        const cursor = Math.round(rate * (i + offset))
        for (let j = 0; j < Math.round(rate * 0.1); j++) {
          const gain = Math.min(1, j / (rate * 0.004), (rate * 0.1 - j) / (rate * 0.004))
          bytes[cursor + j] = Math.sin((2 * Math.PI * (mic ? 680 : 1040) * j) / rate) * 0.085 * gain
        }
      }
      const b = c.createBufferSource()
      b.buffer = buffer
      b.connect(mic ? Reflect.get(window, 'virtualOutput') : c.destination)
      Reflect.set(window, 'sourceClock', c)
      Reflect.set(window, 'sourcePulse', b)
      return { rate, base: c.baseLatency }
    },
    { lane, count: n, offset: slot[lane], inputMs, voice: voiceLane === lane ? wav : undefined },
  )
}
async function schedule(p: Page, when: number) {
  await p.evaluate((when) => {
    const c = Reflect.get(window, 'sourceClock') as AudioContext
    const b = Reflect.get(window, 'sourcePulse') as AudioBufferSourceNode
    const first = c.currentTime + (when - (performance.timeOrigin + performance.now())) / 1000
    if (first < c.currentTime) throw Error('Missed scheduled onset')
    Reflect.set(window, 'firstPulse', first)
    b.start(first)
  }, when)
}
async function timing(p: Page) {
  return p.evaluate(() => {
    const c = Reflect.get(window, 'sourceClock') as AudioContext
    return {
      wall: performance.timeOrigin + performance.now(),
      seconds: c.currentTime - Reflect.get(window, 'firstPulse'),
    }
  })
}
function lane(points: number[], lane: number, offset: number) {
  const stamps = points.map((t) => t / 16000)
  const lag = stamps.map((v, i) => 1000 * (v - offset - slot[lane] - i))
  const indexed = points.length === n
  // When counts differ, do not assume which pulse was missed or repeated.
  const unaligned = stamps.slice(1).map((v, i) => Math.abs(v - stamps[i] - 1) * 1000)
  return {
    observed: points.length,
    expected: n,
    unusualIntervals: unaligned.filter((x) => x > 500).length,
    points,
    worstSpacingMs: Math.max(0, ...unaligned),
    p95SpacingMs: percentile(unaligned, 0.95),
    medianArrivalMs: indexed ? percentile(lag, 0.5) : null,
    lagRangeMs: indexed ? Math.max(...lag) - Math.min(...lag) : null,
    finalMinusFirstMs: indexed ? lag.at(-1)! - lag[0] : null,
  }
}
try {
  const c = await launch.newContext({ locale: 'en-GB', viewport: { width: 1366, height: 768 } })
  const page = await c.newPage(),
    source = await c.newPage()
  const outside = new Set<string>(),
    errors: string[] = []
  c.on('request', (req) => {
    const url = req.url()
    if (/^https?:/.test(url) && !url.startsWith(host.url)) outside.add(new URL(url).origin)
  })
  for (const p of [page, source]) p.on('pageerror', (e) => errors.push(e.name))
  await page.addInitScript({ path: 'tests/diarization/observe.js' })
  await prepare(page, host)
  if (site) assert.equal(await page.evaluate(() => navigator.onLine), false)
  // This pilot passes the chosen latencyHint to the real browser context
  // before the stream is created. The input and recorder hints can be
  // varied separately. No app switch, media permission or persisted flag.
  if (inputMs || captureMs)
    await page.evaluate(
      ({ inputMs, captureMs }) => {
        const AP = window.AudioContext
        window.AudioContext = class extends AP {
          constructor(opts?: AudioContextOptions) {
            const requested = opts?.latencyHint === undefined ? inputMs : captureMs
            super(requested ? { ...opts, latencyHint: requested / 1000 } : opts)
          }
        }
      },
      { inputMs, captureMs },
    )
  await page.evaluate((voiceLane) => {
    Reflect.set(window, 'allowFixtureMic', true)
    const Original = window.AudioWorkletNode
    window.AudioWorkletNode = class extends Original {
      constructor(...args: ConstructorParameters<typeof AudioWorkletNode>) {
        super(...args)
        const streams: [number[], number[]] = [[], []]
        const widths: number[][] = [[], []]
        const interruptions: number[][] = [[], []]
        Reflect.set(window, 'onsets', {
          streams,
          widths,
          interruptions,
          rate: this.context.sampleRate,
          base: (this.context as AudioContext).baseLatency,
        })
        const last = [-16000, -16000]
        let index = 0
        this.port.addEventListener('message', ({ data }) => {
          if (!data) return
          if (!Array.isArray(data) || data.length !== 2 || data[0].length !== data[1].length)
            throw Error('Missing lane')
          for (let k = 0; k < 2; k++) {
            if (k === voiceLane) continue
            const buffer = data[k] as Float32Array
            for (let i = 0; i < buffer.length; i++)
              if (Math.abs(buffer[i]) >= 0.006) {
                const gap = index + i - last[k]
                if (gap > 3200) {
                  streams[k].push(index + i)
                  interruptions[k].push(0)
                }
                const j = streams[k].length - 1
                widths[k][j] = index + i - streams[k][j] + 1
                // Ignore sine zero crossings. A gap over 3 ms within the
                // nominal 100 ms pulse is noteworthy, even if count passes.
                if (gap > 48 && gap <= 3200) interruptions[k][j] += gap - 1
                last[k] = index + i
              }
          }
          index += data[0].length
        })
      }
    }
  }, voiceLane)
  await source.setContent('<title>' + id + '</title><button>Arm authorised silent control</button>')
  await source.locator('button').click()
  const shared = await arm(source, 1)
  await page.bringToFront()
  await page.getByRole('combobox', { name: 'Audio input', exact: true }).selectOption('both')
  await button(page, 'Record').click()
  await button(page, 'Pause').waitFor()
  const mic = await arm(page, 0)
  await page.waitForFunction(() => Reflect.get(window, 'measurements').start > 0)
  const when = Date.now() + 1000
  await Promise.all([schedule(page, when), schedule(source, when)])
  console.log(runId, 'armed', n, 'markers per silent source', launch.version(), 'voice lane', voiceLane, mode)
  await delay(Math.max(0, when + (n + 1) * 1000 - Date.now()))
  const [a, b] = await Promise.all([timing(page), timing(source)])
  const stop = await page.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>('.record[aria-label="Stop"]')
    if (!button) throw Error('Ended before Stop')
    const stamp = performance.timeOrigin + performance.now()
    button.click()
    return stamp
  })
  await button(page, 'Record').waitFor({ timeout: 60000 })
  await page.locator('.save-status.saved').waitFor()
  const raw = await page.evaluate(() => {
    const {
      samples,
      asrSamples,
      start,
      badLane,
      captured,
      micRequests,
      shareRequests,
      gaps,
      duplicates,
      through,
    } = Reflect.get(window, 'measurements')
    const onsets: {
      streams: [number[], number[]]
      widths: number[][]
      interruptions: number[][]
      rate: number
      base: number
    } = Reflect.get(window, 'onsets')
    return {
      samples,
      asrSamples,
      start,
      gaps,
      duplicates,
      through,
      badLane,
      captured,
      micRequests,
      shareRequests,
      onsets,
      released: Reflect.get(window, 'ended')(),
      live: Reflect.get(window, 'measurements').firstAsr,
      label: Reflect.get(window, 'measurements').uiLabel,
      confirmed: Reflect.get(window, 'measurements').confirmed,
      backend: Reflect.get(window, 'measurements').statuses.at(-1),
    }
  })
  const docs = await state(page, host.home)
  const words = docs.flatMap((d) => d.sections.flatMap((s) => s.words)).length
  const observed = speaking
    ? await page.locator('.voice-backend').first().getAttribute('data-stats', { timeout: 3000 })
    : null
  const stats: SpeakerStats | undefined = observed ? JSON.parse(observed) : undefined
  const offset = (when - raw.start) / 1000
  const report = {
    version: launch.version(),
    pin: host.pin,
    edition,
    offline: site,
    seconds: n,
    diagnosis: { trial, inputMs, captureMs, modified: !!(inputMs || captureMs) },
    load: wav && {
      voiceLane,
      mode,
      seconds: n,
      hash: sha(Buffer.from(wav, 'base64')),
      backend: raw.backend?.active,
      reason: raw.backend?.reason,
      firstAsrMs: raw.live - offset * 1000,
      firstLabelMs: raw.label ? raw.label - offset * 1000 : null,
      gpu: stats?.gpuCalls,
      dispatches: stats?.gpuDispatches,
      cpu: stats?.cpuCalls,
      dropped: stats?.dropped,
      pressure: stats?.peakAsrQueue,
      replays: stats?.replays,
      speakers: docs.find((d) => d.speakers?.length)?.speakers?.at(-1)?.order.length,
    },
    input: [mic, shared],
    output: { rate: raw.onsets.rate, base: raw.onsets.base },
    measuredMs: stop - raw.start,
    recordedMs: raw.samples / 16,
    driftMs: raw.samples / 16 - (stop - raw.start),
    sourceDriftMs: [a, b].map((k) => k.seconds * 1000 - (k.wall - when)),
    lanes: raw.onsets.streams
      .map((points, i) => {
        const widths = raw.onsets.widths[i].map((n) => n / 16)
        const holes = raw.onsets.interruptions[i].map((n) => n / 16)
        return {
          lane: i,
          ...lane(points, i, offset),
          minWidthMs: widths.length ? Math.min(...widths) : null,
          maxWidthMs: widths.length ? Math.max(...widths) : null,
          medianWidthMs: percentile(widths, 0.5),
          interrupted: holes.filter((n) => n > 0).length,
          totalInterruptionMs: holes.reduce((a, b) => a + b, 0),
          unusualWidths: widths.filter((w) => w < 80 || w > 120).length,
        }
      })
      .filter((row) => row.lane !== voiceLane),
    ticks: raw.samples,
    decoded: raw.asrSamples,
    through: raw.through,
    badLane: raw.badLane,
    gaps: raw.gaps,
    duplicates: raw.duplicates,
    words,
    external: [...outside],
    errors,
    released: raw.released,
  }
  await writeFile(join(dest, runId + '-markers.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
  console.log('Test inputs', report.diagnosis, 'devices', report.input, report.output)
  console.log('Clock offset ms', report.driftMs, 'source offsets', report.sourceDriftMs, 'words', words)
  console.table(report.lanes.map(({ points, ...x }) => ({ ...x, first: points[0] })))
  if (speaking) {
    assert(raw.confirmed === 1 && raw.live && raw.label && words > 0 && stats)
    assert.equal(stats.dropped, 0)
    if (mode === 'gpu') assert(stats.gpuCalls && stats.gpuDispatches, 'No measured GPU dispatches')
    else assert.equal(stats.gpuCalls + stats.gpuDispatches, 0)
  }
  assert(raw.captured === 'browser' && raw.micRequests === 1 && raw.shareRequests === 1 && raw.released)
  assert.equal(outside.size + errors.length + raw.badLane + raw.gaps + raw.duplicates, 0)
  assert.equal(raw.samples, raw.asrSamples)
  assert.equal(raw.samples / 16000, raw.through)
  assert(
    report.lanes.every((v) => v.observed === v.expected),
    'Missing or extra markers',
  )
} finally {
  await closeTestBrowser(launch)
  await host.close()
  await tmp.cleanup()
}
