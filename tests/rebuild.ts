import { execFileSync } from 'node:child_process'
import { cp, mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { scratch } from './harness.ts'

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
    'docs/FORMATS.md',
    'packages',
    'tsconfig.json',
    'package-lock.json',
    'package.json',
    'index.html',
    'vite.config.ts',
  ])
    await cp(path, join(dir, path), { recursive: true })
  const run = (args: string[]) =>
    execFileSync(process.execPath, [process.env.npm_execpath!, ...args], {
      cwd: dir,
      stdio: 'inherit',
      env: { ...process.env, VOXWORKS_HOME: join(tmp.dir, 'home') },
      windowsHide: true,
    })
  run(['ci', '--ignore-scripts', '--no-audit', '--no-fund'])
  run(['run', 'build'])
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
  await mkdir('artifacts', { recursive: true })
  await writeFile(
    'artifacts/rebuild.json',
    JSON.stringify(
      {
        cleanCI: true,
        ignoreScripts: true,
        matchedStaticFiles: Object.keys(assets).length,
        matchedCLI: true,
      },
      null,
      2,
    ),
  )
  console.log('Reproducible CLI and static build.', Object.keys(assets).length, 'static files.')
} finally {
  await tmp.cleanup()
}
