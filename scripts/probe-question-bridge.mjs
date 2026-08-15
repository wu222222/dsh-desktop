/**
 * QuestionBridge unit probe — drives the host-side questionnaire state
 * machine without an LLM or Electron:
 *
 *   node scripts/probe-question-bridge.mjs
 *
 * Asserts the dsh-cc bridge contract for ask_user_question:
 *   1. ask() emits `question/ask` with the wire-safe question shape;
 *   2. answers settle the harness promise and emit `question/summary`;
 *   3. the queue drains and the final state is `question/dismiss`;
 *   4. abort() rejects with the DSH ASK_ABORTED error.
 *
 * exit 0 = contract proven · 1 = broken.
 */
import { QuestionBridge } from '../packages/host/lib/questions.js'

const events = []
const bridge = {
  emit(event) {
    events.push(event)
  },
  onCommand() {},
  close() {},
}

let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

const questions = new QuestionBridge(bridge)
questions.attach('probe-session')

const askPromise = questions.ask({
  questions: [
    {
      id: 'q1',
      question: '选一个方向？',
      options: [
        { label: 'A', description: '方向 A' },
        { label: 'B', description: '方向 B' },
      ],
    },
    { id: 'q2', question: '补充一句', multiSelect: false },
  ],
})

const ask1 = events.at(-1)
check('ask publishes question/ask', ask1?.type === 'question/ask')
check('ask carries wire-safe question', ask1?.question?.id === 'q1' && Array.isArray(ask1?.question?.options))
check('ask carries position/total', ask1?.position === 1 && ask1?.total === 2)

questions.answer(['A'])
const ask2 = events.at(-1)
check('queue advances to question 2', ask2?.type === 'question/ask' && ask2?.position === 2)

questions.answer([], '自定义补充')
const answer = await askPromise
check('answer settles the harness promise', answer.answers.length === 2 && answer.answers[0]?.id === 'q1')
check('answered labels are echoed', answer.answers[0]?.selected.join('|') === 'A')
check('custom answer is echoed', answer.answers[1]?.custom === '自定义补充')

const summary = events.at(-2)
check('completed batch is summarized', summary?.type === 'question/summary' && summary.title.includes('问卷'))
check('final state dismisses the panel', events.at(-1)?.type === 'question/dismiss')

const abortPromise = questions.ask({ questions: [{ id: 'q3', question: '会被打断' }] })
questions.abort()
let abortError = ''
try {
  await abortPromise
} catch (error) {
  abortError = error?.code ?? error?.message ?? String(error)
}
check('abort rejects the ask', abortError.includes('ASK_ABORTED'))
check('abort dismisses the panel', events.at(-1)?.type === 'question/dismiss')

console.log(`\n${failures === 0 ? 'QUESTION BRIDGE PASS' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
