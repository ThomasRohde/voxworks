// Parallel work sharing adapted from tinyasr's Apache-2.0 browser demo.
import type { Abi } from '../../shared/asr.ts'
export type Setup = {
  module: WebAssembly.Module
  memory: WebAssembly.Memory
  control: Int32Array
  stack: number
  tls: number
}
self.onmessage = ({ data }: MessageEvent<Setup>) => {
  const { module, memory, control: c, stack, tls } = data
  const exports = new WebAssembly.Instance(module, {
    env: {
      memory,
      now: () => performance.now() / 1000,
      parallel_for() {
        throw new Error('Nested task')
      },
    },
  }).exports
  ;(exports.__stack_pointer as WebAssembly.Global).value = stack
  const x = exports as Abi
  x.__wasm_init_tls(tls)
  postMessage('ready')
  let seen = 0
  for (;;) {
    while (Atomics.load(c, 0) === seen) Atomics.wait(c, 0, seen)
    seen = Atomics.load(c, 0)
    const count = c[1],
      task = c[4],
      ctx = c[5]
    for (let i; (i = Atomics.add(c, 2, 1)) < count;) x.tinyasr_web_task(task, ctx, i)
    Atomics.add(c, 3, 1)
    Atomics.notify(c, 3)
  }
}
