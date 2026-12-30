// Node-only. Resolve relative to the installed application, never to the user's cwd.
import { createRequire } from 'node:module'
import { join, dirname, basename } from 'node:path'
import { readFile, lstat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import type { Asset } from './languages.ts'

const requirePackage = createRequire(import.meta.url)
export function packageFile(asset: Asset) {
  const file = requirePackage.resolve(asset.package + '/package.json')
  const meta = requirePackage(file)
  if (meta.version !== asset.version || meta.name !== asset.package) throw new Error('integrity')
  return join(dirname(file), basename(asset.path))
}
export async function packageBytes(asset: Asset) {
  const path = packageFile(asset)
  const info = await lstat(path)
  if (!info.isFile() || info.size !== asset.size) throw new Error('integrity')
  const bytes = await readFile(path)
  if (bytes.length !== asset.size || createHash('sha256').update(bytes).digest('hex') !== asset.sha256)
    throw new Error('integrity')
  return bytes
}
