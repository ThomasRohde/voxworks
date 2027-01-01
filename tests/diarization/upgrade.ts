// Run via npm. This test only talks to its own disposable, loopback registry.
import { strict as assert } from 'node:assert'
import { join, resolve } from 'node:path'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { browser, button, ready, scratch } from '../harness.ts'
import { registry } from '../registry.ts'
import { dest, launcher, freePort, config, state } from './host.ts'

const previous = '0.1.0'
const tmp = await scratch()
const server = await registry(tmp.dir, previous)
const port = await freePort()
const work = join(tmp.dir, 'empty')
const home = server.env.VOXWORKS_HOME
const profile = join(tmp.dir, 'browser')
const fixture = resolve('tests/speech/en-US.wav')
const tars = () => server.requests.filter((s) => s.endsWith('.tgz'))
const pulls = { before: [] as string[], upgrade: [] as string[] }
const seen: string[] = []
let priorId = ''
let closed = false
async function exercise(stage: 'before' | 'upgrade' | 'offline') {
  const args = stage === 'offline' ? ['--offline', 'voxworks'] : ['voxworks']
  const instance = await launcher(server.env, work, port, args)
  try {
    const { context, page, requests, errors } = await browser(profile)
    try {
      await page.goto(instance.url)
      await ready(page)
      await button(page, 'Dictate').click()
      await page.getByLabel('Recognition language').selectOption('en-GB')
      await page.locator('.deck-base').getByText('Model ready').waitFor()
      if (stage === 'before') {
        assert.equal(await button(page, 'Speakers').count(), 0)
        await button(page, 'Transcribe').click()
        await page.locator('input[type=file]').setInputFiles(fixture)
        await page.locator('.word').filter({ hasText: 'dinosaurs' }).waitFor({ timeout: 45000 })
        await button(page, 'Edit').click()
        const text = page.locator('.writing')
        await text.fill((await text.inputValue()).replace('dinosaurs', 'DinoLab'))
        await page.locator('.invitation .link').click()
        await page.getByRole('combobox', { name: 'Scope' }).selectOption('global')
        await button(page, 'Save').click()
        await page.locator('.save-status.saved').waitFor()
        const old = (await state(page, home)).find(
          (d) => d.kind === 'transcribe' && JSON.stringify(d).includes('DinoLab'),
        )
        assert(old && !old.speakers)
        priorId = old.id
      } else {
        await button(page, 'Speakers').waitFor()
        const old = (await state(page, home)).find((d) => d.id === priorId)
        assert(old && JSON.stringify(old).includes('DinoLab'))
        await config(page, 'cpu')
        await button(page, 'Transcribe').click()
        await page.locator('.editor-bar').getByRole('button', { name: 'New document' }).click()
        await page.locator('input[type=file]').setInputFiles(fixture)
        await page.locator('.voice-row').filter({ hasText: 'DinoLab' }).first().waitFor({ timeout: 45000 })
        await page.locator('.save-status.saved').waitFor()
        assert(
          (await state(page, home)).some(
            (d) => d.speakers?.[0]?.turns.length && JSON.stringify(d).includes('DinoLab'),
          ),
        )
      }
      const rules = JSON.parse(await readFile(join(home, 'lexicon', 'corrections.json'), 'utf8'))
      assert(
        rules.data.some((r: { from: string; to: string }) => r.from === 'dinosaurs' && r.to === 'DinoLab'),
      )
      assert.deepEqual(errors, [])
      assert.deepEqual(
        requests.filter((u) => /^https?:/.test(u) && !u.startsWith(instance.url)),
        [],
      )
      seen.push(stage)
    } finally {
      await context.close()
    }
  } finally {
    await instance.end()
  }
}
try {
  await mkdir(work)
  assert.equal(server.env.npm_config_ignore_scripts, 'true')
  await exercise('before')
  pulls.before = tars()
  assert.equal(pulls.before.length, 7)
  server.promote()
  await exercise('upgrade')
  pulls.upgrade = tars().slice(pulls.before.length)
  assert.deepEqual(pulls.upgrade.map((u) => u.split('/')[0]).sort(), [
    'voxworks',
    'voxworks-embedding',
    'voxworks-ort',
    'voxworks-segmentation',
  ])
  const priorRequestCount = server.requests.length
  await server.close()
  closed = true
  await exercise('offline')
  assert.equal(server.requests.length, priorRequestCount)
  assert.deepEqual(await readdir(join(home, 'models')), [])
  const reused = server.packages.filter(
    (p) => p.name !== 'voxworks' && pulls.before.includes(p.name + '/-/' + p.file),
  )
  assert.equal(reused.length, 6)
  await mkdir(dest, { recursive: true })
  const report = {
    previous,
    candidate: server.version,
    stages: seen,
    pulls,
    cacheReuse: reused.map((p) => p.name),
    savedBytes: reused.reduce((n, p) => n + p.bytes, 0),
    scripts: false,
    preservedDocument: true,
    appliedCorrection: true,
    previousSRI: server.packages.find((p) => p.name === 'voxworks' && p.version === previous)?.integrity,
    candidateSRI: server.packages.find((p) => p.name === 'voxworks' && p.version === server.version)
      ?.integrity,
  }
  await writeFile(join(dest, 'upgrade.json'), JSON.stringify(report, null, 2))
  console.log('PASS plain npx, real upgrade and offline restart', report)
} finally {
  if (!closed) await server.close()
  await tmp.cleanup()
}
