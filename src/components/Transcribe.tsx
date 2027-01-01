import {Examples} from './Examples.tsx'
import { useRef, useState } from 'react'
import { AudioLines, FileAudio, FileUp, Search, SquarePen, Check, Plus, Globe2 } from 'lucide-react'
import { clock, newId, type Doc, activeProfile } from '../../shared/schema.ts'
import { useText } from '../i18n.ts'
import { useStudio, fresh, patchDoc, display, notify } from '../store.ts'
import { EditorBar, Writing, Remember } from './Editor.tsx'
import { Recognition } from './Recorder.tsx'
import { Conversation, SpeakerToggle, Backend } from './Speakers.tsx'
import { VocabularyButton } from './VocabularyButton.tsx'
import { usePlayback, Player, SyncedText } from './Playback.tsx'
import { decode, addPeaks, rememberAudio } from '../speech/media.ts'
import { rate } from '../../shared/audio.ts'
import { IconButton, Language, size } from './ui.tsx'
import { start, cancel, useMeter, downloadBytes } from '../speech/controller.ts'
import { checkpoint } from '../editing.ts'

export function Transcribe({ doc }: { doc: Doc }) {
  const t = useText()
  const { busy, models, modelsChecked, data } = useStudio()
  const bytes = modelsChecked ? downloadBytes(activeProfile(data).recognition, models) : 0
  const meter = useMeter()
  const input = useRef<HTMLInputElement>(null)
  const [drag, setDrag] = useState(false)
  const [editing, setEditing] = useState('')
  const [search, setSearch] = useState(false)
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [revision, setRevision] = useState('')
  const [trial,showTrial]=useState(false)
  const { track, audio, time, setTime, seek } = usePlayback(doc.id, undefined, doc.source + revision)
  async function attach(file: File) {
    if (!doc.source) {
      start(doc, file)
      return
    }
    try {
      const source = await decode(file)
      if (file.name !== doc.source || Math.abs((doc.duration ?? 0) - source.duration) > 0.25)
        return notify('wrongAudio')
      const peaks = Array<number>(1600).fill(0)
      let n = 0
      for await (const chunk of source.chunks()) {
        addPeaks(peaks, chunk, n, source.duration * rate)
        n += chunk.length
      }
      const key = newId()
      rememberAudio(doc.id, { blob: file, duration: source.duration, peaks, offset: 0 })
      setRevision(key)
    } catch {
      notify('unsupported')
    }
  }
  const picker = (
    <input
      hidden
      type="file"
      ref={input}
      accept="audio/*,video/*,.wav,.mp4,.m4a,.flac,.webm,.ogg,.mp3"
      aria-label={t('chooseFile')}
      onChange={(e) => {
        const file = e.target.files?.[0]
        if (file) void attach(file)
        e.target.value = ''
      }}
    />
  )
  if (!doc.source)
    return (
      <main className="workspace file-workspace">
        <div className="file-top">
          <h1>{t('transcribe')}</h1>
          <div className="inline">
            <SpeakerToggle />
            <VocabularyButton />
            <Globe2 />
            <Recognition disabled={busy} />
          </div>
        </div>
        <div
          className={'drop-zone' + (drag ? ' dragging' : '')}
          onDragOver={(e) => {
            e.preventDefault()
            setDrag(true)
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDrag(false)
            const file = e.dataTransfer.files[0]
            if (file && !busy) start(doc, file)
          }}
        >
          <FileAudio strokeWidth={1.2} />
          {busy ? (
            <>
              <h2>
                {t(meter.phase === 'download' ? 'download' : 'processing')} {Math.round(meter.progress * 100)}
                %
              </h2>
              <progress
                aria-label={t(meter.phase === 'download' ? 'download' : 'processing')}
                value={meter.progress}
                max={1}
              />
              <p>
                {meter.phase === 'download'
                  ? t('filePrivacy')
                  : clock(meter.seconds) + ' · ' + (meter.lang ?? t('auto'))}
              </p>
              <Backend scope={doc.id} />
              <button className="bordered" onClick={cancel}>
                {t('cancel')}
              </button>
            </>
          ) : (
            <>
              <h2>{t('drop')}</h2>
              <p>{t('formats')}</p>
              <button className="primary" onClick={() => input.current?.click()}>
                <FileUp />
                {t('chooseFile')}
              </button>
              <button type="button" className="link trial-link" aria-haspopup="dialog" onClick={()=>showTrial(true)}>
                <AudioLines/>{t('trialLink')}
              </button>
              <small>{t('filePrivacy')}</small>
              {!!bytes && (
                <small>
                  {t('getModel')} · {size(bytes)}
                </small>
              )}
            </>
          )}
          {picker}
        </div>
        {trial&&!busy&&<Examples ready={modelsChecked&&!downloadBytes('auto',models)} close={()=>showTrial(false)}/>}
      </main>
    )
  const filtered = doc.sections.filter((s) => !search || !query || s.text.includes(query))
  return (
    <main className="workspace transcript">
      <EditorBar
        doc={doc}
        extra={
          <>
            <IconButton label={t('find')} onClick={() => setSearch(!search)}>
              <Search />
            </IconButton>
            <IconButton label={t('new')} onClick={() => fresh('transcribe')}>
              <Plus />
            </IconButton>
          </>
        }
      />
      <div className="file-title">
        <input
          aria-label={t('title')}
          value={doc.title}
          maxLength={500}
          onChange={(e) => patchDoc(doc.id, { title: e.target.value })}
        />
        <Language
          label={t('documentLanguage')}
          compact
          value={doc.language}
          change={(language) => patchDoc(doc.id, { language })}
        />
        <span>{doc.sections[0].language}</span>
      </div>
      {picker}
      {track ? (
        <Player {...{ track, audio, time, setTime }} />
      ) : (
        <button className="bordered" onClick={() => input.current?.click()}>
          <FileUp />
          {t('reattach')} · {doc.source}
        </button>
      )}
      {search && (
        <div className="actions wrap search-line">
          <input
            type="search"
            aria-label={t('search')}
            autoFocus
            value={query}
            placeholder={t('search')}
            onChange={(e) => setQuery(e.target.value)}
          />
          <input
            value={replacement}
            aria-label={t('replace')}
            placeholder={t('replace')}
            onChange={(e) => setReplacement(e.target.value)}
          />
          <button
            className="bordered"
            disabled={!query || !filtered.length}
            onClick={() => {
              checkpoint(doc)
              patchDoc(doc.id, {
                sections: doc.sections.map((s) => ({
                  ...s,
                  text: s.text.replaceAll(query, () => replacement),
                })),
              })
              setQuery('')
            }}
          >
            {t('replaceAll')}
          </button>
        </div>
      )}
      <Remember />
      <Conversation key={doc.id} doc={doc} time={time} seek={track ? seek : undefined} editing={search}>
        <div className="segments">
          {!filtered.length && <p>{t('noResults')}</p>}
          {filtered.map((s) => (
            <div
              key={s.id}
              className={
                'segment' + (time >= s.words[0]?.start && time < s.words.at(-1)?.end! ? ' active' : '')
              }
            >
              <button className="timestamp" disabled={!track} onClick={() => seek(s.words[0]?.start ?? 0)}>
                {clock(s.words[0]?.start)}
              </button>
              {editing === s.id ? (
                <Writing doc={doc} section={s} compact />
              ) : (
                <SyncedText
                  section={s}
                  time={time >= s.words[0]?.start && time < s.words.at(-1)?.end! ? time : -1}
                  seek={track ? seek : undefined}
                />
              )}
              <IconButton
                label={t(editing === s.id ? 'done' : 'edit')}
                onClick={() => {
                  const done = editing === s.id
                  setEditing(done ? '' : s.id)
                  if (!done) {
                    patchDoc(doc.id, { index: doc.sections.indexOf(s) })
                    display({ selected: undefined })
                  }
                }}
              >
                {editing === s.id ? <Check /> : <SquarePen />}
              </IconButton>
            </div>
          ))}
        </div>
      </Conversation>
    </main>
  )
}
