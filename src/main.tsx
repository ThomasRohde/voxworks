import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import { init, display, current } from './store.ts'
import './styles.css'
createRoot(document.getElementById('root')!).render(<App />)
void init().catch((e) =>
  display({
    error: e instanceof Error && e.message === 'incompatible' ? 'incompatible' : 'storageError',
    ready: current().ready,
  }),
)
