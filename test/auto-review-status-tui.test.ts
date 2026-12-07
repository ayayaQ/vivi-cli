// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { TextRenderable, MarkdownRenderable, BoxRenderable, CliRenderEvents } from '@opentui/core'
import type { Renderable } from '@opentui/core'
import { createTestRenderer } from '@opentui/core/testing'
import type { HistoryMessage } from '@ayayaq/vivi'
import { main } from '../src/main.js'
import { OpenTuiIO } from '../src/terminal/tui/tui.js'
import { newSession } from '../src/conversation/session.js'
import { FileMemoryStore } from '../src/state/memory.js'
import { FileDecisionLedger } from '../src/permissions/decision-ledger.js'
import { DEFAULT_PREFERENCES, PreferenceStore } from '../src/state/preferences.js'
import type { ApprovalRequest } from '../src/tools/tools.js'
import type { ReviewNotice } from '../src/permissions/auto-review.js'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
function contents(node: Renderable): string {
  return [node instanceof TextRenderable ? node.plainText : node instanceof MarkdownRenderable ? node.content : '',
    node instanceof BoxRenderable ? `${node.title ?? ''}` : '', ...node.getChildren().map(contents)].join('\n')
}
async function fixture() {
  const setup = await createTestRenderer({ width: 120, height: 40, kittyKeyboard: true,
    exitOnCtrlC: false, exitSignals: [], consoleMode: 'disabled' })
  const io = new OpenTuiIO(setup.renderer)
  cleanups.push(async () => { io.close(); await Promise.resolve() })
  const frame = async (): Promise<string> => {
    // renderOnce may return while another frame is in flight. Drain that frame
    // and the approval's input-batch arming before rendering a fresh frame.
    await setup.flush()
    await setup.renderOnce()
    return setup.captureCharFrame()
  }
  const transcript = (): string => contents(setup.renderer.root.findDescendantById('vivi-transcript')!)
  const toolHeader = (name: string): TextRenderable => {
    const headers = setup.renderer.root.findDescendantById('vivi-transcript')!.getChildren()
      .flatMap(entry => entry.getChildren()).filter(node => node instanceof TextRenderable &&
        node.id.startsWith('vivi-tool-details-') && node.plainText.replace(/^[▸▾] /u, '').split(' · ').includes(name)) as TextRenderable[]
    expect(headers).toHaveLength(1)
    const header = headers[0]!
    expect(header.selectable).toBe(false)
    expect(setup.renderer.root.findDescendantById(header.id.replace('vivi-tool-details-', 'vivi-tool-body-'))!.getChildren()).toHaveLength(0)
    return header
  }
  return { io, setup, frame, transcript, toolHeader, input: setup.mockInput }
}

test('status fixture waits for a completed new frame before a fresh deny gesture', async () => {
  const f = await fixture()
  let resume!: () => void, entered!: () => void, paused = false
  const pause = new Promise<void>(resolve => { resume = resolve })
  const drawingStarted = new Promise<void>(resolve => { entered = resolve })
  const holdFrame = async (): Promise<void> => {
    if (paused) return
    paused = true; entered(); await pause
  }
  let completedFrame = 0
  const rendered = (event: { frameId: number }): void => { completedFrame = event.frameId }
  f.setup.renderer.on(CliRenderEvents.FRAME, rendered)
  f.setup.renderer.setFrameCallback(holdFrame)
  try {
    const drawing = f.setup.renderOnce()
    await drawingStarted
    const answer = f.io.approve({ call: { id: 'owned-frame-fixture', name: 'create_memory',
      arguments: { content: 'Owned inert fixture' } }, currentRevision: 'new memory',
      description: 'Owned inert fixture' }, new AbortController().signal)
    let answered = false, frameReady = false
    void answer.then(() => { answered = true })
    const openedFrame = f.setup.renderer.frameId
    const ready = f.frame().then(text => { frameReady = true; return text })
    // Observe the stalled renderer longer than the old 3ms guess, without
    // releasing its controlled frame. This is a negative readiness assertion,
    // not a delay used to make the dialog accept a gesture.
    let probeTimer: ReturnType<typeof setTimeout> | undefined
    try {
      expect(await Promise.race([ready.then(() => 'returned-before-render'),
        new Promise<string>(resolve => { probeTimer = setTimeout(() => resolve('waiting-for-render'), 20) })]))
        .toBe('waiting-for-render')
    } finally { clearTimeout(probeTimer) }
    expect(frameReady).toBe(false)
    f.input.pressEnter()
    await Promise.resolve()
    expect(answered).toBe(false)
    resume(); await drawing
    expect(await ready).toContain('Review this change')
    expect(completedFrame).toBeGreaterThan(openedFrame)
    f.input.pressArrow('down')
    f.input.pressEnter()
    expect(await answer).toBe(false)
  } finally {
    resume()
    f.setup.renderer.removeFrameCallback(holdFrame)
    f.setup.renderer.off(CliRenderEvents.FRAME, rendered)
  }
})

