// Bind the user-facing switch check to the packed application and its
// service worker. Never include a transcript, voice label or raw audio.
import { readFile, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const quantile = (values, p) => values.slice().sort((a, b) => a - b)[Math.ceil(values.length * p) - 1]
const times = (rows) =>
  Object.fromEntries(
    ['feedback', 'frame', 'sent', 'ready', 'packet', 'firstWords'].map((key) => {
      const values = rows.map((row) => row[key])
      assert(values.every((v) => Number.isFinite(v) && v >= 0))
      return [
        key,
        {
          min: Math.min(...values),
          median: quantile(values, 0.5),
          p95: quantile(values, 0.95),
          max: Math.max(...values),
        },
      ]
    }),
  )

export async function inspectPair(run = 'pair-proof') {
  assert(/^[a-z0-9-]{1,48}$/.test(run))
  const { version, name } = JSON.parse(await readFile('package.json', 'utf8'))
  const pkg = join('artifacts', 'release-' + version, 'packages.json')
  const metadata = JSON.parse(await readFile(pkg, 'utf8'))
  const date = (await stat(pkg)).mtimeMs
  const pin = {
    npx: metadata.find((v) => v.name === name).integrity,
    pages: digest(await readFile('dist/sw.js')),
  }
  const fixtures = await Promise.all(
    ['da-DK', 'en-US'].map(async (locale) => digest(await readFile('tests/speech/' + locale + '.wav'))),
  )
  const editions = []
  for (const key of ['npx', 'pages']) {
    const report = join('artifacts/paired/switches', run + '-' + key + '.json')
    assert((await stat(report)).mtimeMs >= date, 'Old handover proof ' + key)
    const bytes = await readFile(report)
    const result = JSON.parse(bytes.toString())
    const m = result.details
    assert(result.passed && result.edition === key && result.pin === pin[key])
    assert.equal(result.errors.length + result.external.length, 0)
    assert.equal(m.freshLanguage, 'en-GB')
    assert.equal(m.siteOffline, key === 'pages')
    assert.equal(m.backend, 'cpu')
    assert.equal(m.sharings, 1)
    assert.equal(m.microphones + m.workers + m.probes + m.lidFetches, 0)
    assert(m.ended && m.manualEditPreserved && m.profilePersistence && m.betaOptInAndExit && m.danishDarkMode)
    const cycles = m.cycles ?? 1
    assert(Number.isSafeInteger(cycles) && cycles >= 1 && cycles <= 120)
    assert(m.stable && m.labels.length === 6 * cycles && m.confirmed === 1)
    assert(m.samples > 0 && m.samples === m.decoded && m.checks.matchedLanes === m.samples)
    assert.equal(
      m.checks.mismatches + m.checks.pending + m.checks.nonZeroExpired + m.checks.silenceOmitted,
      0,
    )
    assert.equal(m.checks.overflow, false)
    const languages = ['da-DK', 'en-GB']
    assert.equal(m.boundaries.length, 6 * cycles - 1)
    assert.equal(m.runs.length, 6 * cycles)
    for (const [i, t] of m.labels.entries()) {
      assert.equal(t.input, fixtures[i % 2])
      assert.equal(m.runs[i].language, languages[i % 2])
      assert(t.exactEdges && t.copies.every((n) => n === 1))
      assert(t.speaker && t.speaker === m.labels[i % 2].speaker)
      if (!i) continue
      const x = m.boundaries[i - 1]
      assert(x.visible === 'visible' && x.focus)
      assert.equal(x.method, i === 3 ? 'paused-button' : 'F8')
      assert.equal(x.routedSample, x.sample)
      assert.equal(x.routedSample, Math.round(m.runs[i].start * 16000))
      assert.equal(x.to, languages[i % 2])
      assert.equal(x.prepared, x.to)
      assert(m.runs[i].start > m.runs[i - 1].start)
    }
    assert.notEqual(m.labels[0].speaker, m.labels[1].speaker)
    const keys = m.boundaries.filter((x) => x.method === 'F8')
    let load
    if (cycles > 1) {
      assert.equal(m.timeline.length, cycles)
      const first = m.timeline[0],
        last = m.timeline.at(-1),
        wall = (last.stamp - first.stamp) / 1000
      const peak = (field) => Math.max(...m.timeline.map((v) => v[field]))
      const drift = (last.seconds - first.seconds - wall) * 1000
      assert(peak('gaps') === 0 && peak('duplicates') === 0 && wall > 0)
      load = {
        cycles,
        wall,
        drift,
        limit: Math.max(500, wall),
        driftInTolerance: Math.abs(drift) < Math.max(500, wall),
        peakWaiting: peak('waiting'),
        peakSpeakerWaiting: peak('speakerWaiting'),
        stopMs: m.stopMs,
        cpuCores: (last.cpuSeconds - first.cpuSeconds) / wall,
        peakRssMiB: peak('rssMiB'),
        peakPrivateMiB: peak('privateMiB'),
        initialPrivateMiB: first.privateMiB,
        lastPrivateMiB: last.privateMiB,
      }
    }
    editions.push({
      edition: key,
      load,
      sha256: digest(bytes),
      engine: m.engine,
      threads: m.threads,
      samples: m.samples,
      turns: m.labels.length,
      keys: keys.length,
      preloads: m.preload,
      firstReady: m.firstReady,
      switches: times(keys),
      button: times(m.boundaries.filter((x) => x.method === 'paused-button')),
      boundaries: m.boundaries.map(({ to, method, sample, feedback, frame, ready, packet, firstWords }) => ({
        to,
        method,
        sample,
        feedback,
        frame,
        ready,
        packet,
        firstWords,
      })),
      checks: m.checks,
      manualEditPreserved: true,
      stableSpeakerLabels: true,
      probes: 0,
      externalOrigins: 0,
    })
  }
  assert.equal(editions[0].turns, editions[1].turns)
  return {
    version,
    pin,
    run,
    fixtures,
    editions,
    note: 'Two human readings repeated in a controlled shared tab. One local CPU run per edition. Focused F8 key events. One paused button event is reported separately. Times in milliseconds from the page event. Frame is the next animation frame. First words include the source gap. Nearest-rank percentiles. Descriptive only.',
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const result = await inspectPair(process.argv[2])
  const file = join('artifacts/paired/switches', result.run + '-summary.json')
  const value = JSON.stringify(result, null, 2) + '\n'
  try {
    await writeFile(file, value, { flag: 'wx' })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    assert.equal(await readFile(file, 'utf8'), value)
  }
  console.table(
    result.editions.map((e) => ({
      edition: e.edition,
      samples: e.samples,
      keys: e.keys,
      controlP95: e.switches.feedback.p95,
      readyP95: e.switches.ready.p95,
      wordsP95: e.switches.firstWords.p95,
    })),
  )
  console.log(file, digest(value))
}
