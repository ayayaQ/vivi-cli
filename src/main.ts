#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { homedir } from 'node:os'
import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { AutomationIO } from './automation/automation.js'
import type { AutomationDependencies } from './automation/automation.js'
import { loadOutputSchema } from './automation/output-schema.js'
import type { OutputSchema } from './automation/output-schema.js'
import { createDeepSeekProvider } from '@ayayaq/vivi/providers/deepseek'
import { DEEPSEEK_WEB_DISCLOSURE } from './web/web-tools.js'
import type { CliWebConfiguration, CliWebProviderName } from './web/web-tools.js'
import { providerEnvironmentName, isReviewProvider } from './providers/provider-selection.js'
import { createOpenAIProvider } from '@ayayaq/vivi/providers/openai'
import { createOpenRouterProvider } from '@ayayaq/vivi/providers/openrouter'
import type { ReasoningEffort, ReasoningSelection } from '@ayayaq/vivi/providers/openrouter'
import type { ModelProvider } from '@ayayaq/vivi'
import { FileImageAssets } from './images/image-assets.js'
import type { CliImageAssets } from './images/image-assets.js'
import {
  createOpenAIDecisionProvider,
  createOpenRouterDecisionProvider,
} from '@ayayaq/vivi/decisions'
import type { DecisionProvider } from '@ayayaq/vivi/decisions'
import { CliHost } from './host.js'
import { FileMemoryStore } from './state/memory.js'
import { InstalledSkillStore } from './skills/installed-skills.js'
import { ReadOnlyWorkspace } from './workspace/workspace.js'
import { TrustedCommandWorkspace, captureCommandEnvironment } from './commands/commands.js'
import {
  FileSessionStore,
  environmentSecrets,
  isSessionId,
  newSession,
  redactSecrets,
} from './conversation/session.js'
import type { CliProviderName, CliSession } from './conversation/session.js'
import {
  TerminalIO,
  isMcpCommand,
  runMcpCommand,
  runChatLoop,
  selectApprovalMode,
  restoreConversationMode,
} from './terminal/terminal.js'
import type { ChatIO } from './terminal/terminal.js'
import type { InteractiveIO } from './application.js'
import type { Catalog, ModelEntry } from './providers/models.js'
import {
  ModelCatalog,
  hydrateModelCapabilities,
  modelAccessDenied,
  modelToolsEnabled,
  unknownModel,
  contextLimitsForModel,
} from './providers/models.js'
import type { CredentialStore } from './state/credentials.js'
import { createCredentialStore, validateApiKey } from './state/credentials.js'
import type { ApprovalMode } from './permissions/auto-review.js'
import { assertReviewTransportCurrent, recordReviewResponse } from './permissions/auto-review.js'
import { FileDecisionLedger } from './permissions/decision-ledger.js'
import { PreferenceStore, DEFAULT_PREFERENCES } from './state/preferences.js'
import { PromptHistoryStore } from './state/prompt-history.js'
import {
  formatAutoReviewThreshold,
  parseAutoReviewThresholdPercent,
  resolveAutoReviewThreshold,
} from './permissions/auto-review-settings.js'
import { McpConfigStore } from './mcp/mcp-config.js'
import { McpManager } from './mcp/mcp-manager.js'
import type { McpManagerOptions } from './mcp/mcp-manager.js'
import { manageMcp } from './mcp/mcp-controls.js'
import { McpOAuthControls } from './mcp/oauth/mcp-oauth-controls.js'
import { McpOAuthStore } from './mcp/oauth/mcp-oauth-store.js'
import type { McpOAuthControlsOptions } from './mcp/oauth/mcp-oauth-controls.js'
import { isMcpCliCommand, runMcpCli } from './mcp/mcp-cli.js'
import { ChatGptAuthManager } from './chatgpt/chatgpt-auth.js'
import { createChatGPTProvider } from './chatgpt/chatgpt-provider.js'
import { ChatGPTModelCatalog } from './chatgpt/chatgpt-models.js'
import { bindChatGptAccount, chatGptPlanStatus } from './chatgpt/chatgpt-controls.js'
import type { ChatGptAuth } from './chatgpt/chatgpt-controls.js'
import { isChatGptCliCommand, runChatGptCli } from './chatgpt/chatgpt-cli.js'