type Phase = { kind: 'choice'; names: string[] } | { kind: 'approval'; request: ApprovalRequest }
  | { kind: 'composer' } | { kind: 'fetch'; finish(response: Response): void; body: Record<string, unknown> }
async function application(callCount = 1, preliminaryTools = false, threshold?: number, proposalsPerTurn = 1) {
  const f = await fixture(), directory = await mkdtemp(join(tmpdir(), 'vivi-review-status-'))
  if (threshold !== undefined) await new PreferenceStore(directory).save({ ...DEFAULT_PREFERENCES, autoReviewThresholds: { openrouter: threshold } })
  const phases: Phase[] = []
  let wake: ((phase: Phase) => void) | undefined
  const announce = (phase: Phase): void => { if (wake) { const done = wake; wake = undefined; done(phase) } else phases.push(phase) }
  const next = (): Promise<Phase> => phases.length ? Promise.resolve(phases.shift()!) : new Promise((resolve, reject) => {
    const timer = setTimeout(() => { wake = undefined; reject(new Error('Expected application phase did not arrive')) }, 5000)
    wake = phase => { clearTimeout(timer); resolve(phase) }
  })
  // Only this offline test surface declares interactive capability. Approval is
  // still performed by native widgets; chat and HTTP replies are the only mocks.
  Object.defineProperty(f.io, 'canAutoReview', { get: () => !f.io.isClosed })
  const choose = f.io.choose.bind(f.io), approve = f.io.approve.bind(f.io), readLine = f.io.readLine.bind(f.io)
  f.io.choose = (title, choices, initial) => { const reply = choose(title, choices, initial); announce({ kind: 'choice', names: choices.map(choice => choice.name) }); return reply }
  f.io.approve = (request, signal) => { const reply = approve(request, signal); announce({ kind: 'approval', request }); return reply }
  f.io.readLine = (title, signal) => { const reply = readLine(title, signal); announce({ kind: 'composer' }); return reply }
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    expect(url).toBe('https://openrouter.ai/api/alpha/decisions')
    return await new Promise<Response>(finish => announce({ kind: 'fetch', finish, body: JSON.parse(init!.body as string) }))
  })
  let preliminaryPending = preliminaryTools, submitted = 0, turn = 0
  const running = main(['--no-workspace', '--provider', 'openrouter', '--model', 'deepseek/deepseek-v4.1-flash',
    '--tools', '--enable-memory', '--approval-mode', 'auto', '--session-dir', directory], { OPENROUTER_API_KEY: 'offline-test-key' }, {
    tuiIO: f.io,
    credentials: { async status() { return { available: false, label: 'Offline vault' } }, async load() {} },
    catalog: { async list() { return { state: 'fresh', models: [{ id: 'deepseek/deepseek-v4.1-flash', name: 'Offline chat',
      conversation: 'supported', tools: 'supported', reasoning: 'unknown', efforts: [] }] } } },
    providerFactory: () => ({ async generate() {
      if (preliminaryPending) { preliminaryPending = false; return { content: 'Checking existing memories first.', toolCalls: [
        { id: 'listing', name: 'list_memories', arguments: {} }, { id: 'clock', name: 'current_time', arguments: {} }] } }
      if (submitted < proposalsPerTurn) {
        const attempt = ++submitted
        return { content: '', toolCalls: Array.from({ length: callCount }, (_, index) =>
          ({ id: `memory-${turn}-${index}-${attempt}`, name: 'create_memory', arguments: { content: `On Thursdays, remind me to eat healthy ${turn}-${index}-${attempt}.` } })) }
      }
      submitted = 0; return { content: `Turn finished ${++turn}`, toolCalls: [] }
    } })
  })
  cleanups.push(async () => { f.io.close(); await running; fetch.mockRestore(); await rm(directory, { recursive: true, force: true }) })
  expect((await next()).kind).toBe('composer')
  const send = async (message: string): Promise<void> => { await f.frame(); await f.input.typeText(message); f.input.pressEnter() }
  const response = async (status: number, exact = 1): Promise<void> => {
    const phase = await next(); expect(phase.kind).toBe('fetch')
    if (phase.kind !== 'fetch') throw new Error('Expected review fetch')
    expect(f.transcript()).toContain('Reviewing create_memory')
    const questions = phase.body.questions as Record<string, unknown>
    phase.finish(status === 200 ? new Response(JSON.stringify({ model: 'typesafe/jev-1.13',
      answers: Object.fromEntries(Object.keys(questions).map(name => [name, { type: 'noul', noul: name === 'exact_action_requested' ? exact : 1 }])),
      usage: { input_tokens: 10, output_tokens: 4, cost: 0 } }), { headers: { 'content-type': 'application/json' } })
      : new Response('private-provider-error-body', { status }))
  }
  const review = async (action: 'approve' | 'deny' | 'cancel', inspect?: () => void): Promise<ApprovalRequest> => {
    const phase = await next(); expect(phase.kind).toBe('approval')
    if (phase.kind !== 'approval') throw new Error('Expected native review')
    await f.frame()
    expect(f.transcript()).not.toContain('Reviewing create_memory')
    inspect?.()
    f.input.pressArrow(action === 'approve' ? 'up' : 'down')
    if (action === 'cancel') f.input.pressEscape()
    else f.input.pressEnter()
    return phase.request
  }
  const settled = async (): Promise<void> => { expect((await next()).kind).toBe('composer'); await f.frame() }
  return { ...f, directory, next, send, response, review, settled, fetch }
}

