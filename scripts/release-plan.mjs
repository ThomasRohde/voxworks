// Print a validated, ordered release inventory. This script makes no network requests.
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'
import { deepEqual, ok, equal } from 'node:assert/strict'
import app from '../package.json' with { type: 'json' }
const dir = 'artifacts/release-' + app.version
const packages = JSON.parse(await readFile(join(dir, 'packages.json'), 'utf8'))
const order = [...Object.keys(app.dependencies), app.name]
equal(packages.length, order.length)
for (const name of order) {
  const p = packages.find((p) => p.name === name)
  ok(p, 'Missing ' + name)
  const application = name === app.name
  equal(p.version, application ? app.version : app.dependencies[name])
  deepEqual(p.dependencies, application ? app.dependencies : {})
  equal(p.file, basename(p.file))
  equal(p.file, name + '-' + p.version + '.tgz')
  const data = await readFile(join(dir, p.file))
  equal(data.length, p.bytes)
  equal('sha512-' + createHash('sha512').update(data).digest('base64'), p.integrity)
  console.log(order.indexOf(name) + 1, p.file, p.bytes, 'bytes', p.integrity)
}
console.log('Verified. Release the app only after all pinned dependencies resolve with matching integrity.')
console.log('No registry or publication operations performed.')
