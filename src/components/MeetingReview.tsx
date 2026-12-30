import { useMemo, useState, useRef, useEffect } from 'react'
import { FilePlus2, Play, Square, Search } from 'lucide-react'
import { activeProfile, clock, type Doc } from '../../shared/schema.ts'
import { cues, excerpts, meetingNote, type Cue, type Excerpt } from '../../shared/meeting.ts'
import { useStudio, openDoc, notify, panel } from '../store.ts'
import { registerMessages, useText } from '../i18n.ts'
import labels from '../locales/meeting-review.txt?raw'
import { Dialog } from './ui.tsx'
import { usePlayback } from './Playback.tsx'

registerMessages(labels)
const filters = ['all', ...cues, 'selected'] as const
type Filter = (typeof filters)[number]

export function MeetingReview({ doc }: { doc: Doc }) {
  const t = useText()
  const { data, busy } = useStudio()
  const [filter, show] = useState<Filter>('all')
  const [query, search] = useState('')
  const [selected, select] = useState(() => new Set<string>())
  const [clip, setClip] = useState<Excerpt>()
  const first = doc.sections[0]
  const file = doc.kind === 'transcribe'
  const { audio, track } = usePlayback(
    file ? doc.id : first.id,
    file ? undefined : first.audioId,
    undefined,
    file ? 0 : first.audioOffset,
  )
  const all = useMemo(() => excerpts(doc), [doc])
  const picked = all.filter((row) => selected.has(row.id))
  const rows = all.filter((row) => row.text.toLowerCase().includes(query.trim().toLowerCase()))
  const match = (row: Excerpt, f: Filter) =>
    f === 'all' || (f === 'selected' ? selected.has(row.id) : row.categories.includes(f))
  const visible = rows.filter((row) => match(row, filter))
  const [limit, more] = useState(60)
  const label = (k: Filter) => (k === 'all' ? t('all') : t('cue_' + k))
  const results = useRef<HTMLDivElement>(null)
  useEffect(() => {
    more(60)
    if (results.current) results.current.scrollTop = 0
  }, [filter, query])
  useEffect(() => {
    const el = audio.current
    if (!track || !el) return
    const url = URL.createObjectURL(track.blob)
    el.src = url
    return () => {
      el.pause()
      el.removeAttribute('src')
      URL.revokeObjectURL(url)
    }
  }, [track, audio])
  function toggle(row: Excerpt) {
    const set = new Set(selected)
    if (set.has(row.id)) set.delete(row.id)
    else set.add(row.id)
    select(set)
  }
  function stop() {
    audio.current?.pause()
    setClip(undefined)
  }
  function play(row: Excerpt) {
    const el = audio.current
    if (!track || !el || row.start === undefined) return
    if (clip === row) return stop()
    setClip(row)
    el.currentTime = Math.max(0, row.start - track.offset - 0.2)
    void el.play().catch(() => {
      stop()
      notify('unsupported')
    })
  }
  function create() {
    if (!picked.length || busy) return
    openDoc(meetingNote(doc, activeProfile(data), t('meetingNote'), picked))
  }
  return (
    <Dialog wide title={t('meetingReview')}>
      <audio
        ref={audio}
        onEnded={stop}
        onTimeUpdate={(e) => {
          if (clip?.end !== undefined && track && e.currentTarget.currentTime + track.offset > clip.end + 0.2)
            stop()
        }}
      />
      <small>{t('quoteGuide')}</small>
      <label className="search quote-search">
        <Search />
        <input
          type="search"
          data-start
          autoComplete="off"
          spellCheck={false}
          aria-label={t('search')}
          placeholder={t('search')}
          value={query}
          onChange={(e) => {
            stop()
            search(e.target.value)
          }}
        />
      </label>
      <div className="quote-tabs">
        {filters.map((f) => (
          <button
            key={f}
            aria-pressed={filter === f}
            onClick={() => {
              stop()
              show(f)
            }}
          >
            {label(f)} <span>{rows.filter((row) => match(row, f)).length}</span>
          </button>
        ))}
      </div>
      <div className="quote-items" ref={results}>
        {!visible.length && <p>{t('noResults')}</p>}
        {visible.slice(0, limit).map((row) => {
          const canPlay =
            track &&
            row.start !== undefined &&
            row.start >= track.offset &&
            row.start < track.offset + track.duration
          return (
            <div key={row.id} className="quote" data-selected={selected.has(row.id)}>
              <label>
                <input type="checkbox" checked={selected.has(row.id)} onChange={() => toggle(row)} />
                <span>{row.text}</span>
              </label>
              <div className="quote-source">
                {row.start !== undefined &&
                  (canPlay ? (
                    <button
                      className="link"
                      aria-label={t(clip === row ? 'stop' : 'play') + ' ' + clock(row.start)}
                      onClick={() => play(row)}
                    >
                      {clip === row ? <Square /> : <Play />}
                      {clock(row.start)}
                    </button>
                  ) : (
                    <time>{clock(row.start)}</time>
                  ))}
                {row.categories.map((k: Cue) => (
                  <small key={k}>{label(k)}</small>
                ))}
              </div>
            </div>
          )
        })}
        {visible.length > limit && (
          <button className="bordered" onClick={() => more(limit + 60)}>
            {t('moreQuotes')}
          </button>
        )}
      </div>
      <div className="actions wrap quote-actions">
        <small aria-live="polite">
          {t('cue_selected')} · {picked.length}
        </small>
        <span className="grow" />
        <button className="bordered" onClick={() => panel()}>
          {t('cancel')}
        </button>
        <button className="primary" disabled={busy || !picked.length} onClick={create}>
          <FilePlus2 />
          {t('makeNote')}
        </button>
      </div>
    </Dialog>
  )
}
