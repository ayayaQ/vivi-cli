// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { access, mkdtemp, mkdir, rename, rm, writeFile, chmod } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { TrustedCommandWorkspace, captureCommandEnvironment, commandEnvironment, cliCommandResultOutcome,
  createCommandExtension, COMMAND_LIMITS, COMMAND_DISCLOSURE } from '../dist/commands/commands.js'
import { createToolRegistry } from '@ayayaq/vivi/extensions'
import { routePreparedAction } from '@ayayaq/vivi/decisions'
import { createBuiltinToolset } from '../dist/tools/tools.js'

async function fixture(t, { secrets = [], available = true, approved = true, approval, launch } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'vivi-command-fixture-'))
  const workspace = await TrustedCommandWorkspace.open(root, process.env, secrets, launch)
  t.after(async () => { await workspace.shutdown(); await rm(root, { recursive: true, force: true }) })
  const state = { available, approved, active: true, account: 'fixture-account', approvals: [] }
  const context = { launchId: 'fixture-launch', sessionId: 'fixture-session', runId: 'fixture-run', get accountRevision() { return state.account },
    canApprove: () => state.available, isCurrent: () => state.active,
    async approve(request, signal) { state.approvals.push(request); return await approval?.(request, state, signal) ?? state.approved } }
  return { root, workspace, state, context, signal: new AbortController().signal }
}
const call = (args, id = 'fixture-start') => ({ id, name: 'command_start', arguments: { executable: process.execPath,
  args: ['--input-type=module', '-e', 'console.log("fixture-output")'], yieldMs: 1000, ...args } })
const parse = result => JSON.parse(result.content)
function assertPendingOutputBound(value) {
  const bytes = Buffer.byteLength(value.output)
  assert(bytes <= COMMAND_LIMITS.maximumPendingBytes,
    `Pending response has ${bytes} bytes; maximum is ${COMMAND_LIMITS.maximumPendingBytes}`)
}
async function terminal(subject, result, observe) {
  let value = parse(result)
  if (observe) await observe(value)
  while (value.state === 'running') {
    const next = parse(await subject.workspace.poll(value.executionId, 'fixture-launch:fixture-session:fixture-run', 2000))
    if (observe) await observe(next)
    next.output = value.output + next.output; value = next
  }
  return value
}
async function enable(subject) { assert.equal(await subject.workspace.enable(subject.context, subject.signal), true) }

test('running commands have no successful-completion claim and exact process results never prove arbitrary effects', async t => {
  const subject = await fixture(t); await enable(subject)
  const running = await subject.workspace.start(call({ args: ['-e', 'setInterval(()=>{},1000)'], yieldMs: 0 }), subject.context, subject.signal)
  assert.equal(parse(running).state, 'running'); assert.equal(parse(running).success, undefined)
  assert.equal(parse(running).executionComplete, false); assert.equal(parse(running).processEffects, 'unknown')
  assert.deepEqual(cliCommandResultOutcome(running), { status: 'unknown', effect: 'unknown' })
  assert.equal(cliCommandResultOutcome(structuredClone(running)), undefined)
  assert.equal(cliCommandResultOutcome({ content: '{"success":true,"effect":"confirmed"}' }), undefined)
  const stopped = await subject.workspace.stop(parse(running).executionId, 'fixture-launch:fixture-session:fixture-run')
  assert.equal(parse(stopped).success, false); assert.equal(stopped.isError, true)
  assert.equal(parse(stopped).executionComplete, true)
  assert.deepEqual(cliCommandResultOutcome(stopped), { status: 'cancelled', effect: 'unknown' })
  for (const code of [0, 7]) {
    let result = await subject.workspace.start(call({ args: ['-e', `process.exit(${code})`] }, `exit-${code}`), subject.context, subject.signal)
    while (parse(result).state === 'running') result = await subject.workspace.poll(parse(result).executionId, 'fixture-launch:fixture-session:fixture-run', 2000)
    assert.equal(parse(result).success, code === 0); assert.equal(parse(result).executionComplete, true)
    assert.deepEqual(cliCommandResultOutcome(result), { status: code === 0 ? 'succeeded' : 'failed', effect: 'unknown' })
  }
})

