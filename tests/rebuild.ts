import { execFileSync } from 'node:child_process'
import { cp, mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { scratch } from './harness.ts'
import manifest from '../package.json' with { type: 'json' }

// This represents a separate source checkout. Never run npm ci over the user's node_modules.
const tmp = await scratch()
const dir = join(tmp.dir, 'source')
await mkdir(dir)
try {
  for (const path of [
    'cli',
    'scripts',
    'shared',
    'src',
    'public',
    'tests',
    'docs',
    'README.md',
    'LICENSE',
    'THIRD_PARTY.md',
    '.gitignore',
    '.gitattributes',
    'packages',
    'tsconfig.json',
    'package-lock.json',
    'package.json',
    'index.html',
    'vite.config.ts',
  ])
    await cp(path, join(dir, path), {
      recursive: true,
      filter: (from) =>
        !/(?:^|[\\/])(?:__pycache__|node_modules)(?:[\\/]|$)|(?:^|[\\/])public[\\/](?:engine|models)(?:[\\/]|$)/.test(
          from,
        ),
    })
  const run = (args: string[]) =>
    execFileSync(process.execPath, [process.env.npm_execpath!, ...args], {
      cwd: dir,
      stdio: 'inherit',
      env: {
        ...process.env,
        VOXWORKS_HOME: join(tmp.dir, 'home'),
        ...(offline ? { npm_config_offline: 'true' } : {}),
      },
      windowsHide: true,
    })
  // Maintainers provision the cache once with npm ci. Qualification can
  // then reproduce the static build with registry access disabled.
  const offline = process.argv.includes('--offline')
  run(['ci', '--ignore-scripts', '--no-audit', '--no-fund', ...(offline ? ['--offline'] : [])])
  run(['run', 'release:pack'])
  run(['test'])
  const compare = async (folder: string) => {
    const hashes: Record<string, string> = {}
    for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const path = join(entry.parentPath, entry.name)
      hashes[path.slice(folder.length + 1)] = createHash('sha256')
        .update(await readFile(path))
        .digest('hex')
    }
    return hashes
  }
  const assets = await compare('dist')
  assert.deepEqual(await compare(join(dir, 'dist')), assets)
  assert.deepEqual(await compare(join(dir, 'bin')), await compare('bin'))
  const folder = 'artifacts/release-' + manifest.version
  const packages = JSON.parse(await readFile(join(folder, 'packages.json'), 'utf8'))
  assert.deepEqual(JSON.parse(await readFile(join(dir, folder, 'packages.json'), 'utf8')), packages)
  assert.deepEqual(await compare(join(dir, folder)), await compare(folder))
  // Match the optional Pages metadata step without a deployment or network.
  const testRevision = '0'.repeat(40)
  execFileSync(process.execPath, ['scripts/pages.mjs'], {
    cwd: dir,
    windowsHide: true,
    env: { ...process.env, GITHUB_SHA: testRevision, SITE_URL: 'https://example.invalid/teams/voxworks/' },
  })
  const html = await readFile(join(dir, 'dist/index.html'), 'utf8')
  assert(html.includes('name="voxworks-revision" content="' + testRevision + '"'))
  assert(html.includes('https://example.invalid/teams/voxworks/studio.png'))
  assert.deepEqual(
    await readFile(join(dir, 'dist/studio.png')),
    await readFile('docs/screenshots/studio.png'),
  )
  await mkdir('artifacts', { recursive: true })
  await writeFile(
    'artifacts/rebuild.json',
    JSON.stringify(
      {
        cleanCI: true,
        offline,
        ignoreScripts: true,
        matchedStaticFiles: Object.keys(assets).length,
        matchedCLI: true,
        reproducedPackages: packages.length,
        subpathMetadata: true,
      },
      null,
      2,
    ),
  )
  console.log('Reproducible CLI and static build.', Object.keys(assets).length, 'static files.')
} finally {
  await tmp.cleanup()
}
