// Parallel work sharing adapted from tinyasr's Apache-2.0 browser demo.
import { single, type Runtime, type Abi } from '../../shared/asr.ts'
import type { Setup } from './helper.ts'

export async function runtime(wasm: ArrayBuffer, mt?: ArrayBuffer): Promise<Runtime> {
  const threads = Math.min(navigator.hardwareConcurrency || 1, 4)
  if (mt && threads > 1 && self.crossOriginIsolated && typeof SharedArrayBuffer === 'function') {
    const helpers: Worker[] = []
    try {
      const memory = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true })
      const c = new Int32Array(new SharedArrayBuffer(64))
      const module = new WebAssembly.Module(mt)
      function parallel_for(count: number, task: number, ctx: number) {
        c[1] = count
        c[4] = task
        c[5] = ctx
        Atomics.store(c, 2, 0)
        Atomics.store(c, 3, 0)
        Atomics.add(c, 0, 1)
        Atomics.notify(c, 0)
        for (let i; (i = Atomics.add(c, 2, 1)) < count;) x.tinyasr_web_task(task, ctx, i)
        const deadline = performance.now() + 10000
        for (let done; (done = Atomics.load(c, 3)) < helpers.length;) {
          if (performance.now() > deadline) throw new Error('Worker timeout')
          Atomics.wait(c, 3, done, 100)
        }
      }
      const exports: WebAssembly.Exports = new WebAssembly.Instance(module, {
        env: {
          memory,
          now: () => performance.now() / 1000,
          parallel_for,
        },
      }).exports
      const x = exports as Abi
      await Promise.all(
        Array.from(
          { length: threads - 1 },
          () =>
            new Promise<void>((resolve, reject) => {
              const worker = new Worker(new URL('./helper.ts', import.meta.url), { type: 'module' })
              helpers.push(worker)
              const timeout = setTimeout(() => reject(new Error('Thread startup timeout')), 5000)
              worker.onerror = (e) => {
                e.preventDefault()
                clearTimeout(timeout)
                reject(e)
              }
              worker.onmessage = () => {
                clearTimeout(timeout)
                resolve()
              }
              const stackSize = 1 << 20
              const setup: Setup = {
                module,
                memory,
                control: c,
                stack: x.tinyasr_alloc(stackSize) + stackSize,
                tls: x.tinyasr_alloc((exports.__tls_size as WebAssembly.Global).value),
              }
              worker.postMessage(setup)
            }),
        ),
      )
      return { x, memory, threads }
    } catch {
      for (const helper of helpers) helper.terminate()
    }
  }
  return single(wasm)
}
