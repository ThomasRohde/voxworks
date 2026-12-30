import { fork } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { dirname, basename, resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { tasks, type Proposal } from '../shared/intelligence.ts'
import { locale } from '../shared/schema.ts'
import { sdkVersion } from './isolation.ts'
import { home } from './home.ts'
import type { External } from './server.ts'

const value = z.string().min(1).max(200)
const input = z.strictObject({
  text: z.string().min(1).max(32000),
  action: z.enum(Object.keys(tasks) as (keyof typeof tasks)[]),
  target: locale,
  model: value,
  account: value,
  auth: value,
  host: value,
  provider: value,
  confirmed: z.literal(true),
})

export function environment(cwd: string, probe: boolean) {
  const env: NodeJS.ProcessEnv = {
    COPILOT_TELEMETRY_DISABLED: 'true',
    COPILOT_GITHUB_TELEMETRY_DISABLED: 'true',
    COPILOT_OTEL_ENABLED: 'false',
    COPILOT_HOME: cwd,
    TEMP: cwd,
    TMP: cwd,
    TMPDIR: cwd,
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (
      /^(SystemRoot|WINDIR|COMSPEC|PATHEXT|ProgramFiles.*|LANG)$/i.test(key) ||
      (!probe &&
        /^(PATH|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|HTTPS_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS)$/i.test(key))
    )
      env[key] = value
  }
  if (probe)
    Object.assign(env, {
      HOME: cwd,
      USERPROFILE: cwd,
      APPDATA: cwd,
      LOCALAPPDATA: cwd,
      PATH: dirname(process.execPath),
    })
  return env
}
export async function invoke(signal: AbortSignal, proposal?: Proposal, probe = false) {
  const dir = process.env.VOXWORKS_COPILOT_DIR || join(home(), 'providers', 'copilot')
  const root = resolve(dir, 'node_modules', '@microsoft', 'copilot-sdk')
  const manifest = await readFile(join(root, 'package.json'), 'utf8')
    .then((json) => JSON.parse(json))
    .catch(() => null)
  if (manifest?.name !== '@microsoft/copilot-sdk' || manifest.version !== sdkVersion)
    throw new Error('copilotUnavailable')
  const parent = resolve(tmpdir())
  const cwd = await mkdtemp(join(parent, 'vox-copilot-'))
  const program = fileURLToPath(new URL('../bin/provider-host.mjs', import.meta.url))
  try {
    return await new Promise((ok, fail) => {
      signal.throwIfAborted()
      const child = fork(program, [], {
        cwd,
        env: environment(cwd, probe),
        silent: true,
        execArgv: [],
        windowsHide: true,
      })
      child.stdout?.resume()
      child.stderr?.resume()
      let answer: { result?: unknown; error?: string } | undefined
      const timeout = setTimeout(() => child.kill(), 105000)
      const cancel = () => {
        child.kill()
      }
      signal.addEventListener('abort', cancel, { once: true })
      child.on('message', (message) => {
        answer = message as typeof answer
      })
      child.on('error', () => fail(new Error('copilotFailed')))
      child.on('exit', () => {
        signal.removeEventListener('abort', cancel)
        clearTimeout(timeout)
        if (!answer?.result || signal.aborted) fail(new Error(answer?.error || 'copilotFailed'))
        else ok(answer.result)
      })
      child.send({ root, cwd, proposal, probe })
    })
  } finally {
    if (dirname(cwd) === parent && basename(cwd).startsWith('vox-copilot-'))
      await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  }
}
export const provider: External = async (route, body, signal) => {
  if (route === '/api/copilot/status') {
    z.strictObject({ confirmed: z.literal(true) }).parse(body)
    return invoke(signal)
  }
  return invoke(signal, input.parse(body))
}
