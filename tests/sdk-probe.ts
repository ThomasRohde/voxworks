import { invoke } from '../cli/provider.ts'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
if (!process.env.VOXWORKS_COPILOT_DIR)
  throw new Error('Specify an isolated SDK installation via VOXWORKS_COPILOT_DIR')
const check = (await invoke(new AbortController().signal, undefined, true)) as {
  authenticated: boolean
  version: string
  protocol: number
}
console.log('Native SDK handshake with login disabled', check)
assert.equal(check.authenticated, false)
assert(check.version)
await writeFile('artifacts/sdk-probe.json', JSON.stringify(check, null, 2))
