// SPDX-License-Identifier: Apache-2.0
import { expect, test } from 'bun:test'
import { mkdtemp, mkdir, realpath, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { createTestRenderer } from '@opentui/core/testing'
import type { TestRendererSetup } from '@opentui/core/testing'
import { SelectRenderable, TextareaRenderable, TextRenderable } from '@opentui/core'
import { OpenTuiIO } from '../src/terminal/tui/tui.js'
import type { CliProviderName, CliSession } from '../src/conversation/session.js'
import type { Catalog, ModelEntry } from '../src/providers/models.js'
import type { TuiPreferences } from '../src/state/preferences.js'
import { main } from '../src/main.js'
import { PreferenceStore } from '../src/state/preferences.js'
import { FileSessionStore } from '../src/conversation/session.js'
import { FileMemoryStore } from '../src/state/memory.js'
import type { ApprovalRequest } from '../src/tools/tools.js'

/** These workflow tests dismiss informational output; approvals stay explicit. */
function dismissControlOutput(io: OpenTuiIO, setup: TestRendererSetup): void {
  const showOutput = io.showControlOutput.bind(io)
  io.showControlOutput = async includeUnseen => {
    const showing = showOutput(includeUnseen)
    const body = setup.renderer.root.findDescendantById('vivi-control-body')
    if (body?.visible && body.getChildren().length) {
      await new Promise(resolve => setTimeout(resolve, 2))
      await setup.renderOnce(); await setup.renderOnce(); setup.mockInput.pressEscape()
    }
    await showing
  }
}
async function modalInputReady(setup: TestRendererSetup, title?: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 2)); await setup.renderOnce(); await setup.renderOnce()
    const query = setup.renderer.root.findDescendantById('vivi-control-query') as TextareaRenderable | undefined
    const heading = setup.renderer.root.findDescendantById('vivi-control-title') as TextRenderable | undefined
    if (query?.focused && (!title || heading?.plainText === `Settings / ${title}`)) {
      await new Promise(resolve => setTimeout(resolve, 2)); await setup.renderOnce(); return
    }
  }
  throw new Error(`Modal input did not become ready: ${title ?? ''}`)
}

/** Test-only view of the same input gate used by ControlModal. Focus alone is not readiness. */
type ControlInputState = {
  pending?: { kind: string; armed: boolean; openedFrame: number }
  lastRenderedFrame: number
}
function controlInputState(io: OpenTuiIO): ControlInputState { return io as unknown as ControlInputState }
async function controlInputReady(io: OpenTuiIO, setup: TestRendererSetup): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 2)); await setup.renderOnce(); await setup.renderOnce()
    const { pending, lastRenderedFrame } = controlInputState(io)
    const query = setup.renderer.root.findDescendantById('vivi-control-query') as TextareaRenderable | undefined
    if (query?.focused && pending?.kind === 'control' && pending.armed && lastRenderedFrame > pending.openedFrame) return
  }
  throw new Error('Control input did not become armed after a completed frame')
}

test('control input readiness waits for runtime arming and a newer completed frame', async () => {
  const setup = await createTestRenderer({ width: 110, height: 32, kittyKeyboard: true,
    exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
  const io = new OpenTuiIO(setup.renderer)
  let choosing: Promise<unknown> | undefined
  let waiting: Promise<void> | undefined
  const renderOnce = setup.renderOnce
  try {
    io.setControlMode(true, 'Fixture')
    choosing = io.chooseSearchable('Fixture', [{ name: 'Fixture model', value: 'fixture-model' }])
    await controlInputReady(io, setup)
    const state = controlInputState(io), pending = state.pending!
    expect(pending.kind).toBe('control')
    expect((setup.renderer.root.findDescendantById('vivi-control-query') as TextareaRenderable).focused).toBe(true)
    pending.armed = false
    let holdFrame = false, resolved = false, renderCount = 0
    let observeRenders: (() => void) | undefined
    setup.renderOnce = async () => {
      await renderOnce()
      if (holdFrame) state.lastRenderedFrame = pending.openedFrame
      if (++renderCount === 6) observeRenders?.()
    }
    const nextSixRenders = (): Promise<void> => {
      renderCount = 0
      return new Promise(resolve => { observeRenders = resolve })
    }
    let observed = nextSixRenders()
    waiting = controlInputReady(io, setup).then(() => { resolved = true })
    await Promise.race([observed, waiting])
    expect(resolved).toBe(false)
    holdFrame = true
    state.lastRenderedFrame = pending.openedFrame
    pending.armed = true
    observed = nextSixRenders()
    await Promise.race([observed, waiting])
    expect(resolved).toBe(false)
    holdFrame = false
    await waiting
    expect(resolved).toBe(true)
  } finally {
    setup.renderOnce = renderOnce
    const pending = controlInputState(io).pending
    if (pending?.kind === 'control') pending.armed = true
    await waiting?.catch(() => undefined)
    io.close(); await choosing; setup.renderer.destroy()
  }
})

/** Observe application readiness, including async file IO, before asking the renderer for a frame. */
function observeUI(io: OpenTuiIO, setup?: TestRendererSetup) {
  type State = { kind: 'composer'; index: number } | { kind: 'session'; session: CliSession }
  const reached: State[] = []
  let composerCount = 0
  const pending = new Set<{ predicate(state: State): boolean; resolve(state: State): void }>()
  const notify = (state: State): void => {
    reached.push(state)
    for (const waiter of pending) if (waiter.predicate(state)) { pending.delete(waiter); waiter.resolve(state) }
  }
  const readLine = io.readLine.bind(io)
  io.readLine = (title, signal) => {
    const response = readLine(title, signal)
    notify({ kind: 'composer', index: ++composerCount })
    return response
  }
  const setSession = io.setSession.bind(io)
  io.setSession = session => { setSession(session); notify({ kind: 'session', session }) }
  const waitFor = (predicate: (state: State) => boolean, label = 'application readiness'): Promise<State> => {
    const state = reached.find(predicate)
    if (state) return Promise.resolve(state)
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve: (state: State): void => { clearTimeout(timer); resolve(state) } }
      const timer = setTimeout(() => {
        pending.delete(waiter)
        const runtime = controlInputState(io)
        const heading = setup?.renderer.root.findDescendantById('vivi-control-title') as TextRenderable | undefined
        const query = setup?.renderer.root.findDescendantById('vivi-control-query') as TextareaRenderable | undefined
        reject(new Error(`Application readiness condition did not arrive within 5 seconds: ${label}; ` +
          `composer=${composerCount}; pending=${runtime.pending?.kind ?? 'none'}; armed=${runtime.pending?.armed ?? false}; ` +
          `completedFrame=${runtime.lastRenderedFrame}; openedFrame=${runtime.pending?.openedFrame ?? 'none'}` +
          (setup ? `; modal=${JSON.stringify(heading?.plainText ?? '')}; query=${JSON.stringify(query?.plainText ?? '')}; focused=${query?.focused ?? false}` : '')))
      }, 5000)
      pending.add(waiter)
    })
  }
  return Object.assign(waitFor, { nextComposer: (label = 'next composer'): Promise<State> => {
    const previous = composerCount
    return waitFor(state => state.kind === 'composer' && state.index > previous, label)
  } })
}

