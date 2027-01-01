import {copyFor02} from '../../shared/compatibility.ts'
import { useRef, useState } from 'react'
import { Download, FileText, Trash2, Upload } from 'lucide-react'
import { useText } from '../i18n.ts'
import {
  archive,
  exportText,
  merge,
  readArchive,
  subtitles,
  types,
  type Kind,
  type Package,
} from '../../shared/transfer.ts'
import { activeProfile, createDocument, type Doc, type Studio, type Template } from '../../shared/schema.ts'
import { forget } from '../speech/media.ts'
import { clearEdits } from '../editing.ts'
import { useStudio, panel, change, notify, openDoc, current, navigate } from '../store.ts'
import { Dialog, IconButton, Picker, Toggle, Row, downloadFile, titleFor } from './ui.tsx'

export function exportData(type: Kind, s: Studio, only?: Doc | Template) {
  downloadFile(
    'Voxworks-' + type + '.json',
    JSON.stringify(archive(type, s, only), null, 2),
    'application/json',
  )
}
export function Transfer() {
  const { data } = useStudio()
  const [kind, setKind] = useState<Kind>('allData')
  const [incoming, setIncoming] = useState<Package>()
  const input = useRef<HTMLInputElement>(null)
  const t = useText()
  async function inspect(file: File) {
    try {
      if (file.size > 32 * 1024 * 1024) throw new Error()
      setIncoming(readArchive(await file.text()))
    } catch {
      notify('badImport')
    }
  }
  return (
    <Dialog title={t('transfer')}>
      <p>{t('transferHint')}</p>
      <Picker
        label={t('export')}
        value={kind}
        options={types.map((value) => ({ value, name: t(value) }))}
        change={setKind}
      />
      <div className="actions wrap">
        <button className="bordered" onClick={() => input.current?.click()}>
          <Upload />
          {t('import')}
        </button>
        <input
          ref={input}
          hidden
          type="file"
          accept=".json,application/json"
          aria-label={t('import')}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void inspect(f)
            e.target.value = ''
          }}
        />
        <button className="primary" onClick={() => exportData(kind, data)}>
          <Download />
          {t('export')}
        </button>
      </div>
      {kind==='allData'&&!incoming&&<details className="legacy-transfer">
        <summary>{t('rollBack')}</summary>
        <p>{t('rollBackHint')}</p>
        <button className="bordered" onClick={()=>downloadFile('Voxworks-0.2.json',
          JSON.stringify(archive('allData',copyFor02(data)),null,2),'application/json')}>
          <Download />{t('rollBackExport')}
        </button>
      </details>}
      {incoming && (
        <>
          <hr />
          <h3>{t(incoming.kind)}</h3>
          {Object.entries(incoming.data).map(([field, value]) => (
            <Row key={field} label={t(field === 'documents' ? 'library' : field)}>
              {Array.isArray(value) ? value.length : '✓'}
            </Row>
          ))}
          <p>{t('mergeHint')}</p>
          <div className="actions">
            <button className="bordered" onClick={() => setIncoming(undefined)}>
              {t('cancel')}
            </button>
            <button
              className="primary"
              onClick={() => {
                change((s) => merge(s, incoming))
                panel()
                navigate(current().data.settings.workspace)
                notify('imported')
              }}
            >
              {t('merge')}
            </button>
          </div>
        </>
      )}
    </Dialog>
  )
}
export function Export({ doc }: { doc: Doc }) {
  const { data } = useStudio()
  const t = useText()
  const timed = doc.sections.some((p) => p.words.length)
  const [format, setFormat] = useState('txt')
  const [timestamps, setTimestamps] = useState(false)
  const [speakers, setSpeakers] = useState(!!doc.speakers?.length)
  const options = ['txt', 'md', 'json', ...(timed ? ['srt', 'vtt'] : [])].map((value) => ({
    name: value === 'md' ? 'Markdown' : value.toUpperCase(),
    value,
  }))
  function save() {
    if (format === 'json') exportData('library', data, doc)
    else {
      const content =
        format === 'srt' || format === 'vtt'
          ? subtitles(doc, format, speakers ? t : undefined)
          : exportText(doc, format === 'md' ? 'md' : 'txt', timestamps, speakers ? t : undefined)
      downloadFile(titleFor(doc).slice(0, 90) + '.' + format, content)
    }
    panel()
  }
  return (
    <Dialog title={t('export')}>
      <Row label={t('format')}>
        <Picker label={t('format')} value={format} change={setFormat} options={options} />
      </Row>
      {timed && ['txt', 'md'].includes(format) && (
        <Row label={t('timestamps')}>
          <Toggle label={t('timestamps')} checked={timestamps} change={setTimestamps} />
        </Row>
      )}
      {format !== 'json' && !!doc.speakers?.length && (
        <Row label={t('includeSpeakers')} note={t('speakerRule')}>
          <Toggle label={t('includeSpeakers')} checked={speakers} change={setSpeakers} />
        </Row>
      )}
      {format === 'json' && <small>{t('transferHint')}</small>}
      <div className="actions">
        <button className="primary" onClick={save}>
          <Download />
          {t('download')}
        </button>
      </div>
    </Dialog>
  )
}
export function Library() {
  const { data } = useStudio()
  const t = useText()
  const [search, setSearch] = useState('')
  const docs = data.documents
    .slice()
    .sort((a, b) => b.updated - a.updated)
    .filter((doc) => {
      const q = search.toLocaleLowerCase()
      return (
        !q ||
        titleFor(doc).toLocaleLowerCase().includes(q) ||
        doc.sections.some((s) => s.text.toLocaleLowerCase().includes(q))
      )
    })
  function remove(doc: Doc) {
    if (!confirm(t('confirmDelete'))) return
    clearEdits(doc.id)
    forget(doc.id)
    doc.sections.forEach((s) => forget(s.id))
    change((s) => {
      const active = { ...s.settings.active }
      const documents = s.documents.filter((d) => d.id !== doc.id)
      if (active[doc.kind] === doc.id) {
        delete active[doc.kind]
        if (doc.kind === 'dictate' || doc.kind === 'transcribe') {
          const next =
            documents.find((d) => d.kind === doc.kind) ?? createDocument(doc.kind, activeProfile(s))
          if (!documents.includes(next)) documents.push(next)
          active[doc.kind] = next.id
        }
      }
      return {
        ...s,
        documents,
        settings: { ...s.settings, active },
        rules: s.rules.filter((r) => r.document !== doc.id),
        history: s.history.filter((h) => h.before?.document !== doc.id && h.after?.document !== doc.id),
      }
    })
  }
  return (
    <Dialog title={t('library')}>
      <input
        data-start
        type="search"
        aria-label={t('search')}
        placeholder={t('search')}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {!docs.length && <p>{t('noResults')}</p>}
      {docs.map((doc) => (
        <div className="row" key={doc.id}>
          <button className="library-item" onClick={() => openDoc(doc)}>
            <FileText />
            <span>
              {titleFor(doc)}
              <small>
                {t(doc.kind)} · {new Date(doc.updated).toLocaleString(data.settings.ui)}
              </small>
            </span>
          </button>
          <IconButton label={t('delete') + ' ' + titleFor(doc)} onClick={() => remove(doc)}>
            <Trash2 />
          </IconButton>
        </div>
      ))}
      <button className="bordered" onClick={() => panel('transfer')}>
        <Upload />
        {t('transfer')}
      </button>
    </Dialog>
  )
}