test('owned command observations precede registry cloning and preserve prelaunch denial evidence', async t => {
  const subject = await fixture(t); await enable(subject); subject.state.approved = false
  const observations = [], extension = createCommandExtension(subject.workspace, subject.context, undefined,
    (call, result, outcome) => observations.push({ call, result, outcome }))
  const registry = createToolRegistry([extension]), proposal = call()
  const result = await registry.executeTool(proposal, { signal: subject.signal })
  assert.equal(observations.length, 1); assert.deepEqual(observations[0].call, proposal)
  assert.deepEqual(observations[0].outcome, { status: 'denied', effect: 'not_attempted' })
  assert.equal(parse(observations[0].result).processEffects, 'not_attempted')
  assert.equal(cliCommandResultOutcome(result), undefined, 'The registry clone cannot manufacture private evidence')
  assert.deepEqual(cliCommandResultOutcome(observations[0].result), observations[0].outcome)
})

test('extension observes local prelaunch failures without treating their diagnostic JSON as evidence', async t => {
  const subject = await fixture(t); await enable(subject)
  const observations = [], extension = createCommandExtension(subject.workspace, subject.context, undefined,
    (call, result, outcome) => observations.push({ call, result, outcome }))
  const registry = createToolRegistry([extension])
  const result = await registry.executeTool(call({ executable: '/nonexistent-owned-command-fixture' }), { signal: subject.signal })
  assert.equal(result.isError, true); assert.equal(parse(result).error.code, 'command_not_started')
  assert.match(parse(result).error.message, /Executable was not found in the captured command PATH/)
  assert.equal(observations.length, 1); assert.deepEqual(observations[0].outcome, { status: 'failed', effect: 'not_attempted' })
})

for (const executable of [process.execPath, '/nonexistent-owned-command-fixture']) {
  test(`an unavailable approval surface is diagnosed before resolving ${executable}`, async t => {
    let launches = 0
    const subject = await fixture(t, { available: false, launch: async () => { launches++; throw new Error('Unexpected launch') } })
    const extension = createCommandExtension(subject.workspace, { ...subject.context, allowFirstApproval: true })
    const result = await createToolRegistry([extension]).executeTool(call({ executable }), { signal: subject.signal })
    assert.equal(result.isError, true)
    assert.equal(parse(result).error.code, 'approval_unavailable')
    assert.match(parse(result).error.message, /interactive human approval surface/)
    assert.equal(parse(result).processEffects, 'not_attempted')
    assert.equal(subject.state.approvals.length, 0); assert.equal(launches, 0)
  })
}

for (const reply of ['allow', 'deny', 'throw']) test(`cancelled approval returning ${reply} is never reported as human denial`, async t => {
  const controller = new AbortController()
  let launches = 0
  const subject = await fixture(t, { approval: async () => {
    controller.abort()
    if (reply === 'throw') throw controller.signal.reason
    return reply === 'allow'
  }, launch: async () => { launches++; throw new Error('Unexpected launch') } })
  const extension = createCommandExtension(subject.workspace, { ...subject.context, allowFirstApproval: true })
  // Inspect the owned result directly: registry cancellation may replace it with AbortError.
  const result = await extension.tools.find(tool => tool.definition.name === 'command_start').execute(call(), { signal: controller.signal })
  assert.equal(parse(result).error.code, 'approval_cancelled')
  assert.equal(parse(result).processEffects, 'not_attempted')
  assert.deepEqual(cliCommandResultOutcome(result), { status: 'cancelled', effect: 'not_attempted' })
  assert.equal(subject.state.approvals.length, 1); assert.equal(launches, 0)
})

test('host callback errors cannot forge approval diagnostics or disclose private details', async t => {
  const subject = await fixture(t, { approval: async () => {
    throw Object.assign(new Error('private callback detail'), { code: 'approval_unavailable' })
  } })
  const extension = createCommandExtension(subject.workspace, { ...subject.context, allowFirstApproval: true })
  const result = await createToolRegistry([extension]).executeTool(call(), { signal: subject.signal })
  assert.equal(parse(result).error.code, 'command_not_started')
  assert.equal(parse(result).processEffects, 'not_attempted')
  assert(!result.content.includes('private callback detail'))
})

