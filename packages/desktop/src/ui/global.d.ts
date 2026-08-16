/** Renderer-facing surface exposed by preload.mjs through contextBridge. */
export {}

declare global {
  interface Window {
    dshcc: {
      /** Subscribe to host envelopes; returns an unsubscribe function. */
      onEvent(callback: (envelope: any) => void): () => void
      /** Send a user turn to the Agent Host. */
      send(text: string): void
      /** Interrupt the running turn (keeps the staged inbox). */
      cancel(): void
      /** Answer the currently displayed question (option labels + optional text). */
      answerQuestion(selected: string[], custom?: string): void
      /** Interrupt the currently displayed question (ASK_ABORTED). */
      abortQuestion(): void
      /** Retry acquiring the session lock after a `session/locked` event. */
      retryLock(): void
      /** Run a slash command on the Agent Host (never sent as a user message). */
      runCommand(text: string, requestId: string): void
      /** Query the official session-history service with pagination/search. */
      listSessions(requestId: string, offset: number, limit: number, query: string, source?: 'all' | 'desktop' | 'dsh-web'): void
      /** Read-only preview of an official DSH Web JSONL session. */
      previewSession(requestId: string, sessionId: string): void
      /** List active/configurable model provider routes (never credential values). */
      listProviders(requestId: string): void
      /** Add an official llm-pi-ai provider profile; apiKey is write-only. */
      addProvider(requestId: string, draft: import('@dsh-cc/core').ProviderDraftWire): void
      /** Select an active provider/model for the next Agent request. */
      selectModel(requestId: string, provider: string, model: string): void
    }
  }
}
