// Build a new index for one unchanged candidate after a rerun. Never
// overwrite the original matrices, logs, failed traces or failed results.
// Normal release indexes require passing attempts. The optional archived
// 0.2.0 index records timing failures, original exit codes and a release
// block. Neither accuracy nor throughput enters selection.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { parseArgs } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const { values } = parseArgs({
  options: {
    from: { type: 'string' },
    to: { type: 'string' },
    repeat: { type: 'string', multiple: true },
    suites: { type: 'string' },
    'internal-020': { type: 'boolean' },
  },
})
const internal = !!values['internal-020']
if (internal) assert.equal(JSON.parse(await readFile('package.json', 'utf8')).version, '0.2.0')
const prefixes = [values.from, ...(values.repeat ?? [])]
const to = values.to
const safe = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
assert(to && safe.test(to) && prefixes.length > 1 && prefixes.every((x) => x && safe.test(x)))
assert.equal(new Set([...prefixes, to]).size, prefixes.length + 1)
const counts = { soak: 1, bilingual: 3, sustained: 1, live: 3, faults: 6, files: 1, speech: 1, panel: 3 }
const suites = values.suites ? values.suites.split(',') : Object.keys(counts)
assert(suites.every((s) => Object.hasOwn(counts, s)))
const folder = 'artifacts/diarization'
const read = async (key) => {
  assert(safe.test(key))
  const raw = await readFile(join(folder, key + '.json'))
  return { data: JSON.parse(raw.toString()), sha256: createHash('sha256').update(raw).digest('hex') }
}
const fetchIfPresent = async (key) => {
  try {
    return await read(key)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
}
const indexes = []
const files = new Map()
const list = []
const sourceHash = new Map()
const finish = []
function result(key, value) {
  files.set(join(folder, key + '.json'), JSON.stringify(value, null, 2) + '\n')
}
for (const suite of suites) {
  const trials = new Map()
  const file = suite === 'files' || suite === 'speech'
  for (const prefix of prefixes) {
    const matrices = []
    for (const edition of ['npx-pages', 'npx', 'pages']) {
      const key = [prefix, suite, edition, 'matrix'].join('-')
      const matrix = await fetchIfPresent(key)
      if (!matrix) continue
      indexes.push({ key, sha256: matrix.sha256 })
      for (const row of matrix.data) {
        assert(row.id.startsWith(prefix + '-') && safe.test(row.id))
        assert(edition.split('-').includes(row.edition))
        assert(row.id.endsWith('-' + row.edition + '-' + row.mode))
        assert(!matrices.includes(row.id), 'Duplicate attempt ' + row.id)
        matrices.push(row.id)
        const key = row.id.slice(prefix.length + 1)
        if (!trials.has(key)) trials.set(key, [])
        const attempts = trials.get(key)
        const { data: r, sha256 } = await read((file ? 'files-' : '') + row.id)
        assert.equal(row.edition, r.edition)
        assert.equal(row.mode, r.mode)
        // Reject replacement by a different version, device or source.
        const match = {
          edition: r.edition,
          mode: r.mode,
          browser: r.browser,
          cpu: r.cpu,
          ram: r.ram,
          pin: r.pin ?? r.pins,
          offline: r.offline,
          isolated: r.isolated,
          seconds: r.seconds,
          case: r.case,
          tab: r.inputSha,
          mic: r.micSha,
          disabled: r.disableGpu,
          audio: file ? r.records.map((v) => [v.input, v.choice]) : undefined,
        }
        assert(match.pin && match.browser && match.cpu && (match.tab || match.audio.length))
        if (attempts.length)
          assert.deepEqual(match, attempts[0].match, 'Different trial conditions ' + row.id)
        const old = sourceHash.get(r.edition)
        if (old) assert.equal(old, match.pin, 'Candidate changed')
        sourceHash.set(r.edition, match.pin)
        const durationErrorMs = file ? null : Math.round((r.samples / 16000 - r.offset - r.wall) * 1000)
        const limitMs = file ? null : Math.max(500, r.seconds)
        let failed = row.exit !== 0 ? 'exit ' + row.exit : null
        if (!file && Math.abs(r.samples / 16000 - r.offset - r.wall) >= Math.max(0.5, r.seconds * 0.001)) {
          assert(failed, 'A run exceeded the original drift tolerance but did not fail')
          failed = 'duration outside wall-clock tolerance'
        }
        if (row.stable === false) failed = 'scheduled labels changed'
        if (row.hardware === false) failed = 'sustained hardware execution unavailable'
        if (!failed || (internal && failed === 'duration outside wall-clock tolerance')) {
          assert.deepEqual(r.external, [])
          assert.deepEqual(r.errors, [])
          if (!file) {
            assert.equal(r.stats.dropped, 0)
            assert.equal(r.remainingWorkers + r.gaps + r.duplicatePatches, 0)
          }
          if (suite === 'soak' || suite === 'sustained') {
            if (!failed) assert.equal(row.stable, true)
            assert(r.wall >= (suite === 'soak' ? 5400 : 1200))
            if (suite === 'sustained' && !failed)
              assert(row.hardware && r.stats.gpuCalls > 0 && r.stats.gpuDispatches > 0)
          }
        }
        const audit = {
          id: row.id,
          suite,
          edition: r.edition,
          mode: r.mode,
          exit: row.exit,
          sha256,
          pin: match.pin,
          failed,
          selected: false,
          wall: r.wall,
          elapsed: r.elapsed,
          offset: r.offset,
          durationErrorMs,
          limitMs,
          sourceLatency: r.sourceLatency ?? (file ? undefined : 'browser default'),
          captured: r.samples,
          decoded: r.asrSamples,
          dropped: r.stats?.dropped,
          remaining: r.remainingWorkers,
          cpuCalls: r.stats?.cpuCalls,
          gpuCalls: r.stats?.gpuCalls,
          backend: r.stats?.backend?.active,
          reason: r.stats?.backend?.reason,
          peakPrivate: r.peakPrivate,
          firstLabelMs: r.uiLabelAfterSpeechMs,
          wordCount: r.words,
          committed: r.asrCommits,
          stopMs: r.finishMs,
        }
        if (!file && r.labels) {
          for (const [name, labels] of [
            ['finalChecks', r.labels],
            ['liveChecks', r.provisionalLabels],
          ]) {
            if (!labels) continue
            const voices = Object.values(labels)
            const ids = voices.flatMap(Object.keys)
            audit[name] = {
              checks: voices.flatMap(Object.values).reduce((a, b) => a + b, 0),
              stable:
                voices.length === 3 &&
                ids.length === 3 &&
                new Set(ids).size === 3 &&
                ids.every((v) => v !== 'absent' && !v.endsWith('-unknown')),
            }
          }
        }
        if (suite === 'soak' || suite === 'sustained') {
          const trace = await readFile(join(folder, row.id + '.jsonl'))
          const points = trace
            .toString()
            .trim()
            .split(/\r?\n/)
            .map((x) => JSON.parse(x))
          const last = points.at(-1)
          audit.trace = createHash('sha256').update(trace).digest('hex')
          audit.finalSampleOffsetsMs = [last.driftMs, last.tabSkewMs, last.micSkewMs].map(Math.round)
          audit.worstRelativeMs = Math.round(
            Math.max(
              ...points.flatMap((t) => [
                Math.abs(t.driftMs - t.tabSkewMs),
                Math.abs(t.driftMs - t.micSkewMs),
              ]),
            ),
          )
        }
        attempts.push({ match, row, audit })
        list.push(audit)
      }
    }
  }
  assert.equal(trials.size, counts[suite] * 2, 'Missing or unexpected combinations for ' + suite)
  const chosen = []
  for (const [key, attempts] of trials) {
    // For the internal comparison, keep the first complete result even
    // when it is outside tolerance. For sustained hardware require actual
    // kernels and retain every CPU fallback as an unsuccessful attempt.
    const first = attempts.find(({ audit: a }) => {
      if (!a.failed) return true
      return (
        internal &&
        a.failed === 'duration outside wall-clock tolerance' &&
        a.exit === 1 &&
        (suite !== 'sustained' || (a.backend === 'gpu' && a.gpuCalls > 0))
      )
    })
    if (!first) {
      finish.push(key)
      continue
    }
    first.audit.selected = true
    chosen.push(internal ? { ...first.row, archivedFailure: first.audit.failed, internal: true } : first.row)
  }
  if (chosen.length === counts[suite] * 2) {
    for (const e of ['pages', 'npx'])
      assert.equal(chosen.filter((x) => x.edition === e).length, counts[suite])
    result(to + '-' + suite + '-npx-pages-matrix', chosen)
  }
}
result(to + '-attempts', {
  internal,
  method:
    (internal
      ? 'Internal baseline only. Select the first complete trial per case even on a failed duration gate. Require actual GPU for sustained measurement.'
      : 'First passing run per case with original limits.') +
    ' Attempts follow the listed prefix order. A failure remains a failure. Source clock offsets are taken at the last periodic check. Final duration is measured separately at Stop.',
  prefixes,
  suites,
  indexes,
  missing: finish,
  attempts: list,
})
assert.deepEqual(finish, [], 'Unresolved failures')
for (const [path, content] of files) {
  try {
    await writeFile(path, content, { flag: 'wx' })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    assert.equal(await readFile(path, 'utf8'), content, 'Preserve the earlier index. Choose another --to.')
  }
}
console.table(list.filter((x) => !x.selected).map(({ id, failed }) => ({ id, failed })))
console.log(
  list.length,
  'observations,',
  list.filter((x) => x.selected).length,
  internal ? 'observations selected, release blocked. Index' : 'first passes. Index',
  to,
)
