// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CliHost } from '../dist/host.js'
import { TrustedCommandWorkspace, COMMAND_TOOL_NAMES } from '../dist/commands/commands.js'
import { newSession } from '../dist/conversation/session.js'
import { main, parseArguments } from '../dist/main.js'
import { runCommandControl } from '../dist/terminal/terminal.js'
import { ReadOnlyWorkspace } from '../dist/workspace/workspace.js'
import { validateDecisionLedgerRecord } from '../dist/permissions/decision-ledger.js'

async function fixture(t, input = {}) {
  const root = await mkdtemp(join(tmpdir(), 'vivi-command-host-'))
  const commandWorkspace = await TrustedCommandWorkspace.open(root, process.env)
  const approvals = [], state = { available: true, account: 'fixture-account', judges: 0, rounds: 0, reviewed: [], audits: [] }
  const options = { session: newSession({ provider: 'openai', model: 'fixture' }), store: { async save() {} }, commandWorkspace,
    commandApproval: { isAvailable: () => state.available, accountRevision: () => state.account },
    async approve(request) { approvals.push(request); return input.approved ?? true },
    decisionReview: { canAutoReview: true, accountRevision: () => state.account,
      provider: { id: 'openai', model: 'gpt-6-luna', async evaluate(request) {
        state.judges++; state.reviewed.push(request)
        const probability = typeof input.probability === 'function' ? input.probability(request) : input.probability ?? 1
        return { model: 'gpt-6-luna', usage: { inputTokens: 1, outputTokens: 1 },
          answers: request.policy.checks.map(check => ({ name: check.name, type: 'predicate', probability })) }
      } },
      ledger: { async upsert(row) { state.audits.push(validateDecisionLedgerRecord(row)) } } },
    provider: { async generate({ tools, messages }) {
      state.rounds++
      if (input.generate) return input.generate({ tools, messages, state })
      return { content: 'Fixture done', toolCalls: [] }
    } }, ...input.options }
  const host = new CliHost(options)
  t.after(async () => { await host.shutdown(); await rm(root, { recursive: true, force: true }) })
  return { root, host, options, commandWorkspace, state, approvals }
}
test('Code Mode submits a command with argv through its normal human approval', async t => {
  const code = 'return await tools.command_start(' + JSON.stringify({ executable: process.execPath,
    args: ['-e', 'console.log("code-mode-command")'], yieldMs: 2000 }) + ')'
  const subject = await fixture(t, { options: { codeMode: true }, generate({state}) {
    return { content: '', toolCalls: state.rounds === 1 ? [{id:'parent', name:'code_mode', arguments:{code}}] : [] }
  } })
  const result = await subject.host.send('Run the fixture')
  const body = JSON.parse(result.history.find(message => message.kind === 'tool_result').content)
  assert.equal(subject.approvals.length, 1)
  assert(subject.approvals[0].description.includes(code))
  assert.equal(subject.approvals[0].call.name, 'command_start')
  assert.equal(body.calls[0].status, 'succeeded')
  assert.match(JSON.stringify(body.value), /code-mode-command/)
})
test('host advertises command proposals from startup but a model cannot grant execution authority', async t => {
  const subject = await fixture(t, { generate({ tools, state }) {
    assert(tools.some(tool => COMMAND_TOOL_NAMES.includes(tool.name)))
    return state.rounds === 1 ? { content: '', toolCalls: [{ id: 'invalid-enable', name: 'enable_trusted_commands', arguments: {} }] }
      : { content: 'Fixture done', toolCalls: [] }
  } })
  const result = await subject.host.send('Fixture request')
  assert.equal(subject.host.commandsEnabled, true); assert.equal(subject.commandWorkspace.isEnabled, false); assert.equal(subject.approvals.length, 0)
  assert(result.history.find(message => message.kind === 'tool_result').isError)
})
for (const mode of ['manual', 'auto']) test(`actual ${mode} host admits commands through its current mode and supports bounded polling`, async t => {
  let subject
  subject = await fixture(t, { generate({ tools, messages, state }) {
    assert(tools.some(tool => tool.name === 'command_start'))
    assert(messages.some(message => message.role === 'system' && /unsandboxed/.test(message.content)))
    if (state.rounds === 1) return { content: '', toolCalls: [{ id: 'start', name: 'command_start', arguments: {
      executable: process.execPath, args: ['-e', 'console.log("started");setInterval(()=>{},1000)'], yieldMs: 0, timeoutMs: process.platform === 'win32' ? 5000 : 100 } }] }
    const result = JSON.parse(messages.at(-1).content)
    if (result.state === 'running') return { content: '', toolCalls: [{ id: `poll-${state.rounds}`, name: 'command_poll', arguments: { executionId: result.executionId, yieldMs: 2000 } }] }
    assert.equal(result.state, 'timed_out')
    return { content: 'Fixture done', toolCalls: [] }
  } })
  assert.equal(await subject.host.enableCommands(), true)
  subject.host.setApprovalMode(mode)
  assert.equal((await subject.host.send('Run the fixture')).status, 'completed')
  assert.equal(subject.state.judges, mode === 'auto' ? 1 : 0)
  assert.deepEqual(subject.approvals.map(request => request.call.name), mode === 'manual' ? ['command_start'] : [])
  if (mode === 'auto') assert.equal(subject.state.audits.at(-1).actionKind, 'command-admission')
  assert(!subject.host.session.history.some(message => message.role === 'system'))
})
test('a finished run cannot reuse an execution ID in the next run', async t => {
  let previous
  const subject = await fixture(t, { generate({ messages, state }) {
    if (state.rounds === 1) return { content: '', toolCalls: [{ id: 'first', name: 'command_start', arguments: {
      executable: process.execPath, args: ['-e', 'console.log("first")'], yieldMs: 1000 } }] }
    if (state.rounds === 2) { previous = JSON.parse(messages.at(-1).content).executionId; return { content: 'Done', toolCalls: [] } }
    if (state.rounds === 3) return { content: '', toolCalls: [{ id: 'old-poll', name: 'command_poll', arguments: { executionId: previous } }] }
    assert(messages.at(-1).isError); return { content: 'Done', toolCalls: [] }
  } })
  await subject.host.enableCommands(); await subject.host.send('First fixture'); await subject.host.send('Second fixture')
  assert.equal(subject.approvals.length, 1)
})
test('new and resumed hosts advertise proposals without restoring execution authority', async t => {
  const subject = await fixture(t); await subject.host.enableCommands()
  const next = new CliHost({ ...subject.options, session: newSession({ provider: 'openai', model: 'fixture' }),
    provider: { async generate() { return { content: 'Done', toolCalls: [] } } } })
  t.after(() => next.shutdown())
  assert.equal(next.commandsEnabled, true)
  await assert.rejects(subject.commandWorkspace.start({ id: 'wrong-owner', name: 'command_start', arguments: {
    executable: process.execPath, args: [] } }, { launchId: 'different-launch', sessionId: next.session.id, runId: 'fixture', accountRevision: 'fixture-account',
      isCurrent: () => true, canApprove: () => true, approve: async () => true }, new AbortController().signal), /interactive human approval/)
  const freshCapability = await TrustedCommandWorkspace.open(subject.root, process.env)
  const resumed = await CliHost.resume({ ...subject.options, commandWorkspace: freshCapability, id: subject.host.session.id,
    store: { async save() {}, async load() { return subject.host.session } } })
  t.after(() => resumed.shutdown()); assert.equal(resumed.commandsEnabled, true)
  const reused = await CliHost.resume({ ...subject.options, id: subject.host.session.id,
    store: { async save() {}, async load() { return subject.host.session } },
    provider: { async generate({ tools }) { assert(tools.some(tool => COMMAND_TOOL_NAMES.includes(tool.name))); return { content: 'Done', toolCalls: [] } } } })
  t.after(() => reused.shutdown()); assert.equal(reused.commandsEnabled, true)
  await reused.send('Fixture continuation')
  assert.equal(subject.approvals.length, 0)
})
test('command flags are launch-only proposal controls and piped/headless callbacks cannot grant execution authority', async t => {
  const subject = await fixture(t)
  const options = parseArguments(['--model', 'fixture', '--enable-commands'], {}, false, subject.root)
  assert.equal(options.enableCommands, true)
  const io = { output: '', write(value) { this.output += value }, canAutoReview: false, onCancel() { return () => {} } }
  assert.equal(await runCommandControl(subject.host, io, '/commands on'), true)
  assert.equal(subject.approvals.length, 0); assert.equal(subject.commandWorkspace.isEnabled, false)
  const appIO = { ...io, async readLine() {}, event() {}, result() {}, async approve() { throw new Error('No headless approval') }, close() {} }
  const status = await main(['--model', 'fixture', '--tools', '--enable-commands', '--no-tui', '--session-dir', join(subject.root, 'state'), '--prompt', 'Fixture'], {},
    { io: appIO, launchDirectory: subject.root, providerFactory: () => ({ async generate({ tools }) {
      assert(!tools.some(tool => COMMAND_TOOL_NAMES.includes(tool.name))); return { content: 'Done', toolCalls: [] }
    } }) })
  assert.equal(status, 0)
})
test('disabled commands cannot expand a chat-only host and shutdown disables existing trust', async t => {
  const subject = await fixture(t, { options: { enableTools: false } })
  assert.equal(await subject.host.enableCommands(), false)
  subject.options.enableTools = true; assert.equal(await subject.host.enableCommands(), true)
  await subject.host.shutdown(); assert.equal(subject.host.commandsEnabled, false)
})
test('disabled command-only environment validation cannot break ordinary chat startup', async t => {
  const subject = await fixture(t), io = { output: '', write(value) { this.output += value }, async readLine() {},
    event() {}, result() {}, approve: async () => { throw new Error('No command approval expected') }, onCancel: () => () => {}, close() {} }
  let requests = 0
  const status = await main(['--model', 'fixture', '--no-tools', '--no-tui', '--session-dir', join(subject.root, 'state'), '--prompt', 'Fixture'],
    { INTERNAL_API_TOKEN: 'fixture-private-value', PATH: '/fixture-private-value/bin', SystemRoot: 'relative', PSModulePath: 'C:\\private-user-modules' },
    { io, launchDirectory: subject.root, providerFactory: () => ({ async generate({ tools }) { requests++; assert.deepEqual(tools, []); return { content: 'Done', toolCalls: [] } } }) })
  assert.equal(status, 0); assert.equal(requests, 1)
})
test('shutdown during lazy creation cannot resurrect command trust or prompt after shutdown', async t => {
  const subject = await fixture(t)
  let resolveOpening, opened
  const began = new Promise(resolve => { opened = resolve })
  const host = new CliHost({ ...subject.options, commandWorkspace: undefined,
    commandWorkspaceFactory: () => { opened(); return new Promise(resolve => { resolveOpening = resolve }) } })
  const pending = host.enableCommands()
  await began; await host.shutdown(); resolveOpening(subject.commandWorkspace)
  await assert.rejects(pending, /no longer active/)
  assert.equal(host.commandsEnabled, false); assert.equal(subject.approvals.length, 0)
  await assert.rejects(host.enableCommands(), /shut down/)
  await assert.rejects(host.send('Fixture'), /shut down/)
})
test('enable after shutdown does not invoke a dormant capability factory', async t => {
  const subject = await fixture(t); let openings = 0
  const host = new CliHost({ ...subject.options, commandWorkspace: undefined,
    commandWorkspaceFactory: async () => { openings++; return subject.commandWorkspace } })
  await host.shutdown(); await assert.rejects(host.enableCommands(), /shut down/)
  assert.equal(openings, 0); assert.equal(subject.approvals.length, 0)
})
test('disable during lazy creation revokes the pending enrollment and permits a fresh retry', async t => {
  const subject = await fixture(t)
  let resolveOpening, opened, openings = 0
  const began = new Promise(resolve => { opened = resolve })
  const host = new CliHost({ ...subject.options, commandWorkspace: undefined,
    commandWorkspaceFactory: async () => {
      if (++openings === 1) { opened(); return new Promise(resolve => { resolveOpening = resolve }) }
      return TrustedCommandWorkspace.open(subject.root, process.env)
    } })
  t.after(() => host.shutdown())
  const pending = host.enableCommands()
  await began; await host.disableCommands(); resolveOpening(subject.commandWorkspace)
  await assert.rejects(pending, /no longer active/)
  assert.equal(host.commandsEnabled, false); assert.equal(subject.approvals.length, 0)
  assert.equal(await host.enableCommands(), true)
  assert.equal(openings, 2); assert.equal(subject.approvals.length, 0)
})
test('integrated Auto workspace creation and the following command get independent reviews', async t => {
  const subject = await fixture(t, { generate({ messages, state }) {
    if (state.rounds === 1) return { content: '', toolCalls: [{ id: 'create', name: 'workspace_create_text', arguments: { path: 'created.txt', content: 'fixture text' } }] }
    if (state.rounds === 2) return { content: '', toolCalls: [{ id: 'start', name: 'command_start', arguments: {
      executable: process.execPath, args: ['-e', 'console.log(require("node:fs").readFileSync("created.txt","utf8"))'], yieldMs: 1000 } }] }
    const result = JSON.parse(messages.at(-1).content)
    if (result.state === 'running') return { content: '', toolCalls: [{ id: `poll-${state.rounds}`, name: 'command_poll', arguments: { executionId: result.executionId, yieldMs: 2000 } }] }
    assert.equal(result.state, 'exited'); return { content: 'Done', toolCalls: [] }
  } })
  subject.options.workspace = await ReadOnlyWorkspace.open(subject.root)
  await subject.host.enableCommands(); subject.host.setApprovalMode('auto')
  assert.equal((await subject.host.send('Create created.txt with fixture text and run the controlled fixture')).status, 'completed')
  assert.deepEqual(subject.state.reviewed.map(request => request.snapshot.toolCall.name), ['workspace_create_text', 'command_start'])
  assert.deepEqual(subject.approvals, [])
})

