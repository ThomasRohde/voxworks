// Maintainer-only comparison. Use the reviewed published archive and public reference files
// under artifacts/diarization. Do not copy this comparison pipeline or its PLDA into the app.
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { strict as assert } from 'node:assert'
import { packageBytes, packageFile } from '../../shared/packages.ts'
import lock from '../../shared/speaker-assets.json' with { type: 'json' }
const data = resolve('artifacts/diarization')
const read = (file) => readFile(resolve(data, file))
const checked = async (file, digest) => {
  const b = await read(file)
  assert.equal(createHash('sha256').update(b).digest('hex'), digest)
  return Uint8Array.from(b)
}
const url = (file) => pathToFileURL(resolve(data, file))
const archive = await read('diarization-js-0.1.0.tgz')
assert.equal(
  createHash('sha512').update(archive).digest('base64'),
  'BjCJSMNQJ/UIc6WpdhyCT8PT2FYK2GmJzhC8R/kEXZt8xwwYfK+Rm6X7/L07Nj1A/fu/U0EX1QquqQULAxIWbQ==',
)
execFileSync('tar', ['-xf', 'diarization-js-0.1.0.tgz'], { cwd: data })
const { DiarizationPipeline } = await import(url('package/dist/pipeline.js'))
const moduleUrl = async (key) => {
  await packageBytes(lock.files[key])
  return pathToFileURL(packageFile(lock.files[key]))
}
const ort = await import(await moduleUrl('ort.wasm.min.mjs'))
ort.env.wasm.numThreads = 1
ort.env.wasm.wasmPaths = {
  mjs: await moduleUrl('ort-wasm-simd-threaded.mjs'),
  wasm: await moduleUrl('ort-wasm-simd-threaded.wasm'),
}
const pipeline = await DiarizationPipeline.create({
  ort,
  segmentationModel: Uint8Array.from(await packageBytes(lock.files['segmentation-3.0.onnx'])),
  embeddingModel: Uint8Array.from(await packageBytes(lock.files['embedding-resnet34.onnx'])),
  pldaParamsJson: JSON.parse(
    new TextDecoder().decode(
      await checked(
        'plda-params-vbx.json',
        '528e539c912eb559e86616905b06c6d016d04dd72af7200917503d087699fa75',
      ),
    ),
  ),
  executionProviders: ['wasm'],
  segmentationBatchSize: 1,
  embeddingBatchSize: 1,
})
const dest = resolve('.scratch/speakers/baseline')
await mkdir(dest, { recursive: true })
for (const name of process.argv.slice(2)) {
  const src = resolve('.scratch/speakers', name)
  const meta = JSON.parse(await readFile(src + '.json', 'utf8'))
  const buf = await checked(src + '.pcm', meta.sha256)
  const pcm = Float32Array.from(new Int16Array(buf.buffer), (x) => x / 32768)
  console.log('Start reference', meta.id, meta.seconds)
  const cpu = process.cpuUsage()
  const { result, metrics } = await pipeline.run(pcm, 16000)
  const { user, system } = process.cpuUsage(cpu)
  const out = {
    id: meta.id,
    metrics,
    realTimeFactor: metrics.totalProcessingMs / 1000 / meta.seconds,
    cpuMs: (user + system) / 1000,
    peakMiB: process.resourceUsage().maxRSS / 1024,
    ...result,
  }
  console.log(meta.id, metrics, result.numSpeakers, out.realTimeFactor, out.peakMiB)
  await writeFile(resolve(dest, meta.id + '.json'), JSON.stringify(out, null, 2))
}
