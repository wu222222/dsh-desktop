/**
 * dsh-cc bridge protocol — the single contract between the Agent Host (the
 * process running the DSH cordis tree) and any UI surface.
 *
 * Design rules:
 * - Every envelope is JSON-serializable: it crosses stdio JSON lines
 *   (headless nail) and Electron MessagePorts (utilityProcess worker)
 *   unchanged.
 * - Host→UI is an append-only event stream; UI→Host is fire-and-forget
 *   commands. Consumers rebuild their own state (the M1 core reducer does
 *   this once, both renderers consume it).
 * - `v` is the protocol version; bump on any breaking shape change.
 * - `session/event` envelopes carry DSH session events VERBATIM — the wire
 *   shape is the persistence-artifact shape, plain JSON by DSH contract.
 *   Derivation into transcript rows is consumer-side view-model work (M1),
 *   never host-side.
 */

/** Raw DSH session event forwarded verbatim (type is always present on the
 * DSH event records: user/message, assistant/chunk, assistant/message,
 * tool/call, tool/result, turn/start, turn/end, request/header,
 * session/title, todo/write, activity/status, …). */
export type SessionEventWire = Record<string, unknown> & { type: string }

/** One selectable option of a question, wire-safe. */
export interface QuestionOptionWire {
  label: string
  description?: string
}

/** A plan-review intent (the only intent shape in the DSH contract). */
export type QuestionIntentWire = { kind: 'plan-review'; approve: string }

/** A single question in an ask_user_question request, wire-safe. */
export interface QuestionWire {
  id: string
  question: string
  detail?: string
  header?: string
  options?: QuestionOptionWire[]
  multiSelect?: boolean
  intent?: QuestionIntentWire
}

/** Who currently owns a session lock, wire-safe (null when unknown/corrupt). */
export interface SessionLockOwnerWire {
  instanceId: string
  pid: number
  hostname: string
  acquiredAt: number
  lastRenewAt: number
  expiresAt: number
}

/** One session-history sidebar row, wire-safe. */
export interface SessionListItemWire {
  sessionId: string
  createdAt: number
  cwd?: string
  parentSession?: string
  title?: string
  /** Desktop's writable store or the official DSH Web JSONL archive. */
  source: 'desktop' | 'dsh-web'
  live: boolean
  persisted: boolean
  /** Official workspace registry membership (Desktop) or a cwd-derived
   * read-only group (DSH Web). */
  workspaceId?: string
  workspaceTitle?: string
  workspacePath?: string
  agentPreset?: string
}

export interface WorkspaceWire {
  id: string
  title: string
  path: string
  sessionIds: string[]
}

export interface AgentPresetWire {
  id: string
  name: string
  description?: string
  trust: 'system' | 'user'
  isDefault: boolean
  broken?: string
}

export interface PluginInventoryWire {
  entryId: string
  moduleName: string
  enabled: boolean
  fiberPhase: 'pending' | 'loading' | 'active' | 'failed' | 'unloading' | null
  /** Only Desktop-managed external entries can be changed from the UI.
   * Bundle/profile entries stay read-only, matching Harness inventory. */
  managed: boolean
  restartRequired?: boolean
  config?: unknown
}

export interface MessageFeedbackWire {
  messageId: string
  rating: 'positive' | 'negative'
  note?: string
  version: string
  createdAt: number
  updatedAt: number
}

/** One provider model shown by the Desktop model switcher. */
export interface ProviderModelWire {
  id: string
  name: string
  description?: string
}

/** Credential facts are deliberately value-free. */
export interface ProviderCredentialWire {
  configured: boolean
  writable: boolean
  source?: string
}

/** One active or configurable provider route. */
export interface ProviderListItemWire {
  id: string
  name: string
  active: boolean
  configurable: boolean
  declared?: boolean
  settingsNs?: string
  models: ProviderModelWire[]
  credential?: ProviderCredentialWire
}

/** Draft accepted by the official llm-pi-ai settings namespace. */
export interface ProviderDraftWire {
  providerId: string
  displayName?: string
  baseURL?: string
  api?: string
  modelIds: string[]
  /** Write-only over the bridge; the Host never echoes it. */
  apiKey?: string
}

/** One official Harness command advertised for the attached Agent. */
export interface HarnessCommandWire {
  name: string
  description: string
  inputHint?: string
}

/** One switchable permission preset from the official permission service. */
export interface PermissionPresetWire {
  value: string
  name: string
  description?: string
}

export type ImageMediaTypeWire = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

/** Renderer-owned image draft. Bytes cross the JSON bridge as base64 and are
 * replaced by a durable Harness attachment reference before session append. */
export interface ImageDraftWire {
  mediaType: ImageMediaTypeWire
  base64: string
  name?: string
}

