// Summarise every long CPU attempt, including timing failures. Check
// archived input digests before taking any measurements from raw logs.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const dir = 'artifacts/diarization'
const prefix = process.env.MATRIX ?? 'checked'
const safe = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
assert(safe.test(prefix))
const source = await readFile(join(dir, prefix + '-attempts.json'), 'utf8')
const rows = JSON.parse(source).attempts.filter((x) => x.suite === 'soak')
assert(rows.length >= 2)
const sha = (x) => createHash('sha256').update(x).digest('hex')
const r = (x) => Math.round(x * 1000) / 1000
const average = (v) => v.reduce((s, n) => s + n, 0) / v.length
function corr(v1, v2) {
  const center = (v) => {
    const m = average(v)
    return v.map((x) => x - m)
  }
  const a = center(v1),
    b = center(v2)
  const dot = (v, w) => v.reduce((s, x, i) => s + x * w[i], 0)
  const norm = Math.sqrt(dot(a, a) * dot(b, b))
  return norm ? r(dot(a, b) / norm) : null
}
const trials = []
for (const row of rows) {
  assert(safe.test(row.id))
  const raw = await readFile(join(dir, row.id + '.json'))
  const stream = await readFile(join(dir, row.id + '.jsonl'))
  assert.equal(sha(raw), row.sha256)
  assert.equal(sha(stream), row.trace)
  const m = JSON.parse(raw.toString())
  const trace = stream
    .toString()
    .trim()
    .split(/\r?\n/)
    .map((x) => JSON.parse(x))
  assert.equal(m.mode, 'cpu')
  assert(m.disableGpu && m.wall >= 5400 && m.stats.cpuCalls > 0 && m.stats.gpuCalls === 0)
  const values = trace.map((t) => [t.wall, t.driftMs, t.tabSkewMs, t.micSkewMs])
  const intervals = values
    .slice(1)
    .map((v, i) => v.map((n, j) => n - values[i][j]))
    .filter((x) => x[0] >= 45 && x[0] <= 75)
  const limit = Math.max(0.5, m.seconds * 0.001) * 1000
  const stop = (m.samples / 16000 - m.offset - m.wall) * 1000
  assert(values.length >= 90 && intervals.length >= 85)
  assert.equal(Math.round(stop), row.durationErrorMs)
  const change = (k) => intervals.map((t) => t[k])
  const relative = (k) => r(Math.max(...values.map((t) => Math.abs(t[1] - t[k]))))
  const clock = (t) => r((t * 3600) / m.wall)
  const peak = intervals.slice().sort((a, b) => a[1] - b[1])[0]
  trials.push({
    id: row.id,
    edition: m.edition,
    started: m.startTime,
    completed: m.completed,
    version: m.browser,
    sha256: row.sha256,
    trace: row.trace,
    exit: row.exit,
    failure: row.failed,
    selected: row.selected,
    elapsed: m.elapsed,
    wall: m.wall,
    offset: m.offset,
    toleranceMs: r(limit),
    stopMs: r(stop),
    withinLimit: Math.abs(stop) < limit,
    driftMsPerHour: clock(stop),
    sampledAbsoluteDifferenceMs: { tab: relative(2), virtualMic: relative(3) },
    minuteWindows: intervals.length,
    changeCorrelation: { tab: corr(change(1), change(2)), virtualMic: corr(change(1), change(3)) },
    worstMinuteChangeMs: peak.slice(1).map(r),
    captured: m.samples,
    transcribed: m.asrSamples,
    droppedSeconds: m.stats.dropped,
    firstLabelMs: r(m.uiLabelAfterSpeechMs),
    workers: m.remainingWorkers,
    peakPrivateMiB: m.peakPrivate,
    live: row.liveChecks,
    final: row.finalChecks,
    bufferFrames: m.clockFrames ?? 'browser default',
    points: values.map((t) => t.map(r)),
  })
}
const note =
  'Signed offsets in milliseconds from elapsed wall time. Points give wall seconds, capture, shared tab and virtual microphone. Correlation is Pearson r of adjacent offset changes for intervals of 45–75 seconds. The wall gate uses the complete capture at Stop. Traces end at the last periodic check. Co-movement can have several causes. Sample equality cannot detect omissions before the recorder.'
const detail = { source: sha(source), note, trials }
const index = join(dir, prefix + '-clocks')
await writeFile(index + '.json', JSON.stringify(detail, null, 2) + '\n')
console.table(
  trials.map((t) => ({
    id: t.id,
    gate: t.withinLimit,
    end: t.stopMs,
    tab: t.sampledAbsoluteDifferenceMs.tab,
    mic: t.sampledAbsoluteDifferenceMs.virtualMic,
    exit: t.exit,
  })),
)