export interface CliOptions {
  /** Explicit launch mode override; interactive selections become the remembered preference. */
  approvalMode: ApprovalMode
  provider?: CliProviderName
  chatgptAccountId?: string
  webProvider?: CliWebProviderName
  reviewer?: 'openai' | 'openrouter' | 'none'
  model?: string
  reasoning?: string
  reasoningCapabilities: ReasoningEffort[]
  resume?: string
  sessionDirectory: string
  workspace?: string
  stream: boolean
  tui: boolean
  codeMode?: boolean
  enableNotes: boolean
  enableMemory: boolean
  /** Launch-only command proposal availability, never process execution authority. */
  enableCommands: boolean
  enableSkills: boolean
  skillsDirectories: string[]
  enableTools: boolean
  startNew: boolean
  maxRounds: number
  prompt?: string
  help: boolean
  /** Opt-in single-turn machine protocol; never a saved preference. */
  jsonl?: boolean
  outputSchema?: string
  /** Ephemeral host-owned runtime capabilities, never command-line or saved preference inputs. */
  imageAssets?: CliImageAssets
  imageCapability?: import('./providers/models.js').Capability
  imageModelCapabilities?: import('@ayayaq/vivi/providers/models').ModelCapabilities
  /** Runtime-only selected-registration credential resolver; never serialized. */
  chatgptAuth?: ChatGptAuth
  chatgptIsCurrent?: () => boolean
}
export const HELP = `vivi - a shared-agent terminal application

Usage: vivi --provider openai|openrouter|deepseek|chatgpt --model MODEL [options]
       vivi auth login|list|logout|usage
       vivi --resume SESSION_ID [options]
       vivi mcp add|list|login|connect|logout|remove   Provider-independent MCP setup
       vivi                       Interactive setup and saved defaults (Bun)

  --provider NAME             openai (default), openrouter, deepseek or chatgpt
  --chatgpt-account ID         Exact ChatGPT account/workspace registration from vivi auth list
  --web-provider NAME         direct (keyless default), deepseek (explicit paid opt-in), disabled
  --reviewer NAME             Explicit Auto reviewer: openai, openrouter or none (remembered)
  --model MODEL               Required for a new session
  --reasoning LEVEL           default, disabled/none, minimal, low, medium, high, xhigh, max
  --reasoning-capabilities CSV Host-declared efforts; reviewed ChatGPT models need no declaration
  --new                       Start a new session (the default)
  --resume UUID               Resume a local session with its original provider/model
  --session-dir PATH          Private session directory (default ~/.vivi/sessions)
  --code-mode                 Let JavaScript queries call this turn's enabled tools
  --workspace PATH            Folder for reads and reviewed text edits (default: launch directory)
  --no-workspace              Disable workspace files for this launch
  --diagnose-input            Offline full-screen Enter modifier probe; no provider or saved state
  --prompt TEXT               Run one turn and exit
  --jsonl                     Versioned JSONL automation; requires --prompt; noninteractive Manual only
  --output-schema PATH        Validate final JSON against a local schema (requires --jsonl)
  --no-stream                 Display accepted complete messages only
  --approval-mode MODE        manual, auto or skip; overrides the remembered mode
  --tui / --no-tui            OpenTUI full-screen / accessible line mode
  --tools / --no-tools        Declare tool support / use chat only
  --enable-notes              Enable session-only reviewed notes (default)
  --disable-notes             Disable session notes for this launch
  --enable-memory             Use reviewed app-wide saved context (plaintext local storage)
  --disable-memory            Override saved memory defaults for this launch
  --enable-commands           Allow command proposals (default); every start needs human approval
  --disable-commands          Disable command proposals for this launch
  --skills-dir PATH           Explicit read-only standard skills root (repeatable, max 8)
  --no-skills                 Disable skills for this launch
  --max-rounds NUMBER         Bounded provider rounds, 1..100 (default 25)
  --help                      Show this help

Credentials: API keys via environment or masked /provider setup; official ChatGPT sign-in via vivi auth login or /provider.
ChatGPT uses your saved Auto reviewer; configure it once with /reviewer and a supported API credential.
All four modes and the Auto reviewer are remembered across conversations and launches. Skip permissions bypasses human and AI review. Hard denials remain; unsandboxed commands can act beyond the workspace.
Full-screen UI requires Bun >=1.3.0; Node >=26.4 supports line/piped mode.
Ctrl-C or Escape cancels an active turn; /exit quits; /session prints its name, id and usage; /rename NAME changes its name.
Streaming is display-only. Notes never access other files; piped approval is denied.
Saved memory is off by default. When enabled, it is sent to the selected provider.
Workspace defaults to the directory where vivi was launched; --workspace overrides it, --no-workspace disables it.
Selected files may be sent to your provider and saved in session history.
Workspace tools omit symlinks and private/ignored files; text writes require review; this is not an OS sandbox.
/commands off disables command proposals and /commands on restores them for this launch/session. Manual asks before each unsandboxed launch and Auto reviews the exact command for risk. Piped input cannot grant approval.
/processes lists background jobs; /processes logs ID, stop ID, restart ID and stop-all manage them. F6 stops the selected background job; F7 stops all, including while the agent works.
/memories lists, adds, edits, deletes, enables or disables saved memory.
/mode selects Manual / Auto review / Skip permissions / Plan; /mode plan enters read-only planning and /mode manual returns to human-reviewed execution.
/auto-threshold [90–100|default] saves this reviewer’s requirement cutoff (0.1 percentage-point steps); changes disable Auto; select Auto again with /mode.
Public fetch_url reads bounded public HTTPS pages through host review; no login, cookies, JavaScript, downloads or private/local targets.
Auto review assesses eligible tool calls for risk and may add API charges. This includes shell launches, workspace and memory changes, skill saves, connected MCP calls and web requests.
/skills lists and inspects instruction-only skills; creation uses reviewed agent drafts.
/mcp configures trusted installed stdio servers and Streamable HTTP endpoints; fresh human connection approval is required.
MCP connections start disabled each launch. HTTPS entries guide reviewed browser sign-in and public client setup; browser sign-in and connection use one reviewed setup approval. Approved sign-in can be saved in OS-protected encrypted storage and refreshed before a later approved Connect. Explicit session-only sign-in is available; Sign out forgets saved tokens locally. Remote operations on connected servers use the active permission mode.
Skills are app-wide standard SKILL.md files. Metadata and selected text go to your provider.
The bundled creator is read-only. Scripts are never executed; workspace skills are never auto-loaded.
`
const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
/** Only CLI callers supplying their captured launch directory get a default workspace. */
export function parseArguments(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  interactiveSetup = false,
  launchDirectory?: string,
): CliOptions {
  const options: CliOptions = {
    reasoningCapabilities: [],
    sessionDirectory: env.VIVI_SESSION_DIR ?? join(homedir(), '.vivi', 'sessions'),
    approvalMode: 'manual',
    stream: true,
    tui: true,
    enableNotes: true,
    enableMemory: false,
    enableCommands: true,
    enableSkills: true,
    skillsDirectories: [],
    enableTools: true,
    startNew: false,
    maxRounds: 25,
    help: false,
    jsonl: false,
    ...(launchDirectory === undefined ? {} : { workspace: launchDirectory }),
  }
  let explicitlyNew = false
  let explicitWorkspace = false
  let noWorkspace = false
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]
    const value = (): string => {
      const next = args[++index]
      if (next === undefined || next.startsWith('--') || next.length === 0)
        throw new Error('Missing option value; use --help')
      return next
    }
    switch (argument) {
      case '--help':
      case '-h':
        options.help = true
        break
      case '--provider': {
        const name = value()
        if (name !== 'openai' && name !== 'openrouter' && name !== 'deepseek' && name !== 'chatgpt')
          throw new Error('Provider must be openai, openrouter, deepseek or chatgpt')
        options.provider = name
        break
      }
      case '--chatgpt-account': {
        const id = value()
        if (!/^[a-f0-9]{64}$/.test(id))
          throw new Error('Use an exact ChatGPT account registration ID from vivi auth list')
        options.chatgptAccountId = id
        break
      }
      case '--web-provider': {
        const name = value()
        if (!['direct', 'deepseek', 'disabled'].includes(name))
          throw new Error('Web provider must be direct, deepseek or disabled')
        options.webProvider = name as CliWebProviderName
        break
      }
      case '--reviewer': {
        const name = value()
        if (name !== 'none' && !isReviewProvider(name))
          throw new Error('Reviewer must be openai, openrouter or none')
        options.reviewer = name
        break
      }
      case '--model':
        options.model = value()
        break
      case '--reasoning': {
        const level = value()
        options.reasoning = level === 'disabled' ? 'none' : level
        break
      }
      case '--reasoning-capabilities': {
        const values = value().split(',')
        if (!values.every(effort => efforts.includes(effort as ReasoningEffort)))
          throw new Error('Invalid reasoning capabilities')
        options.reasoningCapabilities = [...new Set(values)] as ReasoningEffort[]
        break
      }
      case '--resume':
        options.resume = value()
        break
      case '--session-dir':
        options.sessionDirectory = value()
        break
      case '--code-mode':
        options.codeMode = true
        break
      case '--workspace':
        explicitWorkspace = true
        options.workspace = value()
        break
      case '--no-workspace':
        noWorkspace = true
        delete options.workspace
        break
      case '--enable-commands':
        options.enableCommands = true
        break
      case '--disable-commands':
        options.enableCommands = false
        break
      case '--prompt':
        options.prompt = value()
        break
      case '--jsonl':
        options.jsonl = true
        break
      case '--output-schema':
        options.outputSchema = value()
        break
      case '--new':
        explicitlyNew = true
        options.startNew = true
        break
      case '--no-stream':
        options.stream = false
        break
      case '--approval-mode': {
        const mode = value()
        if (mode !== 'manual' && mode !== 'auto' && mode !== 'skip')
          throw new Error('Approval mode must be manual, auto or skip')
        options.approvalMode = mode
        break
      }
      case '--tui':
        options.tui = true
        break
      case '--no-tui':
        options.tui = false
        break
      case '--enable-notes':
        options.enableNotes = true
        break
      case '--disable-notes':
        options.enableNotes = false
        break
      case '--enable-memory':
        options.enableMemory = true
        break
      case '--disable-memory':
        options.enableMemory = false
        break
      case '--no-skills':
        options.enableSkills = false
        break
      case '--skills-dir': {
        if (options.skillsDirectories.length >= 8)
          throw new Error('At most eight explicit skills directories are supported')
        const directory = value()
        options.skillsDirectories.push(
          launchDirectory === undefined ? resolve(directory) : resolve(launchDirectory, directory),
        )
        break
      }
      case '--tools':
        options.enableTools = true
        break
      case '--no-tools':
        options.enableTools = false
        break
      case '--max-rounds': {
        const count = Number(value())
        if (!Number.isInteger(count) || count < 1 || count > 100)
          throw new Error('max-rounds must be an integer from 1 to 100')
        options.maxRounds = count
        break
      }
      default:
        throw new Error(
          'Unknown argument; credentials are accepted only through environment variables. Use --help',
        )
    }
  }
  if (explicitWorkspace && noWorkspace)
    throw new Error('Use either --workspace PATH or --no-workspace, not both')
  if (options.workspace !== undefined && launchDirectory !== undefined) {
    options.workspace = resolve(launchDirectory, options.workspace)
  }
  if (options.jsonl) {
    if (options.prompt === undefined || !options.prompt.trim())
      throw new Error('--jsonl requires a nonempty --prompt')
    if (options.help || args.includes('--tui') || options.approvalMode !== 'manual')
      throw new Error('--jsonl requires noninteractive Manual mode without --help or --tui')
    options.tui = false
  } else if (options.outputSchema !== undefined) throw new Error('--output-schema requires --jsonl')
  if (options.help) return options
  if (options.chatgptAccountId && options.provider !== 'chatgpt' && !options.resume)
    throw new Error('--chatgpt-account requires --provider chatgpt')
  if (options.resume && options.chatgptAccountId)
    throw new Error(
      'Resumed sessions retain their ChatGPT account registration; omit --chatgpt-account',
    )
  if (options.resume && (!isSessionId(options.resume) || explicitlyNew))
    throw new Error('Use a valid session UUID and either new or resume')
  if (
    options.resume &&
    (options.provider !== undefined ||
      options.model !== undefined ||
      options.reasoning !== undefined)
  ) {
    throw new Error(
      'Resumed sessions retain their provider, model and reasoning; omit selection flags',
    )
  }
  const mcpPrompt = !options.jsonl && options.prompt !== undefined && isMcpCommand(options.prompt)
  if (
    !options.resume &&
    ((!options.model && !interactiveSetup && !mcpPrompt) ||
      (options.model !== undefined &&
        (!options.model || options.model.length > 200 || options.model.trim() !== options.model)))
  ) {
    throw new Error('A new session requires --model with a bounded model identifier')
  }
  if (
    options.reasoning !== undefined &&
    options.reasoning !== 'default' &&
    !efforts.includes(options.reasoning as ReasoningEffort)
  )
    throw new Error('Invalid reasoning level')
  // ChatGPT support is checked after selected-account discovery and reviewed
  // metadata enrichment. Parsing a slug is never evidence of account access.
  if (
    options.provider !== 'chatgpt' &&
    options.reasoning &&
    options.reasoning !== 'default' &&
    !options.reasoningCapabilities.includes(options.reasoning as ReasoningEffort)
  ) {
    throw new Error(
      'Selected reasoning requires explicit --reasoning-capabilities from your model’s supported efforts',
    )
  }
  // Never echo a rejected value. Credential-bearing flags are refused before provider construction.
  const secrets = environmentSecrets(env)
  for (const argument of args) {
    if (secrets.some(secret => argument.includes(secret)))
      throw new Error('CLI arguments must not contain environment credentials')
  }
  return options
}

