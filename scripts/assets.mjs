import { mkdir, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import lock from '../shared/assets.json' with { type: 'json' }
import speakers from '../shared/speaker-assets.json' with { type: 'json' }
import { packageBytes } from '../shared/packages.ts'
import manifest from '../package.json' with { type: 'json' }

export const assets = { ...lock.files, ...speakers.files }
// Both a source workspace and a release install resolve the same public package contract.
export async function assemble(destination) {
  for (const asset of Object.values(assets)) {
    if (manifest.dependencies[asset.package] !== asset.version)
      throw new Error('Unpinned package: ' + asset.package)
    const data = await packageBytes(asset)
    if (destination) {
      const file = join(destination, asset.file)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, data)
    }
  }
}
if (!process.argv[1]?.endsWith('build.mjs')) {
  await assemble(process.argv[2])
  console.log(
    'Verified',
    Object.keys(assets).length,
    'assets in',
    new Set(Object.values(assets).map((a) => a.package)).size,
    'pinned npm packages.',
  )
}
