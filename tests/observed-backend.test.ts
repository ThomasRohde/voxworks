import test from 'node:test'
import assert from 'node:assert/strict'
import { observedBackend } from './accuracy/observed-backend.ts'
import type { SpeakerStats } from '../shared/speakers/types.ts'

const model: SpeakerStats = {
  seconds:12, windows:2, cpuCalls:3, gpuCalls:0, gpuDispatches:0, replays:0, startupMs:320,
  asrQueue:0, peakAsrQueue:1, queue:0, backend:{mode:'cpu',active:'cpu'}, modelMs:280, peakQueue:1,
  dropped:0, echoed:0, peakProfiles:2, durationMs:12030, firstLabelMs:3000, finishMs:25,
}
test('CPU-only requires positive worker counters and no GPU attempts even without change messages',()=>{
  assert.equal(observedBackend(model,'cpu',[]).active,'cpu')
  for(const delta of [{cpuCalls:0},{dropped:1},{gpuCalls:1,gpuDispatches:7},{windows:0},{replays:1}])
    assert.throws(()=>observedBackend({...model,...delta},'cpu',[]))
  assert.throws(()=>observedBackend(model,'cpu',[{mode:'cpu',active:'checking'}]))
})
test('unverified adapters and a missing dispatch cannot qualify as GPU execution',()=>{
  const backend = {mode:'auto',active:'gpu'} as const
  assert.throws(()=>observedBackend({...model,backend},'auto',[backend]))
  assert.throws(()=>observedBackend({...model,backend,gpuCalls:2},'auto',[backend]))
  const gpu={...model,backend,gpuCalls:2,gpuDispatches:162}
  assert.throws(()=>observedBackend(gpu,'auto',[]))
  assert.equal(observedBackend(gpu,'auto',[backend]).gpuCalls,2)
  const fallback={mode:'auto',active:'cpu',reason:'lost'} as const
  const recovered=observedBackend({...gpu,backend:fallback,replays:1},'auto',[backend,fallback])
  assert.equal(recovered.active,'cpu')
  assert.equal(recovered.gpuCalls,2)
})