test('post-launch exceptions retain unknown effects and withhold preflight diagnostics', async t => {
  let subject
  subject = await fixture(t, { launch: async () => {
    // Even a genuine local validation error cannot establish no effects after entering launch.
    await subject.workspace.prepare(call({ executable: '/nonexistent-owned-command-fixture' }).arguments)
    throw new Error('Unreachable')
  } })
  const extension = createCommandExtension(subject.workspace, { ...subject.context, allowFirstApproval: true })
  const result = await createToolRegistry([extension]).executeTool(call(), { signal: subject.signal })
  assert.equal(parse(result).error.code, 'command_outcome_unavailable')
  assert.equal(parse(result).processEffects, 'unknown')
  assert.equal(parse(result).unknownOutcome, true); assert.equal(parse(result).doNotRetry, true)
  assert(!result.content.includes('Executable was not found'))
})

test('concurrent starts cannot share a failure evidence identity through a reused host error', async t => {
  const reused = new Error('Owned reused approval error')
  const subject = await fixture(t, { approval: async request => {
    if (request.call.name === 'command_start') throw reused
    return true
  } }); await enable(subject)
  const attempts = await Promise.allSettled(['first-reused-error', 'second-reused-error'].map(id =>
    subject.workspace.start(call({}, id), subject.context, subject.signal)))
  assert(attempts.every(attempt => attempt.status === 'rejected'))
  for (const attempt of attempts) {
    assert.notEqual(attempt.reason, reused); assert.equal(attempt.reason.cause, reused)
    assert.equal(attempt.reason.name, reused.name); assert.equal(attempt.reason.message, reused.message)
  }
  assert.notEqual(attempts[0].reason, attempts[1].reason, 'Each attempt owns a unique private failure-evidence key')
})

