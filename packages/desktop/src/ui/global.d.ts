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
    }
  }
}