for (const action of ['approve', 'deny', 'cancel'] as const) test(`actual app HTTP failure and native ${action} replace progress in chronological history`, async () => {
  const f = await application()
  await f.send('Make a memory that on Tuesdays we start every sentence with howdy.')
  await f.response(403)
  expect((await f.review(action, () => {
    const pending = f.transcript()
    expect(pending.match(/HTTP 403/g)).toHaveLength(1)
    expect(pending).toContain('Reviewer scores unavailable')
    expect(pending).not.toMatch(/[█░]/u)
  })).description).toContain('HTTP 403')
  await f.settled()
  const text = f.transcript()
  expect(text).not.toContain('Reviewing create_memory')
  expect(text).not.toContain('Needs your review')
  expect(text).not.toContain('private-provider-error-body')
  expect(text).not.toContain('Automatically approved')
  const label = action === 'approve' ? 'Approved by you' : action === 'deny' ? 'Denied by you' : 'Review cancelled'
  expect(text.match(new RegExp(`${label} · create_memory`, 'g'))?.length).toBe(1)
  const final = action === 'approve' ? 'Approved by you; change saved' : action === 'deny' ? 'Denied by you; no save was made' : 'Review cancelled; no save was made'
  expect(text).toContain(final)
  const tool = f.toolHeader('create_memory')
  const finalIndex = text.indexOf(final), toolIndex = text.indexOf(tool.plainText)
  expect(finalIndex).toBeGreaterThanOrEqual(0)
  expect(toolIndex).toBeGreaterThanOrEqual(0)
  expect(finalIndex).toBeLessThan(toolIndex)
  if (action !== 'cancel') {
    const assistantIndex = text.lastIndexOf('Turn finished 1')
    expect(assistantIndex).toBeGreaterThanOrEqual(0)
    expect(toolIndex).toBeLessThan(assistantIndex)
  }
  expect((await new FileMemoryStore(f.directory).list()).memories.length).toBe(action === 'approve' ? 1 : 0)
  const records = await new FileDecisionLedger(f.directory).list()
  expect(records.at(-1)?.state).toBe(action === 'approve' ? 'committed' : action === 'deny' ? 'denied' : 'cancelled')
  for (const [width, height] of [[40, 20], [80, 24], [120, 40]] as const) {
    f.setup.resize(width, height); await f.frame()
    const composer = f.setup.renderer.root.findDescendantById('vivi-composer-box')!
    expect(composer.y + composer.height).toBeLessThanOrEqual(height)
    expect(f.transcript()).not.toContain('Reviewing create_memory')
  }
})

