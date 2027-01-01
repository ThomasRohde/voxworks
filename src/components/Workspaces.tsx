import type { Doc } from '../../shared/schema.ts'
import type { Panel } from '../store.ts'
import { Privacy, Settings, Profiles } from './Settings.tsx'
import { lazy } from 'react'
const Export = lazy(async () => ({ default: (await import('./Documents.tsx')).Export }))
const Library = lazy(async () => ({ default: (await import('./Documents.tsx')).Library }))
const Transfer = lazy(async () => ({ default: (await import('./Documents.tsx')).Transfer }))
const Templates = lazy(async () => ({ default: (await import('./Guided.tsx')).Templates }))
const VocabularyDialog = lazy(async () => ({ default: (await import('./Vocabulary.tsx')).VocabularyDialog }))
const MeetingReview = lazy(async () => ({ default: (await import('./MeetingReview.tsx')).MeetingReview }))
const Accuracy = lazy(async () => ({ default:(await import('./Accuracy.tsx')).Accuracy }))
const Lens = lazy(async () => ({ default: (await import('./Lexicon.tsx')).Lens }))
const RememberRule = lazy(async () => ({ default: (await import('./Lexicon.tsx')).RememberRule }))
const Copilot = lazy(async () => ({ default: (await import('./Copilot.tsx')).Copilot }))
export function Supporting({ modal, doc }: { modal: Panel; doc?: Doc }) {
  switch (modal) {
    case 'vocabulary':
      return <VocabularyDialog doc={doc} />
    case 'meetingReview':
      return doc && <MeetingReview doc={doc} />
    case 'settings':
      return <Settings />
    case 'profiles':
      return <Profiles />
    case 'privacy':
      return <Privacy />
    case 'library':
      return <Library />
    case 'transfer':
      return <Transfer />
    case 'templates':
      return <Templates />
    case 'export':
      return doc && <Export doc={doc} />
    case 'accuracy':
      return doc && <Accuracy doc={doc}/>
    case 'lens':
      return doc && <Lens doc={doc} />
    case 'remember':
      return doc && <RememberRule doc={doc} />
    case 'copilot':
      return doc && <Copilot doc={doc} />
    default:
      return null
  }
}
