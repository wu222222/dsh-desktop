/** Renderer-facing surface exposed by preload.mjs through contextBridge. */
export {}

declare global {
  interface Window {
    dshcc: {
      /** Subscribe to host envelopes; returns an unsubscribe function. */
      onEvent(callback: (envelope: any) => void): () => void
      /** Send a user turn to the Agent Host. */
      send(text: string, images?: import('@dsh-cc/core').ImageDraftWire[]): void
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
      /** Resolve a durable image reference through the official attachment store. */
      readAttachment(requestId: string, attachment: import('@dsh-cc/core').ImageAttachmentWire): void
      /** Open an exact successful tool-produced path through the main-process allowlist. */
      openPath(path: string): Promise<{ ok: boolean; message: string }>
      /** Save the selected session's exact event snapshot as JSON. */
      exportSession(sessionId: string): Promise<{ ok: boolean; message: string }>
      /** Open the native directory picker without exposing filesystem APIs. */
      chooseWorkspace(): Promise<{ ok: boolean; path?: string; message: string }>
      /** Create and atomically switch to a new session rooted at the selected directory. */
      createWorkspaceSession(requestId: string, cwd: string): void
    }
  }
}