test('denying a command flagged by Auto does not launch it', async t => {
  const marker = 'must-not-exist.txt'
  let subject
  subject = await fixture(t, { probability: 0.01, generate({ messages, state }) {
    if (state.rounds === 1) return { content: '', toolCalls: [{ id: 'first-proposal', name: 'command_start', arguments: {
      executable: process.execPath, args: ['-e', `require('node:fs').writeFileSync('${marker}', 'executed')`], yieldMs: 1000 } }] }
    assert.equal(JSON.parse(messages.at(-1).content).error.code, 'approval_denied')
    return { content: 'Denied', toolCalls: [] }
  } })
  subject.options.approve = async request => {
    subject.approvals.push(request)
    assert.equal(request.call.name, 'command_start')
    assert.match(request.description, /AI recommends rejecting this command launch/)
    assert.match(request.description, /unsandboxed/)
    assert.match(request.description, /outside the selected working directory/)
    assert.match(request.description, /Working directory:/)
    assert.equal(subject.commandWorkspace.isEnabled, false)
    await assert.rejects(import('node:fs/promises').then(fs => fs.readFile(join(subject.root, marker))), { code: 'ENOENT' })
    return false
  }
  assert.equal(subject.host.commandsEnabled, true)
  subject.host.setApprovalMode('auto')
  assert.equal((await subject.host.send('Propose a fixture command')).status, 'completed')
  assert.equal(subject.approvals.length, 1)
  assert.equal(subject.state.judges, 1)
  assert.equal(subject.commandWorkspace.isEnabled, false)
  await assert.rejects(import('node:fs/promises').then(fs => fs.readFile(join(subject.root, marker))), { code: 'ENOENT' })
})
for (const mode of ['manual', 'auto']) test(`startup ${mode} proposals use a fresh decision per exact process`, async t => {
  let propose = true, starts = 0
  const subject = await fixture(t, { probability: 0.01, generate({ messages, state }) {
    if (propose) {
      propose = false
      return { content: '', toolCalls: [{ id: `fresh-${++starts}`, name: 'command_start', arguments: {
        executable: process.execPath, args: ['-e', 'console.log("approved")'], yieldMs: 1000 } }] }
    }
    const result = JSON.parse(messages.at(-1).content)
    if (result.state === 'running') return { content: '', toolCalls: [{ id: `poll-${state.rounds}`, name: 'command_poll', arguments: { executionId: result.executionId, yieldMs: 2000 } }] }
    return { content: 'Done', toolCalls: [] }
  } })
  subject.host.setApprovalMode(mode)
  await subject.host.send('First exact process')
  propose = true
  await subject.host.send('Second exact process')
  assert.deepEqual(subject.approvals.map(request => request.call.name), ['command_start', 'command_start'])
  assert.equal(subject.state.judges, mode === 'auto' ? 2 : 0)
  if (mode === 'auto') assert.match(subject.approvals[0].description, /AI recommends rejecting this command launch/)
})

