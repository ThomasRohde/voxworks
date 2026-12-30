import { useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileText,
  Plus,
  SquarePen,
  Trash2,
  ArrowRightLeft,
} from 'lucide-react'
import { activeProfile, newId, documentText, type Template, type Doc } from '../../shared/schema.ts'
import type { Locale } from '../../shared/languages.ts'
import { useStudio, fresh, panel, patchDoc, display, change } from '../store.ts'
import { translate, useText } from '../i18n.ts'
import { EditorBar, Writing, Remember } from './Editor.tsx'
import { Recorder } from './Recorder.tsx'
import { AudioReview } from './Playback.tsx'
import { Dialog, IconButton, Language, Picker } from './ui.tsx'
import { exportData } from './Documents.tsx'

const catalog = {
  debrief: {
    meeting: ['purpose', 'participants', 'decisions', 'actions', 'questions'],
    customer: ['customerNeed', 'context', 'commitments', 'risks', 'followUp'],
    architecture: ['context', 'options', 'decision', 'consequences', 'actions'],
    incident: ['impact', 'timeline', 'cause', 'response', 'prevent'],
    project: ['progress', 'milestones', 'risks', 'help', 'actions'],
    notes: ['ideas', 'details', 'reminders'],
  },
  interview: {
    discovery: ['appPurpose', 'appOwner', 'appUsers', 'appData', 'appDependencies', 'appFailure'],
    process: ['trigger', 'steps', 'handoffs', 'exceptions', 'outcome'],
    assessment: ['constraints', 'boundaries', 'tradeOff', 'resilience', 'changeFirst'],
    knowledge: ['tribal', 'firstStep', 'pitfalls', 'evidence', 'advice'],
    decisionsInterview: ['decisionOwner', 'inputs', 'threshold', 'exceptions', 'example', 'review'],
  },
}
type Kind = Template['kind']
function builtins(locale: Locale): Template[] {
  return (['debrief', 'interview'] as const).flatMap((kind) =>
    Object.entries(catalog[kind]).map(([id, keys]) => ({
      id: 'vox-' + id,
      kind,
      name: translate(id, locale),
      prompts: keys.map((k) => translate(k, locale)),
    })),
  )
}
function TemplateForm({ initial, close }: { initial: Template; close: () => void }) {
  const t = useText()
  const { data } = useStudio()
  const [form, setForm] = useState(initial)
  const [lines, setLines] = useState(initial.prompts.join('\n'))
  const prompts = lines
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
  const exists = data.templates.some((item) => item.id === initial.id)
  return (
    <Dialog title={t(exists ? 'edit' : 'newTemplate')} close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          change((s) => ({
            ...s,
            templates: [
              { ...form, name: form.name.trim(), prompts },
              ...s.templates.filter((v) => v.id !== form.id),
            ],
          }))
          close()
        }}
      >
        <label>
          {t('name')}
          <input
            data-start
            value={form.name}
            required
            maxLength={100}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </label>
        <Picker<Kind>
          label={t('workspaces')}
          value={form.kind}
          options={(['interview', 'debrief'] as const).map((value) => ({ value, name: t(value) }))}
          change={(kind) => setForm({ ...form, kind })}
        />
        <label>
          {t('onePerLine')}
          <textarea
            aria-label={t('onePerLine')}
            rows={9}
            value={lines}
            onChange={(e) => setLines(e.target.value)}
          />
        </label>
        <div className="actions">
          {exists && (
            <IconButton
              label={t('delete')}
              onClick={() => {
                if (confirm(t('confirmDelete'))) {
                  change((s) => ({ ...s, templates: s.templates.filter((item) => item.id !== form.id) }))
                  close()
                }
              }}
            >
              <Trash2 />
            </IconButton>
          )}
          <span className="grow" />
          <button className="bordered" type="button" onClick={close}>
            {t('cancel')}
          </button>
          <button
            className="primary"
            disabled={
              !form.name.trim() ||
              !prompts.length ||
              prompts.length > 100 ||
              prompts.some((p) => p.length > 500)
            }
          >
            {t('save')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
export function Templates() {
  const t = useText()
  const { data } = useStudio()
  const [edit, setEdit] = useState<Template>()
  const defaults = builtins(activeProfile(data).language)
  if (edit) return <TemplateForm initial={edit} close={() => setEdit(undefined)} />
  return (
    <Dialog wide title={t('templates')}>
      <div className="actions wrap">
        <button className="bordered" onClick={() => panel('transfer')}>
          <ArrowRightLeft />
          {t('transfer')}
        </button>
        <button
          className="primary"
          onClick={() => setEdit({ id: newId(), name: '', kind: 'interview', prompts: [] })}
        >
          <Plus />
          {t('newTemplate')}
        </button>
      </div>
      {[...data.templates, ...defaults].map((item) => (
        <div className="row template-row" key={item.id}>
          <button className="library-item" onClick={() => fresh(item.kind, item)}>
            <FileText />
            <span>
              {item.name}
              <small>
                {t(item.kind)} · {item.prompts.length} {t('sections')}
              </small>
            </span>
          </button>
          <div className="actions">
            {data.templates.includes(item) && (
              <IconButton label={t('edit') + ' ' + item.name} onClick={() => setEdit(item)}>
                <SquarePen />
              </IconButton>
            )}
            <IconButton
              label={t('duplicate') + ' ' + item.name}
              onClick={() => setEdit({ ...item, id: newId(), name: item.name + ' (2)' })}
            >
              <Copy />
            </IconButton>
            <IconButton
              label={t('export') + ' ' + item.name}
              onClick={() => exportData('templates', data, item)}
            >
              <Download />
            </IconButton>
          </div>
        </div>
      ))}
    </Dialog>
  )
}
function Choose({ kind }: { kind: Kind }) {
  const t = useText()
  const { data } = useStudio()
  const items = [...data.templates, ...builtins(activeProfile(data).language)].filter((v) => v.kind === kind)
  return (
    <main className="catalog">
      <div className="section-title">
        <h1>{t('chooseTemplate')}</h1>
        <span className="grow" />
        <button className="bordered" onClick={() => panel('templates')}>
          <SquarePen />
          {t('templates')}
        </button>
      </div>
      <div className="template-list">
        {items.map((item) => (
          <button key={item.id} onClick={() => fresh(kind, item)}>
            <span>
              <strong>{item.name}</strong>
              <small>{item.prompts.slice(0, 3).join(' · ')}</small>
            </span>
            <span>
              {item.prompts.length} {t('sections')}
            </span>
            <ArrowRight />
          </button>
        ))}
      </div>
    </main>
  )
}
export function Guided({ doc, kind }: { doc?: Doc; kind: Kind }) {
  const t = useText()
  const { busy, data } = useStudio()
  if (!doc) return <Choose kind={kind} />
  const { sections, index } = doc
  const section = sections[index]
  const template = [...data.templates, ...builtins(doc.language)].find((item) => item.id === doc.template)
  const completed = sections.filter((s) => s.text || s.skipped).length
  function go(i: number) {
    patchDoc(doc!.id, { index: i, finished: false })
    display({ selected: undefined })
  }
  function move(step: number) {
    const next = sections.slice()
    next.splice(index, 1)
    next.splice(index + step, 0, section)
    patchDoc(doc!.id, { index: index + step, sections: next })
  }
  function forward(skip = false) {
    if (skip)
      patchDoc(doc!.id, { sections: sections.map((s, i) => (i === index ? { ...s, skipped: true } : s)) })
    if (index === sections.length - 1) patchDoc(doc!.id, { finished: true })
    else go(index + 1)
  }
  return (
    <main className="workspace guided">
      <EditorBar
        doc={doc}
        extra={
          <IconButton label={t('templates')} disabled={busy} onClick={() => panel('templates')}>
            <FileText />
          </IconButton>
        }
      />
      <div className="guided-heading">
        <input
          aria-label={t('title')}
          value={doc.title}
          placeholder={template?.name || t(kind)}
          maxLength={500}
          onChange={(e) => patchDoc(doc.id, { title: e.target.value })}
        />
        <Language
          label={t('documentLanguage')}
          value={doc.language}
          compact
          change={(language) => patchDoc(doc.id, { language })}
        />
      </div>
      <div className="guide-progress">
        <progress max={sections.length} value={completed} />
        <span>
          {completed} / {sections.length}
        </span>
      </div>
      {doc.finished ? (
        <div className="final-document">
          <div className="actions">
            <button className="bordered" onClick={() => go(0)}>
              <SquarePen />
              {t('edit')}
            </button>
            <button className="primary" onClick={() => panel('export')}>
              <Download />
              {t('export')}
            </button>
          </div>
          <article lang={doc.language}>{documentText(doc)}</article>
        </div>
      ) : (
        <>
          <div className="inline guide-tools">
            <Picker
              compact
              disabled={busy}
              label={t('section')}
              value={String(index)}
              options={sections.map((s, i) => ({
                name: i + 1 + ' · ' + s.prompt + (s.text ? ' ✓' : s.skipped ? ' —' : ''),
                value: String(i),
              }))}
              change={(v) => go(Number(v))}
            />
            <span className="grow" />
            <IconButton label={t('up')} disabled={busy || index === 0} onClick={() => move(-1)}>
              <ArrowUp />
            </IconButton>
            <IconButton
              label={t('down')}
              disabled={busy || index === sections.length - 1}
              onClick={() => move(1)}
            >
              <ArrowDown />
            </IconButton>
          </div>
          <div className="guide-answer">
            <h2 lang={doc.language}>{section.prompt}</h2>
            <Writing key={section.id} doc={doc} section={section} />
            <Remember />
            {!busy && data.settings.saveAudio && <AudioReview section={section} />}
          </div>
          <div className="actions guide-actions">
            <button disabled={busy || !index} onClick={() => go(index - 1)}>
              <ChevronLeft />
              {t('back')}
            </button>
            <span className="grow" />
            <button disabled={busy} onClick={() => forward(true)}>
              {t('skip')}
            </button>
            <button className="bordered" disabled={busy} onClick={() => forward()}>
              {index === sections.length - 1 ? (
                <>
                  {t('finish')}
                  <Check />
                </>
              ) : (
                <>
                  {t('next')}
                  <ChevronRight />
                </>
              )}
            </button>
          </div>
          <Recorder doc={doc} />
        </>
      )}
    </main>
  )
}
