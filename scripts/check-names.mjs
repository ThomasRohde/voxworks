// Maintainer-only registry metadata checks. Absence of a published entry does not reserve a name.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, writeFile } from 'node:fs/promises'
import manifest from '../package.json' with { type: 'json' }
const names = [
  manifest.name,
  ...Object.keys(manifest.dependencies),
  ...Object.keys(manifest.dependencies).map((n) => n.replace('voxworks-', '@voxworks/')),
  '@voxworks/copilot',
]
const registry = new URL(
  (
    await promisify(execFile)(process.execPath, [process.env.npm_execpath, 'config', 'get', 'registry'], {
      windowsHide: true,
    })
  ).stdout.trim(),
)
const checks = []
for (const name of names) {
  let result
  try {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [process.env.npm_execpath, 'view', name, 'version', '--json', '--prefer-online', '--fetch-retries=0'],
      { windowsHide: true },
    )
    result = 'Published ' + JSON.parse(stdout)
  } catch (e) {
    result = /E404/.test(e.stderr) ? 'E404' : 'Unknown'
  }
  checks.push({ name, result })
  console.log(name, result)
}
await mkdir('artifacts', { recursive: true })
await writeFile(
  'artifacts/names-' + manifest.version + '.json',
  JSON.stringify({ checked: new Date().toISOString(), registry: registry.hostname, checks }, null, 2),
)
if (checks.some((item) => item.result === 'Unknown')) process.exitCode = 1
