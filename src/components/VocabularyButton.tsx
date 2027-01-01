import { BookOpenText, ChevronRight } from 'lucide-react'
import { domains, enabledDictionaries } from '../../shared/vocabulary.ts'
import { activeProfile } from '../../shared/schema.ts'
import { useText } from '../i18n.ts'
import { panel, useStudio } from '../store.ts'

export function VocabularyButton({ meeting = false, full = false }: { meeting?: boolean; full?: boolean }) {
  const { data, busy, bilingual, brief } = useStudio()
  const t = useText()
  const count = enabledDictionaries(data).size
  const label = t(meeting ? 'meetingSetup' : 'dictionaries')
  const topics = full ? domains.map((d) => t('topic_' + d)).join(' · ') : ''
  const on = !!count || (meeting && (bilingual || activeProfile(data).languagePair?.enabled)) || !!brief
  return (
    <button
      title={label}
      disabled={busy}
      className={'vocab-open' + (on ? ' configured' : '') + (full ? ' full' : '')}
      onClick={() => panel('vocabulary')}
    >
      <BookOpenText />
      <span>{label}</span> {full && <small>{topics}</small>} {count > 0 && <b>{count}</b>}
      {full && <ChevronRight />}
    </button>
  )
}
