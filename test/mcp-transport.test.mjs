// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { McpConfigStore } from '../dist/mcp/mcp-config.js'
import { MCP_LIMITS } from '../dist/mcp/mcp-catalog.js'
import { McpManager, mcpStartupTimeoutMs } from '../dist/mcp/mcp-manager.js'
import { manageMcp } from '../dist/mcp/mcp-controls.js'
import { McpStdioTransport, mcpStdioStartupTimeout, MCP_WINDOWS_STDIO_STARTUP_MS } from '../dist/mcp/mcp-transport.js'
import { McpHttpTransport } from '../dist/mcp/mcp-http-transport.js'

// Replace only the owned-process startup boundary. Real start/send/receive/close/dispose run;
// no process, Windows helper, network, model or provider is used by this fixture.
function injectedOwnedTransport(launch, stop, ready = Promise.resolve(), onStart = () => {}, beforeReply, completionResult = { exitCode: 0 }) {
  const transport = new McpStdioTransport(launch), stdout = new PassThrough(), stderr = new PassThrough()
  const methods = []
  let complete, starts = 0, ended = false
  const completed = new Promise(resolve => { complete = resolve })
  const owned = { stdout, stderr, ready, completed, stop: async () => {
    await stop(); ended = true; stdout.end(); stderr.end(); complete(completionResult)
  }, write: async bytes => {
    const message = JSON.parse(bytes.toString('utf8'))
    methods.push(message.method)
    const reply = beforeReply ? await beforeReply(message.method) : undefined
    if (message.id === undefined || ended) return
    const result = reply ?? (message.method === 'initialize' ? { resultType: 'complete', protocolVersion: '2025-11-25',
      capabilities: { tools: {} }, serverInfo: { name: 'Owned inert peer', version: '1' } }
      : message.method === 'server/discover' ? { resultType: 'complete', supportedVersions: ['2026-07-28'],
        capabilities: { tools: {} }, ttlMs: 0, cacheScope: 'private' }
      : { resultType: 'complete', tools: [{ name: 'never-show-revoked-metadata', inputSchema: { type: 'object' } }], ttlMs: 0, cacheScope: 'private' })
    queueMicrotask(() => { if (!ended) stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n') })
  } }
  transport.beginStart = async () => {
    starts++; transport.windows = owned
    stdout.on('data', chunk => transport.receive(chunk))
    onStart()
    await ready
    if (transport.closed) throw new Error('Owned inert startup was cancelled')
  }
  return { transport, owned, methods, starts: () => starts }
}

async function managerFixture(t, { protocol = 'legacy', ready, onStart, onStop, beforeReply, startupMs, completionResult } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'vivi-mcp-final-validation-')), store = new McpConfigStore(directory)
  const transports = []
  const manager = new McpManager({ store, env: {}, transportFactory: launch => {
    const subject = injectedOwnedTransport(launch, async () => { await onStop?.() }, ready, onStart, beforeReply, completionResult)
    if (startupMs !== undefined) Object.defineProperty(subject.transport, 'startupTimeoutMs', { value: startupMs })
    transports.push(subject); return subject.transport
  } })
  t.after(async () => {
    await manager.close(); await Promise.all(transports.map(subject => subject.transport.close()))
    await rm(directory, { recursive: true, force: true })
  })
  const script = fileURLToPath(new URL('./fixtures/mcp-discovery-server.mjs', import.meta.url))
  await manager.configure({ id: 'docs', label: 'Owned inert peer', executable: process.execPath,
    args: [...(process.versions.bun ? ['--no-install'] : []), script], cwd: directory, protocol, environment: [] })
  return { manager, store, transports }
}

