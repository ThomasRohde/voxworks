import { verify } from '../../shared/languages.ts'
import lock from '../../shared/speaker-assets.json'
import type { Ort } from '../../shared/speakers/inference.ts'
type Key = keyof typeof lock.files
export function assets(base: string) {
  const root = new URL(base)
  if (root.origin !== self.location.origin) throw Error('Invalid speaker asset origin')
  const url = (key: Key) => new URL(lock.files[key].file, root).href
  const get = async (key: Key) => {
    const response = await fetch(url(key), {
      mode: 'same-origin',
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    })
    if (!response.ok) throw Error('offlineMissing')
    return new Uint8Array(await verify(lock.files[key], await response.arrayBuffer()))
  }
  async function runtime(gpu: boolean) {
    const js = gpu ? 'ort.webgpu.min.mjs' : 'ort.wasm.min.mjs'
    const mjs = gpu ? 'ort-wasm-simd-threaded.asyncify.mjs' : 'ort-wasm-simd-threaded.mjs'
    const wasm = gpu ? 'ort-wasm-simd-threaded.asyncify.wasm' : 'ort-wasm-simd-threaded.wasm'
    const [bytes] = await Promise.all([get(wasm), get(js), get(mjs)])
    const ort: Ort = await import(/* @vite-ignore */ url(js))
    const modules = { mjs: url(mjs), wasm: url(wasm) }
    return { ort, bytes, modules }
  }
  return { get, runtime }
}
