import test from 'node:test'
import assert from 'node:assert/strict'
import type { SpeechOptions } from '../src/speech/client.ts'
import { ManualTurns } from '../src/speech/manual-turns.ts'
import { PacketAudit } from './diarization/packets.ts'
import { setImmediate as tick, setTimeout as wait } from 'node:timers/promises'

function rehearsal(spare: 'off' | 'allow' | 'broken' = 'off') {
  let workers = 0
  const starts: number[] = [],
    transcript: string[] = [],
    previews: string[] = [],
    audio: number[] = [],
    faults: unknown[] = []
  let closed = 0,
    complete = 0
  let release!: () => void
  const gate = new Promise<void>((ok) => {
    release = ok
  })
  const opts: SpeechOptions = {
    language: 'da-DK',
    preference: 'da-DK',
    onThreads: () => {},
    onLanguage: () => {},
    hints: () => ({ priority: '', personal: '', topics: '' }),
    pack: async () => new ArrayBuffer(0),
    onEvents: (events) => {
      for (const event of events) if (event.type === 'commit') transcript.push(event.words[0].text)
    },
  }
  const session = new ManualTurns(
    'da-DK',
    'en-GB',
    opts,
    {
      begin: (_language, time) => starts.push(time),
      preview: (text) => previews.push(text),
      fail: (e) => faults.push(e),
    },
    (config) => {
      const number = ++workers
      let origin = -1
      return {
        async prepareLanguage(language) {
          assert.equal(config.language, language)
          if (number === 3 && spare === 'broken') throw Error('Spare failed to load')
        },
        setOrigin(value) {
          origin = value
        },
        async listen(language) {
          assert.equal(config.language, language)
          config.onLanguage(language as 'da-DK' | 'en-GB')
          return true
        },
        async feed(frame) {
          assert.equal(frame[0], origin)
          audio.push(origin)
          config.onEvents([
            { type: 'partial', open: [{ text: 'draft ' + origin, start: 0, end: 0.01 }], tail: [] },
          ])
          return []
        },
        async finish() {
          if (origin === 0) await gate
          config.onEvents([{ type: 'commit', words: [{ text: String(origin), start: 0, end: 0.02 }] }])
        },
        close() {
          closed++
        },
      }
    },
    spare !== 'off',
  )
  session.warm()
  session.boot()
  const send = (n: number, length = 640) =>
    session.feed(new Float32Array(length).fill(n), () => {
      complete++
    })
  return {
    session,
    send,
    release,
    faults,
    audio,
    transcript,
    starts,
    previews,
    counts: () => ({ closed, complete }),
  }
}
test('English captions need not wait for Danish finalization. The saved order always does.', async () => {
  const { session, send, release, faults, audio, transcript, starts, previews, counts } = rehearsal()
  send(0)
  session.boot('en-GB')
  send(640)
  await tick()
  assert.deepEqual(faults, [])
  assert.deepEqual(audio, [0, 640])
  assert.deepEqual(starts, [0])
  assert.equal(previews.at(-1), 'draft 640')
  assert.deepEqual(transcript, [])
  session.boot('da-DK')
  send(1280)
  await tick()
  assert.deepEqual(transcript, [])
  release()
  await session.finish()
  session.close()
  assert.deepEqual(faults, [])
  assert.deepEqual(starts, [0, 0.04, 0.08])
  assert.deepEqual(transcript, ['0', '640', '1280'])
  assert.deepEqual(counts(), { closed: 2, complete: 3 })
})
test('both workers shut down on cancellation, no late preview or commit reaches the document', async () => {
  const { session, send, release, faults, transcript, counts } = rehearsal()
  send(0)
  session.boot('en-GB')
  send(640)
  await tick()
  session.close()
  session.close()
  release()
  await tick()
  assert.deepEqual(faults, [])
  assert.deepEqual(transcript, [])
  assert.equal(counts().closed, 2)
})
test('bounded handovers even if a finalizer stalls during silence or a burst of key presses', async () => {
  const { session, release } = rehearsal()
  for (let i = 0; i < 64; i++) session.boot(i % 2 ? 'da-DK' : 'en-GB')
  assert(session.overloaded)
  session.close()
  release()
})
test('sample checks accept delivery out of order, reject a duplicate, a gap or a wrong offset', () => {
  const input = (duplicate = false, hole = false, shift = false) => {
    const audit = new PacketAudit()
    const first = new Float32Array(640)
    const second = new Float32Array(640)
    audit.capture(first)
    audit.capture(second)
    audit.speaker(0, first)
    audit.speaker(640, second)
    audit.decoder(second, shift ? 641 : 640)
    if (duplicate) audit.decoder(second, 640)
    if (!hole) audit.decoder(first, 0)
    return audit.finish()
  }
  const ok = input()
  assert.equal(ok.decoded, 1280)
  assert.equal(ok.pending, 0)
  assert.equal(ok.overflow, false)
  assert(input(true).overflow)
  assert(input(false, true).pending)
  assert(input(false, false, true).overflow)
})

for (const reserve of ['allow', 'broken'] as const) {
  test('a quick return to the same language with a slow outgoing turn and spare ' + reserve, async () => {
    const { session, send, release, faults, audio, transcript, starts, counts } = rehearsal(reserve)
    send(0, 16000)
    session.boot('en-GB')
    send(16000)
    await wait(450)
    session.boot('da-DK')
    send(16640)
    await tick()
    assert.deepEqual(faults, [])
    assert.deepEqual(audio, reserve === 'allow' ? [0, 16000, 16640] : [0, 16000])
    assert.deepEqual(transcript, [])
    release()
    await session.finish()
    session.close()
    assert.deepEqual(faults, [])
    assert.deepEqual(starts, [0, 1, 1.04])
    assert.deepEqual(transcript, ['0', '16000', '16640'])
    assert.deepEqual(counts(), { closed: 3, complete: 3 })
  })
}