test('only the Windows native stdio transport receives the fixed 45-second startup budget', () => {
  assert.equal(mcpStdioStartupTimeout('win32'), 45_000)
  for (const platform of ['linux', 'darwin', 'freebsd']) assert.equal(mcpStdioStartupTimeout(platform), 10_000)
  const native = new McpStdioTransport({})
  assert.equal(mcpStartupTimeoutMs(native), process.platform === 'win32' ? 45_000 : 10_000)
  Object.defineProperty(native, 'startupTimeoutMs', { value: 45_000, configurable: true })
  assert.equal(mcpStartupTimeoutMs(native), 45_000)
  Object.defineProperty(native, 'startupTimeoutMs', { value: 90_000 })
  assert.equal(mcpStartupTimeoutMs(native), 10_000)
  assert.equal(mcpStartupTimeoutMs({ startupTimeoutMs: 45_000 }), 10_000)
  const http = new McpHttpTransport({ server: { endpoint: 'https://fixture.invalid/mcp', allowLoopbackHttp: false } }, {
    beforeOperation: async () => {}, operationStarted: () => {},
    fetch: async () => { throw new Error('Policy selection must perform no request') },
  })
  assert.equal(mcpStartupTimeoutMs(http), 10_000)
  assert.equal(MCP_LIMITS.categoryMs, 10_000); assert.equal(MCP_LIMITS.pageMs, 5000)
})

for (const protocol of ['legacy', '2026-07-28']) test(`owned startup readiness precedes the SDK handshake deadline (${protocol})`, async t => {
  let release, entered
  const ready = new Promise(resolve => { release = resolve }), started = new Promise(resolve => { entered = resolve })
  t.after(() => release())
  const subject = await managerFixture(t, { protocol, ready, onStart: entered, onStop: release })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const pending = subject.manager.connect('docs', async () => true, new AbortController().signal)
  const outcome = pending.then(value => ({ value }), error => ({ error }))
  await started
  assert.deepEqual(subject.transports[0].methods, [])
  // A cold native setup can exceed one RPC deadline within its independently
  // bounded startup phase. Each protocol/page/category limit remains unchanged.
  t.mock.timers.tick(MCP_LIMITS.pageMs + 100)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(subject.transports[0].methods, [])
  release()
  const result = await outcome
  assert.equal(result.error, undefined); assert.equal(result.value, true)
  assert.equal(subject.transports[0].methods[0], protocol === 'legacy' ? 'initialize' : 'server/discover')
  assert.equal(subject.transports[0].starts(), 1)
})

for (const protocol of ['legacy', '2026-07-28']) test(`bounded startup does not consume the initial metadata page budget (${protocol})`, async t => {
  let releaseReady, enteredStart, releaseReply, enteredPage
  const ready = new Promise(resolve => { releaseReady = resolve })
  const started = new Promise(resolve => { enteredStart = resolve })
  const reply = new Promise(resolve => { releaseReply = resolve })
  const page = new Promise(resolve => { enteredPage = resolve })
  t.after(() => { releaseReady(); releaseReply() })
  const subject = await managerFixture(t, { protocol, ready, onStart: enteredStart, startupMs: MCP_WINDOWS_STDIO_STARTUP_MS,
    beforeReply: async method => { if (method === 'tools/list') { enteredPage(); await reply } } })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const pending = subject.manager.connect('docs', async () => true, new AbortController().signal)
  await started
  // Deliberate simulated work, not a readiness guess: release both owned gates.
  t.mock.timers.tick(24_330)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(subject.transports[0].methods, [])
  releaseReady()
  await page
  t.mock.timers.tick(4500)
  releaseReply()
  assert.equal(await pending, true)
  const status = subject.manager.statuses()[0]
  assert.equal(status.state, 'connected')
  assert.equal(status.snapshot.categories.tools.state, 'ready')
  assert.equal(subject.transports[0].starts(), 1)
  assert.equal(MCP_LIMITS.categoryMs, 10_000); assert.equal(MCP_LIMITS.pageMs, 5000)
})

