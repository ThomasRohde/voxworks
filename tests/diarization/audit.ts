import assert from 'node:assert/strict'
import { build } from 'esbuild'
import type { Page } from 'playwright'
import type { PacketAudit } from './packets.ts'

type Range = { start: number; end: number }
// The rejected spans are disjoint, in samples. The activity spans may overlap
// and use seconds on the capture clock or a reference clock starting later.
export function overlapSamples(rejected: Range[], turns: Range[], offset = 0) {
  if (!rejected.length) return 0
  const ordered = turns
    .map((t) => ({
      start: Math.round((offset + t.start) * 16000),
      end: Math.round((offset + t.end) * 16000),
    }))
    .sort((a, b) => a.start - b.start)
  let count = 0
  for (const range of rejected) {
    let edge = range.start
    for (const turn of ordered) {
      if (turn.start >= range.end || edge >= range.end) break
      count += Math.max(0, Math.min(range.end, turn.end) - Math.max(edge, turn.start))
      edge = Math.max(edge, turn.end)
    }
  }
  return count
}

export async function audit(page: Page, probe: 'packets' | 'delivery' = 'packets') {
  const result = await build({
    entryPoints: ['tests/diarization/' + probe + '.ts'],
    format: 'iife',
    bundle: true,
    write: false,
  })
  await page.addInitScript({ content: result.outputFiles[0].text })
}
export async function verified(
  page: Page,
  counts: { samples: number; asrSamples: number },
  allowQuiet = false,
) {
  const r = await page.evaluate(() => (Reflect.get(window, 'packetAudit') as PacketAudit).finish())
  console.log('PCM audit', r)
  assert(!r.overflow)
  assert.equal(r.samples, counts.samples)
  assert.equal(r.decoded, counts.asrSamples)
  assert.equal(r.mismatches + r.pending, 0)
  assert.equal(r.matchedLanes, r.samples)
  assert.equal(r.unexamined, 0)
  assert.equal(r.matchedNonSilent + r.digitalSilence + r.nonZeroExpired, r.samples)
  assert.equal(r.decoded + r.silenceOmitted + r.nonZeroExpired, r.samples)
  assert(r.matchedNonSilent > 0)
  assert(r.silenceOmitted >= 0 && r.silenceOmitted <= r.digitalSilence)
  if (!allowQuiet) assert.equal(r.silenceOmitted + r.nonZeroExpired, 0)
  return r
}
