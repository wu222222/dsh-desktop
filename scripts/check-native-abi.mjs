#!/usr/bin/env node
/**
 * M0 gate — can the sqlite persistence binding load under THIS runtime's ABI?
 *
 * Two runtimes matter:
 *   1. plain Node (what `npm run headless` uses) — run this script as-is;
 *   2. Electron's Node ABI (what the utilityProcess worker uses) — the real
 *      answer comes from `npm run desktop`: the host imports the same module
 *      during boot, and a binding failure shows up as a `[error:boot]`
 *      envelope with a clear message.
 *
 * On failure the escape hatch is DSH_CC_DESKTOP_JSONL=1 (jsonl store; note
 * that sessions then are NOT shared with dsh-cc-tui's sqlite store).
 */
const runtime = process.versions.electron
  ? `electron ${process.versions.electron} (node abi ${process.versions.modules})`
  : `node ${process.version} (abi ${process.versions.modules})`
console.log(`runtime: ${runtime}  platform: ${process.platform}/${process.arch}`)

try {
  const mod = await import('@deepseek-ai/dsh-session-persistence-sqlite')
  console.log(`OK — module loaded. exports: ${Object.keys(mod).join(', ') || '(none)'}`)
} catch (error) {
  console.error(`FAIL — ${error instanceof Error ? error.message : String(error)}`)
  console.error('escape hatch: DSH_CC_DESKTOP_JSONL=1 (sessions not shared with the TUI)')
  console.error('fix: npm rebuild -w @dsh-cc/host   (rebuilds native bindings)')
  process.exitCode = 1
}
