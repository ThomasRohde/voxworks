import {storageVersion} from '../shared/compatibility.ts'
import { mkdir, readFile, rename, writeFile, rm, stat, lstat, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolve, join, dirname } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { defaults, fields, ruleSchema, stateSchema, persistent, type Studio } from '../shared/schema.ts'

export const home = () => resolve(process.env.VOXWORKS_HOME || join(homedir(), '.voxworks'))
const layout = {
  'config.json': fields.settings,
  'profiles/index.json': fields.profiles,
  'templates/index.json': fields.templates,
  'documents/library.json': fields.documents,
  'lexicon/personal.json': z.array(ruleSchema),
  'lexicon/corporate.json': z.array(ruleSchema),
  'lexicon/corrections.json': z.array(ruleSchema),
  'lexicon/history.json': fields.history,
}
type FileName = keyof typeof layout
const filenames = Object.keys(layout) as FileName[]
const split = (s: Studio) => ({
  'config.json': s.settings,
  'profiles/index.json': s.profiles,
  'templates/index.json': s.templates,
  'documents/library.json': s.documents,
  'lexicon/personal.json': s.rules.filter((r) => r.kind === 'personal'),
  'lexicon/corporate.json': s.rules.filter((r) => r.kind === 'corporate'),
  'lexicon/corrections.json': s.rules.filter((r) => r.kind === 'correction'),
  'lexicon/history.json': s.history,
})
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const serialize=(key:FileName, data:unknown)=>{
  // These values come from the validated split() above.
  const part:Partial<Studio>=key==='config.json'?{settings:data as Studio['settings']}:
    key==='documents/library.json'?{documents:data as Studio['documents']}:
    key==='lexicon/history.json'?{history:data as Studio['history']}:
    key.startsWith('lexicon/')?{rules:data as Studio['rules']}:{}
  return JSON.stringify({version:storageVersion(part),data},null,2)+'\n'
}
const notFound = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
async function checkLink(path: string) {
  const info = await lstat(path).catch((e) => {
    if (!notFound(e)) throw e
  })
  if (info?.isSymbolicLink()) throw new Error('Links are not supported inside Voxworks home')
}
export async function initialize(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  for (const name of [
    'models',
    'lexicon',
    'lexicon/languages',
    'templates',
    'profiles',
    'documents',
    'recordings',
    'exports',
    'backups',
  ]) {
    const path = join(dir, name)
    await checkLink(path)
    await mkdir(path, { recursive: true, mode: 0o700 })
  }
}
export async function atomic(path: string, bytes: string | Uint8Array) {
  await checkLink(path)
  const tmp = join(dirname(path), '.write-' + randomUUID())
  try {
    await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600, flush: true })
    await rename(tmp, path)
  } finally {
    await rm(tmp, { force: true })
  }
}
export async function withLock<T>(dir: string, work: () => Promise<T>): Promise<T> {
  const path = join(dir, '.write.lock')
  const until = Date.now() + 10000
  while (true) {
    try {
      const handle = await open(path, 'wx', 0o600)
      try {
        await handle.writeFile(String(process.pid))
      } finally {
        await handle.close()
      }
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (Date.now() > until) throw new Error('Home is busy. Close other writers and retry.')
      await checkLink(path)
      const pid = Number(await readFile(path, 'utf8').catch(() => 0))
      let orphan = false
      if (pid > 0 && Number.isSafeInteger(pid)) {
        try {
          process.kill(pid, 0)
        } catch (e) {
          orphan = (e as NodeJS.ErrnoException).code === 'ESRCH'
        }
      } else
        orphan = await stat(path).then(
          (s) => Date.now() - s.mtimeMs > 60000,
          () => false,
        )
      if (orphan && Number(await readFile(path, 'utf8').catch(() => NaN)) === pid)
        await rm(path, { force: true })
      await delay(50)
    }
  }
  try {
    return await work()
  } finally {
    await rm(path, { force: true })
  }
}
const backup = (dir: string, file: FileName) => join(dir, 'backups', file.replace('/', '-') + '.bak')
const journal = (dir: string) => join(dir, '.pending.json')
const journalSchema = z.strictObject({
  changes: z.partialRecord(z.enum(filenames), z.string()),
  forget: z.array(z.enum(filenames)),
  removeAudio: z.array(z.uuid()),
})
async function read(path: string) {
  await checkLink(path)
  try {
    return await readFile(path, 'utf8')
  } catch (e) {
    if (!notFound(e)) throw e
  }
}
function decode(key: FileName, raw: string) {
  const record = JSON.parse(raw)
  if (record?.version > 2) throw new Error('Newer Voxworks format. Upgrade before editing.')
  // Development v0 used {version:0,value}. Only migrate validated payloads.
  if (![0, 1, 2].includes(record?.version)) throw new Error('Unknown file format')
  return layout[key].parse(record.version === 0 ? record.value : record.data)
}
type Transaction = { changes: Partial<Record<FileName, string>>; forget: string[]; removeAudio: string[] }
// Replay only allowlisted stores. The journal is durable before the first live file changes.
async function commit(dir: string, entry: Transaction) {
  for (const [key, value] of Object.entries(entry.changes)) decode(key as FileName, value)
  for (const key of filenames) {
    const next = entry.changes[key]
    if (next !== undefined) {
      await atomic(join(dir, key), next)
    }
    if (entry.forget.includes(key)) await rm(backup(dir, key), { force: true })
  }
  for (const id of entry.removeAudio) {
    if (z.uuid().safeParse(id).success) await rm(join(dir, 'recordings', id + '.wav'), { force: true })
  }
  await rm(journal(dir), { force: true })
}
const etag = (s: Studio) => hash(JSON.stringify(split(s)))
function audioIds(s: Studio) {
  return new Set(s.documents.flatMap((d) => d.sections.flatMap((p) => (p.audioId ? [p.audioId] : []))))
}
async function loadLocked(dir: string) {
  const pending = await read(journal(dir))
  if (pending) await commit(dir, journalSchema.parse(JSON.parse(pending)))
  const warnings: string[] = []
  const data = split(defaults())
  for (const key of filenames) {
    const path = join(dir, key)
    const raw = await read(path)
    if (raw === undefined) {
      const copy = await read(backup(dir, key))
      if (copy !== undefined) {
        Object.assign(data, { [key]: decode(key, copy) })
        warnings.push(key)
      }
      await atomic(path, serialize(key, data[key]))
      continue
    }
    try {
      Object.assign(data, { [key]: decode(key, raw) })
      if (JSON.parse(raw).version === 0) {
        await atomic(backup(dir, key), raw)
        await atomic(path, serialize(key, data[key]))
      }
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('Newer Voxworks')) throw e
      if (e instanceof z.ZodError && e.issues.some((i) => i.message === 'Unsupported Voxworks locale'))
        throw new Error(
          'Missing speech pack registration. Restore models/registered.json or upgrade before editing.',
        )
      const other = await read(backup(dir, key))
      await atomic(join(dir, 'backups', key.replace('/', '-') + '.damaged-' + randomUUID()), raw)
      if (other !== undefined) {
        try {
          Object.assign(data, { [key]: decode(key, other) })
        } catch {
          throw new Error('Check damaged files in backups before continuing.')
        }
      }
      await atomic(path, serialize(key, data[key]))
      warnings.push(key)
    }
  }
  const profiles = data['profiles/index.json']
  const settings = data['config.json']
  if (!profiles.some((p) => p.id === settings.profile)) {
    settings.profile = profiles[0].id
    warnings.push('profiles/index.json')
  }
  const state = stateSchema.parse({
    settings,
    profiles,
    templates: data['templates/index.json'],
    documents: data['documents/library.json'],
    rules: [
      ...data['lexicon/personal.json'],
      ...data['lexicon/corporate.json'],
      ...data['lexicon/corrections.json'],
    ],
    history: data['lexicon/history.json'],
  })
  return { state, revision: etag(state), warnings }
}
export function readHome(dir: string) {
  return withLock(dir, () => loadLocked(dir))
}
export class Conflict extends Error {}
export function saveHome(dir: string, revision: string, updated: Studio) {
  return withLock(dir, async () => {
    const current = await loadLocked(dir)
    if (current.revision !== revision || current.warnings.length) throw new Conflict('Storage changed')
    const s = persistent(stateSchema.parse(updated))
    const old = split(current.state),
      next = split(s)
    const entry: Transaction = { changes: {}, forget: [], removeAudio: [] }
    const keep = audioIds(s)
    entry.removeAudio = [...audioIds(current.state)].filter((id) => !keep.has(id))
    for (const key of filenames) {
      const value = serialize(key, next[key])
      if (serialize(key, old[key]) === value) continue
      // Deleting documents or wiping rule history must not leave the deleted text in a rotating backup.
      const forget =
        (key === 'documents/library.json' &&
          current.state.documents.some((d) => !s.documents.some((newDoc) => d.id === newDoc.id))) ||
        (key.startsWith('lexicon/') &&
          (!s.history.length ||
            !s.settings.saveDocuments ||
            current.state.rules.some((r) => r.document && !s.rules.some((n) => n.id === r.id))))
      if (forget) entry.forget.push(key)
      else await atomic(backup(dir, key), serialize(key, old[key]))
      entry.changes[key] = value
    }
    await atomic(journal(dir), JSON.stringify(entry))
    await commit(dir, entry)
    return etag(s)
  })
}