/** Content-addressed official attachment reference carried by session logs. */
export interface ImageAttachmentWire {
  attachmentId: string
  mediaType: ImageMediaTypeWire
  bytes: number
  width: number
  height: number
  name?: string
}

/** Provider-neutral tool render intent projected by the official Harness tool
 * definition. Desktop keeps this deliberately smaller than the browser view:
 * it carries only the facts needed for truthful cards, diffs and file links. */
export interface ToolLocationWire {
  path: string
  line?: number
}

export interface ToolDiffWire {
  path: string
  oldText: string | null
  newText: string
}

export interface ToolPresentationWire {
  card: 'generic' | 'terminal' | 'diff' | 'search' | 'read' | 'web'
  title?: string
  kind?: 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'fetch' | 'other'
  locations?: ToolLocationWire[]
  diffs?: ToolDiffWire[]
  output?: string
  exitCode?: number
  signal?: string
}

export interface JobWire {
  id: string
  kind: string
  label: string
  status: 'running' | 'stopping' | 'completed' | 'killed' | 'failed'
  detail?: string
  startedAt: number
  finishedAt?: number
}

/** One human-invocable Skill candidate for the `/` input trigger. */
export interface SkillWire {
  name: string
  description: string
  whenToUse?: string
}

export type SubagentWire = {
  id: string
  parentId: string
  depth: number
  kind: 'child'
  activity: 'running' | 'inactive'
  mode: 'one-shot' | 'continuable'
  label?: string
  hasChildren: boolean
} | {
  id: string
  parentId: string
  depth: number
  kind: 'diagnostic'
  reason: 'corrupt' | 'unsupported' | 'unavailable'
}

/** Host → UI envelopes. */
export type HostEvent =
  | {
      v: 1
      type: 'hello'
      host: string
      pid: number
      nodeVersion: string
      electron: boolean
      dshHome: string
      sessionsRoot: string
    }
  | { v: 1; type: 'session/attached'; sessionId: string; resumed: boolean; cwd: string }
  | {
      v: 1
      type: 'session/previewed'
      sessionId: string
      source: 'dsh-web'
      cwd?: string
      title?: string
      events: SessionEventWire[]
    }
  | { v: 1; type: 'session/event'; sessionId: string; event: SessionEventWire }
  | {
      v: 1
      type: 'tool/presentation'
      sessionId: string
      seq: number
      callId: string
      for: 'call' | 'result'
      view: ToolPresentationWire
    }
  | { v: 1; type: 'jobs/listed'; sessionId: string; items: JobWire[] }
  | { v: 1; type: 'subagents/listed'; sessionId: string; items: SubagentWire[] }
  | { v: 1; type: 'subagents/list-error'; sessionId: string; message: string }
  | { v: 1; type: 'skills/listed'; sessionId: string; items: SkillWire[] }
  | { v: 1; type: 'skills/list-error'; sessionId: string; message: string }
  | { v: 1; type: 'agent/status'; sessionId: string; status: string }
  | {
      v: 1
      type: 'question/ask'
      sessionId: string
      /** Stable panel key; changes per question so the UI resets selections. */
      key: string
      question: QuestionWire
      /** 1-based position in the current batch. */
      position: number
      total: number
      /** Questions already answered before this one. */
      answered: number
    }
  | {
      v: 1
      type: 'question/summary'
      sessionId: string
      title: string
      lines: string[]
    }
  | { v: 1; type: 'question/dismiss'; sessionId: string }
  | {
      v: 1
      type: 'session/locked'
      sessionId: string
      /** The owning Desktop instance, or undefined when the lock state is
       * unreadable (the UI should still treat it as occupied). */
      owner?: SessionLockOwnerWire
    }
  | {
      v: 1
      type: 'command/result'
      requestId: string
      command: string
      status: 'ok' | 'error'
      message: string
      detail?: string
    }
  | { v: 1; type: 'model/changed'; sessionId: string; provider: string; model: string }
  | {
      v: 1
      type: 'sessions/listed'
      requestId: string
      items: SessionListItemWire[]
      workspaces: WorkspaceWire[]
      total: number
      offset: number
      limit: number
    }
  | {
      v: 1
      type: 'sessions/list-error'
      requestId: string
      message: string
    }
  | {
      v: 1
      type: 'providers/listed'
      requestId: string
      items: ProviderListItemWire[]
    }
  | { v: 1; type: 'providers/list-error'; requestId: string; message: string }
  | {
      v: 1
      type: 'agent-presets/listed'
      sessionId: string
      current: string
      blank: boolean
      items: AgentPresetWire[]
    }
  | { v: 1; type: 'agent-presets/error'; message: string }
  | { v: 1; type: 'plugins/listed'; requestId: string; items: PluginInventoryWire[] }
  | { v: 1; type: 'plugins/error'; requestId: string; message: string }
  | {
      v: 1
      type: 'plugins/mutation-result'
      requestId: string
      status: 'ok' | 'error'
      message: string
    }
  | { v: 1; type: 'message-feedback/listed'; sessionId: string; items: MessageFeedbackWire[] }
  | {
      v: 1
      type: 'message-feedback/mutation-result'
      requestId: string
      status: 'ok' | 'error'
      message: string
    }
  | {
      v: 1
      type: 'provider/save-result'
      requestId: string
      status: 'ok' | 'error'
      message: string
    }
  | {
      v: 1
      type: 'commands/listed'
      sessionId: string
      items: HarnessCommandWire[]
    }
  | {
      v: 1
      type: 'permission/state'
      sessionId: string
      current: string
      options: PermissionPresetWire[]
    }
  | {
      v: 1
      type: 'attachment/data'
      requestId: string
      attachmentId: string
      mediaType: ImageMediaTypeWire
      base64: string
    }
  | {
      v: 1
      type: 'attachment/read-error'
      requestId: string
      attachmentId: string
      message: string
    }
  | { v: 1; type: 'send/rejected'; message: string }
  | { v: 1; type: 'error'; where: string; message: string; detail?: string }

