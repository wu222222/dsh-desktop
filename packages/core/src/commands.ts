/**
 * dsh-cc-desktop slash-command registry — the SINGLE source of truth for:
 *   - parsing slash input (renderer pre-checks, Host re-validates),
 *   - /help output,
 *   - the renderer command menu and argument hints.
 *
 * Commands are never sent to the model as user messages. Unknown commands
 * and argument mistakes are rejected before they can reach the Host.
 */

export type CommandId = 'help' | 'new' | 'resume' | 'compact' | 'model' | 'rewind'

export interface CommandArgSpec {
  /** Argument name shown in help. */
  name: string
  /** Placeholder shown in the menu hint. */
  placeholder: string
  required: boolean
  description: string
}

export interface CommandSpec {
  readonly id: CommandId
  /** Canonical invocation without the slash. */
  readonly usage: string
  /** One-line menu label. */
  readonly summary: string
  /** Longer /help description. */
  readonly description: string
  readonly args: readonly CommandArgSpec[]
}

export const COMMAND_SPECS: readonly CommandSpec[] = [
  {
    id: 'help',
    usage: '/help',
    summary: '显示命令、说明和参数',
    description: '列出全部本地命令。命令直接由 Desktop 执行，不会作为普通消息发给模型。',
    args: [],
  },
  {
    id: 'new',
    usage: '/new',
    summary: '开始新会话',
    description: '先获取并锁定一个新的 sessionId，成功后再释放当前会话锁；任何一步失败都保持当前会话不变。',
    args: [],
  },
  {
    id: 'resume',
    usage: '/resume <sessionId>',
    summary: '切换到已有会话',
    description: '先锁定目标会话，成功后切换并释放旧锁；目标被占用或加载失败时保持当前会话不变。',
    args: [
      {
        name: 'sessionId',
        placeholder: '<sessionId>',
        required: true,
        description: '要切换到的持久化会话 id',
      },
    ],
  },
  {
    id: 'compact',
    usage: '/compact',
    summary: '压缩会话上下文',
    description: '仅调用 DSH 官方 compaction 能力（ctx.compaction.compactNow）。未挂载官方后端时明确报错，不伪造压缩。',
    args: [],
  },
  {
    id: 'model',
    usage: '/model [modelId]',
    summary: '查看或切换模型',
    description: '无参数时列出当前 provider 的可用模型；带参数时通过官方 ModelSelection 切换下一步使用的模型，不修改已有会话历史。',
    args: [
      {
        name: 'modelId',
        placeholder: '[modelId]',
        required: false,
        description: '要切换到的模型 id；省略时只查看',
      },
    ],
  },
  {
    id: 'rewind',
    usage: '/rewind <seq>',
    summary: '回退到已闭合回合',
    description: '以官方 fork seed 创建新分支。锚点只允许已闭合回合：用户消息会截止到其之前最近的 turn/end；原会话永不删除或截断。',
    args: [
      {
        name: 'seq',
        placeholder: '<seq>',
        required: true,
        description: '用户消息事件 seq（或已闭合回合的 turn/end seq）',
      },
    ],
  },
] as const

const SPEC_BY_ID = new Map<CommandId, CommandSpec>(COMMAND_SPECS.map((spec) => [spec.id, spec]))

export type ParseSlashResult =
  | { ok: true; spec: CommandSpec; args: string }
  | { ok: false; reason: 'not-a-command'; input: string }
  | { ok: false; reason: 'unknown'; input: string; command: string; suggestions: readonly CommandSpec[] }
  | { ok: false; reason: 'missing-args'; spec: CommandSpec }
  | { ok: false; reason: 'extra-args'; spec: CommandSpec }

/**
 * Parse one slash input line into a command spec + argument tail.
 * Whitespace is trimmed; arguments stay verbatim otherwise.
 */
export function parseSlashCommand(input: string): ParseSlashResult {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) {
    return { ok: false, reason: 'not-a-command', input: trimmed }
  }
  const firstSpace = trimmed.search(/\s/)
  const commandToken = firstSpace === -1 ? trimmed.slice(1) : trimmed.slice(1, firstSpace)
  const args = firstSpace === -1 ? '' : trimmed.slice(firstSpace).trim()
  const spec = SPEC_BY_ID.get(commandToken.toLowerCase() as CommandId)
  if (spec === undefined) {
    const needle = commandToken.toLowerCase()
    const suggestions = COMMAND_SPECS.filter((candidate) => candidate.id.startsWith(needle))
    return { ok: false, reason: 'unknown', input: trimmed, command: commandToken, suggestions }
  }
  const required = spec.args.filter((arg) => arg.required)
  if (required.length > 0 && args === '') {
    return { ok: false, reason: 'missing-args', spec }
  }
  if (spec.args.length === 0 && args !== '') {
    return { ok: false, reason: 'extra-args', spec }
  }
  return { ok: true, spec, args }
}

/**
 * Menu filter for the composer: prefix-match command names (or return the
 * exact command when the user has already typed a space).
 */
export function matchCommands(input: string): readonly CommandSpec[] {
  const trimmed = input.trimStart()
  if (!trimmed.startsWith('/')) return []
  const firstSpace = trimmed.search(/\s/)
  const token = (firstSpace === -1 ? trimmed.slice(1) : trimmed.slice(1, firstSpace)).toLowerCase()
  if (token === '') return COMMAND_SPECS
  if (firstSpace !== -1) {
    const exact = SPEC_BY_ID.get(token as CommandId)
    return exact === undefined ? [] : [exact]
  }
  return COMMAND_SPECS.filter((spec) => spec.id.startsWith(token))
}

/** Render the /help panel body from the registry. */
export function helpText(specs: readonly CommandSpec[] = COMMAND_SPECS): string {
  const lines = specs.map((spec) => `${spec.usage}\n  ${spec.description}`)
  return lines.join('\n')
}