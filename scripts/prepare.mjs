// Download only artifacts enumerated in the pinned lock. No mutable "latest" endpoints.
import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile, rename, rm } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const lock = join(root, 'shared/assets.json')
const revision = 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84'
const source = 'https://raw.githubusercontent.com/dkaraush/tinyasr/' + revision + '/'
const sha = (bytes, alg = 'sha256') => createHash(alg).update(bytes).digest('hex')
const pinned = JSON.parse(await readFile(lock))
const paths = Object.values(pinned.files).map((a) => a.path)
async function download(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(180000) })
  if (!r.ok) throw new Error(url + ' returned ' + r.status)
  return Buffer.from(await r.arrayBuffer())
}
async function prepare() {
  const update = process.argv.includes('--refresh-lock')
  const manifest = update ? { revision, files: {} } : JSON.parse(await readFile(lock))
  if (manifest.revision !== revision) throw new Error('Review revision and refresh asset lock')
  const tree = update
    ? JSON.parse(
        await download(
          'https://api.github.com/repos/dkaraush/tinyasr/git/trees/' + revision + '?recursive=1',
        ),
      ).tree
    : []
  const pending = [...paths]
  async function next() {
    while (pending.length) {
      const path = pending.shift()
      const name = path.split('/').pop()
      const old = pinned.files[name]
      const file = old.file
      const target = join(root, 'packages', old.package, name)
      await mkdir(dirname(target), { recursive: true })
      const expected = manifest.files[name]
      if (!update && expected?.file !== file) throw new Error('Missing asset lock for ' + file)
      if (
        expected &&
        (await readFile(target).then(
          (b) => sha(b) === expected.sha256,
          () => false,
        ))
      )
        continue
      const bytes = await download(source + path)
      const digest = sha(bytes)
      if (update) {
        const blob = Buffer.concat([Buffer.from('blob ' + bytes.length + '\0'), bytes])
        if (sha(blob, 'sha1') !== tree.find((item) => item.path === path)?.sha)
          throw new Error('Wrong upstream blob: ' + path)
        manifest.files[name] = { ...old, path, file, size: bytes.length, sha256: digest }
      } else if (digest !== expected.sha256) throw new Error('Checksum mismatch: ' + path)
      const tmp = target + '.' + process.pid
      try {
        await writeFile(tmp, bytes)
        await rename(tmp, target)
      } finally {
        await rm(tmp, { force: true })
      }
      console.log(path, bytes.length, digest)
    }
  }
  await Promise.all([next(), next(), next()])
  if (update) {
    await mkdir(dirname(lock), { recursive: true })
    manifest.files = Object.fromEntries(
      paths.map((path) => path.split('/').pop()).map((k) => [k, manifest.files[k]]),
    )
    await writeFile(lock, JSON.stringify(manifest, null, 2) + '\n')
  }
}
await prepare()
