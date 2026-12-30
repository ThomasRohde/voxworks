import { join } from 'node:path'
import { readFile, rm } from 'node:fs/promises'
import { atomic, withLock } from './home.ts'
import { packs, packAsset, resolveLanguage, languages, type Pack, extensions } from '../shared/languages.ts'
import { packageBytes } from '../shared/packages.ts'
import { extraBytes } from './extensions.ts'

export function selected(id: string): Pack[] {
  if (id === 'all') return packs
  if (packs.includes(id as Pack)) return [id as Pack]
  const lang = resolveLanguage(id)
  if (!lang) throw new Error('Unknown pack or language: ' + id)
  return [languages[lang].pack]
}
// npm owns the immutable bytes. Never delete or duplicate them in a user's home.
const flag = (dir: string, pack: Pack) => join(dir, 'models', pack + '.disabled.json')
async function disabled(dir: string, pack: Pack) {
  try {
    await readFile(flag(dir, pack))
    return true
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw e
  }
}
export async function localPack(dir: string, pack: Pack) {
  if (await disabled(dir, pack)) throw new Error('offlineMissing')
  return readPack(dir, pack)
}
function readPack(dir: string, pack: Pack) {
  const extra = extensions.find((e) => e.voxworksSpeech.pack === pack)
  return extra ? extraBytes(dir, extra) : packageBytes(packAsset(pack))
}
export async function listModels(dir: string) {
  const status: Partial<Record<Pack, 'ready' | 'corrupt'>> = {}
  for (const pack of packs) {
    try {
      if (await disabled(dir, pack)) continue
      await readPack(dir, pack)
      status[pack] = 'ready'
    } catch {
      status[pack] = 'corrupt'
    }
  }
  return status
}
export async function install(dir: string, pack: Pack) {
  await readPack(dir, pack)
  await withLock(dir, () => rm(flag(dir, pack), { force: true }))
}
export function remove(dir: string, pack: Pack) {
  return withLock(dir, () =>
    atomic(flag(dir, pack), JSON.stringify({ version: 1, disabled: true }, null, 2) + '\n'),
  )
}
