import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:http'
import { mkdir, readFile, cp } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { strict as assert } from 'node:assert'
import type { CDPSession, Page } from 'playwright'
import { button, ready, pages, listen, close } from '../harness.ts'
import { npx, packageCount, registry, release } from '../registry.ts'
import type { Doc } from '../../shared/schema.ts'
import type { PerformanceMode } from '../../shared/speakers/types.ts'

export const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
export const dest = 'artifacts/diarization'
export const mode = (process.env.MODE ?? 'cpu') as PerformanceMode
export const site = process.argv.includes('--pages')
export const edition = site ? 'pages' : 'npx'
export const runId = process.env.RUN_ID ?? edition + '-' + mode
export const disableGpu = mode === 'cpu' || process.argv.includes('--disable-gpu')

export async function launcher(env: NodeJS.ProcessEnv, dir: string, port: number, args = ['voxworks']) {
  const url = 'http://127.0.0.1:' + port + '/'
  const child = spawn(process.execPath, [npx, ...args, '--no-open', '--port', String(port)], {
    cwd: dir,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let output = ''
  child.stdout.on('data', (b) => (output += b))
  child.stderr.on('data', (b) => (output += b))
  const exit = once(child, 'exit')
  const end = async () => {
    child.stdin.end()
    await Promise.race([
      exit,
      delay(12000, null, { ref: false }).then(() => {
        throw Error('npx still open')
      }),
    ])
  }
  for (let i = 0; i < 600; i++) {
    if (child.exitCode !== null) throw Error('Local launch failed ' + output)
    if (output.includes(url)) return { url, end }
    await delay(150)
  }
  await end()
  throw Error('npx timeout ' + output)
}
export async function freePort() {
  const probe = createServer()
  const port = await listen(probe)
  await close(probe)
  return port
}

export async function serve(dir: string) {
  assert(['auto', 'cpu', 'gpu'].includes(mode))
  assert(/^[a-zA-Z0-9._-]+$/.test(runId))
  await mkdir(dest, { recursive: true })
  const js = sha(await readFile('dist/sw.js'))

  if (site) {
    const snapshot = join(dir, 'dist')
    await cp('dist', snapshot, { recursive: true })
    const server = await pages(snapshot)
    let shutdown: Promise<void> | undefined
    const close = () => (shutdown ??= server.close())
    return { url: server.url, close, pin: js, registryRequests: [] as string[], home: '' }
  }
  const pkg = JSON.parse(await readFile(join(release, 'packages.json'), 'utf8')).find(
    (p: { name: string }) => p.name === 'voxworks',
  )
  const repo = await registry(dir)
  try {
    const work = join(dir, 'empty')
    await mkdir(work)
    const host = await launcher(repo.env, work, await freePort())
    const tars = repo.requests.filter((s) => s.endsWith('.tgz'))
    assert.equal(tars.length, packageCount)
    assert.equal(repo.env.npm_config_ignore_scripts, 'true')
    await repo.close()
    return {
      url: host.url,
      close: host.end,
      pin: pkg.integrity as string,
      registryRequests: tars,
      home: repo.env.VOXWORKS_HOME!,
    }
  } catch (e) {
    await repo.close()
    throw e
  }
}

export async function state(page: Page, home: string): Promise<Doc[]> {
  if (home) return JSON.parse(await readFile(join(home, 'documents/library.json'), 'utf8')).data
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const q = indexedDB.open('voxworks-v1:' + new URL('.', location.href).pathname)
        q.onsuccess = () => {
          const db = q.result
          const now = db.transaction('studio').objectStore('studio').get('current')
          now.onsuccess = () => {
            db.close()
            resolve(now.result?.state?.documents ?? [])
          }
          now.onerror = () => reject(now.error)
        }
        q.onerror = () => reject(q.error)
      }),
  )
}

export async function config(page: Page, choice: PerformanceMode, enable = true) {
  await button(page, 'Settings').click()
  const dialog = page.locator('dialog[open]')
  await dialog.getByRole('combobox', { name: 'Performance', exact: true }).selectOption(choice)
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  const control = button(page, 'Speakers')
  if (((await control.getAttribute('aria-pressed')) === 'true') !== enable) await control.click()
  await page.locator('.save-status.saved').waitFor()
}

