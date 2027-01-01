import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { Acceleration, choose } from '../src/speech/acceleration.ts'
import type { GpuRequest, GpuResponse } from '../src/speech/gpu-worker.ts'

import type { BackendStatus, FallbackReason } from '../shared/speakers/types.ts'

const fast = { passes: 20, dispatches: 108, submits: 2, cpuMs: 800, gpuMs: 320, parity: 0.99999 }
test('Auto uses measured total benefit, observed passes, parity and live backlog', () => {
  assert.equal(choose('auto', fast, false), undefined)
  assert.equal(choose('auto', { ...fast, gpuMs: 720 }, false), undefined)
  assert.equal(choose('auto', { ...fast, gpuMs: 721 }, false), 'slower')
  assert.equal(choose('gpu', { ...fast, gpuMs: 721 }, false), undefined)
  assert.equal(choose('gpu', { ...fast, gpuMs: 800 }, false), undefined)
  assert.equal(choose('gpu', { ...fast, gpuMs: 801 }, false), 'slower')
  for (const m of ['auto', 'gpu'] as const) {
    assert.equal(choose(m, { ...fast, gpuMs: 2000 }, false), 'slower')
    assert.equal(choose(m, { ...fast, gpuMs: NaN }, false), 'slower')
    assert.equal(choose(m, { ...fast, parity: 0.994 }, false), 'precision')
    assert.equal(choose(m, { ...fast, passes: 0 }, false), 'unverified')
    assert.equal(choose(m, { ...fast, dispatches: 0 }, false), 'unverified')
    assert.equal(choose(m, { ...fast, submits: 0 }, false), 'unverified')
    assert.equal(choose(m, { ...fast, cpuMs: NaN }, false), 'slower')
    assert.equal(choose(m, fast, true), 'busy')
  }
})

const vector = () => Float32Array.from({ length: 256 }, (_, i) => Number(!i))
const models = { segment: async () => new Float32Array(7), embed: async () => vector() }
function probe(
  mode: 'cpu' | 'gpu' | 'auto',
  failure?: FallbackReason | 'bad-vector',
  boot?: FallbackReason,
  busy = () => false,
) {
  let boots = 0,
    ended = 0,
    runs = 0
  const statuses: BackendStatus[] = []
  const a = new Acceleration(mode, (s) => statuses.push(s), busy)
  function reply(data: GpuResponse) {
    queueMicrotask(() => worker.onmessage?.call(worker as Worker, new MessageEvent('message', { data })))
  }
  const worker: Pick<Worker, 'onmessage' | 'onerror' | 'postMessage' | 'terminate'> = {
    onmessage: null,
    onerror: null,
    terminate: () => {
      ended++
    },
    postMessage(data: GpuRequest) {
      if (data.type === 'boot')
        return reply(boot ? { error: boot } : { ready: true, adapter: 'test · fixture' })
      if (!data.probe) {
        runs++
        if (runs === 2 && failure) {
          if (failure === 'timeout') return
          if (failure === 'unverified')
            return reply({ vector: vector(), passes: 18, dispatches: 0, submits: 2 })
          if (failure === 'bad-vector')
            return reply({ vector: Float32Array.of(1, NaN), passes: 1, dispatches: 1, submits: 1 })
          return reply({ error: failure })
        }
      }
      reply({ vector: vector(), passes: 18, dispatches: 108, submits: 2 })
    },
  }
  const start = () =>
    a.startProbe('', new Uint8Array(), () => {
      boots++
      return worker
    })
  start()
  return { a, statuses, start, counts: () => ({ boots, ended, runs }) }
}

