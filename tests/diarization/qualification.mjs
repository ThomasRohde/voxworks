// Build an auditable release sidecar. Restrict its inputs to fresh release
// checks and content-free metrics. No examples, audio or document text.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import app from '../../package.json' with { type: 'json' }
const path = 'artifacts/diarization'
const manifest = join('artifacts', 'release-' + app.version, 'packages.json')
const file = async (p) => JSON.parse(await readFile(p, 'utf8'))
const packages = await file(manifest)
const release = (await stat(manifest)).mtimeMs
const prefix = process.env.MATRIX ?? 'candidate'
assert(/^[a-zA-Z0-9._-]+$/.test(prefix))
async function current(key, dir = 'artifacts') {
  const target = join(dir, key + '.json')
  assert((await stat(target)).mtimeMs >= release, 'Stale evidence. Rerun ' + key)
  return file(target)
}
const speaker = (key) => current(key, path)
const pin = {
  npx: packages.find((entry) => entry.name === 'voxworks').integrity,
  pages: createHash('sha256')
    .update(await readFile('dist/sw.js'))
    .digest('hex'),
}
// The original speaker qualification requires every lane. The separate
// 0.3.0 accuracy report can reuse the same checks for the subset of
// capture paths it actually remeasured. Keep the two outputs distinct.
const selected=process.argv.slice(2)
const study=selected.length>0
const browserKey=prefix+(study?'-'+selected.join('-'):'')+'-browser'
assert(/^[a-zA-Z0-9._-]+$/.test(browserKey))
const browser = await speaker(browserKey)
assert(!browser.internal,'Archived diagnostic runs cannot qualify the 0.3.0 study')
if(study){
  assert.equal(app.version,'0.3.0')
  const counts={bilingual:3,faults:6,files:24,live:3,panel:3,soak:1,speech:39,sustained:1}
  assert.deepEqual(browser.suites,selected)
  assert.equal(new Set(selected).size,selected.length)
  for(const name of ['bilingual','faults','live','soak','speech'])assert(selected.includes(name),'Missing '+name)
  for(const name of selected){
    assert(Object.hasOwn(counts,name))
    for(const edition of ['npx','pages'])
      assert.equal(browser.runs.filter(r=>r.edition===edition&&r.suite===name).length,counts[name])
  }
}else{
assert.deepEqual(browser.suites.slice().sort(), [
  'bilingual',
  'faults',
  'files',
  'live',
  'panel',
  'soak',
  'speech',
  'sustained',
])
assert.equal(browser.runs.length, 160)
}
const stages = {}
for (const edition of ['npx', 'pages']) {
  const ending = edition === 'pages' ? '-pages' : ''
  assert.equal(browser.environment[edition].pin, pin[edition])
  const ui = await speaker('ui-' + edition)
  const practice = await speaker('practice-' + edition + '-cpu')
  const unavailable = await speaker('practice-' + edition + '-auto-disabled')
  const cycles = await speaker('cycles-' + edition + '-auto')
  const video = await speaker('video-' + edition + '-cpu')
  const controls = await speaker('room-' + edition)
  for (const sample of [ui, practice, unavailable, cycles, video, controls]) {
    assert.equal(sample.edition, edition)
    assert.equal(sample.pin, pin[edition])
    assert.deepEqual(sample.external, [])
    assert.deepEqual(sample.errors, [])
  }
  for (const run of [controls.room, controls.combined]) {
    assert.equal(run.assignedReaders, 2)
    assert(run.ended && run.pauseExcluded && run.recurringReader && !run.retained)
    assert(run.disabledDuringPause && run.markerAfterResume === 0)
    assert(run.phrases.length === 3 && run.phrases.every((p) => p.words > 0))
    assert(run.updates > 0 && run.words > 0 && run.noUnmatchedSamples)
  }
  assert.deepEqual(controls.room.sources, ['mic'])
  assert.deepEqual(controls.combined.sources.slice().sort(), ['mic', 'shared'])
  assert(
    controls.combined.stoppedOnShareClose &&
      controls.combined.independentMute &&
      controls.combined.muteSurvivedPause,
  )
  assert(video.mediaError && video.clearedAt > video.warningAt && video.seconds > video.clearedAt)
  assert(video.da && video.en && video.labels === 2 && video.tracksReleased)
  assert(video.updatesBefore > 0 && video.updatesAfter > 0 && video.shares === 1)
  assert.equal(video.mic + video.gaps + video.duplicates + video.expiredInSpeech, 0)
  assert.equal(video.packets.mismatches + video.packets.unexamined + video.packets.pending, 0)
  assert.equal(video.packets.matchedLanes, video.packets.samples)
  assert.equal(
    video.packets.decoded + video.packets.nonZeroExpired + video.packets.silenceOmitted,
    video.packets.samples,
  )
  for (const exercise of [practice, unavailable]) {
    assert.equal(exercise.labels, 2)
    assert(exercise.en && exercise.da && exercise.tab === 'browser' && !exercise.mic)
    assert.equal(exercise.gaps + exercise.duplicates, 0)
    assert.equal(exercise.seconds, exercise.speakerSeconds)
    assert(
      exercise.disableGpu && !exercise.gpuCalls && exercise.cpuCalls > 0 && exercise.backend.active === 'cpu',
    )
  }
  assert.equal(unavailable.mode, 'auto')
  assert(['blocked', 'unsupported'].includes(unavailable.backend.reason))
  assert.deepEqual(cycles.created.slice().sort(), cycles.closed.slice().sort())
  assert(cycles.records.every((r) => !r.remaining.workers.length && !r.remaining.targets.length))
  const meeting = await current('meeting' + ending)
  const switching = await current('international' + ending)
  const review = await current('meeting-review' + ending)
  for (const r of [meeting, switching, review]) assert.deepEqual(r.outside, [])
  assert(meeting.tab.quietAndResumed && meeting.tab.stoppedOnClose && !meeting.tab.storedAudio)
  assert(
    meeting.both.nativeTab &&
      meeting.both.syntheticMic &&
      meeting.both.independentMute &&
      meeting.both.stoppedBoth,
  )
  assert(meeting.denied && meeting.silent && meeting.latePickerReleased && meeting.rejectMic)
  assert(switching.configurationRetained && switching.briefCleared && switching.accessible)
  assert(review.originalPreserved && review.accessible)
  stages[edition] = {
    ui: ui.actions,
    accessibility: ui.accessibility,
    room: controls.room,
    combined: controls.combined,
    practice,
    unavailable,
    video: { ...video, packets: { ...video.packets, expired: undefined } },
    repeatedImports: {
      choices: cycles.records.map((r) => r.choice),
      workers: cycles.created.length,
      closed: cycles.closed.length,
    },
    resumedAfterSilence: meeting.tab.quietAndResumed,
    bothClosed: meeting.both.stoppedBoth,
    independentMute: meeting.both.independentMute,
    selectionCancelled: meeting.denied,
    noSharedTrack: meeting.silent,
    lateSelectionReleased: meeting.latePickerReleased,
    deniedMic: meeting.rejectMic,
    briefCleared: switching.briefCleared,
    configurationRetained: switching.configurationRetained,
    reviewNotes: review.notes,
    originalPreserved: review.originalPreserved,
  }
}
const packed = await current('package-test')
assert.deepEqual(packed.actualPackages, packages)
assert.equal(packed.ignoreScripts, 'true')
assert(packed.staticAssetsMatch)
assert.equal(packed.retainedDictionaries, 6)
assert.deepEqual(packed.requestsOutsideOrigin, [])
assert.deepEqual(packed.transcripts.map((x) => x.lang).sort(), [
  'da-DK',
  'en-US',
  'fi-FI',
  'lt-LT',
  'nb-NO',
  'nn-NO',
  'sv-SE',
])
const upgrade = await speaker('upgrade')
assert.equal(upgrade.previous, '0.1.0')
assert.equal(upgrade.candidate, app.version)
assert.equal(upgrade.candidateSRI, pin.npx)
assert(upgrade.appliedCorrection && upgrade.preservedDocument && !upgrade.scripts)
assert.equal(upgrade.cacheReuse.length, 6)
const cache = await speaker('cache-pages')
assert.equal(cache.pin, pin.pages)
assert.deepEqual(cache.external, [])
assert.deepEqual(cache.errors, [])
assert(cache.cold && cache.serverStopped)
const offline = await current('offline')
assert(offline.emptyCache && offline.ignoreScripts && offline.offlineCLI && offline.offlineBrowser)
assert.equal(offline.offlineInstall, packages.length)
const rebuild = await current('rebuild')
assert(
  rebuild.cleanCI &&
    rebuild.offline &&
    rebuild.ignoreScripts &&
    rebuild.matchedCLI &&
    rebuild.subpathMetadata &&
    rebuild.reproducedPackages === packages.length &&
    rebuild.matchedStaticFiles,
)
const pages = await current('browser')
assert(pages.fromServiceWorker)
assert.deepEqual(pages.installability.installabilityErrors, [])
assert.deepEqual(pages.requestsOutsideOrigin, [])
const mic = await current('microphone')
assert(mic.immediateRelease && mic.simulatedDisconnection && mic.retentionOptIn && mic.removed)
const provider = await current('provider')
assert(provider.offline && provider.selectionOnly && !provider.liveInference)
const report = {
  version: app.version,
  matrix:browserKey,
  suites:browser.suites,
  pin,
  packages,
  packedBytes: packages.reduce((n, p) => n + p.bytes, 0),
  clean: {
    coldLaunchMs: packed.coldLaunchMs,
    browserReadyMs: packed.browserReadyMs,
    offlineLaunchMs: packed.offlineLaunchMs,
    disabledScripts: packed.ignoreScripts === 'true',
    staticAssetsMatch: packed.staticAssetsMatch,
    requestsOutsideOrigin: packed.requestsOutsideOrigin,
    languages: packed.transcripts.map(({ lang, words, errors, ms }) => ({ lang, words, errors, ms })),
    retainedDictionaries: packed.retainedDictionaries,
  },
  upgrade,
  rebuild,
  cache,
  stages,
  offline: {
    emptyCache: offline.emptyCache,
    scriptsDisabled: offline.ignoreScripts,
    installed: offline.offlineInstall,
    cli: offline.offlineCLI,
    browser: offline.offlineBrowser,
    repair: offline.corruptionDetectedAndRepaired,
  },
  staticApp: {
    installed: pages.fromServiceWorker,
    installErrors: pages.installability.installabilityErrors,
    external: pages.requestsOutsideOrigin,
  },
  syntheticMicrophone: {
    released: mic.immediateRelease,
    disconnect: mic.simulatedDisconnection,
    optIn: mic.retentionOptIn,
    removed: mic.removed,
  },
  providerFixture: {
    offline: provider.offline,
    selectionOnly: provider.selectionOnly,
    liveInference: provider.liveInference,
  },
}
await writeFile(join(path, study?'study-checks.json':'qualification.json'), JSON.stringify(report, null, 2) + '\n')
console.log(
  'Verified',
  packages.length,
  'packages',
  report.packedBytes,
  'bytes,',
  browser.runs.length,
  'matched browser results',
)
