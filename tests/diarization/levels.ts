import { voice as voiceFile } from './fixtures.ts'
// Development data only. Fixed turns and deliberate level contrasts. This
// is a routing and sensitivity check, not an annotated natural accuracy set.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { combine, waveSource, rate } from '../../shared/audio.ts'
import { applyWindow, clip, projected } from '../../shared/speakers/timeline.ts'
import { OnlineDiarizer } from '../../shared/speakers/stream.ts'
import type { SpeakerTurn } from '../../shared/speakers/types.ts'
import { models } from './wasm.ts'
import { dest, sha } from './host.ts'

const load = async (path: string) => {
  const wav = await waveSource(new Blob([await readFile(path)]))
  assert(wav)
  const parts = []
  for await (const chunk of wav.chunks()) parts.push(chunk)
  return combine(parts)
}
const voice = (n: number) => load(voiceFile(n))
const [bank, security, soft, returning] = await Promise.all([
  voice(1),
  voice(7),
  load('tests/speech/en-US.wav'),
  voice(2),
])
const peak = (a: Float32Array) => a.reduce((h, x) => Math.max(h, Math.abs(x)), 0)
const level = (a: Float32Array, db: number) => {
  const scale = 10 ** (db / 20)
  return a.map((x) => x * scale)
}
const contrast = (a: Float32Array) => (peak(a) ? Math.round(20 * Math.log10(peak(a) / peak(bank))) : null)
let seed = 227
const noise = (kind: string) =>
  Float32Array.from(soft, (_, i) => {
    seed = (1664525 * seed + 1013904223) >>> 0
    const n = (seed / 0x80000000 - 1) * 0.001
    return kind === 'white'
      ? n
      : kind === 'pulses'
        ? n * (0.6 + Math.sin(i * 0.0007) * 0.55)
        : kind === 'fan'
          ? n * 0.1 + 0.001 * Math.sin(i * 0.04)
          : 0
  })
const cases: [string, Float32Array, 'change' | 'same' | 'noise'][] = [
  ['quiet', soft, 'change'],
  ['gain12', level(soft, 12), 'change'],
  ['gain24', level(soft, 24), 'change'],
  ['near', level(soft, 43), 'change'],
  ['same', level(returning, -45), 'same'],
  ['white', noise('white'), 'noise'],
  ['pulses', noise('pulses'), 'noise'],
  ['fan', noise('fan'), 'noise'],
  ['silence', noise('silence'), 'noise'],
]
const model = await models()
const rows = []
try {
  for (const [id, mid, kind] of cases) {
    for (const start of process.env.SHORT === '1' ? [1.1] : [0.2, 1.1, 2.1]) {
      const a = start,
        b = a + bank.length / rate + 1.4,
        c = b + mid.length / rate + 1.4
      const samples = new Float32Array(Math.ceil((c + security.length / rate + 2.1) * rate))
      for (const [offset, data] of [
        [a, bank],
        [b, mid],
        [c, security],
      ] as const)
        samples.set(data, Math.round(offset * rate))
      const input = sha(new Uint8Array(samples.buffer))
      const spans = [
        [a, bank.length / rate],
        [b, mid.length / rate],
        [c, security.length / rate],
      ]
      const outcome = (turns: SpeakerTurn[]) => {
        const top = spans.map(([from, length]) => {
          const votes = new Map<string, number>()
          for (const t of clip(turns, from, from + length)) {
            if (t.speaker.endsWith('-unknown')) continue
            votes.set(t.speaker, (votes.get(t.speaker) ?? 0) + t.end - t.start)
          }
          return [...votes].sort((a, b) => b[1] - a[1])[0]
        })
        const active = clip(turns, b, b + mid.length / rate).reduce((s, t) => s + t.end - t.start, 0)
        const returns = top[0]?.[1] > 1 && top[2]?.[1] > 1 && top[0][0] === top[2][0]
        const ok =
          returns &&
          (kind === 'noise' ? !active : top[1]?.[1] > 1 && (top[1][0] === top[0][0]) === (kind === 'same'))
        return {
          ok,
          returns,
          middle: Number(active.toFixed(2)),
          voices: new Set(turns.filter((t) => !t.speaker.endsWith('-unknown')).map((t) => t.speaker)).size,
        }
      }
      for (const balance of [false, true]) {
        const live: SpeakerTurn[] = []
        let final: SpeakerTurn[] = [],
          edge = 0
        const work = new OnlineDiarizer(
          { analyse: (pcm, s, c) => model.analyse(pcm, s, c, balance) },
          'mic',
          (p) => {
            live.push(...clip(projected(p.turns, p.aliases), edge))
            edge = p.end
            final = applyWindow(final, p)
          },
        )
        await work.feed(0, samples)
        await work.finish()
        const result = {
          id,
          kind,
          start,
          contrast: contrast(mid),
          balance,
          input,
          live: outcome(live),
          final: outcome(final),
        }
        rows.push(result)
        console.log(id, start, balance, result.live.ok, result.final)
        assert.equal(sha(new Uint8Array(samples.buffer)), input)
      }
    }
  }
  const key = process.env.SHORT === '1' ? 'levels-dev' : 'levels'
  await writeFile(join(dest, key + '.json'), JSON.stringify(rows, null, 2) + '\n')
} finally {
  await model.close()
}
