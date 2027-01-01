import { useMemo, useState } from 'react'
import {
  ArrowRight,
  Plus,
  History,
  Search,
  Undo2,
  ArrowRightLeft,
  SquarePen,
  Trash2,
  ArrowDown,
  BookOpenText,
} from 'lucide-react'
import {
  activeProfile,
  newId,
  type Studio,
  type Doc,
  type Rule,
  type Workspace,
  workspace,
} from '../../shared/schema.ts'
import { correct, changeRule, conflicts } from '../../shared/corrections.ts'
import { dictionaryOf } from '../../shared/vocabulary.ts'
import { VocabularyButton } from './VocabularyButton.tsx'
import { compare } from '../../shared/review.ts'
import { languages, locales, type Locale } from '../../shared/languages.ts'
import { useText } from '../i18n.ts'
import { change, useStudio, panel, display, notify, patchSection } from '../store.ts'
import { checkpoint } from '../editing.ts'
import { Dialog, IconButton, Picker, Row, Toggle, titleFor } from './ui.tsx'

function blank(from = '', to = ''): Rule {
  return { id: newId(), from, to, kind: 'personal', enabled: true, uses: 0, modified: Date.now() }
}
function languageOf(s: Studio) {
  const p = activeProfile(s)
  return p.recognition === 'auto' ? p.language : p.recognition
}
function scope(r: Rule, s: Studio, t: (k: string) => string) {
  return (
    [
      r.language,
      r.profile ? (s.profiles.find((p) => p.id === r.profile)?.name ?? r.profile) : '',
      r.workspace ? t(r.workspace) : '',
      r.document ? t('thisDoc') : '',
      r.near ? t('contextNear')+' “'+r.near+'”' : '',
    ]
      .filter(Boolean)
      .join(' · ') || t('global')
  )
}
function RuleEditor({ rule, close, doc }: { rule: Rule; close: () => void; doc?: Doc }) {
  const { data } = useStudio()
  const t = useText()
  const exists = data.rules.some((r) => r.id === rule.id)
  const [draft, set] = useState(rule)
  const [sample, sampleText] = useState('')
  const setValues = (patch: Partial<Rule>) => set({ ...draft, ...patch })
  const cue=draft.near?.trim().replace(/ +/gu,' ')||undefined
  const safe=!cue||/^[\p{L}\p{N}\p{M}]+(?: +[\p{L}\p{M}\p{N}]+){0,3}$/u.test(cue)
  const testRule = { ...draft, near:cue,hint:cue?false:draft.hint, from: draft.from.trim(), to: draft.to.trim(), modified: Date.now() }
  const problems = conflicts(testRule, data.rules)
  const preview = correct(
    sample || (cue?cue+' ':'')+testRule.from,
    [testRule, ...data.rules.filter((r) => r.id !== draft.id)],
    {
      language: draft.language ?? languageOf(data),
      profile: draft.profile ?? data.settings.profile,
      workspace: draft.workspace ?? doc?.kind ?? 'dictate',
      document: draft.document,
    },
  )
  const valid = safe&&testRule.from && testRule.to && testRule.from !== testRule.to
  const language = doc?.sections[doc.index].language ?? languageOf(data)
  return (
    <Dialog title={t(doc ? 'remember' : exists ? 'editRule' : 'newRule')} close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          if (!valid) return
          change((s) => changeRule(s, draft.id, testRule))
          close()
          notify('ruleSaved')
        }}
      >
        <div className="pair">
          <label>
            {t('heard')}
            <input
              data-start
              required
              maxLength={500}
              placeholder="service now"
              value={draft.from}
              onChange={(e) => setValues({ from: e.target.value })}
            />
          </label>
          <ArrowRight />
          <label>
            {t('preferred')}
            <input
              required
              maxLength={500}
              placeholder="ServiceNow"
              value={draft.to}
              onChange={(e) => setValues({ to: e.target.value })}
            />
          </label>
        </div>
        {doc ? (
          <Row label={t('scope')}>
            <Picker
              label={t('scope')}
              value={
                draft.document
                  ? 'thisDoc'
                  : draft.language
                    ? 'language'
                    : draft.profile
                      ? 'profile'
                      : 'global'
              }
              options={[
                { value: 'thisDoc', name: t('thisDoc') },
                { value: 'language', name: languages[language].name },
                { value: 'profile', name: activeProfile(data).name },
                { value: 'global', name: t('global') },
              ]}
              change={(k) =>
                setValues({
                  document: k === 'thisDoc' ? doc.id : undefined,
                  language: k === 'language' ? language : undefined,
                  profile: k === 'profile' ? data.settings.profile : undefined,
                })
              }
            />
          </Row>
        ) : (
          <>
            <Row label={t('category')}>
              <Picker
                label={t('category')}
                value={draft.kind}
                options={(['personal', 'corporate', 'correction'] as const).map((value) => ({
                  value,
                  name: t(value),
                }))}
                change={(kind) => setValues({ kind })}
              />
            </Row>
            <Row label={t('language')}>
              <Picker<Locale | ''>
                label={t('language')}
                value={draft.language ?? ''}
                options={[
                  { value: '', name: t('all') },
                  ...locales.map((value) => ({ value, name: languages[value].name })),
                ]}
                change={(v) => setValues({ language: v || undefined })}
              />
            </Row>
            <Row label={t('profiles')}>
              <Picker
                label={t('profiles')}
                value={draft.profile ?? ''}
                options={[
                  { value: '', name: t('all') },
                  ...data.profiles.map((p) => ({ value: p.id, name: p.name })),
                ]}
                change={(v) => setValues({ profile: v || undefined })}
              />
            </Row>
            <Row label={t('workspaces')}>
              <Picker<Workspace | ''>
                label={t('workspaces')}
                value={draft.workspace ?? ''}
                options={[
                  { value: '', name: t('all') },
                  ...workspace.options.map((value) => ({ value, name: t(value) })),
                ]}
                change={(v) => setValues({ workspace: v || undefined })}
              />
            </Row>
            <Row label={t('library')}>
              <Picker
                label={t('library')}
                value={draft.document ?? ''}
                options={[
                  { value: '', name: t('all') },
                  ...data.documents.map((d) => ({ value: d.id, name: titleFor(d) })),
                ]}
                change={(v) => setValues({ document: v || undefined })}
              />
            </Row>
            <Row label={t('enabled')}>
              <Toggle
                label={t('enabled')}
                checked={draft.enabled}
                change={(enabled) => setValues({ enabled })}
              />
            </Row>
          </>
        )}
        <label>
          {t('contextOnly')}
          <input value={draft.near??''} placeholder={t('contextExample')} maxLength={80}
            onChange={e=>setValues({near:e.target.value})} autoComplete="off" spellCheck={false}/>
          {safe?<small>{t('contextNearby')}</small>:<small className="danger" role="alert">{t('contextCueError')}</small>}
        </label>
        <Row label={t('useHint')} note={t('useHintDetail')}>
          <Toggle
            label={t('useHint')}
            checked={!!testRule.hint}
            disabled={!!cue || testRule.to.length > 100}
            change={(hint) => setValues({ hint })}
          />
        </Row>
        {!!problems.length && (
          <p className="warning">
            {t('conflictRule')} {problems.map((p) => p.to).join(', ')}
          </p>
        )}
        <label>
          {t('testRule')}
          <input
            value={sample}
            onChange={(e) => sampleText(e.target.value)}
            placeholder={draft.from || t('write')}
          />
        </label>
        <div className="preview">{preview.text || '—'}</div>
        <div className="actions">
          {exists && (
            <IconButton
              label={t('delete')}
              onClick={() => {
                if (confirm(t('confirmDelete'))) {
                  change((s) => changeRule(s, draft.id, null))
                  close()
                }
              }}
            >
              <Trash2 />
            </IconButton>
          )}
          <span className="grow" />
          <button type="button" className="bordered" onClick={close}>
            {t('cancel')}
          </button>
          <button type="submit" className="primary" disabled={!valid}>
            {t('save')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
export function RememberRule({ doc }: { doc: Doc }) {
  const { selected } = useStudio()
  const [rule] = useState<Rule>(() => ({
    ...blank(selected?.from, selected?.to),
    kind: 'correction',
    document: doc.id,
  }))
  return <RuleEditor rule={rule} doc={doc} close={() => display({ panel: undefined, selected: undefined })} />
}
function Revisions({ close }: { close: () => void }) {
  const { data } = useStudio()
  const t = useText()
  return (
    <Dialog title={t('history')} close={close}>
      {!data.history.length && <p>{t('noResults')}</p>}
      {data.history.map((item, i) => {
        const rule = item.after ?? item.before
        if (!rule) return null
        return (
          <Row
            key={i}
            label={rule.from + ' → ' + rule.to}
            note={
              new Date(item.at).toLocaleString(data.settings.ui) +
              ' · ' +
              t(!item.after ? 'delete' : !item.before ? 'create' : 'edit')
            }
          >
            <button
              className="bordered"
              onClick={() => {
                change((s) =>
                  changeRule(s, rule.id, item.before ? { ...item.before, modified: Date.now() } : null),
                )
                close()
              }}
            >
              <Undo2 />
              {t('undo')}
            </button>
          </Row>
        )
      })}
      {!!data.history.length && (
        <button
          className="danger"
          onClick={() => {
            if (confirm(t('confirmDelete'))) change((s) => ({ ...s, history: [] }))
          }}
        >
          {t('clearHistory')}
        </button>
      )}
    </Dialog>
  )
}
export function Lexicon() {
  const { data } = useStudio()
  const [rule, setRule] = useState<Rule>()
  const [history, setHistory] = useState(false)
  const [query, search] = useState('')
  const [filter, setFilter] = useState('all')
  const [lang, setLang] = useState<Locale | ''>('')
  const [test, setTest] = useState('')
  const [mode, setMode] = useState<Workspace>('dictate')
  const t = useText()
  const tested = correct(test, data.rules, {
    profile: data.settings.profile,
    language: lang || languageOf(data),
    workspace: mode,
    document: data.settings.active[mode],
  })
  const custom = useMemo(() => data.rules.filter((r) => !dictionaryOf(r)), [data.rules])
  const filtered = custom.filter(
    (r) =>
      (filter === 'all' || filter === r.kind || (filter === 'disabled' && !r.enabled)) &&
      (!lang || !r.language || r.language === lang) &&
      [r.from, r.to, r.near??''].some((v) => v.toLocaleLowerCase().includes(query.toLocaleLowerCase())),
  )
  const groups = useMemo(() => {
    const map = new Map<string, Rule[]>()
    for (const r of custom) {
      const key = r.from.normalize().toLowerCase().replace(/\s+/gu, ' ')
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(r)
    }
    return map
  }, [custom])
  return (
    <main className="catalog">
      <div className="section-title">
        <h1>{t('lexicon')}</h1>
        <span className="grow" />
        <IconButton label={t('transfer')} onClick={() => panel('transfer')}>
          <ArrowRightLeft />
        </IconButton>
        <IconButton label={t('history')} onClick={() => setHistory(true)}>
          <History />
        </IconButton>
        <button className="primary" onClick={() => setRule(blank())}>
          <Plus />
          {t('newRule')}
        </button>
      </div>
      <VocabularyButton full />
      <div className="filters">
        <label className="search">
          <Search />
          <input
            aria-label={t('search')}
            type="search"
            value={query}
            placeholder={t('search')}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <Picker
          value={filter}
          label={t('category')}
          options={['all', 'personal', 'corporate', 'correction', 'disabled'].map((value) => ({
            value,
            name: t(value),
          }))}
          change={setFilter}
        />
        <Picker<Locale | ''>
          label={t('language')}
          value={lang}
          options={[
            { value: '', name: t('allLanguages') },
            ...locales.map((value) => ({ value, name: languages[value].name })),
          ]}
          change={setLang}
        />
      </div>
      <div className="rule-list">
        {!filtered.length ? (
          <div className="lex-empty">
            <BookOpenText />
            <h2>{t(custom.length ? 'noResults' : 'lexEmpty')}</h2>
            {!custom.length && (
              <>
                <p>{t('lexHint')}</p>
                <div className="examples">
                  {[
                    ['service now', 'ServiceNow'],
                    ['power bi', 'Power BI'],
                    ['di em en', 'DMN'],
                  ].map(([from, to]) => (
                    <button className="bordered" key={from} onClick={() => setRule(blank(from, to))}>
                      {from}
                      <ArrowRight />
                      {to}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : (
          <>
            <div className="rule-row rule-head">
              <span>{t('heard')}</span>
              <span>{t('preferred')}</span>
              <span>{t('scope')}</span>
              <span>{t('uses')}</span>
            </div>
            {filtered.map((r) => {
              const conflict = conflicts(
                r,
                groups.get(r.from.normalize().toLowerCase().replace(/\s+/gu, ' ')) ?? [],
              )
              return (
                <div key={r.id} className={'rule-row' + (!r.enabled ? ' muted' : '')}>
                  <span>
                    {r.from}
                    <small>{t(r.kind)}</small>
                  </span>
                  <strong>{r.to}</strong>
                  <span>
                    {scope(r, data, t)}
                    {!!conflict.length && (
                      <small className="danger">
                        {t('conflictRule')} {conflict[0].to}
                      </small>
                    )}
                  </span>
                  <span>{r.uses}</span>
                  <div className="actions">
                    <Toggle
                      label={t('enabled') + ' ' + r.from}
                      checked={r.enabled}
                      change={(enabled) =>
                        change((s) => changeRule(s, r.id, { ...r, enabled, modified: Date.now() }))
                      }
                    />
                    <IconButton label={t('edit') + ' ' + r.from} onClick={() => setRule(r)}>
                      <SquarePen />
                    </IconButton>
                  </div>
                </div>
              )
            })}
          </>
        )}
      </div>
      <div className="lex-test stack">
        <div className="inline">
          <h3>{t('testRule')}</h3>
          <span className="grow" />
          <small>{lang || languageOf(data)}</small>
          <Picker
            compact
            label={t('workspaces')}
            value={mode}
            options={workspace.options.map((value) => ({ value, name: t(value) }))}
            change={setMode}
          />
        </div>
        <input
          placeholder={t('testHint')}
          aria-label={t('testRule')}
          value={test}
          onChange={(e) => setTest(e.target.value)}
        />
        {test && (
          <div className="preview">
            <ArrowDown /> {tested.text}
          </div>
        )}
      </div>
      {rule && <RuleEditor rule={rule} close={() => setRule(undefined)} />}
      {history && <Revisions close={() => setHistory(false)} />}
    </main>
  )
}
export function Differences({ before, after }: { before: string; after: string }) {
  const diff = useMemo(() => compare(before, after), [before, after])
  return (
    <div className="diff">
      {diff.map((part, i) =>
        part.decision === 'same' ? (
          part.before
        ) : (
          <span key={i}>
            {part.before && <del>{part.before}</del>}
            {part.after && <ins>{part.after}</ins>}
          </span>
        ),
      )}
    </div>
  )
}
export function Lens({ doc }: { doc: Doc }) {
  const { data, busy } = useStudio()
  const [index, setIndex] = useState(doc.index)
  const t = useText()
  const part = doc.sections[index] ?? doc.sections[0]
  return (
    <Dialog wide title={t('lens')}>
      {doc.sections.length > 1 && (
        <Picker
          label={t('section')}
          value={String(index)}
          options={doc.sections.map((s, i) => ({
            name: i + 1 + ' · ' + (s.prompt || s.text.slice(0, 55)),
            value: String(i),
          }))}
          change={(v) => setIndex(Number(v))}
        />
      )}
      <h3>{t('original')}</h3>
      <p className="preview">{part.original || '—'}</p>
      <h3>{t('corrections')}</h3>
      <Differences before={part.original} after={part.corrected} />
      {part.hits.map((hit, i) => {
        const rule = data.rules.find((r) => r.id === hit.id)
        const pos =
          part.text.slice(hit.offset, hit.offset + hit.to.length) === hit.to
            ? hit.offset
            : part.text.indexOf(hit.to) === part.text.lastIndexOf(hit.to)
              ? part.text.indexOf(hit.to)
              : -1
        return (
          <Row
            key={i}
            label={hit.from + ' → ' + hit.to}
            note={rule ? t(rule.kind) + ' · ' + scope(rule, data, t) : t('missingRule')}
          >
            <div className="actions wrap">
              <button
                className="bordered small"
                disabled={busy || pos < 0}
                onClick={() => {
                  checkpoint(doc)
                  patchSection(doc.id, part.id, {
                    text: part.text.slice(0, pos) + hit.from + part.text.slice(pos + hit.to.length),
                  })
                }}
              >
                {t('reverse')}
              </button>
              {rule && !dictionaryOf(rule) && (
                <Toggle
                  label={t('enabled') + ' ' + rule.from}
                  checked={rule.enabled}
                  change={(enabled) =>
                    change((s) => changeRule(s, rule.id, { ...rule, enabled, modified: Date.now() }))
                  }
                />
              )}
            </div>
          </Row>
        )
      })}
      <h3>{t('manual')}</h3>
      <Differences before={part.corrected} after={part.text} />
      {part.ai !== undefined && (
        <>
          <h3>Copilot</h3>
          <Differences before={part.text} after={part.ai} />
        </>
      )}
      <div className="actions">
        <button
          className="bordered"
          disabled={busy || !part.original}
          onClick={() => {
            checkpoint(doc)
            patchSection(doc.id, part.id, { text: part.original })
            panel()
          }}
        >
          {t('restoreOriginal')}
        </button>
        <button className="primary" onClick={() => panel()}>
          {t('done')}
        </button>
      </div>
    </Dialog>
  )
}
