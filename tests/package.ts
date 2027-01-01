import { spawn, type ChildProcess } from 'node:child_process'
import { join, resolve } from 'node:path'
import { mkdir, readFile, writeFile, readdir, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { registry, npx, npm, packageCount } from './registry.ts'
import { browser, button, ready, scratch, listen, close, shot, liveEnglish } from './harness.ts'
import samples from './speech/references.json' with { type: 'json' }
import { files } from '../shared/languages.ts'
import { createHash } from 'node:crypto'
import { score } from './score.ts'
import { checkSpeech } from './check-speech.ts'

const tmp = await scratch()
const server = await registry(tmp.dir)
const work = join(tmp.dir, 'clean')
await mkdir(work)
const env = server.env
const probe = createServer()
const port = await listen(probe)
await close(probe)
const url = 'http://127.0.0.1:' + port + '/'
const children = new Set<ChildProcess>()
function run(args: string[], command = npx, cwd = work) {
  const child = spawn(process.execPath, [command, ...args], {
    env,
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  children.add(child)
  let output = ''
  child.stdout.on('data', (chunk) => {
    output += chunk
  })
  child.stderr.on('data', (chunk) => {
    output += chunk
  })
  const exit = once(child, 'exit').then(([code]) => {
    children.delete(child)
    return { code, output }
  })
  return { child, exit, output: () => output }
}
async function runOnce(args: string[], command = npx, cwd = work) {
  const r = run(args, command, cwd)
  const { code, output } = await r.exit
  assert.equal(code, 0, output)
  return output
}
const commands = ['--no-open', '--port', String(port)]
async function start(args: string[]) {
  const r = run(args)
  for (let i = 0; i < 600; i++) {
    if (r.child.exitCode !== null) throw new Error('Failed to launch: ' + r.output())
    if (r.output().includes(url)) {
      console.log(r.output())
      return async () => {
        r.child.stdin.end()
        await Promise.race([
          r.exit,
          delay(8000, null, { ref: false }).then(() => {
            throw new Error('Server still listening')
          }),
        ])
      }
    }
    await delay(150)
  }
  throw new Error('npx launch timeout ' + r.output())
}
const results: Record<string, unknown> = {}
let closed = false
try {
  const before = performance.now()
  const stop = await start(['voxworks', ...commands])
  results.coldLaunchMs = Math.round(performance.now() - before)
  console.log('acquired', server.requests)
  assert.equal(server.requests.filter((path) => path.endsWith('.tgz')).length, packageCount)
  assert.deepEqual(await readdir(join(env.VOXWORKS_HOME, 'models')), [])
  const warm = await runOnce(['--offline', 'voxworks', ...commands])
  assert.match(warm, /Reusing/)
  const conflict = await run(['--offline', 'voxworks', ...commands, '--offline']).exit
  assert.match(conflict.output, /occupied/)
  assert.equal(conflict.code, 1)
  const { page, context, requests, errors } = await browser(join(tmp.dir, 'edge'), 'tests/speech/en-US.wav')
  try {
    const firstRender = performance.now()
    await page.goto(url)
    await ready(page)
    await page.locator('.deck-base').getByText('Model ready').waitFor()
    results.browserReadyMs = Math.round(performance.now() - firstRender)
    await shot(page, 'built-in')
    results.soundcheck = await checkSpeech(page, 'npx')
    const live = await liveEnglish(page)
    assert.match(live.final, /many|people|dinosaurs/i)
    results.live = live
    const transcripts = []
    for (const sample of samples.filter((s) => !s.path.includes('-2.'))) {
      await button(page, 'Transcribe').click()
      await page.getByLabel('Recognition language').selectOption(sample.lang)
      const start = performance.now()
      await page.locator('input[type=file]').setInputFiles(resolve('tests/speech', sample.path))
      await page.locator('.word').first().waitFor({ timeout: 45000 })
      const ms = Math.round(performance.now() - start)
      const actual = (await page.locator('.transcript-text').allInnerTexts())
        .join(' ')
        .replace(/\s+/gu, ' ')
        .trim()
      const measured = score(sample.expected, actual, sample.lang)
      console.log(sample.lang, actual, measured, ms)
      assert(measured.errors / measured.words < 0.6)
      transcripts.push({ lang: sample.lang, actual, ...measured, ms })
      if (sample.lang !== 'en-US')
        await page.locator('.editor-bar').getByRole('button', { name: 'New document' }).click()
    }
    results.transcripts = transcripts
    await button(page, 'Edit').click()
    const editor = page.locator('.writing')
    await editor.fill((await editor.inputValue()).replace('dinosaurs', 'DinoLab'))
    await page.locator('.invitation .link').click()
    await page.getByRole('combobox', { name: 'Scope' }).selectOption('global')
    await button(page, 'Save').click()
    await page.locator('.save-status.saved').waitFor()
    const rules = JSON.parse(await readFile(join(env.VOXWORKS_HOME, 'lexicon', 'corrections.json'), 'utf8'))
    assert(
      rules.data.some((r: { from: string; to: string }) => r.from === 'dinosaurs' && r.to === 'DinoLab'),
      JSON.stringify(rules),
    )
    await button(page, 'Lexicon').click()
    await page.getByRole('button', { name: /^Dictionaries\b/ }).click()
    await button(page, 'Select all').click()
    await button(page, 'Save').click()
    await button(page, 'Transcribe').click()
    await page.locator('.save-status.saved').waitFor()
    assert(!errors.length)
    results.requestsOutsideOrigin = requests.filter((u) => /^https?:/.test(u) && !u.startsWith(url))
    assert.deepEqual(results.requestsOutsideOrigin, [])
    assert(!requests.some((r) => r.includes('/models/') && !r.includes('/api/')))
  } finally {
    await context.close()
  }
  await stop()
  const tars = () => server.requests.filter((p) => p.endsWith('.tgz'))
  const initial = tars().length
  const next = await server.upgrade()
  const stopNext = await start(['voxworks@' + next, ...commands])
  assert.equal((await runOnce(['--offline', 'voxworks@' + next, '--version'])).trim(), next)
  console.log('upgrade downloads', tars().slice(initial))
  assert.deepEqual(tars().slice(initial), ['voxworks/-/voxworks-' + next + '.tgz'])
  results.upgradeTarballs = tars().slice(initial)
  await stopNext()
  const installed = join(tmp.dir, 'installed')
  await mkdir(installed)
  await runOnce(['install', '--ignore-scripts', '--offline', 'voxworks@' + next], npm, installed)
  for (const asset of Object.values(files)) {
    const bytes = await readFile(join(installed, 'node_modules', asset.package, asset.path.split('/').pop()!))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), asset.sha256)
    assert((await stat('dist/' + asset.file)).size === asset.size)
    assert.equal(
      createHash('sha256')
        .update(await readFile('dist/' + asset.file))
        .digest('hex'),
      asset.sha256,
    )
  }
  results.staticAssetsMatch = true
  assert.equal(
    (await readdir(join(installed, 'node_modules'))).filter((name) => !name.startsWith('.')).length,
    packageCount,
  )
  await server.close()
  closed = true
  const unversioned = (await runOnce(['--offline', 'voxworks', '--version'])).trim()
  assert([server.version, next].includes(unversioned))
  results.unversionedOffline = unversioned
  const time = performance.now()
  const offlineStop = await start(['--offline', 'voxworks@' + next, ...commands, '--offline'])
  results.offlineLaunchMs = Math.round(performance.now() - time)
  const second = await browser(join(tmp.dir, 'edge'))
  try {
    await second.page.goto(url)
    await ready(second.page)
    results.upgradedShell = await second.page.locator('meta[name=test-upgrade]').getAttribute('content')
    assert.equal(results.upgradedShell, next)
    await button(second.page, 'Lexicon').click()
    await second.page.getByRole('button', { name: /^Dictionaries\b/ }).click()
    await button(second.page, 'Deselect all').waitFor()
    results.retainedDictionaries = await second.page
      .locator('dialog .vocab-grid')
      .getByRole('switch', { checked: true })
      .count()
    assert.equal(results.retainedDictionaries, 6)
    await button(second.page, 'Cancel').click()
    await button(second.page, 'Transcribe').click()
    await second.page.locator('.editor-bar').getByRole('button', { name: 'New document' }).click()
    await second.page.locator('input[type=file]').setInputFiles(resolve('tests/speech/en-US.wav'))
    await second.page.locator('.word').filter({ hasText: 'DinoLab' }).waitFor({ timeout: 30000 })
    results.correction = await second.page.locator('.transcript-text').innerText()
    await button(second.page, 'Edit').click()
    const edit = second.page.locator('.writing')
    await edit.fill((await edit.inputValue()).replace('Many people', 'Some people'))
    await button(second.page, 'Correction lens').click()
    await second.page.locator('dialog .diff ins').filter({ hasText: 'DinoLab' }).waitFor()
    await shot(second.page, 'lens')
    await button(second.page, 'Revert').click()
    await button(second.page, 'Done').last().click()
    assert.match(await edit.inputValue(), /dinosaurs/)
    await button(second.page, 'Undo').click()
    assert.match(await edit.inputValue(), /DinoLab/)
    await second.page.locator('.save-status.saved').waitFor()
    assert(!second.requests.some((r) => r.startsWith('http') && !r.startsWith(url)))
    console.log('offline correction after upgrade:', results.correction)
  } finally {
    await second.context.close()
  }
  await offlineStop()
  const fromCli = await runOnce([
    '--offline',
    'voxworks@' + next,
    'transcribe',
    resolve('tests/speech/en-US.wav'),
    '--lang',
    'auto',
    '--offline',
  ])
  assert.match(fromCli, /DinoLab/)
  results.offlineCli = fromCli
  results.registryGets = server.requests
  results.upgradeVersion = next
  results.ignoreScripts = env.npm_config_ignore_scripts
  results.actualPackages = server.packages.slice(0, packageCount)
  await writeFile('artifacts/package-test.json', JSON.stringify(results, null, 2))
  console.log('PASS isolated registry, same assets, upgrade, offline restart, persistent correction')
} finally {
  for (const child of children) child.stdin?.end()
  if (!closed) await server.close()
  await tmp.cleanup()
}