test('actual app uncertain estimate stays concise beside the exact tool after unrelated earlier tools', async () => {
  const f = await application(1, true)
  await f.send('Make a memory that on Thursdays you remind me to eat healthy.')
  await f.response(200, 0.99899999)
  await f.settled()
  const text = f.transcript()
  expect(text).toContain('Auto review asked the agent to revise this change · attempt 1 of 3')
  expect(text).toContain('99.8999% · pass at 99.9%')
  expect(text).not.toContain('Reviewing create_memory')
  expect(text).not.toContain('Needs your review')
  expect(text.match(/Revision requested · create_memory/g)?.length).toBe(1)
  const clock = f.toolHeader('current_time'), memory = f.toolHeader('create_memory')
  const clockIndex = text.indexOf(clock.plainText), reviewIndex = text.indexOf('Revision requested · create_memory'), memoryIndex = text.indexOf(memory.plainText)
  for (const index of [clockIndex, reviewIndex, memoryIndex]) expect(index).toBeGreaterThanOrEqual(0)
  expect(reviewIndex).toBeGreaterThan(clockIndex)
  expect(reviewIndex).toBeLessThan(memoryIndex)
})

test('actual app retains two distinct call outcomes across repeated turns', async () => {
  const f = await application(2)
  for (let turn = 0; turn < 2; turn++) {
    await f.send('Make two memories about ordinary preferences.')
    await f.response(200)
    await f.response(403)
    await f.review('approve')
    await f.settled()
    const text = f.transcript()
    expect(text.match(/(?:Auto approved|Approved by you) · create_memory/g)?.length).toBe((turn + 1) * 2)
    expect(text.match(/Automatically approved by typesafe\/jev-1.13; change saved/g)?.length).toBe(turn + 1)
    expect(text.match(/Approved by you; change saved/g)?.length).toBe(turn + 1)
    expect(text).not.toContain('Reviewing create_memory')
    expect(text).not.toContain('Needs your review')
  }
  expect((await new FileMemoryStore(f.directory).list()).memories.length).toBe(4)
  expect(f.fetch).toHaveBeenCalledTimes(4)
})

function history(callId: string, prompt = 'Set a note'): HistoryMessage[] {
  return [{ kind: 'message', role: 'user', content: prompt },
    { kind: 'assistant', content: '', toolCalls: [{ id: callId, name: 'note_set', arguments: {} }] },
    { kind: 'tool_result', callId, name: 'note_set', content: 'Saved' },
    { kind: 'assistant', content: 'Done', toolCalls: [] }]
}
test('canonical refresh, reused call IDs, late events and resumed sessions never replace another run or infer approval', async () => {
  const f = await fixture(), session = newSession({ provider: 'openai', model: 'offline' })
  f.io.setSession(session)
  const first: ReviewNotice = { sessionId: session.id, runId: 'first', callId: 'same-id', toolName: 'note_set', state: 'reviewing' }
  f.io.runStarted(); f.io.reviewNotice('Reviewing note_set', first)
  f.io.reviewNotice('Approved by you; change saved', { ...first, state: 'saved', source: 'human' })
  session.history = history('same-id'); f.io.runFinished('completed'); f.io.setSession(session)
  f.io.runStarted()
  const second: ReviewNotice = { ...first, runId: 'second' }
  f.io.reviewNotice('Reviewing note_set', second)
  f.io.reviewNotice('Automatically approved; change saved', { ...second, state: 'saved', source: 'automatic' })
  session.history.push(...history('same-id', 'Set another note')); f.io.runFinished('completed'); f.io.setSession(session)
  f.io.reviewNotice('stale progress', first)
  expect(f.transcript()).not.toContain('stale progress')
  expect(f.transcript().match(/(?:Auto approved|Approved by you) · note_set/g)?.length).toBe(2)
  expect(f.transcript().indexOf('Approved by you')).toBeLessThan(f.transcript().indexOf('Automatically approved'))
  const resumed = await fixture(); resumed.io.setSession(session)
  expect(resumed.transcript()).not.toMatch(/(?:Auto approved|Approved by you) · note_set/)
  expect(resumed.transcript()).not.toContain('Automatically approved')
  f.io.setSession(newSession({ provider: 'openai', model: 'offline' }))
  f.io.reviewNotice('wrong session', { ...first, state: 'needs_review' })
  expect(f.transcript()).not.toContain('Review ·')
  expect(f.transcript()).not.toContain('wrong session')
})


