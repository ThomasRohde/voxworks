import { useMemo, useRef, useState, useLayoutEffect, type ReactNode } from 'react'
import {
  ArrowDownToLine,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  PencilLine,
  SlidersHorizontal,
  UsersRound,
  AudioLines,
  Play,
} from 'lucide-react'
import { clock, newId, type SpeakerSheet, type Doc } from '../../shared/schema.ts'
import { joinWords } from '../../shared/asr.ts'
import {
  scopeFor,
  sheetFor,
  replaceSheet,
  rename,
  reassign,
  assignGap,
  participants,
  numberFor,
  unknown,
  labelFor,
  emptySheet,
} from '../../shared/speakers/document.ts'
import { transcript, describe, type Utterance } from '../../shared/speakers/transcript.ts'
import type { BackendStatus, SpeakerTurn } from '../../shared/speakers/types.ts'
import { configure, patchDoc, useStudio, panel } from '../store.ts'
import { useDraftWords, useSpeakerStats, useStableBoundary } from '../speech/controller.ts'
import { useText } from '../i18n.ts'
import { checkpointSpeakers } from '../editing.ts'
import { Dialog, IconButton, Picker, Row } from './ui.tsx'
import './speakers.css'

const sourceName = (c: SpeakerTurn['source'] | NonNullable<SpeakerTurn['surface']>) =>
  (
    ({
      mic: 'microphone',
      browser: 'tabAudio',
      window: 'windowAudio',
      monitor: 'systemAudio',
      shared: 'sharedAudio',
      manual: 'assigned',
      file: 'audioFile',
    }) as const
  )[c]
function backendKey(b: BackendStatus) {
  if (b.active === 'gpu') return 'usingGpu'
  if (b.active === 'checking') return 'testingGpu'
  if (b.active === 'unavailable') return 'speakerError'
  if (b.reason === 'slower') return 'cpuFaster'
  if (b.reason === 'blocked' || b.reason === 'unsupported') return 'cpuAvailable'
  return b.reason ? 'cpuFallback' : 'CPU'
}

function measured(b: BackendStatus) {
  const ms =
    b.cpuMs && b.gpuMs ? 'CPU ' + Math.round(b.cpuMs) + ' ms · WebGPU ' + Math.round(b.gpuMs) + ' ms' : ''
  return [ms, b.adapter].filter(Boolean).join(' · ')
}

export function SpeakerPerformance() {
  const stats = useSpeakerStats()
  const t = useText()
  const { busy } = useStudio()
  if (!stats) return null
  const b = stats.backend
  const details = measured(b)
  return (
    <div className="speaker-performance row-label" role="status" aria-atomic="true">
      <small>{t(busy ? 'speakerActive' : 'speakerRun')}</small>
      <strong>{t(backendKey(b))}</strong>
      {details && <small>{details}</small>}
    </div>
  )
}

export function SpeakerToggle() {
  const { data, busy } = useStudio()
  const t = useText()
  return (
    <button
      className="voice-toggle"
      disabled={busy}
      aria-pressed={!!data.settings.speakers}
      title={t('speakerHelp')}
      onClick={() => configure({ speakers: !data.settings.speakers })}
    >
      <UsersRound />
      {t('speakers')}
      <span className="voice-switch" aria-hidden="true" />
    </button>
  )
}

export function Backend({ scope }: { scope?: string }) {
  const stats = useSpeakerStats(scope)
  const t = useText()
  if (!stats) return null
  const b = stats.backend
  const detail = [t('performance'), measured(b)].filter(Boolean).join(' · ')
  const warning = stats.dropped > 0 || stats.queue > 3 || b.active === 'unavailable'
  return (
    <div
      className="voice-backend"
      data-backend={b.active}
      data-reason={b.reason}
      data-warning={warning}
      data-stats={JSON.stringify(stats)}
    >
      <button className="link" onClick={() => panel('settings')} title={detail} aria-description={detail}>
        <SlidersHorizontal />
        {t(backendKey(b))}
      </button>
      {stats.dropped > 0 ? (
        <span role="alert">
          {t('speakerGap')} · {stats.dropped.toFixed(1)} s
        </span>
      ) : (
        stats.queue > 3 && (
          <span>
            {t('speakerLag')} · {stats.queue.toFixed(1)} s
          </span>
        )
      )}
    </div>
  )
}