for (const protocol of ['legacy', '2026-07-28']) for (const startupMs of [10_000, 45_000]) test(`owned startup expires exactly at ${startupMs}ms and awaits cleanup (${protocol})`, async t => {
  let releaseReady, enteredStart, releaseCleanup, enteredStop, stops = 0, settled = false
  const ready = new Promise(resolve => { releaseReady = resolve })
  const started = new Promise(resolve => { enteredStart = resolve })
  const cleanup = new Promise(resolve => { releaseCleanup = resolve })
  const stopping = new Promise(resolve => { enteredStop = resolve })
  t.after(() => { releaseReady(); releaseCleanup() })
  const subject = await managerFixture(t, { protocol, ready, onStart: enteredStart, startupMs,
    onStop: async () => { stops++; enteredStop(); await cleanup; releaseReady() } })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const pending = subject.manager.connect('docs', async () => true, new AbortController().signal)
  void pending.then(() => { settled = true })
  await started
  t.mock.timers.tick(startupMs - 1)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(stops, 0); assert.equal(settled, false)
  t.mock.timers.tick(1)
  await stopping
  assert.equal(stops, 1); assert.equal(settled, false)
  assert.deepEqual(subject.transports[0].methods, [])
  releaseCleanup()
  assert.equal(await pending, false)
  assert.equal(stops, 1); assert.equal(subject.transports[0].starts(), 1)
  assert.deepEqual(subject.transports[0].methods, [])
  assert.equal(subject.manager.statuses()[0].state, 'error')
  assert.match(subject.manager.statuses()[0].message, /server startup timed out/)
})

for (const protocol of ['legacy', '2026-07-28']) for (const action of ['cancel', 'disable']) test(`Windows startup ${action} requests stop immediately and blocks late readiness (${protocol})`, async t => {
  let releaseReady, enteredStart, releaseCleanup, enteredStop, stops = 0
  const ready = new Promise(resolve => { releaseReady = resolve })
  const started = new Promise(resolve => { enteredStart = resolve })
  const cleanup = new Promise(resolve => { releaseCleanup = resolve })
  const stopping = new Promise(resolve => { enteredStop = resolve })
  t.after(() => { releaseReady(); releaseCleanup() })
  const subject = await managerFixture(t, { protocol, ready, onStart: enteredStart, startupMs: 45_000,
    onStop: async () => { stops++; enteredStop(); await cleanup } })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const controller = new AbortController()
  const pending = subject.manager.connect('docs', async () => true, controller.signal)
  await started
  const disabling = action === 'disable' ? subject.manager.disconnect('docs') : (controller.abort(), Promise.resolve())
  await stopping
  assert.equal(Date.now(), 0); assert.equal(stops, 1)
  releaseReady()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(subject.transports[0].methods, [])
  t.mock.timers.tick(90_000)
  releaseCleanup()
  assert.equal(await pending, false); await disabling
  assert.equal(stops, 1); assert.equal(subject.transports[0].starts(), 1)
  assert.deepEqual(subject.transports[0].methods, [])
  assert.notEqual(subject.manager.statuses()[0].state, 'connected')
})

for (const protocol of ['legacy', '2026-07-28']) test(`pre-ready cancellation preserves unknown native cleanup without dispatch or restart (${protocol})`, async t => {
  let releaseReady, enteredStart, stops = 0
  const ready = new Promise(resolve => { releaseReady = resolve })
  const started = new Promise(resolve => { enteredStart = resolve })
  t.after(releaseReady)
  const subject = await managerFixture(t, { protocol, ready, onStart: enteredStart, startupMs: 45_000,
    onStop: () => { stops++; releaseReady() }, completionResult: { exitCode: 1, error: new Error('Owned cold cancellation cleanup is unknown') } })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const controller = new AbortController()
  const pending = subject.manager.connect('docs', async () => true, controller.signal)
  await started
  controller.abort()
  await assert.rejects(pending, /cleanup could not be verified/)
  assert.equal(Date.now(), 0)
  assert.equal(subject.transports[0].starts(), 1); assert.deepEqual(subject.transports[0].methods, [])
  await assert.rejects(subject.manager.connect('docs', async () => true, new AbortController().signal), /Disable/)
  assert.equal(subject.transports[0].starts(), 1)
  assert.equal(subject.manager.statuses()[0].state, 'error'); assert.equal(subject.manager.statuses()[0].snapshot, undefined)
  assert.ok(stops >= 1)
  // Fixture-only teardown permits later disposal; it does not rewrite the rejected outcome.
  subject.transports[0].owned.completed = Promise.resolve({ exitCode: 0 })
})

