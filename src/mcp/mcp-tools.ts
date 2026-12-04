// SPDX-License-Identifier: Apache-2.0
import type { ToolResult } from '@ayayaq/vivi'
import type { ToolExtension } from '@ayayaq/vivi/extensions'
import {
  createMcpExtension as createSharedMcpExtension,
  MCP_GUIDANCE as SHARED_MCP_GUIDANCE,
} from '@ayayaq/vivi/extensions/mcp'
import type { McpCatalogSnapshot } from './mcp-catalog.js'
import { assertMcpAllowed } from './mcp-content.js'
import type { McpManager, McpPreparedOperation } from './mcp-manager.js'
import { createMcpSchemaValidator } from './mcp-schema.js'
import { expandMcpTemplate } from './mcp-templates.js'

export { MCP_RESOURCE_TOOL_NAMES } from '@ayayaq/vivi/extensions/mcp'
export const MCP_GUIDANCE = `${SHARED_MCP_GUIDANCE.replaceAll('separate human approval', 'host admission under the current permission mode')} In this CLI, Manual asks before connected remote operations and Auto assesses the exact operation for risk. Skip permissions bypasses ordinary review for already-connected servers. Setup, connection and sign-in use their own controls. A confirmed successful MCP response establishes only the response status; arbitrary third-party effects remain unknown. Inspect the affected resource before claiming an intended remote change was completed.`
type ReviewMcpOperation = (
  operation: McpPreparedOperation,
  signal: AbortSignal,
) => Promise<ToolResult>

/** Retain the CLI API and identity; the shared fixed extension owns selection and projection. */
export function createMcpExtension(
  manager: McpManager,
  catalogs: readonly McpCatalogSnapshot[],
  review: ReviewMcpOperation,
  secrets: readonly string[] = [],
): ToolExtension {
  return {
    ...createSharedMcpExtension(manager, catalogs, review, {
      validateSchema: createMcpSchemaValidator(),
      expandTemplate: expandMcpTemplate,
      assertAllowed: value => assertMcpAllowed(value, secrets),
    }),
    id: 'vivi-cli-mcp',
  }
}