test('Live calibration yields to ASR without charging idle time or keeping an idle device indefinitely', async (t) => {
  let now = 0,
    busy = true
  t.mock.method(performance, 'now', () => ++now)
  const { a, counts } = probe('auto', undefined, undefined, () => busy)
  const slow = {
    ...models,
    embed: async () => {
      now += 400
      return vector()
    },
  }
  await setImmediate()
  await a.calibrate(slow, true)
  now += 12500
  assert.equal(a.backend.active, 'checking')
  busy = false
  for (let i = 0; i < 4; i++) await a.calibrate(slow, true)
  assert.equal(a.backend.active, 'gpu')
  a.close()
  assert.deepEqual(counts(), { boots: 1, ended: 1, runs: 0 })
  const blocked = probe('auto', undefined, undefined, () => true)
  await setImmediate()
  now += 24001
  await blocked.a.calibrate(models, true)
  assert.equal(blocked.a.backend.reason, 'busy')
  assert.equal(blocked.counts().ended, 1)
  const expensive = probe('auto')
  await setImmediate()
  await expensive.a.calibrate(
    {
      ...models,
      embed: async () => {
        now += 12001
        return vector()
      },
    },
    true,
  )
  assert.equal(expensive.a.backend.reason, 'busy')
})

test('CPU only never initializes the GPU worker', async () => {
  const { a, counts } = probe('cpu')
  await a.calibrate(models)
  await a.embed(new Float32Array(), async () => vector())
  a.finish()
  assert.deepEqual(counts(), { boots: 0, ended: 0, runs: 0 })
  assert.equal(a.cpuCalls, 1)
  assert.equal(a.backend.adapter, undefined)
  assert.equal(a.backend.active, 'cpu')
})
test('Short recordings finish on CPU even if calibration has not completed', async () => {
  const { a, counts } = probe('auto')
  a.finish()
  await setImmediate()
  assert.equal(a.backend.active, 'cpu')
  assert.equal(counts().ended, 1)
})
for (const reason of ['blocked', 'memory', 'unsupported'] as const)
  test('Initialization failure falls back once on ' + reason, async () => {
    const { a, counts, start } = probe('gpu', undefined, reason)
    await setImmediate()
    await a.calibrate(models)
    start()
    const v = await a.embed(new Float32Array(), async () => vector())
    assert.deepEqual(v, vector())
    assert.deepEqual(counts(), { boots: 1, ended: 1, runs: 0 })
    assert.equal(a.backend.active, 'cpu')
    assert.equal(a.backend.reason, reason)
  })
for (const reason of ['timeout', 'lost', 'memory', 'failed', 'bad-vector', 'unverified'] as const)
  test('Mid-call ' + reason + ' replays only the in-flight embedding then stays on CPU', async (t) => {
    // Force a deterministic successful calibration before the injected loss.
    // Both fake providers otherwise complete at near-identical microtask speed.
    let now = 0
    t.mock.method(performance, 'now', () => ++now)
    const { a, counts, start, statuses } = probe('gpu', reason)
    await setImmediate()
    await a.calibrate({
      ...models,
      embed: async () => {
        now += 400
        return vector()
      },
    })
    assert.equal(a.backend.active, 'gpu')
    assert.equal(a.backend.adapter, 'test · fixture')
    const seen: number[] = []
    for (let i = 1; i <= 5; i++) {
      const data = new Float32Array(80).fill(i)
      const result = await a.embed(data, async () => {
        seen.push(data[0])
        return vector()
      })
      assert.deepEqual(result, vector())
      if (i === 2) start()
    }
    a.finish()
    assert.equal(a.backend.active, 'cpu')
    assert.equal(a.backend.reason, reason === 'bad-vector' ? 'failed' : reason)
    assert.equal(a.replays, 1)
    assert.deepEqual(seen, [2, 3, 4, 5])
    assert.equal(a.cpuCalls + a.gpuCalls, 5)
    assert.equal(a.gpuDispatches, 108)
    assert.deepEqual(counts(), { boots: 1, ended: 1, runs: 2 })
    assert.equal(statuses.filter((e) => e.active === 'gpu').length, 1)
    assert(a.backend.recoveryMs !== undefined)
  })