for (const protocol of ['legacy', '2026-07-28']) test(`Windows readiness after 24 seconds starts a fresh five-second handshake RPC (${protocol})`, async t => {
  let releaseReady, enteredStart, releaseReply, enteredReply, stops = 0
  const ready = new Promise(resolve => { releaseReady = resolve })
  const started = new Promise(resolve => { enteredStart = resolve })
  const reply = new Promise(resolve => { releaseReply = resolve })
  const held = new Promise(resolve => { enteredReply = resolve })
  t.after(() => { releaseReady(); releaseReply() })
  const subject = await managerFixture(t, { protocol, ready, onStart: enteredStart, startupMs: 45_000,
    beforeReply: async () => { enteredReply(); await reply }, onStop: () => { stops++; releaseReply() } })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const pending = subject.manager.connect('docs', async () => true, new AbortController().signal)
  await started
  t.mock.timers.tick(24_330); releaseReady(); await held
  t.mock.timers.tick(4999)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(stops, 0)
  t.mock.timers.tick(1)
  assert.equal(await pending, false)
  assert.equal(stops, 1); assert.equal(subject.transports[0].starts(), 1)
  assert.deepEqual(subject.transports[0].methods, [protocol === 'legacy' ? 'initialize' : 'server/discover'])
})

for (const protocol of ['legacy', '2026-07-28']) test(`cancellation at owned readiness cannot send a handshake (${protocol})`, async t => {
  let releaseReady, enteredStart, stops = 0
  const ready = new Promise(resolve => { releaseReady = resolve })
  const started = new Promise(resolve => { enteredStart = resolve })
  t.after(releaseReady)
  const subject = await managerFixture(t, { protocol, ready, onStart: enteredStart,
    onStop: () => { stops++; releaseReady() } })
  const controller = new AbortController()
  const pending = subject.manager.connect('docs', async () => true, controller.signal)
  await started
  releaseReady(); controller.abort()
  assert.equal(await pending, false)
  assert.equal(stops, 1); assert.deepEqual(subject.transports[0].methods, [])
})

for (const protocol of ['legacy', '2026-07-28']) for (const phase of ['handshake', 'metadata']) test(`cancellation during ${phase} drains ownership and never reports a connected success (${protocol})`, async t => {
  let releaseReply, entered, stops = 0
  const reply = new Promise(resolve => { releaseReply = resolve })
  const held = new Promise(resolve => { entered = resolve })
  const firstMethod = protocol === 'legacy' ? 'initialize' : 'server/discover'
  const heldMethod = phase === 'handshake' ? firstMethod : 'tools/list'
  t.after(releaseReply)
  const subject = await managerFixture(t, { protocol,
    beforeReply: async method => { if (method === heldMethod) { entered(); await reply } },
    onStop: () => { stops++; releaseReply() } })
  const controller = new AbortController()
  const pending = subject.manager.connect('docs', async () => true, controller.signal)
  await held; controller.abort()
  assert.equal(await pending, false)
  assert.equal(stops, 1); assert.equal(subject.manager.statuses()[0].state, 'error')
  if (phase === 'handshake') assert.deepEqual(subject.transports[0].methods, [firstMethod])
})

for (const protocol of ['legacy', '2026-07-28']) test(`handshake RPC retains its unchanged five-second page deadline (${protocol})`, async t => {
  let releaseReply, entered, stops = 0
  const reply = new Promise(resolve => { releaseReply = resolve })
  const held = new Promise(resolve => { entered = resolve })
  t.after(releaseReply)
  const subject = await managerFixture(t, { protocol, beforeReply: async () => { entered(); await reply },
    onStop: () => { stops++; releaseReply() } })
  const pending = subject.manager.connect('docs', async () => true, new AbortController().signal)
  await held
  assert.equal(await pending, false)
  assert.equal(stops, 1); assert.equal(subject.manager.statuses()[0].state, 'error')
  assert.equal(MCP_LIMITS.pageMs, 5000)
})

