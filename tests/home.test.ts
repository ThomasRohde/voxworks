import test from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { readFile, readdir, writeFile, access } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { atomic, initialize, saveHome, readHome, Conflict } from '../cli/home.ts'
import { createHost } from '../cli/server.ts'
import { scratch, listen, close } from './harness.ts'
import { newId, createDocument, activeProfile } from '../shared/schema.ts'

async function fixture() {
  const temp = await scratch()
  const dir = join(temp.dir, 'home')
  await initialize(dir)
  return { dir, cleanup: temp.cleanup }
}
test('home recovers a malformed file and keeps evidence, migrates v0 and rejects newer data', async (t) => {
  const { dir, cleanup } = await fixture()
  t.after(cleanup)
  const original = await readHome(dir)
  const file = join(dir, 'config.json')
  const v0 = JSON.stringify({ version: 0, value: { ...original.state.settings, theme: 'dark' } })
  await writeFile(file, v0)
  const migrated = await readHome(dir)
  assert.equal(migrated.state.settings.theme, 'dark')
  assert.equal(JSON.parse(await readFile(file, 'utf8')).version, 1)
  assert.equal(await readFile(join(dir, 'backups/config.json.bak'), 'utf8'), v0)
  const next = structuredClone(migrated.state)
  next.settings.theme = 'system'
  await saveHome(dir, migrated.revision, next)
  await writeFile(file, '{broken')
  const restored = await readHome(dir)
  assert.deepEqual(restored.warnings, ['config.json'])
  assert.equal(restored.state.settings.theme, 'dark')
  const preserved = (await readdir(join(dir, 'backups'))).find((f) => f.startsWith('config.json.damaged-'))!
  assert.equal(await readFile(join(dir, 'backups', preserved), 'utf8'), '{broken')
  const future = JSON.stringify({ version: 3, data: {} })
  await writeFile(file, future)
  await assert.rejects(readHome(dir), /Newer/)
  assert.equal(await readFile(file, 'utf8'), future)
})
test('concurrent edits reject stale writers, interrupted home journal is replayed', async (t) => {
  const { dir, cleanup } = await fixture()
  t.after(cleanup)
  const { state, revision } = await readHome(dir)
  const one = structuredClone(state),
    two = structuredClone(state)
  one.settings.ui = 'da-DK'
  two.settings.ui = 'sv-SE'
  const both = await Promise.allSettled([saveHome(dir, revision, one), saveHome(dir, revision, two)])
  assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1)
  assert(both.some((r) => r.status === 'rejected' && r.reason instanceof Conflict))
  const journal = join(dir, '.pending.json')
  await atomic(
    journal,
    JSON.stringify({
      changes: { 'config.json': JSON.stringify({ version: 1, data: { ...state.settings, ui: 'lt-LT' } }) },
      forget: [],
      removeAudio: [],
    }),
  )
  assert.equal((await readHome(dir)).state.settings.ui, 'lt-LT')
  await assert.rejects(access(journal))
  assert.equal((await readHome(dir)).state.settings.ui, 'lt-LT')
})
test('document and audio retention are reversible, deleted text leaves no rotating backup', async (t) => {
  const { dir, cleanup } = await fixture()
  t.after(cleanup)
  const { state, revision } = await readHome(dir)
  const doc = createDocument('dictate', activeProfile(state))
  const id = newId()
  const audio = join(dir, 'recordings', id + '.wav')
  const backup = join(dir, 'backups/documents-library.json.bak')
  doc.sections[0].audioId = id
  doc.sections[0].text = 'Isolated sample'
  state.settings.saveAudio = true
  state.documents = [doc]
  await atomic(audio, 'audio')
  let tag = await saveHome(dir, revision, state)
  doc.title = 'New title'
  tag = await saveHome(dir, tag, state)
  assert.match(await readFile(backup, 'utf8'), /Isolated sample/)
  state.settings.saveDocuments = state.settings.saveAudio = false
  await saveHome(dir, tag, state)
  assert.equal((await readHome(dir)).state.documents.length, 0)
  await assert.rejects(access(audio))
  await assert.rejects(access(backup))
  assert.equal(state.documents[0].sections[0].text, 'Isolated sample')
})
test('loopback host rejects foreign origins, wrong host, path tricks and unauthorised API operations', async (t) => {
  const { dir, cleanup } = await fixture()
  t.after(cleanup)
  const probe = createServer(),
    port = await listen(probe)
  await close(probe)
  let calls = 0
  const server = createHost({
    dir,
    dist: resolve('dist'),
    port,
    offline: true,
    external: async () => {
      calls++
    },
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => close(server))
  const origin = 'http://127.0.0.1:' + port
  const x = { 'X-Voxworks': '1' }
  async function probeStatus(path: string, headers: Record<string, string> = {}, method = 'GET') {
    const req = request(origin, { path, headers, method })
    req.end()
    const [res] = await once(req, 'response')
    res.resume()
    return res.statusCode
  }
  assert.equal(await probeStatus('/api/session'), 403)
  assert.equal(await probeStatus('/api/session', { ...x, Host: 'wrong.invalid:' + port }), 403)
  assert.equal(await probeStatus('/api/session', { ...x, Origin: 'null' }), 403)
  assert.equal(await probeStatus('/api/session', { ...x, 'Sec-Fetch-Site': 'cross-site' }), 403)
  assert.equal(await probeStatus('/api/session', { ...x, Origin: 'https://example.invalid' }), 403)
  assert.equal(await probeStatus('/api/state', x), 403)
  assert.equal(await probeStatus('/api/state', x, 'OPTIONS'), 403)
  const result = await fetch(origin + '/api/session', { headers: x })
  assert.equal(result.headers.get('access-control-allow-origin'), null)
  const { secret } = await result.json()
  const auth = { ...x, 'X-Voxworks-Token': secret }
  assert.equal(await probeStatus('/api/state', auth), 200)
  assert.equal(await probeStatus('/api/state', auth, 'POST'), 403)
  assert.equal(await probeStatus('/api/copilot/status', { ...auth, Origin: origin }, 'POST'), 403)
  assert.equal(calls, 0)
  for (const path of [
    '/../config.json',
    '/assets/%2e%2e/config.json',
    '//api/state',
    '/api/recordings/../config.json',
  ])
    assert.equal(await probeStatus(path, auth), 403)
  for (const path of ['/package.json', '/api/files', '/api/recordings/config', '/api/models/other'])
    assert.equal(await probeStatus(path, auth), 404)
})
