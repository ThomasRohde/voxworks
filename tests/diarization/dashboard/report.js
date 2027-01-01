// All inputs are local aggregate measurements. Do not fetch or save anything.
'use strict'
const el = (id) => document.getElementById(id)
const { environment, version, groups, traces, runs, quality, installation, speech } = JSON.parse(
  el('data').textContent,
)
const label = { npx: 'npx', pages: 'Offline Pages', cpu: 'CPU only', auto: 'Auto', gpu: 'Prefer WebGPU' }
const esc = (x) =>
  String(x).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const num = (n, dec = 0) =>
  Number.isFinite(n)
    ? n.toLocaleString('en-GB', { minimumFractionDigits: dec, maximumFractionDigits: dec })
    : '—'
const pct = (n) => (Number.isFinite(n) ? num(n, 2) + '%' : '—')
const sec = (x) => (Number.isFinite(x) ? num(x / 1000, 2) + ' s' : '—')
const factor = (n) => num(n, 3) + '×'
const contents = (id, text) => {
  el(id).textContent = text
}
const set = (id, html) => {
  el(id).innerHTML = html
}
const grid = (rows) =>
  '<dl>' +
  rows.map(([key, value]) => '<div><dt>' + esc(key) + '</dt><dd>' + esc(value) + '</dd></div>').join('') +
  '</dl>'
function table(id, headings, rows) {
  const th = (h) => '<th scope="col">' + esc(h) + '</th>'
  const body = rows.map(
    ([name, ...r]) =>
      '<tr><th scope="row">' +
      esc(name) +
      '</th>' +
      r.map((x) => '<td>' + esc(x) + '</td>').join('') +
      '</tr>',
  )
  set(
    id,
    '<div class="table" tabindex="0" role="region" aria-label="' +
      esc(headings[0]) +
      ' data"><table><thead><tr>' +
      headings.map(th).join('') +
      '</tr></thead><tbody>' +
      body.join('') +
      '</tbody></table></div>',
  )
}
function toggle(id, action) {
  const choices = [...el(id).querySelectorAll('button')]
  for (const button of choices)
    button.addEventListener('click', () => {
      for (const other of choices) other.setAttribute('aria-pressed', String(other === button))
      action(button.dataset.key)
    })
}
function active(s) {
  const b = s.backend
  if (b.active === 'gpu') return 'WebGPU + CPU'
  return b.reason ? 'CPU fallback · ' + b.reason : 'CPU'
}
const selected = (suite, edition) => runs.filter((r) => r.suite === suite && r.edition === edition)
let edition = 'npx',
  pass = 'final'
