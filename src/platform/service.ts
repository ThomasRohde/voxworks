import { persistent, type Studio } from '../../shared/schema.ts'
import { type Locale, type Pack, verify, packAsset, packs, register } from '../../shared/languages.ts'
import { read, write, saveLocal, readLocal } from './database.ts'

export const loopback =
  document.querySelector('meta[name=voxworks-host]')?.getAttribute('content') === 'loopback'
export const observed = { downloads: 0, copilot: 0 }
let token = ''
let homeId = ''
export let forcedOffline = false
export type Inventory = Partial<Record<Pack, 'ready' | 'corrupt'>>

async function session() {
  const r = await fetch('./api/session', { headers: { 'X-Voxworks': '1' }, cache: 'no-store' })
  if (!r.ok) throw new Error('hostError')
  const data = await r.json()
  if (homeId && homeId !== data.home) throw new Error('hostError')
  homeId = data.home
  for (const item of data.extensions ?? []) register(item)
  token = data.secret
  forcedOffline = data.offline
}
export async function api(route: string, init: RequestInit = {}, retry = true): Promise<Response> {
  if (!loopback) throw new Error('hostError')
  const response = await fetch('./api/' + route, {
    ...init,
    cache: 'no-store',
    headers: {
      'X-Voxworks': '1',
      'X-Voxworks-Token': token,
      ...init.headers,
    },
  })
  if (response.status === 403 && retry) {
    await session()
    if (route.startsWith('copilot/')) throw new Error('copilotDenied')
    return api(route, init, false)
  }
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? 'hostError')
  return response
}
export const post = (route: string, data: unknown, signal?: AbortSignal) =>
  api(route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal,
  }).then((r) => r.json())
export async function load(ui: Locale): Promise<{ revision: string; state: Studio; warnings: string[] }> {
  if (!loopback) return readLocal(ui)
  await session()
  return (await api('state')).json()
}
export async function save(revision: string, state: Studio): Promise<string> {
  if (!loopback) return saveLocal(revision, state)
  return (await post('state', { revision, state: persistent(state) })).revision
}
export async function storeAudio(id: string, blob: Blob) {
  if (!loopback) return write('audio', id, blob)
  await api('recordings/' + id, { method: 'PUT', body: blob, headers: { 'Content-Type': 'audio/wav' } })
}
export async function getAudio(id: string): Promise<Blob | undefined> {
  if (!loopback) return read<Blob>('audio', id)
  return (await api('recordings/' + id)).blob()
}
export async function discardAudio(id: string) {
  if (!loopback) return write('audio', id)
  await api('recordings/' + id, { method: 'DELETE' })
}
export async function inventory(): Promise<Inventory> {
  if (loopback) return (await api('models')).json()
  const status: Inventory = {}
  for (const pack of packs) {
    const bytes = await read<ArrayBuffer>('models', pack)
    if (bytes)
      status[pack] = await verify(packAsset(pack), bytes).then(
        () => 'ready' as const,
        () => 'corrupt' as const,
      )
  }
  return status
}
export async function getPack(pack: Pack, signal: AbortSignal) {
  const bytes = loopback
    ? await (await api('models/' + pack, { signal })).arrayBuffer()
    : await read<ArrayBuffer>('models', pack)
  if (!bytes) throw new Error('offlineMissing')
  return verify(packAsset(pack), bytes)
}
export async function removeModel(pack: Pack) {
  if (loopback) await api('models/' + pack, { method: 'DELETE' })
  else await write('models', pack)
}
export async function download(
  pack: Pack,
  signal: AbortSignal,
  progress: (n: number) => void,
  offline: boolean,
) {
  const asset = packAsset(pack)
  if (loopback) {
    await api('models/' + pack, { method: 'POST', signal })
    progress(asset.size)
    return
  }
  if (forcedOffline || offline) throw new Error('offlineMissing')
  observed.downloads++
  const response = await fetch('./' + asset.file, { signal, cache: 'no-store', redirect: 'error' })
  if (!response.ok || !response.body) throw new Error('downloadError')
  const data = new Uint8Array(asset.size)
  const reader = response.body.getReader()
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (size + value.length > data.length) throw new Error('integrity')
    data.set(value, size)
    size += value.length
    progress(size)
  }
  if (size !== data.length) throw new Error('integrity')
  await verify(asset, data.buffer)
  signal.throwIfAborted()
  await write('models', pack, data.buffer)
}
