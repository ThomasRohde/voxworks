import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile, copyFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { listen, close } from './harness.ts'

interface Entry {
  name: string
  version: string
  file: string
  bytes: number
  integrity: string
  dependencies: Record<string, string>
}
export const release = resolve('artifacts/release')
export const npm = process.env.npm_execpath!
export const npx = npm ? join(dirname(npm), 'npx-cli.js') : ''
export async function environment(dir: string, registry: string) {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (
      /^(path|systemroot|windir|comspec|pathext|programfiles.*|temp|tmp|localappdata|appdata|userprofile|home|lang|shell)$/i.test(
        key,
      )
    )
      env[key] =
        key.toLowerCase() === 'path'
          ? value
              ?.split(process.platform === 'win32' ? ';' : ':')
              .filter((p) => !p.includes('node_modules'))
              .join(process.platform === 'win32' ? ';' : ':')
          : value
  }
  const rc = join(dir, 'empty.npmrc')
  await writeFile(rc, '')
  return {
    ...env,
    VOXWORKS_HOME: join(dir, 'home'),
    VOXWORKS_EXIT_ON_STDIN_END: '1',
    npm_config_cache: join(dir, 'cache'),
    npm_config_registry: registry,
    npm_config_userconfig: rc,
    npm_config_globalconfig: join(dir, 'global.npmrc'),
    npm_config_ignore_scripts: 'true',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_yes: 'true',
    npm_config_update_notifier: 'false',
    npm_config_fetch_retries: '0',
    npm_config_fetch_timeout: '30000',
    NO_PROXY: 'localhost,127.0.0.1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    HTTP_PROXY: 'http://127.0.0.1:1',
  }
}
// A read-only npm registry for unpublished tarballs. No upstream proxy, no publish route.
export async function registry(dir: string) {
  if (!npm) throw new Error('Invoke through npm run test:package')
  const packages: Entry[] = JSON.parse(await readFile(join(release, 'packages.json'), 'utf8'))
  const current = packages.find((p) => p.name === 'voxworks')!
  const requests: string[] = []
  const stage = join(dir, 'registry')
  await mkdir(stage)
  // Serve exact artifacts after verifying hashes against the packing manifest.
  for (const p of packages) {
    const filename = join(release, p.file)
    const bytes = await readFile(filename)
    if ('sha512-' + createHash('sha512').update(bytes).digest('base64') !== p.integrity)
      throw new Error('Bad artifact ' + p.file)
    await copyFile(filename, join(stage, p.file))
  }
  let origin = ''
  let latest = current.version
  const server = createServer((req, res) => {
    const path = decodeURIComponent(req.url!.slice(1)).split('?')[0]
    requests.push(path)
    if (req.method !== 'GET') {
      res.writeHead(405)
      res.end()
      return
    }
    const dist = packages.find((p) => path === p.name + '/-/' + p.file)
    if (dist) {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': dist.bytes,
        'Cache-Control': 'public, max-age=31536000, immutable',
      })
      createReadStream(join(stage, dist.file)).pipe(res)
      return
    }
    const versions = packages.filter((p) => p.name === path)
    if (!versions.length) {
      res.writeHead(404)
      res.end('{}')
      return
    }
    const body = {
      name: path,
      'dist-tags': { latest: path === 'voxworks' ? latest : versions[0].version },
      versions: Object.fromEntries(
        versions.map((p) => [
          p.version,
          {
            name: p.name,
            version: p.version,
            dependencies: p.dependencies,
            bin: p.name === 'voxworks' ? { voxworks: 'bin/voxworks.mjs' } : undefined,
            dist: { tarball: origin + p.name + '/-/' + p.file, integrity: p.integrity },
          },
        ]),
      ),
    }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'max-age=0, must-revalidate' })
    res.end(JSON.stringify(body))
  })
  origin = 'http://127.0.0.1:' + (await listen(server)) + '/'
  const env = await environment(dir, origin)
  async function upgrade() {
    const target = join(stage, 'upgrade')
    await mkdir(target)
    execFileSync('tar', ['-xzf', join(stage, current.file), '-C', target], { windowsHide: true })
    const folder = join(target, 'package')
    const path = join(folder, 'package.json')
    const meta = JSON.parse(await readFile(path, 'utf8'))
    const ver = current.version.split('.').map(Number)
    ver[2]++
    latest = ver.join('.')
    meta.version = latest
    await writeFile(path, JSON.stringify(meta))
    const index = join(folder, 'dist', 'index.html')
    await writeFile(
      index,
      (await readFile(index, 'utf8')).replace(
        '</head>',
        '<meta name="test-upgrade" content="' + latest + '"></head>',
      ),
    )
    const bin = join(folder, 'bin', 'voxworks.mjs')
    await writeFile(
      bin,
      (await readFile(bin, 'utf8')).replace(
        'version: "' + current.version + '"',
        'version: "' + latest + '"',
      ),
    )
    const [report] = JSON.parse(
      execFileSync(
        process.execPath,
        [npm, 'pack', '--json', '--ignore-scripts', '--pack-destination', stage],
        {
          cwd: folder,
          env: { ...env, npm_config_cache: join(stage, 'maintainer-cache') },
          encoding: 'utf8',
          windowsHide: true,
        },
      ),
    )
    packages.push({
      ...current,
      version: latest,
      bytes: report.size,
      file: report.filename,
      integrity: report.integrity,
    })
    return latest
  }
  return { requests, origin, env, packages, upgrade, close: () => close(server), version: current.version }
}
