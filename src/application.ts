// SPDX-License-Identifier: Apache-2.0
import { chooseSecureKey } from './providers/key-controls.js'
import { DEEPSEEK_WEB_DISCLOSURE } from './web/web-tools.js'
import type { CliWebConfiguration } from './web/web-tools.js'
import type { ModelProvider } from '@ayayaq/vivi'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { ReasoningEffort } from '@ayayaq/vivi/providers/openrouter'
import {
  API_KEY_PROVIDERS,
  PROVIDER_LABELS,
  providerEnvironmentName,
  isReviewProvider,
} from './providers/provider-selection.js'
import type { ApiKeyProvider } from './providers/provider-selection.js'
import type { CliOptions } from './main.js'
import { decisionProviderForSession, deferredDecisionProvider } from './main.js'
import { CliHost } from './host.js'
import { FileMemoryStore } from './state/memory.js'
import { InstalledSkillStore } from './skills/installed-skills.js'
import { ReadOnlyWorkspace } from './workspace/workspace.js'
import { TrustedCommandWorkspace, captureCommandEnvironment } from './commands/commands.js'
import { USER_SHELL_DISCLOSURE } from './commands/user-shell.js'
import { FileSessionStore, newSession, redactSecrets } from './conversation/session.js'
import { FileImageAssets } from './images/image-assets.js'
import type { CliProviderName, CliSession } from './conversation/session.js'
import { formatUsage } from './conversation/usage.js'
import type { ChatIO } from './terminal/terminal.js'
import { bindBackgroundProcessControls, runProcessControl } from './commands/process-controls.js'
import {
  autoReviewDisclosure,
  compactChatContext,
  refreshChatContext,
  displayMemories,
  MEMORY_DISCLOSURE,
  reviewMemoryChange,
  sendChatTurn,
  runSteeringCommand,
  selectApprovalMode,
  runModeControl,
  restoreConversationMode,
  AUTO_REVIEW_UNAVAILABLE,
  runCommandControl,
  displaySkills,
  SKILLS_DISCLOSURE,
  skillCreationPrompt,
  runInstructionsCommand,
  isMcpCommand,
  runMcpCommand,
} from './terminal/terminal.js'
import { formatContextDetails, formatContextSummaryUsage } from './conversation/context-status.js'
import { conversationModeLabel } from './permissions/task-mode.js'
import {
  formatSessionDate,
  formatSessionRelativeTime,
  sessionDisplayTitle,
} from './conversation/session-display.js'
import { PreferenceStore, listSessions, DEFAULT_PREFERENCES } from './state/preferences.js'
import { chooseAutoReviewThreshold } from './permissions/auto-review-controls.js'
import {
  formatAutoReviewThreshold,
  parseAutoReviewThresholdPercent,
  resolveAutoReviewThreshold,
} from './permissions/auto-review-settings.js'
import { reviewDigest } from './permissions/auto-review.js'
import type { TuiPreferences } from './state/preferences.js'
import {
  ModelCatalog,
  unknownModel,
  documentedOpenAIModel,
  modelAccessDenied,
  hydrateModelCapabilities,
  modelToolsEnabled,
  contextLimitsForModel,
} from './providers/models.js'
import type { Catalog, CatalogResult, ModelEntry } from './providers/models.js'
import { createCredentialStore, validateApiKey } from './state/credentials.js'
import type { CredentialStore } from './state/credentials.js'
import type {
  Choice,
  ControlDetails,
  SearchableOptions,
  SearchableSelection,
} from './terminal/picker.js'
import { FileDecisionLedger } from './permissions/decision-ledger.js'
import { McpConfigStore } from './mcp/mcp-config.js'
import { McpManager } from './mcp/mcp-manager.js'
import type { McpManagerOptions } from './mcp/mcp-manager.js'
import { manageMcp } from './mcp/mcp-controls.js'
import { McpOAuthControls } from './mcp/oauth/mcp-oauth-controls.js'
import { McpOAuthStore } from './mcp/oauth/mcp-oauth-store.js'
import type { McpOAuthControlsOptions } from './mcp/oauth/mcp-oauth-controls.js'
import { McpSetupService } from './mcp/mcp-setup.js'
import { ChatGptAuthManager, CHATGPT_USAGE_URL } from './chatgpt/chatgpt-auth.js'
import type { ChatGptAccount } from './chatgpt/chatgpt-auth.js'
import { ChatGPTModelCatalog } from './chatgpt/chatgpt-models.js'
import {
  bindChatGptAccount,
  chatGptPlanStatus,
  chooseChatGptAccount,
  confirmChatGptWelcome,
} from './chatgpt/chatgpt-controls.js'
import type { ChatGptAuth } from './chatgpt/chatgpt-controls.js'

export interface InteractiveIO extends ChatIO {
  choose<T>(
    title: string,
    choices: readonly Choice<T>[],
    initialIndex?: number,
  ): Promise<T | undefined>
  chooseSearchable<T>(
    title: string,
    choices: readonly Choice<T>[],
    options?: SearchableOptions,
  ): Promise<SearchableSelection<T> | undefined>
  askText(title: string, initial?: string): Promise<string | undefined>
  askSecret?(title: string): Promise<string | undefined>
  addSecrets?(secrets: readonly string[]): void
  setDraft?(provider: CliProviderName): void
  setComposerDraft?(content: string): void
  setSession(session: CliSession): void
  setWorkspace?(directory?: string): void
  setLoading?(message?: string): void
  setControlMode?(active: boolean, title?: string): void
  showControlDetails?(details: ControlDetails): Promise<void>
  showControlOutput?(includeUnseen?: boolean): Promise<void>
}
export interface ApplicationOptions {
  io: InteractiveIO
  options: CliOptions
  args: readonly string[]
  env: NodeJS.ProcessEnv
  secrets: readonly string[]
  credentials?: CredentialStore
  catalog?: Catalog
  chatgptAuth?: ChatGptAuth
  registerSecret?(secret: string): void
  providerFactory(session: CliSession, options: CliOptions, env: NodeJS.ProcessEnv): ModelProvider
  decisionProviderFactory?: typeof decisionProviderForSession
  /** Trusted launch wiring only; never configured by the model. */
  mcpManagerFactory?(options: McpManagerOptions): McpManager
  /** Trusted launch/fixture browser and network hooks; no credentials or persisted OAuth settings. */
  mcpOAuth?: Omit<McpOAuthControlsOptions, 'registerSecrets' | 'secrets'>
}
export { DEFAULT_PREFERENCES } from './state/preferences.js'
const envName = providerEnvironmentName

export function settingsForModel(base: TuiPreferences, model: ModelEntry): TuiPreferences {
  const same = base.model === model.id
  const reasoning =
    same &&
    (base.reasoning === 'default' || model.efforts.includes(base.reasoning as ReasoningEffort))
      ? base.reasoning
      : 'default'
  return {
    ...base,
    model: model.id,
    reasoning,
    reasoningCapabilities: [...model.efforts],
    enableTools: model.tools === 'supported',
  }
}
export async function chooseEffort(
  io: InteractiveIO,
  base: TuiPreferences,
): Promise<TuiPreferences | undefined> {
  if (!base.model) {
    io.write('Choose a model with /models first\n')
    return
  }
  if (
    base.provider === 'openai' &&
    documentedOpenAIModel(base.model).conversation === 'unsupported'
  ) {
    io.write('Choose a compatible text-conversation model with /models first\n')
    return
  }
  const levels = ['default', ...base.reasoningCapabilities]
  const selected = await io.choose(
    `Reasoning effort · ${base.model}`,
    levels.map(value => ({
      name:
        value === 'none'
          ? 'None (disable reasoning)'
          : value === 'default'
            ? 'Provider default'
            : value,
      description:
        value === 'default'
          ? base.reasoningCapabilities.length
            ? 'Use this model’s default behavior'
            : 'Specific efforts unavailable: capability metadata is unknown or absent'
          : base.provider === 'chatgpt'
            ? 'Documented model effort; account/workspace policy can still reject it'
            : 'Supported by this model',
      value,
    })),
    Math.max(0, levels.indexOf(base.reasoning)),
  )
  return selected === undefined ? undefined : { ...base, reasoning: selected }
}
const COMMAND_HELP = `${USER_SHELL_DISCLOSURE}\nEnter submits; Ctrl+J adds a line. Shift/Alt+Enter also adds a line when the terminal reports it. Up/Down browses the last 100 prompts across workspaces and launches, from the first/last composer row. Down restores your draft. Tab completes slash commands above the composer.
Large text pastes collapse into removable blocks; paste the same text again beside its block to expand. Ctrl+V or Alt+V pastes clipboard images with thumbnails (vision model and workspace tools required).
/login saves provider credentials; /logout removes them; /web independently selects Direct, DeepSeek or Disabled; /reviewer changes the saved Auto reviewer; /models searches models across signed-in providers; /effort selects supported reasoning.
/new or /clear starts a fresh conversation; /resume explicitly resumes a local session; /rename names the current session; /notes changes the session-note default for new conversations.
/memories manages this launch’s app-wide saved context and its future-launch default; it is plaintext locally and sent to the selected provider when enabled.
/mode chooses Manual / Auto review / Skip permissions / Plan for this conversation. /mode plan enters read-only planning; /mode manual returns to human-reviewed execution.
Shift+Tab cycles Manual / Auto review / Skip permissions / Plan in the idle composer and preserves your draft; selecting Auto enables it immediately.
/processes lists background jobs; logs ID, stop ID, restart ID and stop-all manage them. F6 stops the selected job; F7 stops all, even while working or in a dialog.
/commands proposes workspace commands by default; every exact unsandboxed command needs fresh human approval in Manual/Auto; explicitly enrolled Skip permissions skips ordinary prompts. /commands off disables proposals; /commands on restores them.
/skills lists and inspects standard skills and prepares creator drafts for human-reviewed saving.
/code-mode lets you turn JavaScript tool queries on or off and saves your choice for future interactive launches.
/instructions status|reload|disable manages launch-local AGENTS.md guidance.
/mcp manages trusted installed server connections; each launch starts disabled. Remote tool calls/resources need human approval in Manual/Auto; enrolled Skip applies only to already-connected servers.
MCP sign-in can be saved securely and refreshed before an approved Connect. Disconnect retains it; Sign out forgets saved tokens locally. Session-only sign-in is an explicit choice.
/context shows effective-request tokens, capacity and output reserve; /compact summarizes older provider context while keeping the full local transcript.\n/menu opens actions (/settings is a legacy alias); /session shows the current ID and usage; /exit quits.
Mouse: drag-select text to copy on release; click the footer model or effort for settings, action buttons, picker rows, tool headers and dialog choices; wheel scrolls. Tool details start collapsed. Ctrl+O toggles the latest call. Approvals select Approve by default and require confirmation.
Enter while working queues a message; Ctrl+Enter or Interrupt & send cancels first, then sends after cleanup. Modifier reporting varies by terminal.
/queue shows retained input; /queue send sends it; /queue undo edits the latest; /queue clear removes pending input.
Escape or Ctrl-C cancels a running turn and retains queued input. Ctrl-C while idle exits.
Provider/model/effort changes start a fresh conversation; existing transcripts remain available with /resume.
/login masks API keys and saves them in an available OS credential store. Environment keys are also supported.
`
const HELP_SECTIONS = [
  {
    title: 'Keyboard shortcuts',
    body: [
      'Enter    Send a message',
      'Ctrl+J   Add a new line',
      'Up/Down  Browse prompt history at the first or last line',
      'Tab      Complete a slash command',
      'Ctrl+P   Browse all actions',
    ].join('\n'),
  },
  {
    title: 'Slash commands',
    body: [
      '/new     Start a new conversation',
      '/resume  Reopen a saved conversation',
      '/models  Choose a model',
    ].join('\n'),
  },
  {
    title: 'Shell commands',
    body: 'Prefix with ! to run a command outside the sandbox.\nSending approves it. Output is saved and sent to your provider.',
  },
]

