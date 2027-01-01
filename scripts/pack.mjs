import { execFileSync } from 'node:child_process'
import { writeFile, mkdir, readFile, copyFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import manifest from '../package.json' with { type: 'json' }
import { standaloneGuide } from './standalone-demo.mjs'
import lock from '../shared/assets.json' with { type: 'json' }
import speakers from '../shared/speaker-assets.json' with { type: 'json' }
const assets = { ...lock.files, ...speakers.files }
const out = resolve('artifacts/release-' + manifest.version)
await mkdir(out, { recursive: true })
const npm = process.env.npm_execpath
if (!npm) throw new Error('Use npm run release:pack')
const reports = JSON.parse(
  execFileSync(
    process.execPath,
    [
      npm,
      'pack',
      '--workspaces',
      '--include-workspace-root',
      '--ignore-scripts',
      '--json',
      '--pack-destination',
      out,
    ],
    { encoding: 'utf8' },
  ),
)
const entries = []
for (const p of reports) {
  const included = p.files.map(({ path }) => path)
  const app = p.name === manifest.name
  if (!app) {
    const data = JSON.parse(await readFile(join('packages', p.name, 'package.json'), 'utf8'))
    if (
      data.version !== manifest.dependencies[p.name] ||
      data.scripts ||
      data.dependencies ||
      data.optionalDependencies ||
      data.peerDependencies ||
      data.bin
    )
      throw new Error('Expected pinned data package ' + p.name)
    if (
      included.some(
        (file) =>
          ![
            'LICENSE',
            'NOTICE.txt',
            'README.md',
            'silero.txt',
            'package.json',
            ...(p.name === 'voxworks-ort' ? ['ThirdPartyNotices.txt'] : []),
            ...Object.keys(assets).filter((k) => assets[k].package === p.name),
          ].includes(file),
      )
    )
      throw new Error('Unexpected data package content ' + p.name)
  }
  const expected = app
    ? [
        'LICENSE',
        'bin/voxworks.mjs',
        'bin/provider-host.mjs',
        'dist/sw.js',
        'dist/index.html',
        'dist/manifest.webmanifest',
        'dist/notices/NOTICE.txt',
        'dist/notices/soundcheck.txt',
      ]
    : [
        'LICENSE',
        'NOTICE.txt',
        ...(p.name === 'voxworks-ort' ? ['ThirdPartyNotices.txt'] : []),
        ...Object.entries(assets)
          .filter(([, a]) => a.package === p.name)
          .map(([key]) => key),
      ]
  if (
    expected.some((item) => !included.includes(item)) ||
    (app && included.some((item) => item.startsWith('dist/models/') || item.startsWith('dist/engine/')))
  )
    throw new Error('Unexpected contents in ' + p.name + ' ' + included)
  if (app) {
    const soundcheck = included.filter((file) => /^dist\/assets\/soundcheck\.pcm-[\w-]+\.bin$/.test(file))
    if (
      soundcheck.length !== 1 ||
      createHash('sha256')
        .update(await readFile(soundcheck[0]))
        .digest('hex') !== 'a2d6f8f2b1ed73d0a4493d29f21cc381f25c2e779ace09b36378838a2e880be5'
    )
      throw new Error('Missing or changed soundcheck')
  }
  const buffer = await readFile(join(out, p.filename))
  entries.push({
    name: p.name,
    version: p.version,
    file: p.filename,
    bytes: buffer.length,
    unpacked: p.unpackedSize,
    integrity: 'sha512-' + createHash('sha512').update(buffer).digest('base64'),
    dependencies: app ? manifest.dependencies : {},
  })
}
if (entries.length !== Object.keys(manifest.dependencies).length + 1) throw new Error('Missing packages')
await writeFile(join(out, 'packages.json'), JSON.stringify(entries, null, 2) + '\n')
await copyFile('scripts/demo.mjs', join(out, 'demo.mjs'))
await standaloneGuide(out)
console.table(entries.map(({ name, version, bytes, unpacked }) => ({ name, version, bytes, unpacked })))