export async function prepare(
  page: Page,
  host: Awaited<ReturnType<typeof serve>>,
  bilingual: boolean | 'all' = false,
) {
  await page.goto(host.url)
  await ready(page)
  assert.equal(await page.evaluate(() => self.crossOriginIsolated), !site)
  if (site) {
    const languages =
      bilingual === 'all' ? ['fi-FI', 'lt-LT', 'da-DK', 'en-GB'] : bilingual ? ['da-DK', 'en-GB'] : ['en-GB']
    for (const lang of languages) {
      await page.getByLabel('Recognition language').selectOption(lang)
      await page.locator('.record[aria-label*="Get speech model"]').click()
      await button(page, 'Record').waitFor({ timeout: 45000 })
    }
  } else await page.getByLabel('Recognition language').selectOption('en-GB')
  await page.locator('.deck-base').getByText('Model ready').waitFor()
  await config(page, mode)
  if (site) {
    await host.close()
    await page.context().setOffline(true)
    await page.waitForFunction(() => navigator.onLine === false)
    const navigation = await page.reload()
    assert(navigation?.fromServiceWorker(), 'The stopped subpath server could not serve the cached app')
    await ready(page)
    console.log(
      'Offline navigation via service worker, server stopped, navigator.onLine',
      await page.evaluate(() => navigator.onLine),
    )
    await page.locator('.deck-base').getByText('Model ready').waitFor()
  }
}

export function percentile(values: number[], fraction: number) {
  const sorted = values.slice().sort((a, b) => a - b)
  return sorted.length ? sorted[Math.ceil(fraction * sorted.length) - 1] : null
}
// Browser hardware inventory is context for the benchmark, never proof
// of inference. Only completed dispatches in the worker establish GPU use.
// Avoid opening an adapter or exposing command lines and profile paths.
export async function gpuInventory(cdp: CDPSession) {
  if (disableGpu) return
  const { gpu } = await cdp.send('SystemInfo.getInfo')
  return gpu.devices.map(({ vendorString, deviceString, driverVendor, driverVersion }) => ({
    vendorString,
    deviceString,
    driverVendor,
    driverVersion,
  }))
}
export async function resources(cdp: CDPSession) {
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
  const cpuSeconds = processInfo.reduce((sum, p) => sum + p.cpuTime, 0)
  const ids = processInfo.map((p) => p.id).filter((n) => Number.isSafeInteger(n) && n > 0)
  if (process.platform !== 'win32' || !ids.length)
    return { cpuSeconds, rssMiB: 0, privateMiB: 0, browserMiB: 0, renderMiB: 0, gpuMiB: 0 }
  const { stdout } = await promisify(execFile)(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      // A renderer can exit after CDP takes its snapshot. Retain the live
      // counters even if PowerShell could not find a now-retired child.
      '$sample = @(Get-Process -Id ' +
        ids.join(',') +
        ' -ErrorAction SilentlyContinue | Select-Object Id,WorkingSet64,PrivateMemorySize64)\n' +
        'if (!$sample.Length) { throw "No live test processes" }\nConvertTo-Json -InputObject $sample -Compress',
    ],
    { windowsHide: true, timeout: 12000 },
  )
  const samples: { Id: number; WorkingSet64: number; PrivateMemorySize64: number }[] = JSON.parse(stdout)
  const privateMiB = (type?: string) =>
    Math.round(
      samples.reduce((sum, p) => {
        const role = processInfo.find((entry) => entry.id === p.Id)?.type
        return sum + (!type || role === type ? p.PrivateMemorySize64 : 0)
      }, 0) / 1048576,
    )
  return {
    cpuSeconds,
    rssMiB: Math.round(samples.reduce((s, p) => s + p.WorkingSet64, 0) / 1048576),
    privateMiB: privateMiB(),
    browserMiB: privateMiB('browser'),
    renderMiB: privateMiB('renderer'),
    gpuMiB: privateMiB('GPU'),
  }
}