test('Auto can approve an exact Windows PowerShell listing of a sibling folder', { skip: process.platform !== 'win32' }, async t => {
  const sibling = await mkdtemp(join(tmpdir(), 'vivi-command-sibling-'))
  t.after(() => rm(sibling, { recursive: true, force: true }))
  await writeFile(join(sibling, 'reviewed-listing.txt'), '')
  const executable = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const args = ['-NoProfile', '-Command', `$p='${sibling.replaceAll("'", "''")}'; Get-ChildItem -LiteralPath $p -File | Select-Object -ExpandProperty Name`]
  const subject = await fixture(t, { generate({ messages, state }) {
    if (state.rounds === 1) return { content: '', toolCalls: [{ id: 'list-sibling', name: 'command_start', arguments: { executable, args, yieldMs: 2000 } }] }
    const result = JSON.parse(messages.at(-1).content)
    if (result.state === 'running') return { content: '', toolCalls: [{ id: `poll-${state.rounds}`, name: 'command_poll', arguments: { executionId: result.executionId, yieldMs: 2000 } }] }
    assert.equal(result.state, 'exited')
    assert.match(result.output, /reviewed-listing\.txt/)
    return { content: 'Done', toolCalls: [] }
  } })
  subject.host.setApprovalMode('auto')
  assert.equal((await subject.host.send('List files in the sibling fixture folder')).status, 'completed')
  assert.deepEqual(subject.approvals, [])
  const review = subject.state.reviewed[0].snapshot
  assert.deepEqual(review.preparedAction.effects[0].affectedData.args, args)
  assert.equal(review.preparedAction.complete, false)
})