/** Navigation and host policy; the shared core owns conversation/tool execution. */
interface ApplicationSecretRegistration {
  readonly secrets: string[]
  register(values: readonly string[]): void
  targets(values: readonly string[]): void
}
export async function runApplication(input: ApplicationOptions): Promise<number> {
  input.io.setLoading?.('Starting vivi…')
  if (
    input.options.prompt !== undefined &&
    /^\/auto-threshold(?:\s|$)/.test(input.options.prompt.trim())
  ) {
    input.io.write(
      'Auto threshold changes require an idle interactive conversation; no setting changed\n',
    )
    return 0
  }
  let manager: McpManager
  const registration: ApplicationSecretRegistration = {
    secrets: [...input.secrets],
    targets: () => undefined,
    register: values => {
      const fresh = values.filter(value => value && !registration.secrets.includes(value))
      registration.secrets.push(...fresh)
      manager.addSecrets(fresh)
      registration.targets(fresh)
      input.io.addSecrets?.(fresh)
      for (const secret of fresh) input.registerSecret?.(secret)
    },
  }
  const oauth = new McpOAuthControls({
    dynamicRegistration: 'explicit',
    // Existing custom embedders stay session-only unless they supply a store.
    ...(input.mcpOAuth === undefined
      ? {
          savedStore: new McpOAuthStore(input.options.sessionDirectory, {
            registerSecrets: registration.register,
          }),
        }
      : {}),
    ...input.mcpOAuth,
    secrets: registration.secrets,
    registerSecrets: registration.register,
  })
  manager = (input.mcpManagerFactory ?? (options => new McpManager(options)))({
    store: new McpConfigStore(input.options.sessionDirectory, registration.secrets),
    env: input.env,
    secrets: registration.secrets,
    ...oauth.managerOptions(),
  })
  oauth.bind(manager)
  const chatgptAuth =
    input.chatgptAuth ??
    new ChatGptAuthManager({
      directory: input.options.sessionDirectory,
      registerSecrets: registration.register,
    })
  try {
    if (
      input.options.prompt !== undefined &&
      (await runMcpCommand(input.io, input.options.prompt, {
        mcp: () => manageMcp(manager, input.io, input.options.workspace, oauth),
      }))
    )
      return 0
    return await runManagedApplication({ ...input, chatgptAuth }, manager, oauth, registration)
  } finally {
    try {
      if (!input.chatgptAuth) await chatgptAuth.close()
    } finally {
      try {
        await oauth.close()
      } finally {
        await manager.close()
      }
    }
  }
}

