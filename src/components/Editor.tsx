import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import {
  Undo2,
  Redo2,
  Copy,
  Download,
  FileText,
  ScanSearch,
  ScanEye,
  ListChecks,
  Maximize2,
  Minimize2,
  Sparkles,
  BookmarkPlus,
  Check,
} from 'lucide-react'
import './accuracy.css'
import { documentText, type Doc, type Section } from '../../shared/schema.ts'
import { useStudio, panel, notify, display, patchDoc } from '../store.ts'
import { loopback } from '../platform/service.ts'
import { useText } from '../i18n.ts'
import { canUndo, undo, edit } from '../editing.ts'
import { Language, IconButton } from './ui.tsx'
import { Recorder } from './Recorder.tsx'
import { Conversation } from './Speakers.tsx'
import { VocabularyButton } from './VocabularyButton.tsx'
import { AudioReview, usePlayback } from './Playback.tsx'
import { useCapturePhase, useLiveWords } from '../speech/controller.ts'

export const selection = { id: '', start: 0, end: 0 }
export function EditorBar({ doc, extra }: { doc: Doc; extra?: ReactNode }) {
  const t = useText()
  const { focus, busy } = useStudio()
  const text = documentText(doc)
  return (
    <div className="editor-bar">
      <IconButton label={t('undo')} disabled={!canUndo(doc)} onClick={() => undo(doc)}>
        <Undo2 />
      </IconButton>
      <IconButton label={t('redo')} disabled={!canUndo(doc, true)} onClick={() => undo(doc, true)}>
        <Redo2 />
      </IconButton>
      <span className="divider" />
      <IconButton label={t('lens')} onClick={() => panel('lens')}>
        <ScanEye />
      </IconButton>
      {doc.sections.some(s=>s.words.length||s.evidence?.length)&&<button
        type="button" className={'qa-open'+(doc.sections.some(s=>s.evidence?.some(e=>e.state==='open'||e.state==='changed'))?' has-issue':'')}
        disabled={busy} aria-label={t('accuracy')} title={t('accuracy')}
        onClick={()=>{
          document.querySelectorAll('audio').forEach(audio=>audio.pause())
          panel('accuracy')
        }}>
        <ScanSearch/><span>{t('accuracy')}</span>
      </button>}
      {loopback && (
        <IconButton label="Copilot" disabled={busy} onClick={() => panel('copilot')}>
          <Sparkles />
        </IconButton>
      )}
      {extra}
      {(doc.kind === 'dictate' || doc.kind === 'transcribe') &&
        doc.sections.some((row) => row.text.trim()) && (
          <button
            className="review-open"
            disabled={busy}
            title={t('meetingReview')}
            aria-label={t('meetingReview')}
            onClick={() => {
              document.querySelectorAll('audio').forEach((a) => a.pause())
              panel('meetingReview')
            }}
          >
            <ListChecks />
            <span>{t('meetingReview')}</span>
          </button>
        )}
      <span className="grow" />
      <IconButton label={t(focus ? 'exitFocus' : 'focus')} onClick={() => display({ focus: !focus })}>
        {focus ? <Minimize2 /> : <Maximize2 />}
      </IconButton>
      <IconButton
        label={t('copy')}
        disabled={!text}
        onClick={() =>
          navigator.clipboard.writeText(text).then(
            () => notify('copied'),
            () => notify('copyError'),
          )
        }
      >
        <Copy />
      </IconButton>
      <button className="small bordered doc-export" onClick={() => panel('export')}
        aria-label={t('export')} title={t('export')}>
        <Download aria-hidden="true"/>
        <span>{t('export')}</span>
      </button>
    </div>
  )
}
export function Heading({ doc }: { doc: Doc }) {
  const t = useText()
  const { data } = useStudio()
  const live = useLiveWords()
  const committed = useMemo(
    () => doc.sections.reduce((n, p) => n + (p.text.match(/\S+/gu)?.length ?? 0), 0),
    [doc.sections],
  )
  const continuing = /^\S/u.test(live) && /\S$/u.test(doc.sections[doc.index].text)
  const count = committed + (live.match(/\S+/gu)?.length ?? 0) - Number(continuing)
  const date = useMemo(
    () => new Intl.DateTimeFormat(data.settings.ui, { dateStyle: 'long' }).format(doc.created),
    [data.settings.ui, doc.created],
  )
  return (
    <div className="doc-heading">
      <input
        className="doc-title"
        placeholder={t('untitled')}
        aria-label={t('title')}
        maxLength={500}
        value={doc.title}
        onChange={(e) => patchDoc(doc.id, { title: e.target.value })}
      />
      <div className="metadata">
        <span>{date}</span>
        <b>·</b>
        <span className="document-preference" title={t('documentLanguage')}>
          <FileText size={14} aria-hidden="true" />
          <span>{t('documentLanguage')}</span>
        </span>
        <Language
          label={t('documentLanguage')}
          compact
          value={doc.language}
          change={(language) => {
            patchDoc(doc.id, { language })
          }}
        />
        <b>·</b>
        <span>
          {count} {t(count === 1 ? 'word' : 'words')}
        </span>
      </div>
    </div>
  )
}
export function Remember() {
  const { selected } = useStudio()
  const t = useText()
  if (!selected) return null
  return (
    <div className="invitation">
      <button className="link" onClick={() => panel('remember')}>
        <BookmarkPlus />
        {t('remember')}
        <strong>{selected.to}</strong>
      </button>
      <IconButton label={t('dismiss')} onClick={() => display({ selected: undefined })}>
        <Check />
      </IconButton>
    </div>
  )
}
export function Writing({
  doc,
  section,
  compact = false,
}: {
  doc: Doc
  section: Section
  compact?: boolean
}) {
  const t = useText()
  const ref = useRef<HTMLTextAreaElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const partial = useLiveWords()
  const phase = useCapturePhase()
  const hint =
    phase === 'recording' ? 'listening' : phase === 'idle' || phase === 'download' ? 'write' : phase
  const draft = section.text && !/\s$/u.test(section.text) ? partial : partial.trimStart()
  const last = useRef<{ start: number; end: number; scroll: number } | undefined>(undefined)
  const typed = useRef<string | undefined>(undefined)
  function remember() {
    const target = ref.current!
    last.current = { start: target.selectionStart, end: target.selectionEnd, scroll: target.scrollTop }
    Object.assign(selection, { id: section.id, ...last.current })
  }
  useLayoutEffect(() => {
    const input = ref.current
    if (!input) return
    if (section.text === typed.current) {
      typed.current = undefined
      return
    }
    if (!last.current) {
      input.scrollTop = input.scrollHeight
      return
    }
    const { start, end, scroll } = last.current
    input.setSelectionRange(start, end)
    input.scrollTop = scroll
  }, [section.text])
  useLayoutEffect(() => {
    const box = surface.current
    if (box && following.current && document.activeElement !== ref.current) box.scrollTop = box.scrollHeight
  }, [draft, section.text])
  const input = (
    <textarea
      className={'writing' + (compact ? ' compact-text' : '')}
      ref={ref}
      lang={doc.language}
      spellCheck={false}
      autoComplete="off"
      autoCorrect="off"
      aria-label={section.prompt || t('editor')}
      value={section.text}
      placeholder={draft ? '' : t(hint)}
      onSelect={remember}
      onFocus={remember}
      onBlur={remember}
      onScroll={(e) => {
        if (last.current) last.current.scroll = e.currentTarget.scrollTop
      }}
      onChange={(e) => {
        remember()
        typed.current = e.target.value
        edit(doc, section, e.target.value)
      }}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
          e.preventDefault()
          undo(doc, e.shiftKey || e.key.toLowerCase() === 'y')
        }
      }}
    />
  )
  if (compact) return input
  // Match textarea line wrapping so unconfirmed words follow the editable text.
  // Only committed words ever enter the input, undo history, clipboard or disk.
  return (
    <div
      className="writing-surface"
      ref={surface}
      onScroll={({ currentTarget: box }) => {
        following.current = box.scrollHeight - box.clientHeight - box.scrollTop < 24
      }}
    >
      <div className="writing-stack">
        <div className="writing-flow" lang={doc.language}>
          <span aria-hidden="true">{section.text}</span>
          <span className="live-words" role="status" aria-atomic="true">
            {draft}
          </span>
          {'\u200b'}
        </div>
        {input}
      </div>
    </div>
  )
}
export function RecordedAnswer({ doc }: { doc: Doc }) {
  const section = doc.sections[doc.index]
  const { busy, data } = useStudio()
  const enabled = !busy && data.settings.saveAudio
  const player = usePlayback(section.id, section.audioId, undefined, section.audioOffset, enabled)
  const track = enabled ? player.track : undefined
  return (
    <>
      <Conversation
        doc={doc}
        time={track ? player.time : -1}
        seek={track ? player.seek : undefined}
        playableFrom={track?.offset}
      >
        <Writing doc={doc} section={section} key={section.id} />
      </Conversation>
      <Remember />
      {enabled && <AudioReview section={section} player={player} />}
    </>
  )
}
export function Dictate({ doc }: { doc: Doc }) {
  const section = doc.sections[0]
  return (
    <main className="workspace">
      <EditorBar doc={doc} extra={<VocabularyButton meeting />} />
      <div className="page">
        <Heading doc={doc} />
        <RecordedAnswer doc={doc} key={section.id} />
      </div>
      <Recorder doc={doc} />
    </main>
  )
}
