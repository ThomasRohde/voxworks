import { build } from 'esbuild'
import { readFile, readdir, writeFile, chmod } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { assemble, assets } from './assets.mjs'

await assemble('dist')

const notices = [
  'Voxworks Studio • Apache License 2.0',
  'The Apache License 2.0 below applies to the original Voxworks Studio code and tinyasr v10. Other components retain their own licences.',
  'The tinyasr WebAssembly binaries and recognition packs are unmodified. Voxworks adapts the browser example from dkaraush/tinyasr for TypeScript, worker coordination and local package loading.',
  await readFile('packages/voxworks-engine/NOTICE.txt', 'utf8'),
  await readFile('public/notices/tinyasr.txt', 'utf8'),
  await readFile('public/notices/silero.txt', 'utf8'),
  await readFile('public/notices/soundcheck.txt', 'utf8'),
  'The 0.3.0 offline examples split these FLEURS samples, invert a duplicate channel and mute a brief passage in memory. Audio adaptations retain CC BY 4.0.',
]
for (const name of ['voxworks-segmentation', 'voxworks-embedding', 'voxworks-ort']) {
  const dir = join('packages', name)
  notices.push(await readFile(join(dir, 'NOTICE.txt'), 'utf8'), await readFile(join(dir, 'LICENSE'), 'utf8'))
}
notices.push(await readFile('packages/voxworks-ort/ThirdPartyNotices.txt', 'utf8'))
for (const name of [
  'react',
  'react-dom',
  'scheduler',
  'diff',
  'lucide-react',
  'zod',
  '@fontsource/ibm-plex-mono',
  '@fontsource-variable/ibm-plex-sans',
  '@fontsource-variable/source-serif-4',
]) {
  const dir = join('node_modules', name)
  const { version } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  notices.push(name + ' ' + version + '\n' + (await readFile(join(dir, 'LICENSE'), 'utf8')))
}
await writeFile('dist/notices/NOTICE.txt', notices.join('\n\n'))

const files = (await readdir('dist', { recursive: true, withFileTypes: true })).filter((f) => f.isFile())
const shell = files
  .map((f) => join(f.parentPath, f.name).replaceAll('\\', '/').slice('dist/'.length))
  .filter((f) => !f.startsWith('models/') && f !== 'sw.js')
  .sort()
const engine = Object.fromEntries(
  Object.values(assets)
    .filter((a) => a.file.startsWith('engine/'))
    .map((a) => [a.file, a.sha256]),
)
for (const name of shell) {
  if (name.startsWith('engine/') && !engine[name]) throw Error('Unpinned engine file ' + name)
}
const digest = createHash('sha256')
const worker = await readFile('scripts/service-worker.js', 'utf8')
digest.update(worker)
for (const name of shell) digest.update(name).update(await readFile('dist/' + name))
await writeFile(
  'dist/sw.js',
  worker
    .replace('__HASH__', digest.digest('hex').slice(0, 16))
    .replace('__SHELL__', JSON.stringify(shell.filter((path) => !path.startsWith('engine/'))))
    .replace('__ENGINE__', JSON.stringify(engine)),
)
await build({
  entryPoints: ['cli/index.ts'],
  bundle: true,
  format: 'esm',
  target: 'node22',
  platform: 'node',
  outfile: 'bin/voxworks.mjs',
  banner: { js: '#!/usr/bin/env node' },
  legalComments: 'eof',
})
await chmod('bin/voxworks.mjs', 0o755)
await build({
  entryPoints: ['cli/provider-host.ts'],
  bundle: true,
  format: 'esm',
  target: 'node22',
  platform: 'node',
  outfile: 'bin/provider-host.mjs',
})