test('late run cancellation while polling retains a known stopped-process observation before the registry rejects', async t => {
  const subject = await fixture(t); await enable(subject)
  const controller = new AbortController(), observations = [], ready = join(subject.root, 'command-is-running')
  const initial = await subject.workspace.start(call({ args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(ready)},'ready');setInterval(()=>{},1000)`], yieldMs: 0 }),
    subject.context, controller.signal, controller.signal)
  const extension = createCommandExtension(subject.workspace, subject.context, controller.signal,
    (call, result, outcome) => observations.push({ call, result, outcome }))
  const registry = createToolRegistry([extension])
  const deadline = performance.now() + 10_000
  for (;;) {
    try { await access(ready); break } catch { assert(performance.now() < deadline, 'Owned fixture process did not start') }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const pending = registry.executeTool({ id: 'poll-before-abort', name: 'command_poll', arguments: {
    executionId: parse(initial).executionId, yieldMs: 2000 } }, { signal: controller.signal })
  const rejected = assert.rejects(pending, { name: 'AbortError' })
  await new Promise(resolve => setImmediate(resolve)); controller.abort(); await rejected
  assert.equal(observations.length, 1); assert.equal(parse(observations[0].result).state, 'cancelled')
  assert.equal(parse(observations[0].result).executionComplete, true)
  assert.deepEqual(observations[0].outcome, { status: 'cancelled', effect: 'unknown' })
})

test('command environment is a fixed allowlist and never forwards provider keys, HOME or blanket host values', () => {
  const env = commandEnvironment({ PATH: '/fixture/bin', LANG: 'C.UTF-8', HOME: '/private/home', USERPROFILE: 'C:\\private',
    OPENAI_API_KEY: 'fixture-provider-key', OPENROUTER_API_KEY: 'another-key', VIVI_SAVED_KEY: 'key', NODE_OPTIONS: '--inspect',
    AWS_ACCESS_KEY_ID: 'cloud-key', arbitrary: 'private' }, [], 'linux')
  assert.deepEqual({ ...env }, { PATH: '/fixture/bin', LANG: 'C.UTF-8' }); assert(Object.isFrozen(env))
  assert.throws(() => commandEnvironment({ PATH: '/fixture/key-value' }, ['key-value']), /known credential/)
  assert.match(COMMAND_DISCLOSURE, /unsandboxed/); assert.match(COMMAND_DISCLOSURE, /credential files/)
})
test('command launch snapshot is frozen and never reads excluded host values', () => {
  const host = { SystemRoot: 'C:\\Windows', PATH: 'C:\\fixed-bin' }
  for (const name of ['PSModulePath', 'OPENAI_API_KEY', 'USERPROFILE', 'NODE_OPTIONS']) {
    Object.defineProperty(host, name, { enumerable: true, get() { throw new Error('Excluded value must not be read') } })
  }
  const captured = captureCommandEnvironment(host)
  assert(Object.isFrozen(captured))
  host.SystemRoot = 'C:\\changed-live-host'
  const environment = commandEnvironment(captured, [], 'win32')
  assert.deepEqual({ ...environment }, { SystemRoot: 'C:\\Windows', PATH: 'C:\\fixed-bin' })
  assert(Object.isFrozen(environment))
  assert.throws(() => { environment.PATH = 'changed' }, TypeError)
  assert.deepEqual({ ...commandEnvironment({ sYsTeMrOoT: 'D:\\Windows', PSModulePath: 'C:\\user-modules' }, [], 'win32') }, { SystemRoot: 'D:\\Windows' })
  for (const root of [undefined, '', 'Windows', '\\Windows', 'C:Windows', '\\\\server\\share', '\\\\?\\C:\\Windows', 'C:\\Windows;C:\\user']) assert.throws(() => commandEnvironment(root === undefined ? {} : { SystemRoot: root }, [], 'win32'), /captured local absolute SystemRoot/)
  assert.throws(() => commandEnvironment({ SystemRoot: 'C:\\bad\0root' }, [], 'win32'), /invalid value/)
  assert.throws(() => commandEnvironment({ SystemRoot: 'C:\\' + 'x'.repeat(32 * 1024) }, [], 'win32'), /invalid value/)
  assert.throws(() => commandEnvironment({ SystemRoot: 'C:\\Windows' }, ['Windows'], 'win32'), /known credential/)
  assert.deepEqual({ ...commandEnvironment({ PSModulePath: 'C:\\user' }, [], 'linux') }, {})
})
test('commands are off by default, and unavailable approval surfaces cannot enable them', async t => {
  const subject = await fixture(t, { available: false })
  assert.equal(subject.workspace.isEnabled, false)
  assert.equal(await subject.workspace.enable(subject.context, subject.signal), false)
  assert.equal(subject.state.approvals.length, 0)
  await assert.rejects(subject.workspace.start(call(), subject.context, subject.signal), /interactive human approval/)
})
test('trust enrollment is bound to session/account and cannot be reused by another session', async t => {
  const subject = await fixture(t); await enable(subject)
  await assert.rejects(subject.workspace.start(call(), { ...subject.context, sessionId: 'another-session' }, subject.signal), /interactive human approval/)
  subject.state.account = 'different-account'
  await assert.rejects(subject.workspace.start(call(), subject.context, subject.signal), /interactive human approval/)
  assert.equal(subject.state.approvals.length, 1)
})
test('disabling commands during pending enrollment cannot resurrect permission', async t => {
  let subject
  subject = await fixture(t, { approval: async () => { await subject.workspace.disable(); return true } })
  await assert.rejects(subject.workspace.enable(subject.context, subject.signal), /enrollment changed/)
  assert.equal(subject.workspace.isEnabled, false)
})
test('manual command prompts show exact executable, argv, cwd and lifetime in a compact format', async t => {
  const subject = await fixture(t); await enable(subject)
  const prepared = await subject.workspace.prepare(call().arguments)
  const metadata = prepared.preparedAction
  assert.deepEqual(metadata.effects.map(effect => effect.review), ['model-review']); assert.equal(metadata.complete, false)
  assert.equal(routePreparedAction({ sessionId: 'fixture', runId: 'fixture', toolCall: call(),
    userRequest: { id: 'fixture', text: 'fixture', approvedScope: {} }, policyRevision: 'fixture',
    resourceRevisions: { [metadata.effects[0].resourceId]: 'fixture' }, inputData: {}, preparedAction: metadata }).route, 'manual')
  for (const id of ['one', 'two']) {
    const result = await terminal(subject, await subject.workspace.start(call({}, id), subject.context, subject.signal))
    assert.equal(result.state, 'exited'); assert.equal(result.exitCode, 0); assert.match(result.output, /fixture-output/)
    assert.equal(parse(await subject.workspace.poll(result.executionId, 'fixture-launch:fixture-session:fixture-run')).output, '')
  }
  assert.equal(subject.state.approvals.length, 3)
  const approval = subject.state.approvals[1]
  for (const label of ['Executable:', 'Arguments:', 'Working directory:', 'hard timeout', 'Runs unsandboxed']) assert(approval.description.includes(label))
  assert(!approval.description.includes('Environment names:'))
  assert(!approval.description.includes(COMMAND_DISCLOSURE))
  assert(approval.description.includes(JSON.stringify(subject.workspace.directory))); assert(approval.description.includes('fixture-output'))
})
test('captured target environment binds preparation and cannot drift with the live host', async t => {
  const subject = await fixture(t)
  const source = { ...captureCommandEnvironment(process.env), LANG: 'fixed-fixture' }
  const workspace = await TrustedCommandWorkspace.open(subject.root, source)
  t.after(() => workspace.shutdown())
  const before = await workspace.prepare(call().arguments)
  source.LANG = 'changed-live-host'
  source.PSModulePath = 'private-user-modules'
  const after = await workspace.prepare(call().arguments)
  assert.equal(before.digest, after.digest)
  assert(!after.environmentNames.includes('PSModulePath'))
  assert.equal(await workspace.enable(subject.context, subject.signal), true)
  const result = await terminal({ ...subject, workspace }, await workspace.start(call({ args: ['-e', 'console.log(process.env.LANG)'] }), subject.context, subject.signal))
  assert.equal(result.state, 'exited')
  assert.equal(result.exitCode, 0)
  assert.equal(result.output.trim(), 'fixed-fixture')
})
test('denial cannot launch, duplicate proposals cannot launch, and IDs are scoped to the current run', async t => {
  const subject = await fixture(t); await enable(subject); subject.state.approved = false
  assert.equal(parse(await subject.workspace.start(call(), subject.context, subject.signal)).error.code, 'approval_denied')
  await assert.rejects(subject.workspace.start(call(), subject.context, subject.signal), /already been used/)
  subject.state.approved = true
  const result = parse(await subject.workspace.start(call({}, 'new-command'), subject.context, subject.signal))
  await assert.rejects(subject.workspace.poll(result.executionId, 'fixture-launch:fixture-session:another-run'), /unavailable/)
  await subject.workspace.endRun()
  await assert.rejects(subject.workspace.poll(result.executionId, 'fixture-launch:fixture-session:fixture-run'), /unavailable/)
  assert.equal(subject.workspace.isEnabled, true)
})
for (const change of ['call', 'approval', 'account', 'surface', 'run', 'new-secret', 'cwd']) {
  test(`a changed ${change} during human command approval cannot start a process`, async t => {
    let subject, proposal
    subject = await fixture(t, { secrets: [], approval: async (request, state) => {
      if (request.call.name !== 'command_start') return true
      if (change === 'call') proposal.arguments.args.push('changed')
      if (change === 'approval') request.description += 'changed'
      if (change === 'account') state.account = 'changed'
      if (change === 'surface') state.available = false
      if (change === 'run') state.active = false
      if (change === 'new-secret') subject.secrets.push('fixture-output')
      if (change === 'cwd') { await rename(join(subject.root, 'cwd'), join(subject.root, 'old-cwd')); await mkdir(join(subject.root, 'cwd')) }
      return true
    } })
    subject.secrets = []
    if (change === 'new-secret') {
      await subject.workspace.shutdown()
      subject.workspace = await TrustedCommandWorkspace.open(subject.root, process.env, subject.secrets)
      t.after(() => subject.workspace.shutdown())
    }
    await mkdir(join(subject.root, 'cwd')); await enable(subject)
    proposal = call({ cwd: 'cwd' })
    await assert.rejects(subject.workspace.start(proposal, subject.context, subject.signal), /changed|credential/)
  })
}
test('hard timeout is separate from the yield interval and stops a running process', async t => {
  const subject = await fixture(t); await enable(subject)
  const initial = parse(await subject.workspace.start(call({ args: ['-e', 'setInterval(()=>{},1000)'], yieldMs: 0, timeoutMs: process.platform === 'win32' ? 5000 : 50 }), subject.context, subject.signal))
  assert.equal(initial.state, 'running')
  const final = await terminal(subject, { content: JSON.stringify(initial) })
  assert.equal(final.state, 'timed_out'); assert.equal(final.success, false); assert.equal(final.executionComplete, true)
})
test('stop requires no new approval and shutdown revokes execution IDs', async t => {
  const subject = await fixture(t); await enable(subject)
  const initial = parse(await subject.workspace.start(call({ args: ['-e', 'setInterval(()=>{},1000)'], yieldMs: 0 }), subject.context, subject.signal))
  assert.equal(parse(await subject.workspace.stop(initial.executionId, 'fixture-launch:fixture-session:fixture-run')).state, 'cancelled')
  assert.equal(subject.state.approvals.length, 2)
  await subject.workspace.shutdown()
  await assert.rejects(subject.workspace.poll(initial.executionId, 'fixture-launch:fixture-session:fixture-run'), /unavailable/)
})
test('cancellation waits for process cleanup before publishing a terminal state', async t => {
  const subject = await fixture(t); await enable(subject)
  const controller = new AbortController()
  const initial = parse(await subject.workspace.start(call({ args: ['-e', 'setInterval(()=>{},1000)'], yieldMs: 0 }), subject.context, controller.signal))
  controller.abort()
  const result = await terminal(subject, { content: JSON.stringify(initial) })
  assert.equal(result.state, 'cancelled'); assert(Object.hasOwn(result, 'exitCode'))
})
test('changing the resolved executable during approval requires a fresh approval', async t => {
  const subject = await fixture(t)
  const executable = join(subject.root, process.platform === 'win32' ? 'fixture.exe' : 'fixture-command')
  await writeFile(executable, 'controlled non-running fixture'); await chmod(executable, 0o755)
  await enable(subject)
  subject.context.approve = async () => { await writeFile(executable, 'changed controlled fixture bytes'); return true }
  await assert.rejects(subject.workspace.start(call({ executable, args: [] }), subject.context, subject.signal), /Executable or working directory changed/)
})
test('streamed credentials split across writes are redacted; inherited environment omits saved keys', async t => {
  const key = 'fixture-provider-secret', subject = await fixture(t, { secrets: [key] }); await enable(subject)
  const script = join(subject.root, 'fixture.mjs')
  await writeFile(script, `process.stdout.write('fixture-provider-');setTimeout(()=>{process.stdout.write('secret\\n');console.log(JSON.stringify(process.env))},20)`)
  const result = await terminal(subject, await subject.workspace.start(call({ args: [script] }), subject.context, subject.signal))
  assert.equal(result.state, 'exited'); assert(!result.output.includes(key)); assert(result.output.includes('[REDACTED]'))
  assert(!result.output.includes('OPENAI_API_KEY')); assert(!result.output.includes('HOME'))
})
test('a known credential prefix held at stream end is withheld rather than exposed', async t => {
  const subject = await fixture(t, { secrets: ['fixture-long-provider-secret'] }); await enable(subject)
  const script = join(subject.root, 'partial.mjs')
  await writeFile(script, `process.stdout.write('fixture-long-provider-')`)
  const result = await terminal(subject, await subject.workspace.start(call({ args: [script] }), subject.context, subject.signal))
  assert.equal(result.output, '[REDACTED]')
})
test('pending output is bounded and total output overflow stops the process', async t => {
  const subject = await fixture(t); await enable(subject)
  const initial = await terminal(subject, await subject.workspace.start(call({ args: ['-e', 'process.stdout.write("x".repeat(2*1024*1024));setInterval(()=>{},1000)'], yieldMs: 1000 }), subject.context, subject.signal), assertPendingOutputBound)
  assert.equal(initial.state, 'output_limit'); assert(initial.truncated); assert.equal(initial.success, false)
})
test('each poll stays bounded when terminal output accumulates across a controlled burst', async t => {
  const subject = await fixture(t); await enable(subject)
  const gate = join(subject.root, 'release-output')
  // The second burst cannot begin until the host has drained the first burst.
  // This forces multiple responses without relying on a sleep/readiness guess.
  const script = `import { existsSync } from 'node:fs';
    process.stdout.write('x'.repeat(${COMMAND_LIMITS.maximumPendingBytes}));
    const waiting = setInterval(() => { if (existsSync(${JSON.stringify(gate)})) {
      clearInterval(waiting); process.stdout.write('x'.repeat(${2 * COMMAND_LIMITS.maximumOutputBytes}));
    } }, 10); setInterval(() => {}, 1000)`
  let released = false, firstBurstBytes = 0
  const responseBytes = []
  const outcome = await terminal(subject, await subject.workspace.start(call({ args: ['--input-type=module', '-e', script], yieldMs: 0 }), subject.context, subject.signal), async value => {
    assertPendingOutputBound(value)
    const bytes = Buffer.byteLength(value.output); responseBytes.push(bytes)
    if (!released) {
      firstBurstBytes += bytes
      assert(firstBurstBytes <= COMMAND_LIMITS.maximumPendingBytes)
      if (firstBurstBytes === COMMAND_LIMITS.maximumPendingBytes) {
        released = true; await writeFile(gate, 'release')
      }
    }
  })
  assert(released); assert.equal(firstBurstBytes, COMMAND_LIMITS.maximumPendingBytes)
  assert(responseBytes.filter(bytes => bytes > 0).length >= 2)
  assert.equal(outcome.state, 'output_limit'); assert(outcome.truncated)
  assert(Buffer.byteLength(outcome.output) > COMMAND_LIMITS.maximumPendingBytes)
  assert.equal(Buffer.byteLength(outcome.output), responseBytes.reduce((total, bytes) => total + bytes, 0))
})
test('argv is passed literally without quote concatenation or automatic shell expansion', async t => {
  const subject = await fixture(t); await enable(subject)
  const args = ['spaces here', 'quotes"and\\slashes\\', '$HOME', '; echo redirected', 'trailing\\', '', '😀']
  const result = await terminal(subject, await subject.workspace.start(call({ args: ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', ...args] }), subject.context, subject.signal))
  assert.deepEqual(JSON.parse(result.output.trim()), args)
})
test('approval display escapes formatting/control characters without changing executed arguments', async t => {
  const subject = await fixture(t); await enable(subject)
  const args = ['bidi\u202ehere', 'c1\u009bhere', 'zero\u200bwidth', 'line\u2028separator', '\u180e', '\u{e0001}', '\u{e0061}', '\u034f', '\ufe0f']
  const result = await terminal(subject, await subject.workspace.start(call({ args: ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', ...args] }), subject.context, subject.signal))
  assert.deepEqual(JSON.parse(result.output.trim()), args)
  const description = subject.state.approvals.at(-1).description
  for (const character of ['\u202e', '\u009b', '\u200b', '\u2028', '\u180e', '\u{e0001}', '\u{e0061}', '\u034f', '\ufe0f']) assert(!description.includes(character))
  for (const escaped of ['\\u202e', '\\u009b', '\\u200b', '\\u2028', '\\u180e', '\\udb40\\udc01', '\\udb40\\udc61', '\\u034f', '\\ufe0f']) assert(description.includes(escaped))
})
test('relative executables resolve before approval against cwd; bare executables use only captured absolute PATH entries', async t => {
  const subject = await fixture(t); await enable(subject)
  const absolute = await subject.workspace.prepare(call().arguments)
  const fromPath = await subject.workspace.prepare({ ...call().arguments, executable: basename(process.execPath) })
  assert.equal(fromPath.executable, absolute.executable)
  await assert.rejects(subject.workspace.prepare({ ...call().arguments, cwd: '..' }), /inside/)
  await assert.rejects(subject.workspace.prepare({ ...call().arguments, environment: {} }), /Unexpected/)
  await assert.rejects(subject.workspace.prepare({ ...call().arguments, timeoutMs: 0 }), /milliseconds/)
  const result = parse(await subject.workspace.start(call(), subject.context, subject.signal))
  await assert.rejects(subject.workspace.poll(result.executionId, 'fixture-launch:fixture-session:fixture-run', COMMAND_LIMITS.maximumYieldMs + 1), /milliseconds/)
})
test('caller extensions cannot impersonate command tools, even while commands are disabled', () => {
  for (const name of ['command_start', 'command_poll', 'command_stop']) assert.throws(() => createBuiltinToolset(false, [{
    id: 'fixture', apiVersion: 1, tools: [{ definition: { name, description: 'fixture', parameters: {} }, validateArguments() {}, execute() { return { content: '' } } }]
  }]), /Tool name collision/)
})
