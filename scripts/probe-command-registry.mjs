/**
 * Command-registry probe — verifies the single-source slash-command registry
 * (parse / menu matching / help text) without booting anything.
 *
 *   node scripts/probe-command-registry.mjs
 */
import { COMMAND_SPECS, helpText, matchCommands, parseSlashCommand } from '../packages/core/lib/commands.js'

let failures = 0
function check(name, cond) {
  console.log(`[${cond ? 'PASS' : 'FAIL'}] ${name}`)
  if (!cond) failures++
}

check('registry contains the first six commands', COMMAND_SPECS.map((s) => s.id).join(',') === 'help,new,resume,compact,model,rewind')

const help = parseSlashCommand('/help')
check('/help parses without args', help.ok && help.spec.id === 'help')

const resume = parseSlashCommand('/resume  session-1 ')
check('/resume parses a session id', resume.ok && resume.spec.id === 'resume' && resume.args === 'session-1')

const model = parseSlashCommand('/model')
check('/model parses with optional arg absent', model.ok && model.spec.id === 'model' && model.args === '')

const modelArg = parseSlashCommand('/model deepseek-v4-flash')
check('/model parses an optional model id', modelArg.ok && modelArg.args === 'deepseek-v4-flash')

const missing = parseSlashCommand('/resume')
check('missing required arg is rejected', !missing.ok && missing.reason === 'missing-args' && missing.spec.id === 'resume')

const extra = parseSlashCommand('/new xyz')
check('extra arg is rejected', !extra.ok && extra.reason === 'extra-args' && extra.spec.id === 'new')

const unknown = parseSlashCommand('/nope')
check('unknown command is rejected with suggestions', !unknown.ok && unknown.reason === 'unknown' && Array.isArray(unknown.suggestions))

check('menu prefix-match narrows commands', matchCommands('/r').length === 2 && matchCommands('/r').some((s) => s.id === 'resume') && matchCommands('/r').some((s) => s.id === 'rewind'))
check('empty slash menu shows everything', matchCommands('/').length === COMMAND_SPECS.length)
check('exact command with args stays in menu', matchCommands('/resume abc').length === 1)

const text = helpText()
check('help text is generated from the registry', text.includes('/help') && text.includes('/resume <sessionId>') && text.includes('/model [modelId]'))

console.log(`\n${failures === 0 ? 'COMMAND REGISTRY PASS' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