type Selected = { id: string; row?: Utterance }
function Manage({
  doc,
  sheet,
  selected,
  close,
}: {
  doc: Doc
  sheet: SpeakerSheet
  selected: Selected
  close: () => void
}) {
  const { busy } = useStudio()
  const { id, row } = selected
  const t = useText()
  const name = (key: string) => labelFor(sheet, key, t('speaker'), t('unclear'))
  const [value, setValue] = useState(sheet.names[id] ?? '')
  const [mode, setMode] = useState(unknown(id) ? 'changeVoice' : 'renameVoice')
  const targets = participants(sheet).filter((p) => p.id !== id && !unknown(p.id))
  const [target, assign] = useState('')
  const [split, cut] = useState(String(Math.max(1, Math.floor((row?.tokens.length ?? 2) / 2))))
  const options = [
    'renameVoice',
    ...(row ? ['changeVoice'] : []),
    ...(row && row.tokens.length > 1 ? ['splitVoice'] : []),
    ...(targets.length && !unknown(id) ? ['mergeVoice'] : []),
  ].filter((v) => v !== 'renameVoice' || !unknown(id))
  const destination = mode === 'mergeVoice' ? target || targets[0]?.id : target
  function save() {
    patchDoc(doc.id, (d) => {
      const before = sheetFor(d, sheet.scope)
      if (!before) return {}
      let s = before
      if (mode === 'renameVoice') s = rename(s, id, value)
      else if (!busy) {
        const to = destination || newId()
        if (mode === 'mergeVoice') {
          s = reassign(s, id, to)
          s = rename(s, id, '')
        } else if (row) {
          const selected = row.turns.filter((t) => t.speaker === id)
          const first = selected[0],
            last = selected.at(-1)
          const start = mode === 'splitVoice' ? row.tokens[Number(split)]?.start : row.start
          if (start === undefined || row.end === undefined) return {}
          s = !row.ids.length
            ? assignGap(s, to, start, row.end)
            : reassign(
                s,
                id,
                to,
                mode !== 'splitVoice' && first && start - first.start < 0.6
                  ? Math.min(first.start, start)
                  : start,
                last && last.end - row.end < 0.6 ? Math.max(row.end, last.end) : row.end,
              )
        }
      }
      if (!busy && s !== before) checkpointSpeakers(d, before)
      return { speakers: replaceSheet(d, s) }
    })
    close()
  }
  return (
    <Dialog title={name(id)} close={close}>
      <form
        className="voice-form"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        {row && <blockquote>{row.text}</blockquote>}
        {!busy && (
          <Row label={t('edit')}>
            <Picker
              label={t('edit')}
              value={mode}
              options={options.map((value) => ({ value, name: t(value) }))}
              change={(v) => {
                setMode(v)
                assign('')
              }}
            />
          </Row>
        )}
        {mode === 'renameVoice' ? (
          <label>
            {t('renameVoice')}
            <input
              data-start
              maxLength={64}
              autoComplete="off"
              placeholder={t('speaker') + ' ' + numberFor(sheet, id)}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
        ) : (
          <>
            {mode === 'splitVoice' && row && (
              <Row label={t('splitStart')}>
                <Picker
                  label={t('splitStart')}
                  value={split}
                  change={cut}
                  options={row.tokens.slice(1).map((token, i) => ({
                    value: String(i + 1),
                    name: clock(token.start ?? 0) + ' · ' + token.value.trim(),
                  }))}
                />
              </Row>
            )}
            <Row label={t('moveVoice')}>
              <Picker
                label={t('moveVoice')}
                value={destination ?? ''}
                change={assign}
                options={[
                  ...(mode === 'mergeVoice' ? [] : [{ value: '', name: t('addVoice') }]),
                  ...targets.map((p) => ({ value: p.id, name: name(p.id) })),
                ]}
              />
            </Row>
          </>
        )}
        <small>{t(busy ? 'speakerEditing' : mode === 'mergeVoice' ? 'mergeWarning' : 'speakerRule')}</small>
        <div className="actions">
          <button type="button" className="bordered" onClick={close}>
            {t('cancel')}
          </button>
          <button className="primary" type="submit">
            <CircleCheck />
            {t('save')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

const color = (sheet: SpeakerSheet, id: string) =>
  unknown(id) ? 'var(--muted)' : 'var(--voice-' + ((numberFor(sheet, id) - 1) % 6) + ')'
function Timeline({
  sheet,
  duration,
  jump,
  selected,
  at,
}: {
  sheet: SpeakerSheet
  duration: number
  jump: (time: number) => void
  selected: string
  at: number
}) {
  const t = useText()
  const lanes = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const turn of sheet.turns) {
      let row = map.get(turn.speaker)
      if (!row) map.set(turn.speaker, (row = []))
      row.push(
        'M' + ((1000 * turn.start) / duration).toFixed(2) + ' 0H' + ((1000 * turn.end) / duration).toFixed(2),
      )
    }
    return [...map.entries()]
  }, [sheet, duration])
  if (!lanes.length) return null
  return (
    <div className="voice-strip" style={{ height: Math.min(50, Math.max(20, lanes.length * 7 + 6)) }}>
      <svg aria-hidden="true" viewBox={'0 0 1000 ' + lanes.length * 6} preserveAspectRatio="none">
        {lanes.map(([id, path], i) => (
          <path
            key={id}
            d={path.join('')}
            stroke={color(sheet, id)}
            opacity={!selected || selected === id ? 1 : 0.22}
            strokeWidth="4"
            transform={'translate(0 ' + (i * 6 + 3) + ')'}
          />
        ))}
      </svg>
      <input
        type="range"
        min="0"
        max={duration}
        value={Math.max(at, 0)}
        step=".1"
        aria-valuetext={clock(Math.max(at, 0))}
        onChange={(e) => jump(e.currentTarget.valueAsNumber)}
        aria-label={t('timeline')}
      />
    </div>
  )
}