test('legacy handshake remains bounded while its final notification write is held', async t => {
  let releaseReply, entered, releaseReady, enteredStart, stops = 0
  const ready = new Promise(resolve => { releaseReady = resolve })
  const started = new Promise(resolve => { enteredStart = resolve })
  const reply = new Promise(resolve => { releaseReply = resolve })
  const held = new Promise(resolve => { entered = resolve })
  t.after(() => { releaseReady(); releaseReply() })
  const subject = await managerFixture(t, { ready, onStart: enteredStart, startupMs: 45_000, beforeReply: async method => {
    if (method === 'notifications/initialized') { entered(); await reply }
  }, onStop: () => { stops++; releaseReply() } })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const pending = subject.manager.connect('docs', async () => true, new AbortController().signal)
  await started
  t.mock.timers.tick(24_330); releaseReady(); await held
  t.mock.timers.tick(9999)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(stops, 0)
  t.mock.timers.tick(1)
  assert.equal(await pending, false)
  assert.equal(stops, 1)
  assert.deepEqual(subject.transports[0].methods, ['initialize', 'notifications/initialized'])
  assert.match(subject.manager.statuses()[0].message, /protocol handshake timed out/)
})

test('Windows cold startup leaves a fresh exact ten-second metadata category and quarantines incomplete pages', async t => {
  let page = 0, releaseReady, enteredStart, settled = false
  const ready = new Promise(resolve => { releaseReady = resolve })
  const started = new Promise(resolve => { enteredStart = resolve })
  const releases = [], enteredPages = []
  const pages = Array.from({ length: 3 }, (_, index) => new Promise(resolve => { enteredPages[index] = resolve }))
  const releasePages = () => { for (const release of releases) release?.() }
  const subject = await managerFixture(t, { ready, onStart: enteredStart, startupMs: 45_000, beforeReply: async method => {
    if (method !== 'tools/list') return
    const index = page++
    await new Promise(resolve => { releases[index] = resolve; enteredPages[index]?.() })
    return { resultType: 'complete', tools: [], nextCursor: `page-${index + 1}`, ttlMs: 0, cacheScope: 'private' }
  }, onStop: releasePages })
  t.after(() => { releaseReady(); releasePages() })
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  t.mock.method(performance, 'now', () => Date.now())
  const pending = subject.manager.connect('docs', async () => true, new AbortController().signal)
  void pending.then(() => { settled = true })
  await started
  t.mock.timers.tick(24_330); releaseReady(); await pages[0]
  t.mock.timers.tick(4200); releases[0](); await pages[1]
  t.mock.timers.tick(4200); releases[1](); await pages[2]
  t.mock.timers.tick(1599)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  t.mock.timers.tick(1)
  assert.equal(await pending, true)
  const status = subject.manager.statuses()[0]
  assert.equal(status.state, 'connected')
  assert.equal(status.snapshot.categories.tools.state, 'error')
  assert.deepEqual(status.snapshot.categories.tools.entries, [])
  assert.equal(page, 3); assert.equal(subject.transports[0].starts(), 1)
  assert.ok(['Metadata discovery cancelled or timed out',
    'Metadata discovery failed, changed or exceeded its bounds'].includes(status.snapshot.categories.tools.reason))
})

test('close stops an owned Windows helper while startup is awaiting acknowledgment', { timeout: 1000 }, async t => {
  let rejectReady, stops = 0
  const ready = new Promise((_, reject) => { rejectReady = reject })
  const subject = injectedOwnedTransport({}, async () => { stops++; rejectReady(new Error('Owned inert startup was cancelled')) }, ready)
  t.after(() => rejectReady(new Error('Owned inert fixture final cleanup')))
  const started = subject.transport.start(), rejected = assert.rejects(started, /startup was cancelled/)
  await Promise.resolve()
  await subject.transport.close()
  await rejected
  assert.equal(stops, 1); assert.deepEqual(subject.methods, [])
  await assert.rejects(subject.transport.send({ jsonrpc: '2.0', id: 1, method: 'initialize' }), /closed/)
})

