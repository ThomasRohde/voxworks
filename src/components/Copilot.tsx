import { useEffect, useRef, useState } from 'react'
import { Check, Cloud, LoaderCircle, Sparkles, X, ArrowRight } from 'lucide-react'
import { tasks, promptFor, sectionProposal, type Task, type Preflight } from '../../shared/intelligence.ts'
import { compare, reviewed, type Region } from '../../shared/review.ts'
import { activeProfile, type Doc } from '../../shared/schema.ts'
import {
  useStudio,
  panel,
  offline,
  display,
  patchSection,
  patchDoc,
  updateProfile,
  configure,
} from '../store.ts'
import { observed, post } from '../platform/service.ts'
import { checkpoint, findDoc } from '../editing.ts'
import { registerMessages, useText } from '../i18n.ts'
import copilotMessages from '../locales/copilot.txt?raw'
import { Dialog, Picker, Language, Row } from './ui.tsx'
import { selection } from './Editor.tsx'
import { Differences } from './Lexicon.tsx'

registerMessages(copilotMessages)

function SectionReview({ doc, answers }: { doc: Doc; answers: string[] }) {
  const t = useText()
  const [items, setItems] = useState(() =>
    answers.map((answer, i) => ({
      value: answer,
      decision: answer.trim() && answer !== doc.sections[i].text ? 'pending' : 'same',
    })),
  )
  const change = (i: number, patch: Partial<(typeof items)[number]>) =>
    setItems(items.map((item, k) => (k === i ? { ...item, ...patch } : item)))
  const count = items.filter((x) => x.decision !== 'same').length
  const approved = items.filter((x) => x.decision === 'accept').length
  function apply() {
    const live = findDoc(doc.id)
    if (live.sections.some((s, i) => s.id !== doc.sections[i]?.id || s.text !== doc.sections[i]?.text)) return
    checkpoint(live)
    patchDoc(doc.id, {
      sections: live.sections.map((s, i) =>
        items[i].decision === 'accept' ? { ...s, text: items[i].value, ai: answers[i], skipped: false } : s,
      ),
    })
    panel()
  }
  return (
    <>
      <h3>
        {t('reviewChanges')} · {approved} / {count}
      </h3>
      {!count && <p>{t('unchanged')}</p>}
      {items.map(
        (item, i) =>
          item.decision !== 'same' && (
            <div className="review-row" key={doc.sections[i].id}>
              <strong>{doc.sections[i].prompt}</strong>
              <Differences before={doc.sections[i].text} after={item.value} />
              <textarea
                rows={3}
                aria-label={t('suggestion') + ' ' + (i + 1)}
                value={item.value}
                onChange={(e) => change(i, { value: e.target.value, decision: 'pending' })}
              />
              <div className="actions wrap">
                <button
                  aria-pressed={item.decision === 'reject'}
                  onClick={() => change(i, { decision: 'reject' })}
                >
                  <X />
                  {t('reject')}
                </button>
                <button
                  aria-pressed={item.decision === 'accept'}
                  onClick={() => change(i, { decision: 'accept' })}
                >
                  <Check />
                  {t('accept')}
                </button>
              </div>
            </div>
          ),
      )}
      <div className="actions wrap sticky">
        <button onClick={() => panel()}>{t('rejectAll')}</button>
        <button
          className="bordered"
          onClick={() =>
            setItems(items.map((item) => (item.decision === 'same' ? item : { ...item, decision: 'accept' })))
          }
        >
          {t('acceptAll')}
        </button>
        <button
          className="primary"
          disabled={!approved || items.some((x) => x.decision === 'pending')}
          onClick={apply}
        >
          {t('apply')}
        </button>
      </div>
    </>
  )
}

