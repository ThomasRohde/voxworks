import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { packageBytes } from '../shared/packages.ts'
import manifest from '../package.json' with { type: 'json' }
import { files, packAsset, packs, packLanguages, resolveLanguage, revision } from '../shared/languages.ts'
import { home, initialize, readHome } from './home.ts'
import { createHost, fingerprint } from './server.ts'
import { install, remove, selected, listModels } from './models.ts'
import { showApp } from './platform.ts'
import { transcribe } from './transcribe.ts'
import { provider } from './provider.ts'
import { loadExtensions, registerInstalled } from './extensions.ts'

const { version } = manifest
const help = `Voxworks Studio ${version}
  voxworks [--port 47381] [--lang da-DK] [--offline] [--no-open]
  voxworks doctor
  voxworks models list
  voxworks models install <language|pack|all>
  voxworks models remove <language|pack|all>
  voxworks models register voxworks-model-NAME@VERSION
  voxworks transcribe FILE.wav [--lang auto|da|sv|nb|nn|lt|fi|en-GB|en-US]
  voxworks --help | --version

Ctrl+C stops the loopback server. Closing the window leaves it available.
All six languages come from pinned npm dependencies. No runtime model downloads.
Use --lang auto to opt into automatic language detection (Beta).
For manual Danish and English in Dictate, choose Language Pair and press F8.
models remove disables a pack for this home. models install re-enables it.
--offline disallows Copilot. It cannot change npm's own network use.
VOXWORKS_HOME overrides ~/.voxworks.`

async function main() {
  const { positionals: args, values: v } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      'no-open': { type: 'boolean' },
      offline: { type: 'boolean' },
      port: { type: 'string' },
      lang: { type: 'string' },
    },
  })
  if (v.help) {
    console.log(help)
    return
  }
  if (v.version) {
    console.log(version)
    return
  }
  const dir = home(),
    dist = fileURLToPath(new URL('../dist/', import.meta.url))
  await initialize(dir)
  await loadExtensions(dir)
  const lang = v.lang === 'auto' ? 'auto' : v.lang ? resolveLanguage(v.lang) : undefined
  if (v.lang && !lang) throw new Error('Unsupported language. See --help')
  const port = Number(v.port ?? 47381)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid port. Use 1024–65535.')
  const offline = !!v.offline
  if (args[0] === 'models' && args[1] === 'register' && args.length === 3) {
    console.log(
      'Registered',
      ...(await registerInstalled(dir, args[2])),
      '• Restart Voxworks to use the new languages',
    )
    return
  }
  if (args[0] === 'doctor' || (args[0] === 'models' && args[1] === 'list')) {
    if (args[0] === 'doctor') {
      const { warnings, state } = await readHome(dir)
      console.log('Voxworks', version, '• Node', process.version, '•', process.platform, process.arch)
      console.log('Home', dir, '•', offline || state.settings.offline ? 'offline' : 'local recognition')
      if (warnings.length) console.warn('Recovered files. See backups:', warnings.join(', '))
      for (const asset of Object.values(files).filter((a) => a.file.startsWith('engine/'))) {
        await packageBytes(asset)
      }
      console.log('Runtime verified • tinyasr', revision)
    }
    const status = await listModels(dir)
    for (const p of packs)
      console.log(
        p,
        packLanguages(p).join(', '),
        packAsset(p).package + '@' + packAsset(p).version,
        packAsset(p).size,
        'bytes',
        status[p] ?? 'disabled',
      )
    if (args[0] === 'doctor' && Object.values(status).includes('corrupt'))
      throw new Error(
        'Missing or damaged npm assets. Reinstall the affected pinned packages from the approved registry or verified tarballs.',
      )
    return
  }
  if (args[0] === 'models' && ['install', 'remove'].includes(args[1]) && args.length === 3) {
    for (const pack of selected(args[2])) {
      if (args[1] === 'install') {
        console.log('Enabling', pack)
        await install(dir, pack)
        console.log('Verified', pack, revision.slice(0, 12))
      } else {
        await remove(dir, pack)
        console.log('Disabled', pack)
      }
    }
    return
  }
  if (args[0] === 'transcribe' && args.length === 2) return transcribe(dir, args[1], lang)
  if (args.length) throw new Error(help)
  const base = 'http://127.0.0.1:' + port + '/'
  const url = base + (lang ? '?lang=' + encodeURIComponent(lang) : '')
  const server = createHost({ dir, dist, port, offline, external: provider })
  server.listen(port, '127.0.0.1')
  try {
    await once(server, 'listening')
    console.log('Voxworks Studio', version, offline ? '• Offline' : '', '\n' + url + '\nCtrl+C to stop')
    function shutdown() {
      server.close()
      server.closeAllConnections()
    }
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
    if (process.env.VOXWORKS_EXIT_ON_STDIN_END === '1') process.stdin.resume().once('end', shutdown)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e
    const instance = await fetch(base + 'api/instance', {
      headers: { 'X-Voxworks': '1' },
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
    })
      .then((r) => r.json())
      .catch(() => null)
    if (instance?.name !== 'voxworks' || instance.home !== fingerprint(dir) || instance.offline !== offline)
      throw new Error(
        'Port ' +
          port +
          ' is occupied or belongs to a different home or mode. Stop it or use --port with a different browser origin.',
      )
    console.log('Reusing Voxworks Studio', url)
  }
  if (!v['no-open']) await showApp(url).catch(() => console.warn('Open in a browser:', url))
}
main().catch((error) => {
  console.error('Voxworks:', error.message)
  process.exitCode = 1
})