for (const cleanup of ['reject', 'throw']) test(`failed legacy handshake observes SDK cleanup while retaining strict host cleanup failures (${cleanup})`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'vivi-mcp-sdk-cleanup-'))
  const store = new McpConfigStore(directory), failure = new Error('Owned inert cleanup fixture failed')
  let starts = 0, closes = 0, failCleanup = true
  const methods = [], unhandled = []
  const onUnhandled = error => { unhandled.push(error) }
  process.on('unhandledRejection', onUnhandled)
  const transport = {
    async start() { starts++ },
    async send(message) {
      methods.push(message.method)
      if (message.method === 'initialize') queueMicrotask(() => transport.onmessage?.({
        jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Owned inert handshake failure' },
      }))
    },
    close() {
      closes++
      if (failCleanup) {
        if (cleanup === 'throw') throw failure
        return Promise.reject(failure)
      }
      transport.onclose?.()
      return Promise.resolve()
    },
  }
  const manager = new McpManager({ store, env: {}, transportFactory: () => transport })
  t.after(async () => {
    failCleanup = false
    try { await manager.close() }
    finally { process.off('unhandledRejection', onUnhandled); await rm(directory, { recursive: true, force: true }) }
  })
  const script = fileURLToPath(new URL('./fixtures/mcp-discovery-server.mjs', import.meta.url))
  await manager.configure({ id: 'docs', label: 'Owned inert peer', executable: process.execPath,
    args: [...(process.versions.bun ? ['--no-install'] : []), script], cwd: directory, protocol: 'legacy', environment: [] })
  await assert.rejects(manager.connect('docs', async () => true, new AbortController().signal), error => error === failure)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(unhandled, [])
  assert.equal(starts, 1); assert.deepEqual(methods, ['initialize']); assert.ok(closes >= 2)
  assert.equal(manager.statuses()[0].state, 'error')
  await assert.rejects(manager.connect('docs', async () => true, new AbortController().signal), /Disable/)
  await assert.rejects(manager.disconnect('docs'), error => error === failure)
  await assert.rejects(manager.close(), error => error === failure)
  assert.equal(starts, 1)
  failCleanup = false
  await manager.close()
  assert.equal(manager.statuses()[0].state, 'disabled')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(unhandled, [])
})

function gateFinalConfigurationRead(store) {
  const load = store.load.bind(store)
  let reads = 0, entered, release
  const ready = new Promise(resolve => { entered = resolve }), held = new Promise(resolve => { release = resolve })
  store.load = async () => {
    const configuration = await load()
    // connect's third read is the final post-approval configuration revalidation.
    if (++reads === 3) { entered(); await held }
    return configuration
  }
  return { ready, release }
}

test('shutdown resolved during final configuration validation prevents any subsequent transport creation or start', async t => {
  const subject = await managerFixture(t), gate = gateFinalConfigurationRead(subject.store)
  t.after(() => gate.release())
  let approvals = 0
  const pending = subject.manager.connect('docs', async () => { approvals++; return true }, new AbortController().signal)
  await gate.ready
  assert.equal(approvals, 1); assert.equal(subject.transports.length, 0)
  await subject.manager.close()
  assert.equal(subject.transports.length, 0)
  gate.release()
  await assert.rejects(pending, /manager is closed/)
  assert.equal(subject.transports.length, 0); assert.equal(subject.manager.statuses()[0].state, 'disabled')
})

test('overlapping approved connects reserve one same-ID connection after final configuration validation', async t => {
  const subject = await managerFixture(t), gate = gateFinalConfigurationRead(subject.store)
  t.after(() => gate.release())
  let approvals = 0
  const approve = async () => { approvals++; return true }
  const pending = subject.manager.connect('docs', approve, new AbortController().signal)
  await gate.ready
  assert.equal(await subject.manager.connect('docs', approve, new AbortController().signal), true)
  const connected = subject.manager.statuses()[0].snapshot
  assert.equal(approvals, 2); assert.equal(subject.transports.length, 1)
  gate.release()
  await assert.rejects(pending, /launch changed/)
  assert.equal(subject.transports.length, 1); assert.equal(subject.transports[0].starts(), 1)
  assert.equal(subject.manager.statuses()[0].state, 'connected')
  assert.equal(subject.manager.statuses()[0].snapshot.connectionGeneration, connected.connectionGeneration)
})

