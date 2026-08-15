import { useSyncExternalStore } from 'react'
import { store } from './store'
import { Topbar } from './components/Topbar'
import { Transcript } from './components/Transcript'
import { Composer } from './components/Composer'
import { QuestionPanel } from './components/QuestionPanel'
import { LockNotice } from './components/LockNotice'
import { HelpPanel } from './components/HelpPanel'

export function App() {
  useSyncExternalStore(store.subscribe, store.getVersion)
  return (
    <div className="app">
      <Topbar />
      <Transcript />
      <LockNotice />
      <QuestionPanel />
      <HelpPanel />
      <Composer />
    </div>
  )
}