async function runManagedApplication(
  input: ApplicationOptions,
  mcp: McpManager,
  oauth: McpOAuthControls,
  registration: ApplicationSecretRegistration,
): Promise<number> {
  const { io, options, args, providerFactory } = input
  let starting = true
  const startupStage = (message: string): void => {
    if (starting) io.setLoading?.(message)
  }
  const finishStartup = (): void => {
    if (!starting) return
    starting = false
    io.setLoading?.()
  }
  startupStage('Loading workspace…')
  const mcpSetup = { service: new McpSetupService(mcp, oauth), io }
  const env = { ...input.env }
  const commandEnv = captureCommandEnvironment(input.env)
  const secrets = registration.secrets
  const credentials = input.credentials ?? createCredentialStore()
  const chatgptAuth = input.chatgptAuth!
  const chatgptModels = new ChatGPTModelCatalog({
    accessToken: (id, signal) => chatgptAuth.accessToken(id, signal),
  })
  const apiCatalog = new ModelCatalog()
  const catalog: Catalog = input.catalog ?? {
    list: (provider, credential, signal, refresh) =>
      provider === 'chatgpt'
        ? chatgptModels.list(credential ?? '', signal, refresh)
        : apiCatalog.list(provider, credential, signal, refresh),
  }
  const store = new FileSessionStore(options.sessionDirectory, secrets)
  const preferences = new PreferenceStore(options.sessionDirectory, secrets)
  const memory = new FileMemoryStore(options.sessionDirectory, secrets, message =>
    io.write(`${message}\n`),
  )
  const decisions = new FileDecisionLedger(options.sessionDirectory, secrets)
  const skills = new InstalledSkillStore(options.sessionDirectory, {
    readOnlyRoots: options.skillsDirectories,
    secrets,
    notice: message => io.write(`${message}\n`),
  })
  let activeSkills = options.enableSkills
  let activeCommands = options.enableCommands
  const workspace =
    options.workspace === undefined
      ? undefined
      : await ReadOnlyWorkspace.open(options.workspace, secrets, [options.sessionDirectory])
  io.setWorkspace?.(workspace?.directory)
  const knownModels = new Map<string, ModelEntry>()
  const modelKey = (
    provider: CliProviderName,
    id: string,
    accountId = settings.chatgptAccountId,
  ): string =>
    provider === 'chatgpt' ? `${provider}:${accountId ?? 'unselected'}:${id}` : `${provider}:${id}`
  const report = (error: unknown): void =>
    io.write(
      `${redactSecrets(error instanceof Error ? error.message : 'Application failed', secrets)}\n`,
    )
  const register = (key: string): void => registration.register([key])
  let settings = structuredClone(DEFAULT_PREFERENCES)
  let savedSettings: TuiPreferences | undefined
  let thresholdPreferencesAvailable = true
  startupStage('Loading saved settings…')
  try {
    savedSettings = await preferences.load()
    settings = savedSettings ? structuredClone(savedSettings) : settings
  } catch (error) {
    thresholdPreferencesAvailable = false
    io.write(
      'Saved defaults could not be loaded; Auto enrollment is unavailable until /auto-threshold explicitly saves a valid setting. Use /models or /resume\n',
    )
    report(error)
  }
  // App-wide consent belongs to the launch, not to a model's session settings.
  let activeMemory =
    args.includes('--enable-memory') || args.includes('--disable-memory')
      ? options.enableMemory
      : settings.enableMemory
  let activeCodeMode = options.codeMode ?? settings.codeMode ?? false
  if (
    (options.provider !== undefined && options.provider !== settings.provider) ||
    (options.model !== undefined && options.model !== settings.model)
  ) {
    settings = { ...settings, reasoning: 'default', reasoningCapabilities: [], enableTools: false }
  }
  if (args.includes('--provider')) settings.provider = options.provider!
  if (options.chatgptAccountId) settings.chatgptAccountId = options.chatgptAccountId
  if (args.includes('--model')) settings.model = options.model!
  if (args.includes('--reasoning')) settings.reasoning = options.reasoning!
  if (args.includes('--reasoning-capabilities')) {
    settings.reasoningCapabilities = options.reasoningCapabilities
    if (
      !args.includes('--reasoning') &&
      !settings.reasoningCapabilities.includes(settings.reasoning as ReasoningEffort)
    )
      settings.reasoning = 'default'
  }
  if (args.includes('--no-stream')) settings.stream = false
  if (args.includes('--tools')) settings.enableTools = true
  if (args.includes('--no-tools')) settings.enableTools = false
  if (args.includes('--enable-notes') || args.includes('--disable-notes'))
    settings.enableNotes = options.enableNotes
  if (args.includes('--max-rounds')) settings.maxRounds = options.maxRounds
  if (settings.provider === 'openai' && settings.model) {
    const verified = documentedOpenAIModel(settings.model)
    if (verified.tools !== 'unknown') {
      const previousEffort = settings.reasoning
      settings = settingsForModel(settings, verified)
      if (previousEffort !== settings.reasoning)
        io.write(
          'Saved reasoning is no longer verified for this model; using provider default. Use /effort to select a supported level\n',
        )
      if (
        args.includes('--no-tools') ||
        (savedSettings?.provider === settings.provider &&
          savedSettings.model === settings.model &&
          !savedSettings.enableTools &&
          !args.includes('--tools'))
      )
        settings.enableTools = false
    }
  }
  if (options.webProvider !== undefined) settings.webProvider = options.webProvider
  if (options.reviewer !== undefined) settings.reviewer = options.reviewer
  if (options.reviewer === 'none' && settings.mode === 'auto') settings.mode = 'manual'
  let webKey = env.DEEPSEEK_WEB_API_KEY
  let webGeneration = randomUUID()
  let reviewerGeneration = randomUUID()
  // Explicit reviewer credentials are launch-owned and never replace chat env state.
  const reviewerKeys = new Map<'openai' | 'openrouter', string>()
  const declaredToolTarget = { provider: settings.provider, model: settings.model }
  let host: CliHost | undefined
  let releaseProcesses: (() => void) | undefined
  // Opaque launch-owned revisions never expose, derive from or persist credentials.
  const signedOutProviders = new Map<ApiKeyProvider, 'pending' | 'removed'>()
  let accountGeneration = randomUUID()
  let hostAccountGeneration: string | undefined
  let launchModePending = args.includes('--approval-mode')
  let preferredMode = args.includes('--approval-mode')
    ? options.approvalMode
    : (settings.mode ?? 'manual')
  let activeSettings: TuiPreferences | undefined
  const codeModeStatus = (): string => {
    if (!activeCodeMode) return 'Off'
    if (!host) return 'On · choose a tool-capable model'
    return activeSettings?.enableTools ? 'On' : 'On · tools unavailable for this model'
  }
  let release: (() => Promise<void>) | undefined
  let candidate:
    | {
        host?: CliHost
        release: () => Promise<void>
        shutdownConfirmed?: boolean
        releaseFailed?: boolean
      }
    | undefined
  let sessionCleanupFailed = false
  registration.targets = values => {
    preferences.addSecrets(values)
    memory.addSecrets(values)
    decisions.addSecrets(values)
    skills.addSecrets(values)
    workspace?.addSecrets(values)
    host?.refreshSecretFilters()
    candidate?.host?.refreshSecretFilters()
  }
  const discardCandidate = async (): Promise<void> => {
    if (!candidate) return
    try {
      // Keep the lease while shutdown is unconfirmed: this host may still write.
      if (!candidate.shutdownConfirmed) {
        await candidate.host?.shutdown()
        candidate.shutdownConfirmed = true
      }
      // FileSessionStore's release is one-shot, including failed unlink attempts.
      if (candidate.releaseFailed) return
      try {
        await candidate.release()
      } catch (error) {
        candidate.releaseFailed = true
        throw error
      }
      candidate = undefined
    } catch (error) {
      sessionCleanupFailed = true
      // A secondary cleanup/display failure must not replace the setup error.
      try {
        io.write('Candidate session cleanup failed; its session may remain locked\n')
        report(error)
      } catch {
        /* Preserve the primary error. */
      }
    }
  }
  let selected: { resume?: string; fresh?: boolean; preservePlan?: boolean } | undefined =
    options.resume ? { resume: options.resume } : settings.model ? { fresh: true } : undefined
  const requireConnectedProvider = (provider: CliProviderName): void => {
    if (provider !== 'chatgpt' && signedOutProviders.has(provider))
      throw new Error(
        'Provider signed out. Use /login to reconnect or /models to choose another provider',
      )
  }
  const loadKey = async (provider: CliProviderName, quiet = false): Promise<string | undefined> => {
    if (provider === 'chatgpt') return settings.chatgptAccountId
    if (signedOutProviders.has(provider)) return
    const name = envName(provider)
    if (env[name]) {
      register(env[name]!)
      return env[name]
    }
    try {
      const key = await credentials.load(provider)
      if (key) {
        register(key)
        env[name] = validateApiKey(key)
      }
      return env[name]
    } catch (error) {
      if (!quiet) report(error)
      return undefined
    }
  }
  // OpenRouter capability metadata is live catalog data, not a persisted toggle.
  // Hydrate it before the first fresh host, just as /models does before /new.
  // Already-selected models in this launch need no second discovery request.
  const hydrateModel = async (): Promise<string | false | undefined> => {
    if (
      settings.provider === 'openai' ||
      knownModels.has(modelKey(settings.provider, settings.model))
    )
      return
    startupStage('Loading provider credentials…')
    const key = await loadKey(settings.provider)
    const controller = new AbortController()
    const dispose = io.onCancel(() => controller.abort())
    try {
      startupStage('Loading model capabilities…')
      if (!io.compactStartup) io.write(`Loading ${settings.provider} model capabilities…\n`)
      const hydrated = await hydrateModelCapabilities(
        catalog,
        settings.provider,
        settings.model,
        key,
        controller.signal,
      )
      if (io.isClosed || controller.signal.aborted) return false
      const result = hydrated.catalog!
      let notice = ''
      const model = hydrated.model
      if (
        settings.provider === 'chatgpt' &&
        !result.models.some(model => model.id === settings.model)
      )
        throw new Error(
          'This model is not listed for the selected ChatGPT account. Choose a current model with /models',
        )
      if (
        settings.provider === 'chatgpt' &&
        args.includes('--reasoning') &&
        options.reasoning &&
        options.reasoning !== 'default'
      ) {
        const supported =
          model.reasoning === 'supported' ? model.efforts : options.reasoningCapabilities
        if (!supported.includes(options.reasoning as ReasoningEffort)) {
          throw new Error(
            'Selected reasoning requires supported model metadata or explicit --reasoning-capabilities from your model’s supported efforts',
          )
        }
      }
      for (const entry of result.models)
        knownModels.set(modelKey(settings.provider, entry.id), entry)
      knownModels.set(modelKey(settings.provider, model.id), model)
      const previous = settings
      settings = settingsForModel(settings, model)
      // A saved chat-only choice and an explicit launch opt-out remain off.
      // Unknown tool metadata cannot promote a saved claim into permission;
      // openSession still requires this launch's explicit --tools declaration.
      if (model.tools === 'unknown') settings.enableTools = previous.enableTools
      if (
        args.includes('--no-tools') ||
        (savedSettings?.provider === settings.provider &&
          savedSettings.model === settings.model &&
          !savedSettings.enableTools &&
          !args.includes('--tools'))
      ) {
        settings.enableTools = false
      }
      if (model.reasoning === 'unknown' && args.includes('--reasoning-capabilities')) {
        settings.reasoning = previous.reasoning
        settings.reasoningCapabilities = previous.reasoningCapabilities
      }
      if (previous.reasoning !== settings.reasoning)
        notice +=
          'Saved reasoning is no longer verified for this model; using provider default. Use /effort to select a supported level\n'
      notice += result.warning
        ? `${redactSecrets(result.warning, secrets)}. Using a stale cached catalog\n`
        : result.state === 'cached'
          ? 'Using the cached model catalog (up to 15 minutes old)\n'
          : ''
      return notice || undefined
    } catch (error) {
      if (io.isClosed || controller.signal.aborted) return false
      // Authentication denial is not an offline fallback and cannot authorize a
      // provider attempt, even when --tools was explicitly declared this launch.
      if (modelAccessDenied(error) || settings.provider === 'chatgpt') throw error
      return `${redactSecrets(error instanceof Error ? error.message : 'Model capabilities could not be loaded', secrets)}\n`
    } finally {
      dispose()
    }
  }
  const invalidateChatCredential = async (
    provider: CliProviderName,
    accountId?: string,
  ): Promise<void> => {
    const prefix =
      provider === 'chatgpt' && accountId ? 'chatgpt:' + accountId + ':' : provider + ':'
    for (const key of knownModels.keys()) if (key.startsWith(prefix)) knownModels.delete(key)
    if (provider === 'chatgpt') chatgptModels.clear(accountId)
    else apiCatalog.clear(provider)
    if (isReviewProvider(provider)) {
      reviewerKeys.delete(provider)
      if (host?.reviewProvider === provider) {
        reviewerGeneration = randomUUID()
        host.setDecisionReview(undefined)
        io.setApprovalMode?.('manual')
      }
    }
    if (
      host?.session.provider !== provider ||
      (accountId && host.session.chatgptAccountId !== accountId)
    )
      return
    accountGeneration = randomUUID()
    host.setApprovalMode('manual')
    io.setApprovalMode?.('manual')
    host.invalidateContext()
    io.setContext?.(undefined, false)
    await host.disableCommands()
  }
  const loginChatGpt = (current?: string): Promise<ChatGptAccount | undefined> =>
    chooseChatGptAccount(io, chatgptAuth, current, account =>
      invalidateChatCredential('chatgpt', account.id),
    )
  const signOutChatGpt = async (id: string): Promise<void> => {
    await invalidateChatCredential('chatgpt', id)
    const result = await chatgptAuth.signOut(id)
    io.write(
      result.revoked
        ? 'ChatGPT signed out. Renewable session revoked; local tokens cleared.\n'
        : 'ChatGPT signed out locally. Remote revocation is unconfirmed; review connected apps in ChatGPT settings.\n',
    )
  }
  const login = async (): Promise<void> => {
    const provider = await io.choose('Log in to a provider', [
      {
        name: 'Continue with ChatGPT',
        description: 'Use your ChatGPT plan',
        value: 'chatgpt' as const,
      },
      ...API_KEY_PROVIDERS.map(provider => ({
        name: PROVIDER_LABELS[provider],
        description: 'Save an API key',
        value: provider,
      })),
    ])
    if (!provider || io.isClosed) return
    if (provider === 'chatgpt') {
      if (await loginChatGpt(activeSettings?.chatgptAccountId ?? settings.chatgptAccountId))
        io.write('Choose a model with /models\n')
      return
    }
    if (!io.askSecret) {
      io.write(
        'Masked key input is unavailable. Set ' + envName(provider) + ' in your environment\n',
      )
      return
    }
    const status = await credentials.status()
    if (io.isClosed) return
    if (!status.available) {
      io.write(
        'Secure credential storage is unavailable. Unlock your OS credential store and retry /login\n',
      )
      return
    }
    const entered = await io.askSecret(
      PROVIDER_LABELS[provider] + ' API key · masked · Escape cancels',
    )
    if (entered === undefined || io.isClosed) return
    register(entered)
    const key = validateApiKey(entered)
    register(key)
    try {
      await credentials.save(provider, key)
    } catch {
      io.write('API key could not be verified in ' + status.label + '. Retry /login\n')
      return
    }
    const name = envName(provider)
    const changed = env[name] !== key || signedOutProviders.has(provider)
    env[name] = key
    signedOutProviders.delete(provider)
    if (changed) await invalidateChatCredential(provider)
    io.write(
      PROVIDER_LABELS[provider] +
        ' API key saved in ' +
        status.label +
        '. Choose a model with /models\n',
    )
  }
  const listChatGptAccounts = async (): Promise<readonly ChatGptAccount[]> => {
    try {
      return await chatgptAuth.listAccounts()
    } catch (error) {
      io.write('ChatGPT accounts could not be loaded.\n')
      report(error)
      return []
    }
  }
  const logout = async (): Promise<void> => {
    const [keys, accounts] = await Promise.all([
      Promise.all(API_KEY_PROVIDERS.map(provider => loadKey(provider, true))),
      listChatGptAccounts(),
    ])
    if (io.isClosed) return
    const choices: Choice<string>[] = [
      ...API_KEY_PROVIDERS.flatMap((provider, index) =>
        keys[index] ||
        signedOutProviders.get(provider) === 'pending' ||
        (isReviewProvider(provider) && reviewerKeys.has(provider))
          ? [
              {
                name: PROVIDER_LABELS[provider],
                description: 'Remove the saved API key',
                value: provider,
              },
            ]
          : [],
      ),
      ...accounts
        .filter(account => account.signedIn)
        .map(account => ({
          name: 'ChatGPT · ' + account.label,
          description: 'Sign out of account ' + account.id.slice(0, 12),
          value: account.id,
        })),
    ]
    if (!choices.length) {
      io.write('No signed-in providers. Use /login to save credentials\n')
      return
    }
    const choice = await io.choose('Log out of a provider', choices)
    if (!choice || io.isClosed) return
    const provider = API_KEY_PROVIDERS.find(provider => provider === choice)
    if (!provider) {
      await signOutChatGpt(choice)
      return
    }
    const name = envName(provider)
    signedOutProviders.set(provider, 'pending')
    delete env[name]
    try {
      await invalidateChatCredential(provider)
    } finally {
      try {
        await credentials.delete(provider)
        signedOutProviders.set(provider, 'removed')
      } finally {
        io.write(`${PROVIDER_LABELS[provider]} signed out for this launch.\n`)
        if (input.env[name])
          io.write(`Remove ${name} from your environment to stay signed out on future launches.\n`)
        io.write(
          signedOutProviders.get(provider) === 'removed'
            ? 'No API key remains in OS credential storage for this provider.\n'
            : 'Saved API key removal could not be verified. Retry /logout.\n',
        )
      }
    }
  }
  const chooseModel = async (
    base: TuiPreferences,
    onlyChatGptAccount?: string,
  ): Promise<TuiPreferences | undefined> => {
    type Source = {
      provider: CliProviderName
      credential: string
      label: string
      accountId?: string
    }
    const currentKey = modelKey(base.provider, base.model, base.chatgptAccountId)
    const loadCatalogs = async (refresh: boolean) => {
      const controller = new AbortController()
      const dispose = io.onCancel(() => controller.abort())
      try {
        const [keys, accounts] = await Promise.all([
          onlyChatGptAccount
            ? []
            : Promise.all(API_KEY_PROVIDERS.map(provider => loadKey(provider, true))),
          listChatGptAccounts(),
        ])
        if (io.isClosed || controller.signal.aborted) return
        const sources: Source[] = [
          ...API_KEY_PROVIDERS.flatMap((provider, index) => {
            const key = keys[index]
            return key ? [{ provider, credential: key, label: PROVIDER_LABELS[provider] }] : []
          }),
          ...accounts
            .filter(
              account =>
                account.signedIn &&
                account.planUsageEnabled &&
                (!onlyChatGptAccount || account.id === onlyChatGptAccount),
            )
            .map(account => ({
              provider: 'chatgpt' as const,
              credential: account.id,
              accountId: account.id,
              label: 'ChatGPT · ' + account.label + ' · ' + account.id.slice(0, 12),
            })),
        ]
        const results = await Promise.all(
          sources.map(async source => {
            try {
              const result = await catalog.list(
                source.provider,
                source.credential,
                controller.signal,
                refresh,
              )
              return { source, result }
            } catch (error) {
              return { source, error }
            }
          }),
        )
        if (io.isClosed || controller.signal.aborted) return
        const models = new Map<
          string,
          { source: Source; model: ModelEntry; state: CatalogResult['state'] }
        >()
        let canKeepCurrent = false
        for (const { source, result, error } of results) {
          const { provider, accountId, label } = source
          if (!result) {
            io.write(label + ' · ')
            report(error)
            if (provider !== 'chatgpt' && provider === base.provider && !modelAccessDenied(error))
              canKeepCurrent = true
            continue
          }
          const prefix = modelKey(provider, '', accountId)
          for (const key of knownModels.keys()) if (key.startsWith(prefix)) knownModels.delete(key)
          if (
            host &&
            modelKey(
              host.session.provider,
              host.session.model,
              host.session.chatgptAccountId,
            ).startsWith(prefix)
          ) {
            host.invalidateContext()
            io.setContext?.(undefined, false)
          }
          for (const model of result.models) {
            const key = modelKey(provider, model.id, accountId)
            knownModels.set(key, model)
            if (model.conversation !== 'unsupported')
              models.set(key, { source, model, state: result.state })
          }
          if (result.warning)
            io.write(
              label +
                ' · ' +
                redactSecrets(result.warning, secrets) +
                '. Showing a stale cached catalog\n',
            )
        }
        return { models, canKeepCurrent, hasSources: sources.length > 0 }
      } finally {
        dispose()
      }
    }
    let search = ''
    let refresh = false
    for (;;) {
      const loaded = await loadCatalogs(refresh)
      if (!loaded) return
      const { models, canKeepCurrent, hasSources } = loaded
      if (!models.size) {
        if (
          canKeepCurrent &&
          base.model &&
          (base.provider !== 'openai' ||
            documentedOpenAIModel(base.model).conversation !== 'unsupported')
        ) {
          const keep = await io.choose('Model catalogs unavailable', [
            {
              name: 'Keep ' + base.model,
              description: 'Saved selection; availability and capabilities are unverified',
              value: true,
            },
            { name: 'Cancel', value: false },
          ])
          return keep ? settingsForModel(base, unknownModel(base.model)) : undefined
        }
        io.write(
          hasSources
            ? 'No compatible model catalogs available. Try /models again\n'
            : 'No signed-in providers with model access. Use /login, then try /models\n',
        )
        return
      }
      const choices = [...models.entries()].map(([value, { source, model, state }]) => ({
        name: source.provider === 'chatgpt' ? model.name : model.id,
        description: [
          source.label,
          state === 'fresh' ? undefined : state,
          'conversation ' + model.conversation,
          'tools ' + model.tools,
          'reasoning ' + model.reasoning,
        ]
          .filter(Boolean)
          .join(' · '),
        searchTerms: [model.id, model.name, source.label, source.provider],
        value,
      }))
      for (;;) {
        const selection = await io.chooseSearchable('Models · all available providers', choices, {
          query: search,
          initialIndex: Math.max(
            0,
            choices.findIndex(choice => choice.value === currentKey),
          ),
          refresh: true,
        })
        if (!selection || io.isClosed) return
        search = selection.query
        if (selection.kind === 'refresh') {
          refresh = true
          break
        }
        const picked = models.get(selection.value)
        if (!picked) continue
        const { source, model } = picked
        if (model.conversation === 'unknown') {
          const use = await io.choose(
            'Text conversation compatibility is unverified · ' + model.id,
            [
              {
                name: 'Back to models',
                description: 'Choose a documented conversation model',
                value: false,
              },
              {
                name: 'Use this unverified model',
                description: 'Requests to ' + source.label + ' may fail',
                value: true,
              },
            ],
          )
          if (!use) continue
        }
        if (io.isClosed) return
        if (model.tools === 'unknown')
          io.write('Tool capabilities are unknown; this model will use chat only\n')
        if (model.reasoning === 'unknown')
          io.write('Reasoning capabilities are unknown; using provider default\n')
        return settingsForModel(
          {
            ...base,
            provider: source.provider,
            ...(source.accountId ? { chatgptAccountId: source.accountId } : {}),
            ...(selection.value === currentKey ? {} : { model: '', reasoning: 'default' }),
          },
          model,
        )
      }
    }
  }
  const save = async (
    next: TuiPreferences,
    changed: { notes?: boolean; memory?: boolean } = {},
  ): Promise<void> => {
    // Active model controls must preserve independently chosen future-only defaults.
    const defaults = {
      ...next,
      ...(settings.webProvider ? { webProvider: settings.webProvider } : {}),
      enableNotes: changed.notes ? next.enableNotes : settings.enableNotes,
      enableMemory: changed.memory ? next.enableMemory : settings.enableMemory,
    }
    if (settings.autoReviewThresholds) defaults.autoReviewThresholds = settings.autoReviewThresholds
    if (settings.codeMode !== undefined) defaults.codeMode = settings.codeMode
    if (settings.mode) defaults.mode = settings.mode
    if (settings.reviewer) defaults.reviewer = settings.reviewer
    await preferences.save(defaults)
    settings = defaults
  }
  const configureChatGptAccount = async (): Promise<void> => {
    const current =
      host?.session.provider === 'chatgpt'
        ? host.session.chatgptAccountId
        : settings.chatgptAccountId
    const accounts = await chatgptAuth.listAccounts()
    const active = accounts.find(account => account.id === current)
    if (active) io.write(chatGptPlanStatus(active))
    const action = await io.choose('ChatGPT account controls', [
      { name: 'Back', value: 'back' },
      {
        name: 'Choose account / Continue with ChatGPT',
        description: 'Account and workspace changes start a fresh conversation',
        value: 'choose',
      },
      ...(active?.signedIn
        ? [
            {
              name: 'Sign out this ChatGPT account',
              description: 'Stop owned commands, revoke renewable session and clear local tokens',
              value: 'logout',
            },
          ]
        : []),
      { name: 'Manage usage', description: CHATGPT_USAGE_URL, value: 'usage' },
    ])
    if (!action || action === 'back' || io.isClosed) return
    if (action === 'usage') {
      io.write(`Manage ChatGPT usage: ${CHATGPT_USAGE_URL}\n`)
      return
    }
    if (action === 'logout' && active) {
      await signOutChatGpt(active.id)
      return
    }
    const account = await loginChatGpt(current)
    if (!account || io.isClosed) return
    if (current && current !== account.id && host?.session.provider === 'chatgpt')
      await invalidateChatCredential('chatgpt', current)
    const configured = {
      ...(activeSettings ?? settings),
      provider: 'chatgpt' as const,
      chatgptAccountId: account.id,
      model: '',
      reasoning: 'default',
      reasoningCapabilities: [],
      enableTools: false,
    }
    const model = await chooseModel(configured, account.id)
    if (model) {
      await save(model)
      selected = { fresh: true, preservePlan: true }
    } else {
      await save(configured)
      if (!host) io.setDraft?.('chatgpt')
    }
  }
  const webConfiguration = async (): Promise<CliWebConfiguration> => {
    const provider = settings.webProvider ?? 'direct'
    if (provider !== 'deepseek') return { provider }
    if (!webKey) {
      try {
        webKey = await credentials.load('deepseek-web')
        if (webKey) register(webKey)
      } catch (error) {
        report(error)
      }
    }
    const key = webKey,
      revision = webGeneration
    return {
      provider: 'deepseek',
      revision,
      apiKey: () => {
        if (!key) throw new Error('Configure a separate DeepSeek web key with /web')
        return key
      },
    }
  }
  const configureWeb = async (): Promise<void> => {
    const provider = await io.choose(
      'Web provider · independent of chat',
      [
        {
          name: 'Direct',
          description: 'Keyless public HTTPS fetch; no search or JavaScript',
          value: 'direct' as const,
        },
        {
          name: 'DeepSeek',
          description: 'Paid search and fetch with a separate key and disclosure',
          value: 'deepseek' as const,
        },
        { name: 'Disabled', description: 'No web tools', value: 'disabled' as const },
      ],
      ['direct', 'deepseek', 'disabled'].indexOf(settings.webProvider ?? 'direct'),
    )
    if (!provider || io.isClosed) return
    if (provider === 'deepseek') {
      io.write(`${DEEPSEEK_WEB_DISCLOSURE}\n`)
      // Deliberate paid-provider opt-in is separate from each Manual/Auto request approval.
      const use = await io.choose('Enable paid DeepSeek web?', [
        { name: 'Cancel', value: false },
        {
          name: 'Configure DeepSeek web',
          description: 'Separate from chat; each request follows the selected review mode',
          value: true,
        },
      ])
      if (!use || io.isClosed) return
      if (!webKey) {
        try {
          webKey = await credentials.load('deepseek-web')
          if (webKey) register(webKey)
        } catch (error) {
          report(error)
        }
      }
      const key = await chooseSecureKey(io, credentials, {
        slot: 'deepseek-web',
        title: 'DeepSeek web',
        ...(webKey ? { current: webKey } : {}),
        ...(env.DEEPSEEK_API_KEY
          ? { reuse: { label: 'Reuse my DeepSeek chat key for web', key: env.DEEPSEEK_API_KEY } }
          : {}),
        register,
      })
      if (!key || io.isClosed) return
      webKey = key
      webGeneration = randomUUID()
    }
    await preferences.save({ ...settings, webProvider: provider })
    settings = { ...settings, webProvider: provider }
    host?.setWebConfiguration(await webConfiguration())
    io.setApprovalMode?.('manual')
    io.setContext?.(undefined, false)
    io.write(
      `Web provider: ${provider}. Unattended enrollment revoked; chat provider is ${host?.session.provider ?? settings.provider}.\n`,
    )
  }
  const rememberMode = async (): Promise<void> => {
    if (!host || io.canAutoReview !== true || io.isClosed) return
    const mode = host.taskMode === 'plan' ? ('plan' as const) : host.approvalMode
    const reviewer = settings.reviewer ?? (mode === 'auto' ? host.reviewProvider : undefined)
    if (settings.mode === mode && settings.reviewer === reviewer) {
      preferredMode = mode
      return
    }
    const next = { ...settings, mode, ...(reviewer ? { reviewer } : {}) }
    await preferences.save(next)
    settings = next
    preferredMode = mode
  }
  const configureReviewer = async (useSaved = false): Promise<boolean> => {
    if (!host) {
      io.write('Choose a chat model before selecting an Auto reviewer\n')
      return false
    }
    if (io.canAutoReview !== true || io.isClosed) {
      io.write('Auto reviewer setup requires a live interactive terminal\n')
      return false
    }
    const wasAuto = host.approvalMode === 'auto'
    const provider =
      useSaved && settings.reviewer && settings.reviewer !== 'none'
        ? settings.reviewer
        : await io.choose(
            'Auto reviewer',
            [
              {
                name: 'None',
                description: 'Manual and Plan remain available',
                value: 'none' as const,
              },
              {
                name: 'OpenAI',
                description: 'Fixed gpt-6-luna review model',
                value: 'openai' as const,
              },
              {
                name: 'OpenRouter',
                description: 'Fixed typesafe/jev-1.13 reviewer',
                value: 'openrouter' as const,
              },
            ],
            host.reviewProvider === 'openai' ? 1 : host.reviewProvider === 'openrouter' ? 2 : 0,
          )
    if (!provider || io.isClosed) return false
    if (provider === 'none') {
      const mode = host.taskMode === 'plan' ? ('plan' as const) : ('manual' as const)
      const next = { ...settings, reviewer: 'none' as const, mode }
      await preferences.save(next)
      settings = next
      preferredMode = mode
      host.setDecisionReview(undefined)
      io.setApprovalMode?.('manual')
      io.write('Auto reviewer: none\n')
      return false
    }
    const reviewerKey = reviewerKeys.get(provider)
    const current = reviewerKey ?? (await loadKey(provider))
    const key =
      useSaved && current
        ? current
        : await chooseSecureKey(io, credentials, {
            slot: provider,
            title: `${provider} reviewer`,
            ...(current
              ? {
                  current,
                  currentDescription: reviewerKey
                    ? 'Explicit reviewer key selected during this launch'
                    : 'Configured environment or OS provider key',
                }
              : {}),
            storageDescription:
              'Save this provider key for future launches; never plaintext settings',
            register,
          })
    if (!key || io.isClosed) return false
    const next = { ...settings, reviewer: provider }
    await preferences.save(next)
    settings = next
    reviewerKeys.set(provider, key)
    reviewerGeneration = randomUUID()
    const generation = reviewerGeneration,
      selectedHost = host
    const reviewEnv = { ...env, [envName(provider)]: key }
    host.setDecisionReview({
      provider: deferredDecisionProvider(
        { ...host.session, provider },
        reviewEnv,
        input.decisionProviderFactory ?? decisionProviderForSession,
      ),
      explicitReviewer: true,
      ledger: decisions,
      canAutoReview: io.canAutoReview === true,
      autoReviewThresholds: settings.autoReviewThresholds ?? {},
      accountRevision: () => generation,
      isAvailable: () =>
        thresholdPreferencesAvailable &&
        io.canAutoReview === true &&
        !io.isClosed &&
        host === selectedHost &&
        reviewerGeneration === generation,
    })
    io.setApprovalMode?.('manual')
    io.write(`Auto reviewer: ${provider} (saved)\n`)
    if (wasAuto) await restoreConversationMode(host, io, 'auto')
    return true
  }
  const setupReviewer = (): Promise<boolean> => configureReviewer(true)
  const configureAutoThreshold = async (line: string): Promise<void> => {
    const selectedHost = host,
      provider = selectedHost?.reviewProvider
    if (!selectedHost || !provider) {
      io.write('Choose this conversation’s Auto reviewer with /reviewer first\n')
      return
    }
    if (
      io.canAutoReview !== true ||
      io.isClosed ||
      selectedHost.running ||
      options.prompt !== undefined
    ) {
      io.write(
        'Auto threshold changes require an idle interactive conversation; no setting changed\n',
      )
      return
    }
    const binding = selectedHost.approvalEnrollmentBinding,
      previous = selectedHost.autoReviewThresholds
    const settingsRevision = reviewDigest(settings.autoReviewThresholds ?? {})
    const argument = line.trim().replace(/^\/auto-threshold\s*/, '')
    let next = { ...previous }
    if (!argument) {
      const picked = await chooseAutoReviewThreshold(io, provider, previous)
      if (!picked) return
      next = picked
    } else if (argument === 'default') delete next[provider]
    else next[provider] = parseAutoReviewThresholdPercent(argument)
    if (
      host !== selectedHost ||
      provider !== selectedHost.reviewProvider ||
      io.isClosed ||
      io.canAutoReview !== true ||
      selectedHost.running ||
      binding !== selectedHost.approvalEnrollmentBinding ||
      settingsRevision !== reviewDigest(settings.autoReviewThresholds ?? {})
    ) {
      io.write('Auto threshold context changed; reopen /auto-threshold. No setting changed\n')
      return
    }
    // Revoke before persistence; failed settings writes cannot leave relaxed Auto authority.
    selectedHost.setAutoReviewThresholds(next)
    selectedHost.setApprovalMode('manual')
    io.setApprovalMode?.('manual')
    const appliedBinding = selectedHost.approvalEnrollmentBinding
    // A later /new or launch must not silently re-enroll a revoked Auto choice.
    // Keep the in-memory choice revoked even when persistence fails.
    if (preferredMode === 'auto') preferredMode = 'manual'
    if (settings.mode === 'auto') settings = { ...settings, mode: 'manual' }
    try {
      await preferences.save({ ...settings, autoReviewThresholds: next })
    } catch (error) {
      if (
        host === selectedHost &&
        !selectedHost.running &&
        selectedHost.approvalEnrollmentBinding === appliedBinding
      )
        selectedHost.setAutoReviewThresholds(previous)
      throw error
    }
    settings = { ...settings, autoReviewThresholds: next }
    thresholdPreferencesAvailable = true
    io.write(
      `Auto threshold: ${provider} ${formatAutoReviewThreshold(resolveAutoReviewThreshold(provider, next).allowPermille)} saved. Auto disabled; select Auto again with /mode.\n`,
    )
  }
  const configureNotes = async (): Promise<void> => {
    const enableNotes = await io.choose(
      'Session notes · new-conversation default',
      [
        {
          name: 'Disable session notes by default',
          description: 'Other supported tools remain available',
          value: false,
        },
        {
          name: 'Enable session notes by default',
          description: 'Requires model tool support; writes are reviewed',
          value: true,
        },
      ],
      settings.enableNotes ? 1 : 0,
    )
    if (enableNotes === undefined || io.isClosed) return
    await save({ ...settings, enableNotes }, { notes: true })
    io.write('Session-note default saved for new conversations. Use /new when ready\n')
  }
  const configureMemoryDefault = async (): Promise<void> => {
    const enableMemory = await io.choose(
      'Persistent memory default · future launches',
      [
        {
          name: 'Disable memory by default',
          description: 'No saved memory is read or sent unless you enable it',
          value: false,
        },
        { name: 'Enable memory by default', description: MEMORY_DISCLOSURE, value: true },
      ],
      settings.enableMemory ? 1 : 0,
    )
    if (enableMemory === undefined || io.isClosed) return
    await save({ ...settings, enableMemory }, { memory: true })
    io.write('Memory default saved for future launches; this launch is unchanged\n')
  }
  const selectResume = async (): Promise<string | undefined> => {
    const sessions = await listSessions(store)
    const now = new Date()
    const choices = sessions
      .filter(session => !session.locked)
      .map(session => ({
        name: session.title,
        leadingText: formatSessionRelativeTime(session.updatedAt, now),
        description: `${formatSessionDate(session.updatedAt)} · ${session.model} · ${session.provider} · ${session.id}`,
        value: session.id,
      }))
    if (!choices.length) {
      io.write(
        'No unlocked valid sessions found. Check the previous process before removing a session lock\n',
      )
      return
    }
    return io.choose('Resume a local session', choices)
  }
  const manageMemories = async (): Promise<void> => {
    io.write(`${MEMORY_DISCLOSURE}\n`)
    for (;;) {
      if (io.isClosed) return
      let snapshot: Awaited<ReturnType<CliHost['listMemories']>> | undefined
      if (activeMemory && host) {
        try {
          snapshot = await host.listMemories()
          displayMemories(io, snapshot)
        } catch (error) {
          report(error)
        }
      }
      if (activeMemory && !host)
        io.write('Choose a model with /models before listing or changing saved memories\n')
      const choices = [
        {
          name: 'Back',
          description: 'Return to the conversation without changing memory',
          value: 'back',
        },
        ...(activeMemory
          ? [
              {
                name: 'Disable for this launch',
                description: 'Stop using saved context; retain existing records',
                value: 'off',
              },
            ]
          : [{ name: 'Enable for this launch', description: MEMORY_DISCLOSURE, value: 'on' }]),
        {
          name: 'Future launch default',
          description: `Memory ${settings.enableMemory ? 'enabled' : 'disabled'} by default; this launch is unchanged`,
          value: 'default',
        },
        ...(activeMemory && host
          ? [
              {
                name: 'Refresh memories',
                description: 'Reload current app-wide records',
                value: 'refresh',
              },
              ...(snapshot
                ? [
                    {
                      name: 'Add memory',
                      description: 'Enter content, then review the exact proposed change',
                      value: 'add',
                    },
                    ...(snapshot.memories.length
                      ? [
                          {
                            name: 'Edit memory',
                            description: 'Choose a displayed ID and revision',
                            value: 'edit',
                          },
                          {
                            name: 'Delete memory',
                            description: 'Choose a displayed ID and revision, then review deletion',
                            value: 'delete',
                          },
                        ]
                      : []),
                  ]
                : []),
            ]
          : []),
      ]
      const action = await io.choose(
        `Persistent memories · ${activeMemory ? 'enabled' : 'disabled'} for this launch`,
        choices,
      )
      if (action === undefined || action === 'back') return
      if (action === 'default') {
        await configureMemoryDefault()
        continue
      }
      if (action === 'on' || action === 'off') {
        activeMemory = action === 'on'
        host?.setMemoryEnabled(activeMemory)
        io.setContext?.(undefined, host?.canCompact ?? false)
        io.write(
          activeMemory
            ? 'Memory enabled for this launch\n'
            : 'Memory disabled for this launch; existing records retained\n',
        )
        continue
      }
      if (action === 'refresh' || !host || !snapshot) continue
      try {
        if (action === 'add') {
          const content = await io.askText('New app-wide memory · Escape cancels')
          if (content !== undefined && content.trim())
            await reviewMemoryChange(host, io, { kind: 'create', content })
          continue
        }
        const index = await io.choose(`Choose memory to ${action}`, [
          { name: 'Back', description: 'No memory change', value: -1 },
          ...snapshot.memories.map((item, index) => ({
            name: item.id,
            description: `revision ${item.revision} · ${JSON.stringify(item.content)}`,
            value: index,
          })),
        ])
        if (index === undefined || index < 0) continue
        const selectedMemory = snapshot.memories[index]
        if (!selectedMemory) continue
        if (action === 'edit') {
          const content = await io.askText(
            `Edit ${selectedMemory.id} · revision ${selectedMemory.revision} · Escape cancels`,
            selectedMemory.content,
          )
          if (content !== undefined && content.trim())
            await reviewMemoryChange(host, io, {
              kind: 'update',
              id: selectedMemory.id,
              expectedRevision: selectedMemory.revision,
              content,
            })
        } else if (action === 'delete')
          await reviewMemoryChange(host, io, {
            kind: 'delete',
            id: selectedMemory.id,
            expectedRevision: selectedMemory.revision,
          })
      } catch (error) {
        report(error)
      }
      // Reload after approval, cancellation or conflicts; never reuse a stale edit revision.
    }
  }
  const manageSkills = async (): Promise<void> => {
    io.write(`${SKILLS_DISCLOSURE}\n`)
    for (;;) {
      if (io.isClosed) return
      let snapshot: Awaited<ReturnType<CliHost['listSkills']>> | undefined
      if (activeSkills) {
        try {
          snapshot = await skills.snapshot()
          displaySkills(io, snapshot, skills.diagnostics)
        } catch (error) {
          report(error)
        }
      }
      const action = await io.choose(
        `Skills · ${activeSkills ? 'enabled' : 'disabled'} for this launch`,
        [
          { name: 'Back', description: 'Return to the conversation', value: 'back' },
          {
            name: activeSkills ? 'Disable for this launch' : 'Enable for this launch',
            description: SKILLS_DISCLOSURE,
            value: 'toggle',
          },
          ...(activeSkills
            ? [
                {
                  name: 'Refresh skills',
                  description: 'Reload metadata and diagnostics',
                  value: 'refresh',
                },
                ...(snapshot?.skills.length
                  ? [
                      {
                        name: 'Inspect SKILL.md',
                        description: 'View exact source as inert text',
                        value: 'inspect',
                      },
                    ]
                  : []),
                {
                  name: 'Create with agent',
                  description: 'Put a reviewed-save skill request in the composer',
                  value: 'create',
                },
              ]
            : []),
        ],
      )
      if (action === undefined || action === 'back') return
      if (action === 'toggle') {
        activeSkills = !activeSkills
        host?.setSkillsEnabled(activeSkills)
        io.setContext?.(undefined, host?.canCompact ?? false)
        continue
      }
      if (action === 'inspect' && snapshot) {
        const name = await io.choose('Inspect a skill', [
          { name: 'Back', value: '' },
          ...snapshot.skills.map(skill => ({
            name: skill.name,
            description: `${skill.readOnly ? 'read only · ' : ''}${skill.description}`,
            value: skill.name,
          })),
        ])
        if (name) {
          const content = snapshot.document(name)!.content
          const pages = Math.max(1, Math.ceil(content.length / 8192))
          let page = 0
          for (;;) {
            io.write(
              `SKILL.md ${JSON.stringify(name)} · page ${page + 1}/${pages} (inert exact-source portion):\n${JSON.stringify(content.slice(page * 8192, (page + 1) * 8192))}\n`,
            )
            const navigation = await io.choose('Inspect SKILL.md', [
              { name: 'Close', value: 'close' },
              ...(page > 0 ? [{ name: 'Previous page', value: 'previous' }] : []),
              ...(page + 1 < pages ? [{ name: 'Next page', value: 'next' }] : []),
            ])
            if (navigation === undefined || navigation === 'close') break
            page += navigation === 'next' ? 1 : -1
          }
        }
      } else if (action === 'create') {
        if (!host) {
          io.write('Choose a provider and model before drafting a skill\n')
          continue
        }
        const description = await io.askText('What should the new skill do? · Escape cancels')
        if (description?.trim()) {
          const prompt = skillCreationPrompt(description)
          if (io.setComposerDraft) io.setComposerDraft(prompt)
          else io.write(`Send this request to draft the skill:\n${prompt}\n`)
          return
        }
      }
    }
  }
  const openSession = async (selection: {
    resume?: string
    fresh?: boolean
    preservePlan?: boolean
  }): Promise<boolean> => {
    if (!selection.resume && !settings.model) return false
    if (!selection.resume) requireConnectedProvider(settings.provider)
    const capabilityNotice = selection.resume ? undefined : await hydrateModel()
    if (capabilityNotice === false) return false
    startupStage(selection.resume ? 'Restoring conversation…' : 'Preparing conversation…')
    await host?.drainMemory()
    await host?.drainSkills()
    const fresh = selection.resume
      ? undefined
      : newSession({
          provider: settings.provider,
          model: settings.model,
          reasoning: settings.reasoning,
          ...(settings.provider === 'chatgpt' && settings.chatgptAccountId
            ? { chatgptAccountId: settings.chatgptAccountId }
            : {}),
        })
    const nextRelease = await store.acquire(selection.resume ?? fresh!.id)
    candidate = { release: nextRelease }
    let nextHost: CliHost, nextSettings: TuiPreferences
    const previousRelease = release,
      previousHost = host
    try {
      const session = selection.resume ? await store.load(selection.resume) : fresh!
      if (selection.resume) requireConnectedProvider(session.provider)

      if (session.provider === 'chatgpt') {
        const account = await chatgptAuth.select(session.chatgptAccountId!)
        if (!account.planUsageEnabled)
          throw new Error(
            'ChatGPT plan usage is disabled. Use /account to enable it or explicitly choose another provider',
          )
        if (host?.session.chatgptAccountId !== session.chatgptAccountId) chatgptModels.clear()
        await confirmChatGptWelcome(io, chatgptAuth, account)
      }
      const sameModel = session.provider === settings.provider && session.model === settings.model
      const explicitResume = session.id === options.resume
      let metadata =
        knownModels.get(modelKey(session.provider, session.model, session.chatgptAccountId)) ??
        (session.provider === 'openai' ? documentedOpenAIModel(session.model) : undefined)
      if (!metadata && selection.resume) {
        const key =
            session.provider === 'chatgpt'
              ? session.chatgptAccountId
              : await loadKey(session.provider),
          controller = new AbortController()
        const dispose = io.onCancel(() => controller.abort())
        try {
          const hydrated = await hydrateModelCapabilities(
            catalog,
            session.provider,
            session.model,
            key,
            controller.signal,
          )
          metadata = hydrated.model
          if (
            session.provider === 'chatgpt' &&
            !hydrated.catalog?.models.some(model => model.id === session.model)
          )
            throw new Error(
              'This model is not listed for the selected ChatGPT account. Choose a current model with /models',
            )
          knownModels.set(
            modelKey(session.provider, session.model, session.chatgptAccountId),
            metadata,
          )
        } catch (error) {
          if (modelAccessDenied(error) || session.provider === 'chatgpt') throw error
          if (!controller.signal.aborted) report(error)
        } finally {
          dispose()
        }
        if (controller.signal.aborted || io.isClosed) {
          await discardCandidate()
          return false
        }
      }
      if (metadata?.conversation === 'unsupported')
        throw new Error(
          'This model is incompatible with vivi’s text-conversation endpoint. Choose a supported model with /models',
        )
      let capabilities =
        explicitResume && args.includes('--reasoning-capabilities')
          ? options.reasoningCapabilities
          : metadata?.reasoning === 'supported'
            ? metadata.efforts
            : sameModel
              ? settings.reasoningCapabilities
              : []
      if (
        session.reasoning &&
        session.reasoning !== 'default' &&
        !capabilities.includes(session.reasoning as ReasoningEffort)
      ) {
        const declared = await io.choose(
          `Resume requires verified support for reasoning '${session.reasoning}'`,
          [
            { name: 'Cancel resume', value: false },
            { name: 'I verified this model supports that effort', value: true },
          ],
        )
        if (!declared) {
          await discardCandidate()
          return false
        }
        capabilities = [session.reasoning as ReasoningEffort]
      }
      const declaredTools =
        args.includes('--tools') &&
        (explicitResume ||
          (session.provider === declaredToolTarget.provider &&
            session.model === declaredToolTarget.model))
      const enableTools = modelToolsEnabled(metadata, {
        disabled: args.includes('--no-tools'),
        declared: declaredTools,
        enabled: !sameModel || settings.enableTools,
      })
      const effective: CliOptions = {
        ...options,
        reasoningCapabilities: capabilities,
        ...(session.provider === 'chatgpt' ? { chatgptAuth } : {}),
        stream: metadata?.streaming === 'unsupported' ? false : settings.stream,
        enableTools,
        enableNotes: enableTools && settings.enableNotes,
        enableMemory: activeMemory,
        enableSkills: activeSkills,
        maxRounds: settings.maxRounds,
      }
      startupStage('Loading provider credentials…')
      await loadKey(session.provider)
      if (io.isClosed) {
        await discardCandidate()
        return false
      }
      const reviewerPreference = settings.reviewer
      const reviewer =
        reviewerPreference === 'none'
          ? undefined
          : (reviewerPreference ??
            (isReviewProvider(session.provider) ? session.provider : undefined))
      const reviewerKey = reviewer
        ? (reviewerKeys.get(reviewer) ?? (await loadKey(reviewer)))
        : undefined
      const selectedReviewer = reviewerPreference && !reviewerKey ? undefined : reviewer
      const reviewEnv = selectedReviewer
        ? { ...env, [envName(selectedReviewer)]: reviewerKey }
        : env
      const images = new FileImageAssets(join(options.sessionDirectory, 'images'), session.id)
      effective.imageAssets = images
      effective.imageCapability = metadata?.vision ?? 'unknown'
      if (metadata?.modelCapabilities) effective.imageModelCapabilities = metadata.modelCapabilities
      const generation = accountGeneration
      const accountAvailable = (): boolean => accountGeneration === generation
      if (session.provider === 'chatgpt') effective.chatgptIsCurrent = accountAvailable
      const rawProvider = providerFactory(session, effective, env)
      const provider =
        session.provider === 'chatgpt'
          ? bindChatGptAccount(rawProvider, {
              isCurrent: () => accountGeneration === generation && !io.isClosed,
              invalidate: async () => {
                if (accountGeneration !== generation) return
                accountGeneration = randomUUID()
                chatgptModels.clear()
                for (const key of knownModels.keys())
                  if (key.startsWith('chatgpt:')) knownModels.delete(key)
                nextHost.revokeApprovalEnrollment()
                nextHost.invalidateContext()
                io.setApprovalMode?.('manual')
                io.setContext?.(undefined, false)
                io.write(
                  'ChatGPT account access needs attention. Unattended permissions revoked; stopping owned background commands. Credentials were not deleted solely because inference was denied.\n',
                )
                await nextHost.stopAllBackgroundCommands()
              },
            })
          : rawProvider
      const web = await webConfiguration()
      if (io.isClosed) {
        await discardCandidate()
        return false
      }
      nextHost = new CliHost({
        provider,
        images,
        imageCapability: metadata?.vision ?? 'unknown',
        ...(metadata?.modelCapabilities
          ? { imageModelCapabilities: metadata.modelCapabilities }
          : {}),
        web,
        store,
        session,
        secrets,
        getContextLimits: () =>
          contextLimitsForModel(
            knownModels.get(modelKey(session.provider, session.model, session.chatgptAccountId)) ??
              (session.provider === 'openai' ? documentedOpenAIModel(session.model) : undefined),
          ),
        mcp,
        mcpSetup,
        onMcpNotice: message => io.write(`${message}\n`),
        onConversationNotice: message => io.write(`${message}\n`),
        enableTools: effective.enableTools,
        codeMode: activeCodeMode,
        enableNotes: effective.enableNotes,
        enableCommands: activeCommands,
        enableMemory: activeMemory,
        memory,
        enableSkills: activeSkills,
        skills,
        permissionApproval: {
          accountRevision: () => accountGeneration,
          isAvailable: () => accountAvailable() && io.canAutoReview === true && !io.isClosed,
        },
        skillSaveApproval: {
          isAvailable: () => accountAvailable() && io.canAutoReview === true && !io.isClosed,
          accountRevision: () => accountGeneration,
        },
        onSkillsNotice: message => io.write(`${message}\n`),
        ...(workspace ? { workspace } : {}),
        maxRounds: effective.maxRounds,
        ...(workspace
          ? {
              commandWorkspaceFactory: () =>
                TrustedCommandWorkspace.open(workspace.directory, commandEnv, secrets),
              commandApproval: {
                accountRevision: () => accountGeneration,
                isAvailable: () => accountAvailable() && io.canAutoReview === true && !io.isClosed,
              },
            }
          : {}),
        onMemoryNotice: message => io.write(`${message}\n`),
        onReviewNotice: (message, context) =>
          io.reviewNotice ? io.reviewNotice(message, context) : io.write(`${message}\n`),
        ...(io.canAutoReview === true && selectedReviewer
          ? {
              decisionReview: {
                provider: deferredDecisionProvider(
                  { ...session, provider: selectedReviewer },
                  reviewEnv,
                  input.decisionProviderFactory ?? decisionProviderForSession,
                ),
                ...(reviewerPreference ? { explicitReviewer: true as const } : {}),
                ledger: decisions,
                canAutoReview: true,
                accountRevision: () => accountGeneration,
                autoReviewThresholds: settings.autoReviewThresholds ?? {},
                isAvailable: () =>
                  accountAvailable() &&
                  thresholdPreferencesAvailable &&
                  io.canAutoReview === true &&
                  !io.isClosed,
              },
            }
          : {}),
        ...(io.canAskQuestions === true && io.askQuestions
          ? {
              questionHost: {
                ask: (request, { signal }) => io.askQuestions!(request, signal),
                isAvailable: () =>
                  accountAvailable() && io.canAskQuestions === true && !io.isClosed,
                accountRevision: () => accountGeneration,
              },
            }
          : {}),
        approve: (request, signal) => io.approve(request, signal),
        onEvent: event => io.event(event),
      })
      candidate.host = nextHost
      if (selection.preservePlan && previousHost?.taskMode === 'plan') nextHost.setTaskMode('plan')
      startupStage('Initializing conversation…')
      await nextHost.initialize()
      if (workspace && !effective.enableTools)
        io.write(
          'Workspace tools are unavailable for this model; choose a tool-capable model to read files\n',
        )
      if (io.isClosed) {
        await discardCandidate()
        return false
      }
      nextSettings = {
        ...settings,
        provider: session.provider,
        model: session.model,
        ...(session.provider === 'chatgpt' ? { chatgptAccountId: session.chatgptAccountId! } : {}),
        reasoning: session.reasoning ?? 'default',
        reasoningCapabilities: [...capabilities],
        enableTools: effective.enableTools,
        enableNotes: settings.enableNotes,
      }
      try {
        await previousHost?.shutdown()
      } catch (error) {
        sessionCleanupFailed = true
        throw error
      }
      if (io.isClosed) {
        await discardCandidate()
        return false
      }
    } catch (error) {
      await discardCandidate()
      throw error
    }
    releaseProcesses?.()
    release = nextRelease
    host = nextHost
    hostAccountGeneration = accountGeneration
    releaseProcesses = bindBackgroundProcessControls(host, io)
    activeSettings = nextSettings
    candidate = undefined
    await previousRelease?.().catch(report)
    await refreshChatContext(host, io)
    io.setToolEvidence?.(host.toolPresentationEvidence)
    io.setConversationErrors?.(host.conversationErrors)
    io.setImageSource?.(host.imageSource)
    io.setSession(host.session)
    io.setContext?.(host.contextUsage, host.canCompact)
    io.setTaskMode?.(host.taskMode)
    io.setApprovalMode?.('manual')
    if (!io.compactStartup)
      io.write(
        host.taskMode === 'plan'
          ? 'Mode: Plan · local-read task policy preserved; unattended enrollment revoked\n'
          : 'Approval mode: Manual\n',
      )
    startupStage('Restoring saved mode…')
    if (options.reviewer !== undefined && io.canAutoReview === true && !io.isClosed)
      await preferences.save(settings)
    if (
      !launchModePending &&
      !(selection.preservePlan && previousHost?.taskMode === 'plan') &&
      preferredMode !== 'manual'
    ) {
      try {
        await restoreConversationMode(host, io, preferredMode, setupReviewer, !io.compactStartup)
      } catch (error) {
        report(error)
      }
    }
    // Native transcript setup clears earlier loading output. Keep stale-cache
    // disclosure visible after that rebuild and before the first provider turn.
    if (capabilityNotice) io.write(capabilityNotice)
    if (host.session.provider === 'chatgpt') {
      const account = (await chatgptAuth.listAccounts()).find(
        account => account.id === host!.session.chatgptAccountId,
      )
      if (account && !io.compactStartup) io.write(chatGptPlanStatus(account))
    }
    return true
  }
  let workspaceNoticePending = true
  let reopenControls = false
  try {
    if (activeSkills && !io.compactStartup) io.write(`${SKILLS_DISCLOSURE}\n`)
    if (activeMemory && !io.compactStartup)
      io.write(`Memory enabled for this launch\n${MEMORY_DISCLOSURE}\n`)
    // Every launch begins in a clean composer, even before the first model selection.
    if (!settings.model) {
      if (io.setDraft) io.setDraft(settings.provider)
      else if (settings.provider !== 'chatgpt' || settings.chatgptAccountId)
        io.setSession(
          newSession({
            provider: settings.provider,
            ...(settings.provider === 'chatgpt' && settings.chatgptAccountId
              ? { chatgptAccountId: settings.chatgptAccountId }
              : {}),
            model: 'Choose a model with /models',
          }),
        )
    }
    if (!settings.model && !io.compactStartup)
      io.write(
        'vivi · fresh conversation · use /login to add a provider or /models to choose a model\n',
      )
    for (;;) {
      if (io.isClosed) {
        if (io.failed) await io.readLine('')
        return 0
      }
      if (selected) {
        if (reopenControls) {
          reopenControls = false
          io.setControlMode?.(false)
        }
        try {
          await openSession(selected)
        } catch (error) {
          report(error)
          if (options.prompt !== undefined) return 1
        }
        // A failed shutdown may have partially revoked its owner. Do not run again.
        if (sessionCleanupFailed) return 1
        selected = undefined
      }
      if (io.isClosed) continue
      if (launchModePending && host) {
        launchModePending = false
        await selectApprovalMode(
          host,
          io,
          async () => options.approvalMode,
          setupReviewer,
          !io.compactStartup,
        )
        await rememberMode()
      } else if (launchModePending && io.canAutoReview !== true) {
        launchModePending = false
        io.write(`${AUTO_REVIEW_UNAVAILABLE}\n`)
      }
      // Line-mode launch details follow session setup. Native details live in /session.
      if (workspaceNoticePending) {
        workspaceNoticePending = false
        if (workspace && !io.compactStartup)
          io.write(
            `${USER_SHELL_DISCLOSURE}\nWorkspace: ${JSON.stringify(workspace.directory)} · reads and reviewed text edits for this launch\nFiles read by tools are sent to the selected provider and saved in session history\n`,
          )
      }
      if (options.prompt !== undefined) {
        finishStartup()
        if (!host) {
          io.write('Choose a provider and model before running a prompt\n')
          return 1
        }
        if (options.prompt.trim() === '/compact') {
          return (await compactChatContext(host, io)) === 'cancelled' ? 130 : 0
        }
        if (options.prompt.trim() === '/context') {
          await refreshChatContext(host, io)
          io.write(
            `${formatContextDetails(host.contextUsage, knownModels.get(modelKey(host.session.provider, host.session.model, host.session.chatgptAccountId)))}\n`,
          )
          return 0
        }
        if (await runProcessControl(host, io, options.prompt)) return 0
        const controller = new AbortController()
        const dispose = io.onCancel(() => {
          controller.abort()
          host!.cancel()
        })
        try {
          const result = await sendChatTurn(host, io, options.prompt, controller.signal)
          if (io.failed) await io.readLine('')
          io.result(result)
          return result.status === 'error' ? 1 : result.status === 'cancelled' ? 130 : 0
        } finally {
          dispose()
        }
      }
      finishStartup()
      let line = reopenControls ? '/menu' : await io.readLine('Message')
      if (io.isClosed) continue
      if (line === undefined || line.trim() === '/exit') return 0
      let command = line.trim()
      if (command === '/clear') command = '/new'
      if (command === '/menu' || command === '/settings') {
        io.setControlMode?.(true)
        if (reopenControls) await io.showControlOutput?.()
        const actions = [
          { name: 'Continue conversation', value: 'continue' },
          { name: 'Log in to a provider', value: '/login' },
          { name: 'Log out of a provider', value: '/logout' },
          {
            name: 'ChatGPT accounts',
            description: 'Choose account/workspace or sign out',
            value: '/account',
          },
          { name: 'ChatGPT usage', description: CHATGPT_USAGE_URL, value: '/usage' },
          { name: 'Web provider', description: settings.webProvider ?? 'direct', value: '/web' },
          {
            name: 'Auto reviewer',
            description: host?.reviewProvider ?? 'None selected',
            value: '/reviewer',
          },
          {
            name: 'Auto threshold',
            description: host?.reviewProvider
              ? formatAutoReviewThreshold(
                  resolveAutoReviewThreshold(host.reviewProvider, host.autoReviewThresholds)
                    .allowPermille,
                )
              : 'Choose a reviewer first',
            value: '/auto-threshold',
          },
          { name: 'Choose model', value: '/models' },
          { name: 'Reasoning effort', value: '/effort' },
          { name: 'New conversation', value: '/new' },
          { name: 'Resume conversation', value: '/resume' },
          { name: 'Rename conversation', value: '/rename' },
          {
            name: 'Session details',
            description: 'Workspace, provider, permissions and data handling',
            value: '/session',
          },
          ...(host
            ? [
                {
                  name: 'Context details',
                  description: 'Request occupancy, capacity and output reserve',
                  value: '/context',
                },
              ]
            : []),
          ...(host?.canCompact
            ? [
                {
                  name: 'Compact context',
                  description: 'Summarize older provider context; retain the full transcript',
                  value: '/compact',
                },
              ]
            : []),
          {
            name: 'Mode',
            description: 'Manual / Auto review / Skip permissions / Plan',
            value: '/mode',
          },
          { name: 'Trusted commands', value: '/commands' },
          { name: 'Code Mode', description: codeModeStatus(), value: '/code-mode' },
          { name: 'Background processes', value: '/processes' },
          { name: 'Session notes', description: 'Default for new conversations', value: '/notes' },
          {
            name: 'Persistent memories',
            description: 'This launch and future-launch default',
            value: '/memories',
          },
          { name: 'Skills', value: '/skills' },
          { name: 'Project instructions', value: '/instructions' },
          {
            name: 'MCP connections',
            description: 'Trusted installed servers; human-reviewed tools and resource reads',
            value: '/mcp',
          },
          { name: 'Help', value: '/help' },
          { name: 'Quit', value: '/exit' },
        ]
        const sections = [
          {
            name: 'Models & providers',
            commands: ['/models', '/effort', '/login', '/logout', '/account', '/usage', '/web'],
          },
          {
            name: 'Conversation',
            commands: ['/new', '/resume', '/rename', '/session', '/context', '/compact'],
          },
          {
            name: 'Tools & context',
            commands: [
              '/code-mode',
              '/instructions',
              '/skills',
              '/memories',
              '/notes',
              '/mcp',
              '/processes',
            ],
          },
          { name: 'Permissions', commands: ['/mode', '/reviewer', '/auto-threshold', '/commands'] },
          { name: 'Application', commands: ['/help', '/exit'] },
        ]
        const menuActions = io.setControlMode
          ? sections.flatMap(section =>
              section.commands.flatMap(value =>
                actions
                  .filter(action => action.value === value)
                  .map(action => ({ ...action, section: section.name })),
              ),
            )
          : actions
        const action = await io.choose('Conversation actions', menuActions)
        if (!action || action === 'continue') {
          reopenControls = false
          io.setControlMode?.(false)
          continue
        }
        if (action === '/exit') return 0
        reopenControls = io.setControlMode !== undefined
        command = action
        line = action
      }
      // Direct slash commands use the same settings surfaces as the palette,
      // but return to the composer rather than reopening the command list.
      const directControls =
        !!io.setControlMode &&
        !reopenControls &&
        command.startsWith('/') &&
        !['/new', '/compact', '/queue send', '/mode cycle'].includes(command)
      if (directControls) {
        const name = command.split(/\s/)[0]!.slice(1)
        io.setControlMode?.(true, name.charAt(0).toUpperCase() + name.slice(1))
      }
      try {
        if (host && /^\/queue(?:\s|$)/.test(line.trim())) {
          if (hostAccountGeneration !== accountGeneration && /^\/queue\s+send$/.test(command)) {
            io.write('The selected account changed. Use /queue to recover queued messages\n')
            continue
          }
          try {
            await runSteeringCommand(host, io, line)
          } finally {
            io.setSession(host.session)
          }
          continue
        }
        if (
          host?.queuedMessages.length &&
          ['/new', '/resume', '/account', '/models', '/effort'].includes(command)
        ) {
          io.write(
            'Send or clear this conversation’s queued messages with /queue before changing conversations\n',
          )
          continue
        }
        if (command === '/new') {
          if (settings.model) selected = { fresh: true }
          else io.write('Use /login and /models to configure this fresh conversation\n')
          continue
        }
        if (command === '/resume') {
          const id = await selectResume()
          if (id && id !== host?.session.id) selected = { resume: id }
          continue
        }
        if (/^\/rename(?:\s|$)/.test(command)) {
          if (!host) {
            io.write('Choose a model before naming a session\n')
            continue
          }
          const current = host.session
          const supplied = command.replace(/^\/rename(?:\s+|$)/, '')
          const name =
            supplied ||
            (await io.askText('Session name · Escape cancels', sessionDisplayTitle(current)))
          if (name === undefined) continue
          try {
            await host.renameSession(name, current.titleRevision ?? 0)
          } finally {
            io.setSession(host.session)
          }
          io.write(`Session renamed: ${sessionDisplayTitle(host.session)}\n`)
          continue
        }
        if (command === '/web') {
          await configureWeb()
          continue
        }
        if (command === '/account') {
          await configureChatGptAccount()
          continue
        }
        if (command === '/usage') {
          if ((reopenControls || directControls) && io.showControlDetails)
            await io.showControlDetails({
              title: 'ChatGPT usage',
              sections: [{ title: 'Manage your plan', body: CHATGPT_USAGE_URL }],
            })
          else io.write(`Manage ChatGPT usage: ${CHATGPT_USAGE_URL}\n`)
          continue
        }
        if (command === '/reviewer') {
          await configureReviewer()
          continue
        }
        if (/^\/auto-threshold(?:\s|$)/.test(command)) {
          await configureAutoThreshold(command)
          continue
        }
        if (command === '/login') {
          await login()
          continue
        }
        if (command === '/logout') {
          await logout()
          continue
        }
        if (command === '/models') {
          const model = await chooseModel(
            hostAccountGeneration === accountGeneration ? (activeSettings ?? settings) : settings,
          )
          if (model) {
            await save(model)
            selected = { fresh: true, preservePlan: true }
          }
          continue
        }
        if (command === '/effort') {
          const effort = await chooseEffort(
            io,
            hostAccountGeneration === accountGeneration ? (activeSettings ?? settings) : settings,
          )
          if (effort) {
            await save(effort)
            selected = { fresh: true, preservePlan: true }
          }
          continue
        }
        if (command === '/notes') {
          await configureNotes()
          continue
        }
        if (command === '/code-mode') {
          const enabled = await io.choose(
            'Code Mode · saved for future launches',
            [
              { name: 'Off', description: 'Remove code_mode from the model’s tools', value: false },
              {
                name: 'On',
                description: 'Let JavaScript queries call the tools available on this turn',
                value: true,
              },
            ],
            activeCodeMode ? 1 : 0,
          )
          if (enabled === undefined || io.isClosed) continue
          try {
            const stored = (await preferences.load()) ?? DEFAULT_PREFERENCES
            await preferences.save({ ...stored, codeMode: enabled })
          } catch (error) {
            io.write(
              'Could not confirm saving Code Mode. The setting is unchanged for this launch.\n',
            )
            report(error)
            continue
          }
          settings = { ...settings, codeMode: enabled }
          if (io.isClosed) continue
          host?.setCodeModeEnabled(enabled)
          activeCodeMode = enabled
          io.setContext?.(undefined, false)
          io.write(`Code Mode: ${codeModeStatus()}\n`)
          continue
        }
        if (/^\/instructions(?:\s|$)/.test(command)) {
          if (!host) {
            io.write('Choose a model before inspecting project instructions\n')
            continue
          }
          try {
            await runInstructionsCommand(host, io, command)
          } finally {
            host.invalidateContext()
            io.setContext?.(undefined, false)
          }
          continue
        }
        if (command === '/skills') {
          try {
            await manageSkills()
          } finally {
            host?.invalidateContext()
            io.setContext?.(undefined, false)
          }
          continue
        }
        if (isMcpCommand(command)) {
          try {
            await runMcpCommand(io, command, {
              mcp: () => manageMcp(mcp, io, options.workspace, oauth),
            })
          } finally {
            host?.invalidateContext()
            io.setContext?.(undefined, false)
          }
          continue
        }
        if (command === '/memories') {
          try {
            await manageMemories()
          } finally {
            host?.invalidateContext()
            io.setContext?.(undefined, false)
          }
          continue
        }
        if (/^\/processes(?:\s|$)/.test(command)) {
          if (!host) io.write('No background processes in this session\n')
          else await runProcessControl(host, io, command)
          continue
        }
        if (/^\/commands(?:\s|$)/.test(command)) {
          if (!host && /^\/commands\s+off$/.test(command)) {
            activeCommands = false
            io.write('Command proposals disabled for this launch\n')
            continue
          }
          if (!host) {
            io.write('Choose a provider and model before enabling trusted commands\n')
            continue
          }
          if (hostAccountGeneration !== accountGeneration && /^\/commands\s+on$/.test(command)) {
            io.write(
              'The selected account changed. Use /new or /models before enabling trusted commands\n',
            )
            continue
          }
          await runCommandControl(host, io, command)
          io.setContext?.(undefined, host.canCompact)
          if (/^\/commands\s+off$/.test(command)) activeCommands = false
          else if (/^\/commands\s+on$/.test(command) && host.commandsEnabled) activeCommands = true
          continue
        }
        if (/^\/mode(?:\s|$)/.test(command)) {
          if (!host) {
            io.write('Choose a provider and model before selecting approval mode\n')
            continue
          }
          if (
            hostAccountGeneration !== accountGeneration &&
            command !== '/mode plan' &&
            command !== '/mode manual' &&
            !(command === '/mode cycle' && host.taskMode === 'plan')
          ) {
            host.setApprovalMode('manual')
            io.setApprovalMode?.('manual')
            io.write(
              'Approval mode: Manual. The selected account changed; use /new or /models before enrolling unattended permissions again\n',
            )
            continue
          }
          let selectedMode: string | undefined
          await runModeControl(
            host,
            io,
            command,
            async (title, choices, initialIndex) => {
              const mode = await io.choose(title, choices, initialIndex)
              selectedMode = mode
              return mode
            },
            setupReviewer,
          )
          await rememberMode()
          io.setContext?.(undefined, host.canCompact)
          if (
            selectedMode !== undefined &&
            selectedMode === (host.taskMode === 'plan' ? 'plan' : host.approvalMode)
          ) {
            reopenControls = false
            io.setControlMode?.(false)
          }
          continue
        }
        if (command === '/compact') {
          if (host && hostAccountGeneration !== accountGeneration) {
            const label =
              host.session.provider === 'chatgpt' ? 'ChatGPT account' : 'provider credential'
            io.write(
              'The selected ' +
                label +
                ' changed. Use /new or /models before compacting; no request was sent.\n',
            )
            continue
          }
          if (!host) {
            io.write('Choose a provider and model before compacting context\n')
            continue
          }
          reopenControls = false
          io.setControlMode?.(false)
          await compactChatContext(host, io)
          continue
        }
        if (command === '/context') {
          if (!host) {
            io.write('Choose a model before measuring context\n')
            continue
          }
          if (hostAccountGeneration !== accountGeneration) {
            io.write('The selected account changed. Use /new or /models before measuring context\n')
            continue
          }
          await refreshChatContext(host, io)
          const usage = host.contextUsage
          const model = knownModels.get(
            modelKey(host.session.provider, host.session.model, host.session.chatgptAccountId),
          )
          if ((reopenControls || directControls) && io.showControlDetails)
            await io.showControlDetails({
              title: 'Context',
              ...(usage?.contextWindow
                ? {
                    meter: {
                      label: usage.estimated ? 'Estimated input' : 'Input',
                      value: usage.inputTokens,
                      capacity: usage.contextWindow,
                    },
                  }
                : {}),
              fields: [
                { label: 'Model', value: host.session.model },
                {
                  label: 'Input tokens',
                  value: usage ? usage.inputTokens.toLocaleString() : 'Not measured',
                },
                {
                  label: usage?.limitSource?.kind === 'host' ? 'Working budget' : 'Capacity',
                  value: usage?.contextWindow?.toLocaleString() ?? 'Unknown',
                },
                {
                  label: 'Output reserve',
                  value: usage?.outputReserveTokens?.toLocaleString() ?? 'Unknown',
                },
              ],
              sections: [{ title: 'Request details', body: formatContextDetails(usage, model) }],
            })
          else io.write(`${formatContextDetails(usage, model)}\n`)
          continue
        }
        if (command === '/help') {
          if ((reopenControls || directControls) && io.showControlDetails)
            await io.showControlDetails({ title: 'Help', sections: HELP_SECTIONS })
          else io.write(COMMAND_HELP)
          continue
        }
        if (command === '/session') {
          const session = host?.session
          const output: string[] = []
          const write = (text: string): void => {
            output.push(text)
          }
          write(
            session
              ? `Session: ${session.id}\nName: ${sessionDisplayTitle(session)}\nMode: ${conversationModeLabel(host!.taskMode, host!.approvalMode)}\nSession tokens: ${formatUsage(session.usage)}\n${formatContextSummaryUsage(session)}${formatContextDetails(host!.contextUsage, knownModels.get(modelKey(session.provider, session.model, session.chatgptAccountId)))}\n`
              : 'Fresh conversation has no saved session until a model is selected\n',
          )
          write(
            workspace
              ? `Workspace: ${JSON.stringify(workspace.directory)} · reads and reviewed text edits for this launch\n`
              : 'Workspace: disabled\n',
          )
          if (session)
            write(
              `Provider: ${session.provider}\nModel: ${session.model}\nReasoning: ${session.reasoning ?? 'default'}\n`,
            )
          write(`Code Mode: ${codeModeStatus()}\n`)
          if (session?.provider === 'chatgpt') {
            const account = (await chatgptAuth.listAccounts()).find(
              account => account.id === session.chatgptAccountId,
            )
            if (account) write(chatGptPlanStatus(account))
          }
          if (host?.reviewProvider)
            write(
              `Auto reviewer: ${host.reviewProvider} · ${autoReviewDisclosure(host.reviewProvider, host.webProvider === 'deepseek')}\n`,
            )
          if (workspace)
            write(
              `Files read by tools are sent to the selected provider and saved in session history\n${USER_SHELL_DISCLOSURE}\n`,
            )
          if (activeMemory) write(`Memory enabled for this launch\n${MEMORY_DISCLOSURE}\n`)
          if (activeSkills) write(`${SKILLS_DISCLOSURE}\n`)
          if ((reopenControls || directControls) && io.showControlDetails)
            await io.showControlDetails({
              title: 'Session',
              fields: [
                {
                  label: 'Conversation',
                  value: session ? sessionDisplayTitle(session) : 'New conversation',
                },
                {
                  label: 'Model',
                  value: session ? `${session.provider} / ${session.model}` : 'Choose a model',
                },
                { label: 'Workspace', value: workspace?.directory ?? 'Disabled' },
              ],
              sections: [{ title: 'Session and permissions', body: output.join('') }],
            })
          else io.write(output.join(''))
          continue
        }
        if (command.startsWith('/')) {
          io.write('Unknown slash command. Use /help or Tab completion\n')
          continue
        }
        if (!line.trim()) continue
        if (!host) {
          io.write('Use /login and /models before sending a message\n')
          continue
        }
        if (hostAccountGeneration !== accountGeneration) {
          io.write(
            'The selected account changed. Use /new or /models before sending another message; no previous-account request was sent.\n',
          )
          continue
        }
        const controller = new AbortController()
        const dispose = io.onCancel(() => {
          controller.abort()
          host!.cancel()
        })
        try {
          const result = await sendChatTurn(host, io, line, controller.signal)
          io.result(result)
        } finally {
          dispose()
          io.setSession(host.session)
        }
      } catch (error) {
        report(error)
      } finally {
        if (directControls) {
          try {
            await io.showControlOutput?.(true)
          } finally {
            io.setControlMode?.(false)
          }
        }
      }
    }
  } finally {
    io.setControlMode?.(false)
    releaseProcesses?.()
    await discardCandidate()
    if (sessionCleanupFailed) {
      // Preserve the original failure and keep any incompletely shut-down owner locked.
      const reportCleanup = (error: unknown): void => {
        try {
          report(error)
        } catch {
          /* Preserve the primary error. */
        }
      }
      let shutdownConfirmed = false
      try {
        await host?.shutdown()
        shutdownConfirmed = true
      } catch (error) {
        reportCleanup(error)
      }
      await skills.drain({ close: true }).catch(reportCleanup)
      if (shutdownConfirmed) await release?.().catch(reportCleanup)
    } else {
      const errors: unknown[] = []
      let shutdownConfirmed = false
      try {
        await host?.shutdown()
        shutdownConfirmed = true
      } catch (error) {
        errors.push(error)
      }
      // Independent domain drains still run when process cleanup is uncertain.
      try {
        await skills.drain({ close: true })
      } catch (error) {
        errors.push(error)
      }
      // Keep writer ownership when this host may still have an active tree/effect.
      if (shutdownConfirmed)
        try {
          await release?.()
        } catch (error) {
          errors.push(error)
        }
      if (!shutdownConfirmed)
        throw new AggregateError(
          errors,
          'Process/session cleanup unconfirmed; session lock retained; inspect owned processes before restarting',
        )
      if (errors.length === 1) throw errors[0]
      if (errors.length) throw new AggregateError(errors, 'CLI session cleanup failed')
    }
  }
}