const machine = environment.npx
contents('version', 'v' + version)
if (installation.internal) {
  const block = installation.internal
  el('gate').hidden = false
  set(
    'gate',
    '<h2>Internal baseline · release blocked</h2><p>' +
      num(block.failedTrials) +
      ' of ' +
      num(block.trials) +
      ' browser trials failed a check. All attempts are preserved. ' +
      'The comparison includes ' +
      num(block.timingFailures.length) +
      ' runs outside the recording time limit. ' +
      'Word and voice timestamps use captured samples. An audio clock can lag behind real time even when every captured sample is processed.</p>' +
      (block.timingFailures.length
        ? '<details><summary>Failed timing checks in the comparison</summary><div id="timing-details"></div></details>'
        : ''),
  )
  if (block.timingFailures.length)
    table(
      'timing-details',
      ['Trial', 'Edition', 'Mode', 'Drift at Stop', 'Limit'],
      block.timingFailures.map((t) => [
        t.id,
        label[t.edition],
        label[t.mode],
        num(t.finalDriftMs) + ' ms',
        num(t.limitMs) + ' ms',
      ]),
    )
}
const hardware = [
  ...new Set(
    runs
      .filter((r) => r.speakers.gpuCalls)
      .map((r) => r.speakers.backend.adapter)
      .filter(Boolean),
  ),
].join(' / ')
contents(
  'hardware',
  [machine.cpu, Math.round(machine.ram / 1073741824) + ' GiB RAM', hardware, 'Edge ' + machine.browser]
    .filter(Boolean)
    .join(' · '),
)
function live() {
  const suite = el('source').value
  const rows = selected(suite, edition)
  const note =
    suite === 'live'
      ? 'Human-labelled broadcast.'
      : suite === 'panel'
        ? 'Simulated panel in Danish and English. Three pairs alternate in 30-second excerpts, compressed together with Opus. A detector supplies the reference times.'
        : 'Two real conversations joined across languages. Speaker timing comes from a detector on each microphone.'
  contents(
    'source-note',
    label[edition] +
      ' · ' +
      num(rows[0].seconds, 1) +
      ' s of shared audio. ' +
      note +
      ' Timings include simultaneous transcription. Each mode ran once.',
  )
  const limit = Math.max(1, ...rows.map((r) => r.speakers.speakerRtf))
  set(
    'items',
    '<div class="mode-grid">' +
      rows
        .map((r) => {
          const s = r.speakers
          return `<article class="${s.gpuCalls ? 'hardware' : ''}">
   <div class="row"><b>${label[r.mode]}</b><span class="status">${esc(active(s))}</span></div>
   <div class="value">${num(s.speakerRtf, 3)}<small> ×</small></div>
   <div class="small">Speaker real-time factor</div>
   <div class="meter"><i style="width:${(100 * s.speakerRtf) / limit}%"></i></div>
   ${grid([
     ['First visible label', sec(r.visibleLabelFromSpeechMs)],
     ['Final speaker error', pct(s.final.derPct)],
     ['Speakers found', s.final.detected + ' of ' + s.final.reference],
     ['GPU dispatches', num(s.gpuDispatches)],
     ['Dropped audio', num(s.droppedSec, 2) + ' s'],
   ])}
  </article>`
        })
        .join('') +
      '</div>',
  )
  const lines = [
    ['Backend in use', (r) => active(r.speakers)],
    ['Adapter tested', (r) => r.speakers.backend.adapter || '—'],
    ['First word from capture¹', (r) => sec(r.firstTextMs)],
    ['First speaker from speech', (r) => sec(r.visibleLabelFromSpeechMs)],
    [
      'Speech to label p50 / p95²',
      (r) => sec(r.deliveryMs.labelled.p50) + ' / ' + sec(r.deliveryMs.labelled.p95),
    ],
    ['Word progress p50 / p95²', (r) => sec(r.deliveryMs.words.p50) + ' / ' + sec(r.deliveryMs.words.p95)],
    [
      'Last packet to label p50 / p95',
      (r) => sec(r.speakerPipelineMs.p50) + ' / ' + sec(r.speakerPipelineMs.p95),
    ],
    ['Last packet to text p50 / p95', (r) => sec(r.asrPipelineMs.p50) + ' / ' + sec(r.asrPipelineMs.p95)],
    ['Max speaker queue', (r) => num(r.speakers.maxQueueSec, 2) + ' s'],
    ['Max word queue', (r) => num(r.speakers.maxAsrQueueSec, 2) + ' s'],
    ['Time to finish', (r) => sec(r.finishMs)],
    ['First / final error', (r) => pct(r.speakers.first.derPct) + ' / ' + pct(r.speakers.final.derPct)],
    ['Single-voice frames relabelled', (r) => pct(r.speakers.changedPct)],
    ['CPU use in logical cores', (r) => num(r.coreEquivalent, 2)],
    ['Peak private memory', (r) => num(r.peakPrivateMiB) + ' MiB'],
    ['GPU setup / warm-up', (r) => sec(r.speakers.backend.initMs) + ' / ' + sec(r.speakers.backend.warmupMs)],
    ['Test on CPU / GPU', (r) => sec(r.speakers.backend.cpuMs) + ' / ' + sec(r.speakers.backend.gpuMs)],
    ['Live embeddings on CPU / GPU', (r) => num(r.speakers.cpuCalls) + ' / ' + num(r.speakers.gpuCalls)],
    ['Workers still open', (r) => num(r.remainingWorkers)],
  ]
  if (suite !== 'live') {
    lines.push(
      ['Speech with expected decoder³', (r) => pct(r.languageCheck.matchedPct)],
      ['Parts with a matching majority', (r) => r.languageCheck.majority + ' / ' + r.languageCheck.parts],
    )
  }
  table(
    'full',
    ['Measurement', ...rows.map((r) => label[r.mode])],
    lines.map(([text, fn]) => [text, ...rows.map(fn)]),
  )
  el('full').insertAdjacentHTML(
    'beforeend',
    '<p class="hint">¹ Measured from the first frame, including the scheduled lead-in. GPU dispatches exclude calibration.</p>' +
      '<p class="hint">² These estimates include the wait to fill the window. They time the first label for each 100 ms of detected speech and the latest advancing word end per text update. They exclude missed speech, unassigned frames, later corrections and work after Stop. The last-packet figures measure processing after a window fills. Times end when the app receives a worker result, before rendering.</p>',
  )
  if (suite !== 'live')
    el('full').insertAdjacentHTML(
      'beforeend',
      '<p class="hint">³ Checked against the known language of each part. Each 10 ms of reference speech counts once, including overlap. The app receives the audio without language or timing hints. Words can be wrong even with the expected decoder.</p>',
    )
}
function scores() {
  const show = [
    ['unique/2', 'Two speakers', 10],
    ['unique/4', 'Four speakers', 15],
    ['unique/6', 'Six speakers'],
    ['mix/six-languages', 'Six-language mix', 20],
    ['mix/six-languages-opus', 'Six languages · Opus', 20],
    ['dtu/da', 'Danish · proxy'],
    ['dtu/en', 'English · proxy'],
    ['bilingual', 'Bilingual · proxy'],
    ['panels/4/pcm', 'Four voices · DA + EN¹', 15],
    ['panels/4/opus', 'Four voices · Opus¹', 15],
    ['panels/6/pcm', 'Six voices · DA + EN¹', 20],
    ['panels/6/opus', 'Six voices · Opus¹', 20],
  ]
  const ceiling = Math.max(
    25,
    Math.ceil(Math.max(...show.map(([key]) => groups[key][pass].collar.derPct)) / 5) * 5,
  )
  const percent = (n) => (100 * n) / ceiling + '%'
  set(
    'bars',
    show
      .map(([key, name, goal]) => {
        const group = groups[key],
          a = group[pass].collar
        const info = [
          ['miss', a.missPct],
          ['false', a.falseAlarmPct],
          ['confusion', a.confusionPct],
        ]
        const text =
          'Missed ' +
          pct(a.missPct) +
          ', extra ' +
          pct(a.falseAlarmPct) +
          ', wrong voice ' +
          pct(a.confusionPct)
        return `<div class="chartrow"><div><b>${name}</b><div class="small">${group.n} ${group.n === 1 ? 'input' : 'inputs'} · ${num(group.seconds / 60, 1)} min</div></div>
  <div class="chartbar" role="img" title="${text}" aria-label="${text}">${info.map(([role, value]) => '<i class="' + role + '" style="width:' + percent(value) + '"></i>').join('')}${goal ? '<b style="left:' + percent(goal) + '"></b>' : ''}</div>
  <span class="value">${pct(a.derPct)}${goal ? '<small class="' + (a.derPct < goal ? 'ok' : 'fail') + '">' + (a.derPct < goal ? 'Below ' : 'Missed ') + goal + '% goal</small>' : ''}</span></div>`
      })
      .join(''),
  )
  const extra = [
    ['test', 'Initial set'],
    ['confirm', 'Confirmation'],
    ['unique', 'Unique human-labelled'],
    ['unique/AMI', 'AMI · single channel per meeting'],
    ['unique/VoxConverse', 'Broadcasts'],
    ['series', 'Additional meetings'],
    ['long', 'Longer broadcasts'],
    ['mix/clean-da', 'Two Danish readers'],
    ['mix/clean-da-opus', 'Two Danish readers · Opus'],
    ['mix/clean-en', 'Two English readers'],
    ['mix/clean-en-opus', 'Two English readers · Opus'],
    ['mix/four-da-en', 'Four readers · DA and EN'],
    ['mix/four-da-en-opus', 'Four readers · Opus'],
    ['mix/switch-da-en', 'Synthetic switch'],
    ['mix/switch-da-en-opus', 'Synthetic switch · Opus'],
    ['dev', 'Development'],
  ]
  table(
    'scores',
    ['Group', 'Inputs', 'Missed', 'Extra', 'Wrong voice', 'Total', 'No collar', 'Correct count', 'Omit one'],
    [...show, ...extra].map(([key, title]) => {
      const g = groups[key],
        o = g[pass],
        a = o.collar
      return [
        title,
        g.n,
        pct(a.missPct),
        pct(a.falseAlarmPct),
        pct(a.confusionPct),
        pct(a.derPct),
        pct(o.strictPct),
        o.correctCount + ' / ' + g.n,
        o.omitOneDerPct ? pct(o.omitOneDerPct.min) + ' – ' + pct(o.omitOneDerPct.max) : '—',
      ]
    }),
  )
}
table(
  'word-scores',
  ['Language', 'Reference words', 'Original', 'Candidate', 'Change in points'],
  Object.entries(quality.results).map(([lang, r]) => [
    lang === 'da-DK' ? 'Danish' : 'English',
    num(r.after.reference),
    pct(r.before.werPct),
    pct(r.after.werPct),
    (r.deltaPercentagePoints > 0 ? '+' : '') + num(r.deltaPercentagePoints, 2),
  ]),
)
const language = {
  'da-DK': 'Danish',
  'en-US': 'English',
  'fi-FI': 'Finnish',
  'lt-LT': 'Lithuanian',
  'nb-NO': 'Norwegian · Bokmål',
  'nn-NO': 'Norwegian · Nynorsk',
  'sv-SE': 'Swedish',
}
table(
  'languages',
  ['Language', 'Clips', 'Reference words', 'npx errors', 'Pages errors', 'Unchanged comparisons'],
  speech.map((r) => [
    language[r.lang] || r.lang,
    r.clips,
    r.words,
    r.npx,
    r.pages,
    r.identical + ' / ' + r.comparisons,
  ]),
)
table(
  'controls',
  [
    'Edition',
    'Auto used',
    'Practice voices',
    'Room voices',
    'Returning voice',
    'Pause excluded',
    'Mic mute',
    'Released on close',
  ],
  Object.entries(installation.stages).map(([key, { unavailable, room, combined }]) => [
    label[key],
    active(unavailable),
    unavailable.labels,
    room.assignedReaders,
    room.recurringReader && combined.recurringReader ? 'Kept' : 'Review',
    room.pauseExcluded && combined.pauseExcluded ? 'Yes' : 'Review',
    combined.independentMute ? 'Separate' : 'Review',
    combined.stoppedOnShareClose ? 'Yes' : 'Review',
  ]),
)
table(
  'video',
  ['Edition', 'Recording', 'Warning at', 'Cleared at', 'Labels', 'Mic requests', 'Gaps', 'Duplicates'],
  Object.entries(installation.stages).map(([key, { video: v }]) => [
    label[key],
    num(v.seconds, 1) + ' s',
    num(v.warningAt, 1) + ' s',
    num(v.clearedAt, 1) + ' s',
    v.labels,
    v.mic,
    v.gaps,
    v.duplicates,
  ]),
)
function recovery() {
  contents('recovery-edition', label[edition])
  const faultName = {
    lost: 'Device destroyed',
    memory: 'Out of memory',
    timeout: 'Timed out',
    failed: 'Provider failed',
    unsupported: 'Unsupported operation',
    blocked: 'Access denied',
  }
  table(
    'faults',
    ['Test condition', 'GPU calls', 'CPU replays', 'Recovery time', 'Renamed label', 'Audio lost'],
    selected('faults', edition).map((r) => {
      const s = r.speakers
      return [
        faultName[r.fault],
        num(s.gpuCalls),
        s.replayed,
        sec(s.backend.recoveryMs),
        r.renamePreserved ? 'Kept' : 'Lost',
        num(s.droppedSec, 2) + ' s',
      ]
    }),
  )
}
toggle('editions', (key) => {
  edition = key
  live()
  recovery()
})
toggle('passes', (key) => {
  pass = key
  scores()
})
el('source').addEventListener('change', live)
live()
scores()
recovery()

