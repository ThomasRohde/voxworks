import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SpeakerClient } from '../src/speech/speaker-client.ts'
import type { Request, Response } from '../src/speech/speaker-worker.ts'
import type { SpeakerSource, SpeakerStats, SpeakerUpdate } from '../shared/speakers/types.ts'
import { rate } from '../shared/audio.ts'

// A worker with manual acknowledgement. Neither a real worker nor audio
// hardware is needed to exercise a blocked recognizer or a cancelled import.
async function withClient(source: SpeakerSource, run: (c: ReturnType<typeof harness>) => Promise<void>) {
  const save = ['Worker', 'document'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const)
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { baseURI: 'http://127.0.0.1:8080/' },
  })
  const c = harness(source)
  try {
    await run(c)
  } finally {
    c.client.close()
    for (const [key, descriptor] of save) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
}

function harness(source: SpeakerSource) {
  const sent: Request[] = [],
    patches: SpeakerUpdate[] = [],
    status: SpeakerStats[] = []
  let receive: (r: Response) => void = () => {
    throw Error('Missing speaker channel')
  }
  let terminated = 0
  class Fake {
    onmessage?: (e: { data: Response }) => void
    constructor() {
      receive = (r) => this.onmessage?.({ data: r })
    }
    postMessage(data: Request, transfer: Transferable[] = []) {
      sent.push(structuredClone(data, { transfer }))
    }
    terminate() {
      terminated++
    }
  }
  Object.defineProperty(globalThis, 'Worker', { value: Fake, configurable: true })
  const client = new SpeakerClient({
    source,
    mode: 'cpu',
    patch: (p) => patches.push(p),
    status: (s) => status.push(s),
  })
  const ack = (seconds: number, finished = false) =>
    receive({
      type: 'ack',
      position: seconds * rate,
      finished,
      windows: Math.floor(seconds / 3),
      modelMs: 0,
      peakProfiles: 1,
      cpuCalls: 2,
      gpuCalls: 0,
      gpuDispatches: 0,
      replays: 0,
    })
  return {
    client,
    sent,
    patches,
    status,
    ack,
    reply: (data: Response) => receive(data),
    exits: () => terminated,
  }
}

test('Delayed speaker worker sheds only the oldest unsent labels with an explicit gap and correct dual offsets', async () => {
  await withClient('both', async ({ client, sent, ack, patches, reply, exits }) => {
    const packet = rate / 25
    const input = Float32Array.from({ length: packet }, () => 0.5)
    for (let i = 0; i < 15 * 25; i++) client.feed({ first: input, second: input, echo: false }, 1.6, true)
    assert.equal(input.length, packet)
    assert.equal(sent.filter((p) => p.type === 'feed').length, 0)
    assert(Math.abs(client.stats.dropped - 3) < 1e-8)
    assert.equal(client.stats.peakAsrQueue, 1.6)
    ack(0)
    reply({ type: 'patch', patch: { start: 0, end: 3, stableTo: 3, turns: [], gap: 3 } })
    const done = client.finish()
    for (const at of [3, 6, 9, 12]) {
      const current = sent.at(-1)!
      assert(current.type === 'feed')
      assert.equal(current.offset, at * rate)
      assert.equal(current.first.length, 3 * rate)
      assert.equal(current.second?.length, current.first.length)
      ack(at + 3)
    }
    assert.equal(patches[0].gap, 3)
    assert.deepEqual(sent.at(-1), { type: 'stop', offset: 15 * rate })
    ack(15, true)
    await done
    assert.equal(exits(), 1)
    assert.equal(client.stats.queue, 0)
    assert.equal(input[0], 0.5, 'Speaker transfer must never detach transcription data')
  })
})

test('Closing an import releases backpressure with no late patch or next packet', async () => {
  await withClient('file', async ({ client, sent, ack, patches, reply, exits }) => {
    ack(0)
    const input = new Float32Array(10 * rate)
    const waiting = client.file(input)
    client.close()
    await waiting
    reply({ type: 'patch', patch: { start: 0, end: 3, stableTo: 3, turns: [] } })
    assert.equal(input.length, 10 * rate)
    assert.equal(sent.filter((r) => r.type === 'feed').length, 1)
    assert.equal(patches.length, 0)
    assert.equal(exits(), 1)
  })
})

test('Worker failure while stopping resolves the owner exactly once and is visible to the user', async () => {
  await withClient('mic', async ({ client, reply, exits, status }) => {
    const done = client.finish()
    reply({ type: 'failed' })
    reply({ type: 'failed' })
    await done
    assert.equal(status.at(-1)?.backend.active, 'unavailable')
    assert.equal(exits(), 1)
  })
})
