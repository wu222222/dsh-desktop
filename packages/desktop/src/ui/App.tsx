import { useEffect, useSyncExternalStore } from 'react'
import { store } from './store'
import { Topbar } from './components/Topbar'
import { Transcript } from './components/Transcript'
import { Composer } from './components/Composer'
import { QuestionPanel } from './components/QuestionPanel'
import { LockNotice } from './components/LockNotice'
import { HelpPanel } from './components/HelpPanel'
import { SessionSidebar } from './components/SessionSidebar'
import { SettingsPanel } from './components/SettingsPanel'
import { NewSessionDialog } from './components/NewSessionDialog'
import { AgentPresetPanel } from './components/AgentPresetPanel'
import { TrajectoryPanel } from './components/TrajectoryPanel'

export function App() {
  useSyncExternalStore(store.subscribe, store.getVersion)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!event.ctrlKey && !event.metaKey) return
      const key = event.key.toLowerCase()
      if (key === 'n') {
        event.preventDefault()
        store.runCommand('/new')
      } else if (key === 'k') {
        event.preventDefault()
        const composer = document.querySelector<HTMLTextAreaElement>('.composer textarea')
        composer?.focus()
      } else if (key === ',') {
        event.preventDefault()
        store.toggleProviders()
      } else if (key === 't' && event.shiftKey) {
        event.preventDefault()
        store.toggleTrajectory()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div className="app">
      <SessionSidebar />
      <section className="workspace">
        <Topbar />
        <Transcript />
        <div className="interaction-stack">
          <LockNotice />
          <QuestionPanel />
          <HelpPanel />
        </div>
        <SettingsPanel />
        <NewSessionDialog />
        <AgentPresetPanel />
        <Composer />
      </section>
      <TrajectoryPanel />
    </div>
  )
}
