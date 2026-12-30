import { useState, useMemo } from 'react'
import { agendaSuggestions } from '../../shared/agenda.ts'
import { SoundcheckDialog } from './Soundcheck.tsx'
import { AudioLines } from 'lucide-react'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Landmark,
  Languages,
  MessagesSquare,
  Plus,
  Search,
  Server,
} from 'lucide-react'
import { activeProfile, type Doc } from '../../shared/schema.ts'
import {
  dictionaryKey,
  dictionaryKeys,
  domains,
  enabledDictionaries,
  meetingTerms,
  tongues,
  type Domain,
  type Tongue,
} from '../../shared/vocabulary.ts'
import { entries, selectDictionaries } from '../../shared/catalogue.ts'
import { useText } from '../i18n.ts'
import { change, display, panel, useStudio } from '../store.ts'
import { Dialog, Picker, Toggle } from './ui.tsx'

const icons = { banking: Landmark, it: Server, meetings: MessagesSquare }
const examples = {
  banking: 'KYC · SEPA · DORA',
  it: 'Azure · API · Kubernetes',
  meetings: 'KPI · PMO · Scrum',
}
const names = { da: 'Dansk', en: 'English' }

function Agenda({
  existing,
  close,
  save,
}: {
  existing: string[]
  close: () => void
  save: (list: string[]) => void
}) {
  const t = useText()
  const [agenda, paste] = useState('')
  const [list, pick] = useState(existing)
  const suggestions = useMemo(() => agendaSuggestions(agenda), [agenda])
  const rows = meetingTerms([...list, ...suggestions].join(','))
  return (
    <Dialog title={t('fromAgenda')} close={close}>
      <label className="brief-field">
        {t('agendaLabel')}
        <textarea
          data-start
          autoComplete="off"
          spellCheck={false}
          rows={5}
          maxLength={12000}
          value={agenda}
          placeholder="Mette Østergaard, Faisal Khan · Project Nordlys&#10;KYC, realkreditlån, Azure DevOps"
          onChange={(event) => paste(event.target.value)}
        />
      </label>
      <small>{t('agendaInfo')}</small>
      <div className="inline">
        <h3>{t('meetingTerms')}</h3>
        <span className="grow" />
        <small aria-live="polite">{list.length}/12</small>
      </div>
      {rows.length > 0 ? (
        <div className="agenda-options">
          {rows.map((term) => {
            const pinned = list.includes(term)
            return (
              <button
                key={term}
                aria-pressed={pinned}
                disabled={!pinned && list.length >= 12}
                onClick={() => pick(pinned ? list.filter((x) => x !== term) : [...list, term])}
              >
                {pinned ? <Check /> : <Plus />}
                {term}
              </button>
            )
          })}
        </div>
      ) : (
        agenda.trim() && <small>{t('noResults')}</small>
      )}
      <div className="actions">
        <button className="bordered" onClick={close}>
          {t('cancel')}
        </button>
        <button className="primary" onClick={() => save(list)}>
          <Check />
          {t('done')}
        </button>
      </div>
    </Dialog>
  )
}

