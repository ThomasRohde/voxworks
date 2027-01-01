import lock from '../../shared/speaker-assets.json' with { type: 'json' }
import { packageBytes, packageFile } from '../../shared/packages.ts'
import { SpeakerModels, type Ort } from '../../shared/speakers/inference.ts'
import { pathToFileURL } from 'node:url'
export async function models() {
  const keys = lock.files
  const path = (key: keyof typeof keys) => pathToFileURL(packageFile(keys[key])).href
  const data = async (key: keyof typeof keys) => Uint8Array.from(await packageBytes(keys[key]))
  await data('ort.wasm.min.mjs')
  await data('ort-wasm-simd-threaded.mjs')
  const ort: Ort = await import(path('ort.wasm.min.mjs'))
  return SpeakerModels.create(
    ort,
    { mjs: path('ort-wasm-simd-threaded.mjs'), wasm: path('ort-wasm-simd-threaded.wasm') },
    await data('ort-wasm-simd-threaded.wasm'),
    await data('segmentation-3.0.onnx'),
    await data('embedding-resnet34.onnx'),
  )
}