export function reasoningPolicy(level?: string): ReasoningSelection {
  if (level === undefined || level === 'default') return { mode: 'default' }
  if (level === 'none' || level === 'disabled') return { mode: 'disabled' }
  if (!efforts.includes(level as ReasoningEffort)) throw new Error('Invalid reasoning level')
  return { mode: 'effort', effort: level as Exclude<ReasoningEffort, 'none'> }
}

export function supportsBunTui(version: string | undefined = process.versions.bun): boolean {
  const match = version?.match(/^(\d+)\.(\d+)\.(\d+)/)
  return Boolean(
    match && (Number(match[1]) > 1 || (Number(match[1]) === 1 && Number(match[2]) >= 3)),
  )
}

export function providerForSession(
  session: CliSession,
  options: CliOptions,
  env: NodeJS.ProcessEnv,
): ModelProvider {
  if (session.provider === 'chatgpt') {
    const auth = options.chatgptAuth,
      accountId = session.chatgptAccountId
    if (!auth || !accountId)
      throw new Error('Choose a signed-in ChatGPT account with /provider or vivi auth login')
    return createChatGPTProvider({
      model: session.model,
      accountId,
      accessToken: signal => auth.accessToken(accountId, signal),
      ...(options.chatgptIsCurrent ? { isCurrent: options.chatgptIsCurrent } : {}),
      reasoning: reasoningPolicy(session.reasoning),
      supportedReasoningEfforts: options.reasoningCapabilities,
      stream: options.stream,
      ...(options.imageAssets
        ? {
            resolveImage: (reference: import('@ayayaq/vivi').ToolImageReference) =>
              options.imageAssets!.resolve(reference),
          }
        : {}),
      ...(options.imageModelCapabilities
        ? { modelCapabilities: options.imageModelCapabilities }
        : {}),
    })
  }
  const name = providerEnvironmentName(session.provider)
  const apiKey = env[name]
  if (!apiKey) throw new Error(`Set ${name} in your environment`)
  const common = {
    model: session.model,
    apiKey,
    reasoning: reasoningPolicy(session.reasoning),
    supportedReasoningEfforts: options.reasoningCapabilities,
    stream: options.stream,
    ...(options.imageAssets
      ? {
          resolveImage: (reference: import('@ayayaq/vivi').ToolImageReference) =>
            options.imageAssets!.resolve(reference),
        }
      : {}),
    ...(options.imageModelCapabilities
      ? { modelCapabilities: options.imageModelCapabilities }
      : {}),
  }
  switch (session.provider) {
    case 'openai':
      return createOpenAIProvider(common)
    case 'deepseek':
      return createDeepSeekProvider(common)
    case 'openrouter':
      return createOpenRouterProvider({
        ...common,
        requireSupportedParameters:
          options.enableTools ||
          (session.reasoning !== undefined && session.reasoning !== 'default'),
      })
    default:
      throw new Error('Unsupported chat provider')
  }
}