export function VocabularyDialog({ doc }: { doc?: Doc }) {
  const { data, bilingual, brief, busy } = useStudio()
  const profile = activeProfile(data)
  const t = useText()
  const meeting = doc?.kind === 'dictate'
  const next = meeting || (doc?.kind === 'transcribe' && !doc.source)
  const [picked, setPicked] = useState(() => enabledDictionaries(data))
  const [terms, setTerms] = useState(() =>
    brief && brief.doc === doc?.id && brief.profile === profile.id ? brief.terms.join(', ') : '',
  )
  const [pair, setPair] = useState(!!bilingual)
  const [topic, open] = useState<Domain>()
  const [query, search] = useState('')
  const [agenda, showAgenda] = useState(false)
  const [check, showCheck] = useState(false)
  const [lang, language] = useState<Tongue>(
    profile.recognition === 'da-DK' || (profile.recognition === 'auto' && profile.language === 'da-DK')
      ? 'da'
      : 'en',
  )
  const selected = meetingTerms(terms)
  const invalid =
    selected.length > 12 || terms.split(/[,;\r\n]/).some((raw) => raw.trim() && !meetingTerms(raw).length)
  const all = picked.size === dictionaryKeys.length
  function choose(key: string, on: boolean) {
    const updated = new Set(picked)
    if (on) updated.add(key)
    else updated.delete(key)
    setPicked(updated)
  }
  function save() {
    if (busy || invalid) return
    change((s) => selectDictionaries(s, picked))
    display({
      ...(meeting ? { bilingual: pair } : {}),
      ...(next && doc
        ? { brief: selected.length ? { doc: doc.id, profile: profile.id, terms: selected } : undefined }
        : {}),
      panel: undefined,
    })
  }
  if (check) return <SoundcheckDialog close={() => showCheck(false)} />
  if (agenda)
    return (
      <Agenda
        existing={selected}
        close={() => showAgenda(false)}
        save={(list) => {
          setTerms(list.join(', '))
          showAgenda(false)
        }}
      />
    )
  if (topic) {
    const items = entries(topic, lang).filter((e) =>
      [...e.spellings, e.to].some((s) => s.toLowerCase().includes(query.trim().toLowerCase())),
    )
    const back = () => {
      open(undefined)
      search('')
    }
    const key = dictionaryKey(topic, lang)
    return (
      <Dialog key="entries" title={t('topic_' + topic)} close={back}>
        <div className="inline">
          <button className="link" onClick={back}>
            <ArrowLeft />
            {t('back')}
          </button>
          <span className="grow" />
          <Picker<Tongue>
            label={t('language')}
            value={lang}
            change={language}
            options={tongues.map((value) => ({ value, name: names[value] }))}
          />
          <Toggle
            label={t('topic_' + topic) + ' · ' + names[lang]}
            checked={picked.has(key)}
            change={(on) => choose(key, on)}
          />
        </div>
        <small>{t('hintBudget')}</small>
        <label className="search vocab-search">
          <Search />
          <input
            data-start
            aria-label={t('search')}
            placeholder={t('search')}
            type="search"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <div className="vocab-entries">
          {!items.length && <p>{t('noResults')}</p>}
          {items.map(({ to, spellings }) => {
            const pinned = selected.some((s) => s.toLowerCase() === to.toLowerCase())
            return (
              <div key={to}>
                <strong>{to}</strong>
                <small>{spellings.length ? spellings.join(' / ') + ' → ' + to : t('hintOnly')}</small>
                {next && (
                  <button
                    className="icon"
                    aria-label={t('priorityTerm') + ' ' + to}
                    title={t('priorityTerm')}
                    aria-pressed={pinned}
                    disabled={!pinned && (invalid || selected.length >= 12)}
                    onClick={() =>
                      setTerms(
                        (pinned
                          ? selected.filter((s) => s.toLowerCase() !== to.toLowerCase())
                          : [...selected, to]
                        ).join(', '),
                      )
                    }
                  >
                    {pinned ? <Check /> : <Plus />}
                  </button>
                )}
              </div>
            )
          })}
        </div>
        <div className="actions">
          <small>
            {items.length} {t('words')}
          </small>
          <span className="grow" />
          <button className="primary" onClick={back}>
            {t('done')}
          </button>
        </div>
      </Dialog>
    )
  }
  return (
    <Dialog key="setup" title={t(meeting ? 'meetingSetup' : 'dictionaries')}>
      {meeting && (
        <div className="vocab-pair">
          <Languages />
          <div className="row-label">
            <strong>{t('bilingual')}</strong>
            <small>{t('followTurns')}</small>
          </div>
          <Toggle label={t('bilingual')} checked={pair} change={setPair} />
        </div>
      )}
      <section className="vocab-set">
        <div className="inline">
          <h3>
            {meeting ? t('dictionaries') : t('profiles')} ·{' '}
            {profile.id === 'personal' && profile.name === 'Personal' ? t('personal') : profile.name}
          </h3>
          <span className="grow" />
          <button className="link" onClick={() => setPicked(new Set(all ? [] : dictionaryKeys))}>
            {t(all ? 'chooseNone' : 'chooseAll')}
          </button>
        </div>
        <small>{t('dictionaryInfo')}</small>
        <div className="vocab-grid">
          <span />
          {tongues.map((l) => (
            <small key={l}>{names[l]}</small>
          ))}
          {domains.map((domain) => {
            const Icon = icons[domain]
            const title = t('topic_' + domain)
            return (
              <div className="vocab-row" key={domain}>
                <button onClick={() => open(domain)}>
                  <Icon />
                  <span>
                    <strong>{title}</strong>
                    <small aria-hidden="true">{examples[domain]}</small>
                  </span>
                  <ChevronRight />
                </button>
                {tongues.map((l) => {
                  const key = dictionaryKey(domain, l)
                  return (
                    <Toggle
                      key={l}
                      label={title + ' · ' + names[l]}
                      checked={picked.has(key)}
                      change={(on) => choose(key, on)}
                    />
                  )
                })}
              </div>
            )
          })}
        </div>
      </section>
      {next && (
        <div className="brief-field">
          <div className="inline wrap">
            <label htmlFor="meeting-terms">{t('meetingTerms')}</label>
            <small>{selected.length}/12</small>
            <span className="grow" />
            <button className="link" disabled={invalid} onClick={() => showAgenda(true)}>
              {t('fromAgenda')}
              <ChevronRight />
            </button>
          </div>
          <textarea
            id="meeting-terms"
            rows={2}
            maxLength={1024}
            aria-label={t('meetingTerms')}
            spellCheck={false}
            autoComplete="off"
            placeholder="Nordlys, Project Orion, FinOps"
            value={terms}
            onChange={(e) => setTerms(e.target.value)}
          />
          {invalid ? (
            <small className="danger" role="alert">
              {t('termLimit')}
            </small>
          ) : (
            <small>{t('meetingTermsHint')}</small>
          )}
        </div>
      )}
      <div className="actions wrap">
        {meeting && (
          <>
            <button className="link" onClick={() => showCheck(true)}>
              <AudioLines />
              {t('soundcheck')}
            </button>
            <span className="grow" />
          </>
        )}
        <button className="bordered" onClick={() => panel()}>
          {t('cancel')}
        </button>
        <button className="primary" disabled={busy || invalid} onClick={save}>
          <Check />
          {t('save')}
        </button>
      </div>
    </Dialog>
  )
}
