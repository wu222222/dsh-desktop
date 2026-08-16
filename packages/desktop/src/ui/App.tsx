import { useSyncExternalStore } from 'react'
import { store } from './store'
import { Topbar } from './components/Topbar'
import { Transcript } from './components/Transcript'
import { Composer } from './components/Composer'
import { QuestionPanel } from './components/QuestionPanel'
import { LockNotice } from './components/LockNotice'
import { HelpPanel } from './components/HelpPanel'
import { SessionSidebar } from './components/SessionSidebar'
import { ProviderPanel } from './components/ProviderPanel'
import { AgentPresetPanel } from './components/AgentPresetPanel'
import { PluginPanel } from './components/PluginPanel'
import { TrajectoryPanel } from './components/TrajectoryPanel'

export function App() {
  useSyncExternalStore(store.subscribe, store.getVersion)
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
        <ProviderPanel />
        <AgentPresetPanel />
        <PluginPanel />
        <Composer />
      </section>
      <TrajectoryPanel />
    </div>
  )
}
