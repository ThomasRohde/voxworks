// Installed after both profile reloads, before capture. No recognition results modified.
;(() => {
  const x = Reflect.get(window, 'measurements')
  const clock = () => performance.now()
  const began = clock()
  const log = { began, preload: [], probes: 0, changes: [], requests: [] }
  Reflect.set(window, 'pairLog', log)
  const begin = () => {
    const active = document.querySelector('.pair-status')
    const label = active.dataset.language === 'da-DK' ? 'en-GB' : 'da-DK'
    log.changes.push({
      at: clock(),
      sample: x.samples,
      queued: (x.samples - x.asrSamples) / 16,
      visible: document.visibilityState,
      focus: document.hasFocus(),
      label,
    })
  }
  document.addEventListener(
    'keydown',
    (e) => {
      if (
        e.key === 'F8' &&
        !e.repeat &&
        !e.shiftKey &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !document.querySelector('dialog[open]')
      )
        begin()
    },
    true,
  )
  document.addEventListener(
    'click',
    (e) => {
      if (e.target?.closest('.pair-swap')) begin()
    },
    true,
  )
  new MutationObserver(() => {
    const latest = log.changes.at(-1)
    if (!latest || latest.feedback !== undefined) return
    const now = document.querySelector('.pair-status')
    if (now?.dataset.language !== latest.label) return
    latest.feedback = clock()
    requestAnimationFrame(() => {
      latest.frame = clock()
    })
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-language'] })
  const Native = window.Worker
  window.Worker = class extends Native {
    constructor(url, options) {
      super(url, options)
      const send = this.postMessage.bind(this)
      let current,
        requestId = -1,
        endId = -1
      this.postMessage = (e, transfer) => {
        const m = e?.message
        if (m?.type === 'detect') log.probes++
        if (!e.review && m?.type === 'prepare') log.preload.push(m.lang)
        if (!e.review && m?.type === 'start') {
          current = { lang: m.lang, sent: clock(), sample: m.origin ?? x.asrSamples }
          log.requests.push(current)
          requestId = e.id
        }
        if (!e.review && m?.type === 'finish' && current) {
          current.flush = clock()
          endId = e.id
        }
        if (!e.review && m?.type === 'chunk' && current) {
          current.firstPacket ??= clock()
          current.firstAt ??= m.origin ?? x.asrSamples
          current.end = (m.origin ?? x.asrSamples) + m.pcm.length
        }
        if (transfer) send(e, transfer)
        else send(e)
      }
      this.addEventListener('message', ({ data }) => {
        if (!current) return
        if (data.id === endId) current.flushed = clock()
        if (data.id === requestId && !data.error) current.ready = clock()
        if (
          Array.isArray(data.result) &&
          data.result.some((v) => v.words?.length || v.open?.length || v.tail?.length)
        )
          current.firstWords ??= clock()
      })
    }
  }
})()
