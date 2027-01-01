import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, resolve } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { registry, npx, packageCount } from './registry.ts'
import { scratch, close, executablePath } from './harness.ts'
import type { AddressInfo } from 'node:net'

assert(process.platform === 'win32' && executablePath, 'Requires a Windows desktop with Edge or Chrome')
const alongside = process.argv.includes('--alternate-port')
const probe = createServer()
probe.listen(alongside ? 0 : 47381, '127.0.0.1')
await once(probe, 'listening')
const port = (probe.address() as AddressInfo).port
const url = 'http://127.0.0.1:' + port + '/'
await close(probe)
const tmp = await scratch()
const server = await registry(tmp.dir)
const cwd = join(tmp.dir, 'clean')
await mkdir(cwd)
const profile = join(tmp.dir, 'dedicated')
const env = { ...server.env, VOXWORKS_BROWSER_PROFILE: profile, VOXWORKS_BROWSER: executablePath }
const inspect = (shutdown = false) =>
  promisify(execFile)(
    'pwsh.exe',
    [
      '-NoProfile',
      '-File',
      resolve('tests/window.ps1'),
      '-BrowserProfile',
      profile,
      '-Port',
      String(port),
      ...(shutdown ? ['-Close'] : []),
    ],
    { windowsHide: true },
  )
const start = performance.now()
const args = ['voxworks', ...(alongside ? ['--port', String(port)] : [])]
const child = spawn(process.execPath, [npx, ...args], { cwd, env, windowsHide: true, stdio: 'pipe' })
let output = ''
child.stdout.on('data', (chunk) => {
  output += chunk
})
child.stderr.on('data', (chunk) => {
  output += chunk
})
const exit = once(child, 'exit')
try {
  for (let i = 0; i < 600 && !output.includes('Ctrl+C to stop'); i++) {
    if (child.exitCode !== null) throw new Error(output)
    await delay(100)
  }
  assert(output.includes(url), output)
  const report = JSON.parse((await inspect()).stdout.trim())
  const windowMs = Math.round(performance.now() - start)
  const file = join(env.VOXWORKS_HOME, 'documents', 'library.json')
  // The PWA creates the initial document only after mounting and loading the API.
  for (let i = 0; i < 120; i++) {
    const saved = await readFile(file, 'utf8').catch(() => '')
    if (saved && JSON.parse(saved).data.length) break
    await delay(100)
  }
  assert.equal(JSON.parse(await readFile(file, 'utf8')).data[0].kind, 'dictate')
  assert.equal(server.requests.filter((path) => path.endsWith('.tgz')).length, packageCount)
  console.log('Dedicated application loaded', report, windowMs, 'ms')
  await inspect(true)
  assert.equal(child.exitCode, null)
  const instance = await fetch(url + 'api/instance', { headers: { 'X-Voxworks': '1' } })
  assert.equal((await instance.json()).name, 'voxworks')
  await writeFile(
    alongside ? 'artifacts/window-alternate.json' : 'artifacts/window.json',
    JSON.stringify(
      {
        command: 'npx ' + args.join(' '),
        ...report,
        windowMs,
        createdDictation: true,
        serverAliveAfterClose: true,
      },
      null,
      2,
    ),
  )
} finally {
  await inspect(true)
  child.stdin.end()
  await Promise.race([exit, delay(8000, null, { ref: false })])
  await server.close()
  await tmp.cleanup()
}