function Draft({ sheet, follow, empty }: { sheet: SpeakerSheet; follow: boolean; empty: boolean }) {
  const words = useDraftWords()
  const t = useText()
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const list = ref.current?.parentElement
    if (follow && list) list.scrollTop = list.scrollHeight
  }, [words, follow])
  if (!words?.length)
    return empty ? (
      <p className="voice-empty">
        <AudioLines />
        {t('speakerWait')}
      </p>
    ) : null
  const rows = transcript([{ id: 'draft', text: joinWords(words), words }], sheet)
  return (
    <div ref={ref} role="status">
      {rows.map((r, i) => (
        <div key={i} className="voice-row">
          <div className="voice-index">
            <time>{clock(r.start ?? 0)}</time>
            {r.turns.length > 0 && (
              <small>
                {[...new Set(r.turns.map((turn) => t(sourceName(turn.surface ?? turn.source))))].join(' + ')}
              </small>
            )}
          </div>
          <div>
            <header>
              {r.ids.length > 0 && (
                <b className="voice-tag">
                  <i style={{ background: color(sheet, r.ids[0]) }} />
                  {describe(sheet, r.ids, t)}
                </b>
              )}
              <small>{t('draftSpeaker')}</small>
              {r.overlap && <small>{t('together')}</small>}
              {r.uncertain && !!r.ids.length && <small>{t('checkSpeaker')}</small>}
            </header>
            <p className="live-words">{r.text}</p>
          </div>
        </div>
      ))}
    </div>
  )
}
const pageSize = 48
export function Conversation({
  doc,
  children,
  seek,
  time = -1,
  editing = false,
  playableFrom = 0,
}: {
  doc: Doc
  children: ReactNode
  seek?: (n: number) => void
  time?: number
  editing?: boolean
  playableFrom?: number
}) {
  const scope = scopeFor(doc)
  const found = sheetFor(doc, scope)
  const sheet = useMemo(() => found ?? emptySheet(scope), [scope, found])
  const stats = useSpeakerStats(scope)
  const stable = useStableBoundary(scope)
  const { busy } = useStudio()
  const t = useText()
  const [text, setText] = useState(false)
  const [filter, show] = useState('')
  const [manage, select] = useState<Selected>()
  const [cursor, go] = useState(-1)
  const [scrub, mark] = useState<{ at: number; head: number }>()
  const [follow, setFollow] = useState(true)
  const scroll = useRef<HTMLDivElement>(null)
  const wasFollowing = useRef(false)
  const lastPlayback = useRef(-1)
  const live = busy && !!stats
  const present = !!(sheet.turns.length || sheet.missed || stats)
  const open = present && !editing && !text
  const people = useMemo(() => participants(sheet), [sheet])
  const chosen = people.some((p) => p.id === filter) ? filter : ''
  const all = useMemo(
    () =>
      open ? transcript(doc.kind === 'transcribe' ? doc.sections : [doc.sections[doc.index]], sheet) : [],
    [open, doc.sections, doc.index, doc.kind, sheet],
  )
  const rows = useMemo(() => (chosen ? all.filter((row) => row.ids.includes(chosen)) : all), [all, chosen])
  const current =
    live && follow ? Math.max(0, rows.length - 1) : Math.min(rows.length - 1, Math.max(cursor, 0))
  const start = Math.min(Math.max(0, rows.length - pageSize), Math.max(0, current - Math.floor(pageSize / 2)))
  const duration = Math.max(
    1,
    doc.duration ?? 0,
    doc.sections[doc.index].duration,
    sheet.turns.at(-1)?.end ?? 0,
    stats?.seconds ?? 0,
  )
  function jump(index: number, play = false, position?: number) {
    setFollow(false)
    go(index)
    const seconds = rows[index]?.start
    const at = position ?? seconds
    mark(play || at === undefined ? undefined : { at, head: time })
    if (play && seconds !== undefined) seek?.(seconds)
  }
  function navigate(seconds: number) {
    const index = rows.findIndex((row) => row.end !== undefined && row.end >= seconds)
    jump(index < 0 ? rows.length - 1 : index, false, seconds)
  }
  useLayoutEffect(() => {
    const list = scroll.current
    const ended = wasFollowing.current && !live
    wasFollowing.current = live && follow
    if (!list) return
    // On Stop keep a long call at the last turn. Otherwise the virtualized
    // slice jumps to the first page with the scrollbar at its old bottom.
    if (ended && rows.length && list.scrollHeight > list.clientHeight) {
      go(rows.length - 1)
      list.scrollTop = list.scrollHeight
      return
    }
    if (live && follow) list.scrollTop = list.scrollHeight
    else if (cursor >= 0) list.querySelector('[data-chosen=true]')?.scrollIntoView({ block: 'nearest' })
    else list.scrollTop = 0
  }, [current, live, follow, cursor, open, rows])
  useLayoutEffect(() => {
    const previous = lastPlayback.current
    lastPlayback.current = time
    if (live || !open || time < 0 || time === previous) return
    const playing = rows.findIndex(
      (r) => r.start !== undefined && r.end !== undefined && r.start <= time && time < r.end,
    )
    if (playing >= 0 && playing !== current) go(playing)
  }, [time, live, open, rows, current])
  if (!present || editing) return children
  return (
    <>
      <div className="voice-bar">
        <div role="group" aria-label={t('speakers')}>
          <button aria-pressed={open} onClick={() => setText(false)}>
            <UsersRound />
            {t('speakerView')}
          </button>
          <button aria-pressed={!open} onClick={() => setText(true)}>
            <PencilLine />
            {t('textView')}
          </button>
        </div>
        <Backend scope={scope} />
      </div>
      {!open ? (
        children
      ) : (
        <section className="conversation" aria-label={t('speakerView')}>
          {!!people.length && (
            <div className="voice-filters" role="group" aria-label={t('speakerTime')}>
              <button
                aria-pressed={!chosen}
                onClick={() => {
                  show('')
                  go(-1)
                  mark(undefined)
                  setFollow(true)
                }}
              >
                {t('all')}
              </button>
              {people.map((p) => (
                <div key={p.id} className="voice-key" data-on={p.id === chosen}>
                  <button
                    aria-pressed={p.id === chosen}
                    title={[...p.sources].map((c) => t(sourceName(c))).join(' + ')}
                    onClick={() => {
                      show(chosen === p.id ? '' : p.id)
                      go(0)
                      mark(undefined)
                      setFollow(false)
                    }}
                  >
                    <i style={{ background: color(sheet, p.id) }} />
                    <b>{describe(sheet, [p.id], t)}</b>
                    <time>{clock(p.seconds)}</time>
                  </button>
                  {!unknown(p.id) && (
                    <IconButton
                      label={t('renameVoice') + ' · ' + describe(sheet, [p.id], t)}
                      onClick={() => select({ id: p.id })}
                    >
                      <PencilLine />
                    </IconButton>
                  )}
                </div>
              ))}
            </div>
          )}
          <Timeline
            sheet={sheet}
            duration={duration}
            selected={chosen}
            jump={navigate}
            at={
              live && follow
                ? duration
                : !follow && scrub && scrub.head === time
                  ? scrub.at
                  : time >= 0
                    ? time
                    : (rows[current]?.start ?? 0)
            }
          />
          <div
            className="voice-scroll"
            ref={scroll}
            onWheel={(e) => {
              if (e.deltaY < 0 && live && follow) {
                go(current)
                setFollow(false)
              }
            }}
            onTouchStart={() => {
              if (live && follow) {
                go(current)
                setFollow(false)
              }
            }}
          >
            {start > 0 && (
              <button className="link" onClick={() => jump(Math.max(0, start - 1))}>
                {t('earlierTurns')}
              </button>
            )}
            {!rows.length && (!live || chosen) && (
              <p className="voice-empty">
                <AudioLines />
                {t('noResults')}
              </p>
            )}
            {rows.slice(start, start + pageSize).map((row, i) => {
              const index = start + i
              const active = row.start !== undefined && time >= row.start && time < (row.end ?? 0)
              const provisional = live && (row.end ?? 0) > (stable ?? 0)
              const sources = [
                ...new Set(row.turns.map((turn) => t(sourceName(turn.surface ?? turn.source)))),
              ]
              return (
                <article
                  className="voice-row"
                  key={row.section + '-' + index}
                  data-playing={active}
                  data-current={index === current}
                  data-chosen={index === current && cursor >= 0}
                >
                  <div className="voice-index">
                    {row.start !== undefined &&
                      (seek && row.start >= playableFrom ? (
                        <button className="link" onClick={() => jump(index, true)}>
                          <Play />
                          {clock(row.start)}
                        </button>
                      ) : (
                        <time>{clock(row.start)}</time>
                      ))}
                    <small>{sources.join(' + ')}</small>
                  </div>
                  <div>
                    <header>
                      {row.ids.length ? (
                        row.ids.map((id) => (
                          <button
                            className="voice-tag"
                            key={id}
                            disabled={live && unknown(id)}
                            onClick={() => select({ id, row })}
                            title={t('edit')}
                          >
                            <i style={{ background: color(sheet, id) }} />
                            {describe(sheet, [id], t)}
                            <PencilLine />
                          </button>
                        ))
                      ) : row.start === undefined ? (
                        <small>{t('editedNote')}</small>
                      ) : (
                        <button
                          className="voice-tag"
                          disabled={live || !(row.end! > row.start)}
                          onClick={() => select({ id: 'manual-unknown', row })}
                          title={t('changeVoice')}
                        >
                          {t('unclear')}
                          <PencilLine />
                        </button>
                      )}
                      {provisional && <small>{t('draftSpeaker')}</small>}
                      {row.overlap && <small>{t('together')}</small>}
                      {row.uncertain && !!row.ids.length && <small>{t('checkSpeaker')}</small>}
                    </header>
                    <p>{row.text}</p>
                  </div>
                </article>
              )
            })}
            {start + pageSize < rows.length && (
              <button className="link" onClick={() => jump(start + pageSize)}>
                {t('laterTurns')}
              </button>
            )}
            {live && !chosen && <Draft sheet={sheet} follow={follow} empty={!rows.length} />}
          </div>
          <footer>
            <small>
              {sheet.missed ? t('speakerGap') + ' · ' + sheet.missed.toFixed(1) + ' s' : t('speakerRule')}
            </small>
            {live && !follow && (
              <button
                className="link"
                onClick={() => {
                  setFollow(true)
                  show('')
                  go(-1)
                }}
              >
                <ArrowDownToLine />
                {t('followLive')}
              </button>
            )}
            {!!rows.length && (
              <div>
                <IconButton
                  label={t('earlierTurns')}
                  disabled={current <= 0}
                  onClick={() => jump(current - 1)}
                >
                  <ChevronLeft />
                </IconButton>
                <span>
                  {current + 1} / {rows.length}
                </span>
                <IconButton
                  label={t('laterTurns')}
                  disabled={current === rows.length - 1}
                  onClick={() => jump(current + 1)}
                >
                  <ChevronRight />
                </IconButton>
              </div>
            )}
          </footer>
        </section>
      )}
      {manage && <Manage selected={manage} sheet={sheet} doc={doc} close={() => select(undefined)} />}
    </>
  )
}