const selector = el('point')
let pair = []
function duration() {
  const suite = el('duration').value
  const list = runs.filter((r) => r.suite === suite)
  pair = ['npx', 'pages'].map((d) => list.find((r) => r.edition === d))
  contents(
    'duration-note',
    suite === 'soak'
      ? 'These two recordings ran for 90 minutes each with graphics acceleration disabled.'
      : 'Both runs requested WebGPU. The results below show the actual embedding backend.',
  )
  set(
    'summary',
    pair
      .map((r) => {
        const s = r.speakers
        const checkpoints = (o) =>
          num(o.matching) + ' / ' + num(o.checks) + (o.stable ? ' · stable' : ' · review')
        return (
          '<article><div class="row"><b>' +
          label[r.edition] +
          '</b><span>' +
          esc(active(s)) +
          '</span></div>' +
          grid([
            ['Wall time', num(r.wall / 60, 1) + ' min'],
            ['First labels¹', checkpoints(r.firstScheduled)],
            ['Final labels¹', checkpoints(r.scheduled)],
            ['Word updates', num(r.asrUpdates)],
            ['Dropped speaker input', num(s.droppedSec, 2) + ' s'],
            ['Worst sampled drift', num(r.driftMs.max) + ' ms'],
            ['Timing at Stop', num(r.finalDriftMs) + ' ms · ' + (r.failed ? 'over limit' : 'within limit')],
            ['Peak private memory', num(r.peakPrivateMiB) + ' MiB'],
            ['Speaker real-time factor', factor(s.speakerRtf)],
            ['Time to finish', sec(r.finishMs)],
          ]) +
          '</article>'
        )
      })
      .join(''),
  )
  selector.max = String(Math.min(...pair.map((r) => traces[r.id].length)) - 1)
  selector.value = String(Math.floor(Number(selector.max) / 2))
  graph(true)
}
function graph(tableChanged = false) {
  const key = el('metric').value
  const n = Number(selector.value)
  const values = pair.map((r) => traces[r.id])
  const get = (x) => (key === 'lag' ? Math.max(0, x.elapsed - x.asr) : x[key])
  const all = values.flat().map(get)
  const lo = Math.min(0, ...all),
    hi = Math.max(0.1, ...all)
  const decimals = ['queue', 'lag'].includes(key) ? 2 : 0
  const w = Math.max(266, Math.floor(el('graph').clientWidth)),
    h = w < 560 ? 203 : 225
  const width = w - 68,
    height = h - 46
  const x = (t) => 52 + (t / Math.max(...pair.map((r) => r.wall))) * width
  const y = (v) => 14 + height * (1 - (v - lo) / (hi - lo))
  const lines = ['#006657', '#30549a']
  const paths = values.map((list, i) => {
    const d = list
      .map((point, j) => (j ? 'L' : 'M') + x(point.wall).toFixed(2) + ',' + y(get(point)).toFixed(2))
      .join('')
    return (
      '<path d="' +
      d +
      '" stroke="' +
      lines[i] +
      '" stroke-width="2.5" ' +
      (i ? 'stroke-dasharray="6 3"' : '') +
      ' fill="none"/>'
    )
  })
  const yAxis = Array.from({ length: 5 }, (_, i) => {
    const v = lo + ((hi - lo) * i) / 4,
      pos = y(v)
    return (
      '<line x1="52" x2="' +
      (width + 52) +
      '" y1="' +
      pos +
      '" y2="' +
      pos +
      '" stroke="#dfdfd8"/><text x="44" y="' +
      (pos + 4) +
      '" text-anchor="end">' +
      num(v, hi - lo < 5 ? 2 : 0) +
      '</text>'
    )
  })
  const length = el('duration').value === 'soak' ? 90 : 20
  const delta = w < 640 ? length / 2 : length === 90 ? 15 : 5
  const xAxis = Array.from({ length: length / delta + 1 }, (_, i) => {
    const position = x(i * delta * 60)
    return '<text x="' + position + '" y="' + (h - 5) + '" text-anchor="middle">' + i * delta + '</text>'
  })
  const time = values[0][n].wall
  const circles = values.map(
    (a, i) =>
      '<circle cx="' +
      x(a[n].wall) +
      '" cy="' +
      y(get(a[n])) +
      '" r="4.5" stroke="white" fill="' +
      lines[i] +
      '"/>',
  )
  const bar =
    '<line x1="' + x(time) + '" x2="' + x(time) + '" y1="8" y2="' + (height + 20) + '" stroke="#1c2727"/>'
  const title = el('metric').selectedOptions[0].text
  set(
    'graph',
    '<svg role="img" aria-label="' +
      esc(title) +
      ', by minute. npx solid and Pages dashed. Data table below." width="100%" height="' +
      h +
      '" font-family="Consolas,monospace" font-size="12" fill="currentColor">' +
      [...yAxis, ...xAxis, ...paths, bar, ...circles].join('') +
      '</svg>',
  )
  const at = time < 60 ? num(time) + ' s' : num(time / 60, 1) + ' min'
  const a = num(get(values[0][n]), decimals),
    b = num(get(values[1][n]), decimals)
  selector.setAttribute('aria-valuetext', at + ', npx ' + a + ', Pages ' + b)
  set('values', at + ' · <strong>npx ' + a + '</strong> · <b>Pages ' + b + '</b>')
  if (tableChanged)
    table(
      'samples',
      [title, 'Time (s)', 'npx', 'Pages'],
      values[0].map((point, i) => [
        i + 1,
        num(point.wall, 1),
        num(get(point), decimals),
        num(get(values[1][i]), decimals),
      ]),
    )
}
el('duration').addEventListener('change', duration)
el('metric').addEventListener('change', () => graph(true))
selector.addEventListener('input', () => graph())
window.addEventListener('resize', () => graph())
duration()
const q = installation
contents(
  'pack-note',
  num(q.packedBytes / 1e6, 2) +
    ' MB packed, including six languages and speaker inference. Upgrading from ' +
    q.upgrade.previous +
    ' reused ' +
    num(q.upgrade.savedBytes / 1e6, 2) +
    ' MB of cached dependencies. The saved document and personal correction survived the upgrade and offline restart.',
)
table(
  'pack-table',
  ['Package', 'Version', 'Packed bytes', 'Unpacked bytes', 'Upgrade'],
  q.packages.map((p) => [
    p.name,
    p.version,
    num(p.bytes),
    num(p.unpacked),
    q.upgrade.cacheReuse.includes(p.name) ? 'Reused' : 'New version',
  ]),
)
set(
  'hashes',
  '<p>Dates are in UTC. The Pages fingerprint covers its generated service worker. Package digests cover exact tarballs.</p>' +
    '<p>Controlled live runs · ' +
    esc(
      runs
        .map((r) => r.start)
        .sort()[0]
        .slice(0, 10),
    ) +
    ' to ' +
    esc(
      runs
        .map((r) => r.end)
        .sort()
        .at(-1)
        .slice(0, 10),
    ) +
    '</p>' +
    '<p>Pages SHA-256<br><code>' +
    esc(q.pin.pages) +
    '</code></p>' +
    q.packages.map((p) => '<p>' + esc(p.name) + '<br><code>' + esc(p.integrity) + '</code></p>').join(''),
)
