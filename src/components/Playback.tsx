import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { diffArrays } from 'diff'
import { Pause, Play, Download } from 'lucide-react'
import {reviewedWords} from '../../shared/quality/lens.ts'
import { clock, type Section } from '../../shared/schema.ts'
import { playback, type Playback } from '../speech/media.ts'
import { useText } from '../i18n.ts'
import { notify } from '../store.ts'
import { IconButton, downloadFile } from './ui.tsx'

export function usePlayback(id: string, audioId?: string, revision?: string, offset = 0, enabled = true) {
  const [track, setTrack] = useState<Playback>()
  const [time, setTime] = useState(-1)
  const audio = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    let disposed = false
    setTrack(undefined)
    setTime(-1)
    if (!enabled) return
    playback(id, audioId, offset)
      .then((p) => {
        if (!disposed) setTrack(p)
      })
      .catch(() => notify('audioMissing'))
    return () => {
      disposed = true
    }
  }, [id, audioId, revision, offset, enabled])
  const seek = useCallback(
    (seconds: number) => {
      const element = audio.current
      if (!element || !track || seconds < track.offset) return
      const review = element.closest('details')
      if (review) review.open = true
      element.currentTime = Math.max(0, seconds - track.offset)
      setTime(seconds)
      void element.play().catch(() => notify('unsupported'))
    },
    [track],
  )
  return { track, audio, time, setTime, seek }
}
type Player = {
  track: Playback
  audio: RefObject<HTMLAudioElement | null>
  time: number
  setTime: (n: number) => void
}
export function Player({ track, audio, time, setTime }: Player) {
  const t = useText()
  const canvas = useRef<HTMLCanvasElement>(null)
  const [playing, setPlaying] = useState(false)
  const pos = Math.max(0, time - track.offset)
  const progress = pos / track.duration || 0
  useEffect(() => {
    const el = audio.current!
    const url = URL.createObjectURL(track.blob)
    el.src = url
    return () => {
      el.pause()
      el.removeAttribute('src')
      URL.revokeObjectURL(url)
    }
  }, [audio, track])
  useEffect(() => {
    const node = canvas.current!
    function draw() {
      const w = (node.width = Math.round(node.clientWidth * devicePixelRatio))
      const h = (node.height = Math.round(node.clientHeight * devicePixelRatio))
      const ctx = node.getContext('2d')!
      const step = Math.max(2, Math.round(3 * devicePixelRatio))
      const peaks = track.peaks
      for (let x = 0; x < w; x += step) {
        ctx.fillStyle = x < w * progress ? '#ff602c' : '#a0aaa4'
        const peak = Math.max(
          0,
          ...peaks.slice(Math.floor((x / w) * peaks.length), Math.ceil(((x + step) / w) * peaks.length)),
        )
        const height = Math.max(2, Math.sqrt(peak) * h)
        ctx.fillRect(x, (h - height) / 2, step * 0.63, height)
      }
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(node)
    return () => observer.disconnect()
  }, [track, progress])
  useEffect(() => {
    if (!playing) return
    const timer = setInterval(() => setTime((audio.current?.currentTime ?? 0) + track.offset), 50)
    return () => clearInterval(timer)
  }, [playing, track, audio, setTime])
  return (
    <div className="player">
      <audio
        ref={audio}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime + track.offset)}
      />
      <IconButton
        label={t(playing ? 'pause' : 'play')}
        onClick={() => {
          const el = audio.current!
          if (el.paused) void el.play().catch(() => notify('unsupported'))
          else el.pause()
        }}
      >
        {playing ? <Pause /> : <Play />}
      </IconButton>
      <time>{clock(pos)}</time>
      <div className="wave">
        <canvas ref={canvas} aria-hidden="true" />
        <input
          type="range"
          min={0}
          step={0.01}
          max={track.duration}
          aria-label={t('seek')}
          value={Math.min(pos, track.duration)}
          onChange={(e) => {
            audio.current!.currentTime = Number(e.target.value)
            setTime(Number(e.target.value) + track.offset)
          }}
        />
      </div>
      <time>{clock(track.duration)}</time>
      <IconButton
        label={t('download')}
        onClick={() =>
          downloadFile(track.blob instanceof File ? track.blob.name : 'Voxworks.wav', track.blob)
        }
      >
        <Download />
      </IconButton>
    </div>
  )
}
// Equal words preserve exact timing. Edited spans inherit the nearest source word's anchor.
function align(s: Section) {
  const words = reviewedWords(s).filter((w) => w.text.trim())
  const tokens = s.text.match(/\S+/gu) ?? []
  const changes = diffArrays(
    words.map((w) => w.text),
    tokens,
    { maxEditLength: 500 },
  )
  const timed: { text: string; start: number; end: number }[] = []
  let i = 0,
    removed = 0
  if (!changes)
    return tokens.map((text, j) => ({ text, start: words[j]?.start ?? -1, end: words[j]?.end ?? -1 }))
  for (const c of changes) {
    if (c.removed) {
      removed = c.count
      i += removed
      continue
    }
    for (let j = 0; j < c.value.length; j++) {
      const w = c.added ? words[Math.min(words.length - 1, i - removed + j)] : words[i++]
      timed.push({ text: c.value[j], start: w?.start ?? -1, end: w?.end ?? -1 })
    }
    removed = 0
  }
  return timed
}
export const SyncedText = memo(function SyncedText({
  section,
  time,
  seek,
  offset = 0,
}: {
  section: Section
  time: number
  seek?: (n: number) => void
  offset?: number
}) {
  const timed = useMemo(() => align(section), [section])
  if (!seek) return <span className="transcript-text">{section.text}</span>
  const first = timed.findIndex((w) => w.start >= offset)
  return (
    <span
      className="transcript-text"
      onKeyDown={(e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
        const words = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.word:enabled')]
        const at = words.indexOf(e.target as HTMLButtonElement)
        if (at < 0) return
        e.preventDefault()
        const pos =
          e.key === 'Home' ? 0 : e.key === 'End' ? words.length - 1 : at + (e.key === 'ArrowRight' ? 1 : -1)
        words[pos]?.focus()
      }}
    >
      {timed.map((w, i) => (
        <span key={i}>
          <button
            type="button"
            className={'word' + (w.start >= 0 && time >= w.start && time < w.end ? ' current-word' : '')}
            title={clock(w.start)}
            tabIndex={i === first ? 0 : -1}
            disabled={w.start < offset}
            onClick={() => seek(w.start)}
          >
            {w.text}
          </button>{' '}
        </span>
      ))}
    </span>
  )
})
export function AudioReview({
  section,
  player,
}: {
  section: Section
  player: ReturnType<typeof usePlayback>
}) {
  const { track, audio, time, setTime, seek } = player
  const t = useText()
  if (!track) return null
  return (
    <details className="audio-review">
      <summary>
        {t('audio')} · {clock(track.duration)}
        {track.unsaved && <strong className="error"> · {t('unsavedAudio')}</strong>}
      </summary>
      <Player {...{ track, audio, time, setTime }} />
      <div className="audio-words">
        <SyncedText {...{ section, time, seek }} offset={track.offset} />
      </div>
    </details>
  )
}