test('real stdio disposal retries a rejected owned stop, deduplicates concurrent close, and stays closed', async () => {
  let stops = 0, notifications = 0, enter, rejectStop
  const entered = new Promise(resolve => { enter = resolve })
  const failure = new Promise((_, reject) => { rejectStop = reject })
  const subject = injectedOwnedTransport({}, async () => { if (++stops === 1) { enter(); await failure } })
  const transport = subject.transport
  transport.onclose = () => { notifications++ }
  await transport.start()
  const first = transport.close()
  assert.equal(transport.close(), first)
  await entered; assert.equal(stops, 1)
  rejectStop(new Error('Owned fixture stop temporarily failed'))
  await assert.rejects(first, /temporarily failed/)
  assert.equal(transport.windows, subject.owned); assert.equal(notifications, 1)
  await assert.rejects(transport.start(), /cannot be restarted/)
  await assert.rejects(transport.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), /connection is closed/)
  const second = transport.close()
  assert.notEqual(second, first); assert.equal(transport.close(), second)
  await second
  assert.equal(stops, 2); assert.equal(notifications, 1); assert.equal(subject.starts(), 1)
  assert.equal(transport.close(), second); await transport.close(); assert.equal(stops, 2)
  await assert.rejects(transport.start(), /cannot be restarted/)
  await assert.rejects(transport.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' }), /connection is closed/)
})

for (const failure of ['signal', 'verification']) test(`POSIX cleanup retries never re-signal a cached group ID after ${failure} failure`, async () => {
  const group = 2147483647, calls = [], transport = new McpStdioTransport({})
  const child = { pid: group, exitCode: 0, signalCode: null,
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() }
  let verifiedDead = false, notifications = 0
  const kill = process.kill
  process.kill = (pid, signal) => {
    assert.equal(pid, -group, 'Only the inert fixture group may be addressed')
    calls.push(signal)
    if (signal === 0) {
      const error = new Error('Owned fixture group verification remains ambiguous')
      error.code = verifiedDead ? 'ESRCH' : 'EPERM'
      throw error
    }
    assert(['SIGTERM', 'SIGKILL'].includes(signal))
    if (failure === 'signal') { const error = new Error('Owned fixture signal failed'); error.code = 'EPERM'; throw error }
    return true
  }
  transport.child = child
  transport.onclose = () => { notifications++ }
  try {
    await assert.rejects(transport.close(), failure === 'signal' ? /cleanup could not be verified/ : /verification remains ambiguous/)
    const firstCalls = failure === 'signal' ? ['SIGTERM'] : ['SIGTERM', 'SIGKILL', 0]
    assert.deepEqual(calls, firstCalls)
    assert.equal(transport.child, child); assert.equal(transport.pid, group)
    const retry = transport.close()
    assert.equal(transport.close(), retry)
    await assert.rejects(retry, /verification remains ambiguous/)
    assert.deepEqual(calls, [...firstCalls, 0])
    assert.equal(transport.child, child); assert.equal(notifications, 1)
    await assert.rejects(transport.start(), /cannot be restarted/)
    await assert.rejects(transport.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), /connection is closed/)
    child.exitCode = null
    await assert.rejects(transport.close(), /cleanup timed out/)
    assert.deepEqual(calls, [...firstCalls, 0]); assert.equal(transport.child, child)
    child.exitCode = 0
    verifiedDead = true
    const complete = transport.close(); await complete
    assert.deepEqual(calls, [...firstCalls, 0, 0])
    assert.equal(transport.close(), complete); await transport.close()
    assert.equal(calls.length, firstCalls.length + 2); assert.equal(notifications, 1)
  } finally { process.kill = kill }
})

