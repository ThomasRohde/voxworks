// Test-only counters in a disposable profile. No audio, words, names or
// features leave the browser. ID/time pairs support local DER scoring.
;(() => {
  const x = (window.measurements = {
    start: 0,
    samples: 0,
    packets: 0,
    badLane: 0,
    longestGap: 0,
    last: 0,
    gaps: 0,
    asrSamples: 0,
    review: { probes: 0, samples: 0, starts: 0, messages: 0, replies: 0, errors: 0, latency: [] },
    asrUpdates: 0,
    firstAsr: 0,
    asrCommits: 0,
    lastAsrSec: 0,
    patches: 0,
    through: 0,
    firstLabel: 0,
    duplicates: 0,
    statuses: [],
    delay: [],
    asrDelay: [],
    speakerPipeline: [],
    asrPipeline: [],
    uiLabel: 0,
    live: [],
    micRequests: 0,
    shareRequests: 0,
    captured: '',
    videoEnded: false,
    confirmed: 0,
    asrThreads: 0,
    speakerTimes: [],
    lastPatch: 0,
    languages: [],
    probes: [],
    starts: [],
  })
  const clock = () => performance.timeOrigin + performance.now()
  // Browser audio clocks can drift against wall time over a long recording.
  // Time each result against arrival of the packet containing its last sample.
  // Bound this test-only ring to ~40 s at the production 40 ms cadence.
  const packets = new Map()
  const arrival = (sample) => packets.get(Math.ceil(sample / 640) * 640)
  const processing = (to, target) => {
    const end = Math.round(to * 16)
    const time = packets.get(end) ?? packets.get(Math.ceil(end / 640) * 640)
    if (time !== undefined) target.push(clock() - time)
  }
  const tracks = []
  window.ended = () => tracks.every((t) => t.readyState === 'ended')
  window.activeAudio = () =>
    tracks.filter((t) => t.kind === 'audio' && t.enabled && t.readyState === 'live').length
  // about:blank documents created during accessibility checks have no API.
  if (!navigator.mediaDevices) return
  const share = navigator.mediaDevices.getDisplayMedia?.bind(navigator.mediaDevices)
  if (share)
    navigator.mediaDevices.getDisplayMedia = async (options) => {
      x.shareRequests++
      const stream = await share(options)
      tracks.push(...stream.getTracks())
      x.captured = stream.getVideoTracks()[0]?.getSettings().displaySurface
      return stream
    }
  // Even if the app asks, no test can open a physical microphone.
  navigator.mediaDevices.getUserMedia = async () => {
    x.micRequests++
    if (!window.allowFixtureMic) throw new DOMException('Virtual mic disabled', 'NotAllowedError')
    const micOptions = window.fixtureLatency ? { latencyHint: window.fixtureLatency } : undefined
    const ac = (window.virtualMic = new AudioContext(micOptions))
    x.micClock = { rate: ac.sampleRate, base: ac.baseLatency }
    await ac.resume()
    const dest = (window.virtualOutput = ac.createMediaStreamDestination())
    tracks.push(...dest.stream.getTracks())
    return dest.stream
  }
  const Worklet = window.AudioWorkletNode
  window.AudioWorkletNode = class extends Worklet {
    constructor(...args) {
      super(...args)
      if (this.context) x.recorderClock = { rate: this.context.sampleRate, base: this.context.baseLatency }
      this.port.addEventListener('message', ({ data }) => {
        if (!data) return
        window.packetAudit?.capture(data)
        const packet = Array.isArray(data) ? data[0] : data
        const ms = clock()
        if (!x.start) x.start = ms - (1000 * packet.length) / 16000
        if (x.last) x.longestGap = Math.max(x.longestGap, ms - x.last)
        x.last = ms
        x.samples += packet.length
        x.packets++
        packets.set(x.samples, ms)
        if (packets.size > 1024) packets.delete(packets.keys().next().value)
        if (Array.isArray(data) && data[1].length !== packet.length) x.badLane++
        x.videoEnded = tracks.filter((t) => t.kind === 'video').every((t) => t.readyState === 'ended')
      })
    }
  }
  const Actual = window.Worker
  window.Worker = class extends Actual {
    constructor(...args) {
      super(...args)
      const pending = new Map()
      const probes = new Map()
      // Review-only PCM is bounded replay, never new captured speech.
      const review = new Map()
      let init = -1
      const send = this.postMessage.bind(this)
      this.postMessage = (request, ...rest) => {
        if (request?.review) {
          const type = request.message.type
          review.set(request.id, clock())
          x.review.messages++
          if (type === 'start') x.review.starts++
          if (type === 'detect') x.review.probes++
          if (type === 'chunk') x.review.samples += request.message.pcm.length
          return send(request, ...rest)
        }
        if (request?.message?.type === 'init') init = request.id
        if (request?.message?.type === 'start') {
          window.delivery?.begin()
          x.starts.push({
            at: (request.message.origin ?? x.asrSamples) / 16000,
            lang: request.message.lang,
            selectedAt: x.samples / 16000,
          })
        }
        if (request?.message?.type === 'start' && x.languages.at(-1)?.lang !== request.message.lang) {
          x.languages.push({ at: (request.message.origin ?? x.asrSamples) / 16000, lang: request.message.lang })
        }
        if (request?.type === 'feed')
          window.packetAudit?.speaker(request.offset, request.first, request.second)
        if (request?.message?.type === 'detect') {
          window.packetAudit?.detect(request.id, request.message.sample)
          probes.set(request.id, { at: (request.message.origin ?? x.asrSamples) / 16000, seconds: request.message.sample.length / 16000 })
        }
        if (request?.message?.type === 'chunk') {
          const end = window.packetAudit?.decoder(request.message.pcm,request.message.origin)
          const latest = x.starts.at(-1)
          if (end !== undefined && latest && latest.voiceAt === undefined)
            latest.voiceAt = (end - request.message.pcm.length) / 16000
          x.asrSamples += request.message.pcm.length
          window.delivery?.chunk(request.message.pcm.length, end ?? x.asrSamples)
          pending.set(request.id, (end ?? x.asrSamples) / 16)
        }
        send(request, ...rest)
      }
      this.addEventListener('message', ({ data }) => {
        const elapsed = clock() - x.start
        if (review.has(data.id)) {
          x.review.replies++
          if (data.error) x.review.errors++
          x.review.latency.push(clock() - review.get(data.id))
          review.delete(data.id)
          return
        }
        if (data.id === init) x.asrThreads = data.result
        if (probes.has(data.id)) {
          x.probes.push({
            ...probes.get(data.id),
            lang: data.result?.language,
            probability: data.result?.probability,
          })
          probes.delete(data.id)
        }
        window.packetAudit?.response(data.id, data.result)
        if (pending.has(data.id)) {
          const end = pending.get(data.id)
          pending.delete(data.id)
          if (x.start && !x.file && Array.isArray(data.result) && data.result.length) {
            x.asrDelay.push(elapsed - end)
            processing(end, x.asrPipeline)
          }
        }
        if (Array.isArray(data.result)) {
          if (window.delivery) window.delivery.progress(data.result, clock(), arrival)
          for (const event of data.result) {
            if (event.type === 'partial' || event.type === 'commit') {
              if (!x.firstAsr && (event.open?.length || event.tail?.length || event.words?.length))
                x.firstAsr = elapsed
              x.asrUpdates++
              x.lastAsrSec = x.samples / 16000
              if (event.type === 'commit') x.asrCommits++
            }
          }
        }
        if (data.type === 'status')
          x.statuses.push({ at: (x.file ? x.asrSamples : x.samples) / 16000, elapsed, ...data.backend })
        if (data.type !== 'patch') return
        const p = data.patch
        if (p.final) {
          x.confirmed++
          return
        }
        if (p.end <= x.through) x.duplicates++
        if (p.gap) x.gaps += p.gap
        if (x.start && !x.file) {
          if (window.delivery) window.delivery.patch(x.through, p.end, p.turns, clock(), arrival)
          x.delay.push(elapsed - p.end * 1000)
          processing(p.end * 1000, x.speakerPipeline)
        }
        if (x.file && x.lastPatch) x.speakerTimes.push(elapsed - x.lastPatch)
        x.lastPatch = elapsed
        x.patches++
        if (!x.firstLabel && p.turns.some((t) => !t.speaker.endsWith('-unknown'))) {
          x.firstLabel = elapsed
          if (!x.file) {
            const watch = () => {
              const tag = document
                .querySelector('.voice-key button[aria-label^="Rename throughout"]')
                ?.closest('.voice-key')
              const box = tag?.getBoundingClientRect()
              if (box && box.width > 0 && box.height > 0 && box.top < innerHeight && box.bottom > 0)
                x.uiLabel = clock() - x.start
              else if (clock() - x.start - elapsed < 15000) requestAnimationFrame(watch)
            }
            requestAnimationFrame(watch)
          }
        }
        for (const t of p.turns) {
          const start = Math.max(x.through, t.start)
          if (start < t.end)
            x.live.push({ start, end: t.end, speaker: p.aliases?.[t.speaker] ?? t.speaker, source: t.source })
        }
        x.through = p.end
      })
    }
  }
})()
