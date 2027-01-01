// Shareable summaries from local suite output. Fail closed on incomplete
// matrices and changed inputs. Exclude content, turn times and speaker IDs.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const prefix = process.env.MATRIX ?? 'candidate'
const folder = 'artifacts/diarization'
assert(/^[a-zA-Z0-9._-]+$/.test(prefix))
const txt = (key) => readFile(join(folder, key), 'utf8')
const json = async (id) => JSON.parse(await txt(id + '.json'))
// The dedicated archive is diagnostic only. Never let a negative result
// enter a normal release report and never change an observed exit code.
const internal = process.env.VOX_INTERNAL_BASELINE === '0.2.0'
if(internal)assert.equal(JSON.parse(await readFile('package.json','utf8')).version,'0.2.0')
const audit = internal ? await json(prefix+'-attempts') : undefined
if (internal) assert(audit.internal)
const timingFailures=[]
const lanes = { live: 3, bilingual: 3, panel: 3, soak: 1, sustained: 1, faults: 6, files: 1, speech: 1 }
const selected = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(lanes)
const editions = ['npx', 'pages']
const environment = new Map()
const graphics = new Map()
const runs = [],
  traces = {}
const inputs = new Map()
function input(caseId, sha) {
  assert.match(sha, /^[a-f0-9]{64}$/)
  if (!inputs.has(caseId)) inputs.set(caseId, sha)
  assert.equal(sha, inputs.get(caseId), 'Inputs differ for ' + caseId)
}
function describe(run) {
  const { edition, offline, isolated, browser, cpu, logical, ram, errors, external } = run
  assert(offline === (edition === 'pages') && offline !== isolated)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
  for (const card of run.graphics ?? []) graphics.set(JSON.stringify(card), card)
  const value = { browser, cpu, logical, ram, offline, isolated, pin: run.pin ?? run.pins }
  if (!environment.has(edition)) environment.set(edition, value)
  assert.deepEqual(value, environment.get(edition), 'Compare the same runtime and hardware')
}
function pct(n, d) {
  return d ? (100 * n) / d : null
}
function rate(score) {
  if (!score) return
  const { den, miss, fa, confusion, reference, detected, overlap } = score.collar
  return {
    reference,
    detected,
    den,
    miss,
    fa,
    confusion,
    overlap,
    derPct: pct(miss + fa + confusion, den),
    strictPct: score.strict.der == null ? null : score.strict.der * 100,
    singlePct: score.single.der == null ? null : score.single.der * 100,
  }
}
function recognition(r) {
  const s = r.stats
  if (!s) return
  assert(!s.dropped && !r.gaps && s.backend.active !== 'unavailable')
  if (s.gpuCalls) {
    assert(s.gpuDispatches >= s.gpuCalls)
    assert(s.backend.dispatches > 0 && s.backend.passes > 0 && s.backend.submits > 0)
  }
  if (s.backend.mode === 'cpu') assert.equal(s.gpuCalls + s.gpuDispatches, 0)
  return {
    backend: s.backend,
    windows: s.windows,
    cpuCalls: s.cpuCalls,
    gpuCalls: s.gpuCalls,
    gpuDispatches: s.gpuDispatches,
    replayed: s.replays,
    loadMs: s.startupMs,
    speakerFinishMs: s.finishMs,
    speakerRtf: s.modelMs / 1000 / s.seconds,
    peakProfiles: s.peakProfiles,
    maxQueueSec: s.peakQueue,
    maxAsrQueueSec: s.peakAsrQueue,
    droppedSec: s.dropped,
    echoSec: s.echoed,
    first: rate(r.live),
    final: rate(r.final),
    changedPct: pct(r.changes.changed, r.changes.common),
    activityChangedPct: pct(r.changes.different, r.changes.any),
  }
}
function common(r) {
  return {
    seconds: r.seconds,
    words: r.words,
    asrThreads: r.asrThreads,
    asrSamples: r.asrSamples,
    review: r.review,
    cpuSeconds: r.cpuSeconds,
    coreEquivalent: r.coreEquivalent,
    peakPrivateMiB: r.peakPrivate,
    peakWorkingSetMiB: r.peakRss,
    firstTextMs: r.firstWordMs,
    speakers: recognition(r),
    coverage: r.coverage,
  }
}
function scheduled(identities) {
  const voices = Object.values(identities)
  const checks = voices.flatMap(Object.values).reduce((a, b) => a + b, 0)
  const matching = voices.reduce(
    (sum, v) =>
      sum +
      Math.max(
        0,
        ...Object.entries(v)
          .filter(([id]) => !id.endsWith('unknown') && id !== 'absent')
          .map(([, n]) => n),
      ),
    0,
  )
  const unique = new Set(voices.flatMap(Object.keys))
  return {
    voices: voices.length,
    checks,
    matching,
    stable:
      voices.length === 3 &&
      unique.size === 3 &&
      checks === matching &&
      voices.every((v) => Object.keys(v).length === 1),
  }
}
async function live(suite, entry, r) {
  const { id, edition, mode } = entry
  assert.equal(r.source, 'browser')
  assert(r.ended && r.videoEnded && r.visibleCursor && r.uiLabelAfterSpeechMs != null)
  assert(r.asrUpdates > 0 && r.words > 0)
  if (suite === 'bilingual' || suite === 'panel' || suite === 'faults') {
    const audit = r.pcmAudit
    assert.equal(audit.matchedLanes, r.samples)
    assert.equal(audit.matchedNonSilent + audit.digitalSilence + audit.nonZeroExpired, r.samples)
    assert.equal(audit.unexamined, 0)
    assert.equal(audit.decoded, r.asrSamples)
    assert(!audit.mismatches && !audit.pending && !audit.overflow)
    assert(audit.silenceOmitted >= 0 && audit.silenceOmitted <= audit.digitalSilence)
    if (suite === 'faults') assert.equal(audit.silenceOmitted + audit.nonZeroExpired, 0)
    else {
      assert(r.languageCheck?.scored > 0 && r.languageCheck.matched <= r.languageCheck.scored)
      assert.equal(r.languageCheck.parts, suite === 'bilingual' ? 2 : 18)
      if (suite === 'bilingual')
        assert.equal(r.languageCheck.majority, 2, 'Check both halves of the conversation')
    }
  }
  assert.equal(
    r.samples,
    r.asrSamples + (r.pcmAudit?.silenceOmitted ?? 0) + (r.pcmAudit?.nonZeroExpired ?? 0),
  )
  assert.equal(r.samples / 16000, r.through)
  assert.equal(r.duplicatePatches + r.gaps + r.remainingWorkers, 0)
  assert.deepEqual(r.remaining, [])
  assert.equal(r.confirmed, 1)
  assert.equal(r.micRequests, r.case === 'mixed' ? 1 : 0)
  assert.equal(r.disableGpu, mode === 'cpu')
  if (edition === 'npx') assert.equal(r.registryRequests.length, 10)
  input(r.case, r.inputSha)
  if (r.micSha) input('mixed-mic', r.micSha)
  const statuses = r.statuses.map(({ at, active, reason }) => ({ at, active, reason }))
  const info = {
    suite,
    id,
    edition,
    mode,
    case: r.case,
    start: r.startTime,
    end: r.completed,
    ...common(r),
    wall: r.wall,
    elapsed: r.elapsed,
    offset: r.offset,
    driftMs: r.drift,
    finalDriftMs: (r.samples/16000-r.offset-r.wall)*1000,
    timingLimitMs: Math.max(500,r.seconds),
    exit:entry.exit,failed:entry.archivedFailure??undefined,
    sourceLatency:r.sourceLatency,
    audioSamples: r.samples,
    pcmAudit: r.pcmAudit ? { ...r.pcmAudit, expired: undefined } : undefined,
    asrUpdates: r.asrUpdates,
    patches: r.patches,
    deliveryMs: r.deliveryMs,
    asrPipelineMs: r.asrPipelineMs,
    speakerPipelineMs: r.speakerPipelineMs,
    workerLabelFromSpeechMs: r.firstLabelAfterSpeechMs,
    visibleLabelFromSpeechMs: r.uiLabelAfterSpeechMs,
    finishMs: r.finishMs,
    peakJsMiB: r.peakPageJsMiB,
    remainingWorkers: r.remainingWorkers,
    workerCount: r.workers.length,
    writes: r.writes,
    postedBytes: r.bytesPosted,
    languages: r.languages.map((e) => e.lang),
    languageCheck: r.languageCheck,
    statuses,
    scheduled: r.labels ? scheduled(r.labels) : undefined,
    firstScheduled: r.provisionalLabels ? scheduled(r.provisionalLabels) : undefined,
    fault: r.injected?.fault,
    renamePreserved: r.renamePreserved,
    deviceTest: r.injected?.method,
  }
  if (suite === 'soak' || suite === 'sustained') {
    const series = (await txt(id + '.jsonl'))
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))
    assert(series.length >= Math.floor(r.wall / 60))
    assert(r.wall >= (suite === 'soak' ? 5400 : 1200))
    assert(series.every((row) => row.dropped === 0 && row.queue >= 0))
    info.afterStop = r.released
    info.worstSourceSkewMs = Math.max(
      ...series.flatMap((x) => [Math.abs(x.micSkewMs), Math.abs(x.tabSkewMs)]),
    )
    info.worstRelativeSkewMs = Math.max(
      ...series.flatMap((x) => [Math.abs(x.micSkewMs - x.driftMs), Math.abs(x.tabSkewMs - x.driftMs)]),
    )
    info.longestPacketGapMs = Math.max(...series.map((x) => x.longestPacketGapMs))
    info.privateAtMinute5 = series.find((row) => Math.round(row.wall) === 300)?.privateMiB
    info.privateAtLastMinute = series.at(-1).privateMiB
    traces[id] = series
  }
  // Independently verify the checks after the wall-duration assertion.
  // An early exit on drift cannot establish these properties.
  if(r.bilingual)assert.deepEqual([...new Set(r.languages.map(ev=>ev.lang))].sort(),['da-DK','en-GB'])
  if(mode==='cpu'){
    assert.equal(r.stats.gpuCalls,0)
    assert(!statuses.some(s=>s.active==='checking'))
    if(edition==='npx')assert(!r.engine.some(s=>s.includes('asyncify')||s.includes('webgpu')))
  }
  if(suite==='sustained')assert(r.stats.backend.active==='gpu'&&r.stats.gpuDispatches>0&&r.stats.gpuCalls>0)
  if (suite === 'faults') {
    assert.equal(r.stats.backend.active,'cpu')
    if(['lost','memory','timeout','failed'].includes(r.injected.fault)){
      assert.equal(r.stats.gpuCalls,6)
      assert.equal(r.stats.replays,1)
      assert(r.stats.cpuCalls>1&&r.stats.backend.recoveryMs!==undefined)
      const exit=statuses.find(s=>s.reason===r.injected.fault)
      assert(exit&&r.lastAsrSec>exit.at)
    }else{
      assert.equal(r.stats.gpuCalls+r.stats.replays,0)
    }
    assert(r.renamePreserved)
    assert.equal(r.stats.backend.reason, r.injected.fault)
  }
  runs.push(info)
}
function files(suite, entry, r) {
  const { edition, id } = entry
  assert.equal(r.records.length, suite === 'files' ? 24 : 39)
  for (const file of r.records) {
    assert(file.asrSame && file.timingsSame && !file.gaps && !file.duplicates)
    input(file.entry, file.input)
    runs.push({
      suite,
      id,
      edition,
      mode: file.choice,
      case: file.entry,
      lang: file.lang,
      ...common(file),
      asrSame: file.asrSame,
      timingsSame: file.timingsSame,
      wordErrors: file.wer,
      firstLabelMs: file.firstLabelMs,
      importMs: file.ms,
      importRtf: file.rtf,
      intervalMs: file.patchIntervalMs,
    })
  }
}
async function history(suite) {
  const name = prefix + '-' + suite + '-'
  try {
    return await json(name + 'npx-pages-matrix')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  return (await Promise.all(editions.map((e) => json(name + e + '-matrix')))).flat()
}
for (const suite of selected) {
  assert(Object.hasOwn(lanes, suite))
  const rows = await history(suite)
  assert.equal(rows.length, 2 * lanes[suite], suite + ' incomplete')
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length)
  for (const d of editions) assert.equal(rows.filter((row) => row.edition === d).length, lanes[suite])
  for (const entry of rows) {
    const imports = suite === 'files' || suite === 'speech'
    assert.equal(!!entry.internal,internal,'Cannot use a diagnostic matrix for release qualification')
    if(!internal||imports||!entry.archivedFailure)assert.equal(entry.exit, 0, 'Failed ' + entry.id)
    assert.match(entry.id, /^[a-zA-Z0-9._-]+$/)
    const r = await json((imports ? 'files-' : '') + entry.id)
    assert.equal(entry.edition, r.edition)
    assert.equal(entry.mode, r.mode)
    if(internal){
      const recorded=audit.attempts.filter(x=>x.selected&&x.id===entry.id)
      assert.equal(recorded.length,1)
      const raw=await readFile(join(folder,(imports?'files-':'')+entry.id+'.json'))
      assert.equal(recorded[0].sha256, createHash('sha256').update(raw).digest('hex'))
      assert.equal(recorded[0].exit,entry.exit)
      assert.equal(recorded[0].failed,entry.archivedFailure)
      if(entry.archivedFailure) {
        const delta=r.samples/16000-r.offset-r.wall
        assert.equal(entry.archivedFailure,'duration outside wall-clock tolerance')
        assert.equal(entry.exit,1)
        assert(Math.abs(delta)>=Math.max(.5,r.seconds*.001))
        timingFailures.push({suite,id:entry.id,edition:r.edition,mode:r.mode,exit:entry.exit,
          finalDriftMs:Math.round(1000*delta),limitMs:Math.max(500,r.seconds)})
      }
    }
    describe(r)
    if (imports) files(suite, entry, r)
    else await live(suite, entry, r)
  }
}
const report = {
  internal:internal?{
    status:'Internal measurement only. Release blocked.',
    releaseEligible:false,timingFailures,
    trials:audit.attempts.length,failedTrials:audit.attempts.filter(x=>x.failed).length
  }:undefined,
  method:
    'Local Chromium browser. CPU ASR, segmentation and tracking. Device selection applies to embedding. Latencies in ms. DER in percent with overlap and 250 ms on each side of a boundary. Frame counts in 10 ms units.',
  suites: selected,
  environment: Object.fromEntries(environment),
  graphics: [...graphics.values()],
  inputs: Object.fromEntries(inputs),
  runs,
}
const round = (_, v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v)
const folderKey = prefix + (selected.length === Object.keys(lanes).length ? '' : '-' + selected.join('-'))
await writeFile(join(folder, folderKey + '-browser.json'), JSON.stringify(report, round, 2) + '\n')
if (Object.keys(traces).length)
  await writeFile(join(folder, folderKey + '-traces.json'), JSON.stringify(traces, round, 2) + '\n')
console.log(
  internal?'Recorded for blocked internal baseline':'Verified',
  runs.length,
  'results',
  inputs.size,
  'inputs',
  Object.keys(traces).length,
  'long runs',
)
