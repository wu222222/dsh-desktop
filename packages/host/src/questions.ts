/**
 * Host-side questionnaire bridge — the desktop half of the DSH
 * user-interaction seam (`ctx.userQuestions`).
 *
 * The model-facing `ask_user_question` tool parks on the service until a
 * provider answers. This provider parks asks FIFO, publishes one question at
 * a time over the dsh-cc bridge as `question/ask`, and settles the harness
 * promise when the renderer answers (`question/answer`) or interrupts
 * (`question/abort`). Queue semantics mirror dsh-cc-tui's QuestionStore:
 * concurrent asks from subagents drain in order, and a settled batch is
 * summarized for the transcript.
 */
import {
  UserQuestionError,
  type AskUserQuestionAnswer,
  type AskUserQuestionAnswerItem,
  type AskUserQuestionItem,
  type AskUserQuestionRequest,
} from '@deepseek-ai/dsh-user-questions'
import type { Bridge, QuestionWire } from '@dsh-cc/core'

/** One queued/active ask and its settle hooks. */
interface PendingQuestion {
  readonly request: AskUserQuestionRequest
  /** Stable identity for the panel key (fresh selection state per question). */
  readonly batchId: number
  /** Index of the question currently shown (0-based). */
  index: number
  /** Answers collected so far, in question order. */
  readonly answers: AskUserQuestionAnswerItem[]
  resolve: (answer: AskUserQuestionAnswer) => void
  reject: (error: unknown) => void
  onAbort: () => void
}

const ASK_ABORTED = 'ASK_ABORTED'

/** Truncate a long answer line for the transcript summary. */
function clip(text: string, max = 140): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}…`
}

function toWireQuestion(question: AskUserQuestionItem): QuestionWire {
  return {
    id: question.id,
    question: question.question,
    ...(question.detail !== undefined ? { detail: question.detail } : {}),
    ...(question.header !== undefined ? { header: question.header } : {}),
    ...(question.options !== undefined ? { options: question.options } : {}),
    ...(question.multiSelect === true ? { multiSelect: true } : {}),
    ...(question.intent !== undefined
      ? { intent: { kind: question.intent.kind, approve: question.intent.approve } }
      : {}),
  }
}

export class QuestionBridge {
  private sessionId = ''
  private readonly queue: PendingQuestion[] = []
  private active: PendingQuestion | undefined
  private batchSeq = 0

  constructor(private readonly bridge: Bridge) {}

  /** Bind outgoing envelopes to the session resolved after plugin attach. */
  attach(sessionId: string): void {
    this.sessionId = sessionId
  }

  /**
   * Provider entry point — called by `ctx.userQuestions.ask()` when the
   * model runs the `ask_user_question` tool.
   */
  ask(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer> {
    return new Promise<AskUserQuestionAnswer>((resolve, reject) => {
      const pending: PendingQuestion = {
        request,
        batchId: ++this.batchSeq,
        index: 0,
        answers: [],
        resolve,
        reject,
        onAbort: () => {
          if (this.active === pending) {
            this.active = undefined
            this.fail(pending)
            this.startNext()
            this.emitState()
            return
          }
          const at = this.queue.indexOf(pending)
          if (at >= 0) this.queue.splice(at, 1)
          this.fail(pending)
        },
      }
      request.signal?.addEventListener('abort', pending.onAbort, { once: true })
      this.queue.push(pending)
      this.startNext()
      this.emitState()
    })
  }

  /** Advance to the next queued ask, if any. */
  private startNext(): void {
    if (this.active !== undefined || this.queue.length === 0) return
    this.active = this.queue.shift()
  }

  /** Publish the current state: one question, or a dismissal. */
  private emitState(): void {
    const pending = this.active
    const question = pending?.request.questions[pending.index]
    if (pending === undefined || question === undefined) {
      this.bridge.emit({ v: 1, type: 'question/dismiss', sessionId: this.sessionId })
      return
    }
    this.bridge.emit({
      v: 1,
      type: 'question/ask',
      sessionId: this.sessionId,
      key: `${pending.batchId}-${pending.index}`,
      question: toWireQuestion(question),
      position: pending.index + 1,
      total: pending.request.questions.length,
      answered: pending.answers.length,
    })
  }

  /** The user submitted the current question. */
  answer(selected: string[], custom?: string): void {
    const pending = this.active
    const question = pending?.request.questions[pending.index]
    if (pending === undefined || question === undefined) return
    pending.answers.push({
      id: question.id,
      selected: [...selected],
      ...(custom !== undefined && custom !== '' ? { custom } : {}),
    })
    pending.index += 1
    if (pending.index >= pending.request.questions.length) {
      this.active = undefined
      pending.resolve({ answers: [...pending.answers] })
      this.emitSummary(pending)
      this.startNext()
    }
    this.emitState()
  }

  /** The user interrupted the questionnaire (Esc / 取消按钮). */
  abort(): void {
    const pending = this.active
    if (pending === undefined) return
    this.active = undefined
    this.fail(pending)
    this.startNext()
    this.emitState()
  }

  /** Reject the active and all queued asks (plugin teardown). */
  rejectAll(): void {
    const active = this.active
    this.active = undefined
    if (active !== undefined) this.fail(active)
    for (const pending of this.queue.splice(0)) this.fail(pending)
    this.emitState()
  }

  private fail(pending: PendingQuestion): void {
    pending.reject(new UserQuestionError(
      'ask_user_question was interrupted before the user answered',
      ASK_ABORTED,
    ))
  }

  private emitSummary(pending: PendingQuestion): void {
    const lines = pending.answers.map(answer => {
      const question = pending.request.questions.find(q => q.id === answer.id)
      const text = answer.custom !== undefined && answer.custom !== ''
        ? answer.custom
        : answer.selected.join('、')
      return `· ${question?.question ?? answer.id} → ${clip(text)}`
    })
    this.bridge.emit({
      v: 1,
      type: 'question/summary',
      sessionId: this.sessionId,
      title: `📋 问卷已答 · ${pending.request.questions.length} 题`,
      lines,
    })
  }
}