/** Dedicated fixed-model review on the selected existing account; never discover or copy credentials. */
export function decisionProviderForSession(
  session: CliSession,
  env: NodeJS.ProcessEnv,
  beforeRequest?: () => void,
): DecisionProvider {
  if (!isReviewProvider(session.provider))
    throw new Error(
      'This chat provider is not an Auto reviewer. Choose a separately configured OpenAI or OpenRouter reviewer explicitly with /reviewer',
    )
  const name = providerEnvironmentName(session.provider)
  const apiKey = (): string => {
    beforeRequest?.()
    const key = env[name]
    if (!key) throw new Error(`The selected ${session.provider} account has no existing API key`)
    return key
  }
  const guardedFetch: typeof fetch = (input, init) => {
    beforeRequest?.()
    return globalThis.fetch(input, init)
  }
  if (session.provider === 'openrouter')
    return createOpenRouterDecisionProvider({ apiKey, timeoutMs: 8_000, fetch: guardedFetch })
  const provider: DecisionProvider = {
    id: 'openai',
    model: 'gpt-6-luna',
    evaluate: (request, signal) =>
      createOpenAIDecisionProvider({
        apiKey,
        timeoutMs: 8_000,
        fetch: async (input, init) => {
          const response = await guardedFetch(input, init)
          recordReviewResponse(request, response)
          return response
        },
      }).evaluate(request, signal),
  }
  return Object.freeze(provider)
}

/** Construct only when an enrolled eligible action actually requests review. */
export function deferredDecisionProvider(
  session: CliSession,
  env: NodeJS.ProcessEnv,
  factory: typeof decisionProviderForSession,
): DecisionProvider {
  if (!isReviewProvider(session.provider))
    throw new Error('Choose an OpenAI or OpenRouter reviewer explicitly with /reviewer')
  const reviewProvider = session.provider
  const model = reviewProvider === 'openai' ? 'gpt-6-luna' : 'typesafe/jev-1.13'
  return {
    id: reviewProvider,
    model,
    evaluate: (request, signal) => {
      // A new request-bound closure cannot be confused with a later review after timeout.
      const provider = factory(session, env, () => assertReviewTransportCurrent(request))
      if (provider.id !== reviewProvider || provider.model !== model)
        throw new Error(
          'Decision provider does not match the selected account and fixed review model',
        )
      return provider.evaluate(request, signal)
    },
  }
}

export interface MainDependencies {
  io?: ChatIO
  tuiIO?: InteractiveIO
  providerFactory?: typeof providerForSession
  decisionProviderFactory?: typeof decisionProviderForSession
  credentials?: CredentialStore
  catalog?: Catalog
  launchDirectory?: string
  chatgptAuth?: ChatGptAuth
  mcpManagerFactory?: (options: McpManagerOptions) => McpManager
  mcpOAuth?: Omit<McpOAuthControlsOptions, 'registerSecrets' | 'secrets'>
  inputDiagnostic?: () => Promise<string>
  automation?: AutomationDependencies
}

/** Injection avoids provider calls and real terminal use in tests; importing this module does nothing. */
export async function main(
  args: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  dependencies: MainDependencies = {},
): Promise<number> {
  if (!args.includes('--jsonl')) return mainInternal(args, env, dependencies)
  const automation = new AutomationIO(environmentSecrets(env), dependencies.automation)
  let status = 1,
    schema: OutputSchema | undefined
  try {
    await automation.started()
    try {
      // Validate before session/profile/catalog/provider side effects. Unknown
      // subcommands and diagnostics are intentionally not automation commands.
      const options = parseArguments(
        args,
        env,
        false,
        dependencies.launchDirectory ?? process.cwd(),
      )
      automation.schemaMode = options.outputSchema !== undefined
      if (options.outputSchema !== undefined)
        schema = await loadOutputSchema(options.outputSchema, automation.secrets)
    } catch {
      automation.failure(
        'invalid_configuration',
        2,
        'Invalid automation arguments or output schema',
      )
      return await automation.finish(2)
    }
    if (!automation.signal.aborted) {
      status = await mainInternal(
        args,
        env,
        { ...dependencies, io: automation },
        automation,
        schema,
      )
    }
  } catch (error) {
    automation.caught(error)
  }
  return automation.finish(
    status,
    schema ? (content, secrets) => schema!.validate(content, secrets) : undefined,
  )
}

