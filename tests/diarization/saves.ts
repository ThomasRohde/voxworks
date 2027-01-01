// Diagnostic only. DevTools and service workers may retain request bodies.
// Compare two fresh browsers, no speech models, accounts or user data.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { executablePath, listen, close } from '../harness.ts'
import { resources } from './host.ts'

const script = (await readFile('scripts/service-worker.js', 'utf8'))
  .replace('__ENGINE__', '{}')
  .replace('__HASH__', 'diag')
  .replace('__SHELL__', '["index.html"]')
const samples = []
for (const direct of [false, true]) {
  const worker = direct ? script : script.replace(/typeof e\.addRoutes === ['"]function['"]/, 'false')
  if (!direct) assert.notEqual(worker, script)
  let bytes = 0,
    received = 0
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    if (req.url === '/sw.js?host=loopback') {
      res.setHeader('content-type', 'text/javascript')
      return res.end(worker)
    }
    if (req.method === 'GET') {
      res.setHeader('content-type', 'text/html')
      return res.end('<title>Local save stress test</title>')
    }
    if (req.method !== 'POST' || req.url !== '/api/state') {
      res.writeHead(404)
      return res.end()
    }
    req.on('data', (d) => (bytes += d.length))
    req.on('end', () => res.end(JSON.stringify({ seq: ++received })))
  })
  const url = 'http://127.0.0.1:' + (await listen(server)) + '/'
  try {
    const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-gpu'] })
    try {
      const cdp = await browser.newBrowserCDPSession()
      const page = await browser.newPage()
      const requests: string[] = []
      page.context().on('request', (r) => {
        if (!r.url().startsWith(url)) requests.push(r.url())
      })
      await page.goto(url)
      await page.evaluate(async () => {
        await navigator.serviceWorker.register('./sw.js?host=loopback')
        await navigator.serviceWorker.ready
      })
      await page.waitForFunction(() => !!navigator.serviceWorker.controller)
      const sw = page.context().serviceWorkers()[0]
      const supported = await sw.evaluate(() => 'addRoutes' in (self as any).InstallEvent.prototype)
      const probe = await page.context().newCDPSession(page)
      for (let j = 0; j <= 9; j++) {
        if (j)
          await page.evaluate(async (j) => {
            let index = (j - 1) * 300
            for (let i = 0; i < 300; i++) {
              const body = JSON.stringify({
                id: i,
                body: 'let us mark the timestamp here. '.repeat(index++ * 8),
              })
              const r = await fetch('./api/state', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                cache: 'no-store',
                body,
              })
              if ((await r.json()).seq !== index) throw Error('Incorrect save order')
            }
          }, j)
        await probe.send('HeapProfiler.collectGarbage')
        const { privateMiB, rssMiB, renderMiB } = await resources(cdp)
        const heap = await probe.send('Runtime.getHeapUsage')
        const point = {
          direct,
          supported,
          browser: browser.version(),
          received,
          bytes,
          privateMiB,
          rssMiB,
          renderMiB,
          heapMiB: Math.round(heap.usedSize / 1048576),
        }
        console.log(JSON.stringify(point))
        samples.push(point)
      }
      assert.equal(received, 2700)
      assert.deepEqual(requests, [])
    } finally {
      await browser.close()
    }
  } finally {
    await close(server)
  }
}
assert.equal(samples[9].bytes, samples.at(-1)?.bytes)
await mkdir('artifacts/diarization', { recursive: true })
await writeFile('artifacts/diarization/saves.json', JSON.stringify(samples, null, 2) + '\n')
