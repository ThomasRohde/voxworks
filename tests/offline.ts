import { execFileSync, spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { mkdir, readFile, copyFile, writeFile, open, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { environment, release, npx, npm, packageCount } from './registry.ts'
import { browser, button, ready, scratch, listen, close } from './harness.ts'
import { packAsset } from '../shared/languages.ts'

const tmp = await scratch()
const probe = createServer()
const port = await listen(probe)
await close(probe)
const url = 'http://127.0.0.1:' + port + '/'
const env = { ...(await environment(tmp.dir, 'http://127.0.0.1:1/')), npm_config_offline: 'true' }
const cwd = join(tmp.dir, 'installation')
await mkdir(cwd)
const run = (command: string, args: string[], folder = cwd) =>
  execFileSync(process.execPath, [command, ...args], {
    env,
    cwd: folder,
    windowsHide: true,
    encoding: 'utf8',
    timeout: 90000,
  })
const cli = (...args: string[]) => run(npx, ['--offline', 'voxworks', ...args])
try {
  const entries: { file: string }[] = JSON.parse(await readFile(join(release, 'packages.json'), 'utf8'))
  const archives = entries.map((e) => join(release, e.file))
  assert.equal(archives.length, packageCount)
  console.log(
    run(npm, [
      'install',
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--prefix',
      cwd,
      ...archives,
    ]),
  )
  const version = cli('--version').trim()
  const doctor = cli('doctor')
  assert.equal(doctor.match(/bytes ready/g)?.length, 4)
  assert.match(cli('transcribe', resolve('tests/speech/en-US.wav'), '--lang', 'en-GB'), /dinosaurs/)
  assert.equal((await readdir(join(env.VOXWORKS_HOME, 'models'))).length, 0)
  cli('models', 'remove', 'da')
  assert.match(cli('models', 'list'), /nl-sv-no-da-is-af [^\n]+ disabled/)
  cli('models', 'install', 'nn')
  assert.equal(cli('models', 'list').match(/bytes ready/g)?.length, 4)
  // Isolated fixture only. Repackage real v10 weights to exercise a new, previously hidden code.
  const extra = join(tmp.dir, 'data')
  await mkdir(extra)
  const asset = packAsset('nl-sv-no-da-is-af')
  const name = 'voxworks-model-testdutch'
  const spec = name + '@1.2.3'
  const prefix = join(env.VOXWORKS_HOME, 'models')
  const file = 'nl.tzf.gz'
  await copyFile(join(cwd, 'node_modules', asset.package, asset.path.split('/').pop()!), join(extra, file))
  const meta = {
    name,
    version: '1.2.3',
    license: 'Apache-2.0',
    voxworksSpeech: {
      abi: 10,
      pack: 'nl',
      size: asset.size,
      sha256: asset.sha256,
      languages: [{ name: 'Nederlands', locale: 'nl-NL', code: 'nl' }],
    },
  }
  await writeFile(join(extra, 'package.json'), JSON.stringify(meta))
  const tar = run(npm, ['pack', '--ignore-scripts', '--silent'], extra).trim()
  run(npm, ['install', '--prefix', prefix, '--offline', '--ignore-scripts', '--save-exact', join(extra, tar)])
  assert.match(cli('models', 'register', spec), /Registered nl-NL/)
  assert.match(cli('models', 'list'), /nl nl-NL .*1.2.3 .* ready/)
  const child = spawn(
    process.execPath,
    [npx, '--offline', 'voxworks', '--offline', '--no-open', '--port', String(port)],
    { env, cwd, windowsHide: true, stdio: 'pipe' },
  )
  const exit = once(child, 'exit')
  let output = ''
  child.stdout.on('data', (b) => (output += b))
  child.stderr.on('data', (b) => (output += b))
  try {
    for (let n = 0; n < 400 && !output.includes(url) && child.exitCode === null; n++) await delay(100)
    assert(output.includes(url), output)
    const { context, page, requests, errors } = await browser(join(tmp.dir, 'browser'))
    try {
      await page.goto(url)
      await ready(page)
      await page.locator('.deck-base').getByText('Model ready').waitFor()
      await button(page, 'Transcribe').click()
      await page.getByLabel('Recognition language').selectOption('nl-NL')
      // Use non-Dutch audio solely to check that the new recognizer can run. No accuracy claim.
      await page.locator('input[type=file]').setInputFiles(resolve('tests/speech/da-DK.wav'))
      await page.locator('.word').first().waitFor({ timeout: 40000 })
      assert.equal(await page.locator('.file-title > span:last-of-type').innerText(), 'nl-NL')
      assert(requests.includes(url + 'api/models/nl'))
      assert(!requests.some((r) => r.startsWith('http') && !r.startsWith(url)))
      assert.deepEqual(errors, [])
    } finally {
      await context.close()
    }
  } finally {
    child.stdin.end()
    await Promise.race([exit, delay(8000, null, { ref: false })])
  }
  const target = join(prefix, 'node_modules', name, file)
  const handle = await open(target, 'r+')
  try {
    await handle.write(Buffer.from('invalid'), 0, 7, 0)
  } finally {
    await handle.close()
  }
  assert.match(cli('models', 'list'), /nl nl-NL .* corrupt/)
  await copyFile(join(extra, file), target)
  assert.match(cli('models', 'list'), /nl nl-NL .* ready/)
  // Only a test installation is modified. An npm repair restores the original pack bytes.
  const core = join(cwd, 'node_modules', 'voxworks-model-baltic', 'lt-lv.tzf.gz')
  await writeFile(core, 'damaged pack')
  assert.match(cli('models', 'list'), /lt-lv .* corrupt/)
  const fileName = entries.find((e) => e.file.startsWith('voxworks-model-baltic-'))!.file
  const repair = join(tmp.dir, 'repair')
  await mkdir(repair)
  run(npm, ['install', '--offline', '--ignore-scripts', '--prefix', repair, join(release, fileName)])
  await copyFile(join(repair, 'node_modules', 'voxworks-model-baltic', 'lt-lv.tzf.gz'), core)
  assert.equal(cli('models', 'list').match(/bytes ready/g)?.length, 5)
  const result = {
    version,
    emptyCache: true,
    registry: 'unreachable',
    ignoreScripts: true,
    offlineInstall: archives.length,
    offlineCLI: true,
    offlineBrowser: true,
    addon: spec,
    manualLocale: 'nl-NL',
    corruptionDetectedAndRepaired: true,
  }
  await writeFile('artifacts/offline.json', JSON.stringify(result, null, 2))
  console.log(result)
} finally {
  await tmp.cleanup()
}
