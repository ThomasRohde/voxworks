// Maintainer-only recovery of immutable public exports. Never runs as a lifecycle hook.
// Authorisation, versions, licensing and applicable notices must be reviewed before changing pins.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import lock from '../shared/speaker-assets.json' with { type: 'json' }

const stage = await mkdtemp(join(tmpdir(), 'vox-restore-'))
const hash = (data) => createHash('sha256').update(data).digest('hex')
let archive
try {
  for (const [file, pin] of Object.entries(lock.files)) {
    const target = join('packages', pin.package, file)
    const current = await readFile(target).catch((err) => {
      if (err.code !== 'ENOENT') throw err
    })
    if (current) {
      if (hash(current) !== pin.sha256) throw Error('Inspect changed file first: ' + target)
      continue
    }
    let bytes
    if (pin.package === 'voxworks-ort') {
      if (!archive) {
        const [pack] = JSON.parse(
          execFileSync(
            process.execPath,
            [
              process.env.npm_execpath,
              'pack',
              'onnxruntime-web@' + lock.ort,
              '--ignore-scripts',
              '--json',
              '--pack-destination',
              stage,
            ],
            { encoding: 'utf8' },
          ),
        )
        archive = join(stage, pack.filename)
        const sri =
          'sha512-' +
          createHash('sha512')
            .update(await readFile(archive))
            .digest('base64')
        if (sri !== lock.ortIntegrity) throw Error('ONNX Runtime Web integrity failure')
      }
      bytes = execFileSync('tar', ['-xOf', archive, 'package/dist/' + file], { maxBuffer: pin.size + 65536 })
    } else {
      const url =
        'https://huggingface.co/briox/diarization-js-community-1/resolve/' + lock.mirror + '/' + file
      const response = await fetch(url, { signal: AbortSignal.timeout(180000) })
      if (!response.ok) throw Error('Could not restore ' + file)
      bytes = Buffer.from(await response.arrayBuffer())
    }
    if (bytes.length !== pin.size || hash(bytes) !== pin.sha256) throw Error('Integrity failure ' + file)
    await writeFile(target, bytes, { flag: 'wx' })
    console.log('Restored', target)
  }
} finally {
  await rm(stage, { recursive: true, force: true })
}
