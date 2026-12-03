// SPDX-License-Identifier: Apache-2.0
export { CliHost } from './host.js'
export type { CliQuestionHost } from './tools/questions.js'
export type { CliHostOptions, MemoryChangeRequest } from './host.js'
export { FileSkillStore } from './skills/skills.js'
export { InstalledSkillStore } from './skills/installed-skills.js'
export type { CliSkillStore, SkillStoreOptions, SkillSaveReceipt } from './skills/skills.js'
export { FileMemoryStore, MAX_MEMORY_STORE_BYTES } from './state/memory.js'
export type { CliMemoryStore, MemoryCommitResult } from './state/memory.js'
export {
  ReadOnlyWorkspace,
  createWorkspaceExtension,
  WORKSPACE_LIMITS,
} from './workspace/workspace.js'
export {
  TrustedCommandWorkspace,
  createCommandExtension,
  commandEnvironment,
  COMMAND_LIMITS,
  COMMAND_DISCLOSURE,
  COMMAND_TOOL_NAMES,
} from './commands/commands.js'
export type {
  CommandApprovalContext,
  PreparedCommand,
  CommandExecutionSnapshot,
} from './commands/commands.js'
export {
  WORKSPACE_MUTATION_TOOL_NAMES,
  WORKSPACE_MUTATION_LIMITS,
  WorkspaceCommitError,
} from './workspace/workspace-edit.js'
export type { WorkspaceMutation, WorkspaceCommitResult } from './workspace/workspace-edit.js'
export {
  FileSessionStore,
  newSession,
  validateSession,
  environmentSecrets,
  redactSecrets,
  SessionCommitError,
  MAX_SESSION_BYTES,
  MAX_HISTORY_MESSAGES,
} from './conversation/session.js'
export type { CliSession, CliProviderName, SessionPersistence } from './conversation/session.js'
export { calculate, builtinTools, executeBuiltin, createBuiltinToolset } from './tools/tools.js'
export type {
  ApprovalRequest,
  NoteSnapshot,
  SessionStatusSnapshot,
  ToolHost,
} from './tools/tools.js'
export {
  TerminalIO,
  runChatLoop,
  selectApprovalMode,
  cycleApprovalMode,
  runModeControl,
  restoreConversationMode,
  autoReviewDisclosure,
  AUTO_REVIEW_UNAVAILABLE,
} from './terminal/terminal.js'
export type { ChatIO, TerminalOptions } from './terminal/terminal.js'
export { aggregateUsage, formatUsage } from './conversation/usage.js'
export {
  formatSessionDate,
  sessionDisplayTitle,
  sessionTitleFromPrompt,
} from './conversation/session-display.js'
export { decisionProviderForSession } from './main.js'
export type { ApprovalMode, ReviewNotice, ReviewSource } from './permissions/auto-review.js'
export type { TaskMode, ConversationMode } from './permissions/task-mode.js'