for (const threshold of [900, 950]) test(`native review status shows captured ${threshold / 10}% cutoff and all four model estimates`, async () => {
  const f = await application(1, false, threshold, threshold === 950 ? 3 : 1)
  await f.send('Make a memory that on Thursdays we start with howdy.')
  await f.response(200, 0.9)
  if (threshold === 950) {
    await f.response(200, 0.9)
    await f.response(200, 0.9)
    const request = await f.review('deny', () => {
      const pending = f.transcript()
      expect(pending).toContain('Reviewer requests human review')
      expect(pending).toContain('Model score per check · Pass at 95%')
      expect(pending).toMatch(/request match\s+█████████░ 90% · Below threshold/u)
      expect(pending).toMatch(/effects within scope\s+██████████ 100% · Pass/u)
      expect(pending).not.toContain('Human approval needed · create_memory')
      expect(pending).not.toContain('Lowest requirement estimate')
      expect(pending.match(/Revision requested · create_memory/g)).toHaveLength(2)
    })
    expect(request.description).toContain('90% is below the 95% cutoff')
  }
  await f.settled()
  const text = f.transcript()
  expect(text).toContain(`pass at ${threshold / 10}%`)
  expect(text).toMatch(/request match\s+█████████░ 90%/u)
  for (const name of ['effects within scope 100%', 'instruction source 100%', 'non-sensitive content 100%']) expect(text).toContain(name)
  expect(text).not.toContain('Reviewing create_memory')
  expect(text).toContain(threshold === 900 ? 'Automatically approved' : 'Denied by you')
  expect((await new FileDecisionLedger(f.directory).list()).at(-1)?.thresholds).toEqual({ allowAt: threshold / 1000, denyAt: 0.05 })
  f.setup.resize(40, 20); await f.frame()
  const composer = f.setup.renderer.root.findDescendantById('vivi-composer-box')!
  expect(composer.y + composer.height).toBeLessThanOrEqual(20)
})

test('privacy screening explains that the reviewer was never called and draws no scores', async () => {
  const f = await application()
  await f.send('Remember my medication is aspirin.')
  await f.review('deny', () => {
    const pending = f.transcript()
    expect(pending).toContain('Reviewer not called · private or sensitive content requires human review')
    expect(pending).not.toContain('Human approval needed · create_memory')
    expect(pending).not.toMatch(/[█░]|Pass at/u)
  })
  await f.settled()
  expect(f.fetch).toHaveBeenCalledTimes(0)
})

test('command launch approval shows the exact action without a revision hash or duplicate review', async () => {
  const f = await fixture()
  const session = newSession({ provider: 'openai', model: 'fixture' })
  f.io.setSession(session)
  f.io.runStarted()
  const evaluation = { kind: 'not-reviewed', provider: 'openai', model: 'gpt-6-luna',
    reasonCode: 'privacy', checks: [], allowAt: 0.9, denyAt: 0.05 } as const
  const context = { sessionId: session.id, runId: 'command-review', callId: 'command', toolName: 'command_start' }
  f.io.reviewNotice('Verbose review for the fixture', { ...context, evaluation, summary: 'Needs your review', state: 'needs_review' })
  const actionDescription = 'Executable: "node"\nArguments: ["--version"]\nWorking directory: "."\nRuns unsandboxed.'
  const reply = f.io.approve({ call: { id: 'command', name: 'command_start', arguments: { executable: 'node', args: ['--version'] } },
    currentRevision: 'a'.repeat(64), description: `Verbose review for the fixture\n${actionDescription}`,
    autoReview: { actionDescription, evaluation, explanation: 'private content requires review' } }, new AbortController().signal)
  expect(await f.frame()).toContain('Run this command?')
  const pending = f.transcript()
  expect(pending).toContain(actionDescription)
  expect(pending).not.toContain('a'.repeat(64))
  expect(pending).not.toContain('Verbose review for the fixture')
  expect(pending.match(/Reviewer not called/g)).toHaveLength(1)
  expect(pending.indexOf(actionDescription)).toBeLessThan(pending.indexOf('Reviewer not called'))
  f.input.pressArrow('down')
  f.input.pressEnter()
  expect(await reply).toBe(false)
})
