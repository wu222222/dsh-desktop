import path from 'node:path'

/**
 * Main-process projection for native-only actions. It observes the same Host
 * envelopes forwarded to the renderer, but retains only an export snapshot and
 * a successful-mutation path allowlist.
 */
export class NativeSessionState {
  active
  preview
  pendingMutationPaths = new Map()
  openablePaths = new Map()

  key(value) {
    return path.normalize(value).toLocaleLowerCase('en-US')
  }

  resolve(value) {
    if (!this.active?.cwd || typeof value !== 'string' || value.trim() === '') return undefined
    return path.resolve(this.active.cwd, value)
  }

  observe(event) {
    if (event?.type === 'session/attached') {
      this.active = {
        sessionId: event.sessionId,
        cwd: event.cwd,
        source: 'desktop',
        title: undefined,
        events: [],
      }
      this.preview = undefined
      this.pendingMutationPaths.clear()
      this.openablePaths.clear()
      return
    }
    if (event?.type === 'session/previewed') {
      this.preview = {
        sessionId: event.sessionId,
        cwd: event.cwd,
        source: 'dsh-web',
        title: event.title,
        events: Array.isArray(event.events) ? event.events : [],
      }
      return
    }
    if (event?.type === 'tool/presentation' && event.sessionId === this.active?.sessionId && event.for === 'call') {
      const view = event.view
      const mutation = view?.card === 'diff' || (view?.card === 'generic' && view?.kind === 'edit')
      if (mutation && Array.isArray(view.locations)) {
        this.pendingMutationPaths.set(
          event.callId,
          view.locations.map((location) => location?.path).filter((value) => typeof value === 'string'),
        )
      }
      return
    }
    if (event?.type !== 'session/event' || event.sessionId !== this.active?.sessionId || !event.event) return
    this.active.events.push(event.event)
    if (event.event.type === 'session/title' && typeof event.event.data?.title === 'string') {
      this.active.title = event.event.data.title
    }
    if (event.event.type !== 'tool/result') return
    const callId = event.event.data?.message?.source?.callId
    const block = Array.isArray(event.event.data?.message?.content) ? event.event.data.message.content[0] : undefined
    const successful = event.event.data?.error === undefined && block?.isError !== true
    const locations = typeof callId === 'string' ? this.pendingMutationPaths.get(callId) : undefined
    if (successful && Array.isArray(locations)) {
      for (const location of locations) {
        const resolved = this.resolve(location)
        if (resolved) this.openablePaths.set(this.key(resolved), resolved)
      }
    }
    if (typeof callId === 'string') this.pendingMutationPaths.delete(callId)
  }

  /** Return the canonical path only when a successful official mutation owns it. */
  openablePath(requestedPath) {
    const resolved = this.resolve(requestedPath)
    return resolved === undefined ? undefined : this.openablePaths.get(this.key(resolved))
  }

  /** Copy the selected session so events arriving during file I/O cannot mutate the artifact. */
  exportSnapshot(sessionId) {
    const selected = this.preview?.sessionId === sessionId
      ? this.preview
      : this.active?.sessionId === sessionId
        ? this.active
        : undefined
    if (selected === undefined) return undefined
    return {
      sessionId: selected.sessionId,
      source: selected.source,
      title: selected.title,
      cwd: selected.cwd,
      events: [...selected.events],
    }
  }
}