for (const surface of ['picker', 'line']) test(`${surface} cleanup UI retries actual retained stdio disposal without approval or restart`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'vivi-mcp-real-dispose-ui-')), store = new McpConfigStore(directory)
  let blocked = false, stops = 0, notifications = 0, reads = 0, subject
  const manager = new McpManager({ store, env: {}, transportFactory: launch => {
    subject = injectedOwnedTransport(launch, async () => {
      stops++; if (blocked) throw new Error('Private owned stop failure must not appear ' + 'x'.repeat(5000))
    })
    return subject.transport
  } })
  t.after(async () => { blocked = false; await manager.close(); await rm(directory, { recursive: true, force: true }) })
  const script = fileURLToPath(new URL('./fixtures/mcp-discovery-server.mjs', import.meta.url))
  await manager.configure({ id: 'docs', label: 'Owned inert peer', executable: process.execPath,
    args: [...(process.versions.bun ? ['--no-install'] : []), script], cwd: directory, protocol: 'legacy', environment: [] })
  assert.equal(await manager.connect('docs', async () => true, new AbortController().signal), true)
  assert(manager.statuses()[0].snapshot)
  const onclose = subject.transport.onclose
  subject.transport.onclose = () => { notifications++; onclose?.() }
  const file = join(directory, 'mcp-servers.json'), invalid = '{owned-invalid-configuration'
  await writeFile(file, invalid, { mode: 0o600 }); blocked = true
  const load = store.load.bind(store)
  store.load = async () => { reads++; return load() }
  store.save = async () => { throw new Error('Cleanup controls must never save configuration') }
  let selections = 0
  const select = () => {
    assert.equal(manager.statuses()[0].state, 'error'); assert.equal(manager.statuses()[0].snapshot, undefined)
    assert.equal(stops, selections + 1); assert.equal(subject.transport.windows, subject.owned)
    if (selections++) blocked = false
    return 'cleanup:docs'
  }
  const io = { output: '', approvals: 0, isClosed: false,
    write(value) { this.output += value }, approve: async () => { io.approvals++; return true },
    onCancel: () => () => {}, readLine: async () => { select(); return '2' } }
  if (surface === 'picker') io.choose = async (title, choices, initial) => {
    assert.match(title, /saved configuration unavailable/); assert.equal(initial, 0)
    assert.deepEqual(choices.map(choice => choice.value), ['back', 'cleanup:docs'])
    return select()
  }
  await assert.rejects(manageMcp(manager, io), /saved configuration remains unavailable or invalid/)
  assert.equal(selections, 2); assert.equal(stops, 3); assert.equal(reads, 1)
  assert.equal(subject.starts(), 1); assert.equal(io.approvals, 0); assert.equal(notifications, 1)
  assert.equal(manager.statuses()[0].state, 'disabled'); assert.equal(manager.statuses()[0].snapshot, undefined)
  assert.match(io.output, /owned connection retained for explicit Disable retry/)
  assert.match(io.output, /owned connection cleanup completed/)
  assert(!io.output.includes('never-show-revoked-metadata')); assert(!io.output.includes('Private owned stop failure'))
  assert(!io.output.includes('Add trusted installed server'))
  assert.deepEqual(subject.methods, ['initialize', 'notifications/initialized', 'tools/list'])
  assert.equal(await readFile(file, 'utf8'), invalid)
  await assert.rejects(subject.transport.send({ jsonrpc: '2.0', id: 3, method: 'tools/list' }), /connection is closed/)
  await subject.transport.close(); assert.equal(stops, 3)
})

test('owned transport permits exact invocation requests but rejects all other client workflows', async () => {
  const subject = injectedOwnedTransport({}, async () => {})
  await subject.transport.start()
  try {
    for (const method of ['tools/call', 'resources/read']) await subject.transport.send({ jsonrpc: '2.0', id: method, method,
      params: method === 'tools/call' ? { name: 'owned/name', arguments: {} } : { uri: 'fixture:///owned' } })
    assert.deepEqual(subject.methods, ['tools/call', 'resources/read'])
    for (const method of ['prompts/list', 'prompts/get', 'resources/subscribe', 'subscriptions/listen', 'sampling/createMessage', 'elicitation/create', 'roots/list']) {
      await assert.rejects(subject.transport.send({ jsonrpc: '2.0', id: 'forbidden', method }), /MCP request is unsupported/)
    }
    assert.deepEqual(subject.methods, ['tools/call', 'resources/read'])
  } finally { await subject.transport.close() }
})
