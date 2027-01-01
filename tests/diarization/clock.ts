// Measure the silent headless test clock with no application, media
// permissions or inference. A changed base latency is required before
// attributing any difference to a requested output buffer size.
import assert from 'node:assert/strict'
import { writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { cpus } from 'node:os'
import { chromium } from 'playwright'
import { executablePath } from '../harness.ts'

const key = process.argv[2] ?? 'headless-clock'
assert(/^[a-zA-Z0-9_-]+$/.test(key))
const seconds = Number(process.argv[3] ?? 30)
assert(Number.isInteger(seconds) && seconds >= 10 && seconds <= 600)
const environment = process.argv[4] ?? 'sink'
assert(['sink', 'muted', 'latency'].includes(environment))
const folder = 'artifacts/diarization'
await mkdir(folder, { recursive: true })
async function trial(size: number) {
  // With the regular OS device this test still emits only digital zeros.
  // Leave the Playwright mute in place on the alternate path.
  const flags = [
    environment === 'muted' ? '--mute-audio' : '--disable-audio-output',
    '--disable-gpu',
    '--disable-background-networking',
  ]
  if (size && environment !== 'latency') flags.push('--audio-buffer-size=' + size)
  const requestedLatency = environment === 'latency' && size ? size / 44100 : ('interactive' as const)
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    ignoreDefaultArgs: environment === 'muted' ? [] : ['--mute-audio'],
    args: flags,
  })
  const begin = new Date().toISOString()
  try {
    const session = await browser.newContext({ offline: true, permissions: [] })
    try {
      const pages = await Promise.all([session.newPage(), session.newPage()])
      const source = await Promise.all(
        pages.map(async (p, i) => {
          await p.setContent('<button>Start silent test clock</button>')
          await p.locator('button').click()
          return p.evaluate(
            async ({ count, hint }) => {
              const a = Array.from({ length: count }, () => new AudioContext({ latencyHint: hint }))
              await Promise.all(a.map((c) => c.resume()))
              const nodes = a.map((c) => {
                const silence = c.createBufferSource()
                silence.buffer = c.createBuffer(1, c.sampleRate, c.sampleRate)
                silence.loop = true
                silence.connect(c.destination)
                silence.start()
                return silence
              })
              Reflect.set(window, 'nodes', nodes)
              Reflect.set(window, 'testClocks', a)
              return a.map((c) => ({ rate: c.sampleRate, base: c.baseLatency, output: c.outputLatency }))
            },
            { count: i + 1, hint: requestedLatency },
          )
        }),
      )
      const times = async () =>
        Promise.all(
          pages.map((p) =>
            p.evaluate(() => {
              const clocks: AudioContext[] = Reflect.get(window, 'testClocks')
              const time = performance.now() / 1000
              return clocks.map((ctx) => ({ state: ctx.state, current: ctx.currentTime, time }))
            }),
          ),
        )
      const base = (await times()).flat()
      const rows: { wall: number; skewMs: number[] }[] = []
      const start = performance.now()
      for (let i = 1; i <= seconds * 2; i++) {
        const left = start + i * 500 - performance.now()
        if (left > 0) await new Promise<void>((r) => setTimeout(r, left))
        const now = (await times()).flat()
        assert(now.every((c) => c.state === 'running'))
        rows.push({
          wall: (performance.now() - start) / 1000,
          skewMs: now.map((r, j) => 1000 * (r.current - base[j].current - (r.time - base[j].time))),
        })
      }
      for (const p of pages)
        await p.evaluate(async () => {
          const a: AudioContext[] = Reflect.get(window, 'testClocks')
          await Promise.all(a.map((c) => c.close()))
        })
      return {
        begin,
        version: browser.version(),
        flags,
        seconds,
        size,
        requestedLatency,
        source: source.flat(),
        rows,
        maxAbs: base.map((_, j) => Math.max(...rows.map((r) => Math.abs(r.skewMs[j])))),
      }
    } finally {
      await session.close()
    }
  } finally {
    await browser.close()
  }
}
const trials: Awaited<ReturnType<typeof trial>>[] = []
for (const size of [0, 2048]) {
  const t = await trial(size)
  trials.push(t)
  console.log(t.begin, size, t.source, t.rows.at(-1), t.maxAbs)
}
assert.equal(trials[0].version, trials[1].version)
const changed = trials[1].source.every(
  (c, i) =>
    Math.abs(c.base * c.rate - 2048) < 1 &&
    trials[0].source[i].rate === c.rate &&
    c.base !== trials[0].source[i].base,
)
const measured = trials.map((v) => v.source.map((c) => Math.round(c.base * c.rate)))
console.log('Observed frames', measured, 'exactly matched requested size', changed)
await writeFile(
  join(folder, key + '.json'),
  JSON.stringify(
    {
      cpu: cpus()[0].model,
      environment,
      changed,
      measured,
      trials,
      limits:
        'Three silent Web Audio clocks in two offline documents. No tab sharing, browser recording, microphone permission or application. Diagnostic only.',
    },
    null,
    2,
  ) + '\n',
  { flag: 'wx' },
)