async function mainInternal(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  dependencies: MainDependencies,
  automation?: AutomationIO,
  schema?: OutputSchema,
): Promise<number> {
  const report = (text: string): void => {
    if (automation) automation.write(text)
    else process.stderr.write(text)
  }
  // MCP setup is independent of chat credentials, sessions and full-screen startup.
  if (isMcpCliCommand(args)) return runMcpCli(args, env, dependencies)
  if (isChatGptCliCommand(args)) return runChatGptCli(args, env, dependencies)
  // This isolated path never reads credentials, preferences, workspace or sessions.
  if (args.includes('--diagnose-input')) {
    if (args.length !== 1) {
      report('Use --diagnose-input by itself\n')
      return 1
    }
    if (
      !dependencies.inputDiagnostic &&
      (!supportsBunTui() || !process.stdin.isTTY || !process.stdout.isTTY)
    ) {
      report(
        'Input diagnostics require Bun >=1.3.0 in an interactive terminal. Run vivi --diagnose-input there.\n',
      )
      return 1
    }
    try {
      const diagnose =
        dependencies.inputDiagnostic ??
        (await import('./terminal/input-diagnostic.js')).runInputDiagnostic
      process.stdout.write(await diagnose())
      return 0
    } catch {
      report(
        'Input diagnostic failed; no input contents were saved or reported. Close this terminal tab if restoration failed.\n',
      )
      return 1
    }
  }
  let io: ChatIO | undefined
  let release: (() => Promise<void>) | undefined
  let host: CliHost | undefined
  let mcp: McpManager | undefined
  let oauth: McpOAuthControls | undefined
  let chatgptAuth: ChatGptAuth | undefined
  env = { ...env }
  const secrets = environmentSecrets(env)
  const closeIO = (): boolean => {
    const closing = io
    if (!closing) return false
    io = undefined
    const failedBeforeClose = closing.failed
    closing.close()
    if (!failedBeforeClose && closing.failed) {
      report(
        'vivi: terminal cleanup failed. Close this terminal window or tab before restarting vivi.\n',
      )
      return true
    }
    return false
  }
  try {
    // Capture before any async setup. Never use the install/bin or private profile folder.
    // Help and opt-outs do not need a usable cwd; injected directories keep tests isolated.
    const launchDirectory =
      dependencies.launchDirectory ??
      (args.includes('--no-workspace') || args.includes('--help') || args.includes('-h')
        ? undefined
        : process.cwd())
    const interactive =
      !automation &&
      (dependencies.tuiIO !== undefined ||
        (!dependencies.io &&
          Boolean(process.stdin.isTTY && process.stdout.isTTY) &&
          !args.includes('--no-tui') &&
          (!args.includes('--prompt') || args.includes('--tui')) &&
          !args.includes('--help') &&
          !args.includes('-h')))
    if (interactive && !dependencies.tuiIO && !supportsBunTui()) {
      throw new Error(
        'The full-screen UI requires Bun >=1.3.0. Install Bun from https://bun.sh, then run bun dist/main.js. Use --no-tui --model MODEL for Node line mode.',
      )
    }
    const options = parseArguments(args, env, interactive, launchDirectory)
    if (interactive) {
      const { runApplication } = await import('./application.js')
      const tui =
        dependencies.tuiIO ??
        (await (
          await import('./terminal/tui/tui.js')
        ).OpenTuiIO.create({
          stream: options.stream,
          secrets,
          statusEnvironment: env,
          promptHistoryStore: new PromptHistoryStore(options.sessionDirectory),
          oneShot: options.prompt !== undefined,
        }))
      io = tui
      const status = await runApplication({
        io: tui,
        options,
        args,
        env,
        secrets,
        ...(dependencies.credentials ? { credentials: dependencies.credentials } : {}),
        ...(dependencies.catalog ? { catalog: dependencies.catalog } : {}),
        ...(dependencies.chatgptAuth ? { chatgptAuth: dependencies.chatgptAuth } : {}),
        ...(dependencies.mcpManagerFactory
          ? { mcpManagerFactory: dependencies.mcpManagerFactory }
          : {}),
        ...(dependencies.mcpOAuth ? { mcpOAuth: dependencies.mcpOAuth } : {}),
        registerSecret: secret => {
          if (!secrets.includes(secret)) secrets.push(secret)
        },
        providerFactory: dependencies.providerFactory ?? providerForSession,
        decisionProviderFactory: dependencies.decisionProviderFactory ?? decisionProviderForSession,
      })
      const cleanupFailed = closeIO()
      return cleanupFailed && status === 0 ? 1 : status
    }
    io =
      dependencies.io ??
      new TerminalIO({
        stream: options.stream,
        tui: false,
        secrets,
        statusEnvironment: env,
        programStatusEnabled: !options.help,
        oneShot: options.prompt !== undefined,
      })
    if (options.help) {
      io.write(HELP)
      return 0
    }
    if (
      !automation &&
      options.prompt !== undefined &&
      /^\/auto-threshold(?:\s|$)/.test(options.prompt.trim())
    ) {
      io.write(
        'Auto threshold changes require an idle interactive conversation; no setting changed\n',
      )
      return 0
    }
    let secretTargets: (values: readonly string[]) => void = () => undefined
    const registerMcpSecrets = (values: readonly string[]): void => {
      const fresh = values.filter(value => value && !secrets.includes(value))
      secrets.push(...fresh)
      mcp!.addSecrets(fresh)
      secretTargets(fresh)
      io?.addSecrets?.(fresh)
    }
    oauth = new McpOAuthControls({
      dynamicRegistration: 'explicit',
      ...(dependencies.mcpOAuth === undefined
        ? {
            savedStore: new McpOAuthStore(options.sessionDirectory, {
              registerSecrets: registerMcpSecrets,
            }),
          }
        : {}),
      ...dependencies.mcpOAuth,
      secrets,
      registerSecrets: registerMcpSecrets,
    })
    mcp = (dependencies.mcpManagerFactory ?? (options => new McpManager(options)))({
      store: new McpConfigStore(options.sessionDirectory, secrets),
      env,
      secrets,
      ...oauth.managerOptions(),
    })
    oauth.bind(mcp)
    if (
      !automation &&
      options.prompt !== undefined &&
      (await runMcpCommand(io, options.prompt, {
        mcp: () => manageMcp(mcp!, io!, options.workspace, oauth),
      }))
    )
      return 0
    const workspace =
      options.workspace === undefined
        ? undefined
        : await ReadOnlyWorkspace.open(options.workspace, secrets, [options.sessionDirectory])
    const store = new FileSessionStore(options.sessionDirectory, secrets)
    const memory = new FileMemoryStore(options.sessionDirectory, secrets, message =>
      io!.write(`${message}\n`),
    )
    const preferences = new PreferenceStore(options.sessionDirectory, secrets)
    let thresholdPreferencesAvailable = true
    let savedPreferences = structuredClone(DEFAULT_PREFERENCES)
    try {
      savedPreferences = (await preferences.load()) ?? savedPreferences
    } catch {
      thresholdPreferencesAvailable = false
      io.write(
        'Saved defaults could not be loaded; Auto enrollment is unavailable until /auto-threshold explicitly saves a valid setting\n',
      )
    }
    if (options.reviewer !== undefined && io.canAutoReview === true && !io.isClosed) {
      const next = {
        ...savedPreferences,
        reviewer: options.reviewer,
        ...(options.reviewer === 'none' && savedPreferences.mode === 'auto'
          ? { mode: 'manual' as const }
          : {}),
      }
      await preferences.save(next)
      savedPreferences = next
    }
    const skills = new InstalledSkillStore(options.sessionDirectory, {
      readOnlyRoots: options.skillsDirectories,
      secrets,
      notice: message => io!.write(`${message}\n`),
    })
    secretTargets = values => {
      memory.addSecrets(values)
      preferences.addSecrets(values)
      skills.addSecrets(values)
      workspace?.addSecrets(values)
      host?.refreshSecretFilters()
    }
    chatgptAuth =
      dependencies.chatgptAuth ??
      new ChatGptAuthManager({
        directory: options.sessionDirectory,
        registerSecrets: values => {
          const fresh = values.filter(value => value && !secrets.includes(value))
          secrets.push(...fresh)
          mcp?.addSecrets(fresh)
          secretTargets(fresh)
          io?.addSecrets?.(fresh)
        },
      })
    const accountId = options.chatgptAccountId ?? savedPreferences.chatgptAccountId
    if (!options.resume && options.provider === 'chatgpt' && !accountId)
      throw new Error(
        'Choose an exact ChatGPT account with --chatgpt-account ID from vivi auth list; no account was selected automatically',
      )
    const fresh = options.resume
      ? undefined
      : newSession({
          provider: options.provider ?? 'openai',
          model: options.model!,
          ...(options.provider === 'chatgpt' && accountId ? { chatgptAccountId: accountId } : {}),
          ...(options.reasoning ? { reasoning: options.reasoning } : {}),
        })
    release = await store.acquire(options.resume ?? fresh!.id)
    const session = options.resume ? await store.load(options.resume) : fresh!
    if (session.provider === 'chatgpt') {
      const account = await chatgptAuth.select(session.chatgptAccountId!)
      if (!account.planUsageEnabled)
        throw new Error(
          'ChatGPT plan usage is disabled. Use vivi auth login --chatgpt-account ID --enable-plan-usage or explicitly choose another provider',
        )
      io.write(chatGptPlanStatus(account))
    }
    const chatgptModels = new ChatGPTModelCatalog({
      accessToken: (id, signal) => chatgptAuth!.accessToken(id, signal),
    })
    const apiCatalog = new ModelCatalog()
    const catalog: Catalog = dependencies.catalog ?? {
      list: (provider, credential, signal, refresh) =>
        provider === 'chatgpt'
          ? chatgptModels.list(credential ?? '', signal, refresh)
          : apiCatalog.list(provider, credential, signal, refresh),
    }
    let metadata: ModelEntry
    const controller = new AbortController()
    const dispose = io.onCancel(() => controller.abort())
    const surfaceClosed = (): boolean =>
      io instanceof TerminalIO ? io.isDisposed : io?.isClosed === true
    try {
      if (session.provider !== 'openai')
        io.write(`Loading ${session.provider} model capabilities…\n`)
      const key =
        session.provider === 'chatgpt'
          ? session.chatgptAccountId
          : env[providerEnvironmentName(session.provider)]
      const hydrated = await hydrateModelCapabilities(
        catalog,
        session.provider,
        session.model,
        key,
        controller.signal,
      )
      if (
        session.provider === 'chatgpt' &&
        !hydrated.catalog?.models.some(model => model.id === session.model)
      ) {
        throw new Error(
          'This model is not listed for the selected ChatGPT account. Choose a current account model',
        )
      }
      if (surfaceClosed() || controller.signal.aborted) return 130
      metadata = hydrated.model
      if (hydrated.catalog?.warning)
        io.write(
          `${redactSecrets(hydrated.catalog.warning, secrets)}. Using a stale cached catalog\n`,
        )
      else if (hydrated.catalog?.state === 'cached')
        io.write('Using the cached model catalog (up to 15 minutes old)\n')
    } catch (error) {
      if (surfaceClosed() || controller.signal.aborted) return 130
      // An unavailable catalog permits chat only or this launch's explicit
      // declaration. Authentication denial must never fall back to a request.
      if (modelAccessDenied(error) || session.provider === 'chatgpt') throw error
      metadata = unknownModel(session.model)
      io.write(
        `${redactSecrets(error instanceof Error ? error.message : 'Model capabilities could not be loaded', secrets)}\n`,
      )
    } finally {
      dispose()
    }
    if (metadata.conversation === 'unsupported')
      throw new Error(
        'This model is incompatible with vivi’s text-conversation endpoint. Choose a supported model',
      )
    const enableTools = modelToolsEnabled(metadata, {
      disabled: args.includes('--no-tools'),
      declared: args.includes('--tools'),
    })
    const effective: CliOptions = {
      ...options,
      enableTools,
      enableNotes: options.enableNotes && enableTools,
      ...(session.provider === 'chatgpt' ? { chatgptAuth } : {}),
      reasoningCapabilities:
        metadata.reasoning === 'supported' ? [...metadata.efforts] : options.reasoningCapabilities,
      stream: metadata.streaming === 'unsupported' ? false : options.stream,
    }
    if (
      session.provider === 'chatgpt' &&
      session.reasoning &&
      session.reasoning !== 'default' &&
      !effective.reasoningCapabilities.includes(session.reasoning as ReasoningEffort)
    ) {
      throw new Error(
        'Selected reasoning requires supported model metadata or explicit --reasoning-capabilities from your model’s supported efforts',
      )
    }
    const images = new FileImageAssets(join(options.sessionDirectory, 'images'), session.id)
    effective.imageAssets = images
    effective.imageCapability = metadata.vision ?? 'unknown'
    if (metadata.modelCapabilities) effective.imageModelCapabilities = metadata.modelCapabilities
    let accountRevision = randomUUID(),
      accountCurrent = true
    if (session.provider === 'chatgpt') effective.chatgptIsCurrent = () => accountCurrent
    const baseProvider = (dependencies.providerFactory ?? providerForSession)(
      session,
      effective,
      env,
    )
    const rawProvider = schema
      ? schema.wrapProvider(baseProvider, () => automation!.secrets)
      : baseProvider
    const provider =
      session.provider === 'chatgpt'
        ? bindChatGptAccount(rawProvider, {
            isCurrent: () => accountCurrent,
            invalidate: async () => {
              accountCurrent = false
              accountRevision = randomUUID()
              chatgptModels.clear()
              host?.revokeApprovalEnrollment()
              host?.invalidateContext()
              io?.setApprovalMode?.('manual')
              io?.setContext?.(undefined, false)
              io?.write(
                'ChatGPT account access needs attention. Unattended permissions revoked; stopping owned background commands. Credentials were not deleted solely because inference was denied.\n',
              )
              await host?.stopAllBackgroundCommands()
            },
          })
        : rawProvider
    const reviewerPreference = options.reviewer ?? savedPreferences.reviewer
    const selectedReviewer =
      reviewerPreference === 'none'
        ? undefined
        : (reviewerPreference ??
          (isReviewProvider(session.provider) ? session.provider : undefined))
    const loadReviewerKey = async (reviewer: 'openai' | 'openrouter'): Promise<boolean> => {
      const name = providerEnvironmentName(reviewer)
      if (env[name]) return true
      try {
        const key = await (dependencies.credentials ?? createCredentialStore()).load(reviewer)
        if (!key) return false
        env[name] = validateApiKey(key)
        registerMcpSecrets([key, env[name]!])
        return true
      } catch {
        io!.write(`Configure the ${reviewer} API key before using Auto review\n`)
        return false
      }
    }
    if (selectedReviewer && io.canAutoReview === true) await loadReviewerKey(selectedReviewer)
    const webKey = env.DEEPSEEK_WEB_API_KEY
    const web: CliWebConfiguration =
      options.webProvider === 'deepseek'
        ? {
            provider: 'deepseek',
            revision: randomUUID(),
            apiKey: () => {
              if (!webKey)
                throw new Error('Set DEEPSEEK_WEB_API_KEY for the separately selected web provider')
              return webKey
            },
          }
        : { provider: options.webProvider ?? 'direct' }
    if (web.provider === 'deepseek') io.write(`${DEEPSEEK_WEB_DISCLOSURE}\n`)
    const commandEnv = captureCommandEnvironment(env)
    let activeCodeMode =
      options.codeMode ?? (options.prompt === undefined && savedPreferences.codeMode === true)
    host = new CliHost({
      provider,
      images,
      imageCapability: metadata.vision ?? 'unknown',
      ...(metadata.modelCapabilities ? { imageModelCapabilities: metadata.modelCapabilities } : {}),
      web,
      store,
      session,
      secrets,
      getContextLimits: () => contextLimitsForModel(metadata),
      mcp,
      onMcpNotice: message => io!.write(`${message}\n`),
      onConversationNotice: message => io!.write(`${message}\n`),
      enableNotes: effective.enableNotes,
      codeMode: activeCodeMode,
      permissionApproval: {
        accountRevision: () => accountRevision,
        isAvailable: () => accountCurrent && io?.canAutoReview === true && !io.isClosed,
      },
      enableTools,
      enableCommands: options.enableCommands,
      enableMemory: options.enableMemory,
      memory,
      enableSkills: options.enableSkills,
      skills,
      ...(!automation && options.prompt === undefined
        ? {
            featureSettings: {
              isAvailable: () => accountCurrent && io?.canAutoReview === true && !io.isClosed,
              accountRevision: () => accountRevision,
            },
          }
        : {}),
      skillSaveApproval: {
        isAvailable: () =>
          accountCurrent &&
          options.prompt === undefined &&
          io?.canAutoReview === true &&
          !io.isClosed,
        accountRevision: () => accountRevision,
      },
      onSkillsNotice: message => io!.write(`${message}\n`),
      ...(workspace ? { workspace } : {}),
      ...(workspace
        ? {
            commandWorkspaceFactory: () =>
              TrustedCommandWorkspace.open(workspace.directory, commandEnv, secrets),
            commandApproval: {
              accountRevision: () => accountRevision,
              isAvailable: () => accountCurrent && io?.canAutoReview === true && !io.isClosed,
            },
          }
        : {}),
      onMemoryNotice: message => io!.write(`${message}\n`),
      onReviewNotice: (message, context) =>
        io!.reviewNotice ? io!.reviewNotice(message, context) : io!.write(`${message}\n`),
      ...(io.canAutoReview === true && selectedReviewer
        ? {
            decisionReview: {
              provider: deferredDecisionProvider(
                { ...session, provider: selectedReviewer },
                env,
                dependencies.decisionProviderFactory ?? decisionProviderForSession,
              ),
              ...(reviewerPreference ? { explicitReviewer: true as const } : {}),
              ledger: new FileDecisionLedger(options.sessionDirectory, secrets),
              canAutoReview: true,
              autoReviewThresholds: savedPreferences.autoReviewThresholds ?? {},
              accountRevision: () => accountRevision,
              isAvailable: () =>
                accountCurrent &&
                thresholdPreferencesAvailable &&
                io?.canAutoReview === true &&
                !io.isClosed,
            },
          }
        : {}),
      ...(io.canAskQuestions === true && io.askQuestions
        ? {
            questionHost: {
              ask: (request, { signal }) => io!.askQuestions!(request, signal),
              isAvailable: () => accountCurrent && io?.canAskQuestions === true && !io.isClosed,
              accountRevision: () => accountRevision,
            },
          }
        : {}),
      maxRounds: options.maxRounds,
      approve: (request, signal) => io!.approve(request, signal),
      onEvent: event => {
        if (event.type === 'tool_completed') io!.setToolEvidence?.(host!.toolPresentationEvidence)
        return io!.event(event)
      },
    })
    await host.initialize()
    if (automation) {
      automation.signal.throwIfAborted()
      if (host.queuedMessages.length) throw new Error('Automation cannot replay queued input')
      await automation.sessionStarted(session.id, session.provider, session.model)
      // Single literal turn: never dispatch slash management, ! shell input,
      // queued continuations or interactive enrollment through this surface.
      const result = await host.send(options.prompt!, automation.signal)
      automation.result(result)
      return result.status === 'error' ? 1 : result.status === 'cancelled' ? 130 : 0
    }
    io.setApprovalMode?.('manual')
    io.write(
      `Session: ${session.id}\nProvider: ${session.provider} | Model: ${session.model}\nApproval mode: Manual\n`,
    )
    if (workspace)
      io.write(
        `Workspace: ${JSON.stringify(workspace.directory)} · reads and reviewed text edits for this launch${enableTools ? '' : ' · tools unavailable for this model'}\nFiles read by tools are sent to the selected provider and saved in session history\n`,
      )
    const rememberMode = async (): Promise<void> => {
      if (io!.canAutoReview !== true || io!.isClosed || !host) return
      const mode = host.taskMode === 'plan' ? ('plan' as const) : host.approvalMode
      const reviewer =
        savedPreferences.reviewer ??
        options.reviewer ??
        (mode === 'auto' ? host.reviewProvider : undefined)
      if (savedPreferences.mode === mode && savedPreferences.reviewer === reviewer) return
      const next = { ...savedPreferences, mode, ...(reviewer ? { reviewer } : {}) }
      await preferences.save(next)
      savedPreferences = next
    }
    if (args.includes('--approval-mode')) {
      if (options.approvalMode === 'auto') await restoreConversationMode(host, io, 'auto')
      else await selectApprovalMode(host, io, async () => options.approvalMode)
      await rememberMode()
    } else if (!automation && savedPreferences.mode) {
      await restoreConversationMode(host, io, savedPreferences.mode)
    }
    const configureReviewer = async (line = ''): Promise<boolean> => {
      const name = line.trim().replace(/^\/reviewer\s*/, '')
      if (name === 'none') {
        if (io!.canAutoReview !== true || io!.isClosed) return false
        const mode = host!.taskMode === 'plan' ? ('plan' as const) : ('manual' as const)
        const next = { ...savedPreferences, reviewer: 'none' as const, mode }
        await preferences.save(next)
        savedPreferences = next
        host!.setDecisionReview(undefined)
        io!.setApprovalMode?.('manual')
        io!.write('Auto reviewer: none\n')
        return false
      }
      if (!isReviewProvider(name)) {
        io!.write(
          `Auto reviewer: ${host!.reviewProvider ?? 'none'}. Use /reviewer openai|openrouter|none; selection is saved for future conversations.\n`,
        )
        return false
      }
      if (io!.canAutoReview !== true || io!.isClosed) return false
      if (!(await loadReviewerKey(name))) {
        io!.write(`Set ${providerEnvironmentName(name)} before selecting that reviewer\n`)
        return false
      }
      const wasAuto = host!.approvalMode === 'auto'
      const next = { ...savedPreferences, reviewer: name }
      await preferences.save(next)
      savedPreferences = next
      const revision = randomUUID()
      host!.setDecisionReview({
        provider: deferredDecisionProvider(
          { ...session, provider: name },
          env,
          dependencies.decisionProviderFactory ?? decisionProviderForSession,
        ),
        explicitReviewer: true,
        ledger: new FileDecisionLedger(options.sessionDirectory, secrets),
        canAutoReview: io!.canAutoReview === true,
        autoReviewThresholds: savedPreferences.autoReviewThresholds ?? {},
        accountRevision: () => revision,
        isAvailable: () =>
          thresholdPreferencesAvailable && io?.canAutoReview === true && !io.isClosed,
      })
      io!.setApprovalMode?.('manual')
      io!.write(`Auto reviewer: ${name} (saved)\n`)
      if (wasAuto) await restoreConversationMode(host!, io!, 'auto')
      return true
    }
    const configureWeb = async (line: string): Promise<void> => {
      const name = line.trim().replace(/^\/web\s*/, '')
      if (!['direct', 'deepseek', 'disabled'].includes(name)) {
        io!.write(
          `Web provider: ${host!.webProvider}. Use /web direct|deepseek|disabled; DeepSeek uses only DEEPSEEK_WEB_API_KEY and is paid.\n`,
        )
        return
      }
      if (name === 'deepseek') {
        io!.write(`${DEEPSEEK_WEB_DISCLOSURE}\n`)
        if (!webKey) {
          io!.write(
            'Set DEEPSEEK_WEB_API_KEY before selecting DeepSeek web; chat credentials are never reused automatically\n',
          )
          return
        }
        host!.setWebConfiguration({
          provider: 'deepseek',
          revision: randomUUID(),
          apiKey: () => webKey,
        })
      } else host!.setWebConfiguration({ provider: name as 'direct' | 'disabled' })
      io!.setApprovalMode?.('manual')
      io!.write(`Web provider: ${name}. Auto enrollment revoked.\n`)
    }
    const configureAutoThreshold = async (line: string): Promise<void> => {
      const argument = line.trim().replace(/^\/auto-threshold\s*/, '')
      if (
        argument &&
        (options.prompt !== undefined ||
          io!.canAutoReview !== true ||
          io!.isClosed ||
          host!.running)
      ) {
        io!.write(
          'Auto threshold changes require an idle interactive conversation; no setting changed\n',
        )
        return
      }
      const provider = host!.reviewProvider
      if (!provider) {
        io!.write('Choose this conversation’s Auto reviewer with /reviewer first\n')
        return
      }
      if (!argument) {
        io!.write(
          `Auto threshold: ${provider} ${formatAutoReviewThreshold(resolveAutoReviewThreshold(provider, host!.autoReviewThresholds).allowPermille)}. Use /auto-threshold PERCENT or /auto-threshold default. Range 90–100%, steps 0.1 percentage point; estimates are uncalibrated, not an overall approval probability.\n`,
        )
        return
      }
      if (
        options.prompt !== undefined ||
        io!.canAutoReview !== true ||
        io!.isClosed ||
        host!.running
      ) {
        io!.write(
          'Auto threshold changes require an idle interactive conversation; no setting changed\n',
        )
        return
      }
      const previous = host!.autoReviewThresholds,
        next = { ...previous }
      if (argument === 'default') delete next[provider]
      else next[provider] = parseAutoReviewThresholdPercent(argument)
      host!.setAutoReviewThresholds(next)
      host!.setApprovalMode('manual')
      io!.setApprovalMode?.('manual')
      const appliedBinding = host!.approvalEnrollmentBinding
      // Persist revocation with the cutoff so a relaunch requires selecting Auto again.
      if (savedPreferences.mode === 'auto')
        savedPreferences = { ...savedPreferences, mode: 'manual' }
      try {
        await preferences.save({ ...savedPreferences, autoReviewThresholds: next })
      } catch (error) {
        if (!host!.running && host!.approvalEnrollmentBinding === appliedBinding)
          host!.setAutoReviewThresholds(previous)
        throw error
      }
      savedPreferences = { ...savedPreferences, autoReviewThresholds: next }
      thresholdPreferencesAvailable = true
      io!.write(
        `Auto threshold: ${provider} ${formatAutoReviewThreshold(resolveAutoReviewThreshold(provider, next).allowPermille)} saved. Lower thresholds allow more uncertain proposals; hard blocks and human-only actions do not change. Auto disabled; select Auto again with /mode.\n`,
      )
    }
    const configureCodeMode = async (line: string): Promise<void> => {
      const action = line.trim().slice('/code-mode'.length).trim()
      if (options.prompt !== undefined || (action && action !== 'on' && action !== 'off')) {
        io!.write('Use /code-mode, /code-mode on, or /code-mode off in interactive line mode\n')
        return
      }
      const enabled = action ? action === 'on' : !activeCodeMode
      const stored = (await preferences.load()) ?? DEFAULT_PREFERENCES
      const next = { ...stored, codeMode: enabled }
      await preferences.save(next)
      savedPreferences = next
      host!.setCodeModeEnabled(enabled)
      activeCodeMode = enabled
      io!.setContext?.(undefined, false)
      io!.write(
        `Code Mode: ${!enabled ? 'Off' : enableTools ? 'On' : 'On · tools unavailable for this model'}\n`,
      )
    }
    const result = await runChatLoop(host, io, options.prompt, {
      web: configureWeb,
      reviewer: async line => {
        await configureReviewer(line)
      },
      autoThreshold: configureAutoThreshold,
      modeChanged: rememberMode,
      codeMode: configureCodeMode,
      mcp: () => manageMcp(mcp!, io!, options.workspace, oauth),
    })
    return result?.status === 'error' ? 1 : result?.status === 'cancelled' ? 130 : 0
  } catch (error) {
    automation?.caught(error)
    const message = redactSecrets(error instanceof Error ? error.message : 'CLI failed', secrets)
    if (io && !io.failed) io.write(`${message}\n`)
    else report(`${message}\n`)
    return 1
  } finally {
    let mcpCleanupFailed = false,
      hostCleanupFailed = false,
      leaseCleanupFailed = false
    try {
      try {
        await oauth?.close()
      } finally {
        await mcp?.close()
      }
    } catch (error) {
      mcpCleanupFailed = true
      const message = redactSecrets(
        error instanceof Error ? error.message : 'Owned server cleanup failed',
        secrets,
      )
      try {
        if (io && !io.failed) io.write(`MCP cleanup failed: ${message}\n`)
        else report(`MCP cleanup failed: ${message}\n`)
      } catch {
        report('MCP cleanup failed; terminal reporting was unavailable\n')
      }
    }
    try {
      await host?.shutdown()
    } catch (error) {
      hostCleanupFailed = true
      const message = redactSecrets(
        error instanceof Error
          ? error.message
          : 'Owned process/session cleanup could not be verified',
        secrets,
      )
      try {
        if (io && !io.failed)
          io.write(
            `Process/session cleanup unconfirmed: ${message}. Session lock retained; inspect owned processes before restarting.\n`,
          )
        else
          report(
            `Process/session cleanup unconfirmed: ${message}. Session lock retained; inspect owned processes before restarting.\n`,
          )
      } catch {
        report(
          'Process/session cleanup unconfirmed; session lock retained and terminal reporting was unavailable\n',
        )
      }
    }
    // An uncertain host may still own a process or persistence effect. Do not
    // advertise a clean session handoff by releasing its writer lease.
    if (!hostCleanupFailed)
      try {
        await release?.()
      } catch {
        leaseCleanupFailed = true
        try {
          if (io && !io.failed)
            io.write('Session lease release failed; inspect its lock before restarting\n')
          else report('Session lease release failed; inspect its lock before restarting\n')
        } catch {
          report('Session lease release failed\n')
        }
      }
    let authCleanupFailed = false
    try {
      if (!dependencies.chatgptAuth) await chatgptAuth?.close()
    } catch (error) {
      if (!automation) throw error
      authCleanupFailed = true
      automation.cleanupFailure()
    }
    let terminalCleanupFailed = false
    try {
      terminalCleanupFailed = closeIO()
    } catch (error) {
      if (!automation) throw error
      terminalCleanupFailed = true
      automation.cleanupFailure()
    }
    if (
      mcpCleanupFailed ||
      hostCleanupFailed ||
      leaseCleanupFailed ||
      terminalCleanupFailed ||
      authCleanupFailed
    ) {
      automation?.cleanupFailure()
      return 1
    }
  }
}

let isEntryPoint = false
try {
  isEntryPoint =
    process.argv[1] !== undefined &&
    realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
} catch {
  /* Importing the testable module does not require a real executable path. */
}
if (isEntryPoint) {
  void main().then(status => {
    process.exitCode = status
  })
}