// No browser scripts or network references. Every chart uses the same scales.
function diagram(trials) {
  const n = trials.length,
    height = 182 + n * 254 + 68
  const p = []
  const colors = ['#142D42', '#176A9A', '#A94410']
  const values = trials.flatMap((t) => t.points)
  const min = Math.floor(
    Math.min(
      -6,
      ...trials.map((t) => t.stopMs / 1000),
      ...values.flatMap((a) => a.slice(1).map((x) => x / 1000)),
    ),
  )
  const top = Math.max(1, Math.ceil(Math.max(...values.flatMap((a) => a.slice(1).map((x) => x / 1000)))))
  const relative = Math.max(
    250,
    Math.ceil(Math.max(...values.flatMap((a) => [Math.abs(a[1] - a[2]), Math.abs(a[1] - a[3])])) / 250) * 250,
  )
  const title = 'How closely did the three clocks agree?'
  const f = (v, d = 2) => Number(v).toFixed(d).replace('-', '−')
  const description = trials
    .map(
      (x) =>
        x.id +
        ', ' +
        f(x.stopMs / 1000, 3) +
        ' seconds at Stop, ' +
        (x.withinLimit ? 'within' : 'outside') +
        ' tolerance.',
    )
    .join(' ')
  p.push(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1160" height="' +
      height +
      '" viewBox="0 0 1160 ' +
      height +
      '" role="img" aria-labelledby="title description">',
  )
  p.push('<title id="title">' + title + '</title><desc id="description">' + description + '</desc>')
  p.push(
    '<rect width="100%" height="100%" rx="12" fill="#FCFCFA"/><g font-family="Segoe UI, Arial, sans-serif" fill="#142D42" font-size="15">',
  )
  const print = (x, y, s, weight = 400, size = 15, align = 'start', ink = '#142D42') => {
    assert(!/[<>\x26]/u.test(s))
    p.push(
      '<text x="' +
        x +
        '" y="' +
        y +
        '" font-size="' +
        size +
        '" text-anchor="' +
        align +
        '" fill="' +
        ink +
        '" font-weight="' +
        weight +
        '">' +
        s +
        '</text>',
    )
  }
  const line = (x, y, x2, y2, c = '#D9E1E6', w = 1, dash = '') =>
    p.push(
      '<path d="M' +
        [x, y].join(' ') +
        'L' +
        [x2, y2].join(' ') +
        '" stroke="' +
        c +
        '" stroke-width="' +
        w +
        '" ' +
        (dash ? 'stroke-dasharray="' + dash + '"' : '') +
        '/>',
    )
  print(42, 43, 'VOXWORKS    /    MEASUREMENT NOTES      •      90-MINUTE CPU RUNS', 700, 13)
  print(42, 85, title, 700, 34)
  const dash = ['', '9 4', '3 3']
  const label = ['Recorder', 'Shared tab', 'Virtual microphone']
  for (let j = 0; j < 3; j++) {
    const x = 42 + j * 164
    line(x, 116, x + 34, 116, colors[j], 3, dash[j])
    print(x + 44, 121, label[j], 500, 15)
  }
  print(42, 162, 'Difference from wall time   ·   seconds', 700, 17)
  print(744, 162, 'Recorder minus each input   ·   milliseconds', 700, 16)
  for (const [index, t] of trials.entries()) {
    const origin = 178 + index * 254
    line(42, origin, 1118, origin, '#9EB1BC')
    const name = t.edition === 'pages' ? 'Offline Pages' : 'Packed npx'
    const ix = trials.slice(0, index + 1).filter((o) => o.edition === t.edition).length
    print(42, origin + 32, name + '   /   attempt ' + ix, 700, 18)
    const check = t.withinLimit ? 'Within limit' : 'Over limit'
    print(
      691,
      origin + 32,
      check + ' at Stop     ' + f(t.stopMs / 1000, 3) + ' s',
      700,
      17,
      'end',
      t.withinLimit ? '#096749' : '#A1270C',
    )
    const widest = Math.max(t.sampledAbsoluteDifferenceMs.tab, t.sampledAbsoluteDifferenceMs.virtualMic)
    print(1118, origin + 32, 'Largest sampled gap    ' + Math.round(widest) + ' ms', 600, 16, 'end')
    for (let k = 0; k < 2; k++) {
      const left = k ? 813 : 94,
        width = k ? 305 : 598
      const x = (wall) => left + (width * wall) / 5400
      const low = k ? -relative : min,
        high = k ? relative : top
      const y = (v) => origin + 52 + ((high - v) * 148) / (high - low)
      const ticks = k ? [relative, 0, -relative] : [0, Math.round(min / 2), min]
      const timeline = k ? [0, 30, 60, 90] : [0, 15, 30, 45, 60, 75, 90]
      for (const v of ticks) {
        line(left, y(v), left + width, y(v), v ? '#DFE6E9' : '#A6B8C2')
        print(left - 10, y(v) + 5, f(v, 0), 400, 13, 'end')
      }
      for (const m of timeline) {
        line(x(m * 60), origin + 52, x(m * 60), origin + 200)
        print(x(m * 60), origin + 224, String(m) + (m === 90 ? ' min' : ''), 400, 13, 'middle')
      }
      for (const j of k ? [2, 3] : [1, 2, 3]) {
        const points = t.points.map(
          (row) => fPoint(x(row[0])) + ',' + fPoint(y(k ? row[1] - row[j] : row[j] / 1000)),
        )
        function fPoint(value) {
          assert(Number.isFinite(value))
          return value.toFixed(2)
        }
        p.push(
          '<polyline fill="none" stroke="' +
            colors[j - 1] +
            '" stroke-linejoin="round" stroke-width="' +
            (k ? 2.2 : 2.5) +
            '" ' +
            (j > 1 ? 'stroke-dasharray="' + dash[j - 1] + '"' : '') +
            ' points="' +
            points.join(' ') +
            '"/>',
        )
      }
    }
  }
  print(
    42,
    height - 44,
    'Negative values mean the clock is behind. The right-hand plots magnify the difference between the recorder and each source.',
    500,
    15,
  )
  print(
    42,
    height - 18,
    'The timing gate uses the final duration at Stop. Traces show periodic samples. The profiles use silent simulated audio output.',
    400,
    14,
  )
  p.push('</g></svg>')
  return p.join('\n') + '\n'
}
await writeFile(index + '.svg', diagram(trials))
