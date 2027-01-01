// Run from the prepared release folder. No maintenance tools, user profile
// exports, credentials, lifecycle scripts or network connection required.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { parseArgs } from 'node:util'
import { ok, deepEqual, equal } from 'node:assert/strict'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const { values } = parseArgs({
  options: { port: { type: 'string', default: '47383' }, 'no-open': { type: 'boolean' } },
})
ok(/^\d{4,5}$/.test(values.port) && +values.port >= 1024 && +values.port <= 65535, 'Invalid local port')
const node = dirname(process.execPath)
const npm = [
  process.env.npm_execpath,
  join(node, 'node_modules/npm/bin/npm-cli.js'),
  join(node, '../lib/node_modules/npm/bin/npm-cli.js'),
  join(node, '../share/nodejs/npm/bin/npm-cli.js'),
].find((path) => path && basename(path) === 'npm-cli.js' && existsSync(path))
if (!npm)
  throw new Error(
    'Use Node.js 22.18+ with npm. From the Voxworks source folder you can also use npm run demo.',
  )
const npx = join(dirname(npm), 'npx-cli.js')
ok(existsSync(npx), 'npx is required')

const packages = JSON.parse(await readFile(join(root, 'packages.json'), 'utf8'))
const names = [
  'voxworks',
  'voxworks-embedding',
  'voxworks-engine',
  'voxworks-language-id',
  'voxworks-model-baltic',
  'voxworks-model-english',
  'voxworks-model-nordic',
  'voxworks-model-uralic',
  'voxworks-ort',
  'voxworks-segmentation',
]
deepEqual(packages.map((p) => p.name).sort(), names)
const pins = Object.fromEntries(packages.filter((p) => p.name !== 'voxworks').map((p) => [p.name, p.version]))
const archives = []
for (const item of packages) {
  ok(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(item.version))
  equal(item.file, item.name + '-' + item.version + '.tgz')
  deepEqual(item.dependencies, item.name === 'voxworks' ? pins : {})
  const path = join(root, item.file)
  const data = await readFile(path)
  equal(data.length, item.bytes, 'Unexpected size of ' + item.file)
  equal(
    'sha512-' + createHash('sha512').update(data).digest('base64'),
    item.integrity,
    'Check failed for ' + item.file,
  )
  archives.push(path)
}
console.log('Verified all', names.length, 'local npm packages. Installing offline with scripts disabled.')
const parent = resolve(tmpdir())
const working = await mkdtemp(join(parent, 'voxworks-rehearsal-'))
const home = join(resolve(process.env.VOXWORKS_HOME || join(homedir(), '.voxworks','candidates','0.3.0')), 'rehearsal')
const env = { ...process.env, VOXWORKS_HOME: home, npm_config_ignore_scripts: 'true' }
async function run(command, args) {
  const child = spawn(process.execPath, [command, ...args], {
    env,
    cwd: working,
    stdio: 'inherit',
    windowsHide: true,
  })
  const [code, signal] = await once(child, 'exit')
  if (code && code !== 130 && code !== 3221225786)
    throw new Error('npm command failed with exit code ' + code)
  return code === 0 && !signal
}
// Let npm and the child host receive console interruption. Wait for them
// before reclaiming only the temporary installation created above.
const interrupted = () => {}
process.on('SIGINT', interrupted)
try {
  await writeFile(join(working, 'package.json'), '{"name":"voxworks-rehearsal","private":true}')
  if (
    await run(npm, [
      'install',
      '--prefix',
      working,
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--no-save',
      ...archives,
    ])
  ) {
    for (const pkg of packages) {
      const meta = JSON.parse(await readFile(join(working, 'node_modules', pkg.name, 'package.json'), 'utf8'))
      equal(meta.name, pkg.name)
      equal(meta.version, pkg.version)
    }
    console.log('Rehearsal home:', home)
    console.log('Try Dictate → Meeting setup → Soundcheck → Play sample.')
    await run(npx, [
      '--offline',
      'voxworks',
      '--offline',
      '--port',
      values.port,
      ...(values['no-open'] ? ['--no-open'] : []),
    ])
  }
} finally {
  process.off('SIGINT', interrupted)
  if (dirname(resolve(working)) === parent && basename(working).startsWith('voxworks-rehearsal-'))
    await rm(working, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 })
}