export { McpManager, mcpStartDisclosure, mcpOperationDisclosure } from './mcp/mcp-manager.js'
export type {
  McpManagerOptions,
  McpServerStatus,
  McpPreparedOperation,
  McpInvocationLifecycle,
  McpHttpAuthorization,
  McpConfigurationLifecycle,
  McpConnectionLifecycle,
} from './mcp/mcp-manager.js'
export { createMcpExtension, MCP_GUIDANCE } from './mcp/mcp-tools.js'
export type {
  McpCatalogKind,
  McpCatalogEntry,
  McpCategory,
  McpCatalogSnapshot,
} from './mcp/mcp-catalog.js'
export { McpConfigStore } from './mcp/mcp-config.js'
export type {
  McpServerConfig,
  McpConfiguration,
  McpLaunchIdentity,
  McpStdioServerConfig,
  McpHttpServerConfig,
  McpStdioLaunchIdentity,
  McpHttpLaunchIdentity,
} from './mcp/mcp-config.js'
export { McpOAuthSession, McpOAuthError } from './mcp/oauth/mcp-oauth-session.js'
export type {
  McpOAuthSessionOptions,
  McpOAuthSignInPlan,
  McpOAuthState,
  McpOAuthAuthorizationSnapshot,
  McpOAuthPersistenceContext,
} from './mcp/oauth/mcp-oauth-session.js'
export { McpOAuthStore, McpOAuthStoreError } from './mcp/oauth/mcp-oauth-store.js'
export type {
  McpOAuthStoreOptions,
  McpOAuthSavedClient,
  McpOAuthSavedRecord,
  McpOAuthSavedTokens,
} from './mcp/oauth/mcp-oauth-store.js'
export { McpOAuthControls } from './mcp/oauth/mcp-oauth-controls.js'
export type {
  McpOAuthPublicClient,
  McpOAuthControlsOptions,
  McpOAuthEffectReceipt,
  McpOAuthOperationLifecycle,
} from './mcp/oauth/mcp-oauth-controls.js'
export { McpSetupService } from './mcp/mcp-setup.js'
export type {
  McpSetupHttpInput,
  McpSetupLocalServer,
  McpSetupEffectReceipt,
  McpSetupExecutionContext,
} from './mcp/mcp-setup.js'
export {
  createMcpSetupExtension,
  MCP_SETUP_GUIDANCE,
  MCP_SETUP_TOOL_NAMES,
} from './mcp/mcp-setup-tools.js'
export type { McpSetupToolHost } from './mcp/mcp-setup-tools.js'
export { discoverMcpOAuth } from './mcp/oauth/mcp-oauth-discovery.js'
export type {
  McpOAuthDiscoveryOptions,
  McpOAuthDiscoveryResult,
} from './mcp/oauth/mcp-oauth-discovery.js'
export { McpOAuthRegistration } from './mcp/oauth/mcp-oauth-registration.js'
export type {
  McpOAuthRegistrationSettings,
  McpOAuthRegistrationOptions,
  McpOAuthRegistrationPlan,
  McpOAuthRegisteredClient,
  McpOAuthRegistrationState,
} from './mcp/oauth/mcp-oauth-registration.js'

export {
  FileMcpOutcomeStore,
  McpOutcomeCommitError,
  MAX_MCP_OUTCOME_ROWS,
  MAX_MCP_OUTCOME_BYTES,
} from './mcp/mcp-outcomes.js'
export type { McpOutcomeRecord, McpOutcomeStore } from './mcp/mcp-outcomes.js'

export {
  CliConversationRecords,
  CliConversationCommitError,
  FileCliConversationStore,
  CLI_CONVERSATION_LIMITS,
  replayCliConversationDocument,
  cliMcpRecordEvidence,
} from './conversation/conversation-records.js'
export type {
  CliConversationStore,
  CliConversationView,
  CliConversationDocument,
  CliConversationStored,
  CliConversationQuarantine,
} from './conversation/conversation-records.js'
export {
  createCliToolPresentation,
  cliHistoryToolPresentation,
  cliToolPresentationView,
} from './tools/tool-presentation.js'
export type {
  CliToolDecision,
  CliToolEvidence,
  CliToolPresentationInput,
} from './tools/tool-presentation.js'

export { formatContextStatus, formatContextDetails } from './conversation/context-status.js'
export { compactChatContext, refreshChatContext } from './terminal/terminal.js'

export type { CliWebConfiguration, CliWebProviderName } from './web/web-tools.js'

export { ProjectInstructions, INSTRUCTION_LIMIT_BYTES } from './workspace/instructions.js'
export type { InstructionProfile, InstructionSnapshot } from './workspace/instructions.js'
export { FileImageAssets, IMAGE_LIMITS, imageMetadata } from './images/image-assets.js'
export type { CliImageAssets, CliImageSource, PastedImage } from './images/image-assets.js'

export {
  AUTOMATION_PROTOCOL,
  AUTOMATION_VERSION,
  AUTOMATION_LIMITS,
} from './automation/automation.js'
export type {
  AutomationEvent,
  AutomationPayload,
  AutomationEnvelope,
  AutomationExitCode,
  AutomationUsage,
  AutomationJson,
} from './automation/automation.js'
