import { useSyncExternalStore } from 'react'
import { store } from './store'
import { Topbar } from './components/Topbar'
import { Transcript } from './components/Transcript'
import { Composer } from './components/Composer'
import { QuestionPanel } from './components/QuestionPanel'

export function App() {
  useSyncExternalStore(store.subscribe, store.getVersion)
  return (
    <div className="app">
      <Topbar />
      <Transcript />
      <QuestionPanel />
      <Composer />
    </div>
  )
}
