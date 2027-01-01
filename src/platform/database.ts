import {storageVersion} from '../../shared/compatibility.ts'
import { defaults, stateSchema, persistent, type Studio } from '../../shared/schema.ts'
import type { Locale } from '../../shared/languages.ts'

const key = 'voxworks-v1:' + new URL('.', location.href).pathname
let db: Promise<IDBDatabase> | undefined
function database() {
  return (db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(key, 1)
    request.onupgradeneeded = () => {
      for (const name of ['studio', 'models', 'audio']) request.result.createObjectStore(name)
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  }))
}
function transaction<T>(
  tx: IDBTransaction,
  work: (
    store: (name: string) => IDBObjectStore,
    done: (value: T) => void,
    fail: (reason: Error) => void,
  ) => void,
) {
  return new Promise<T>((resolve, reject) => {
    let result: T
    tx.oncomplete = () => resolve(result)
    tx.onabort = () => reject(tx.error ?? new Error('storageError'))
    work(
      (name) => tx.objectStore(name),
      (value) => {
        result = value
      },
      (reason) => {
        reject(reason)
        tx.abort()
      },
    )
  })
}
export async function read<T>(store: string, id: string): Promise<T | undefined> {
  const tx = (await database()).transaction(store)
  return transaction<T | undefined>(tx, (get, done) => {
    const q = get(store).get(id)
    q.onsuccess = () => done(q.result)
  })
}
export async function write(store: string, id: string, data?: unknown) {
  const tx = (await database()).transaction(store, 'readwrite')
  return transaction<void>(tx, (get, done) => {
    if (data === undefined) get(store).delete(id)
    else get(store).put(data, id)
    done()
  })
}
type LocalRecord = { version: 1|2; revision: string; state: Studio }
export async function readLocal(ui: Locale) {
  const data = await read<LocalRecord>('studio', 'current')
  if (!data) return { state: defaults(ui), revision: '', warnings: [] }
  if (data.version !== 1 && data.version !== 2) throw new Error('incompatible')
  const parsed = stateSchema.safeParse(data.state)
  if (parsed.success) return { state: parsed.data, revision: data.revision, warnings: [] }
  const backup = await read<LocalRecord>('studio', 'previous')
  if (!backup || (backup.version !== 1 && backup.version !== 2)) throw new Error('storageError')
  await write('studio', 'damaged-' + Date.now(), data)
  return { state: stateSchema.parse(backup.state), revision: data.revision, warnings: ['IndexedDB'] }
}
export async function saveLocal(revision: string, updated: Studio) {
  const state = persistent(updated)
  const tx = (await database()).transaction(['studio', 'audio'], 'readwrite')
  return transaction<string>(tx, (get, done, fail) => {
    const store = get('studio')
    const q = store.get('current')
    q.onsuccess = () => {
      const before = q.result as LocalRecord | undefined
      if(before&&before.version!==1&&before.version!==2)return fail(new Error('incompatible'))
      if ((before?.revision ?? '') !== revision) return fail(new Error('conflict'))
      if (before && stateSchema.safeParse(before.state).success) {
        const keep = new Set(state.documents.flatMap((d) => d.sections.map((p) => p.audioId)))
        for (const d of before.state.documents)
          for (const p of d.sections) {
            if (p.audioId && !keep.has(p.audioId)) get('audio').delete(p.audioId)
          }
        const deleted = before.state.documents.some((d) => !state.documents.some((n) => n.id === d.id))
        const wiped = before.state.history.length && !state.history.length
        if (deleted || wiped || !state.settings.saveDocuments) store.delete('previous')
        else store.put(before, 'previous')
      }
      const next = crypto.randomUUID()
      store.put({ version: storageVersion(state), state, revision: next }, 'current')
      done(next)
    }
  })
}
