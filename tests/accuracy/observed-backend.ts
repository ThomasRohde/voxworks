// The CPU-only worker starts on CPU and need not emit a change event.
// Check the completed session's counters and status, including all
// transition messages. Never infer the actual backend from the setting.
import assert from 'node:assert/strict'
import type { Page } from 'playwright'
import type { BackendStatus, PerformanceMode, SpeakerStats } from '../../shared/speakers/types.ts'

export function observedBackend(s: SpeakerStats, mode: PerformanceMode, events: BackendStatus[]) {
  const { backend, cpuCalls, gpuCalls, gpuDispatches, replays, windows, dropped } = s
  assert.equal(backend.mode, mode)
  assert(backend.active === 'cpu' || backend.active === 'gpu')
  assert([cpuCalls, gpuCalls, gpuDispatches, replays, windows].every(x => Number.isInteger(x) && x >= 0))
  assert(windows > 0 && cpuCalls + gpuCalls > 0)
  assert.equal(dropped, 0)
  if (mode === 'cpu') {
    assert.equal(backend.active, 'cpu')
    assert.equal(gpuCalls + gpuDispatches + replays, 0)
    assert(events.every(e => e.mode === 'cpu' && e.active === 'cpu'))
  } else {
    assert(events.length > 0)
    assert.equal(events.at(-1)?.active, backend.active)
  }
  if (backend.active === 'gpu') assert(gpuCalls > 0)
  if (gpuCalls) assert(gpuDispatches > 0)
  return { active:backend.active, reason:backend.reason, cpuCalls, gpuCalls, gpuDispatches,
    replays, windows, dropped, changes:events.length }
}

export async function observedSpeakers(page: Page, mode: PerformanceMode, events: BackendStatus[]) {
  const text = await page.locator('.voice-backend').first().getAttribute('data-stats', { timeout:3000 })
  assert(text, 'Missing completed speaker statistics')
  return observedBackend(JSON.parse(text),mode,events)
}
