#!/usr/bin/env node
/** Echo worker for bench-ipc.mjs: JSON lines in → JSON lines out, with the
 * receipt timestamp stamped so the parent can close the latency loop. */
import { createInterface } from 'node:readline'

const rl = createInterface({ input: process.stdin, terminal: false })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (trimmed === '') return
  try {
    const envelope = JSON.parse(trimmed)
    envelope.receivedAt = Date.now()
    process.stdout.write(JSON.stringify(envelope) + '\n')
  } catch {
    // non-protocol line — drop
  }
})
