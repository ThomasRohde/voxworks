import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { extname, join, resolve, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import type { AddressInfo } from 'node:net'

// Only for browsers created by the headless test harness. Close each
// private context explicitly so tabs are removed before process teardown.
// Never attach to a user's running browser or close any other context.
export async function closeTestBrowser(browser: Browser) {
  const results = await Promise.allSettled(browser.contexts().map(ctx => ctx.close()))
  await browser.close()
  if(results.some(result=>result.status==='rejected')) {
    console.warn('Private context disconnected before teardown')
  }
}

export async function scratch() {
  const parent = resolve(tmpdir())
  const dir = await mkdtemp(join(parent, 'vox-test-'))
  return {
    dir,
    async cleanup() {
      if (dirname(resolve(dir)) !== parent || !basename(dir).startsWith('vox-test-'))
        throw new Error('Unexpected test folder')
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 })
    },
  }
}
export async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as AddressInfo).port
}
export function close(server: Server) {
  server.closeAllConnections()
  return new Promise<void>((ok) => server.close(() => ok()))
}
export async function pages(root:string|(()=>string) = 'dist') {
  const base = '/teams/voxworks/'
  const visits: string[] = []
  const inject: { next?: 'stall' | 'corrupt' | 'deny' } = {}
  const delivered: Record<string, number> = {}
  const mime: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.webmanifest': 'application/manifest+json',
    '.wasm': 'application/wasm',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.woff2': 'font/woff2',
  }
  const server = createServer(async (req, res) => {
    const path = new URL(req.url!, 'http://127.0.0.1/').pathname
    visits.push(path)
    if (path.startsWith(base) && !path.includes('..')) {
      const file = path.slice(base.length) || 'index.html'
      try {
        const body = await readFile(join(typeof root==='function'?root():root, file))
        if (file.startsWith('models/')) {
          const fault = inject.next
          delete inject.next
          if (fault === 'deny') {
            res.writeHead(403)
            return res.end()
          }
          if (fault === 'corrupt') body[123] ^= 1
          if (fault === 'stall') {
            res.writeHead(200, { 'Content-Length': body.length })
            res.write(body.subarray(0, 65536))
            return
          }
          if (!fault) delivered[file] = body.byteLength
        }
        res.writeHead(200, {
          'Content-Type': mime[extname(file)] ?? 'application/octet-stream',
          'Content-Length': body.length,
        })
        return res.end(body)
      } catch {
        /* fall through */
      }
    }
    res.writeHead(404)
    res.end()
  })
  const port = await listen(server)
  return {
    base,
    visits,
    url: 'http://127.0.0.1:' + port + base,
    inject,
    delivered,
    close: () => close(server),
  }
}
export const executablePath =
  process.env.TEST_CHROMIUM ||
  [
    // Prefer a separate browser from the normal Windows app launcher.
    // Set TEST_CHROMIUM explicitly to verify a particular installed browser.
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].find((p) => existsSync(p))
export async function browser(
  profile: string,
  fixture?: string,
  viewport = { width: 1366, height: 768 },
  deviceScaleFactor = 1,
) {
  const context = await chromium.launchPersistentContext(profile, {
    executablePath,
    headless: true,
    locale: 'en-GB',
    viewport,
    deviceScaleFactor,
    acceptDownloads: true,
    args: [
      '--disable-background-networking',
      ...(fixture
        ? ['--use-fake-device-for-media-stream', '--use-file-for-fake-audio-capture=' + resolve(fixture)]
        : []),
    ],
  })
  context.setDefaultTimeout(15000)
  const page = context.pages()[0] || (await context.newPage())
  const requests: string[] = []
  const errors: string[] = []
  context.on('request', (r) => requests.push(r.url()))
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.error(e.message)
  })
  page.on('console', (e) => {
    if (e.type() === 'error') console.error(e.text().slice(0, 350))
  })
  return { context, page, requests, errors }
}
export const button = (p: Page, label: string) => p.getByRole('button', { name: label, exact: true })
// Only call in an isolated profile launched with the en-US.wav virtual input.
export async function liveEnglish(page: Page) {
  await page.context().grantPermissions(['microphone'], { origin: new URL(page.url()).origin })
  await page.getByLabel('Recognition language').selectOption('en-GB')
  const started = Date.now()
  await button(page, 'Record').click()
  const preview = page.locator('.page .live-words')
  await preview.filter({ hasText: /many|people|dinosaurs|feathers/i }).waitFor({ timeout: 30000 })
  const elapsedMs = Date.now() - started
  await button(page, 'Pause').waitFor()
  await preview.filter({ hasText: /dinosaurs|feathers/i }).waitFor()
  const draft = await preview.innerText()
  await button(page, 'Stop').click()
  await button(page, 'Record').waitFor({ timeout: 30000 })
  await page.locator('.save-status.saved').waitFor()
  return { elapsedMs, draft, final: await page.locator('.writing').inputValue() }
}
export async function shot(page: Page, name: string) {
  await mkdir('output/playwright', { recursive: true })
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: 'output/playwright/' + name + '.png', animations: 'disabled' })
}
export async function ready(page: Page) {
  await page.locator('.app').waitFor()
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
}
