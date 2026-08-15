#!/usr/bin/env node
/**
 * M0 IPC transport bench — validates the stdio JSON-lines framing that the
 * headless nail (and any future sidecar transport) uses, WITHOUT requiring
 * the DSH tree or an API key.
 *
 * What it measures, mirroring the M0 checkbox "100 tok/s 流式 + 500ms
 * activity 节拍":
 *   1. burst mode  : N envelopes as fast as possible → sustained eps,
 *                    one-way latency percentiles (enqueue → child receipt)
 *   2. paced mode  : 100 msg/s assistant-chunk-sized envelopes + a 500ms
 *                    activity heartbeat for 10 s → max delivery lag
 *
 * Run: node scripts/bench-ipc.mjs [--count 20000] [--paced-seconds 10]
 */
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const workerPath = join(here, 'bench-echo-worker.mjs')

const argv = process.argv.slice(2)
let count = 20_000
let pacedSeconds = 10
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--count') count = Number(argv[++i])
  if (argv[i] === '--paced-seconds') pacedSeconds = Number(argv[++i])
}

// assistant/chunk-sized envelope (~200 B) — the dominant stream shape.
function makeEnvelope(seq) {
  return {
    v: 1,
    type: 'session/event',
    sessionId: 'bench',
    event: {
      type: 'assistant/chunk',
      seq,
      data: { delta: `token-${seq}-${'x'.repeat(120)}` },
    },
  }
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))
  return sorted[idx]
}

const child = fork(workerPath, [], { stdio: ['pipe', 'pipe', 'inherit', 'ipc'] })

// Round-trip accounting: we timestamp on write; the worker echoes each line
// back with the receipt timestamp embedded, and we close the loop on read.
const latencies = []
let received = 0
let pending = new Map()
let buffer = ''

child.stdout.on('data', (chunk) => {
  buffer += chunk.toString()
  let nl
  while ((nl = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, nl)
    buffer = buffer.slice(nl + 1)
    if (line.trim() === '') continue
    const echo = JSON.parse(line)
    // seq lives at event.seq (envelope shape), not on the root — matching
    // it there is what actually closes the latency loop.
    const echoedSeq = echo?.event?.seq
    const sentAt = pending.get(echoedSeq)
    if (sentAt !== undefined) {
      latencies.push(performance.now() - sentAt)
      pending.delete(echoedSeq)
    }
    received++
  }
})

function sendEnvelope(envelope) {
  pending.set(envelope.event.seq, performance.now())
  child.stdin.write(JSON.stringify(envelope) + '\n')
}

// --- 1. burst ----------------------------------------------------------------
console.log(`burst: ${count} chunk-sized envelopes…`)
const burstStart = performance.now()
for (let seq = 0; seq < count; seq++) sendEnvelope(makeEnvelope(seq))
await new Promise((resolve) => {
  const timer = setInterval(() => {
    if (received >= count) {
      clearInterval(timer)
      resolve()
    }
  }, 50)
  setTimeout(() => {
    clearInterval(timer)
    resolve()
  }, 60_000).unref()
})
const burstMs = performance.now() - burstStart
latencies.sort((a, b) => a - b)
console.log(`  elapsed       ${burstMs.toFixed(0)} ms`)
console.log(`  throughput    ${((count / burstMs) * 1000).toFixed(0)} envelopes/s (round-tripped)`)
console.log(`  rtt p50/p95/max  ${percentile(latencies, 50).toFixed(2)} / ${percentile(latencies, 95).toFixed(2)} / ${percentile(latencies, 99.9).toFixed(2)} ms`)
const undelivered = count - received
if (undelivered > 0) console.log(`  WARN undelivered: ${undelivered}`)

// --- 2. paced (100 tok/s + 500ms activity) ------------------------------------
console.log(`paced: 100 msg/s + 500ms heartbeat for ${pacedSeconds}s…`)
latencies.length = 0
received = 0
pending.clear()
let seq = 1_000_000
const pacedStart = performance.now()
let maxLag = 0
const pacedTimer = setInterval(() => {
  for (let i = 0; i < 10; i++) sendEnvelope(makeEnvelope(seq++))
}, 100)
const heartbeat = setInterval(() => {
  sendEnvelope({ v: 1, type: 'session/event', sessionId: 'bench', event: { type: 'activity/status', seq: seq++, data: { phase: 'live', line: 'bench heartbeat' } } })
}, 500)
await new Promise((resolve) => setTimeout(resolve, pacedSeconds * 1000))
clearInterval(pacedTimer)
clearInterval(heartbeat)
await new Promise((resolve) => setTimeout(resolve, 500))
for (const value of latencies) maxLag = Math.max(maxLag, value)
console.log(`  received      ${received} envelopes`)
console.log(`  max rtt       ${maxLag.toFixed(2)} ms (budget: < 50 ms at this rate)`)
console.log(maxLag < 50 ? '  PASS' : '  REVIEW — transport lag above budget')

child.kill()
