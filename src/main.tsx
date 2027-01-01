import { createRoot } from 'react-dom/client'
import { resolveLanguage } from '../shared/languages.ts'
import { init, display, current } from './store.ts'
import './styles.css'
const root = createRoot(document.getElementById('root')!)
const practice = location.hash.match(/^#tab-audio\/([a-zA-Z-]+)\/(dark|light)$/)
if (practice) {
  // A playback-only surface. No second editor, API session, microphone,
  // home access or IndexedDB writer is needed for this tab.
  const language = resolveLanguage(practice[1]) ?? 'en-GB'
  document.documentElement.lang = language
  document.documentElement.dataset.theme = practice[2]
  void import('./components/Practice.tsx').then(({ Practice }) =>
    root.render(<Practice language={language} />),
  )
} else {
  void import('./App.tsx').then(({ default: App }) => root.render(<App />))
  void init().catch((e) =>
    display({
      error: e instanceof Error && e.message === 'incompatible' ? 'incompatible' : 'storageError',
      ready: current().ready,
    }),
  )
}
