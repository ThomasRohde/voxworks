import { useEffect, useRef, useState } from 'react'
import { Pause, Play, RotateCcw, MonitorSpeaker } from 'lucide-react'
import type { Locale } from '../../shared/languages.ts'
import { rate, wavBlob } from '../../shared/audio.ts'
import { clock } from '../../shared/schema.ts'
import { registerMessages, translate } from '../i18n.ts'
import messages from '../locales/soundcheck.txt?raw'
import sampleUrl from '../samples/soundcheck.pcm.bin?url'
import './practice.css'

registerMessages(messages)

// This page deliberately has no capture or editor controls. It plays an
// attributed local sample in a separate tab through the ordinary audio path.
export function Practice({ language }: { language: Locale }) {
  const audio = useRef<HTMLAudioElement>(null)
  const [sample, load] = useState<{ duration: number; bars: number[] }>()
  const [at, move] = useState(0)
  const [playing, play] = useState(false)
  const [ended, end] = useState(false)
  const [error, fail] = useState(false)
  const t = (key: string) => translate(key, language)
  const title = 'Voxworks · ' + t('practiceTab')
  useEffect(() => {
    document.title = title
    const controller = new AbortController()
    const el = audio.current!
    let url = ''
    void (async () => {
      const res = await fetch(sampleUrl, { signal: controller.signal })
      if (!res.ok) throw Error()
      const data = new DataView(await res.arrayBuffer())
      controller.signal.throwIfAborted()
      if (data.byteLength !== 634880) throw Error()
      const pcm = Float32Array.from(
        { length: data.byteLength / 2 },
        (_, i) => data.getInt16(i * 2, true) / 32768,
      )
      const bars = Array.from({ length: 128 }, (_, i) => {
        let max = 0
        for (let j = (i * pcm.length) / 128; j < ((i + 1) * pcm.length) / 128; j++)
          max = Math.max(max, Math.abs(pcm[j]))
        return 2 + Math.min(54, Math.sqrt(max) * 74)
      })
      url = URL.createObjectURL(wavBlob([pcm]))
      el.src = url
      load({ duration: pcm.length / rate, bars })
    })().catch(() => {
      if (!controller.signal.aborted) fail(true)
    })
    return () => {
      controller.abort()
      el.pause()
      el.removeAttribute('src')
      if (url) URL.revokeObjectURL(url)
    }
  }, [title])
  function toggle() {
    const el = audio.current!
    if (playing) el.pause()
    else void el.play().catch(() => fail(true))
  }
  return (
    <main className="practice">
      <article>
        <header>
          <img width={32} height={32} src="./icons/mark.svg" alt="" />
          {title}
        </header>
        <h1>
          <span lang="da">Dansk</span> <em>+</em> <span lang="en">English</span>
        </h1>
        <div className="practice-deck">
          <audio
            ref={audio}
            onPlay={() => {
              play(true)
              end(false)
              fail(false)
            }}
            onPause={() => play(false)}
            onTimeUpdate={(e) => move(e.currentTarget.currentTime)}
            onEnded={() => {
              end(true)
              play(false)
            }}
          />
          <div className="practice-wave" aria-hidden="true">
            {sample?.bars.map((h, i) => (
              <i key={i} style={{ height: h }} data-on={i < (128 * at) / sample.duration} />
            ))}
          </div>
          <div className="practice-controls">
            <button onClick={toggle} disabled={!sample}>
              {playing ? <Pause /> : ended ? <RotateCcw /> : <Play />}
              {t(playing ? 'pause' : 'playSample')}
            </button>
            <time>
              {clock(at)} / {clock(sample?.duration ?? 0)}
            </time>
          </div>
        </div>
        {error && (
          <p role="alert" className="danger">
            {t('audioError')}
          </p>
        )}
        <ol>
          {['practiceGuide', 'practiceShare', 'practicePlay'].map((key) => (
            <li key={key}>{t(key)}</li>
          ))}
        </ol>
        <footer>
          <small>
            <MonitorSpeaker />
            {t('practiceSave')}
          </small>
          <small>FLEURS · Conneau et al. · CC BY 4.0 · {t('levelled')}</small>
        </footer>
      </article>
    </main>
  )
}