/** UI → Host commands (M0 surface; grows with the TUI command set in M3). */
export type UiCommand =
  | { v: 1; type: 'send'; text: string; images?: ImageDraftWire[] }
  | { v: 1; type: 'cancel' }
  | {
      v: 1
      type: 'question/answer'
      selected: string[]
      custom?: string
    }
  | { v: 1; type: 'question/abort' }
  | { v: 1; type: 'lock/retry' }
  | { v: 1; type: 'command/run'; requestId: string; text: string }
  | {
      v: 1
      type: 'sessions/list'
      requestId: string
      offset: number
      limit: number
      query: string
      source?: 'all' | 'desktop' | 'dsh-web'
    }
  | { v: 1; type: 'session/preview'; requestId: string; sessionId: string }
  | { v: 1; type: 'session/rename'; requestId: string; sessionId: string; title: string }
  | { v: 1; type: 'session/archive'; requestId: string; sessionId: string }
  | { v: 1; type: 'workspace/rename'; requestId: string; workspaceId: string; title: string }
  | { v: 1; type: 'providers/list'; requestId: string }
  | { v: 1; type: 'provider/add'; requestId: string; draft: ProviderDraftWire }
  | { v: 1; type: 'skills/list'; requestId: string }
  | { v: 1; type: 'model/select'; requestId: string; provider: string; model: string }
  | { v: 1; type: 'agent-presets/list'; requestId: string }
  | { v: 1; type: 'agent-presets/select'; requestId: string; agentPreset: string }
  | { v: 1; type: 'plugins/list'; requestId: string }
  | {
      v: 1
      type: 'plugins/save'
      requestId: string
      entryId: string
      moduleName: string
      enabled: boolean
      config?: unknown
    }
  | { v: 1; type: 'plugins/toggle'; requestId: string; entryId: string; enabled: boolean }
  | { v: 1; type: 'plugins/remove'; requestId: string; entryId: string }
  | { v: 1; type: 'message-feedback/list'; requestId: string; sessionId: string }
  | {
      v: 1
      type: 'message-feedback/put'
      requestId: string
      sessionId: string
      messageId: string
      rating: 'positive' | 'negative'
      note?: string
      ifVersion: string | null
    }
  | {
      v: 1
      type: 'message-feedback/delete'
      requestId: string
      sessionId: string
      messageId: string
      ifVersion: string
    }
  | { v: 1; type: 'attachment/read'; requestId: string; attachment: ImageAttachmentWire }
  | { v: 1; type: 'workspace/new'; requestId: string; cwd: string }
  | { v: 1; type: 'shutdown' }

/** Bidirectional transport seam. Implemented by the stdio JSON-lines bridge
 * (headless nail), the Electron MessagePort bridge (utilityProcess worker),
 * and the in-process bridge (tests). */
export interface Bridge {
  emit(event: HostEvent): void
  onCommand(handler: (command: UiCommand) => void): void
  /** Release the transport; idempotent. */
  close(): void
}

/**
 * Round-trip an unknown DSH event through JSON so the wire contract holds
 * even if a future event record carries a non-serializable field (it is
 * dropped rather than crashing the transport). Returns undefined for
 * payloads without a string `type` — consumers skip those silently.
 */
export function toWireEvent(event: unknown): SessionEventWire | undefined {
  try {
    const round = JSON.parse(JSON.stringify(event)) as SessionEventWire | null
    if (round !== null && typeof round === 'object' && typeof round.type === 'string') {
      return round
    }
    return undefined
  } catch {
    return undefined
  }
}