test('native memory manager reviews repeated writes, refreshes conflicts and makes Back/Cancel/disable safe', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vivi-native-memory-'))
  const setup = await createTestRenderer({ width: 110, height: 36, kittyKeyboard: true,
    exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
  const io = new OpenTuiIO(setup.renderer), ready = observeUI(io), memory = new FileMemoryStore(directory)
  dismissControlOutput(io, setup)
  type Phase = { kind: 'choice'; title: string; names: string[] } | { kind: 'text'; title: string }
    | { kind: 'approval'; request: ApprovalRequest }
  const phases: Phase[] = [], requests: ApprovalRequest[] = []
  let wake: ((phase: Phase) => void) | undefined
  const announce = (phase: Phase): void => { if (wake) { const finish = wake; wake = undefined; finish(phase) } else phases.push(phase) }
  const next = (): Promise<Phase> => phases.length ? Promise.resolve(phases.shift()!) : new Promise((resolve, reject) => {
    const timer = setTimeout(() => { wake = undefined; reject(new Error('Native memory input did not open')) }, 5000)
    wake = phase => { clearTimeout(timer); resolve(phase) }
  })
  const originalChoose = io.choose.bind(io), originalText = io.askText.bind(io), originalApprove = io.approve.bind(io)
  io.choose = (title, choices, initial) => {
    const response = originalChoose(title, choices, initial)
    announce({ kind: 'choice', title, names: choices.map(choice => choice.name) })
    return response
  }
  io.askText = (title, initial) => { const response = originalText(title, initial); announce({ kind: 'text', title }); return response }
  io.approve = (request, signal) => {
    const response = originalApprove(request, signal); requests.push(request); announce({ kind: 'approval', request }); return response
  }
  const choose = async (name: string): Promise<void> => {
    const phase = await next(); expect(phase.kind).toBe('choice')
    if (phase.kind !== 'choice') throw new Error('Expected a native choice')
    const index = phase.names.indexOf(name); expect(index).toBeGreaterThanOrEqual(0)
    await modalInputReady(setup, phase.title)
    for (let offset = 0; offset < index; offset++) setup.mockInput.pressArrow('down')
    setup.mockInput.pressEnter()
  }
  const text = async (content?: string): Promise<void> => {
    const phase = await next(); expect(phase.kind).toBe('text')
    if (phase.kind !== 'text') throw new Error('Expected modal text input')
    await modalInputReady(setup, phase.title)
    if (content === undefined) setup.mockInput.pressEscape()
    else { setup.mockInput.pressKey('u', { ctrl: true }); await setup.mockInput.typeText(content); setup.mockInput.pressEnter() }
  }
  const approval = async (allow: boolean, beforeReply?: () => Promise<void>): Promise<void> => {
    const phase = await next(); expect(phase.kind).toBe('approval')
    await setup.renderOnce(); await new Promise(resolve => setTimeout(resolve, 2))
    await beforeReply?.()
    setup.mockInput.pressArrow(allow ? 'up' : 'down')
    setup.mockInput.pressEnter()
  }
  let running: Promise<number> | undefined
  try {
    await new PreferenceStore(directory).save({ schemaVersion: 1, provider: 'openai', model: 'native-memory-model',
      reasoning: 'default', reasoningCapabilities: [], enableTools: false, enableNotes: false, enableMemory: true, stream: false, maxRounds: 25 })
    running = main([], { VIVI_SESSION_DIR: directory }, { tuiIO: io,
      credentials: { status: async () => ({ available: false, label: 'Fake vault' }), load: async () => undefined, save: async () => { throw new Error('Fake storage') } },
      providerFactory: () => ({ generate: async () => { throw new Error('Memory management must not call a provider') } }) })
    await ready(state => state.kind === 'composer')
    await setup.mockInput.typeText('/memories'); setup.mockInput.pressEnter()
    await choose('Add memory'); await text() // Escape abandons content entry.
    await choose('Add memory'); await text('Denied memory'); await approval(false)
    await choose('Add memory'); await text('I prefer concise replies'); await approval(true)
    const afterCreate = await next(); expect(afterCreate.kind).toBe('choice'); phases.unshift(afterCreate)
    const first = (await memory.list()).memories[0]!
    expect(first.content).toBe('I prefer concise replies'); expect(first.createdBy).toBe('user')
    await choose('Edit memory'); await choose('Back')
    await choose('Edit memory'); await choose(first.id); await text()
    await choose('Edit memory'); await choose(first.id); await text('Stale proposed edit')
    await approval(true, async () => { await memory.commit(await memory.prepareUpdate(first.id, first.revision, 'Changed elsewhere', 'user')) })
    await choose('Refresh memories')
    expect((await memory.list()).memories[0]!.content).toBe('Changed elsewhere')
    await choose('Edit memory'); await choose(first.id); await text('Fresh approved edit'); await approval(true)
    await choose('Delete memory'); await choose(first.id); await approval(false)
    await choose('Disable for this launch')
    const afterDisable = ready.nextComposer(); await choose('Back'); await afterDisable
    expect((await memory.list()).memories[0]!.content).toBe('Fresh approved edit')
    await setup.mockInput.typeText('/memories'); setup.mockInput.pressEnter()
    await choose('Enable for this launch'); await choose('Delete memory'); await choose(first.id); await approval(true)
    const afterMemory = ready.nextComposer(); await choose('Back'); await afterMemory
    expect((await memory.list()).memories).toEqual([])
    expect(requests.map(request => request.call.name)).toEqual(['create_memory', 'create_memory', 'edit_memory', 'edit_memory', 'delete_memory', 'delete_memory'])
    expect(requests[0]!.currentRevision).toBe('new memory')
    expect(requests[2]!.currentRevision).not.toBe(requests[3]!.currentRevision)
    await setup.mockInput.typeText('/exit'); setup.mockInput.pressEnter()
    expect(await running).toBe(0)
    expect((await readdir(directory)).some(name => name.endsWith('.lock'))).toBe(false)
  } finally { io.close(); await running; setup.renderer.destroy(); await rm(directory, { recursive: true, force: true }) }
}, 20000)

test('native surface runs saved-default chat, accepted Markdown, /clear and exit through the canonical host', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vivi-native-application-'))
  const setup = await createTestRenderer({ width: 100, height: 30, kittyKeyboard: true,
    exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
  const io = new OpenTuiIO(setup.renderer)
  const ready = observeUI(io)
  let running: Promise<number> | undefined
  const ids: string[] = []
  const setSession = io.setSession.bind(io)
  io.setSession = session => { if (!ids.includes(session.id)) ids.push(session.id); setSession(session) }
  try {
    await new PreferenceStore(directory).save({ schemaVersion: 1, provider: 'openai', model: 'native-fake-model',
      reasoning: 'default', reasoningCapabilities: [], enableTools: false, enableNotes: false, enableMemory: false, stream: true, maxRounds: 25 })
    let calls = 0
    running = main([], { VIVI_SESSION_DIR: directory }, { tuiIO: io, credentials: { status: async () => ({ available: false, label: 'Fake vault' }), load: async () => undefined, save: async () => { throw new Error('Fake storage unavailable') } }, providerFactory: () => ({
      generate: async (input, _signal, progress) => {
        calls++
        expect(input.tools).toEqual([])
        expect(input.messages.at(-1)?.content).toBe('first\nsecond')
        await progress?.onProgress({ type: 'text_delta', text: 'Unaccepted preview' })
        return { content: '## Accepted answer\n\nThe canonical response is visible', toolCalls: [],
          usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 } }
      }
    }) })
    await ready(state => state.kind === 'session')
    await setup.waitForFrame(frame => frame.includes('openai · native-fake-model') && frame.includes('/ menu'))
    await setup.mockInput.typeText('first')
    setup.mockInput.pressEnter({ shift: true })
    await setup.mockInput.typeText('second')
    setup.mockInput.pressEnter()
    await ready(state => state.kind === 'session' && state.session.history.some(message => message.content.includes('The canonical response is visible')))
    await setup.waitForFrame(frame => frame.includes('The canonical response is visible') && frame.includes('Completed'))
    expect(calls).toBe(1)
    await setup.mockInput.typeText('/clear')
    setup.mockInput.pressEnter()
    await ready(state => state.kind === 'session' && state.session.id !== ids[0])
    await setup.waitForFrame(frame => frame.startsWith('vivi') && !frame.includes('The canonical response is visible'))
    expect(setup.captureCharFrame()).not.toContain(ids[1]!)
    expect(setup.captureCharFrame()).not.toContain('The canonical response is visible')
    await setup.mockInput.typeText('/exit')
    setup.mockInput.pressEnter()
    expect(await running).toBe(0)
    expect(setup.renderer.isDestroyed).toBe(true)
    const saved = await new FileSessionStore(directory).load(ids[0]!)
    expect(saved.history.map(message => message.content)).toEqual(['first\nsecond', '## Accepted answer\n\nThe canonical response is visible'])
    expect(saved.usage.totalTokens).toBe(7)
    expect((await readdir(directory)).some(name => name.endsWith('.lock'))).toBe(false)
  } finally { io.close(); await running; setup.renderer.destroy(); await rm(directory, { recursive: true, force: true }) }
}, 10000)

test('fatal native failure exits nonzero and prints a redacted error after terminal restoration', async () => {
  const { CliRenderEvents } = await import('@opentui/core')
  const directory = await mkdtemp(join(tmpdir(), 'vivi-native-failure-'))
  const setup = await createTestRenderer({ width: 80, height: 24, exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
  const io = new OpenTuiIO(setup.renderer, { secrets: ['known-secret'] })
  const originalWrite = process.stderr.write
  let errors = ''
  process.stderr.write = ((chunk: string | Uint8Array) => { errors += chunk.toString(); return true }) as typeof process.stderr.write
  try {
    const running = main([], { VIVI_SESSION_DIR: directory, OPENAI_API_KEY: 'known-secret' }, { tuiIO: io,
      credentials: { status: async () => ({ available: false, label: 'Fake vault' }), load: async () => undefined, save: async () => { throw new Error('Fake storage unavailable') } }, providerFactory: () => { throw new Error('An unconfigured launch must never construct a provider') } })
    await setup.waitForFrame(frame => frame.includes('What would you like to work on?'))
    setup.renderer.emit(CliRenderEvents.RENDER_ERROR, { error: new Error('\x1b[31mSynthetic known-secret failure\x1b[0m') })
    expect(await running).toBe(1)
    expect(setup.renderer.isDestroyed).toBe(true)
    expect(errors).toContain('OpenTUI renderer failed: Synthetic [REDACTED] failure')
    expect(errors).not.toContain('known-secret')
    expect(errors).not.toContain('\x1b')
  } finally { process.stderr.write = originalWrite; io.close(); setup.renderer.destroy(); await rm(directory, { recursive: true, force: true }) }
})

for (const oneShot of [false, true]) {
  test(`native ${oneShot ? 'one-shot success' : '/exit'} reports cleanup failure instead of a successful exit`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'vivi-native-cleanup-failure-'))
    const setup = await createTestRenderer({ width: 80, height: 24, kittyKeyboard: true,
      exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
    const io = new OpenTuiIO(setup.renderer)
    const ready = observeUI(io)
    ;(io as unknown as { windowsInput: { close(): void } }).windowsInput = {
      close() { throw new Error('fake-output-detail-must-not-be-copied') }
    }
    const originalWrite = process.stderr.write
    let errors = ''
    let restoredBeforeDiagnostic = true
    let calls = 0
    process.stderr.write = ((chunk: string | Uint8Array) => {
      restoredBeforeDiagnostic &&= setup.renderer.isDestroyed
      errors += chunk.toString()
      return true
    }) as typeof process.stderr.write
    try {
      const running = main(oneShot ? ['--model', 'fake', '--tui', '--prompt', 'hello'] : [],
        { VIVI_SESSION_DIR: directory, OPENAI_API_KEY: 'known-secret' }, {
          tuiIO: io, credentials: { status: async () => ({ available: false, label: 'Fake vault' }),
            load: async () => undefined, save: async () => { throw new Error('Fake storage unavailable') } },
          providerFactory: () => ({ generate: async () => { calls++; return { content: 'Fake completed response', toolCalls: [] } } })
        })
      if (!oneShot) {
        await ready(state => state.kind === 'composer')
        await setup.mockInput.typeText('/exit')
        setup.mockInput.pressEnter()
      }
      expect(await running).toBe(1)
      expect(calls).toBe(oneShot ? 1 : 0)
      expect(io.failed).toBe(true)
      expect(setup.renderer.isDestroyed).toBe(true)
      expect(restoredBeforeDiagnostic).toBe(true)
      expect(errors).toBe('vivi: terminal cleanup failed. Close this terminal window or tab before restarting vivi.\n')
      expect(errors).not.toContain('fake-output-detail')
      expect(errors).not.toContain('known-secret')
      expect(errors).not.toContain('\x1b')
      expect((await readdir(directory)).some(name => name.endsWith('.lock'))).toBe(false)
    } finally { process.stderr.write = originalWrite; io.close(); setup.renderer.destroy(); await rm(directory, { recursive: true, force: true }) }
  })
}

test('startup shows loading stages until credentials, model metadata and the saved mode are ready', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vivi-native-loading-'))
  const setup = await createTestRenderer({ width: 80, height: 24, exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
  const io = new OpenTuiIO(setup.renderer, { loading: true })
  const credentialsRequested = Promise.withResolvers<void>(), credentialsReady = Promise.withResolvers<void>()
  const catalogRequested = Promise.withResolvers<void>(), catalogReady = Promise.withResolvers<void>()
  const composerReady = Promise.withResolvers<void>()
  const readLine = io.readLine.bind(io)
  io.readLine = (prompt, signal) => { const reading = readLine(prompt, signal); composerReady.resolve(); return reading }
  const frame = async () => { await setup.renderOnce(); await setup.renderOnce(); return setup.captureCharFrame() }
  let running: Promise<number> | undefined
  try {
    await new PreferenceStore(directory).save({ schemaVersion: 1, provider: 'openrouter', model: 'vendor/loading-fixture',
      reasoning: 'default', reasoningCapabilities: [], enableTools: false, enableNotes: false, enableMemory: false,
      stream: false, maxRounds: 7, mode: 'plan' })
    running = main(['--no-workspace', '--no-skills'], { VIVI_SESSION_DIR: directory }, { tuiIO: io,
      credentials: { status: async () => ({ available: false, label: 'Offline vault' }),
        load: async () => { credentialsRequested.resolve(); await credentialsReady.promise; return 'offline-loading-key' },
        save: async () => { throw new Error('Startup must not save credentials') } },
      catalog: { list: async () => {
        catalogRequested.resolve(); await catalogReady.promise
        return { state: 'fresh', models: [{ id: 'vendor/loading-fixture', name: 'Loading fixture', conversation: 'supported',
          tools: 'unsupported', streaming: 'supported', reasoning: 'unsupported', efforts: [], source: 'Offline fixture' }] }
      } }, providerFactory: () => ({ generate: async () => { throw new Error('Startup must not generate a response') } }) })
    await credentialsRequested.promise
    let displayed = await frame()
    expect(displayed).toContain('Loading provider credentials')
    expect(displayed).not.toContain('Manual')
    expect(displayed).not.toContain('choose a model')
    expect(setup.renderer.root.findDescendantById('vivi-root')!.visible).toBe(false)
    credentialsReady.resolve(); await catalogRequested.promise
    setup.resize(40, 12); displayed = await frame()
    expect(displayed).toContain('Loading model capabilities')
    expect(displayed).not.toContain('/ menu')
    catalogReady.resolve(); await composerReady.promise
    displayed = await frame()
    expect(displayed).toContain('openrouter')
    expect(displayed).toContain('Plan')
    expect(displayed).not.toContain('Loading')
    expect(displayed).not.toContain('Manual')
    expect(setup.renderer.root.findDescendantById('vivi-loading')!.visible).toBe(false)
    expect(setup.renderer.root.findDescendantById('vivi-transcript')!.getChildren()).toHaveLength(0)
    setup.mockInput.pressCtrlC(); expect(await running).toBe(0)
  } finally {
    credentialsReady.resolve(); catalogReady.resolve(); io.close(); await running?.catch(() => undefined)
    setup.renderer.destroy(); await rm(directory, { recursive: true, force: true })
  }
})

test('closing native UI during startup cannot start a one-shot provider request', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vivi-native-startup-cancel-'))
  const setup = await createTestRenderer({ width: 80, height: 24, exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
  const io = new OpenTuiIO(setup.renderer)
  let calls = 0
  try {
    const code = await main(['--model', 'fake', '--tui', '--prompt', 'hello'], { VIVI_SESSION_DIR: directory }, {
      tuiIO: io, credentials: { status: async () => ({ available: false, label: 'Fake vault' }), load: async () => undefined, save: async () => { throw new Error('Fake storage unavailable') } }, providerFactory: () => {
        io.close()
        return { generate: async () => { calls++; return { content: 'Must never run', toolCalls: [] } } }
      }
    })
    expect(code).toBe(0)
    expect(calls).toBe(0)
    expect((await readdir(directory)).some(name => name.endsWith('.lock'))).toBe(false)
  } finally { io.close(); setup.renderer.destroy(); await rm(directory, { recursive: true, force: true }) }
})

for (const event of ['RENDER_ERROR', 'HANDLER_ERROR'] as const) {
  test(`one-shot native ${event} reports a safe fatal error after restoration instead of cancellation`, async () => {
    const { CliRenderEvents } = await import('@opentui/core')
    const directory = await mkdtemp(join(tmpdir(), 'vivi-native-prompt-failure-'))
    const setup = await createTestRenderer({ width: 80, height: 24, exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
    const io = new OpenTuiIO(setup.renderer, { secrets: ['known-secret'] })
    const originalWrite = process.stderr.write
    let errors = ''
    let outputAfterRestoration = true
    let aborted = false
    process.stderr.write = ((chunk: string | Uint8Array) => {
      outputAfterRestoration &&= setup.renderer.isDestroyed
      errors += chunk.toString()
      return true
    }) as typeof process.stderr.write
    try {
      const code = await main(['--model', 'fake', '--tui', '--prompt', 'hello'],
        { VIVI_SESSION_DIR: directory, OPENAI_API_KEY: 'known-secret' }, {
          tuiIO: io, credentials: { status: async () => ({ available: false, label: 'Fake vault' }), load: async () => undefined, save: async () => { throw new Error('Fake storage unavailable') } }, providerFactory: () => ({ generate: async (_input, signal) => {
            setup.renderer.emit(CliRenderEvents[event], { error: new Error('\x1b[31mSynthetic known-secret failure\x1b[0m') })
            aborted = signal.aborted
            return { content: 'Must not be accepted', toolCalls: [] }
          } })
        })
      expect(code).toBe(1)
      expect(aborted).toBe(true)
      expect(io.failed).toBe(true)
      expect(setup.renderer.isDestroyed).toBe(true)
      expect(outputAfterRestoration).toBe(true)
      expect(errors).toContain('OpenTUI renderer failed: Synthetic [REDACTED] failure')
      expect(errors).not.toContain('known-secret')
      expect(errors).not.toContain('\x1b')
      expect((await readdir(directory)).some(name => name.endsWith('.lock'))).toBe(false)
    } finally { process.stderr.write = originalWrite; io.close(); setup.renderer.destroy(); await rm(directory, { recursive: true, force: true }) }
  })
}

test('one-shot native user cancellation remains status 130 without a fatal diagnostic', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vivi-native-prompt-cancel-'))
  const setup = await createTestRenderer({ width: 80, height: 24, exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
  const io = new OpenTuiIO(setup.renderer)
  const originalWrite = process.stderr.write
  let errors = ''
  let aborted = false
  process.stderr.write = ((chunk: string | Uint8Array) => { errors += chunk.toString(); return true }) as typeof process.stderr.write
  try {
    const code = await main(['--model', 'fake', '--tui', '--prompt', 'hello'], { VIVI_SESSION_DIR: directory }, {
      tuiIO: io, credentials: { status: async () => ({ available: false, label: 'Fake vault' }), load: async () => undefined, save: async () => { throw new Error('Fake storage unavailable') } }, providerFactory: () => ({ generate: async (_input, signal) => {
        setup.mockInput.pressCtrlC()
        aborted = signal.aborted
        return { content: 'Must not be accepted', toolCalls: [] }
      } })
    })
    expect(code).toBe(130)
    expect(aborted).toBe(true)
    expect(io.failed).toBe(false)
    expect(setup.renderer.isDestroyed).toBe(true)
    expect(errors).toBe('')
    expect((await readdir(directory)).some(name => name.endsWith('.lock'))).toBe(false)
  } finally { process.stderr.write = originalWrite; io.close(); setup.renderer.destroy(); await rm(directory, { recursive: true, force: true }) }
})

test('native fresh startup lets an environment key open the model picker directly', async () => {
  const { parseModelCatalog } = await import('../src/providers/models.js')
  const directory = await mkdtemp(join(tmpdir(), 'vivi-native-automatic-setup-'))
  const setup = await createTestRenderer({ width: 100, height: 30, kittyKeyboard: true,
    exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
  const io = new OpenTuiIO(setup.renderer), ready = observeUI(io)
  dismissControlOutput(io, setup)
  let running: Promise<number> | undefined
  let catalogs = 0, turns = 0
  try {
    running = main(['--no-workspace'], { VIVI_SESSION_DIR: directory, OPENAI_API_KEY: 'offline-native-key' }, {
      tuiIO: io,
      credentials: { status: async () => ({ available: false, label: 'Offline vault' }),
        load: async () => { throw new Error('Environment key must take precedence') },
        save: async () => { throw new Error('Model selection must not save an environment key') } },
      catalog: { list: async provider => {
        catalogs++
        return { state: 'fresh', models: parseModelCatalog(provider, { data: [{ id: 'gpt-5.1' }] }) }
      } },
      providerFactory: (_session, options) => {
        expect(options.enableNotes).toBe(true); expect(options.enableMemory).toBe(false)
        return { generate: async input => {
          turns++; expect(input.tools.some(tool => tool.name === 'note_set')).toBe(true)
          return { content: 'Model selection ready', toolCalls: [] }
        } }
      }
    })
    await ready(state => state.kind === 'composer')
    await setup.waitForFrame(frame => frame.includes('What would you like to work on?'))
    expect(catalogs).toBe(0)
    await setup.mockInput.typeText('/models')
    setup.mockInput.pressEnter()
    await controlInputReady(io, setup)
    expect(setup.captureCharFrame()).toContain('Models · all available providers')
    expect(setup.captureCharFrame()).toContain('gpt-5.1')
    const afterModel = ready.nextComposer()
    setup.mockInput.pressEnter()
    await afterModel
    await setup.waitForFrame(frame => frame.includes('openai · gpt-5.1') && frame.includes('/ menu'))
    expect((setup.renderer.root.findDescendantById('vivi-composer') as TextareaRenderable).plainText).toBe('')
    const afterSend = ready.nextComposer()
    await setup.mockInput.typeText('Hello'); setup.mockInput.pressEnter(); await afterSend
    await setup.waitForFrame(frame => frame.includes('Model selection ready'))
    expect(catalogs).toBe(1); expect(turns).toBe(1)
    expect(setup.captureCharFrame()).not.toContain('offline-native-key')
    await setup.mockInput.typeText('/exit'); setup.mockInput.pressEnter()
    expect(await running).toBe(0)
    const defaults = await new PreferenceStore(directory).load()
    expect(defaults?.model).toBe('gpt-5.1'); expect(defaults?.enableMemory).toBe(false)
    expect((await readdir(directory)).some(name => name.endsWith('.lock'))).toBe(false)
  } finally { io.close(); await running; setup.renderer.destroy(); await rm(directory, { recursive: true, force: true }) }
}, 10000)

test('native login cancels cleanly and saves a masked key before model selection', async () => {
  const { parseModelCatalog } = await import('../src/providers/models.js')
  const directory = await mkdtemp(join(tmpdir(), 'vivi-native-provider-'))
  const setup = await createTestRenderer({ width: 100, height: 32, kittyKeyboard: true,
    exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
  const io = new OpenTuiIO(setup.renderer)
  const ready = observeUI(io)
  dismissControlOutput(io, setup)
  const vault = new Map<string, string>()
  const key = 'fake-native-key-never-network'
  let running: Promise<number> | undefined
  try {
    running = main([], { VIVI_SESSION_DIR: directory }, { tuiIO: io,
      credentials: { status: async () => ({ available: true, label: 'Fake secure vault' }), load: async provider => vault.get(provider),
        save: async (provider, value) => { vault.set(provider, value) } },
      catalog: { list: async provider => ({ state: 'fresh', models: parseModelCatalog(provider, { data: [{ id: 'gpt-5.1' }] }) }) },
      providerFactory: (session, options, env) => {
        expect(env.OPENAI_API_KEY).toBe(key)
        expect(options.enableTools).toBe(true)
        return { generate: async input => {
          expect(input.tools.some(tool => tool.name === 'note_set')).toBe(true)
          expect(input.tools.some(tool => tool.name === 'fetch_url')).toBe(true)
          expect(input.tools.some(tool => tool.name === 'read_skill')).toBe(true)
          expect(input.tools.some(tool => tool.name === 'save_skill')).toBe(false)
          expect(input.tools.some(tool => tool.name === 'workspace_glob')).toBe(true)
          return { content: `${session.reasoning} response`, toolCalls: [] }
        } }
      }
    })
    await ready(state => state.kind === 'composer')
    await setup.waitForFrame(frame => frame.includes('What would you like to work on?'))
    expect((setup.renderer.root.findDescendantById('vivi-composer') as TextareaRenderable).plainText).toBe('')
    await setup.mockInput.typeText('/logi')
    await setup.waitForFrame(frame => frame.includes('Commands') && frame.includes('/login'))
    setup.mockInput.pressTab()
    setup.mockInput.pressEnter()
    await setup.waitForFrame(frame => frame.includes('Log in to a provider') && frame.includes('OpenAI'))
    await modalInputReady(setup, 'Log in to a provider')
    const afterProviderCancel = ready.nextComposer()
    setup.mockInput.pressEscape()
    await afterProviderCancel
    await setup.waitForFrame(frame => frame.includes('/ menu') && !frame.includes('Log in to a provider'))
    await setup.mockInput.typeText('/login')
    setup.mockInput.pressEnter()
    await setup.waitForFrame(frame => frame.includes('Log in to a provider') && frame.includes('OpenAI'))
    await modalInputReady(setup, 'Log in to a provider')
    setup.mockInput.pressArrow('down')
    setup.mockInput.pressEnter()
    await setup.waitForFrame(frame => frame.includes('API key') && frame.includes('Input hidden'))
    await setup.mockInput.pasteBracketedText(key)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).not.toContain(key)
    expect(setup.captureCharFrame()).toContain('•')
    const afterLogin = ready.nextComposer()
    setup.mockInput.pressEnter()
    await afterLogin
    expect(vault.get('openai')).toBe(key)
    await setup.mockInput.typeText('/models')
    setup.mockInput.pressEnter()
    await setup.waitForFrame(frame => frame.includes('Models · all available providers') && frame.includes('gpt-5.1'))
    await modalInputReady(setup)
    const afterModel = ready.nextComposer()
    setup.mockInput.pressEnter()
    await afterModel
    await setup.waitForFrame(frame => frame.includes('openai · gpt-5.1') && frame.includes('/ menu') && !frame.includes('Models ·'))
    expect(vault.get('openai')).toBe(key)
    await setup.mockInput.typeText('/effort')
    setup.mockInput.pressEnter()
    await setup.waitForFrame(frame => frame.includes('Reasoning effort'))
    await modalInputReady(setup)
    const afterEffortCancel = ready.nextComposer()
    setup.mockInput.pressEscape()
    await afterEffortCancel
    await setup.waitForFrame(frame => !frame.includes('Reasoning effort'))
    await setup.mockInput.typeText('/effort')
    setup.mockInput.pressEnter()
    await setup.waitForFrame(frame => frame.includes('Reasoning effort'))
    await modalInputReady(setup)
    for (let index = 0; index < 4; index++) setup.mockInput.pressArrow('down')
    const afterEffort = ready.nextComposer()
    setup.mockInput.pressEnter()
    await afterEffort
    await setup.waitForFrame(frame => frame.includes('high') && !frame.includes('Reasoning effort'))
    const afterSend = ready.nextComposer()
    await setup.mockInput.typeText('Hello')
    setup.mockInput.pressEnter()
    await afterSend
    await setup.waitForFrame(frame => frame.includes('high response'))
    expect(setup.captureCharFrame()).not.toContain(key)
    await setup.mockInput.typeText('/exit')
    setup.mockInput.pressEnter()
    expect(await running).toBe(0)
    const { readFile } = await import('node:fs/promises')
    const inspectFiles = async (path: string): Promise<void> => {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        const file = join(path, entry.name)
        if (entry.isDirectory()) await inspectFiles(file)
        else expect(await readFile(file, 'utf8')).not.toContain(key)
      }
    }
    await inspectFiles(directory)
    expect(JSON.parse(await readFile(join(directory, 'preferences.json'), 'utf8')).reasoning).toBe('high')
  } finally { io.close(); await running; setup.renderer.destroy(); await rm(directory, { recursive: true, force: true }) }
}, 15000)

function nativeCatalogModel(id: string, name = id): ModelEntry {
  return { id, name, conversation: 'supported', tools: 'unsupported', streaming: 'supported',
    reasoning: 'unsupported', efforts: [], reasoningMandatory: false, source: 'Native fake catalog' }
}

/** Synthetic metadata and providers keep these native integration tests entirely offline. */
async function nativeCatalogApplication(provider: CliProviderName, catalog: Catalog) {
  const directory = await mkdtemp(join(tmpdir(), `vivi-native-${provider}-catalog-`))
  const setup = await createTestRenderer({ width: 110, height: 32, kittyKeyboard: true,
    exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
  const io = new OpenTuiIO(setup.renderer)
  const ready = observeUI(io, setup)
  dismissControlOutput(io, setup)
  const preferences = new PreferenceStore(directory)
  const defaults: TuiPreferences = { schemaVersion: 1, provider, model: 'saved-default-model', reasoning: 'default',
    reasoningCapabilities: [], enableTools: false, enableNotes: false, enableMemory: false, stream: true, maxRounds: 25 }
  await preferences.save(defaults)
  let current: CliSession | undefined
  const setSession = io.setSession.bind(io)
  io.setSession = session => { current = structuredClone(session); setSession(session) }
  const sessions: { id: string; provider: CliProviderName; model: string }[] = []
  const requests: { sessionId: string; model: string; prompt: unknown }[] = []
  const running = main([], { VIVI_SESSION_DIR: directory,
    [provider === 'openai' ? 'OPENAI_API_KEY' : 'OPENROUTER_API_KEY']: 'offline-catalog-key' }, { tuiIO: io, catalog,
    credentials: { status: async () => ({ available: false, label: 'Fake vault' }), load: async () => undefined,
      save: async () => { throw new Error('Catalog tests must not save credentials') } },
    providerFactory: (session, _options, env) => {
      expect(env.OPENAI_API_KEY).toBe(provider === 'openai' ? 'offline-catalog-key' : undefined)
      expect(env.OPENROUTER_API_KEY).toBe(provider === 'openrouter' ? 'offline-catalog-key' : undefined)
      sessions.push({ id: session.id, provider: session.provider, model: session.model })
      return { generate: async input => {
        expect(input.tools).toEqual([])
        requests.push({ sessionId: session.id, model: session.model, prompt: input.messages.at(-1)?.content })
        return { content: 'Native catalog answer', toolCalls: [] }
      } }
    }
  })
  const composer = (): TextareaRenderable => (setup.renderer.root.findDescendantById('vivi-control-query') ??
    setup.renderer.root.findDescendantById('vivi-composer')) as TextareaRenderable
  const session = (): CliSession => {
    if (!current) throw new Error('Native catalog application has not opened its session')
    return current
  }
  const openModels = async (): Promise<void> => {
    await setup.mockInput.typeText('/models')
    setup.mockInput.pressEnter()
    await setup.waitForFrame(frame => frame.includes('Models · all available providers') && frame.includes('Search models…'))
    await controlInputReady(io, setup)
  }
  const chat = async (text: string): Promise<void> => {
    expect(composer().plainText).toBe('')
    const afterSend = ready.nextComposer(`${provider}: chat response for ${JSON.stringify(text)}`)
    await setup.mockInput.typeText(text)
    setup.mockInput.pressEnter()
    await afterSend
    await setup.waitForFrame(frame => frame.includes('Native catalog answer') && frame.includes('/ menu'))
    expect(requests.at(-1)?.prompt).toBe(text)
    expect(composer().plainText).toBe('')
  }
  const close = async (): Promise<void> => {
    io.close()
    try { expect(await running).toBe(0) }
    finally { setup.renderer.destroy(); await rm(directory, { recursive: true, force: true }) }
  }
  try {
    await ready(state => state.kind === 'composer', `${provider}: initial composer`)
    await setup.waitForFrame(frame => frame.includes(`${provider} · saved-default-model`) && frame.includes('/ menu'))
  } catch (error) { await close(); throw error }
  return { directory, setup, io, ready, preferences, defaults, sessions, requests, running, composer, session, openModels, chat, close }
}

for (const provider of ['openai', 'openrouter'] as const) {
  test(`native ${provider} live catalog search selects exact IDs by identifier, display name and provider beyond 250 rows`, async () => {
    const byId = nativeCatalogModel('zz-lab/aurora-4096:preview', 'Orchid Identifier Match')
    const byName = nativeCatalogModel('zz-lab/quartz-4097:preview', 'Cobalt Semantic Search')
    const byProvider = nativeCatalogModel('zz-lab/zircon-4098:preview', 'Copper Gateway Search')
    const models = [nativeCatalogModel('saved-default-model'),
      ...Array.from({ length: 4096 }, (_, index) => nativeCatalogModel(`fixture-model-${String(index).padStart(4, '0')}`)),
      byId, byName, byProvider]
    let catalogCalls = 0
    const app = await nativeCatalogApplication(provider, { list: async (actualProvider, key) => {
      expect(actualProvider).toBe(provider)
      expect(key).toBe('offline-catalog-key')
      catalogCalls++
      return { state: 'fresh', models }
    } })
    try {
      expect(models.indexOf(byId)).toBeGreaterThan(4000)
      const selections = [
        { query: 'ZZ LAB AURORA 4096 PREVIEW', model: byId },
        { query: 'COBALT / SEMANTIC', model: byName },
        { query: `${provider.toUpperCase()} COPPER`, model: byProvider }
      ]
      for (const [index, { query, model }] of selections.entries()) {
        const previousId = app.session().id
        await app.openModels()
        expect(app.composer().plainText).toBe('')
        if (index === 0) expect(app.setup.captureCharFrame()).not.toContain(byId.id)
        if (index === 2) {
          const wrongProvider = provider === 'openai' ? 'openrouter' : 'openai'
          await app.setup.mockInput.typeText(`${wrongProvider} COPPER`)
          await app.setup.waitForFrame(frame => frame.includes('No matching models'))
          app.setup.mockInput.pressEnter()
          await app.setup.renderOnce()
          expect(app.session().id).toBe(previousId)
          expect(app.composer().plainText).toBe(`${wrongProvider} COPPER`)
          app.setup.mockInput.pressKey('u', { ctrl: true })
          expect(app.composer().plainText).toBe('')
        }
        await app.setup.mockInput.typeText(query)
        await app.setup.waitForFrame(frame => frame.includes(model.id))
        expect(app.composer().plainText).toBe(query)
        const afterModel = app.ready.nextComposer(`${provider}: composer after model selection`)
        app.setup.mockInput.pressEnter()
        await afterModel
        await app.setup.waitForFrame(frame => frame.includes(`${provider} · ${model.id}`) && !frame.includes('Models ·'))
        expect(app.session().id).not.toBe(previousId)
        expect(app.session().model).toBe(model.id)
        expect(app.session().history).toEqual([])
        expect(await app.preferences.load()).toEqual({ ...app.defaults, model: model.id })
        expect(app.composer().plainText).toBe('')
        expect(app.setup.renderer.root.findDescendantById('vivi-completions')!.visible).toBe(false)
        await app.chat(`clean chat after ${index + 1}`)
        expect(app.requests.at(-1)).toEqual({ sessionId: app.session().id, model: model.id, prompt: `clean chat after ${index + 1}` })
      }
      // OpenRouter verifies its saved model before the three explicit picker reads.
      expect(catalogCalls).toBe(provider === 'openrouter' ? 4 : 3)
      expect(app.sessions.map(session => session.model)).toEqual(['saved-default-model', byId.id, byName.id, byProvider.id])
      await app.setup.mockInput.typeText('/exit')
      app.setup.mockInput.pressEnter()
      expect(await app.running).toBe(0)
    } finally { await app.close() }
  }, 20000)

  test(`native ${provider} search cancellation preserves session/defaults and refresh preserves the live query`, async () => {
    const fillers = Array.from({ length: 3072 }, (_, index) => nativeCatalogModel(`fixture-model-${String(index).padStart(4, '0')}`))
    const original = nativeCatalogModel('zz-lab/cedar-3072:preview', 'Original Cedar Catalog')
    const refreshed = nativeCatalogModel('zz-lab/aurora-3073:latest', 'Refreshed Aurora Catalog')
    const calls: { provider: CliProviderName; refresh: boolean }[] = []
    const app = await nativeCatalogApplication(provider, { list: async (actualProvider, key, _signal, refresh = false) => {
      expect(actualProvider).toBe(provider)
      expect(key).toBe('offline-catalog-key')
      calls.push({ provider: actualProvider, refresh })
      return { state: refresh ? 'fresh' : 'cached', models: [nativeCatalogModel('saved-default-model'), ...fillers,
        refresh ? refreshed : original] }
    } })
    try {
      await app.chat('before cancelled model search')
      const originalSession = structuredClone(app.session())
      for (const query of ['CEDAR ORIGINAL', 'catalog-that-does-not-exist']) {
        await app.openModels()
        await app.setup.mockInput.typeText(query)
        await app.setup.renderOnce()
        const afterCancel = app.ready.nextComposer(`${provider}: composer after search cancellation`)
        app.setup.mockInput.pressEscape()
        await afterCancel
        await app.setup.waitForFrame(frame => frame.includes('/ menu') && !frame.includes('Models ·'))
        expect(app.session()).toEqual(originalSession)
        expect(await app.preferences.load()).toEqual(app.defaults)
        expect(await new FileSessionStore(app.directory).load(originalSession.id)).toEqual(originalSession)
        expect(app.sessions).toHaveLength(1)
        expect(app.composer().plainText).toBe('')
      }
      await app.chat('clean chat after cancellation')
      expect(app.session().id).toBe(originalSession.id)
      expect(app.session().history.map(message => message.content)).toEqual([
        'before cancelled model search', 'Native catalog answer', 'clean chat after cancellation', 'Native catalog answer'
      ])
      await app.openModels()
      const query = 'REFRESHED AURORA'
      await app.setup.mockInput.typeText(query)
      await app.setup.waitForFrame(frame => frame.includes('No matching models'))
      app.setup.mockInput.pressKey('r', { ctrl: true })
      await app.setup.waitForFrame(frame => frame.includes('Models ·') && frame.includes(refreshed.id))
      await controlInputReady(app.io, app.setup)
      expect(app.composer().plainText).toBe(query)
      expect(app.session().id).toBe(originalSession.id)
      expect(await app.preferences.load()).toEqual(app.defaults)
      expect(calls).toEqual([
        // OpenAI has documented local capabilities; OpenRouter verifies at startup.
        ...(provider === 'openrouter' ? [{ provider, refresh: false }] : []),
        { provider, refresh: false }, { provider, refresh: false }, { provider, refresh: false }, { provider, refresh: true }
      ])
      const afterModel = app.ready.nextComposer(`${provider}: composer after refreshed model selection`)
      app.setup.mockInput.pressEnter()
      await afterModel
      await app.setup.waitForFrame(frame => frame.includes(`${provider} · ${refreshed.id}`) && !frame.includes('Models ·'))
      expect(app.session().id).not.toBe(originalSession.id)
      expect(app.session().model).toBe(refreshed.id)
      expect(await app.preferences.load()).toEqual({ ...app.defaults, model: refreshed.id })
      expect(app.composer().plainText).toBe('')
      await app.chat('clean chat after refresh')
      expect(app.requests.at(-1)).toEqual({ sessionId: app.session().id, model: refreshed.id, prompt: 'clean chat after refresh' })
      const preserved = await new FileSessionStore(app.directory).load(originalSession.id)
      expect(preserved.model).toBe('saved-default-model')
      expect(preserved.history.map(message => message.content)).toEqual([
        'before cancelled model search', 'Native catalog answer', 'clean chat after cancellation', 'Native catalog answer'
      ])
      await app.setup.mockInput.typeText('/exit')
      app.setup.mockInput.pressEnter()
      expect(await app.running).toBe(0)
      expect((await readdir(app.directory)).some(name => name.endsWith('.lock'))).toBe(false)
    } finally { await app.close() }
  }, 20000)
}

test('native CLI keeps the canonical launch workspace visible through new conversations and transcript rebuilds', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vivi-native-workspace-'))
  const project = join(directory, 'project'), state = join(directory, 'state')
  await mkdir(project)
  const canonical = await realpath(project)
  const setup = await createTestRenderer({ width: 180, height: 30, kittyKeyboard: true,
    exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
  const io = new OpenTuiIO(setup.renderer), ready = observeUI(io)
  let running: Promise<number> | undefined, sessions = 0
  try {
    running = main(['--model', 'fixture', '--tools'], { VIVI_SESSION_DIR: state }, {
      tuiIO: io, launchDirectory: project,
      credentials: { status: async () => ({ available: false, label: 'Fixture' }), load: async () => undefined,
        save: async () => { throw new Error('No credential storage expected') } },
      providerFactory: (_session, options) => {
        sessions++; expect(options.workspace).toBe(project)
        return { generate: async () => { throw new Error('No provider turn expected') } }
      }
    })
    await ready(state => state.kind === 'composer')
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain(canonical.replace(homedir(), '~'))
    expect(setup.captureCharFrame()).not.toContain('Files read by tools are sent to the selected provider')
    expect(setup.captureCharFrame()).not.toContain('Approval mode:')
    expect(setup.captureCharFrame()).not.toContain('Ready')
    expect(setup.renderer.root.findDescendantById('vivi-transcript')!.getChildren()).toHaveLength(0)
    const details = ready.nextComposer()
    await setup.mockInput.typeText('/session'); setup.mockInput.pressEnter()
    await setup.waitForFrame(() => setup.renderer.root.findDescendantById('vivi-control-body')?.visible === true)
    await new Promise(resolve => setTimeout(resolve, 2)); await setup.renderOnce(); await setup.renderOnce()
    setup.mockInput.pressKey('end'); await setup.renderOnce()
    const detailsText = setup.renderer.root.findDescendantById('vivi-control-body')!.getChildren()
      .map(child => (child as TextRenderable).plainText ?? '').join('\n')
    expect(detailsText).toContain('Files read by tools are sent to the selected provider')
    expect(detailsText).toContain('Send is approval')
    setup.mockInput.pressEscape(); await details
    const next = ready.nextComposer()
    await setup.mockInput.typeText('/new'); setup.mockInput.pressEnter()
    await next; await setup.renderOnce()
    expect(sessions).toBe(2)
    expect(setup.captureCharFrame()).toContain(canonical.replace(homedir(), '~'))
    io.setDraft('openrouter')
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain(canonical.replace(homedir(), '~'))
    io.addSecrets(['project'])
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain('[REDACTED]')
    expect(setup.captureCharFrame()).not.toContain(canonical)
    io.setWorkspace()
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain('Workspace disabled')
    await setup.mockInput.typeText('/exit'); setup.mockInput.pressEnter()
    expect(await running).toBe(0)
  } finally {
    io.close(); await running?.catch(() => undefined); setup.renderer.destroy()
    await rm(directory, { recursive: true, force: true })
  }
})

test('native saved Auto mode opens a quiet composer and retains billing details in /session', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vivi-native-quiet-auto-'))
  const setup = await createTestRenderer({ width: 110, height: 36, kittyKeyboard: true,
    exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
  const io = new OpenTuiIO(setup.renderer), ready = observeUI(io)
  Object.defineProperty(io, 'canAutoReview', { value: true }) // Offline interactive fixture only.
  let running: Promise<number> | undefined
  try {
    await new PreferenceStore(directory).save({ schemaVersion: 1, provider: 'openai', model: 'gpt-5.1',
      reasoning: 'default', reasoningCapabilities: [], enableTools: true, enableNotes: false,
      enableMemory: false, stream: false, maxRounds: 7, mode: 'auto', reviewer: 'openai' })
    running = main(['--no-workspace'], { VIVI_SESSION_DIR: directory, OPENAI_API_KEY: 'offline-unused-fixture' }, {
      tuiIO: io,
      providerFactory: () => ({ generate: async () => { throw new Error('Startup must not call a provider') } }),
      decisionProviderFactory: () => { throw new Error('Startup must not call a reviewer') }
    })
    await ready(state => state.kind === 'composer'); await setup.renderOnce(); await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame.match(/Auto review/g)).toHaveLength(1)
    expect(frame).not.toContain('Manual')
    expect(frame).not.toContain('Approval mode:')
    expect(setup.renderer.root.findDescendantById('vivi-transcript')!.getChildren()).toHaveLength(0)
    await setup.mockInput.typeText('/session'); setup.mockInput.pressEnter()
    await setup.waitForFrame(() => setup.renderer.root.findDescendantById('vivi-control-body')?.visible === true)
    await new Promise(resolve => setTimeout(resolve, 2)); await setup.renderOnce(); await setup.renderOnce()
    setup.mockInput.pressKey('end'); await setup.renderOnce()
    const detailsText = setup.renderer.root.findDescendantById('vivi-control-body')!.getChildren()
      .map(child => (child as TextRenderable).plainText ?? '').join('\n')
    expect(detailsText).toContain('OpenAI reviews exact tool proposals')
    expect(detailsText).toContain('Review may incur extra API charges')
    const details = ready.nextComposer()
    setup.mockInput.pressEscape(); await details
    await setup.mockInput.typeText('/exit'); setup.mockInput.pressEnter()
    expect(await running).toBe(0)
  } finally {
    io.close(); await running?.catch(() => undefined); setup.renderer.destroy()
    await rm(directory, { recursive: true, force: true })
  }
})

test('native Menu and slash commands expose independent cancellable defaults', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vivi-native-navigation-'))
  const setup = await createTestRenderer({ width: 110, height: 36, kittyKeyboard: true,
    exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
  const io = new OpenTuiIO(setup.renderer), ready = observeUI(io)
  dismissControlOutput(io, setup)
  type ChoicePhase = { title: string; names: string[]; values: unknown[]; initial: number; descriptions: (string | undefined)[] }
  const phases: ChoicePhase[] = []
  let wake: ((phase: ChoicePhase) => void) | undefined
  const nextChoice = (): Promise<ChoicePhase> => phases.length ? Promise.resolve(phases.shift()!) : new Promise((resolve, reject) => {
    const timer = setTimeout(() => { wake = undefined; reject(new Error('Navigation choice did not open')) }, 5000)
    wake = phase => { clearTimeout(timer); resolve(phase) }
  })
  const originalChoose = io.choose.bind(io)
  io.choose = (title, choices, initial = 0) => {
    const response = originalChoose(title, choices, initial)
    const phase = { title, names: choices.map(choice => choice.name), values: choices.map(choice => choice.value),
      descriptions: choices.map(choice => choice.description), initial }
    if (wake) { const finish = wake; wake = undefined; finish(phase) } else phases.push(phase)
    return response
  }
  const frame = async (): Promise<string> => { await setup.renderOnce(); await setup.renderOnce(); return setup.captureCharFrame() }
  const click = async (id: string): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, 2))
    await frame()
    const node = setup.renderer.root.findDescendantById(id)
    if (!node) throw new Error(`Missing navigation control ${id}`)
    await setup.mockMouse.click(node.x + 1, node.y)
  }
  const keyboardChoice = async (phase: ChoicePhase, value: unknown): Promise<void> => {
    const index = phase.values.indexOf(value); expect(index).toBeGreaterThanOrEqual(0)
    await modalInputReady(setup, phase.title === 'Conversation actions' ? undefined : phase.title)
    await frame()
    for (let offset = phase.initial; offset !== index; offset += index > phase.initial ? 1 : -1) {
      setup.mockInput.pressArrow(index > phase.initial ? 'down' : 'up')
    }
    setup.mockInput.pressEnter()
  }
  const mouseChoice = async (index: number): Promise<void> => {
    await modalInputReady(setup)
    await frame()
    const node = setup.renderer.root.findDescendantById('vivi-control-picker') as SelectRenderable
    const row = index * (node.showDescription ? 2 : 1)
    expect(row).toBeLessThan(node.height)
    await setup.mockMouse.click(node.x + 3, node.y + row)
  }
  const saved = { schemaVersion: 1 as const, provider: 'openai' as const, model: 'gpt-5.1', reasoning: 'default',
    reasoningCapabilities: [] as TuiPreferences['reasoningCapabilities'], stream: false, enableTools: true,
    enableNotes: true, enableMemory: false, maxRounds: 7 }
  const launches: { notes: boolean; memory: boolean }[] = [], ids: string[] = []
  let running: Promise<number> | undefined
  try {
    await new PreferenceStore(directory).save(saved)
    running = main(['--no-workspace'], { VIVI_SESSION_DIR: directory }, { tuiIO: io,
      credentials: { status: async () => ({ available: false, label: 'Offline vault' }),
        load: async () => undefined, save: async () => { throw new Error('Navigation cannot save a key') } },
      catalog: { list: async () => { throw new Error('Unrelated defaults cannot load models') } },
      providerFactory: (session, options) => {
        launches.push({ notes: options.enableNotes, memory: options.enableMemory }); ids.push(session.id)
        return { generate: async () => { throw new Error('Navigation cannot call the model') } }
      } })
    await ready(state => state.kind === 'composer')
    await frame()
    expect(setup.renderer.root.findDescendantById('vivi-action-settings')).toBeUndefined()
    expect(setup.renderer.root.findDescendantById('vivi-action-menu')?.visible).toBe(true)
    for (const action of ['models', 'effort', 'mode', 'memories', 'skills']) {
      expect(setup.renderer.root.findDescendantById(`vivi-action-${action}`)).toBeUndefined()
    }

    // The legacy command opens Menu and repeated Escape returns to this same composer.
    for (let count = 0; count < 2; count++) {
      await setup.mockInput.typeText('/settings'); setup.mockInput.pressEnter()
      const menu = await nextChoice()
      expect(menu.title).toBe('Conversation actions')
      expect(menu.values).not.toContain('/settings')
      expect(menu.names).not.toContain('Future defaults')
      const afterCancel = ready.nextComposer(); setup.mockInput.pressEscape(); await afterCancel
    }
    expect((await new PreferenceStore(directory).load())?.enableNotes).toBe(true)

    // Mouse Menu → keyboard Session notes is one independent picker; Back saves nothing.
    await click('vivi-action-menu')
    const menu = await nextChoice()
    expect(menu.values).toContain('/login'); expect(menu.values).toContain('/logout'); expect(menu.values).toContain('/models'); expect(menu.values).toContain('/effort')
    expect(menu.values).toContain('/memories'); expect(menu.values).toContain('/skills'); expect(menu.values).toContain('/session')
    await keyboardChoice(menu, '/notes')
    const notes = await nextChoice()
    expect(notes.title).toBe('Session notes · new-conversation default')
    const afterNotesCancel = ready.nextComposer(); await click('vivi-control-back')
    expect((await nextChoice()).title).toBe('Conversation actions')
    setup.mockInput.pressEscape(); await afterNotesCancel
    expect((await new PreferenceStore(directory).load())?.enableNotes).toBe(true)

    // Keyboard completion reaches the same picker directly and affects only future sessions.
    await setup.mockInput.typeText('/not'); setup.mockInput.pressTab()
    expect((setup.renderer.root.findDescendantById('vivi-composer') as TextareaRenderable).plainText).toBe('/notes')
    setup.mockInput.pressEnter()
    const directNotes = await nextChoice()
    expect(directNotes.title).toBe(notes.title)
    const afterNotes = ready.nextComposer(); await keyboardChoice(directNotes, false); await afterNotes
    expect((await new PreferenceStore(directory).load())?.enableNotes).toBe(false)
    expect(launches).toEqual([{ notes: true, memory: false }])

    // Memory owns its future-launch default. Cancelling and revisiting never toggles this launch.
    await setup.mockInput.typeText('/memories'); setup.mockInput.pressEnter()
    const memories = await nextChoice()
    expect(memories.title).toBe('Persistent memories · disabled for this launch')
    const defaultIndex = memories.values.indexOf('default')
    await mouseChoice(defaultIndex)
    const cancelledDefault = await nextChoice()
    expect(cancelledDefault.title).toBe('Persistent memory default · future launches')
    expect(cancelledDefault.descriptions[1]).toContain('plaintext')
    setup.mockInput.pressEscape()
    const unchanged = await nextChoice()
    expect(unchanged.title).toBe(memories.title)
    expect((await new PreferenceStore(directory).load())?.enableMemory).toBe(false)
    await mouseChoice(defaultIndex)
    const memoryDefault = await nextChoice()
    await keyboardChoice(memoryDefault, true)
    const updated = await nextChoice()
    expect(updated.title).toBe(memories.title)
    expect(updated.descriptions[defaultIndex]).toContain('enabled by default')
    const afterMemory = ready.nextComposer(); await mouseChoice(0); await afterMemory
    expect((await new PreferenceStore(directory).load())?.enableMemory).toBe(true)
    expect(launches).toHaveLength(1)
    expect(phases).toEqual([])

    const afterNew = ready.nextComposer()
    await setup.mockInput.typeText('/new'); setup.mockInput.pressEnter(); await afterNew
    expect(launches).toEqual([{ notes: true, memory: false }, { notes: false, memory: false }])
    expect(ids[1]).not.toBe(ids[0])
    const defaults = await new PreferenceStore(directory).load()
    expect(defaults?.stream).toBe(false); expect(defaults?.maxRounds).toBe(7)
    await setup.mockInput.typeText('/exit'); setup.mockInput.pressEnter()
    expect(await running).toBe(0)
  } finally { io.close(); await running; setup.renderer.destroy(); await rm(directory, { recursive: true, force: true }) }
}, 15000)