function Review({
  original,
  suggestion,
  apply,
}: {
  original: string
  suggestion: string
  apply: (value: string, rule?: { from: string; to: string }) => void
}) {
  const t = useText()
  const [parts, setParts] = useState(() => compare(original, suggestion))
  function change(i: number, next: Partial<Region>) {
    setParts(parts.map((p, j) => (i === j ? { ...p, ...next } : p)))
  }
  const altered = parts.filter((p) => p.decision !== 'same')
  const accepted = altered.filter((p) => p.decision === 'accept')
  const pending = altered.some((p) => p.decision === 'pending')
  const value = reviewed(parts)
  const [remember, setRemember] = useState<number>()
  return (
    <>
      <h3>
        {t('reviewChanges')} · {accepted.length} / {altered.length}
      </h3>
      <div className="diff">
        {parts.map((p, i) => {
          if (p.decision === 'same') return p.before
          return (
            <span key={i}>
              {p.before &&
                p.decision !== 'accept' &&
                (p.decision === 'reject' ? p.before : <del>{p.before}</del>)}
              {p.after && p.decision !== 'reject' && <ins>{p.after}</ins>}
            </span>
          )
        })}
      </div>
      {!altered.length && <p>{t('unchanged')}</p>}
      {parts.map(
        (p, i) =>
          p.decision !== 'same' && (
            <div className="review-row" key={i}>
              <div className="inline">
                <del>{p.before || '∅'}</del>
                <ArrowRight />
                <textarea
                  rows={Math.min(5, 1 + Math.floor(p.after.length / 35))}
                  aria-label={t('suggestion') + ' ' + (i + 1)}
                  value={p.after}
                  onChange={(e) => change(i, { after: e.target.value, decision: 'pending' })}
                />
              </div>
              <div className="actions wrap">
                {p.decision === 'accept' &&
                  p.before.trim() &&
                  p.after.trim() &&
                  p.before.length <= 100 &&
                  p.after.length <= 100 && (
                    <label className="remember-check">
                      <input
                        type="checkbox"
                        checked={remember === i}
                        onChange={(e) => setRemember(e.target.checked ? i : undefined)}
                      />
                      {t('remember')}
                    </label>
                  )}
                <button
                  aria-pressed={p.decision === 'reject'}
                  onClick={() => change(i, { decision: 'reject' })}
                >
                  <X />
                  {t('reject')}
                </button>
                <button
                  aria-pressed={p.decision === 'accept'}
                  onClick={() => change(i, { decision: 'accept' })}
                >
                  <Check />
                  {t('accept')}
                </button>
              </div>
            </div>
          ),
      )}
      <div className="actions wrap sticky">
        <button onClick={() => panel()}>{t('rejectAll')}</button>
        <button
          className="bordered"
          onClick={() =>
            setParts(parts.map((p) => (p.decision === 'same' ? p : { ...p, decision: 'accept' })))
          }
        >
          {t('acceptAll')}
        </button>
        <button
          className="primary"
          disabled={pending || !accepted.length || value === original}
          onClick={() => {
            const term = remember !== undefined ? parts[remember] : null
            apply(
              value,
              term?.decision === 'accept' ? { from: term.before.trim(), to: term.after.trim() } : undefined,
            )
          }}
        >
          {t('apply')}
        </button>
      </div>
    </>
  )
}
export function Copilot({ doc }: { doc: Doc }) {
  const t = useText()
  const { data } = useStudio()
  const [start] = useState(() => {
    const part = doc.sections[doc.index]
    const picked = selection.id === part.id && selection.end > selection.start
    const from = picked ? selection.start : 0,
      to = picked ? selection.end : part.text.length
    return { part, from, to, text: part.text.slice(from, to) }
  })
  const { part, from, to, text } = start
  const [action, setAction] = useState<Task>('recognitionErrors')
  const outbound =
    action === 'populate'
      ? JSON.stringify({ prompts: doc.sections.map((s) => s.prompt), account: text }, null, 2)
      : text
  const [answers, setAnswers] = useState<string[]>()
  const [model, setModel] = useState('')
  const [identity, setIdentity] = useState<Preflight>()
  const [error, setError] = useState('')
  const [waiting, setWaiting] = useState(false)
  const [suggestion, setSuggestion] = useState<string>()
  const controller = useRef<AbortController | null>(null)
  const { target } = activeProfile(data)
  useEffect(() => () => controller.current?.abort(), [])
  const selected = identity?.models.find((m) => m.id === model)
  const account = identity ? [identity.host, identity.auth, identity.account].join(' · ') : ''
  async function request(send: boolean) {
    if (offline() || waiting) return
    const ctrl = (controller.current = new AbortController())
    setWaiting(true)
    setError('')
    try {
      if (send && identity && selected) {
        observed.copilot++
        const result = await post(
          'copilot/propose',
          {
            confirmed: true,
            text: outbound,
            action,
            target,
            model,
            provider: selected.provider,
            account: identity.account,
            auth: identity.auth,
            host: identity.host,
          },
          ctrl.signal,
        )
        if (ctrl.signal.aborted) return
        configure({ model, account })
        if (action === 'populate') setAnswers(sectionProposal(result.text, doc.sections.length))
        else setSuggestion(result.text)
      } else {
        observed.copilot++
        const result: Preflight = await post('copilot/status', { confirmed: true }, ctrl.signal)
        setIdentity(result)
        const previous =
          data.settings.account === [result.host, result.auth, result.account].join(' · ')
            ? data.settings.model
            : ''
        setModel(result.models.find((m) => m.id === previous)?.id ?? '')
      }
    } catch (e) {
      if (!ctrl.signal.aborted)
        setError(
          e instanceof Error &&
            ['copilotDenied', 'accountMismatch', 'modelMismatch', 'copilotUnavailable'].includes(e.message)
            ? e.message
            : 'copilotFailed',
        )
    } finally {
      setWaiting(false)
    }
  }
  function apply(value: string, term?: { from: string; to: string }) {
    const current = findDoc(doc.id)
    if (current.sections.find((s) => s.id === part.id)?.text !== part.text) {
      setError('conflict')
      return
    }
    checkpoint(current)
    const replace = (s: string) => part.text.slice(0, from) + s + part.text.slice(to)
    patchSection(doc.id, part.id, { text: replace(value), ai: replace(suggestion!) })
    display({ panel: term ? 'remember' : undefined, selected: term })
  }
  return (
    <Dialog wide title="GitHub Copilot">
      {error && (
        <p role="alert" className="warning">
          {t(error)}
        </p>
      )}
      {answers ? (
        <SectionReview doc={doc} answers={answers} />
      ) : suggestion !== undefined ? (
        <Review original={text} suggestion={suggestion} apply={apply} />
      ) : (
        <>
          <h3 className="inline">
            <Cloud />
            {t('external')}
          </h3>
          <p>{t('copilotInfo')}</p>
          {offline() ? (
            <p className="warning">{t('offlineLocal')}</p>
          ) : !identity ? (
            <div className="stack">
              <small>{t('authHint')}</small>
              <code>
                npm install --prefix "$HOME/.voxworks/providers/copilot" --ignore-scripts --save-exact
                @microsoft/copilot-sdk@2.0.16
              </code>
              <button className="primary" disabled={waiting} onClick={() => void request(false)}>
                {t('checkCopilot')}
              </button>
            </div>
          ) : (
            <>
              <Row label={t('identity')} note={account}>
                {identity.account}
              </Row>
              <Row label={t('model')}>
                <Picker
                  label={t('model')}
                  disabled={waiting}
                  value={model}
                  options={[
                    { value: '', name: t('selectModel') },
                    ...identity.models.map((m) => ({
                      value: m.id,
                      name: m.id + (m.multiplier !== undefined ? ' · ' + m.multiplier + '×' : ''),
                    })),
                  ]}
                  change={setModel}
                />
              </Row>
              <Row label={t('task')}>
                <Picker<Task>
                  label={t('task')}
                  disabled={waiting}
                  value={action}
                  options={(Object.keys(tasks) as Task[])
                    .filter((key) => key !== 'populate' || doc.kind === 'debrief')
                    .map((value) => ({ value, name: t(value) }))}
                  change={setAction}
                />
              </Row>
              {action === 'translate' && (
                <Row label={t('target')}>
                  <Language
                    label={t('target')}
                    disabled={waiting}
                    value={target}
                    change={(target) => updateProfile({ target })}
                  />
                </Row>
              )}
              <h3>{t('outgoing')}</h3>
              <small>{promptFor(action, target)}</small>
              <div className="preview outbound">{outbound}</div>
              {(!text.trim() || outbound.length > 32000) && <p className="warning">{t('limitText')}</p>}
              <small>{t('allowance')}</small>
              <div className="actions wrap">
                <button className="bordered" onClick={() => panel()}>
                  {t('cancel')}
                </button>
                <button
                  className="primary"
                  disabled={!selected || !text.trim() || outbound.length > 32000 || waiting}
                  onClick={() => void request(true)}
                >
                  <Sparkles />
                  {t('send')}
                </button>
              </div>
            </>
          )}
          {waiting && (
            <div className="inline">
              <LoaderCircle className="spin" />
              {t('processing')}
              <button
                onClick={() => {
                  controller.current?.abort()
                  panel()
                }}
              >
                {t('cancel')}
              </button>
            </div>
          )}
        </>
      )}
    </Dialog>
  )
}