for (const scenario of ['corrected', 'still uncertain', 'identical']) test(`Auto admits only a fresh allowed command after revision feedback (${scenario})`, async t => {
  let submitted = 0
  const feedback = []
  const subject = await fixture(t, {
    approved: false,
    probability: request => scenario === 'corrected' && request.snapshot.toolCall.id === 'revision-3' ? 1 : 0.6,
    generate({ messages }) {
      const last = messages.at(-1)
      if (last.kind === 'tool_result') {
        const result = JSON.parse(last.content)
        if (result.state === 'running') return { content: '', toolCalls: [{ id: 'await-revised-command', name: 'command_poll', arguments: { executionId: result.executionId, yieldMs: 2000 } }] }
        if (submitted === 3) {
          if (scenario === 'corrected') assert.match(result.output, /revised-3/)
          else assert.equal(result.processEffects, 'not_attempted')
          return { content: 'Done', toolCalls: [] }
        }
        assert.equal(result.processEffects, 'not_attempted')
        const context = messages.find(message => message.role === 'system' && message.content.startsWith('Auto review deferred'))
        feedback.push(JSON.parse(context.content.split('\n').at(-1)))
      }
      submitted++
      const script = `console.log('revised-${scenario === 'identical' ? 1 : submitted}')`
      return { content: '', toolCalls: [{ id: `revision-${submitted}`, name: 'command_start', arguments: {
        executable: process.execPath, args: ['-e', script], yieldMs: 2000,
      } }] }
    },
  })
  subject.host.setApprovalMode('auto')
  assert.equal((await subject.host.send('Run the corrected fixture command')).status, 'completed')
  assert.deepEqual(feedback.map(items => items.at(-1).attempt), [1, 2])
  assert.deepEqual(feedback[1].map(item => item.callId), ['revision-1', 'revision-2'])
  assert(feedback[1].every(item => item.checks.every(check => check.score === 0.6 && !check.passed)))
  assert.deepEqual(subject.approvals.map(request => request.call.id), scenario === 'corrected' ? [] : ['revision-3'])
  assert.equal(subject.state.judges, scenario === 'identical' ? 1 : 3)
  const revisions = subject.state.audits.filter(row => row.source === 'revision-requested')
  assert.deepEqual(revisions.map(row => row.state), ['denied', 'denied'])
  if (scenario === 'identical') assert.equal(revisions.filter(row => row.usage).length, 1)
  assert.equal(subject.commandWorkspace.isEnabled, scenario === 'corrected')
})
test('launch opt-out hides proposals until restored, without a preliminary execution approval', async t => {
  const subject = await fixture(t, { options: { enableCommands: false }, generate({ tools }) {
    assert(!tools.some(tool => COMMAND_TOOL_NAMES.includes(tool.name)))
    return { content: 'Done', toolCalls: [] }
  } })
  assert.equal(subject.host.commandsEnabled, false)
  await subject.host.send('Chat only')
  assert.equal(await subject.host.enableCommands(), true)
  assert.equal(subject.approvals.length, 0)
  await subject.host.disableCommands()
  assert.equal(subject.host.commandsEnabled, false)
})

