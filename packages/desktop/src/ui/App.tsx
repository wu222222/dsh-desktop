import { useSyncExternalStore } from 'react'
import { store } from './store'
import { Topbar } from './components/Topbar'
import { Transcript } from './components/Transcript'
import { Composer } from './components/Composer'
import { QuestionPanel } from './components/QuestionPanel'
import { LockNotice } from './components/LockNotice'
import { HelpPanel } from './components/HelpPanel'
import { SessionSidebar } from './components/SessionSidebar'

export function App() {
  useSyncExternalStore(store.subscribe, store.getVersion)
  return (
    <div className="app">
      <Topbar />
      <SessionSidebar />
      <Transcript />
      <LockNotice />
      <QuestionPanel />
      <HelpPanel />
      <Composer />
    </div>
  )
}
