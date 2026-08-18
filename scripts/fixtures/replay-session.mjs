/**
 * An anonymized, deterministic session event stream shared by the offline
 * replay probes. The shapes match persisted Harness wire events; all prose,
 * ids, model names, and token counts are synthetic and contain no user data.
 */
export const REPLAY_FIXTURE_ID = 'fixture-completed-session'
export const REPLAY_USER_TEXT = '请验证 Desktop 的确定性会话回放是否正常。'
export const REPLAY_INJECTED_SENTINEL = 'FIXTURE_INJECTED_CONTEXT'
export const REPLAY_REASONING_SENTINEL = 'FIXTURE_REASONING_ONLY'
export const REPLAY_ASSISTANT_SENTINEL = 'FIXTURE_ASSISTANT_OK'

export const REPLAY_ASSISTANT_TEXT = [
  `${REPLAY_ASSISTANT_SENTINEL}：确定性回放已经成功。`,
  '这个脱敏样本会依次经过用户消息、请求头、上下文窗口、思考增量、文本流、用量统计和完成边界。',
  '回放 reducer 应当把可见回答放进 assistant 行，把内部思考单独放进 reasoning 行，并过滤插件注入的运行时上下文。',
  '同一个 turn/step 的 usage chunk 与 assistant message 会携带相同用量，但累计值只能计算一次。',
  '最后一个回合以 completed 结束，因此 TPS 必须由两个文本增量之间的正时间间隔计算得到，并且所有流式行都应在回放结束后关闭。',
].join('')

export const REPLAY_EXPECTED = Object.freeze({
  model: 'fixture-model',
  provider: 'fixture-provider',
  contextWindow: 8192,
  inputTokens: 12,
  outputTokens: 40,
  cacheReadTokens: 100,
  cacheWriteTokens: 0,
  tps: 200,
})

const usage = Object.freeze({
  inputTokens: REPLAY_EXPECTED.inputTokens,
  outputTokens: REPLAY_EXPECTED.outputTokens,
  cacheReadTokens: REPLAY_EXPECTED.cacheReadTokens,
  cacheWriteTokens: REPLAY_EXPECTED.cacheWriteTokens,
})

export const REPLAY_FIXTURE_EVENTS = Object.freeze([
  { type: 'session/title', seq: 0, time: 1_000, data: { title: 'Deterministic replay fixture' } },
  {
    type: 'user/message',
    seq: 1,
    time: 1_010,
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: REPLAY_USER_TEXT }] },
  },
  {
    type: 'user/message',
    seq: 2,
    time: 1_020,
    data: {
      source: { kind: 'plugin', plugin: 'fixture-runtime-context' },
      content: [{ type: 'text', text: REPLAY_INJECTED_SENTINEL }],
    },
  },
  { type: 'turn/start', seq: 3, time: 1_030, data: { turn: 1 } },
  {
    type: 'request/header',
    seq: 4,
    time: 1_040,
    data: {
      header: {
        config: {
          model: REPLAY_EXPECTED.model,
          provider: REPLAY_EXPECTED.provider,
          reasoningEffort: 'high',
        },
      },
    },
  },
  {
    type: 'request/context',
    seq: 5,
    time: 1_050,
    data: {
      contextWindow: REPLAY_EXPECTED.contextWindow,
      model: REPLAY_EXPECTED.model,
      provider: REPLAY_EXPECTED.provider,
    },
  },
  {
    type: 'assistant/chunk',
    seq: 6,
    time: 1_100,
    data: {
      turn: 1,
      step: 1,
      chunk: { type: 'reasoning-delta', text: `${REPLAY_REASONING_SENTINEL}：检查回放边界与指标。` },
    },
  },
  {
    type: 'assistant/chunk',
    seq: 7,
    time: 1_200,
    data: {
      turn: 1,
      step: 1,
      chunk: { type: 'text-delta', text: REPLAY_ASSISTANT_TEXT.slice(0, 90) },
    },
  },
  {
    type: 'assistant/chunk',
    seq: 8,
    time: 1_400,
    data: {
      turn: 1,
      step: 1,
      chunk: { type: 'text-delta', text: REPLAY_ASSISTANT_TEXT.slice(90) },
    },
  },
  {
    type: 'assistant/chunk',
    seq: 9,
    time: 1_410,
    data: { turn: 1, step: 1, chunk: { type: 'usage', usage } },
  },
  {
    type: 'assistant/message',
    seq: 10,
    time: 1_420,
    data: {
      turn: 1,
      step: 1,
      message: {
        id: 'fixture-assistant-message',
        role: 'assistant',
        content: [{ type: 'text', text: REPLAY_ASSISTANT_TEXT }],
      },
      usage,
    },
  },
  { type: 'turn/end', seq: 11, time: 1_430, data: { turn: 1, reason: { kind: 'completed' } } },
])