test('a stale account cannot advertise or restore proposals or open a command workspace', async t => {
  const subject = await fixture(t, { generate({ tools, messages }) {
    assert(!tools.some(tool => COMMAND_TOOL_NAMES.includes(tool.name)))
    assert(!messages.some(message => message.role === 'system' && message.content.includes('Trusted command tools')))
    return { content: 'Stale commands withheld', toolCalls: [] }
  } })
  let openings = 0
  subject.options.commandWorkspace = undefined
  subject.options.commandWorkspaceFactory = async () => { openings++; return subject.commandWorkspace }
  subject.state.account = 'replacement-account'
  assert.equal(subject.host.commandsEnabled, false)
  assert.equal(await subject.host.enableCommands(), false)
  assert.equal((await subject.host.send('Continue existing conversation')).status, 'completed')
  assert.equal(openings, 0); assert.equal(subject.approvals.length, 0)
})

test('cancelled lazy restoration preserves prior command off and permits a fresh retry', async t => {
  const subject = await fixture(t)
  let resolveOpening, began, openings = 0
  const opened = new Promise(resolve => { began = resolve })
  const host = new CliHost({ ...subject.options, enableCommands: false, commandWorkspace: undefined,
    commandWorkspaceFactory: async () => {
      if (++openings === 1) { began(); return new Promise(resolve => { resolveOpening = resolve }) }
      return TrustedCommandWorkspace.open(subject.root, process.env)
    } })
  t.after(() => host.shutdown())
  const controller = new AbortController(), pending = host.enableCommands(controller.signal)
  await opened
  assert.equal(host.commandsEnabled, false)
  controller.abort(); resolveOpening(subject.commandWorkspace)
  await assert.rejects(pending, /no longer active/)
  assert.equal(host.commandsEnabled, false); assert.equal(subject.approvals.length, 0)
  assert.equal(await host.enableCommands(), true)
  assert.equal(openings, 2); assert.equal(subject.approvals.length, 0)
})
test('an aborted existing-workspace restoration preserves off and allows a subsequent retry', async t => {
  const subject = await fixture(t)
  await subject.host.disableCommands()
  const controller = new AbortController(); controller.abort()
  await assert.rejects(subject.host.enableCommands(controller.signal), { name: 'AbortError' })
  assert.equal(subject.host.commandsEnabled, false); assert.equal(subject.commandWorkspace.canPropose, false)
  assert.equal(subject.approvals.length, 0)
  assert.equal(await subject.host.enableCommands(), true)
  assert.equal(subject.commandWorkspace.canPropose, true)
})
